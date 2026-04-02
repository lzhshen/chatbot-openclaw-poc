package ai.openclaw.demo.model;

import java.io.IOException;

public interface ChatEventSink {
    void onEvent(String event, Object payload) throws IOException;

    default boolean isClosed() {
        return false;
    }
}
