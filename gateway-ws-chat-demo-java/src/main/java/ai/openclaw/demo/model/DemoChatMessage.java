package ai.openclaw.demo.model;

public record DemoChatMessage(
    String role,
    String content,
    Long timestamp
) {
}
