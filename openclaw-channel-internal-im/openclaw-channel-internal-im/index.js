const WebSocket = require("ws");
const path = require("path");
const fs = require("fs");
const http = require("http");
const https = require("https");

let pluginSdk = null;
try {
  pluginSdk = require("openclaw/plugin-sdk");
} catch (_error) {}

const CHANNEL_ID = "channel-internal-im";
const DEFAULTS = {
  wsUrl: "wss://127.0.0.1:19092/ws/openclaw",
  apiBaseUrl: "http://127.0.0.1:19090",
  reconnectDelayMs: 2000,
  heartbeatIntervalMs: 30000,
  outboundChunkDelayMs: 450,
  userToken: null,
  tlsVerify: false,
};

const sharedState =
  globalThis.__openclawInternalImShared ||
  (globalThis.__openclawInternalImShared = {
    openclawApi: null,
    frameworkInitialized: false,
    passiveStartupRequested: false,
    passiveStartupTimer: null,
    explicitStartObserved: false,
    runtimes: new Map(),
  });

let openclawApi = sharedState.openclawApi;

function buildLogger(log) {
  return {
    info: (...args) => log?.info?.(...args) ?? console.log(...args),
    warn: (...args) => log?.warn?.(...args) ?? console.warn(...args),
    error: (...args) => log?.error?.(...args) ?? console.error(...args),
    debug: (...args) => log?.debug?.(...args) ?? console.debug(...args),
  };
}

function getDefaultStatus(accountId = null) {
  return {
    accountId,
    userToken: null,
    running: false,
    connected: false,
    lastConnectedAt: null,
    lastError: null,
    lastInboundAt: null,
    lastOutboundAt: null,
  };
}

function mergeStatus(ctx, accountId, patch) {
  const next = {
    ...getDefaultStatus(accountId),
    ...(ctx?.getStatus?.() || {}),
    ...patch,
    accountId,
  };
  ctx?.setStatus?.(next);
  return next;
}

function getAccountConfigs(cfg) {
  const channelCfg = cfg?.channels?.[CHANNEL_ID] || {};
  const accounts = channelCfg?.accounts;

  if (accounts && typeof accounts === "object" && !Array.isArray(accounts) && Object.keys(accounts).length > 0) {
    return accounts;
  }
  return {};
}

function listConfiguredAccountIds(cfg) {
  const accountIds = Object.keys(getAccountConfigs(cfg));
  return accountIds;
}

function defaultAccountIdFromConfig(cfg) {
  return listConfiguredAccountIds(cfg)[0] || null;
}

function getChannelConfig(cfg, accountId = null) {
  const channelCfg = cfg?.channels?.[CHANNEL_ID] || {};
  const accounts = getAccountConfigs(cfg);
  const resolvedAccountId = accountId || defaultAccountIdFromConfig(cfg);
  const rawAccountCfg = resolvedAccountId ? accounts[resolvedAccountId] || {} : {};
  const { accounts: _accounts, ...channelDefaults } = channelCfg;

  // Filter out undefined values to allow DEFAULTS to apply
  const accountCfg = Object.fromEntries(
    Object.entries(rawAccountCfg).filter(([, value]) => value !== undefined)
  );
  const filteredChannelDefaults = Object.fromEntries(
    Object.entries(channelDefaults).filter(([, value]) => value !== undefined)
  );

  return {
    ...DEFAULTS,
    ...filteredChannelDefaults,
    ...accountCfg,
    enabled: accountCfg.enabled ?? filteredChannelDefaults.enabled ?? true,
    userToken: accountCfg.userToken ?? filteredChannelDefaults.userToken ?? null,
    tlsVerify: accountCfg.tlsVerify ?? filteredChannelDefaults.tlsVerify ?? DEFAULTS.tlsVerify,
  };
}

