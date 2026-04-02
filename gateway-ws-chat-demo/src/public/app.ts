import DOMPurify from "dompurify";
import { marked } from "marked";

import {
  applyGatewayEvent,
  appendUserMessage,
  createEmptySession,
  hydrateSession,
  type ChatMessage,
  type ChatSessionState,
} from "./chat-state.js";
import { readSseStream, type ParsedSseMessage } from "./sse.js";

const SESSION_STORAGE_KEY = "gateway-ws-chat-demo-session-key";
const FALLBACK_SESSION_KEY = "demo:websocket-chat";

const messagesEl = document.getElementById("messages");
const statusEl = document.getElementById("status");
const sessionKeyEl = document.getElementById("session-key");
const formEl = document.getElementById("composer");
const inputEl = document.getElementById("message-input") as HTMLTextAreaElement | null;
const sendBtnEl = document.getElementById("send-button") as HTMLButtonElement | null;
const newSessionBtnEl = document.getElementById("new-session-button") as HTMLButtonElement | null;

if (!messagesEl || !statusEl || !sessionKeyEl || !formEl || !inputEl || !sendBtnEl || !newSessionBtnEl) {
  throw new Error("Required DOM nodes are missing");
}

type HealthResponse = {
  ok: boolean;
  config?: {
    defaultSessionKey?: string;
  };
  gateway?: {
    detail?: string;
  };
};

type MessagesResponse = {
  sessionKey?: string;
  messages?: Array<{
    role?: "user" | "assistant" | "system";
    content?: string;
    timestamp?: number | null;
  }>;
};

let state = createEmptySession(FALLBACK_SESSION_KEY);
let inFlight = false;
let defaultSessionKey = FALLBACK_SESSION_KEY;

function getStoredSessionKey(): string | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    return typeof raw === "string" && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

function setStoredSessionKey(sessionKey: string): void {
  localStorage.setItem(SESSION_STORAGE_KEY, sessionKey);
}

function createFreshSessionKey(base: string): string {
  return `${base}:${crypto.randomUUID().slice(0, 8)}`;
}

function setStatus(text: string, kind: "idle" | "busy" | "error" = "idle"): void {
  statusEl.textContent = text;
  statusEl.dataset.kind = kind;
}

function setBusy(isBusy: boolean): void {
  inFlight = isBusy;
  sendBtnEl.disabled = isBusy;
  newSessionBtnEl.disabled = isBusy;
  inputEl.disabled = isBusy;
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
  sessionKeyEl.textContent = state.sessionKey;
  messagesEl.innerHTML = "";

  if (state.messages.length === 0) {
    messagesEl.innerHTML = `
      <div class="empty-state">
        <h2>Gateway WebSocket Chat Demo</h2>
        <p>输入一条消息，页面会通过本地 Node 服务接入 OpenClaw Gateway 的原生 WebSocket 协议，并消费 <code>chat.send</code> / <code>chat</code> 事件。</p>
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
  render();
}

function toUiMessages(payload: MessagesResponse): ChatMessage[] {
  const rawMessages = Array.isArray(payload.messages) ? payload.messages : [];
  return rawMessages
    .filter((message) => message && typeof message.content === "string" && message.content.trim())
    .map((message, index) => ({
      id: `history_${index}_${Math.random().toString(36).slice(2, 8)}`,
      role: message.role === "user" || message.role === "assistant" || message.role === "system"
        ? message.role
        : "assistant",
      content: message.content!,
      status: "done" as const,
      timestamp: typeof message.timestamp === "number" ? message.timestamp : null,
    }));
}

async function loadHistory(sessionKey: string): Promise<void> {
  const response = await fetch(`/api/messages?sessionKey=${encodeURIComponent(sessionKey)}`);
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(payload?.error?.message ?? `加载历史失败: ${response.status}`);
  }

  const payload = await response.json() as MessagesResponse;
  persistAndRender(hydrateSession(sessionKey, toUiMessages(payload)));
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
  setStatus("正在通过 Gateway WebSocket 请求 OpenClaw...", "busy");
  persistAndRender(appendUserMessage(state, text));

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: text,
        sessionKey: state.sessionKey,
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
        type: "chat.error",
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

async function bootstrap(): Promise<void> {
  setStatus("正在检查 Gateway 连接...", "busy");
  try {
    const healthResponse = await fetch("/api/health");
    const health = await healthResponse.json() as HealthResponse;
    defaultSessionKey = health.config?.defaultSessionKey?.trim() || FALLBACK_SESSION_KEY;
    const sessionKey = getStoredSessionKey() ?? defaultSessionKey;
    setStoredSessionKey(sessionKey);
    state = createEmptySession(sessionKey);
    render();
    await loadHistory(sessionKey);
    setStatus(health.gateway?.detail || "就绪", health.ok ? "idle" : "error");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    state = createEmptySession(getStoredSessionKey() ?? defaultSessionKey);
    render();
    setStatus(message, "error");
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

newSessionBtnEl.addEventListener("click", async () => {
  if (inFlight) {
    return;
  }

  const nextSessionKey = createFreshSessionKey(defaultSessionKey);
  setStoredSessionKey(nextSessionKey);
  persistAndRender(createEmptySession(nextSessionKey));
  setStatus("已切换到新会话", "idle");
});

render();
void bootstrap();
