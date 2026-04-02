import express, { type Request, type Response } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveDemoConfig } from "./config.js";
import { GatewayDemoService, isGatewayConfigured } from "./gateway.js";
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

function buildHealth(config: DemoConfig, gateway: HealthStatus["gateway"]): HealthStatus {
  return {
    ok: isGatewayConfigured(config) && gateway.connected,
    config: {
      gatewayWsUrl: config.gatewayWsUrl || null,
      operatorScopes: config.operatorScopes,
      defaultSessionKey: config.defaultSessionKey,
      gatewayStateDir: config.gatewayStateDir,
      openClawConfigPath: config.openClawConfigPath,
      configSource: config.configSource,
      defaultAgentModel: config.defaultAgentModel,
      tokenConfigured: Boolean(config.gatewayToken),
    },
    gateway,
  };
}

function resolveSessionKey(input: unknown, fallback: string): string {
  return typeof input === "string" && input.trim() ? input.trim() : fallback;
}

export function createApp(
  config: DemoConfig,
  service: GatewayDemoService = new GatewayDemoService(config),
) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));
  app.use(express.static(PUBLIC_DIR));

  app.get("/", (_request, response) => {
    response.sendFile(path.join(PUBLIC_DIR, "index.html"));
  });

  app.get("/api/health", async (_request, response) => {
    const gateway = await service.probeGateway();
    response.json(buildHealth(config, gateway));
  });

  app.get("/api/messages", async (request, response) => {
    const sessionKey = resolveSessionKey(request.query.sessionKey, config.defaultSessionKey);

    try {
      const result = await service.loadMessages(sessionKey);
      response.json(result);
    } catch (error) {
      response.status(502).json({
        error: {
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  });

  app.post("/api/chat", async (request: Request, response: Response) => {
    const body = (request.body ?? {}) as { message?: unknown; sessionKey?: unknown };
    const message = typeof body.message === "string" ? body.message.trim() : "";
    const sessionKey = resolveSessionKey(body.sessionKey, config.defaultSessionKey);

    if (!message) {
      response.status(400).json({
        error: {
          message: "message is required",
        },
      });
      return;
    }

    if (!isGatewayConfigured(config)) {
      response.status(503).json({
        error: {
          message: "Gateway websocket URL or token is not configured. Check /api/health for details.",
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
      await service.streamChat({
        sessionKey,
        message,
        signal: abortController.signal,
        onEvent: (event, payload) => writeSseEvent(response, event, payload),
      });
      writeSseDone(response);
      response.end();
    } catch (error) {
      writeSseEvent(response, "chat.error", {
        error: {
          message: error instanceof Error ? error.message : String(error),
        },
      });
      writeSseDone(response);
      response.end();
    }
  });

  return { app, service };
}

export async function startServer(config: DemoConfig = resolveDemoConfig()) {
  const { app, service } = createApp(config);

  return new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const server = app.listen(config.port, () => {
      console.log(`[gateway-ws-chat-demo] Listening on http://127.0.0.1:${config.port}`);
      console.log(`[gateway-ws-chat-demo] Gateway websocket URL: ${config.gatewayWsUrl || "(unset)"}`);
      console.log(`[gateway-ws-chat-demo] OpenClaw config: ${config.openClawConfigPath}`);
      console.log(`[gateway-ws-chat-demo] Default session key: ${config.defaultSessionKey}`);
      resolve(server);
    });

    server.on("close", () => {
      void service.close();
    });
  });
}

const isEntryPoint = process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isEntryPoint) {
  startServer().catch((error) => {
    console.error("[gateway-ws-chat-demo] Failed to start server");
    console.error(error);
    process.exitCode = 1;
  });
}
