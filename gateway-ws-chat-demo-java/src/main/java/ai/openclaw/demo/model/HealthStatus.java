package ai.openclaw.demo.model;

import java.util.List;

public record HealthStatus(
    boolean ok,
    ConfigSnapshot config,
    GatewayStatus gateway
) {
    public record ConfigSnapshot(
        String gatewayWsUrl,
        List<String> operatorScopes,
        String defaultSessionKey,
        String gatewayStateDir,
        String openClawConfigPath,
        String configSource,
        String defaultAgentModel,
        boolean tokenConfigured
    ) {
    }
}
