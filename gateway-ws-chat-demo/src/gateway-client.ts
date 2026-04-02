import { randomUUID } from "node:crypto";

import WebSocket, { type RawData } from "ws";

import {
  buildDeviceAuthPayloadV3,
  loadDeviceToken,
  loadOrCreateDeviceIdentity,
  signDevicePayload,
  storeDeviceToken,
} from "./device-auth.js";
import type { DemoConfig } from "./types.js";

type RequestFrame = {
  type: "req";
  id: string;
  method: string;
  params?: unknown;
};

type ResponseFrame = {
  type: "res";
  id: string;
  ok: boolean;
  payload?: unknown;
  error?: {
    code?: string;
    message?: string;
    details?: unknown;
  };
};

export type GatewayEventFrame = {
  type: "event";
  event: string;
  payload?: unknown;
  seq?: number;
  stateVersion?: unknown;
};

export type GatewayHelloOk = {
  type: "hello-ok";
  protocol: number;
  server?: {
    version?: string;
    connId?: string;
  };
  features?: {
    methods?: string[];
    events?: string[];
  };
  auth?: {
    deviceToken?: string;
    role?: string;
    scopes?: string[];
    issuedAtMs?: number;
  };
  policy?: {
    tickIntervalMs?: number;
  };
};

type PendingRequest = {
  resolve: (payload: unknown) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
};

function isEventFrame(value: unknown): value is GatewayEventFrame {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as { type?: unknown }).type === "event" &&
      typeof (value as { event?: unknown }).event === "string",
  );
}

function isResponseFrame(value: unknown): value is ResponseFrame {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as { type?: unknown }).type === "res" &&
      typeof (value as { id?: unknown }).id === "string" &&
      typeof (value as { ok?: unknown }).ok === "boolean",
  );
}

function toError(error: unknown, fallback: string): Error {
  if (error instanceof Error) {
    return error;
  }
  return new Error(typeof error === "string" && error.trim() ? error : fallback);
}

export class GatewayRequestError extends Error {
  readonly gatewayCode: string;
  readonly details?: unknown;

  constructor(input: { code?: string; message?: string; details?: unknown }) {
    super(input.message ?? "gateway request failed");
    this.name = "GatewayRequestError";
    this.gatewayCode = input.code ?? "UNKNOWN";
    this.details = input.details;
  }
}

export class GatewayRpcClient {
  private ws: WebSocket | null = null;
  private hello: GatewayHelloOk | null = null;
  private connectPromise: Promise<GatewayHelloOk> | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly listeners = new Set<(event: GatewayEventFrame) => void>();
  private readonly closeListeners = new Set<(error: Error) => void>();

  constructor(private readonly config: DemoConfig) {}

  get connectionState(): { connected: boolean; hello: GatewayHelloOk | null } {
    return {
      connected: Boolean(this.ws && this.ws.readyState === WebSocket.OPEN && this.hello),
      hello: this.hello,
    };
  }

