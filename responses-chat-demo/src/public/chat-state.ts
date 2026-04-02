export type ChatRole = "user" | "assistant" | "system";
export type ChatStatus = "streaming" | "done" | "error";

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  status: ChatStatus;
}

export interface ChatSessionState {
  messages: ChatMessage[];
  previousResponseId: string | null;
  pendingAssistantId: string | null;
}

export interface GatewayEvent {
  type: string;
  payload?: unknown;
}

function createId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function extractTextDelta(payload: unknown): string {
  if (!payload || typeof payload !== "object") {
    return "";
  }

  const record = payload as Record<string, unknown>;
  if (typeof record.delta === "string") {
    return record.delta;
  }
  if (typeof record.text === "string") {
    return record.text;
  }
  if (record.part && typeof record.part === "object") {
    const part = record.part as Record<string, unknown>;
    if (typeof part.text === "string") {
      return part.text;
    }
  }

  return "";
}

export function extractResponseId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const record = payload as Record<string, unknown>;
  if (typeof record.id === "string") {
    return record.id;
  }
  if (record.response && typeof record.response === "object") {
    const response = record.response as Record<string, unknown>;
    if (typeof response.id === "string") {
      return response.id;
    }
  }

  return null;
}

export function extractErrorMessage(payload: unknown): string {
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

export function createEmptySession(): ChatSessionState {
  return {
    messages: [],
    previousResponseId: null,
    pendingAssistantId: null,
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
  };

  return {
    ...state,
    messages: [...state.messages, message],
    pendingAssistantId: message.id,
  };
}

export function appendUserMessage(state: ChatSessionState, content: string): ChatSessionState {
  const nextMessage: ChatMessage = {
    id: createId("user"),
    role: "user",
    content,
    status: "done",
  };

  return {
    ...state,
    messages: [...state.messages, nextMessage],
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

export function applyGatewayEvent(state: ChatSessionState, event: GatewayEvent): ChatSessionState {
  switch (event.type) {
    case "response.created":
      return ensurePendingAssistant(state);

    case "response.output_text.delta": {
      const withAssistant = ensurePendingAssistant(state);
      const delta = extractTextDelta(event.payload);
      if (!delta) {
        return withAssistant;
      }

      return updatePendingAssistant(withAssistant, (message) => ({
        ...message,
        content: `${message.content}${delta}`,
        status: "streaming",
      }));
    }

    case "response.output_text.done":
      return {
        ...updatePendingAssistant(state, (message) => ({
          ...message,
          status: "done",
        })),
        pendingAssistantId: null,
      };

    case "response.completed":
      return {
        ...updatePendingAssistant(state, (message) => ({
          ...message,
          status: "done",
        })),
        previousResponseId: extractResponseId(event.payload) ?? state.previousResponseId,
        pendingAssistantId: null,
      };

    case "response.failed": {
      const errorMessage = extractErrorMessage(event.payload);
      if (state.pendingAssistantId) {
        return {
          ...updatePendingAssistant(state, (message) => ({
            ...message,
            content: message.content || errorMessage,
            status: "error",
          })),
          pendingAssistantId: null,
        };
      }

      return {
        ...state,
        messages: [
          ...state.messages,
          {
            id: createId("system"),
            role: "system",
            content: errorMessage,
            status: "error",
          },
        ],
      };
    }

    default:
      return state;
  }
}