function resolveAccount(cfg, accountId) {
  const resolvedAccountId = accountId || defaultAccountIdFromConfig(cfg);
  if (!resolvedAccountId) {
    return {
      accountId: null,
      config: { ...DEFAULTS },
      enabled: false,
      configured: false,
      userToken: null,
    };
  }
  const config = getChannelConfig(cfg, resolvedAccountId);
  return {
    accountId: resolvedAccountId,
    config,
    enabled: config.enabled !== false,
    configured: true,
    userToken: config.userToken || null,
  };
}

function getRuntimeState(accountId) {
  if (!accountId) {
    throw new Error("[Internal IM] accountId is required");
  }
  if (!sharedState.runtimes.has(accountId)) {
    sharedState.runtimes.set(accountId, {
      accountId,
      ws: null,
      reconnectTimer: null,
      heartbeatTimer: null,
      running: false,
      connected: false,
      stopRequested: false,
      startupPromise: null,
      lastConnectedAt: null,
      lastError: null,
      lastInboundAt: null,
      lastOutboundAt: null,
    });
  }
  return sharedState.runtimes.get(accountId);
}

function isGatewayProcess() {
  const argv = process.argv.map((value) => String(value).toLowerCase());
  return argv.includes("gateway");
}

function shouldEnablePassiveRuntime() {
  const value = String(process.env.OPENCLAW_INTERNAL_IM_PASSIVE_STARTUP || "").toLowerCase();
  return value !== "false";
}

function getPassiveStartupDelayMs() {
  const raw = Number(process.env.OPENCLAW_INTERNAL_IM_PASSIVE_STARTUP_DELAY_MS || 1500);
  return Number.isFinite(raw) && raw >= 0 ? raw : 1500;
}

function cancelPassiveRuntimeTimer() {
  if (sharedState.passiveStartupTimer) {
    clearTimeout(sharedState.passiveStartupTimer);
    sharedState.passiveStartupTimer = null;
  }
}

