export type ChatRole = "user" | "assistant" | "system";
export type ChatStatus = "streaming" | "done" | "error";

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  status: ChatStatus;
  timestamp: number | null;
}

export interface ChatSessionState {
  sessionKey: string;
  messages: ChatMessage[];
  pendingAssistantId: string | null;
  activeRunId: string | null;
}

export interface GatewayEvent {
  type: string;
  payload?: unknown;
}

function createId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function extractMessage(payload: unknown): {
  role: ChatRole;
  content: string;
  timestamp: number | null;
} | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const record = payload as Record<string, unknown>;
  const role = record.role === "user" || record.role === "assistant" || record.role === "system"
    ? record.role
    : "assistant";
  const content = typeof record.content === "string" ? record.content : "";
  if (!content.trim()) {
    return null;
  }

  return {
    role,
    content,
    timestamp: typeof record.timestamp === "number" ? record.timestamp : null,
  };
}

function extractErrorMessage(payload: unknown): string {
  if (!payload || typeof payload !== "object") {
    return "请求失败";
  }

  const record = payload as Record<string, unknown>;
  if (record.error && typeof record.error === "object") {
    const error = record.error as Record<string, unknown>;
    if (typeof error.message === "string" && error.message.trim()) {
      return error.message;
    }
  }
  if (typeof record.message === "string" && record.message.trim()) {
    return record.message;
  }
  return "请求失败";
}

export function createEmptySession(sessionKey: string): ChatSessionState {
  return {
    sessionKey,
    messages: [],
    pendingAssistantId: null,
    activeRunId: null,
  };
}

export function hydrateSession(sessionKey: string, messages: ChatMessage[]): ChatSessionState {
  return {
    sessionKey,
    messages,
    pendingAssistantId: null,
    activeRunId: null,
  };
}

function ensurePendingAssistant(state: ChatSessionState): ChatSessionState {
  if (state.pendingAssistantId) {
    return state;
  }

  const message: ChatMessage = {
    id: createId("assistant"),
    role: "assistant",
    content: "",
    status: "streaming",
    timestamp: Date.now(),
  };

  return {
    ...state,
    messages: [...state.messages, message],
    pendingAssistantId: message.id,
  };
}

function updatePendingAssistant(
  state: ChatSessionState,
  updater: (message: ChatMessage) => ChatMessage,
): ChatSessionState {
  if (!state.pendingAssistantId) {
    return state;
  }

  return {
    ...state,
    messages: state.messages.map((message) => {
      if (message.id !== state.pendingAssistantId) {
        return message;
      }
      return updater(message);
    }),
  };
}

export function appendUserMessage(state: ChatSessionState, content: string): ChatSessionState {
  const nextMessage: ChatMessage = {
    id: createId("user"),
    role: "user",
    content,
    status: "done",
    timestamp: Date.now(),
  };

  return {
    ...state,
    messages: [...state.messages, nextMessage],
  };
}

function finalizePendingAssistant(state: ChatSessionState, payload?: unknown): ChatSessionState {
  const normalized = extractMessage(payload);
  if (normalized && state.pendingAssistantId) {
    return {
      ...updatePendingAssistant(state, (message) => ({
        ...message,
        role: normalized.role,
        content: normalized.content,
        status: "done",
        timestamp: normalized.timestamp,
      })),
      pendingAssistantId: null,
      activeRunId: null,
    };
  }

  return {
    ...updatePendingAssistant(state, (message) => ({
      ...message,
      status: "done",
    })),
    pendingAssistantId: null,
    activeRunId: null,
  };
}

export function applyGatewayEvent(state: ChatSessionState, event: GatewayEvent): ChatSessionState {
  switch (event.type) {
    case "chat.started": {
      const payload = (event.payload ?? {}) as { runId?: unknown };
      return {
        ...ensurePendingAssistant(state),
        activeRunId: typeof payload.runId === "string" ? payload.runId : state.activeRunId,
      };
    }

    case "chat.delta": {
      const payload = (event.payload ?? {}) as { text?: unknown };
      const next = typeof payload.text === "string" ? payload.text : "";
      const withAssistant = ensurePendingAssistant(state);
      return updatePendingAssistant(withAssistant, (message) => ({
        ...message,
        content: next,
        status: "streaming",
      }));
    }

    case "chat.final":
      return finalizePendingAssistant(
        state,
        (event.payload as { message?: unknown } | undefined)?.message,
      );

    case "chat.aborted":
      return finalizePendingAssistant(
        state,
        (event.payload as { message?: unknown } | undefined)?.message,
      );

    case "chat.error": {
      const errorMessage = extractErrorMessage(event.payload);
      if (state.pendingAssistantId) {
        return {
          ...updatePendingAssistant(state, (message) => ({
            ...message,
            content: message.content || errorMessage,
            status: "error",
          })),
          pendingAssistantId: null,
          activeRunId: null,
        };
      }

      return {
        ...state,
        activeRunId: null,
        messages: [
          ...state.messages,
          {
            id: createId("system"),
            role: "system",
            content: errorMessage,
            status: "error",
            timestamp: Date.now(),
          },
        ],
      };
    }

    default:
      return state;
  }
}
