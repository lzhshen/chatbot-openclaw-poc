# gateway-ws-chat-demo-java 核心时序图

本文基于 `gateway-ws-chat-demo-java` 当前实现整理两条核心链路：

1. Demo Chatbot 从浏览器发起聊天，到本地 Java Demo，再到 OpenClaw Gateway 的主链路。
2. Demo Chatbot 与 OpenClaw Gateway 的认证握手链路，重点展开 `connect.challenge -> connect -> hello-ok`。

本文只展开当前 Demo 源码中直接发送、读取、解析或持久化的字段和控制流。
没有被当前源码直接读取的 Gateway 字段，不在图里展开。

需要先说明一个关键边界：

- 浏览器不会直接连接 Gateway，也不会持有 `gateway.auth.token`。
- Gateway 认证只发生在本地 Java Demo 和 OpenClaw Gateway 之间。
- 浏览器只和本地 Java HTTP/SSE 服务交互。

## 1. 主聊天链路

```mermaid
sequenceDiagram
    participant User as User
    participant Browser as Browser UI
    participant Http as DemoHttpServer
    participant Service as GatewayDemoService
    participant Rpc as GatewayRpcClient
    participant Store as DeviceIdentityStore
    participant Auth as DeviceAuth
    participant Gateway as OpenClaw Gateway

    User->>Browser: 输入消息并提交
    Browser->>Http: POST /api/chat { sessionKey, message }
    Http->>Http: 建立 SSE 响应流
    Http->>Service: streamChat(sessionKey, message, sink)
    Service->>Rpc: connect()

    alt 当前还没有已认证的 Gateway WS 连接
        Rpc->>Store: loadOrCreateIdentity()
        Store-->>Rpc: deviceId/publicKey/privateKey
        Rpc->>Gateway: 建立 WebSocket 连接
        Gateway-->>Rpc: event connect.challenge { payload.nonce }
        Rpc->>Store: loadDeviceToken("operator")
        Store-->>Rpc: cached deviceToken?
        Rpc->>Auth: buildPayloadV3(..., gatewayToken, nonce, ...)
        Auth-->>Rpc: payload string
        Rpc->>Auth: signPayload(privateKey, payload)
        Auth-->>Rpc: signature
        Rpc->>Gateway: req connect { auth.token, auth.deviceToken?, device.* }
        Gateway-->>Rpc: res ok { payload }
        opt payload.auth.deviceToken 存在
            Rpc->>Store: storeDeviceToken(role, deviceToken, scopes, issuedAtMs)
        end
    end

    Service-->>Http: chat.started { runId, sessionKey }
    Http-->>Browser: SSE chat.started

    Service->>Rpc: request("chat.send", { sessionKey, message, deliver: false, idempotencyKey: runId })
    Rpc->>Gateway: req chat.send
    Gateway-->>Rpc: res ok { payload.runId? }
    Rpc-->>Service: 返回 chat.send payload
    Service->>Service: 若 payload.runId 非空则记为 gatewayRunId

    loop Gateway chat 事件流
        Gateway-->>Rpc: event chat { payload.sessionKey?, payload.runId?, payload.state, ... }
        Rpc-->>Service: GatewayEventFrame(event="chat", payload)
        Service->>Service: 先按 sessionKey 过滤，再按 runId/gatewayRunId 关联并映射为前端 runId
        Service-->>Http: chat.delta / chat.final / chat.error
        Http-->>Browser: SSE chat.delta / chat.final / chat.error
    end

    Http-->>Browser: SSE [DONE]
```

### 主链路对应代码位置

- 浏览器发起聊天请求与消费 SSE：
  - `src/main/resources/public/app.js:334-375` `sendMessage()`
  - `src/main/resources/public/app.js:316-332` `handleSseMessage()`
- HTTP 入口、SSE 建立与收尾：
  - `src/main/java/ai/openclaw/demo/server/DemoHttpServer.java:120-173` `handleChat(...)`
  - `src/main/java/ai/openclaw/demo/server/DemoHttpServer.java:287-326` `SseSink`
- 聊天主流程、事件关联和 SSE 转发：
  - `src/main/java/ai/openclaw/demo/gateway/GatewayDemoService.java:101-197` `streamChat(...)`
- `chat.send` RPC 请求：
  - `src/main/java/ai/openclaw/demo/gateway/GatewayDemoService.java:181-192`
  - `src/main/java/ai/openclaw/demo/gateway/GatewayRpcClient.java:75-112` `request(...)`
- Gateway 事件分发：
  - `src/main/java/ai/openclaw/demo/gateway/GatewayRpcClient.java:437-476` `SocketListener.handleEventFrame(...)`

## 2. Demo Chatbot 与 OpenClaw Gateway 的认证流程

这里的认证，不是 Browser 对 Java Demo 的认证，而是 Java Demo 作为 Gateway client 的认证。

