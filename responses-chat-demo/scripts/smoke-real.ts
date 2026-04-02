import { resolveDemoConfig } from "../src/config.js";

function redact(text: string): string {
  if (text.length <= 8) {
    return "********";
  }
  return `${text.slice(0, 4)}...${text.slice(-4)}`;
}

async function readOutputText(payload: any): Promise<string> {
  if (!payload || typeof payload !== "object") {
    return "";
  }

  if (typeof payload.output_text === "string") {
    return payload.output_text;
  }

  const output = Array.isArray(payload.output) ? payload.output : [];
  const chunks: string[] = [];

  for (const item of output) {
    const content = Array.isArray(item?.content) ? item.content : [];
    for (const part of content) {
      if (part?.type === "output_text" && typeof part?.text === "string") {
        chunks.push(part.text);
      }
    }
  }

  return chunks.join("");
}

async function main() {
  const config = resolveDemoConfig();

  if (!config.gatewayBaseUrl || !config.gatewayToken) {
    throw new Error("Gateway base URL or token is missing. Check /home/shen/.openclaw/openclaw.json or env overrides.");
  }

  console.log(`[smoke:real] Config source: ${config.configSource}`);
  console.log(`[smoke:real] OpenClaw config: ${config.openClawConfigPath}`);
  console.log(`[smoke:real] Gateway base URL: ${config.gatewayBaseUrl}`);
  console.log(`[smoke:real] Token: ${redact(config.gatewayToken)}`);
  console.log(`[smoke:real] Operator scopes: ${config.operatorScopes.join(",")}`);
  console.log(`[smoke:real] Responses enabled in config: ${config.responsesEndpointEnabled}`);

  const modelsResponse = await fetch(new URL("/v1/models", config.gatewayBaseUrl), {
    headers: {
      "Authorization": `Bearer ${config.gatewayToken}`,
      "x-openclaw-scopes": config.operatorScopes.join(","),
    },
    signal: AbortSignal.timeout(5000),
  });

  if (!modelsResponse.ok) {
    throw new Error(`GET /v1/models failed with HTTP ${modelsResponse.status}`);
  }

  const modelsContentType = modelsResponse.headers.get("content-type") ?? "";
  if (!modelsContentType.includes("application/json")) {
    throw new Error(`GET /v1/models returned non-JSON content-type: ${modelsContentType || "(missing)"}`);
  }

  await modelsResponse.json();

  console.log("[smoke:real] GET /v1/models OK");

  const response = await fetch(new URL("/v1/responses", config.gatewayBaseUrl), {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${config.gatewayToken}`,
      "Content-Type": "application/json",
      "x-openclaw-scopes": config.operatorScopes.join(","),
      ...(config.agentId ? { "x-openclaw-agent-id": config.agentId } : {}),
      ...(config.backendModel ? { "x-openclaw-model": config.backendModel } : {}),
    },
    body: JSON.stringify({
      model: "openclaw",
      input: "ping",
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    if (response.status === 404) {
      throw new Error("POST /v1/responses returned 404. Enable gateway.http.endpoints.responses.enabled first.");
    }

    const text = await response.text();
    throw new Error(`POST /v1/responses failed with HTTP ${response.status}: ${text.slice(0, 200)}`);
  }

  const payload = await response.json();
  const outputText = await readOutputText(payload);

  console.log("[smoke:real] POST /v1/responses OK");
  console.log(`[smoke:real] Response id: ${payload?.id ?? "(missing)"}`);
  console.log(`[smoke:real] Output preview: ${outputText.slice(0, 160) || "(empty)"}`);
}

main().catch((error) => {
  console.error("[smoke:real] Failed");
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
