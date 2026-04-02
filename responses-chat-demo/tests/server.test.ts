import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";

import { createApp } from "../src/server.js";
import type { DemoConfig } from "../src/types.js";

async function listen(server: http.Server): Promise<number> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to resolve listening address");
  }
  return address.port;
}

function makeConfig(gatewayBaseUrl: string): DemoConfig {
  return {
    port: 0,
    gatewayBaseUrl,
    gatewayToken: "test-token",
    agentId: "main",
    backendModel: null,
    operatorScopes: ["operator.read", "operator.write"],
    openClawConfigDir: "/tmp",
    openClawConfigPath: "/tmp/openclaw.json",
    configSource: "test",
    defaultAgentModel: null,
    responsesEndpointEnabled: true,
  };
}

test("POST /api/chat proxies request body and SSE stream", async () => {
  let observedBody = "";
  let observedAgentHeader = "";
  let observedScopesHeader = "";

  const upstreamServer = http.createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/responses") {
      response.writeHead(404).end();
      return;
    }

    observedAgentHeader = String(request.headers["x-openclaw-agent-id"] || "");
    observedScopesHeader = String(request.headers["x-openclaw-scopes"] || "");
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      observedBody += chunk;
    });
    request.on("end", () => {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write("event: response.output_text.delta\n");
      response.write("data: {\"delta\":\"hello\"}\n\n");
      response.write("event: response.completed\n");
      response.write("data: {\"response\":{\"id\":\"resp_123\"}}\n\n");
      response.write("data: [DONE]\n\n");
      response.end();
    });
  });

  const upstreamPort = await listen(upstreamServer);
  const appServer = http.createServer(createApp(makeConfig(`http://127.0.0.1:${upstreamPort}`)));
  const appPort = await listen(appServer);

  const response = await fetch(`http://127.0.0.1:${appPort}/api/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: "hi",
      previousResponseId: "prev_1",
    }),
  });

  const text = await response.text();

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /text\/event-stream/);
  assert.equal(observedAgentHeader, "main");
  assert.equal(observedScopesHeader, "operator.read,operator.write");
  assert.deepEqual(JSON.parse(observedBody), {
    model: "openclaw",
    stream: true,
    input: "hi",
    previous_response_id: "prev_1",
  });
  assert.match(text, /response\.output_text\.delta/);
  assert.match(text, /\[DONE\]/);

  appServer.close();
  upstreamServer.close();
});

test("POST /api/chat returns synthetic response.failed on upstream error", async () => {
  const upstreamServer = http.createServer((_request, response) => {
    response.writeHead(401, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: { message: "bad token" } }));
  });

  const upstreamPort = await listen(upstreamServer);
  const appServer = http.createServer(createApp(makeConfig(`http://127.0.0.1:${upstreamPort}`)));
  const appPort = await listen(appServer);

  const response = await fetch(`http://127.0.0.1:${appPort}/api/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: "hi",
    }),
  });

  const text = await response.text();

  assert.equal(response.status, 200);
  assert.match(text, /response\.failed/);
  assert.match(text, /bad token/);

  appServer.close();
  upstreamServer.close();
});