  subscribe(listener: (event: GatewayEventFrame) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onClose(listener: (error: Error) => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  async connect(): Promise<GatewayHelloOk> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.hello) {
      return this.hello;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = this.openSocket();
    try {
      return await this.connectPromise;
    } finally {
      this.connectPromise = null;
    }
  }

  async request<T>(method: string, params?: unknown): Promise<T> {
    await this.connect();
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("gateway websocket is not connected");
    }

    const id = randomUUID();
    const payload: RequestFrame = {
      type: "req",
      id,
      method,
      params,
    };

    return await new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`gateway request timed out: ${method}`));
      }, 30_000);
      timeout.unref?.();

      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timeout,
      });

      try {
        this.ws?.send(JSON.stringify(payload));
      } catch (error) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(toError(error, `failed to send gateway request: ${method}`));
      }
    });
  }

  async close(): Promise<void> {
    if (!this.ws) {
      return;
    }

    const ws = this.ws;
    this.ws = null;
    this.hello = null;

    await new Promise<void>((resolve) => {
      ws.once("close", () => resolve());
      ws.close();
    });
  }

  private async openSocket(): Promise<GatewayHelloOk> {
    const identity = await loadOrCreateDeviceIdentity(this.config.gatewayStateDir);

    return await new Promise<GatewayHelloOk>((resolve, reject) => {
      const ws = new WebSocket(this.config.gatewayWsUrl);
      let settled = false;
      let connectRequestId: string | null = null;

      const fail = (error: unknown) => {
        const normalized = toError(error, "gateway websocket connect failed");
        if (!settled) {
          settled = true;
          cleanup();
          reject(normalized);
        }
        if (this.ws === ws) {
          this.ws = null;
          this.hello = null;
        }
        this.flushPending(normalized);
        for (const listener of this.closeListeners) {
          listener(normalized);
        }
        try {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close();
          }
        } catch {
          // Ignore close errors during shutdown.
        }
      };

      const cleanup = () => {
        clearTimeout(challengeTimeout);
      };

      const challengeTimeout = setTimeout(() => {
        fail(new Error("gateway connect challenge timeout"));
      }, 5_000);
      challengeTimeout.unref?.();

      ws.on("message", (raw: RawData) => {
        const text = typeof raw === "string" ? raw : raw.toString("utf8");
        let parsed: unknown;

        try {
          parsed = JSON.parse(text);
        } catch {
          return;
        }

        if (isEventFrame(parsed)) {
          if (parsed.event === "connect.challenge" && !connectRequestId) {
            const payload = parsed.payload as { nonce?: unknown } | undefined;
            const nonce = typeof payload?.nonce === "string" ? payload.nonce.trim() : "";
            if (!nonce) {
              fail(new Error("gateway connect challenge missing nonce"));
              return;
            }

            void this.buildConnectParams(identity, nonce)
              .then((params) => {
                connectRequestId = randomUUID();
                const frame: RequestFrame = {
                  type: "req",
                  id: connectRequestId,
                  method: "connect",
                  params,
                };
                ws.send(JSON.stringify(frame));
              })
              .catch((error) => fail(error));
            return;
          }

          if (!settled || !this.hello) {
            return;
          }

          for (const listener of this.listeners) {
            listener(parsed);
          }
          return;
        }

        if (!isResponseFrame(parsed)) {
          return;
        }

        if (!settled && connectRequestId && parsed.id === connectRequestId) {
          if (!parsed.ok) {
            fail(new GatewayRequestError(parsed.error ?? { message: "connect failed" }));
            return;
          }

          cleanup();
          settled = true;
          this.ws = ws;
          this.hello = (parsed.payload ?? null) as GatewayHelloOk | null;

          const auth = this.hello?.auth;
          if (auth?.deviceToken) {
            storeDeviceToken(
              this.config.gatewayStateDir,
              auth.role ?? "operator",
              auth.deviceToken,
              Array.isArray(auth.scopes) ? auth.scopes : [],
              typeof auth.issuedAtMs === "number" ? auth.issuedAtMs : Date.now(),
            );
          }

          resolve(this.hello ?? { type: "hello-ok", protocol: 3 });
          return;
        }

        const pending = this.pending.get(parsed.id);
        if (!pending) {
          return;
        }

        this.pending.delete(parsed.id);
        clearTimeout(pending.timeout);

        if (parsed.ok) {
          pending.resolve(parsed.payload);
          return;
        }

        pending.reject(new GatewayRequestError(parsed.error ?? { message: "request failed" }));
      });

      ws.on("error", (error: Error) => {
        if (!settled) {
          fail(error);
        }
      });

      ws.on("close", (code: number, reason: Buffer) => {
        const reasonText = typeof reason === "string" ? reason : reason.toString("utf8");
        fail(new Error(`gateway closed (${code}): ${reasonText}`));
      });
    });
  }

  private async buildConnectParams(
    identity: Awaited<ReturnType<typeof loadOrCreateDeviceIdentity>>,
    nonce: string,
  ) {
    const role = "operator";
    const cachedDeviceToken = loadDeviceToken(this.config.gatewayStateDir, role)?.token;
    const signedAtMs = Date.now();
    const payload = buildDeviceAuthPayloadV3({
      deviceId: identity.deviceId,
      clientId: "gateway-client",
      clientMode: "ui",
      role,
      scopes: this.config.operatorScopes,
      signedAtMs,
      token: this.config.gatewayToken,
      nonce,
      platform: process.platform,
      deviceFamily: "server",
    });
    const signature = await signDevicePayload(identity.privateKey, payload);

    return {
      minProtocol: 3,
      maxProtocol: 3,
      client: {
        id: "gateway-client",
        displayName: "gateway-ws-chat-demo",
        version: "1.0.0",
        platform: process.platform,
        deviceFamily: "server",
        mode: "ui",
      },
      role,
      scopes: this.config.operatorScopes,
      caps: ["tool-events"],
      auth: {
        token: this.config.gatewayToken,
        ...(cachedDeviceToken ? { deviceToken: cachedDeviceToken } : {}),
      },
      locale: "zh-CN",
      userAgent: "gateway-ws-chat-demo/1.0.0",
      device: {
        id: identity.deviceId,
        publicKey: identity.publicKey,
        signature,
        signedAt: signedAtMs,
        nonce,
      },
    };
  }

  private flushPending(error: Error): void {
    for (const [id, pending] of this.pending.entries()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
      this.pending.delete(id);
    }
  }
}
