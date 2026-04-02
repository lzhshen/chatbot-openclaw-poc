import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdtempSync } from "node:fs";
import { once } from "node:events";

import { WebSocketServer } from "ws";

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

async function createMockGateway() {
  const observed = {
    connect: null as Record<string, unknown> | null,
    send: null as Record<string, unknown> | null,
    history: null as Record<string, unknown> | null,
  };

  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(wss, "listening");
  const address = wss.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to resolve websocket address");
  }

  wss.on("connection", (socket) => {
    socket.send(JSON.stringify({
      type: "event",
      event: "connect.challenge",
      payload: { nonce: "nonce-1" },
    }));

    socket.on("message", (raw) => {
      const frame = JSON.parse(raw.toString()) as {
        id: string;
        method: string;
        params?: Record<string, unknown>;
      };

      if (frame.method === "connect") {
        observed.connect = frame.params ?? null;
        socket.send(JSON.stringify({
          type: "res",
          id: frame.id,
          ok: true,
          payload: {
            type: "hello-ok",
            protocol: 3,
            server: { version: "test-gateway", connId: "conn-1" },
            features: {
              methods: ["chat.history", "chat.send"],
              events: ["chat"],
            },
            auth: {
              deviceToken: "device-token-1",
              role: "operator",
              scopes: ["operator.read", "operator.write"],
              issuedAtMs: 1,
            },
            policy: {
              tickIntervalMs: 15000,
            },
          },
        }));
        return;
      }

      if (frame.method === "chat.history") {
        observed.history = frame.params ?? null;
        socket.send(JSON.stringify({
          type: "res",
          id: frame.id,
          ok: true,
          payload: {
            sessionKey: frame.params?.sessionKey,
            messages: [
              {
                role: "user",
                content: [{ type: "text", text: "hello" }],
                timestamp: 1,
              },
              {
                role: "assistant",
                content: [{ type: "text", text: "world" }],
                timestamp: 2,
              },
            ],
          },
        }));
        return;
      }

      if (frame.method === "chat.send") {
        observed.send = frame.params ?? null;
        const runId = String(frame.params?.idempotencyKey ?? "");
        const sessionKey = String(frame.params?.sessionKey ?? "");

        socket.send(JSON.stringify({
          type: "res",
          id: frame.id,
          ok: true,
          payload: {
            runId,
            status: "started",
          },
        }));

        socket.send(JSON.stringify({
          type: "event",
          event: "chat",
          payload: {
            runId,
            sessionKey,
            state: "delta",
            message: {
              role: "assistant",
              content: [{ type: "text", text: "Hello" }],
              timestamp: 3,
            },
          },
        }));

        socket.send(JSON.stringify({
          type: "event",
          event: "chat",
          payload: {
            runId,
            sessionKey,
            state: "final",
            message: {
              role: "assistant",
              content: [{ type: "text", text: "Hello from gateway" }],
              timestamp: 4,
            },
          },
        }));
      }
    });
  });

  return {
    url: `ws://127.0.0.1:${address.port}`,
    observed,
    async close() {
      await new Promise<void>((resolve, reject) => {
        wss.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    },
  };
}

function makeConfig(gatewayWsUrl: string): DemoConfig {
  return {
    port: 0,
    gatewayWsUrl,
    gatewayToken: "test-token",
    operatorScopes: ["operator.read", "operator.write"],
    defaultSessionKey: "demo:websocket-chat",
    gatewayStateDir: mkdtempSync(path.join(os.tmpdir(), "gateway-ws-chat-demo-state-")),
    openClawConfigDir: "/tmp",
    openClawConfigPath: "/tmp/openclaw.json",
    configSource: "test",
    defaultAgentModel: null,
  };
}

test("GET /api/messages proxies chat.history over gateway websocket", async () => {
  const gateway = await createMockGateway();
  const { app, service } = createApp(makeConfig(gateway.url));
  const appServer = http.createServer(app);
  const appPort = await listen(appServer);

  const response = await fetch(
    `http://127.0.0.1:${appPort}/api/messages?sessionKey=${encodeURIComponent("demo:test")}`,
  );
  const payload = await response.json() as {
    sessionKey: string;
    messages: Array<{ content: string }>;
  };

  assert.equal(response.status, 200);
  assert.equal(payload.sessionKey, "demo:test");
  assert.deepEqual(payload.messages.map((message) => message.content), ["hello", "world"]);
  assert.equal(gateway.observed.history?.sessionKey, "demo:test");
  assert.equal(gateway.observed.connect?.role, "operator");
  assert.deepEqual(gateway.observed.connect?.scopes, ["operator.read", "operator.write"]);
  assert.equal((gateway.observed.connect?.auth as { token?: string } | undefined)?.token, "test-token");

  appServer.close();
  await service.close();
  await gateway.close();
});

test("POST /api/chat streams gateway chat events as SSE", async () => {
  const gateway = await createMockGateway();
  const { app, service } = createApp(makeConfig(gateway.url));
  const appServer = http.createServer(app);
  const appPort = await listen(appServer);

  const response = await fetch(`http://127.0.0.1:${appPort}/api/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: "hi",
      sessionKey: "demo:chat",
    }),
  });

  const text = await response.text();

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /text\/event-stream/);
  assert.match(text, /event: chat\.started/);
  assert.match(text, /event: chat\.delta/);
  assert.match(text, /event: chat\.final/);
  assert.match(text, /Hello from gateway/);
  assert.match(text, /\[DONE\]/);
  assert.equal(gateway.observed.send?.sessionKey, "demo:chat");
  assert.equal(gateway.observed.send?.message, "hi");
  assert.equal(gateway.observed.send?.deliver, false);
  assert.equal(typeof gateway.observed.send?.idempotencyKey, "string");

  appServer.close();
  await service.close();
  await gateway.close();
});
