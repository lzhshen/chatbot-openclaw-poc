import { resolveDemoConfig } from "../src/config.js";
import { GatewayDemoService } from "../src/gateway.js";

async function main() {
  const config = resolveDemoConfig();
  const service = new GatewayDemoService(config);
  const sessionKey = `${config.defaultSessionKey}:smoke:${Date.now().toString(36)}`;
  let finalText = "";
  let sawDelta = false;
  let sawError = false;

  try {
    console.log(`[smoke:real] Config source: ${config.configSource}`);
    console.log(`[smoke:real] OpenClaw config: ${config.openClawConfigPath}`);
    console.log(`[smoke:real] Gateway websocket URL: ${config.gatewayWsUrl}`);
    console.log(`[smoke:real] Default session key: ${config.defaultSessionKey}`);
    console.log(`[smoke:real] Smoke session key: ${sessionKey}`);
    console.log(`[smoke:real] Operator scopes: ${config.operatorScopes.join(",")}`);

    const health = await service.probeGateway();
    if (!health.connected) {
      throw new Error(health.detail);
    }

    console.log(`[smoke:real] Gateway connect OK (protocol=${health.protocol}, version=${health.serverVersion ?? "unknown"})`);

    const history = await service.loadMessages(sessionKey);
    console.log(`[smoke:real] chat.history OK (messages=${history.messages.length})`);

    await service.streamChat({
      sessionKey,
      message: "ping",
      onEvent(event, payload) {
        if (event === "chat.delta") {
          const text = typeof (payload as { text?: unknown }).text === "string"
            ? (payload as { text: string }).text
            : "";
          if (text) {
            sawDelta = true;
          }
          return;
        }

        if (event === "chat.final") {
          const message = (payload as { message?: { content?: unknown } }).message;
          if (message && typeof message.content === "string") {
            finalText = message.content;
          }
          return;
        }

        if (event === "chat.error") {
          sawError = true;
          const errorMessage = (payload as { error?: { message?: unknown } }).error?.message;
          throw new Error(typeof errorMessage === "string" ? errorMessage : "chat.error");
        }
      },
    });

    if (sawError) {
      throw new Error("smoke test received chat.error");
    }
    if (!finalText.trim()) {
      throw new Error("smoke test did not receive a final assistant reply");
    }

    console.log(`[smoke:real] chat.send OK (delta=${sawDelta ? "yes" : "no"})`);
    console.log(`[smoke:real] Final reply preview: ${finalText.slice(0, 160)}`);
  } finally {
    await service.close();
  }
}

main().catch((error) => {
  console.error("[smoke:real] Failed");
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
