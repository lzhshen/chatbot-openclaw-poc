package ai.openclaw.demo.gateway;

import com.fasterxml.jackson.databind.JsonNode;

public record GatewayEventFrame(
    String event,
    JsonNode payload,
    Long seq,
    JsonNode stateVersion
) {
}
