package ai.openclaw.demo.config;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;

class OpenClawConfigLoaderTest {
    @TempDir
    Path tempDir;

    @Test
    void resolveDemoConfigReadsOpenClawFile() throws Exception {
        Path configPath = tempDir.resolve("openclaw.json");
        Files.writeString(configPath, """
            {
              "gateway": {
                "port": 18789,
                "auth": {
                  "mode": "token",
                  "token": "file-token"
                }
              },
              "agents": {
                "defaults": {
                  "model": {
                    "primary": "gpt-5.4"
                  }
                }
              }
            }
            """);

        DemoConfig config = OpenClawConfigLoader.resolveDemoConfig(Map.of(
            "OPENCLAW_CONFIG_PATH", configPath.toString()
        ));

        assertEquals("ws://127.0.0.1:18789", config.gatewayWsUrl());
        assertEquals("file-token", config.gatewayToken());
        assertEquals("openclaw.json", config.configSource());
        assertEquals("gpt-5.4", config.defaultAgentModel());
        assertEquals(tempDir.resolve("gateway-ws-chat-demo-java"), config.gatewayStateDir());
    }

    @Test
    void environmentOverridesFileValues() throws Exception {
        Path configPath = tempDir.resolve("openclaw.json");
        Files.writeString(configPath, """
            {
              "gateway": {
                "port": 18789,
                "auth": {
                  "mode": "token",
                  "token": "file-token"
                }
              }
            }
            """);

        DemoConfig config = OpenClawConfigLoader.resolveDemoConfig(Map.of(
            "OPENCLAW_CONFIG_PATH", configPath.toString(),
            "OPENCLAW_GATEWAY_WS_URL", "ws://127.0.0.1:29999",
            "OPENCLAW_GATEWAY_TOKEN", "env-token",
            "OPENCLAW_OPERATOR_SCOPES", "operator.read,operator.write,operator.debug",
            "OPENCLAW_DEMO_SESSION_KEY", "demo:java",
            "DEMO_PORT", "19123"
        ));

        assertEquals("ws://127.0.0.1:29999", config.gatewayWsUrl());
        assertEquals("env-token", config.gatewayToken());
        assertEquals(19123, config.port());
        assertEquals("environment + openclaw.json", config.configSource());
        assertEquals("demo:java", config.defaultSessionKey());
        assertEquals(3, config.operatorScopes().size());
        assertNotNull(config.openClawConfigPath());
    }
}
