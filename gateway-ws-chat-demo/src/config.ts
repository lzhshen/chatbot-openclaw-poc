import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import type { DemoConfig, OpenClawFileConfig } from "./types.js";

const DEFAULT_OPENCLAW_CONFIG_DIR = "/home/shen/.openclaw";
const DEFAULT_DEMO_PORT = 19096;
const DEFAULT_OPERATOR_SCOPES = ["operator.read", "operator.write"];
const DEFAULT_SESSION_KEY = "demo:websocket-chat";
const DEFAULT_STATE_DIR_NAME = "gateway-ws-chat-demo";

function parseJsonFile<T>(filePath: string): T | null {
  if (!existsSync(filePath)) {
    return null;
  }

  const raw = readFileSync(filePath, "utf8");
  return JSON.parse(raw) as T;
}

function firstNonEmpty(...values: Array<string | undefined | null>): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

function asPort(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseScopes(raw: string | null): string[] {
  if (!raw) {
    return [...DEFAULT_OPERATOR_SCOPES];
  }

  const scopes = raw.split(",").map((scope) => scope.trim()).filter(Boolean);
  return scopes.length > 0 ? scopes : [...DEFAULT_OPERATOR_SCOPES];
}

export function resolveOpenClawConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicitPath = firstNonEmpty(env.OPENCLAW_CONFIG_PATH);
  if (explicitPath) {
    return explicitPath;
  }

  const configDir = firstNonEmpty(env.OPENCLAW_CONFIG_DIR) ?? DEFAULT_OPENCLAW_CONFIG_DIR;
  return path.join(configDir, "openclaw.json");
}

export function loadOpenClawFileConfig(env: NodeJS.ProcessEnv = process.env): OpenClawFileConfig | null {
  return parseJsonFile<OpenClawFileConfig>(resolveOpenClawConfigPath(env));
}

export function resolveDemoConfig(env: NodeJS.ProcessEnv = process.env): DemoConfig {
  const openClawConfigPath = resolveOpenClawConfigPath(env);
  const openClawConfigDir = path.dirname(openClawConfigPath);
  const openClawFile = loadOpenClawFileConfig(env);

  const fileGatewayPort = openClawFile?.gateway?.port;
  const fileGatewayToken = openClawFile?.gateway?.auth?.mode === "token"
    ? firstNonEmpty(openClawFile.gateway.auth.token)
    : null;
  const fileDefaultModel = firstNonEmpty(openClawFile?.agents?.defaults?.model?.primary);

  const gatewayWsUrl = firstNonEmpty(
    env.OPENCLAW_GATEWAY_WS_URL,
    typeof fileGatewayPort === "number" ? `ws://127.0.0.1:${fileGatewayPort}` : null,
  ) ?? "";

  const gatewayToken = firstNonEmpty(env.OPENCLAW_GATEWAY_TOKEN, fileGatewayToken) ?? "";
  const operatorScopes = parseScopes(firstNonEmpty(env.OPENCLAW_OPERATOR_SCOPES));
  const defaultSessionKey = firstNonEmpty(env.OPENCLAW_DEMO_SESSION_KEY) ?? DEFAULT_SESSION_KEY;
  const gatewayStateDir = firstNonEmpty(
    env.OPENCLAW_DEMO_STATE_DIR,
    path.join(openClawConfigDir, DEFAULT_STATE_DIR_NAME),
  )!;

  let configSource = "environment";
  if (!env.OPENCLAW_GATEWAY_WS_URL && !env.OPENCLAW_GATEWAY_TOKEN && openClawFile) {
    configSource = "openclaw.json";
  } else if (openClawFile) {
    configSource = "environment + openclaw.json";
  }

  return {
    port: asPort(env.DEMO_PORT, DEFAULT_DEMO_PORT),
    gatewayWsUrl,
    gatewayToken,
    operatorScopes,
    defaultSessionKey,
    gatewayStateDir,
    openClawConfigDir,
    openClawConfigPath,
    configSource,
    defaultAgentModel: fileDefaultModel,
  };
}
