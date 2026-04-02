import express, { type Request, type Response } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveDemoConfig } from "./config.js";
import {
  isGatewayConfigured,
  probeGateway,
  startGatewayChatStream,
  type ChatRequestInput,
} from "./gateway.js";
import type { DemoConfig, HealthStatus } from "./types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, "public");

function writeSseEvent(response: Response, event: string, payload: unknown): void {
  response.write(`event: ${event}\n`);
  response.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function writeSseDone(response: Response): void {
  response.write("data: [DONE]\n\n");
}

async function streamGatewayResponse(upstream: globalThis.Response, downstream: Response): Promise<void> {
  if (!upstream.body) {
    writeSseEvent(downstream, "response.failed", {
      error: {
        message: "Gateway response body is empty",
        type: "gateway_error",
      },
    });
    writeSseDone(downstream);
    downstream.end();
    return;
  }

  const reader = upstream.body.getReader();

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      if (value) {
        downstream.write(Buffer.from(value));
      }
    }
  } finally {
    reader.releaseLock();
    downstream.end();
  }
}

async function readUpstreamError(upstream: globalThis.Response): Promise<string> {
  const contentType = upstream.headers.get("content-type") ?? "";

  try {
    if (contentType.includes("application/json")) {
      const payload = await upstream.json() as { error?: { message?: string } };
      return payload.error?.message ?? `Gateway returned HTTP ${upstream.status}`;
    }

    const text = await upstream.text();
    return text.trim() || `Gateway returned HTTP ${upstream.status}`;
  } catch {
    return `Gateway returned HTTP ${upstream.status}`;
  }
}

function buildHealth(config: DemoConfig, gateway: HealthStatus["gateway"]): HealthStatus {
  return {
    ok: isGatewayConfigured(config) && gateway.reachable,
    config: {
      gatewayBaseUrl: config.gatewayBaseUrl || null,
      agentId: config.agentId,
      backendModel: config.backendModel,
      operatorScopes: config.operatorScopes,
      openClawConfigPath: config.openClawConfigPath,
      configSource: config.configSource,
      defaultAgentModel: config.defaultAgentModel,
      responsesEndpointEnabled: config.responsesEndpointEnabled,
      tokenConfigured: Boolean(config.gatewayToken),
    },
    gateway,
  };
}

export function createApp(config: DemoConfig) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));
  app.use(express.static(PUBLIC_DIR));

  app.get("/", (_request, response) => {
    response.sendFile(path.join(PUBLIC_DIR, "index.html"));
  });

  app.get("/api/health", async (_request, response) => {
    const gateway = await probeGateway(config);
    response.json(buildHealth(config, gateway));
  });

  app.post("/api/chat", async (request: Request, response: Response) => {
    const body = (request.body ?? {}) as { message?: unknown; previousResponseId?: unknown };
    const message = typeof body.message === "string" ? body.message.trim() : "";
    const previousResponseId = typeof body.previousResponseId === "string" && body.previousResponseId.trim()
      ? body.previousResponseId.trim()
      : null;

    if (!message) {
      response.status(400).json({
        error: {
          message: "message is required",
          type: "invalid_request_error",
        },
      });
      return;
    }

    if (!isGatewayConfigured(config)) {
      response.status(503).json({
        error: {
          message: "Gateway configuration is incomplete. Check /api/health for details.",
          type: "configuration_error",
        },
      });
      return;
    }

    response.status(200);
    response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    response.setHeader("Cache-Control", "no-cache, no-transform");
    response.setHeader("Connection", "keep-alive");
    response.setHeader("X-Accel-Buffering", "no");
    response.flushHeaders();

    const abortController = new AbortController();
    request.on("aborted", () => abortController.abort());
    response.on("close", () => {
      if (!response.writableEnded) {
        abortController.abort();
      }
    });

    try {
      const upstream = await startGatewayChatStream(
        config,
        {
          message,
          previousResponseId,
        } satisfies ChatRequestInput,
        abortController.signal,
      );

      if (!upstream.ok) {
        const errorMessage = await readUpstreamError(upstream);
        writeSseEvent(response, "response.failed", {
          error: {
            message: errorMessage,
            type: "gateway_error",
            status: upstream.status,
          },
        });
        writeSseDone(response);
        response.end();
        return;
      }

      await streamGatewayResponse(upstream, response);
    } catch (error) {
      const messageText = error instanceof Error ? error.message : String(error);
      writeSseEvent(response, "response.failed", {
        error: {
          message: messageText,
          type: "network_error",
        },
      });
      writeSseDone(response);
      response.end();
    }
  });

  return app;
}

export async function startServer(config: DemoConfig = resolveDemoConfig()) {
  const app = createApp(config);

  return new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const server = app.listen(config.port, () => {
      console.log(`[responses-chat-demo] Listening on http://127.0.0.1:${config.port}`);
      console.log(`[responses-chat-demo] Gateway base URL: ${config.gatewayBaseUrl || "(unset)"}`);
      console.log(`[responses-chat-demo] OpenClaw config: ${config.openClawConfigPath}`);
      resolve(server);
    });
  });
}

const isEntryPoint = process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isEntryPoint) {
  startServer().catch((error) => {
    console.error("[responses-chat-demo] Failed to start server");
    console.error(error);
    process.exitCode = 1;
  });
}
