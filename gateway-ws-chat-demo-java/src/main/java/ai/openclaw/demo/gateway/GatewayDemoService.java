package ai.openclaw.demo.gateway;

import ai.openclaw.demo.config.DemoConfig;
import ai.openclaw.demo.model.ChatDemoService;
import ai.openclaw.demo.model.ChatEventSink;
import ai.openclaw.demo.model.ChatHistoryResponse;
import ai.openclaw.demo.model.DemoChatMessage;
import ai.openclaw.demo.model.GatewayStatus;
import ai.openclaw.demo.util.Json;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

public final class GatewayDemoService implements ChatDemoService {
    private static final boolean DEBUG = "1".equals(System.getenv("OPENCLAW_DEMO_DEBUG"));
    private final DemoConfig config;
    private final GatewayRpcClient client;
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor(daemonThreadFactory("gateway-demo-service"));

    public GatewayDemoService(DemoConfig config) {
        this(config, new GatewayRpcClient(config));
    }

    GatewayDemoService(DemoConfig config, GatewayRpcClient client) {
        this.config = config;
        this.client = client;
    }

    public static boolean isGatewayConfigured(DemoConfig config) {
        return config.gatewayWsUrl() != null
            && !config.gatewayWsUrl().isBlank()
            && config.gatewayToken() != null
            && !config.gatewayToken().isBlank();
    }

    @Override
    public GatewayStatus probeGateway() {
        if (!isGatewayConfigured(config)) {
            return new GatewayStatus(
                false,
                "Gateway websocket URL or token is not configured",
                null,
                null,
                List.of(),
                List.of()
            );
        }

        try {
            GatewayHelloOk hello = client.connect();
            return new GatewayStatus(
                true,
                "Gateway WebSocket connected",
                hello.protocol(),
                hello.server() == null ? null : hello.server().version(),
                hello.features() == null || hello.features().methods() == null ? List.of() : hello.features().methods(),
                hello.features() == null || hello.features().events() == null ? List.of() : hello.features().events()
            );
        } catch (Exception exception) {
            return new GatewayStatus(
                false,
                "Gateway connect failed: " + detailFromError(exception),
                null,
                null,
                List.of(),
                List.of()
            );
        }
    }

    @Override
    public ChatHistoryResponse loadMessages(String sessionKey) throws Exception {
        JsonNode payload = client.request("chat.history", Json.object()
            .put("sessionKey", sessionKey)
            .put("limit", 200));

        List<DemoChatMessage> messages = new ArrayList<>();
        JsonNode rawMessages = payload.path("messages");
        if (rawMessages.isArray()) {
            for (JsonNode rawMessage : rawMessages) {
                DemoChatMessage normalized = normalizeMessage(rawMessage, "assistant");
                if (normalized != null) {
                    messages.add(normalized);
                }
            }
        }

        return new ChatHistoryResponse(sessionKey, messages);
    }

    @Override
    public void streamChat(String sessionKey, String message, ChatEventSink sink) throws Exception {
        client.connect();

        String runId = UUID.randomUUID().toString();
        AtomicReference<String> gatewayRunId = new AtomicReference<>(null);
        CompletableFuture<Void> completed = new CompletableFuture<>();

        Runnable unsubscribeEvents = client.subscribe(frame -> {
            if (!"chat".equals(frame.event())) {
                return;
            }

            JsonNode payload = frame.payload() == null ? Json.MAPPER.nullNode() : frame.payload();
            String payloadSessionKey = payload.path("sessionKey").asText("").trim();
            debugLog("event.raw", "event=chat state=" + payload.path("state").asText("") + " runId=" + payload.path("runId").asText("") + " sessionKey=" + payloadSessionKey);
            if (!payloadSessionKey.isEmpty() && !payloadSessionKey.equals(sessionKey) && !payloadSessionKey.endsWith(sessionKey)) {
                debugLog("event.skip", "sessionKey mismatch");
                return;
            }

            String payloadRunId = payload.path("runId").asText("").trim();
            String currentGatewayRunId = gatewayRunId.get();
            if (!payloadRunId.isEmpty()) {
                if (payloadRunId.equals(runId)) {
                    gatewayRunId.compareAndSet(null, payloadRunId);
                } else if (currentGatewayRunId == null) {
                    gatewayRunId.compareAndSet(null, payloadRunId);
                } else if (!payloadRunId.equals(currentGatewayRunId)) {
                    debugLog("event.skip", "runId mismatch expected=" + currentGatewayRunId + " actual=" + payloadRunId);
                    return;
                }
            } else if (currentGatewayRunId != null) {
                debugLog("event.skip", "missing runId while locked");
                return;
            }

            String state = payload.path("state").asText("");
            debugLog("event.accept", "state=" + state + " runId=" + payloadRunId);
            try {
                switch (state) {
                    case "delta" -> sink.onEvent("chat.delta", deltaPayload(runId, extractMessageText(payload.path("message"))));
                    case "final" -> {
                        sink.onEvent("chat.final", finalPayload(runId, payload));
                        completed.complete(null);
                    }
                    case "aborted" -> {
                        sink.onEvent("chat.aborted", finalPayload(runId, payload));
                        completed.complete(null);
                    }
                    case "error" -> {
                        sink.onEvent("chat.error", errorPayload(payload.path("errorMessage").asText("chat error")));
                        completed.complete(null);
                    }
                    default -> {
                    }
                }
            } catch (IOException exception) {
                completed.completeExceptionally(exception);
            }
        });

        Runnable unsubscribeClose = client.onClose(error -> {
            if (completed.isDone()) {
                return;
            }
            try {
                sink.onEvent("chat.error", errorPayload(error.getMessage()));
            } catch (IOException ignored) {
                // The caller already disconnected.
            }
            completed.complete(null);
        });

        var timeout = scheduler.schedule(() -> {
            if (completed.isDone()) {
                return;
            }
            try {
                sink.onEvent("chat.error", errorPayload("Gateway chat timed out"));
            } catch (IOException ignored) {
                // The caller already disconnected.
            }
            completed.complete(null);
        }, 120, TimeUnit.SECONDS);

        try {
            sink.onEvent("chat.started", startedPayload(runId, sessionKey));
            JsonNode sendResult = client.request("chat.send", Json.object()
                .put("sessionKey", sessionKey)
                .put("message", message)
                .put("deliver", false)
                .put("idempotencyKey", runId));
            String returnedRunId = sendResult.path("runId").asText("").trim();
            if (!returnedRunId.isEmpty()) {
                gatewayRunId.compareAndSet(null, returnedRunId);
                debugLog("chat.send", "returnedRunId=" + returnedRunId + " localRunId=" + runId);
            }
            completed.get(125, TimeUnit.SECONDS);
        } finally {
            timeout.cancel(false);
            unsubscribeEvents.run();
            unsubscribeClose.run();
        }
    }

