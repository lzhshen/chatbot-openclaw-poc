import test from "node:test";
import assert from "node:assert/strict";

import {
  applyGatewayEvent,
  appendUserMessage,
  createEmptySession,
} from "../src/public/chat-state.ts";
import { createSseParser } from "../src/public/sse.ts";

test("SSE parser reconstructs split events", () => {
  const events: Array<{ event: string; data: string }> = [];
  const parser = createSseParser((message) => events.push(message));

  parser.push("event: response.output_text.delta\ndata: {\"delta\":\"Hel");
  parser.push("lo\"}\n\n");
  parser.push("data: [DONE]\n\n");
  parser.flush();

  assert.deepEqual(events, [
    {
      event: "response.output_text.delta",
      data: "{\"delta\":\"Hello\"}",
    },
    {
      event: "message",
      data: "[DONE]",
    },
  ]);
});

test("chat state appends delta and stores previous response id on completion", () => {
  let state = createEmptySession();
  state = appendUserMessage(state, "你好");
  state = applyGatewayEvent(state, { type: "response.created", payload: {} });
  state = applyGatewayEvent(state, {
    type: "response.output_text.delta",
    payload: { delta: "世界" },
  });
  state = applyGatewayEvent(state, {
    type: "response.completed",
    payload: { response: { id: "resp_123" } },
  });

  assert.equal(state.messages.at(-1)?.content, "世界");
  assert.equal(state.messages.at(-1)?.status, "done");
  assert.equal(state.previousResponseId, "resp_123");
});

test("chat state reset clears messages and response id", () => {
  const state = createEmptySession();
  const next = appendUserMessage(state, "hi");

  assert.equal(next.messages.length, 1);
  assert.equal(createEmptySession().messages.length, 0);
  assert.equal(createEmptySession().previousResponseId, null);
});
