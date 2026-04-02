package ai.openclaw.demo.gateway;

import ai.openclaw.demo.model.DemoChatMessage;
import ai.openclaw.demo.util.Json;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

class GatewayDemoServiceTest {
    @Test
    void extractMessageTextReadsTextAndStructuredContent() throws Exception {
        assertEquals("pong", GatewayDemoService.extractMessageText(Json.readTree("""
            {"text":"pong"}
            """)));

        assertEquals("hello\n\nworld", GatewayDemoService.extractMessageText(Json.readTree("""
            {"content":[{"type":"output_text","text":"hello"},{"type":"output_text","text":"world"}]}
            """)));
    }

    @Test
    void normalizeMessageUsesFallbackRoleAndSkipsBlankContent() throws Exception {
        DemoChatMessage message = GatewayDemoService.normalizeMessage(Json.readTree("""
            {"content":[{"type":"output_text","text":"hello"}],"timestamp":1743330001000}
            """), "assistant");

        assertEquals("assistant", message.role());
        assertEquals("hello", message.content());
        assertEquals(1743330001000L, message.timestamp());

        assertNull(GatewayDemoService.normalizeMessage(Json.readTree("""
            {"content":[]}
            """), "assistant"));
    }
}
