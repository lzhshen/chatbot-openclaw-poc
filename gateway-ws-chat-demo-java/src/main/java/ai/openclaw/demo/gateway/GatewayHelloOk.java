package ai.openclaw.demo.gateway;

import java.util.List;

public record GatewayHelloOk(
    String type,
    int protocol,
    Server server,
    Features features,
    Auth auth
) {
    public record Server(
        String version,
        String connId
    ) {
    }

    public record Features(
        List<String> methods,
        List<String> events
    ) {
    }

    public record Auth(
        String deviceToken,
        String role,
        List<String> scopes,
        Long issuedAtMs
    ) {
    }
}
