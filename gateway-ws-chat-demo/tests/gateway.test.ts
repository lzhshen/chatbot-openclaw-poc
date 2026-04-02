import test from "node:test";
import assert from "node:assert/strict";

import { normalizeMessage } from "../src/gateway.js";

test("normalizeMessage ignores thinking blocks and only keeps visible text", () => {
  const message = normalizeMessage(
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "internal reasoning" },
        { type: "text", text: "visible reply" },
      ],
      timestamp: 1,
    },
    "assistant",
  );

  assert.deepEqual(message, {
    role: "assistant",
    content: "visible reply",
    timestamp: 1,
  });
});
