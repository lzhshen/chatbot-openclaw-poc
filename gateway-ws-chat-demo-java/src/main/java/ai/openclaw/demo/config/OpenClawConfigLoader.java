package ai.openclaw.demo.config;

import ai.openclaw.demo.util.Json;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

public final class OpenClawConfigLoader {
    public static final int DEFAULT_DEMO_PORT = 19097;
    public static final List<String> DEFAULT_OPERATOR_SCOPES = List.of("operator.read", "operator.write");
    public static final String DEFAULT_SESSION_KEY = "demo:websocket-chat";
    public static final String DEFAULT_STATE_DIR_NAME = "gateway-ws-chat-demo-java";

    private OpenClawConfigLoader() {
    }

    public static Path defaultOpenClawConfigDir() {
        return Path.of(System.getProperty("user.home"), ".openclaw");
    }

    public static Path resolveOpenClawConfigPath(Map<String, String> env) {
        String explicitPath = firstNonEmpty(env.get("OPENCLAW_CONFIG_PATH"));
        if (explicitPath != null) {
            return Path.of(explicitPath);
        }

        String configDir = firstNonEmpty(env.get("OPENCLAW_CONFIG_DIR"));
        if (configDir != null) {
            return Path.of(configDir, "openclaw.json");
        }

        return defaultOpenClawConfigDir().resolve("openclaw.json");
    }

    public static OpenClawFileConfig loadOpenClawFileConfig(Map<String, String> env) {
        Path path = resolveOpenClawConfigPath(env);
        if (!Files.exists(path)) {
            return null;
        }

        try {
            return Json.readValue(Files.readString(path), OpenClawFileConfig.class);
        } catch (IOException exception) {
            throw new IllegalStateException("Failed to read OpenClaw config: " + path, exception);
        }
    }

    public static DemoConfig resolveDemoConfig() {
        return resolveDemoConfig(System.getenv());
    }

    public static DemoConfig resolveDemoConfig(Map<String, String> env) {
        Path openClawConfigPath = resolveOpenClawConfigPath(env);
        Path openClawConfigDir = openClawConfigPath.getParent() == null
            ? defaultOpenClawConfigDir()
            : openClawConfigPath.getParent();
        OpenClawFileConfig fileConfig = loadOpenClawFileConfig(env);

        Integer fileGatewayPort = fileConfig != null && fileConfig.gateway != null ? fileConfig.gateway.port : null;
        String fileGatewayToken =
            fileConfig != null
                && fileConfig.gateway != null
                && fileConfig.gateway.auth != null
                && "token".equals(fileConfig.gateway.auth.mode)
                ? firstNonEmpty(fileConfig.gateway.auth.token)
                : null;
        String fileDefaultModel =
            fileConfig != null
                && fileConfig.agents != null
                && fileConfig.agents.defaults != null
                && fileConfig.agents.defaults.model != null
                ? firstNonEmpty(fileConfig.agents.defaults.model.primary)
                : null;

        String gatewayWsUrl = firstNonEmpty(
            env.get("OPENCLAW_GATEWAY_WS_URL"),
            fileGatewayPort != null ? "ws://127.0.0.1:" + fileGatewayPort : null
        );
        if (gatewayWsUrl == null) {
            gatewayWsUrl = "ws://127.0.0.1:18789";
        }

        String gatewayToken = firstNonEmpty(env.get("OPENCLAW_GATEWAY_TOKEN"), fileGatewayToken);
        if (gatewayToken == null) {
            gatewayToken = "";
        }

        List<String> operatorScopes = parseScopes(firstNonEmpty(env.get("OPENCLAW_OPERATOR_SCOPES")));
        String defaultSessionKey = firstNonEmpty(env.get("OPENCLAW_DEMO_SESSION_KEY"));
        if (defaultSessionKey == null) {
            defaultSessionKey = DEFAULT_SESSION_KEY;
        }

        String stateDir = firstNonEmpty(env.get("OPENCLAW_DEMO_STATE_DIR"));
        Path gatewayStateDir = stateDir != null
            ? Path.of(stateDir)
            : openClawConfigDir.resolve(DEFAULT_STATE_DIR_NAME);

        String configSource = "environment";
        if (!hasText(env.get("OPENCLAW_GATEWAY_WS_URL")) && !hasText(env.get("OPENCLAW_GATEWAY_TOKEN")) && fileConfig != null) {
            configSource = "openclaw.json";
        } else if (fileConfig != null) {
            configSource = "environment + openclaw.json";
        }

        return new DemoConfig(
            asPort(env.get("DEMO_PORT"), DEFAULT_DEMO_PORT),
            gatewayWsUrl,
            gatewayToken,
            List.copyOf(operatorScopes),
            defaultSessionKey,
            gatewayStateDir,
            openClawConfigDir,
            openClawConfigPath,
            configSource,
            fileDefaultModel
        );
    }

    private static List<String> parseScopes(String raw) {
        if (!hasText(raw)) {
            return DEFAULT_OPERATOR_SCOPES;
        }

        List<String> scopes = new ArrayList<>();
        for (String part : raw.split(",")) {
            if (hasText(part)) {
                scopes.add(part.trim());
            }
        }
        return scopes.isEmpty() ? DEFAULT_OPERATOR_SCOPES : scopes;
    }

    private static int asPort(String value, int fallback) {
        if (!hasText(value)) {
            return fallback;
        }
        try {
            int parsed = Integer.parseInt(value.trim());
            return parsed > 0 ? parsed : fallback;
        } catch (NumberFormatException ignored) {
            return fallback;
        }
    }

    private static String firstNonEmpty(String... values) {
        for (String value : values) {
            if (hasText(value)) {
                return value.trim();
            }
        }
        return null;
    }

    private static boolean hasText(String value) {
        return value != null && !value.trim().isEmpty();
    }
}