function loadConfigFromDisk() {
  const candidates = [
    process.env.OPENCLAW_CONFIG_PATH,
    process.env.OPENCLAW_CONFIG,
    path.join(process.env.HOME || "", ".openclaw", "openclaw.json"),
    path.join(process.env.USERPROFILE || "", ".openclaw", "openclaw.json"),
    path.resolve(process.cwd(), "openclaw.json"),
    path.resolve(__dirname, "..", "..", "openclaw.json"),
  ].filter(Boolean);

  for (const configPath of candidates) {
    try {
      if (fs.existsSync(configPath)) {
        return JSON.parse(fs.readFileSync(configPath, "utf8"));
      }
    } catch (error) {
      console.warn(`[Internal IM] Failed to read config from ${configPath}: ${error.message}`);
    }
  }

  throw new Error(`[Internal IM] Unable to locate openclaw.json. Tried: ${candidates.join(", ")}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getRandomReconnectDelayMs() {
  const minMs = 500;
  const maxMs = 5000;
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

function buildTlsOptions(urlString, config) {
  const url = new URL(urlString);
  const isTls = url.protocol === "https:" || url.protocol === "wss:";
  if (!isTls) {
    return {};
  }
  return {
    rejectUnauthorized: config.tlsVerify !== false,
  };
}

async function postJson(urlString, payload, config) {
  const url = new URL(urlString);
  const transport = url.protocol === "https:" ? https : http;
  const body = JSON.stringify(payload);
  const tlsOptions = buildTlsOptions(urlString, config);

  return new Promise((resolve, reject) => {
    const request = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
        ...tlsOptions,
      },
      (response) => {
        let responseBody = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          responseBody += chunk;
        });
        response.on("end", () => {
          if ((response.statusCode || 500) < 200 || (response.statusCode || 500) >= 300) {
            reject(
              new Error(
                `HTTP ${response.statusCode}${responseBody ? `: ${responseBody.slice(0, 200)}` : ""}`,
              ),
            );
            return;
          }

          if (!responseBody) {
            resolve({});
            return;
          }

          try {
            resolve(JSON.parse(responseBody));
          } catch (_error) {
            resolve({});
          }
        });
      },
    );

    request.on("error", reject);
    request.write(body);
    request.end();
  });
}

async function sendOutboundMessage({
  cfg,
  accountId,
  conversationId,
  recipientId,
  text,
  replyToMessageId,
  segmentIndex,
  messageId = null,
  updateMode = "create",
  streamPhase = "final",
  isFinal = true,
}) {
  const resolvedAccountId = accountId || defaultAccountIdFromConfig(cfg);
  const resolved = getChannelConfig(cfg, resolvedAccountId);
  const payload = {
    accountId: resolvedAccountId,
    conversationId,
    recipientId,
    text,
    replyToMessageId: replyToMessageId || null,
    segmentIndex,
    senderId: "openclaw",
    senderName: "OpenClaw",
    source: "openclaw",
    contentType: "text",
    messageId,
    updateMode,
    streamPhase,
    isFinal,
  };

  if (resolved.userToken) {
    payload.userToken = resolved.userToken;
  }

  return postJson(`${resolved.apiBaseUrl.replace(/\/$/, "")}/api/messages`, payload, resolved);
}

function createMessageId() {
  return `openclaw_msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function handleInboundMessage({ ctx, account, data }) {
  const rt = openclawApi?.runtime;
  if (!rt) {
    throw new Error("OpenClaw runtime is not available.");
  }

  const log = buildLogger(ctx.log);
  const runtimeState = getRuntimeState(account.accountId);
  if (data?.accountId && data.accountId !== account.accountId) {
    log.warn(
      `[Internal IM] Ignore message for account=${data.accountId}; current runtime account=${account.accountId}`,
    );
    return;
  }

  const message = data?.message || data;
  const text = message?.content?.text || "";
  if (!text.trim()) {
    log.warn("[Internal IM] Ignore empty inbound message");
    return;
  }

  const senderId = message?.sender_attributes?.uid || message?.sender?.uid || "unknown";
  const conversationId = message?.conversation_id || message?.conversationId || senderId;
  const chatType = message?.chat_type === "group" ? "group" : "direct";
  log.info(
    `[Internal IM] inbound message account=${account.accountId} conversation=${conversationId} sender=${senderId}`,
  );

  const route = rt.channel.routing.resolveAgentRoute({
    cfg: ctx.cfg,
    channel: CHANNEL_ID,
    accountId: account.accountId,
    peer: { kind: chatType, id: conversationId },
  });

  const storePath = rt.channel.session.resolveStorePath(ctx.cfg.session?.store, {
    agentId: route.agentId,
  });

  const msgCtx = rt.channel.reply.finalizeInboundContext({
    Body: text,
    RawBody: text,
    CommandBody: text,
    From: senderId,
    To: conversationId,
    SessionKey: route.sessionKey,
    AccountId: account.accountId,
    ChatType: chatType,
    SenderId: senderId,
    Provider: CHANNEL_ID,
    Surface: CHANNEL_ID,
    CommandAuthorized: true,
    OriginatingChannel: CHANNEL_ID,
    OriginatingTo: conversationId,
    GroupSystemPrompt: `[Context] Role: ${message?.sender_attributes?.role || "employee"}, Scene: ${message?.sender_attributes?.scene || "internal_office"}`,
  });

  await rt.channel.session.recordInboundSession({
    storePath,
    sessionKey: msgCtx.SessionKey || route.sessionKey,
    ctx: msgCtx,
    updateLastRoute: {
      sessionKey: route.mainSessionKey,
      channel: CHANNEL_ID,
      to: conversationId,
      accountId: account.accountId,
    },
    onRecordError: (error) => log.error(`[Internal IM] Session record failed: ${error.message}`),
  });

  runtimeState.lastInboundAt = Date.now();
  runtimeState.lastError = null;
  mergeStatus(ctx, account.accountId, {
    userToken: account.userToken || null,
    running: true,
    connected: true,
    lastInboundAt: runtimeState.lastInboundAt,
    lastError: null,
  });

  let segmentIndex = 0;
  const outboundChunkDelayMs = Math.max(
    0,
    Number(getChannelConfig(ctx.cfg, account.accountId).outboundChunkDelayMs ?? DEFAULTS.outboundChunkDelayMs),
  );
  let sentChunkCount = 0;

  const deliverStreamUpdate = async ({ text: chunkText, streamPhase, isFinal = false }) => {
    if (!chunkText) {
      return;
    }

    if (sentChunkCount > 0 && outboundChunkDelayMs > 0) {
      await sleep(outboundChunkDelayMs);
    }

    await sendOutboundMessage({
      cfg: ctx.cfg,
      accountId: account.accountId,
      conversationId,
      recipientId: senderId,
      text: chunkText,
      replyToMessageId: message?.message_id || message?.messageId || null,
      segmentIndex: segmentIndex++,
      messageId: createMessageId(),
      updateMode: "create",
      streamPhase,
      isFinal,
    });

    sentChunkCount += 1;
    runtimeState.lastOutboundAt = Date.now();
    runtimeState.lastError = null;
    mergeStatus(ctx, account.accountId, {
      userToken: account.userToken || null,
      running: true,
      connected: true,
      lastOutboundAt: runtimeState.lastOutboundAt,
      lastError: null,
    });
  };

  await deliverStreamUpdate({
    text: "🤖 思考中，请稍候...",
    streamPhase: "thinking",
    isFinal: false,
  });

  await rt.channel.reply.dispatchReplyWithBufferedBlockDispatcher({
    ctx: msgCtx,
    cfg: ctx.cfg,
    dispatcherOptions: {
      responsePrefix: "",
      deliver: async (payload, info) => {
        const rawText = payload.markdown || payload.text;
        if (!rawText) {
          return;
        }

        let textToSend = rawText;
        const kind = info?.kind || "final";
        const isFinal = kind === "final";
        if (kind === "tool") {
          textToSend = `🛠️ 工具输出\n\n${textToSend}`;
        }

        await deliverStreamUpdate({
          text: textToSend,
          streamPhase: kind,
          isFinal,
        });
      },
    },
    replyOptions: {
      onReasoningStream: async () => {},
    },
  });
}

function clearRuntimeTimers(runtimeState) {
  if (runtimeState?.reconnectTimer) {
    clearTimeout(runtimeState.reconnectTimer);
    runtimeState.reconnectTimer = null;
  }
  if (runtimeState?.heartbeatTimer) {
    clearInterval(runtimeState.heartbeatTimer);
    runtimeState.heartbeatTimer = null;
  }
}

function closeRuntimeSocket(runtimeState) {
  if (runtimeState?.ws) {
    try {
      runtimeState.ws.close();
    } catch (_error) {}
    runtimeState.ws = null;
  }
}

async function runInboundRuntime(ctx, account) {
  const log = buildLogger(ctx.log);
  const config = getChannelConfig(ctx.cfg, account.accountId);
  const runtimeState = getRuntimeState(account.accountId);
  const heartbeatIntervalMs = Math.max(5000, Number(config.heartbeatIntervalMs || DEFAULTS.heartbeatIntervalMs));

  runtimeState.running = true;
  runtimeState.stopRequested = false;

  while (!runtimeState.stopRequested && !ctx.abortSignal?.aborted) {
    log.info(`[Internal IM] Connecting account=${account.accountId} to ${config.wsUrl}`);
    const ws = new WebSocket(config.wsUrl, buildTlsOptions(config.wsUrl, config));
    runtimeState.ws = ws;

    try {
      await new Promise((resolve, reject) => {
        let settled = false;

        const cleanup = () => {
          ws.removeAllListeners("open");
          ws.removeAllListeners("message");
          ws.removeAllListeners("error");
          ws.removeAllListeners("close");
          if (runtimeState.heartbeatTimer) {
            clearInterval(runtimeState.heartbeatTimer);
            runtimeState.heartbeatTimer = null;
          }
        };

        const finish = (callback) => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          callback();
        };

        ws.on("open", () => {
          log.info(`[Internal IM] Connected account=${account.accountId} to ${config.wsUrl}`);
          runtimeState.connected = true;
          runtimeState.lastConnectedAt = Date.now();
          runtimeState.lastError = null;

          mergeStatus(ctx, account.accountId, {
            userToken: account.userToken || null,
            running: true,
            connected: true,
            lastConnectedAt: runtimeState.lastConnectedAt,
            lastError: null,
          });

          ws.send(
            JSON.stringify({
              type: "register",
              accountId: account.accountId,
              userToken: account.userToken,
              channel: CHANNEL_ID,
              inbound: config.wsUrl.startsWith("wss://") ? "wss" : "ws",
              outbound: config.apiBaseUrl.startsWith("https://") ? "https" : "http",
            }),
          );

          runtimeState.heartbeatTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
            }
          }, heartbeatIntervalMs);
        });

        ws.on("message", async (buffer) => {
          try {
            const event = JSON.parse(buffer.toString());
            if (event?.type === "pong" || event?.type === "registered") {
              if (event?.type === "registered") {
                log.info(`[Internal IM] Registered account=${account.accountId} on IM backend`);
              }
              return;
            }
            await handleInboundMessage({ ctx, account, data: event });
          } catch (error) {
            runtimeState.lastError = error.message;
            log.error(`[Internal IM] Failed to process inbound event: ${error.message}`);
            mergeStatus(ctx, account.accountId, {
              userToken: account.userToken || null,
              lastError: error.message,
            });
          }
        });

        ws.on("error", (error) => {
          runtimeState.connected = false;
          runtimeState.lastError = error.message;
          log.error(`[Internal IM] WebSocket error account=${account.accountId}: ${error.message}`);
          finish(() => reject(error));
        });

        ws.on("close", (code, reasonBuffer) => {
          const reason = reasonBuffer?.toString?.() || "";
          runtimeState.connected = false;
          log.warn(
            `[Internal IM] Inbound stream closed account=${account.accountId} code=${code ?? "unknown"}${reason ? ` reason=${reason}` : ""}`,
          );
          mergeStatus(ctx, account.accountId, {
            userToken: account.userToken || null,
            connected: false,
            running: !runtimeState.stopRequested,
          });
          finish(resolve);
        });

        if (ctx.abortSignal) {
          if (ctx.abortSignal.aborted) {
            finish(resolve);
            return;
          }
          ctx.abortSignal.addEventListener(
            "abort",
            () => {
              runtimeState.stopRequested = true;
              try {
                ws.close();
              } catch (_error) {}
            },
            { once: true },
          );
        }
      });
    } catch (error) {
      runtimeState.connected = false;
      runtimeState.lastError = error.message;
      log.error(`[Internal IM] Inbound stream error for account=${account.accountId}: ${error.message}`);
      mergeStatus(ctx, account.accountId, {
        userToken: account.userToken || null,
        running: true,
        connected: false,
        lastError: error.message,
      });
    } finally {
      closeRuntimeSocket(runtimeState);
      clearRuntimeTimers(runtimeState);
    }

    if (runtimeState.stopRequested || ctx.abortSignal?.aborted) {
      break;
    }

    const reconnectDelayMs = getRandomReconnectDelayMs();
    log.info(
      `[Internal IM] Scheduling reconnect for account=${account.accountId} in ${reconnectDelayMs}ms`,
    );
    await sleep(reconnectDelayMs);
  }

  clearRuntimeTimers(runtimeState);
  closeRuntimeSocket(runtimeState);
  runtimeState.running = false;
  runtimeState.connected = false;
  mergeStatus(ctx, account.accountId, {
    userToken: account.userToken || null,
    running: false,
    connected: false,
  });
}

