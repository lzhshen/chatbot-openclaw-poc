package ai.openclaw.demo.gateway;

import ai.openclaw.demo.auth.DeviceAuth;
import ai.openclaw.demo.auth.DeviceIdentity;
import ai.openclaw.demo.auth.DeviceIdentityStore;
import ai.openclaw.demo.auth.DeviceTokenRecord;
import ai.openclaw.demo.config.DemoConfig;
import ai.openclaw.demo.util.Json;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

public final class GatewayRpcClient implements AutoCloseable {
    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);
    private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(30);
    private static final boolean DEBUG = "1".equals(System.getenv("OPENCLAW_DEMO_DEBUG"));

    private final DemoConfig config;
    private final HttpClient httpClient;
    private final DeviceIdentityStore identityStore;
    private final ScheduledExecutorService scheduler;
    private final Map<String, PendingRequest> pending = new ConcurrentHashMap<>();
    private final Set<Consumer<GatewayEventFrame>> listeners = ConcurrentHashMap.newKeySet();
    private final Set<Consumer<Throwable>> closeListeners = ConcurrentHashMap.newKeySet();
    private final Object connectLock = new Object();

    private volatile WebSocket socket;
    private volatile GatewayHelloOk hello;
    private volatile CompletableFuture<GatewayHelloOk> connectFuture;

    public GatewayRpcClient(DemoConfig config) {
        this.config = config;
        this.httpClient = HttpClient.newBuilder()
            .connectTimeout(CONNECT_TIMEOUT)
            .build();
        this.identityStore = new DeviceIdentityStore(config.gatewayStateDir());
        this.scheduler = Executors.newSingleThreadScheduledExecutor(daemonThreadFactory("gateway-rpc-client"));
    }

    public GatewayHelloOk connect() throws Exception {
        if (isConnected()) {
            return hello;
        }

        CompletableFuture<GatewayHelloOk> current;
        synchronized (connectLock) {
            if (isConnected()) {
                return hello;
            }
            if (connectFuture == null) {
                connectFuture = openSocket();
            }
            current = connectFuture;
        }
        return current.get(CONNECT_TIMEOUT.plusSeconds(5).toMillis(), TimeUnit.MILLISECONDS);
    }

    public JsonNode request(String method, Object params) throws Exception {
        connect();

        WebSocket ws = socket;
        if (ws == null || hello == null) {
            throw new IllegalStateException("gateway websocket is not connected");
        }

        String id = UUID.randomUUID().toString();
        CompletableFuture<JsonNode> responseFuture = new CompletableFuture<>();
        var timeout = scheduler.schedule(
            () -> {
                pending.remove(id);
                responseFuture.completeExceptionally(new IllegalStateException("gateway request timed out: " + method));
            },
            REQUEST_TIMEOUT.toMillis(),
            TimeUnit.MILLISECONDS
        );
        pending.put(id, new PendingRequest(responseFuture, timeout));

        ObjectNode frame = Json.object();
        frame.put("type", "req");
        frame.put("id", id);
        frame.put("method", method);
        frame.set("params", Json.MAPPER.valueToTree(params));

        sendJson(ws, frame).whenComplete((ignored, error) -> {
            if (error != null) {
                PendingRequest removed = pending.remove(id);
                if (removed != null) {
                    removed.cancel();
                    removed.future().completeExceptionally(normalizeError(error, "failed to send gateway request: " + method));
                }
            }
        });

        return responseFuture.get(REQUEST_TIMEOUT.plusSeconds(5).toMillis(), TimeUnit.MILLISECONDS);
    }

    public Runnable subscribe(Consumer<GatewayEventFrame> listener) {
        listeners.add(listener);
        return () -> listeners.remove(listener);
    }

    public Runnable onClose(Consumer<Throwable> listener) {
        closeListeners.add(listener);
        return () -> closeListeners.remove(listener);
    }

    public boolean isConnected() {
        return socket != null && hello != null;
    }

    @Override
    public void close() {
        WebSocket ws = socket;
        socket = null;
        hello = null;
        if (ws != null) {
            try {
                ws.sendClose(WebSocket.NORMAL_CLOSURE, "shutdown").join();
            } catch (Exception ignored) {
                // Ignore close errors during shutdown.
            }
        }
        flushPending(new IllegalStateException("gateway websocket closed"));
        scheduler.shutdownNow();
    }

    private CompletableFuture<GatewayHelloOk> openSocket() {
        DeviceIdentity identity = identityStore.loadOrCreateIdentity();
        CompletableFuture<GatewayHelloOk> result = new CompletableFuture<>();
        SocketListener listener = new SocketListener(identity, result);

        var connectTimeout = scheduler.schedule(
            () -> listener.fail(new IllegalStateException("gateway connect challenge timeout")),
            CONNECT_TIMEOUT.toMillis(),
            TimeUnit.MILLISECONDS
        );

        httpClient.newWebSocketBuilder()
            .connectTimeout(CONNECT_TIMEOUT)
            .buildAsync(URI.create(config.gatewayWsUrl()), listener)
            .whenComplete((ws, error) -> {
                if (error != null) {
                    listener.fail(error);
                }
            });

        result.whenComplete((ignored, error) -> {
            connectTimeout.cancel(false);
            synchronized (connectLock) {
                if (connectFuture == result) {
                    connectFuture = null;
                }
            }
            if (error != null) {
                WebSocket ws = listener.currentSocket();
                if (ws != null) {
                    try {
                        ws.abort();
                    } catch (Exception ignoredError) {
                        // Ignore abort failures after a failed connect attempt.
                    }
                }
            }
        });

        return result;
    }

    private CompletionStage<Void> sendJson(WebSocket ws, ObjectNode frame) {
        try {
            return ws.sendText(Json.writeString(frame), true).thenApply(ignored -> null);
        } catch (Exception exception) {
            CompletableFuture<Void> failed = new CompletableFuture<>();
            failed.completeExceptionally(exception);
            return failed;
        }
    }

    private void handleClose(WebSocket ws, Throwable error) {
        if (socket == ws) {
            socket = null;
            hello = null;
        }
        Throwable normalized = normalizeError(error, "gateway websocket closed");
        flushPending(normalized);
        for (Consumer<Throwable> listener : closeListeners) {
            try {
                listener.accept(normalized);
            } catch (RuntimeException ignored) {
                // Listener failures should not break the shared client.
            }
        }
    }

    private void flushPending(Throwable error) {
        for (Map.Entry<String, PendingRequest> entry : pending.entrySet()) {
            PendingRequest request = pending.remove(entry.getKey());
            if (request != null) {
                request.cancel();
                request.future().completeExceptionally(error);
            }
        }
    }

    private Throwable normalizeError(Throwable error, String fallback) {
        if (error instanceof GatewayRequestError gatewayRequestError) {
            return gatewayRequestError;
        }
        if (error instanceof Exception exception) {
            return exception;
        }
        return new IllegalStateException(fallback, error);
    }

    private ObjectNode buildConnectParams(DeviceIdentity identity, String nonce) {
        String role = "operator";
        DeviceTokenRecord cachedDeviceToken = identityStore.loadDeviceToken(role);
        long signedAtMs = System.currentTimeMillis();
        String payload = DeviceAuth.buildPayloadV3(
            identity.deviceId(),
            "gateway-client",
            "ui",
            role,
            config.operatorScopes(),
            signedAtMs,
            config.gatewayToken(),
            nonce,
            normalizedPlatform(),
            "server"
        );
        String signature = DeviceAuth.signPayload(identity.privateKey(), payload);

        ObjectNode params = Json.object();
        params.put("minProtocol", 3);
        params.put("maxProtocol", 3);

        ObjectNode client = params.putObject("client");
        client.put("id", "gateway-client");
        client.put("displayName", "gateway-ws-chat-demo-java");
        client.put("version", "1.0.0");
        client.put("platform", normalizedPlatform());
        client.put("deviceFamily", "server");
        client.put("mode", "ui");

        params.put("role", role);
        ArrayNode scopes = params.putArray("scopes");
        config.operatorScopes().forEach(scopes::add);
        ArrayNode caps = params.putArray("caps");
        caps.add("tool-events");

        ObjectNode auth = params.putObject("auth");
        auth.put("token", config.gatewayToken());
        if (cachedDeviceToken != null && cachedDeviceToken.token() != null && !cachedDeviceToken.token().isBlank()) {
            auth.put("deviceToken", cachedDeviceToken.token());
        }

        params.put("locale", "zh-CN");
        params.put("userAgent", "gateway-ws-chat-demo-java/1.0.0");

        ObjectNode device = params.putObject("device");
        device.put("id", identity.deviceId());
        device.put("publicKey", identity.publicKey());
        device.put("signature", signature);
        device.put("signedAt", signedAtMs);
        device.put("nonce", nonce);

        return params;
    }

    private GatewayHelloOk parseHello(JsonNode payload) {
        JsonNode serverNode = payload.path("server");
        JsonNode featuresNode = payload.path("features");
        JsonNode authNode = payload.path("auth");

        return new GatewayHelloOk(
            payload.path("type").asText("hello-ok"),
            payload.path("protocol").asInt(3),
            new GatewayHelloOk.Server(
                textOrNull(serverNode, "version"),
                textOrNull(serverNode, "connId")
            ),
            new GatewayHelloOk.Features(
                stringList(featuresNode.path("methods")),
                stringList(featuresNode.path("events"))
            ),
            new GatewayHelloOk.Auth(
                textOrNull(authNode, "deviceToken"),
                textOrNull(authNode, "role"),
                stringList(authNode.path("scopes")),
                authNode.hasNonNull("issuedAtMs") ? authNode.get("issuedAtMs").asLong() : null
            )
        );
    }

    private static String textOrNull(JsonNode node, String field) {
        if (node == null) {
            return null;
        }
        String value = node.path(field).asText("");
        return value.isBlank() ? null : value;
    }

    private static List<String> stringList(JsonNode array) {
        if (array == null || !array.isArray()) {
            return List.of();
        }
        return Json.MAPPER.convertValue(array, Json.MAPPER.getTypeFactory().constructCollectionType(List.class, String.class));
    }

    private static String normalizedPlatform() {
        return System.getProperty("os.name", "unknown").trim().toLowerCase();
    }

    private static ThreadFactory daemonThreadFactory(String prefix) {
        return runnable -> {
            Thread thread = new Thread(runnable, prefix);
            thread.setDaemon(true);
            return thread;
        };
    }

    private record PendingRequest(
        CompletableFuture<JsonNode> future,
        java.util.concurrent.ScheduledFuture<?> timeout
    ) {
        void cancel() {
            timeout.cancel(false);
        }
    }

    private final class SocketListener implements WebSocket.Listener {
        private final DeviceIdentity identity;
        private final CompletableFuture<GatewayHelloOk> connectResult;
        private final StringBuilder textBuffer = new StringBuilder();
        private volatile WebSocket currentSocket;
        private volatile String connectRequestId;

        private SocketListener(DeviceIdentity identity, CompletableFuture<GatewayHelloOk> connectResult) {
            this.identity = identity;
            this.connectResult = connectResult;
        }

        WebSocket currentSocket() {
            return currentSocket;
        }

        @Override
        public void onOpen(WebSocket webSocket) {
            this.currentSocket = webSocket;
            webSocket.request(1);
        }

        @Override
        public CompletionStage<?> onText(WebSocket webSocket, CharSequence data, boolean last) {
            textBuffer.append(data);
            webSocket.request(1);
            if (!last) {
                return CompletableFuture.completedFuture(null);
            }

            String payload = textBuffer.toString();
            textBuffer.setLength(0);

            try {
                handleTextFrame(webSocket, payload);
            } catch (Throwable error) {
                fail(error);
            }

            return CompletableFuture.completedFuture(null);
        }

        @Override
        public CompletionStage<?> onBinary(WebSocket webSocket, ByteBuffer data, boolean last) {
            webSocket.request(1);
            return CompletableFuture.completedFuture(null);
        }

        @Override
        public CompletionStage<?> onPing(WebSocket webSocket, ByteBuffer message) {
            webSocket.request(1);
            return WebSocket.Listener.super.onPing(webSocket, message);
        }

        @Override
        public CompletionStage<?> onPong(WebSocket webSocket, ByteBuffer message) {
            webSocket.request(1);
            return CompletableFuture.completedFuture(null);
        }

        @Override
        public CompletionStage<?> onClose(WebSocket webSocket, int statusCode, String reason) {
            fail(new IllegalStateException("gateway closed (" + statusCode + "): " + reason));
            return CompletableFuture.completedFuture(null);
        }

        @Override
        public void onError(WebSocket webSocket, Throwable error) {
            fail(error);
        }

        void fail(Throwable error) {
            if (!connectResult.isDone()) {
                connectResult.completeExceptionally(normalizeError(error, "gateway websocket connect failed"));
            }
            handleClose(currentSocket, error);
        }

        private void handleTextFrame(WebSocket webSocket, String text) throws Exception {
            debugLog("ws.in", text);
            JsonNode frame = Json.readTree(text);
            String type = frame.path("type").asText("");
            if ("event".equals(type)) {
                handleEventFrame(webSocket, frame);
                return;
            }
            if ("res".equals(type)) {
                handleResponseFrame(webSocket, frame);
            }
        }

        private void handleEventFrame(WebSocket webSocket, JsonNode frame) {
            String event = frame.path("event").asText("");
            if ("connect.challenge".equals(event) && connectRequestId == null) {
                String nonce = frame.path("payload").path("nonce").asText("").trim();
                if (nonce.isEmpty()) {
                    fail(new IllegalStateException("gateway connect challenge missing nonce"));
                    return;
                }

                connectRequestId = UUID.randomUUID().toString();
                ObjectNode request = Json.object();
                request.put("type", "req");
                request.put("id", connectRequestId);
                request.put("method", "connect");
                request.set("params", buildConnectParams(identity, nonce));
                sendJson(webSocket, request).whenComplete((ignored, error) -> {
                    if (error != null) {
                        fail(error);
                    }
                });
                return;
            }

            if (!connectResult.isDone() || hello == null) {
                debugLog("ws.event.skip", "event=" + event + " connected=" + connectResult.isDone() + " hello=" + (hello != null));
                return;
            }

            debugLog("ws.event.dispatch", "event=" + event + " listeners=" + listeners.size());
            GatewayEventFrame eventFrame = new GatewayEventFrame(
                event,
                frame.path("payload"),
                frame.hasNonNull("seq") ? frame.get("seq").asLong() : null,
                frame.get("stateVersion")
            );
            for (Consumer<GatewayEventFrame> listener : listeners) {
                try {
                    listener.accept(eventFrame);
                } catch (RuntimeException ignored) {
                    // Event consumers are isolated from each other.
                }
            }
        }

        private void handleResponseFrame(WebSocket webSocket, JsonNode frame) {
            String id = frame.path("id").asText("");
            boolean ok = frame.path("ok").asBoolean(false);

            if (!connectResult.isDone() && connectRequestId != null && connectRequestId.equals(id)) {
                if (!ok) {
                    JsonNode errorNode = frame.path("error");
                    fail(new GatewayRequestError(
                        textOrNull(errorNode, "code"),
                        textOrNull(errorNode, "message"),
                        errorNode.get("details")
                    ));
                    return;
                }

                GatewayHelloOk parsedHello = parseHello(frame.path("payload"));
                hello = parsedHello;
                socket = webSocket;
                if (parsedHello.auth() != null && parsedHello.auth().deviceToken() != null) {
                    identityStore.storeDeviceToken(
                        parsedHello.auth().role() == null ? "operator" : parsedHello.auth().role(),
                        parsedHello.auth().deviceToken(),
                        parsedHello.auth().scopes() == null ? List.of() : parsedHello.auth().scopes(),
                        parsedHello.auth().issuedAtMs() == null ? System.currentTimeMillis() : parsedHello.auth().issuedAtMs()
                    );
                }
                connectResult.complete(parsedHello);
                return;
            }

            PendingRequest pendingRequest = pending.remove(id);
            if (pendingRequest == null) {
                return;
            }
            pendingRequest.cancel();

            if (ok) {
                pendingRequest.future().complete(frame.path("payload"));
                return;
            }

            JsonNode errorNode = frame.path("error");
            pendingRequest.future().completeExceptionally(new GatewayRequestError(
                textOrNull(errorNode, "code"),
                textOrNull(errorNode, "message"),
                errorNode.get("details")
            ));
        }
    }

    private static void debugLog(String label, String payload) {
        if (!DEBUG) {
            return;
        }
        System.err.println("[gateway-rpc-client][" + label + "] " + payload);
    }
}
