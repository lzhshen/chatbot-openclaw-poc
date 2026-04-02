package ai.openclaw.demo.gateway;

import com.fasterxml.jackson.databind.JsonNode;

public class GatewayRequestError extends RuntimeException {
    private final String gatewayCode;
    private final JsonNode details;

    public GatewayRequestError(String code, String message, JsonNode details) {
        super(message == null || message.isBlank() ? "gateway request failed" : message);
        this.gatewayCode = code == null || code.isBlank() ? "UNKNOWN" : code;
        this.details = details;
    }

    public String gatewayCode() {
        return gatewayCode;
    }

    public JsonNode details() {
        return details;
    }
}
