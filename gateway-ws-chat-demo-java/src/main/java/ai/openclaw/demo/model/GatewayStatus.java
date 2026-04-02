package ai.openclaw.demo.model;

import java.util.List;

public record GatewayStatus(
    boolean connected,
    String detail,
    Integer protocol,
    String serverVersion,
    List<String> methods,
    List<String> events
) {
}