    @Override
    public void close() {
        client.close();
        scheduler.shutdownNow();
    }

    public static String extractMessageText(JsonNode message) {
        if (message == null || message.isMissingNode() || message.isNull()) {
            return "";
        }

        String directText = message.path("text").asText("");
        if (!directText.isBlank()) {
            return directText;
        }

        List<String> parts = new ArrayList<>();
        JsonNode content = message.path("content");
        if (content.isArray()) {
            for (JsonNode item : content) {
                String text = item.path("text").asText("");
                if (!text.isBlank()) {
                    parts.add(text);
                }
            }
        }
        return String.join("\n\n", parts).trim();
    }

    public static DemoChatMessage normalizeMessage(JsonNode message, String fallbackRole) {
        if (message == null || message.isMissingNode() || message.isNull()) {
            return null;
        }

        String content = extractMessageText(message);
        if (content.isBlank()) {
            return null;
        }

        String role = message.path("role").asText("");
        if (!role.equals("user") && !role.equals("assistant") && !role.equals("system")) {
            role = fallbackRole;
        }

        Long timestamp = message.hasNonNull("timestamp") ? message.get("timestamp").asLong() : null;
        return new DemoChatMessage(role, content, timestamp);
    }

    private static ObjectNode startedPayload(String runId, String sessionKey) {
        ObjectNode payload = Json.object();
        payload.put("runId", runId);
        payload.put("sessionKey", sessionKey);
        return payload;
    }

    private static ObjectNode deltaPayload(String runId, String text) {
        ObjectNode payload = Json.object();
        payload.put("runId", runId);
        payload.put("text", text);
        return payload;
    }

    private static ObjectNode finalPayload(String runId, JsonNode payload) {
        ObjectNode node = Json.object();
        node.put("runId", runId);
        DemoChatMessage message = normalizeMessage(payload.path("message"), "assistant");
        node.set("message", Json.MAPPER.valueToTree(message));
        if (payload.hasNonNull("stopReason")) {
            node.put("stopReason", payload.get("stopReason").asText());
        } else {
            node.putNull("stopReason");
        }
        return node;
    }

    private static ObjectNode errorPayload(String message) {
        ObjectNode payload = Json.object();
        payload.putObject("error").put("message", message == null || message.isBlank() ? "chat error" : message);
        return payload;
    }

    private static String detailFromError(Throwable error) {
        if (error instanceof GatewayRequestError requestError) {
            return requestError.getMessage() + " (" + requestError.gatewayCode() + ")";
        }
        return error.getMessage() == null || error.getMessage().isBlank() ? error.toString() : error.getMessage();
    }

    private static ThreadFactory daemonThreadFactory(String name) {
        return runnable -> {
            Thread thread = new Thread(runnable, name);
            thread.setDaemon(true);
            return thread;
        };
    }

    private static void debugLog(String label, String payload) {
        if (!DEBUG) {
            return;
        }
        System.err.println("[gateway-demo-service][" + label + "] " + payload);
    }
}
