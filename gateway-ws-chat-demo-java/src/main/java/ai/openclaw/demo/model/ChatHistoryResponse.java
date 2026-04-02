package ai.openclaw.demo.model;

import java.util.List;

public record ChatHistoryResponse(
    String sessionKey,
    List<DemoChatMessage> messages
) {
}
