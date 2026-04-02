package ai.openclaw.demo.config;

import java.nio.file.Path;
import java.util.List;

public record DemoConfig(
    int port,
    String gatewayWsUrl,
    String gatewayToken,
    List<String> operatorScopes,
    String defaultSessionKey,
    Path gatewayStateDir,
    Path openClawConfigDir,
    Path openClawConfigPath,
    String configSource,
    String defaultAgentModel
) {
}