function startRuntimeOnce(ctx, account) {
  const runtimeState = getRuntimeState(account.accountId);
  if (runtimeState.startupPromise) {
    buildLogger(ctx.log).debug?.(`[Internal IM] Reusing runtime for account=${account.accountId}`);
    return runtimeState.startupPromise;
  }

  runtimeState.stopRequested = false;
  runtimeState.startupPromise = runInboundRuntime(ctx, account).finally(() => {
    runtimeState.startupPromise = null;
  });
  return runtimeState.startupPromise;
}

async function stopRuntime(accountId) {
  const runtimeState = getRuntimeState(accountId);
  runtimeState.stopRequested = true;
  clearRuntimeTimers(runtimeState);
  closeRuntimeSocket(runtimeState);
  if (runtimeState.startupPromise) {
    await runtimeState.startupPromise.catch(() => {});
  }
}

function ensurePassiveRuntime(api) {
  if (
    !shouldEnablePassiveRuntime() ||
    !isGatewayProcess() ||
    sharedState.passiveStartupRequested ||
    sharedState.explicitStartObserved
  ) {
    return;
  }
  sharedState.passiveStartupRequested = true;
  console.warn("[Internal IM] Passive runtime fallback started because no explicit startAccount was observed");

  try {
    const cfg = loadConfigFromDisk();
    for (const accountId of listConfiguredAccountIds(cfg)) {
      const account = resolveAccount(cfg, accountId);
      if (!account.accountId || account.enabled === false) {
        continue;
      }
      const ctx = {
        accountId,
        cfg,
        log: buildLogger(),
        getStatus: () => getDefaultStatus(accountId),
        setStatus: () => {},
        abortSignal: null,
      };
      startRuntimeOnce(ctx, account).catch((error) => {
        console.error(`[Internal IM] Passive runtime failed for account=${accountId}: ${error.message}`);
      });
    }
  } catch (error) {
    console.error(`[Internal IM] Passive runtime bootstrap failed: ${error.message}`);
  }
}

