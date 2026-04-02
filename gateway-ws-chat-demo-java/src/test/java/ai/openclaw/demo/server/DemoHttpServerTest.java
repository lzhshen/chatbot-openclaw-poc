package ai.openclaw.demo.server;

import ai.openclaw.demo.config.DemoConfig;
import ai.openclaw.demo.model.ChatDemoService;
import ai.openclaw.demo.model.ChatEventSink;
import ai.openclaw.demo.model.ChatHistoryResponse;
import ai.openclaw.demo.model.DemoChatMessage;
import ai.openclaw.demo.model.GatewayStatus;
import ai.openclaw.demo.util.Json;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class DemoHttpServerTest {
    @TempDir
    Path tempDir;

    @Test
    void serverExposesHealthHistoryAndChatSse() throws Exception {
        FakeService service = new FakeService();
        DemoConfig config = new DemoConfig(
            0,
            "ws://127.0.0.1:18789",
            "token",
            List.of("operator.read", "operator.write"),
            "demo:websocket-chat",
            tempDir.resolve("state"),
            tempDir,
            tempDir.resolve("openclaw.json"),
            "test",
            "gpt-5.4"
        );

        try (DemoHttpServer server = DemoHttpServer.start(config, service)) {
            HttpClient client = HttpClient.newHttpClient();
            String baseUrl = "http://127.0.0.1:" + server.port();

            HttpResponse<String> health = client.send(HttpRequest.newBuilder(URI.create(baseUrl + "/api/health")).GET().build(), HttpResponse.BodyHandlers.ofString());
            assertEquals(200, health.statusCode());
            assertTrue(health.body().contains("\"ok\":true"));

            HttpResponse<String> messages = client.send(HttpRequest.newBuilder(URI.create(baseUrl + "/api/messages?sessionKey=demo%3Aserver")).GET().build(), HttpResponse.BodyHandlers.ofString());
            assertEquals(200, messages.statusCode());
            assertTrue(messages.body().contains("demo:server"));
            assertEquals("demo:server", service.lastSessionKey);

            HttpRequest chatRequest = HttpRequest.newBuilder(URI.create(baseUrl + "/api/chat"))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString("""
                    {"message":"ping","sessionKey":"demo:web"}
                    """))
                .build();
            HttpResponse<String> chat = client.send(chatRequest, HttpResponse.BodyHandlers.ofString());
            assertEquals(200, chat.statusCode());
            assertTrue(chat.body().contains("event: chat.started"));
            assertTrue(chat.body().contains("event: chat.delta"));
            assertTrue(chat.body().contains("event: chat.final"));
            assertTrue(chat.body().contains("data: [DONE]"));
            assertEquals("demo:web", service.lastSessionKey);
            assertEquals("ping", service.lastMessage);

            HttpResponse<String> page = client.send(HttpRequest.newBuilder(URI.create(baseUrl + "/")).GET().build(), HttpResponse.BodyHandlers.ofString());
            assertEquals(200, page.statusCode());
            assertTrue(page.body().contains("WebSocket Chat Demo For Java"));
        }
    }

    private static final class FakeService implements ChatDemoService {
        private String lastSessionKey;
        private String lastMessage;

        @Override
        public GatewayStatus probeGateway() {
            return new GatewayStatus(true, "Gateway WebSocket connected", 3, "2026.3.28", List.of("connect", "chat.history", "chat.send"), List.of("connect.challenge", "chat"));
        }

        @Override
        public ChatHistoryResponse loadMessages(String sessionKey) {
            lastSessionKey = sessionKey;
            return new ChatHistoryResponse(
                sessionKey,
                List.of(
                    new DemoChatMessage("user", "ping", 1743330000000L),
                    new DemoChatMessage("assistant", "pong", 1743330001000L)
                )
            );
        }

        @Override
        public void streamChat(String sessionKey, String message, ChatEventSink sink) throws Exception {
            lastSessionKey = sessionKey;
            lastMessage = message;
            sink.onEvent("chat.started", Json.readTree("""
                {"runId":"run-1","sessionKey":"demo:web"}
                """));
            sink.onEvent("chat.delta", Json.readTree("""
                {"runId":"run-1","text":"pong"}
                """));
            sink.onEvent("chat.final", Json.readTree("""
                {"runId":"run-1","message":{"role":"assistant","content":"pong","timestamp":1743330001000}}
                """));
        }

        @Override
        public void close() {
        }
    }
}