```mermaid
sequenceDiagram
    participant Service as GatewayDemoService
    participant Rpc as GatewayRpcClient
    participant Store as DeviceIdentityStore
    participant Auth as DeviceAuth
    participant Gateway as OpenClaw Gateway

    Service->>Rpc: connect()
    Rpc->>Store: loadOrCreateIdentity()

    alt 已有本地设备身份
        Store-->>Rpc: 读取 device-identity.json
    else 首次启动或身份文件损坏
        Store->>Auth: generateIdentity()
        Auth-->>Store: Ed25519 keypair + deviceId
        Store-->>Rpc: 写回 device-identity.json 后返回
    end

    Rpc->>Gateway: buildAsync(wsUrl)
    Gateway-->>Rpc: WebSocket onOpen
    Gateway-->>Rpc: event connect.challenge { payload.nonce }

    Rpc->>Store: loadDeviceToken("operator")
    Store-->>Rpc: device-token.json 或 null
    Rpc->>Auth: buildPayloadV3(deviceId, clientId, mode, role, scopes, signedAtMs, gatewayToken, nonce, platform, deviceFamily)
    Auth-->>Rpc: v3 payload
    Rpc->>Auth: signPayload(privateKey, payload)
    Auth-->>Rpc: Ed25519 signature

    Rpc->>Gateway: req connect
    Note over Rpc,Gateway: params 包含 min/maxProtocol、client、role、scopes、caps、auth.token、auth.deviceToken?、device.id/publicKey/signature/signedAt/nonce

    alt Gateway 返回成功
        Gateway-->>Rpc: res ok { payload }
        Rpc->>Rpc: parseHello(payload)
        opt parseHello(payload).auth.deviceToken 存在
            Rpc->>Store: storeDeviceToken(role, deviceToken, scopes, issuedAtMs)
        end
        Rpc-->>Service: GatewayHelloOk
    else Gateway 返回错误或直接关闭连接
        Gateway-->>Rpc: res error / close
        Rpc-->>Service: 抛出异常
    end
```

### 认证流程对应代码位置

- 连接入口与连接复用：
  - `src/main/java/ai/openclaw/demo/gateway/GatewayRpcClient.java:57-72` `connect()`
- 打开 WS、等待 challenge、连接超时处理：
  - `src/main/java/ai/openclaw/demo/gateway/GatewayRpcClient.java:144-183` `openSocket()`
- Gateway 发来 `connect.challenge` 后，客户端才发送 `connect`：
  - `src/main/java/ai/openclaw/demo/gateway/GatewayRpcClient.java:437-457` `SocketListener.handleEventFrame(...)`
- 组装 `connect` 参数，包括 `auth.token`、可选 `auth.deviceToken` 和 `device.signature`：
  - `src/main/java/ai/openclaw/demo/gateway/GatewayRpcClient.java:231-283` `buildConnectParams(...)`
- `hello-ok` 解析与 device token 落盘：
  - `src/main/java/ai/openclaw/demo/gateway/GatewayRpcClient.java:286-309` `parseHello(...)`
  - `src/main/java/ai/openclaw/demo/gateway/GatewayRpcClient.java:479-526` `SocketListener.handleResponseFrame(...)`
- 设备身份读取/生成与 device token 持久化：
  - `src/main/java/ai/openclaw/demo/auth/DeviceIdentityStore.java:24-50` `loadOrCreateIdentity()`
  - `src/main/java/ai/openclaw/demo/auth/DeviceIdentityStore.java:52-72` `loadDeviceToken(...)`
  - `src/main/java/ai/openclaw/demo/auth/DeviceIdentityStore.java:74-103` `storeDeviceToken(...)`
- `v3` payload 组装与 Ed25519 签名：
  - `src/main/java/ai/openclaw/demo/auth/DeviceAuth.java:42-68` `buildPayloadV3(...)`
  - `src/main/java/ai/openclaw/demo/auth/DeviceAuth.java:70-82` `signPayload(...)`
  - `src/main/java/ai/openclaw/demo/auth/DeviceAuth.java:23-40` `generateIdentity()`

## 3. 为什么必须先等 `connect.challenge`

从当前 Java 实现看，客户端在 `WebSocket.onOpen(...)` 时并不会立刻发 `connect`，而是先调用 `webSocket.request(1)` 继续收帧，只有在收到：

- `event = "connect.challenge"`
- 且 `payload.nonce` 非空

之后，才会：

1. 用这个 `nonce` 组装 `v3` device-auth payload。
2. 用本地私钥对 payload 做 Ed25519 签名。
3. 发送 `req connect`。

直接代码位置：

- `src/main/java/ai/openclaw/demo/gateway/GatewayRpcClient.java:364-367` `onOpen(...)`
- `src/main/java/ai/openclaw/demo/gateway/GatewayRpcClient.java:439-452` `handleEventFrame(...)`
- `src/main/java/ai/openclaw/demo/gateway/GatewayRpcClient.java:440-443` challenge 缺少 `nonce` 时直接报错

这说明当前 demo 的真实握手顺序是：

```text
WebSocket connect
-> Gateway 先发 connect.challenge
-> Java Demo 用 nonce 签名
-> Java Demo 再发 connect
-> Gateway 返回 connect 成功响应，并由 parseHello(...) 解析
```

而不是“WS 一连上客户端就直接先发 `connect`”。

## 4. 配置与状态文件位置

- Gateway WS URL、Gateway token、默认 session key 等配置解析：
  - `src/main/java/ai/openclaw/demo/config/OpenClawConfigLoader.java:52-121`
- 默认配置来源：
  - 环境变量
  - `~/.openclaw/openclaw.json`
  - 默认值
- 本地状态目录默认在：
  - `~/.openclaw/gateway-ws-chat-demo-java`
- 其中保存：
  - `device-identity.json`
  - `device-token.json`

## 5. 可以辅助核对的测试位置

- HTTP 页面、`/api/health`、`/api/messages`、`/api/chat` SSE 形状：
  - `src/test/java/ai/openclaw/demo/server/DemoHttpServerTest.java:27-74`
