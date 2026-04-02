import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveDemoConfig, resolveOpenClawConfigPath } from "../src/config.js";

function makeConfigDir(config: object): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "gateway-ws-chat-demo-config-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "openclaw.json"), JSON.stringify(config, null, 2));
  return dir;
}

test("resolveOpenClawConfigPath prefers OPENCLAW_CONFIG_PATH", () => {
  const filePath = "/tmp/custom-openclaw.json";
  assert.equal(resolveOpenClawConfigPath({ OPENCLAW_CONFIG_PATH: filePath }), filePath);
});

test("resolveDemoConfig reads websocket defaults from openclaw.json", () => {
  const configDir = makeConfigDir({
    gateway: {
      port: 18789,
      auth: {
        mode: "token",
        token: "secret",
      },
    },
    agents: {
      defaults: {
        model: {
          primary: "modelstudio/qwen3.5-plus",
        },
      },
    },
  });

  const config = resolveDemoConfig({
    OPENCLAW_CONFIG_DIR: configDir,
  });

  assert.equal(config.gatewayWsUrl, "ws://127.0.0.1:18789");
  assert.equal(config.gatewayToken, "secret");
  assert.equal(config.defaultAgentModel, "modelstudio/qwen3.5-plus");
  assert.equal(config.defaultSessionKey, "demo:websocket-chat");
  assert.equal(config.gatewayStateDir, path.join(configDir, "gateway-ws-chat-demo"));
  assert.deepEqual(config.operatorScopes, ["operator.read", "operator.write"]);
  assert.equal(config.configSource, "openclaw.json");
});

test("environment variables override openclaw.json", () => {
  const configDir = makeConfigDir({
    gateway: {
      port: 10001,
      auth: {
        mode: "token",
        token: "file-token",
      },
    },
  });

  const config = resolveDemoConfig({
    OPENCLAW_CONFIG_DIR: configDir,
    OPENCLAW_GATEWAY_WS_URL: "ws://127.0.0.1:19999",
    OPENCLAW_GATEWAY_TOKEN: "env-token",
    OPENCLAW_OPERATOR_SCOPES: "operator.write",
    OPENCLAW_DEMO_SESSION_KEY: "demo:custom",
    OPENCLAW_DEMO_STATE_DIR: "/tmp/demo-state",
  });

  assert.equal(config.gatewayWsUrl, "ws://127.0.0.1:19999");
  assert.equal(config.gatewayToken, "env-token");
  assert.equal(config.defaultSessionKey, "demo:custom");
  assert.equal(config.gatewayStateDir, "/tmp/demo-state");
  assert.deepEqual(config.operatorScopes, ["operator.write"]);
  assert.equal(config.configSource, "environment + openclaw.json");
});
