import DOMPurify from "dompurify";
import { marked } from "marked";

import {
  applyGatewayEvent,
  appendUserMessage,
  createEmptySession,
  type ChatMessage,
  type ChatSessionState,
} from "./chat-state.js";
import { readSseStream, type ParsedSseMessage } from "./sse.js";

const STORAGE_KEY = "responses-chat-demo-session";

const messagesEl = document.getElementById("messages");
const statusEl = document.getElementById("status");
const formEl = document.getElementById("composer");
const inputEl = document.getElementById("message-input") as HTMLTextAreaElement | null;
const sendBtnEl = document.getElementById("send-button") as HTMLButtonElement | null;
const clearBtnEl = document.getElementById("clear-button") as HTMLButtonElement | null;

if (!messagesEl || !statusEl || !formEl || !inputEl || !sendBtnEl || !clearBtnEl) {
  throw new Error("Required DOM nodes are missing");
}

let state = loadSession();
let inFlight = false;

function loadSession(): ChatSessionState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return createEmptySession();
    }

    const parsed = JSON.parse(raw) as ChatSessionState;
    if (!Array.isArray(parsed.messages)) {
      return createEmptySession();
    }

    return parsed;
  } catch {
    return createEmptySession();
  }
}

function saveSession(session: ChatSessionState): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
}

function setStatus(text: string, kind: "idle" | "busy" | "error" = "idle"): void {
  statusEl.textContent = text;
  statusEl.dataset.kind = kind;
}

function renderMessageContent(message: ChatMessage): string {
  if (message.role === "assistant") {
    return DOMPurify.sanitize(marked.parse(message.content || ""));
  }

  const div = document.createElement("div");
  div.textContent = message.content;
  return div.innerHTML.replace(/\n/g, "<br />");
}

function render(): void {
  messagesEl.innerHTML = "";

  if (state.messages.length === 0) {
    messagesEl.innerHTML = `
      <div class="empty-state">
        <h2>OpenResponses Chat Demo</h2>
        <p>输入一条消息，页面会通过本地 Node 代理转发到 OpenClaw Gateway 的 <code>/v1/responses</code>，并用 SSE 实时渲染回复。</p>
      </div>
    `;
    return;
  }

  for (const message of state.messages) {
    const article = document.createElement("article");
    article.className = `message ${message.role}`;
    article.dataset.status = message.status;
    article.innerHTML = `
      <div class="message-meta">
        <span>${message.role === "user" ? "你" : message.role === "assistant" ? "OpenClaw" : "系统"}</span>
        <span class="message-status">${message.status}</span>
      </div>
      <div class="message-body">${renderMessageContent(message)}</div>
    `;
    messagesEl.appendChild(article);
  }

  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function persistAndRender(nextState: ChatSessionState): void {
  state = nextState;
  saveSession(state);
  render();
}

function setBusy(isBusy: boolean): void {
  inFlight = isBusy;
  sendBtnEl.disabled = isBusy;
  clearBtnEl.disabled = isBusy;
  inputEl.disabled = isBusy;
}

function handleSseMessage(message: ParsedSseMessage): void {
  if (message.data === "[DONE]") {
    return;
  }

  let payload: unknown = {};
  try {
    payload = JSON.parse(message.data);
  } catch {
    payload = { message: message.data };
  }

  persistAndRender(
    applyGatewayEvent(state, {
      type: message.event,
      payload,
    }),
  );
}

async function sendMessage(text: string): Promise<void> {
  setBusy(true);
  setStatus("正在请求 OpenClaw...", "busy");
  persistAndRender(appendUserMessage(state, text));

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: text,
        previousResponseId: state.previousResponseId,
      }),
    });

    if (!response.ok) {
      const payload = await response.json().catch(() => null) as { error?: { message?: string } } | null;
      throw new Error(payload?.error?.message ?? `请求失败: ${response.status}`);
    }

    if (!response.body) {
      throw new Error("响应未返回可读取的流");
    }

    await readSseStream(response.body, handleSseMessage);
    setStatus("已完成", "idle");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    persistAndRender(
      applyGatewayEvent(state, {
        type: "response.failed",
        payload: {
          error: {
            message,
          },
        },
      }),
    );
    setStatus(message, "error");
  } finally {
    setBusy(false);
  }
}

formEl.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = inputEl.value.trim();
  if (!text || inFlight) {
    return;
  }

  inputEl.value = "";
  await sendMessage(text);
});

inputEl.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    formEl.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
  }
});

clearBtnEl.addEventListener("click", () => {
  persistAndRender(createEmptySession());
  setStatus("会话已清空", "idle");
});

render();
setStatus("就绪", "idle");
