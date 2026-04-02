package ai.openclaw.demo.server;

import ai.openclaw.demo.config.DemoConfig;
import ai.openclaw.demo.gateway.GatewayDemoService;
import ai.openclaw.demo.model.ChatDemoService;
import ai.openclaw.demo.model.ChatEventSink;
import ai.openclaw.demo.model.GatewayStatus;
import ai.openclaw.demo.model.HealthStatus;
import ai.openclaw.demo.util.Json;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Objects;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;

public final class DemoHttpServer implements AutoCloseable {
    private final DemoConfig config;
    private final ChatDemoService service;
    private final HttpServer server;
    private final ExecutorService executor;

    private DemoHttpServer(DemoConfig config, ChatDemoService service, HttpServer server, ExecutorService executor) {
        this.config = config;
        this.service = service;
        this.server = server;
        this.executor = executor;
    }

    public static DemoHttpServer start(DemoConfig config) throws IOException {
        return start(config, new GatewayDemoService(config));
    }

    static DemoHttpServer start(DemoConfig config, ChatDemoService service) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", config.port()), 0);
        ExecutorService executor = Executors.newCachedThreadPool(daemonThreadFactory("demo-http"));
        server.setExecutor(executor);

        DemoHttpServer app = new DemoHttpServer(config, service, server, executor);
        app.registerContexts();
        server.start();
        return app;
    }

    public int port() {
        return server.getAddress().getPort();
    }

    @Override
    public void close() throws Exception {
        server.stop(0);
        executor.shutdownNow();
        service.close();
    }

    private void registerContexts() {
        server.createContext("/api/health", this::handleHealth);
        server.createContext("/api/messages", this::handleMessages);
        server.createContext("/api/chat", this::handleChat);
        server.createContext("/styles.css", exchange -> handleStatic(exchange, "public/styles.css", "text/css; charset=utf-8"));
        server.createContext("/app.js", exchange -> handleStatic(exchange, "public/app.js", "application/javascript; charset=utf-8"));
        server.createContext("/", this::handleRoot);
    }

    private void handleRoot(HttpExchange exchange) throws IOException {
        if (!"GET".equalsIgnoreCase(exchange.getRequestMethod())) {
            sendMethodNotAllowed(exchange, List.of("GET"));
            return;
        }

        String path = exchange.getRequestURI().getPath();
        if ("/".equals(path) || "/index.html".equals(path)) {
            handleStatic(exchange, "public/index.html", "text/html; charset=utf-8");
            return;
        }

        sendJson(exchange, 404, errorPayload("not found"));
    }

    private void handleHealth(HttpExchange exchange) throws IOException {
        if (!"GET".equalsIgnoreCase(exchange.getRequestMethod())) {
            sendMethodNotAllowed(exchange, List.of("GET"));
            return;
        }

        GatewayStatus gateway = service.probeGateway();
        HealthStatus payload = buildHealth(config, gateway);
        sendJson(exchange, 200, payload);
    }

    private void handleMessages(HttpExchange exchange) throws IOException {
        if (!"GET".equalsIgnoreCase(exchange.getRequestMethod())) {
            sendMethodNotAllowed(exchange, List.of("GET"));
            return;
        }

        String sessionKey = queryParam(exchange, "sessionKey");
        if (sessionKey == null || sessionKey.isBlank()) {
            sessionKey = config.defaultSessionKey();
        }

        try {
            sendJson(exchange, 200, service.loadMessages(sessionKey));
        } catch (Exception exception) {
            sendJson(exchange, 502, errorPayload(exception.getMessage()));
        }
    }

    private void handleChat(HttpExchange exchange) throws IOException {
        if (!"POST".equalsIgnoreCase(exchange.getRequestMethod())) {
            sendMethodNotAllowed(exchange, List.of("POST"));
            return;
        }

        JsonNode body;
        try {
            body = Json.readTree(readRequestBody(exchange));
        } catch (Exception exception) {
            sendJson(exchange, 400, errorPayload("invalid json body"));
            return;
        }

        String message = body.path("message").asText("").trim();
        String sessionKey = body.path("sessionKey").asText("").trim();
        if (sessionKey.isBlank()) {
            sessionKey = config.defaultSessionKey();
        }

        if (message.isBlank()) {
            sendJson(exchange, 400, errorPayload("message is required"));
            return;
        }

        if (!GatewayDemoService.isGatewayConfigured(config)) {
            sendJson(exchange, 503, errorPayload("Gateway websocket URL or token is not configured. Check /api/health for details."));
            return;
        }

        exchange.getResponseHeaders().set("Content-Type", "text/event-stream; charset=utf-8");
        exchange.getResponseHeaders().set("Cache-Control", "no-cache, no-transform");
        exchange.getResponseHeaders().set("Connection", "keep-alive");
        exchange.getResponseHeaders().set("X-Accel-Buffering", "no");
        exchange.sendResponseHeaders(200, 0);

        try (OutputStream output = exchange.getResponseBody()) {
            SseSink sink = new SseSink(output);
            try {
                service.streamChat(sessionKey, message, sink);
            } catch (Exception exception) {
                if (!sink.isClosed()) {
                    try {
                        sink.onEvent("chat.error", errorPayload(exception.getMessage()));
                    } catch (IOException ignored) {
                        // The client already disconnected.
                    }
                }
            } finally {
                if (!sink.isClosed()) {
                    sink.writeDone();
                }
            }
        }
    }

    private void handleStatic(HttpExchange exchange, String resourcePath, String contentType) throws IOException {
        if (!"GET".equalsIgnoreCase(exchange.getRequestMethod())) {
            sendMethodNotAllowed(exchange, List.of("GET"));
            return;
        }

        byte[] content = readResourceBytes(resourcePath);
        if (content == null) {
            sendJson(exchange, 404, errorPayload("not found"));
            return;
        }
        sendBytes(exchange, 200, contentType, content);
    }

    private static void sendMethodNotAllowed(HttpExchange exchange, List<String> allow) throws IOException {
        exchange.getResponseHeaders().set("Allow", String.join(", ", allow));
        sendJson(exchange, 405, errorPayload("method not allowed"));
    }

    private static HealthStatus buildHealth(DemoConfig config, GatewayStatus gateway) {
        return new HealthStatus(
            GatewayDemoService.isGatewayConfigured(config) && gateway.connected(),
            new HealthStatus.ConfigSnapshot(
                blankToNull(config.gatewayWsUrl()),
                config.operatorScopes(),
                config.defaultSessionKey(),
                config.gatewayStateDir().toString(),
                config.openClawConfigPath().toString(),
                config.configSource(),
                config.defaultAgentModel(),
                config.gatewayToken() != null && !config.gatewayToken().isBlank()
            ),
            gateway
        );
    }

    private static ObjectNode errorPayload(String message) {
        ObjectNode payload = Json.object();
        payload.putObject("error").put("message", message == null || message.isBlank() ? "request failed" : message);
        return payload;
    }

    private static String blankToNull(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        return value;
    }

    private static String queryParam(HttpExchange exchange, String key) {
        String rawQuery = exchange.getRequestURI().getRawQuery();
        if (rawQuery == null || rawQuery.isBlank()) {
            return null;
        }

        for (String part : rawQuery.split("&")) {
            if (part.isBlank()) {
                continue;
            }
            String[] pair = part.split("=", 2);
            String name = urlDecode(pair[0]);
            if (!Objects.equals(name, key)) {
                continue;
            }
            return pair.length == 2 ? urlDecode(pair[1]) : "";
        }

        return null;
    }

    private static String urlDecode(String value) {
        return URLDecoder.decode(value, StandardCharsets.UTF_8);
    }

    private static String readRequestBody(HttpExchange exchange) throws IOException {
        try (InputStream input = exchange.getRequestBody()) {
            return new String(input.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private static void sendJson(HttpExchange exchange, int status, Object payload) throws IOException {
        sendBytes(exchange, status, "application/json; charset=utf-8", Json.writeBytes(payload));
    }

    private static void sendBytes(HttpExchange exchange, int status, String contentType, byte[] bytes) throws IOException {
        exchange.getResponseHeaders().set("Content-Type", contentType);
        exchange.sendResponseHeaders(status, bytes.length);
        try (OutputStream output = exchange.getResponseBody()) {
            output.write(bytes);
        }
    }

    private static byte[] readResourceBytes(String resourcePath) throws IOException {
        try (InputStream input = DemoHttpServer.class.getClassLoader().getResourceAsStream(resourcePath)) {
            if (input == null) {
                return null;
            }
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            input.transferTo(output);
            return output.toByteArray();
        }
    }

    private static ThreadFactory daemonThreadFactory(String prefix) {
        return runnable -> {
            Thread thread = new Thread(runnable, prefix + "-" + System.nanoTime());
            thread.setDaemon(true);
            return thread;
        };
    }

    private static final class SseSink implements ChatEventSink {
        private final OutputStream output;
        private volatile boolean closed;

        private SseSink(OutputStream output) {
            this.output = output;
        }

        @Override
        public synchronized void onEvent(String event, Object payload) throws IOException {
            if (closed) {
                return;
            }
            try {
                output.write(("event: " + event + "\n").getBytes(StandardCharsets.UTF_8));
                output.write(("data: " + Json.writeString(payload) + "\n\n").getBytes(StandardCharsets.UTF_8));
                output.flush();
            } catch (IOException exception) {
                closed = true;
                throw exception;
            }
        }

        @Override
        public boolean isClosed() {
            return closed;
        }

        private synchronized void writeDone() throws IOException {
            if (closed) {
                return;
            }
            try {
                output.write("data: [DONE]\n\n".getBytes(StandardCharsets.UTF_8));
                output.flush();
            } catch (IOException exception) {
                closed = true;
                throw exception;
            }
        }
    }
}
