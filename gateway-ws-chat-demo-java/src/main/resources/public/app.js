const SESSION_STORAGE_KEY = "gateway-ws-chat-demo-java-session-key";
const FALLBACK_SESSION_KEY = "demo:websocket-chat";

const messagesEl = document.getElementById("messages");
const statusEl = document.getElementById("status");
const sessionKeyEl = document.getElementById("session-key");
const formEl = document.getElementById("composer");
const inputEl = document.getElementById("message-input");
const sendBtnEl = document.getElementById("send-button");
const newSessionBtnEl = document.getElementById("new-session-button");

if (!messagesEl || !statusEl || !sessionKeyEl || !formEl || !inputEl || !sendBtnEl || !newSessionBtnEl) {
  throw new Error("Required DOM nodes are missing");
}

let defaultSessionKey = FALLBACK_SESSION_KEY;
let inFlight = false;
let state = createEmptySession(FALLBACK_SESSION_KEY);

function createEmptySession(sessionKey) {
  return {
    sessionKey,
    messages: [],
    pendingAssistantId: null,
  };
}

function getStoredSessionKey() {
  try {
    const value = localStorage.getItem(SESSION_STORAGE_KEY);
    return typeof value === "string" && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

function setStoredSessionKey(sessionKey) {
  localStorage.setItem(SESSION_STORAGE_KEY, sessionKey);
}

function createFreshSessionKey(base) {
  return `${base}:${crypto.randomUUID().slice(0, 8)}`;
}

function setStatus(text, kind = "idle") {
  statusEl.textContent = text;
  statusEl.dataset.kind = kind;
}

function setBusy(nextBusy) {
  inFlight = nextBusy;
  sendBtnEl.disabled = nextBusy;
  newSessionBtnEl.disabled = nextBusy;
  inputEl.disabled = nextBusy;
}

function escapeHtml(value) {
  const div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

function renderMessageContent(message) {
  return escapeHtml(message.content || "").replace(/\n/g, "<br />");
}

function render() {
  sessionKeyEl.textContent = state.sessionKey;
  messagesEl.innerHTML = "";

  if (state.messages.length === 0) {
    messagesEl.innerHTML = `
      <div class="empty-state">
        <h2>Gateway WebSocket Chat Demo</h2>
        <p>输入一条消息，页面会通过本地 Java 服务接入 OpenClaw Gateway 的原生 WebSocket 协议，并消费 <code>chat.send</code> / <code>chat</code> 事件。</p>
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

function persistAndRender(nextState) {
  state = nextState;
  render();
}

function appendUserMessage(currentState, content) {
  return {
    ...currentState,
    messages: currentState.messages.concat({
      id: `user_${Math.random().toString(36).slice(2, 10)}`,
      role: "user",
      content,
      status: "done",
      timestamp: Date.now(),
    }),
  };
}

function ensurePendingAssistant(currentState) {
  if (currentState.pendingAssistantId) {
    return currentState;
  }

  const id = `assistant_${Math.random().toString(36).slice(2, 10)}`;
  return {
    ...currentState,
    pendingAssistantId: id,
    messages: currentState.messages.concat({
      id,
      role: "assistant",
      content: "",
      status: "streaming",
      timestamp: Date.now(),
    }),
  };
}

function updatePendingAssistant(currentState, updater) {
  if (!currentState.pendingAssistantId) {
    return currentState;
  }

  return {
    ...currentState,
    messages: currentState.messages.map((message) => {
      if (message.id !== currentState.pendingAssistantId) {
        return message;
      }
      return updater(message);
    }),
  };
}

function finalizePendingAssistant(currentState, message) {
  if (!currentState.pendingAssistantId) {
    return currentState;
  }

  const next = updatePendingAssistant(currentState, (pending) => ({
    ...pending,
    role: message && message.role ? message.role : pending.role,
    content: message && message.content ? message.content : pending.content,
    status: "done",
    timestamp: message && typeof message.timestamp === "number" ? message.timestamp : pending.timestamp,
  }));

  return {
    ...next,
    pendingAssistantId: null,
  };
}

function applyGatewayEvent(currentState, event) {
  switch (event.type) {
    case "chat.started":
      return ensurePendingAssistant(currentState);
    case "chat.delta": {
      const next = ensurePendingAssistant(currentState);
      return updatePendingAssistant(next, (message) => ({
        ...message,
        content: typeof event.payload?.text === "string" ? event.payload.text : "",
        status: "streaming",
      }));
    }
    case "chat.final":
      return finalizePendingAssistant(currentState, event.payload?.message);
    case "chat.aborted":
      return finalizePendingAssistant(currentState, event.payload?.message);
    case "chat.error": {
      const message = event.payload?.error?.message || event.payload?.message || "请求失败";
      if (currentState.pendingAssistantId) {
        const next = updatePendingAssistant(currentState, (pending) => ({
          ...pending,
          content: pending.content || message,
          status: "error",
        }));
        return {
          ...next,
          pendingAssistantId: null,
        };
      }

      return {
        ...currentState,
        messages: currentState.messages.concat({
          id: `system_${Math.random().toString(36).slice(2, 10)}`,
          role: "system",
          content: message,
          status: "error",
          timestamp: Date.now(),
        }),
      };
    }
    default:
      return currentState;
  }
}

function toUiMessages(payload) {
  const rawMessages = Array.isArray(payload.messages) ? payload.messages : [];
  return rawMessages
    .filter((message) => message && typeof message.content === "string" && message.content.trim())
    .map((message, index) => ({
      id: `history_${index}_${Math.random().toString(36).slice(2, 8)}`,
      role: message.role === "user" || message.role === "assistant" || message.role === "system"
        ? message.role
        : "assistant",
      content: message.content,
      status: "done",
      timestamp: typeof message.timestamp === "number" ? message.timestamp : null,
    }));
}

async function loadHistory(sessionKey) {
  const response = await fetch(`/api/messages?sessionKey=${encodeURIComponent(sessionKey)}`);
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.error?.message || `加载历史失败: ${response.status}`);
  }
  const payload = await response.json();
  persistAndRender({
    sessionKey,
    messages: toUiMessages(payload),
    pendingAssistantId: null,
  });
}

function createSseParser(onMessage) {
  let buffer = "";

  function parseBlock(block) {
    const trimmed = block.trim();
    if (!trimmed) {
      return null;
    }
    const lines = trimmed.split(/\r?\n/);
    let event = "message";
    const dataLines = [];
    for (const line of lines) {
      if (line.startsWith("event:")) {
        event = line.slice("event:".length).trim() || "message";
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trimStart());
      }
    }
    if (dataLines.length === 0) {
      return null;
    }
    return { event, data: dataLines.join("\n") };
  }

  return {
    push(chunk) {
      buffer += chunk.replace(/\r\n/g, "\n");
      while (true) {
        const boundaryIndex = buffer.indexOf("\n\n");
        if (boundaryIndex === -1) {
          break;
        }
        const block = buffer.slice(0, boundaryIndex);
        buffer = buffer.slice(boundaryIndex + 2);
        const message = parseBlock(block);
        if (message) {
          onMessage(message);
        }
      }
    },
    flush() {
      const message = parseBlock(buffer);
      if (message) {
        onMessage(message);
      }
      buffer = "";
    },
  };
}

async function readSseStream(stream, onMessage) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser(onMessage);
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        parser.push(decoder.decode(value, { stream: true }));
      }
    }
    parser.push(decoder.decode());
    parser.flush();
  } finally {
    reader.releaseLock();
  }
}

function handleSseMessage(message) {
  if (message.data === "[DONE]") {
    return;
  }

  let payload = {};
  try {
    payload = JSON.parse(message.data);
  } catch {
    payload = { message: message.data };
  }

  persistAndRender(applyGatewayEvent(state, {
    type: message.event,
    payload,
  }));
}

async function sendMessage(text) {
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
      const payload = await response.json().catch(() => null);
      throw new Error(payload?.error?.message || `请求失败: ${response.status}`);
    }

    if (!response.body) {
      throw new Error("响应未返回可读取的流");
    }

    await readSseStream(response.body, handleSseMessage);
    setStatus("已完成", "idle");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    persistAndRender(applyGatewayEvent(state, {
      type: "chat.error",
      payload: {
        error: {
          message,
        },
      },
    }));
    setStatus(message, "error");
  } finally {
    setBusy(false);
  }
}

async function bootstrap() {
  setStatus("正在检查 Gateway 连接...", "busy");
  try {
    const response = await fetch("/api/health");
    const health = await response.json();
    defaultSessionKey = health?.config?.defaultSessionKey?.trim() || FALLBACK_SESSION_KEY;
    const sessionKey = getStoredSessionKey() || defaultSessionKey;
    setStoredSessionKey(sessionKey);
    state = createEmptySession(sessionKey);
    render();
    await loadHistory(sessionKey);
    setStatus(health?.gateway?.detail || "就绪", health?.ok ? "idle" : "error");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    state = createEmptySession(getStoredSessionKey() || defaultSessionKey);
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

newSessionBtnEl.addEventListener("click", () => {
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