function schedulePassiveRuntime(api) {
  if (!shouldEnablePassiveRuntime() || !isGatewayProcess() || sharedState.passiveStartupTimer) {
    return;
  }

  const delayMs = getPassiveStartupDelayMs();
  sharedState.passiveStartupTimer = setTimeout(() => {
    sharedState.passiveStartupTimer = null;
    if (sharedState.explicitStartObserved) {
      return;
    }
    ensurePassiveRuntime(api);
  }, delayMs);
}

function buildChannelConfigSchema() {
  if (!pluginSdk?.buildChannelConfigSchema) {
    return { type: "object", additionalProperties: true };
  }

  return pluginSdk.buildChannelConfigSchema({
    type: "object",
    properties: {
      enabled: { type: "boolean", default: true },
      wsUrl: { type: "string", default: DEFAULTS.wsUrl },
      apiBaseUrl: { type: "string", default: DEFAULTS.apiBaseUrl },
      reconnectDelayMs: { type: "integer", minimum: 500, default: DEFAULTS.reconnectDelayMs },
      heartbeatIntervalMs: { type: "integer", minimum: 5000, default: DEFAULTS.heartbeatIntervalMs },
      outboundChunkDelayMs: { type: "integer", minimum: 0, default: DEFAULTS.outboundChunkDelayMs },
      userToken: { type: ["string", "null"], default: null },
      tlsVerify: { type: "boolean", default: true },
      accounts: {
        type: "object",
        additionalProperties: {
          type: "object",
          properties: {
            enabled: { type: "boolean", default: true },
            wsUrl: { type: "string", default: DEFAULTS.wsUrl },
            apiBaseUrl: { type: "string", default: DEFAULTS.apiBaseUrl },
            reconnectDelayMs: { type: "integer", minimum: 500, default: DEFAULTS.reconnectDelayMs },
            heartbeatIntervalMs: { type: "integer", minimum: 5000, default: DEFAULTS.heartbeatIntervalMs },
            outboundChunkDelayMs: { type: "integer", minimum: 0, default: DEFAULTS.outboundChunkDelayMs },
            userToken: { type: ["string", "null"], default: null },
            tlsVerify: { type: "boolean", default: true },
          },
          additionalProperties: true,
        },
      },
    },
    additionalProperties: true,
  });
}

