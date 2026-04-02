import test from "node:test";
import assert from "node:assert/strict";

import {
  applyGatewayEvent,
  appendUserMessage,
  createEmptySession,
  hydrateSession,
} from "../src/public/chat-state.ts";
import { createSseParser } from "../src/public/sse.ts";

test("SSE parser reconstructs split events", () => {
  const events: Array<{ event: string; data: string }> = [];
  const parser = createSseParser((message) => events.push(message));

  parser.push("event: chat.delta\ndata: {\"text\":\"Hel");
  parser.push("lo\"}\n\n");
  parser.push("data: [DONE]\n\n");
  parser.flush();

  assert.deepEqual(events, [
    {
      event: "chat.delta",
      data: "{\"text\":\"Hello\"}",
    },
    {
      event: "message",
      data: "[DONE]",
    },
  ]);
});

test("chat state applies started, delta and final events", () => {
  let state = createEmptySession("demo:websocket-chat");
  state = appendUserMessage(state, "你好");
  state = applyGatewayEvent(state, { type: "chat.started", payload: { runId: "run_1" } });
  state = applyGatewayEvent(state, {
    type: "chat.delta",
    payload: { text: "世界" },
  });
  state = applyGatewayEvent(state, {
    type: "chat.final",
    payload: {
      message: {
        role: "assistant",
        content: "世界，来自 Gateway",
        timestamp: 123,
      },
    },
  });

  assert.equal(state.messages.at(-1)?.content, "世界，来自 Gateway");
  assert.equal(state.messages.at(-1)?.status, "done");
  assert.equal(state.pendingAssistantId, null);
  assert.equal(state.activeRunId, null);
});

test("hydrateSession replaces visible messages for a session", () => {
  const next = hydrateSession("demo:restored", [
    {
      id: "history_1",
      role: "assistant",
      content: "restored",
      status: "done",
      timestamp: 1,
    },
  ]);

  assert.equal(next.sessionKey, "demo:restored");
  assert.equal(next.messages.length, 1);
  assert.equal(next.messages[0]?.content, "restored");
});
