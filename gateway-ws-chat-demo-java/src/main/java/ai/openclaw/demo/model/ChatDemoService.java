package ai.openclaw.demo.model;

public interface ChatDemoService extends AutoCloseable {
    GatewayStatus probeGateway();

    ChatHistoryResponse loadMessages(String sessionKey) throws Exception;

    void streamChat(String sessionKey, String message, ChatEventSink sink) throws Exception;

    @Override
    void close() throws Exception;
}
