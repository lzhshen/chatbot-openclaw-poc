import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveDemoConfig, resolveOpenClawConfigPath } from "../src/config.js";

function makeConfigDir(config: object): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "responses-chat-demo-config-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "openclaw.json"), JSON.stringify(config, null, 2));
  return dir;
}

test("resolveOpenClawConfigPath prefers OPENCLAW_CONFIG_PATH", () => {
  const filePath = "/tmp/custom-openclaw.json";
  assert.equal(
    resolveOpenClawConfigPath({ OPENCLAW_CONFIG_PATH: filePath }),
    filePath,
  );
});

test("resolveDemoConfig reads defaults from openclaw.json", () => {
  const configDir = makeConfigDir({
    gateway: {
      port: 18789,
      auth: {
        mode: "token",
        token: "secret",
      },
      http: {
        endpoints: {
          responses: {
            enabled: true,
          },
        },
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

  assert.equal(config.gatewayBaseUrl, "http://127.0.0.1:18789");
  assert.equal(config.gatewayToken, "secret");
  assert.equal(config.defaultAgentModel, "modelstudio/qwen3.5-plus");
  assert.equal(config.responsesEndpointEnabled, true);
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
    OPENCLAW_GATEWAY_BASE_URL: "http://127.0.0.1:19999",
    OPENCLAW_GATEWAY_TOKEN: "env-token",
    OPENCLAW_AGENT_ID: "main",
    OPENCLAW_OPERATOR_SCOPES: "operator.write",
  });

  assert.equal(config.gatewayBaseUrl, "http://127.0.0.1:19999");
  assert.equal(config.gatewayToken, "env-token");
  assert.equal(config.agentId, "main");
  assert.deepEqual(config.operatorScopes, ["operator.write"]);
  assert.equal(config.configSource, "environment + openclaw.json");
});