const internalImPlugin = {
  id: CHANNEL_ID,
  meta: {
    id: CHANNEL_ID,
    label: "自研企业 IM",
    selectionLabel: "Internal IM",
    docsPath: "/channels/internal-im",
    aliases: ["internal"],
    order: 100,
  },
  configSchema: buildChannelConfigSchema(),
  capabilities: {
    chatTypes: ["direct", "group"],
    media: false,
    blockStreaming: false,
  },
  config: {
    listAccountIds: ({ cfg } = {}) => listConfiguredAccountIds(cfg || loadConfigFromDisk()),
    resolveAccount,
    defaultAccountId: ({ cfg } = {}) => defaultAccountIdFromConfig(cfg || loadConfigFromDisk()),
    isConfigured: () => true,
    describeAccount: (account) => ({
      accountId: account?.accountId ?? null,
      enabled: account?.enabled !== false,
      configured: account?.configured === true,
      userToken: account?.userToken || null,
    }),
  },
  outbound: {
    deliveryMode: "direct",
    resolveTarget: ({ to }) => ({ ok: true, to }),
    sendText: async ({ cfg, to, text, accountId }) => {
      const resolvedAccountId = accountId || defaultAccountIdFromConfig(cfg);
      if (!resolvedAccountId) {
        throw new Error("[Internal IM] No configured account found");
      }
      const conversationId = String(to || "").trim();
      if (!conversationId) {
        throw new Error("[Internal IM] Missing outbound target");
      }
      await sendOutboundMessage({
        cfg,
        accountId: resolvedAccountId,
        conversationId,
        recipientId: conversationId,
        text,
        replyToMessageId: null,
        segmentIndex: 0,
      });
      return { channel: CHANNEL_ID, messageId: `${Date.now()}` };
    },
  },
  status: {
    defaultRuntime: getDefaultStatus(),
    buildChannelSummary: ({ snapshot }) => ({
      configured: snapshot.configured ?? false,
      running: snapshot.running ?? false,
      connected: snapshot.connected ?? false,
      lastConnectedAt: snapshot.lastConnectedAt ?? null,
      lastError: snapshot.lastError ?? null,
    }),
    buildAccountSnapshot: ({ account, runtime }) => ({
      accountId: account?.accountId ?? null,
      enabled: account?.enabled ?? false,
      configured: account?.configured ?? false,
      userToken: account?.userToken ?? null,
      running: runtime?.running ?? false,
      connected: runtime?.connected ?? false,
      lastConnectedAt: runtime?.lastConnectedAt ?? null,
      lastError: runtime?.lastError ?? null,
      lastInboundAt: runtime?.lastInboundAt ?? null,
      lastOutboundAt: runtime?.lastOutboundAt ?? null,
    }),
  },
  gateway: {
    startAccount: async (ctx) => {
      sharedState.explicitStartObserved = true;
      cancelPassiveRuntimeTimer();
      const accountId = ctx.accountId || defaultAccountIdFromConfig(ctx.cfg);
      if (!accountId) {
        throw new Error("[Internal IM] No configured account found");
      }
      const account = resolveAccount(ctx.cfg, accountId);
      await startRuntimeOnce(ctx, account);
    },
    stopAccount: async (ctx) => {
      const accountId = ctx?.accountId || defaultAccountIdFromConfig(ctx?.cfg || loadConfigFromDisk());
      if (!accountId) {
        return;
      }
      await stopRuntime(accountId);
    },
  },
};

function initFramework(api) {
  if (sharedState.frameworkInitialized) {
    return;
  }

  sharedState.frameworkInitialized = true;
  openclawApi = api;
  sharedState.openclawApi = api;
  api.registerChannel({ plugin: internalImPlugin });
  schedulePassiveRuntime(api);
}

const plugin = {
  id: "openclaw-channel-internal-im",
  name: "Internal IM Channel",
  description: "Internal enterprise IM channel plugin",
  configSchema: pluginSdk?.emptyPluginConfigSchema?.() ?? {
    type: "object",
    properties: {},
    additionalProperties: true,
  },
  register: initFramework,
  apply: initFramework,
};

module.exports = plugin;
module.exports.default = plugin;
module.exports.internalImPlugin = internalImPlugin;
