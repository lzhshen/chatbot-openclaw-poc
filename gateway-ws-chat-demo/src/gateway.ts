import { randomUUID } from "node:crypto";

import { GatewayRequestError, GatewayRpcClient } from "./gateway-client.js";
import type { DemoChatMessage, DemoConfig, HealthStatus } from "./types.js";

type GatewayChatEventPayload = {
  runId?: unknown;
  sessionKey?: unknown;
  state?: unknown;
  message?: unknown;
  errorMessage?: unknown;
  stopReason?: unknown;
};

function normalizeRole(role: unknown, fallback: DemoChatMessage["role"]): DemoChatMessage["role"] {
  if (role === "user" || role === "assistant" || role === "system") {
    return role;
  }
  return fallback;
}

export function extractMessageText(message: unknown): string {
  if (!message || typeof message !== "object") {
    return "";
  }

  const record = message as Record<string, unknown>;
  if (typeof record.text === "string" && record.text.trim()) {
    return record.text;
  }

  const content = Array.isArray(record.content) ? record.content : [];
  const parts: string[] = [];

  for (const item of content) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const part = item as Record<string, unknown>;
    if (typeof part.text === "string" && part.text.trim()) {
      parts.push(part.text);
    }
  }

  return parts.join("\n\n").trim();
}

export function normalizeMessage(
  message: unknown,
  fallbackRole: DemoChatMessage["role"],
): DemoChatMessage | null {
  if (!message || typeof message !== "object") {
    return null;
  }

  const record = message as Record<string, unknown>;
  const content = extractMessageText(message);
  if (!content.trim()) {
    return null;
  }

  return {
    role: normalizeRole(record.role, fallbackRole),
    content,
    timestamp: typeof record.timestamp === "number" ? record.timestamp : null,
  };
}

function detailFromError(error: unknown): string {
  if (error instanceof GatewayRequestError) {
    return `${error.message} (${error.gatewayCode})`;
  }
  return error instanceof Error ? error.message : String(error);
}

export function isGatewayConfigured(config: DemoConfig): boolean {
  return Boolean(config.gatewayWsUrl && config.gatewayToken);
}

export class GatewayDemoService {
  private readonly client: GatewayRpcClient;

  constructor(private readonly config: DemoConfig) {
    this.client = new GatewayRpcClient(config);
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  async probeGateway(): Promise<HealthStatus["gateway"]> {
    if (!isGatewayConfigured(this.config)) {
      return {
        connected: false,
        detail: "Gateway websocket URL or token is not configured",
        protocol: null,
        serverVersion: null,
        methods: [],
        events: [],
      };
    }

    try {
      const hello = await this.client.connect();
      return {
        connected: true,
        detail: "Gateway WebSocket connected",
        protocol: typeof hello.protocol === "number" ? hello.protocol : null,
        serverVersion: hello.server?.version ?? null,
        methods: Array.isArray(hello.features?.methods) ? hello.features?.methods : [],
        events: Array.isArray(hello.features?.events) ? hello.features?.events : [],
      };
    } catch (error) {
      return {
        connected: false,
        detail: `Gateway connect failed: ${detailFromError(error)}`,
        protocol: null,
        serverVersion: null,
        methods: [],
        events: [],
      };
    }
  }

  async loadMessages(sessionKey: string): Promise<{ sessionKey: string; messages: DemoChatMessage[] }> {
    const payload = await this.client.request<{ messages?: unknown[] }>("chat.history", {
      sessionKey,
      limit: 200,
    });

    const rawMessages = Array.isArray(payload?.messages) ? payload.messages : [];
    const messages = rawMessages
      .map((message) => normalizeMessage(message, "assistant"))
      .filter((message): message is DemoChatMessage => message !== null);

    return {
      sessionKey,
      messages,
    };
  }

  async streamChat(params: {
    sessionKey: string;
    message: string;
    signal?: AbortSignal;
    onEvent: (event: string, payload: unknown) => void;
  }): Promise<void> {
    await this.client.connect();

    const runId = randomUUID();
    let finished = false;
    let cleanup = () => {};

    const finish = () => {
      if (finished) {
        return;
      }
      finished = true;
      cleanup();
    };

    const completePromise = new Promise<void>((resolve) => {
      const unsubscribeEvents = this.client.subscribe((frame) => {
        if (frame.event !== "chat") {
          return;
        }

        const payload = (frame.payload ?? {}) as GatewayChatEventPayload;
        if (payload.runId !== runId) {
          return;
        }

        const state = payload.state;
        if (state === "delta") {
          params.onEvent("chat.delta", {
            runId,
            text: extractMessageText(payload.message),
          });
          return;
        }

        if (state === "final") {
          params.onEvent("chat.final", {
            runId,
            message: normalizeMessage(payload.message, "assistant"),
            stopReason: typeof payload.stopReason === "string" ? payload.stopReason : null,
          });
          finish();
          resolve();
          return;
        }

        if (state === "aborted") {
          params.onEvent("chat.aborted", {
            runId,
            message: normalizeMessage(payload.message, "assistant"),
          });
          finish();
          resolve();
          return;
        }

        if (state === "error") {
          params.onEvent("chat.error", {
            runId,
            error: {
              message:
                typeof payload.errorMessage === "string" && payload.errorMessage.trim()
                  ? payload.errorMessage
                  : "chat error",
            },
          });
          finish();
          resolve();
        }
      });

      const unsubscribeClose = this.client.onClose((error) => {
        if (finished) {
          return;
        }
        params.onEvent("chat.error", {
          runId,
          error: {
            message: error.message,
          },
        });
        finish();
        resolve();
      });

      const timeout = setTimeout(() => {
        if (finished) {
          return;
        }
        params.onEvent("chat.error", {
          runId,
          error: {
            message: "Gateway chat timed out",
          },
        });
        finish();
        resolve();
      }, 120_000);
      timeout.unref?.();

      const abortHandler = () => {
        if (finished) {
          return;
        }
        finish();
        resolve();
      };

      cleanup = () => {
        clearTimeout(timeout);
        unsubscribeEvents();
        unsubscribeClose();
        params.signal?.removeEventListener("abort", abortHandler);
      };

      params.signal?.addEventListener("abort", abortHandler, { once: true });
    });

    params.onEvent("chat.started", {
      runId,
      sessionKey: params.sessionKey,
    });

    try {
      await this.client.request("chat.send", {
        sessionKey: params.sessionKey,
        message: params.message,
        deliver: false,
        idempotencyKey: runId,
      });
    } catch (error) {
      finish();
      throw error;
    }

    await completePromise;
  }
}
