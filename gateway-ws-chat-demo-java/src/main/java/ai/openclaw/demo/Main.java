package ai.openclaw.demo;

import ai.openclaw.demo.config.DemoConfig;
import ai.openclaw.demo.config.OpenClawConfigLoader;
import ai.openclaw.demo.gateway.GatewayDemoService;
import ai.openclaw.demo.model.GatewayStatus;
import ai.openclaw.demo.server.DemoHttpServer;
import ai.openclaw.demo.util.Json;

import java.util.concurrent.CountDownLatch;

public final class Main {
    private Main() {
    }

    public static void main(String[] args) throws Exception {
        String command = args.length == 0 ? "server" : args[0].trim();
        DemoConfig config = OpenClawConfigLoader.resolveDemoConfig();

        switch (command) {
            case "server" -> runServer(config);
            case "health" -> runHealth(config);
            case "smoke-real" -> runSmoke(config);
            case "help", "--help", "-h" -> printUsage();
            default -> {
                System.err.println("Unknown command: " + command);
                printUsage();
                System.exit(1);
            }
        }
    }

    private static void runServer(DemoConfig config) throws Exception {
        DemoHttpServer server = DemoHttpServer.start(config);
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            try {
                server.close();
            } catch (Exception ignored) {
                // Ignore shutdown failures.
            }
        }));

        System.out.printf("[gateway-ws-chat-demo-java] Listening on http://127.0.0.1:%d%n", server.port());
        System.out.printf("[gateway-ws-chat-demo-java] Gateway websocket URL: %s%n", config.gatewayWsUrl());
        System.out.printf("[gateway-ws-chat-demo-java] OpenClaw config: %s%n", config.openClawConfigPath());
        System.out.printf("[gateway-ws-chat-demo-java] Default session key: %s%n", config.defaultSessionKey());

        new CountDownLatch(1).await();
    }

    private static void runHealth(DemoConfig config) throws Exception {
        try (GatewayDemoService service = new GatewayDemoService(config)) {
            GatewayStatus health = service.probeGateway();
            System.out.println(Json.writePrettyString(health));
        }
    }

    private static void runSmoke(DemoConfig config) throws Exception {
        String sessionKey = config.defaultSessionKey() + ":smoke:" + Long.toString(System.currentTimeMillis(), 36);
        try (GatewayDemoService service = new GatewayDemoService(config)) {
            System.out.printf("[smoke-real] OpenClaw config: %s%n", config.openClawConfigPath());
            System.out.printf("[smoke-real] Gateway websocket URL: %s%n", config.gatewayWsUrl());
            System.out.printf("[smoke-real] Default session key: %s%n", config.defaultSessionKey());
            System.out.printf("[smoke-real] Smoke session key: %s%n", sessionKey);
            System.out.printf("[smoke-real] Operator scopes: %s%n", String.join(",", config.operatorScopes()));

            GatewayStatus health = service.probeGateway();
            if (!health.connected()) {
                throw new IllegalStateException(health.detail());
            }
            System.out.printf("[smoke-real] Gateway connect OK (protocol=%s, version=%s)%n",
                health.protocol(),
                health.serverVersion() == null ? "unknown" : health.serverVersion());

            var history = service.loadMessages(sessionKey);
            System.out.printf("[smoke-real] chat.history OK (messages=%d)%n", history.messages().size());

            final StringBuilder finalText = new StringBuilder();
            final boolean[] sawDelta = {false};

            service.streamChat(sessionKey, "ping", (event, payload) -> {
                switch (event) {
                    case "chat.delta" -> {
                        String text = Json.MAPPER.valueToTree(payload).path("text").asText("");
                        if (!text.isBlank()) {
                            sawDelta[0] = true;
                        }
                    }
                    case "chat.final" -> {
                        String text = Json.MAPPER.valueToTree(payload).path("message").path("content").asText("");
                        finalText.setLength(0);
                        finalText.append(text);
                    }
                    case "chat.error" -> throw new IllegalStateException(
                        Json.MAPPER.valueToTree(payload).path("error").path("message").asText("chat.error"));
                    default -> {
                    }
                }
            });

            if (finalText.isEmpty()) {
                throw new IllegalStateException("smoke test did not receive a final assistant reply");
            }

            System.out.printf("[smoke-real] chat.send OK (delta=%s)%n", sawDelta[0] ? "yes" : "no");
            System.out.printf("[smoke-real] Final reply preview: %s%n", finalText.substring(0, Math.min(160, finalText.length())));
        }
    }

    private static void printUsage() {
        System.out.println("""
            Usage: java -jar gateway-ws-chat-demo-java.jar [server|health|smoke-real]

            Commands:
              server      Start the local web demo server (default)
              health      Probe the configured OpenClaw Gateway
              smoke-real  Run a real Gateway smoke test
            """);
    }
}
