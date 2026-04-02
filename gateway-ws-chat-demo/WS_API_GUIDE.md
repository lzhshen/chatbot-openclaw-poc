# OpenClaw Gateway WebSocket 接口使用文档

这份文档只覆盖 `gateway-ws-chat-demo` 实际使用到的 Gateway WebSocket 接口，目标是回答两个问题：

1. Gateway 原生 WS 最小聊天链路怎么接。
2. 这个 demo 是怎么把原生 WS 封装成浏览器可直接使用的本地接口。

如果你要看完整协议，请以官方文档为准；本文只保留 demo 用到的字段和时序。

## 1. 架构总览

这个 demo 的实际链路不是“浏览器直连 Gateway”，而是三段式：

```text
Browser UI -> Local Node Demo -> OpenClaw Gateway WS
```

- 浏览器只访问本地 demo 服务：`http://127.0.0.1:19096`
- demo 服务再连接 Gateway：`ws://127.0.0.1:18789`
- Gateway token 只保留在服务端，不暴露给前端

对应代码：

- `src/server.ts`：浏览器 HTTP/SSE 封装层
- `src/gateway.ts`：聊天领域逻辑，负责 `chat.history` / `chat.send` / `chat` 事件消费
- `src/gateway-client.ts`：Gateway 原生 WS RPC 客户端

## 2. 运行前提

demo 默认从以下位置读取真实 OpenClaw 配置：

```text
/home/shen/.openclaw/openclaw.json
```

主要读取：

- `gateway.port`
- `gateway.auth.token`

默认值：

- Gateway WS URL：`ws://127.0.0.1:18789`
- Demo URL：`http://127.0.0.1:19096`
- 默认会话：`demo:websocket-chat`
- 本地凭据目录：`/home/shen/.openclaw/gateway-ws-chat-demo`

本地凭据目录里会持久化两类数据：

- 设备身份：本地生成的 device keypair / fingerprint
- 设备令牌：Gateway 在 `hello-ok.auth.deviceToken` 中下发的 token

## 3. 协议模型

Gateway WS 只需要先理解三种帧：

- 请求帧：`{ "type": "req", "id": "...", "method": "...", "params": {...} }`
- 响应帧：`{ "type": "res", "id": "...", "ok": true, "payload": {...} }`
- 事件帧：`{ "type": "event", "event": "...", "payload": {...} }`

这个 demo 实际只消费以下事件和方法：

- 事件：`connect.challenge`、`chat`
- 方法：`connect`、`chat.history`、`chat.send`

## 4. 握手时序

关键点只有两个：

1. WebSocket 建立后，先等 Gateway 下发 `connect.challenge`
2. demo 用 challenge 里的 `nonce` 生成 v3 device-auth 签名，再发送 `connect`

```mermaid
sequenceDiagram
autonumber
participant Demo as Local Node Demo
participant Gateway as OpenClaw Gateway
participant Store as 本地凭据目录

Demo->>Store: 读取或生成 device identity
Demo->>Store: 读取缓存 deviceToken
Demo->>Gateway: 打开 WebSocket
Gateway-->>Demo: event connect.challenge { nonce, ts }
Demo->>Demo: 用 nonce 构造 v3 device-auth payload 并签名
Demo->>Gateway: req connect
Gateway-->>Demo: res ok { type: "hello-ok", protocol, auth.deviceToken? }
alt 返回新的 deviceToken
  Demo->>Store: 持久化 hello-ok.auth.deviceToken
end
```

注意：

- 协议文档写的是“第一帧客户端消息必须是 `connect`”。这里的意思是第一帧“客户端发给服务端”的消息必须是 `connect`；Gateway 自己会先发 `connect.challenge` 事件。
- 这一步失败时，最常见原因是 token 不匹配、没有等待 challenge、或者 device 签名字段不对。

## 5. 接口 1：`connect.challenge`

### 用途

Gateway 在正式认证前下发一次性挑战，客户端必须使用其中的 `nonce` 做 device 签名。

### 事件示例

```json
{
  "type": "event",
  "event": "connect.challenge",
  "payload": {
    "nonce": "0b39b2c0-7d2f-4eb7-a4d7-0d3185a35f3f",
    "ts": 1737264000000
  }
}
```

### demo 怎么用

demo 在 `src/gateway-client.ts` 中监听这个事件，取出 `payload.nonce` 后：

1. 读取本地 device identity
2. 组装 v3 device-auth payload
3. 用私钥签名
4. 把相同的 `nonce` 放回 `connect.params.device.nonce`

如果没收到 `nonce`，demo 会直接报错 `gateway connect challenge missing nonce`。

## 6. 接口 2：`connect`

### 用途

建立 Gateway 会话，声明客户端身份、角色和权限范围。

### demo 最小请求示例

下面只保留 demo 真正发送的关键字段：

```json
{
  "type": "req",
  "id": "req_connect_1",
  "method": "connect",
  "params": {
    "minProtocol": 3,
    "maxProtocol": 3,
    "client": {
      "id": "gateway-client",
      "displayName": "gateway-ws-chat-demo",
      "version": "1.0.0",
      "platform": "linux",
      "deviceFamily": "server",
      "mode": "ui"
    },
    "role": "operator",
    "scopes": ["operator.read", "operator.write"],
    "caps": ["tool-events"],
    "auth": {
      "token": "<gateway-token>",
      "deviceToken": "<cached-device-token>"
    },
    "locale": "zh-CN",
    "userAgent": "gateway-ws-chat-demo/1.0.0",
    "device": {
      "id": "<device-id>",
      "publicKey": "<device-public-key>",
      "signature": "<signature>",
      "signedAt": 1737264000000,
      "nonce": "<connect-challenge-nonce>"
    }
  }
}
```

首次连接时没有缓存 `deviceToken`，`auth.deviceToken` 可以省略。

### 关键字段解释

- `client.id = "gateway-client"`：demo 固定 client id
- `client.mode = "ui"`：这里不是 `operator`，而是 UI 型 operator client
- `role = "operator"`：说明这是控制面客户端，不是 node
- `scopes = ["operator.read", "operator.write"]`：demo 至少要能读历史和发消息
- `caps = ["tool-events"]`：沿用 demo 当前实现
- `auth.token`：来自 `/home/shen/.openclaw/openclaw.json`
- `auth.deviceToken`：来自上一次 `hello-ok`
- `device.*`：签名绑定 device identity 和本次 challenge nonce

### 成功响应示例

```json
{
  "type": "res",
  "id": "req_connect_1",
  "ok": true,
  "payload": {
    "type": "hello-ok",
    "protocol": 3,
    "server": {
      "version": "2026.3.28"
    },
    "auth": {
      "deviceToken": "<new-device-token>",
      "role": "operator",
      "scopes": ["operator.read", "operator.write"]
    },
    "features": {
      "methods": ["connect", "chat.history", "chat.send"],
      "events": ["connect.challenge", "chat"]
    }
  }
}
```

这里的 `features.methods` 和 `features.events` 只是示意性裁剪，只保留 demo 关心的能力；真实 Gateway 返回的列表通常会更多。

### demo 怎么用

demo 在 `src/gateway-client.ts` 里把 `hello-ok` 缓存为连接态，并在存在 `hello-ok.auth.deviceToken` 时写回本地凭据目录，供后续重连复用。

## 7. 接口 3：`chat.history`

### 用途

读取指定 `sessionKey` 的历史消息。demo 页面首次加载时会先调一次，用来恢复当前会话。

### 请求示例

```json
{
  "type": "req",
  "id": "req_history_1",
  "method": "chat.history",
  "params": {
    "sessionKey": "demo:websocket-chat",
    "limit": 200
  }
}
```

### 响应示例

```json
{
  "type": "res",
  "id": "req_history_1",
  "ok": true,
  "payload": {
    "messages": [
      {
        "role": "user",
        "content": [
          { "type": "input_text", "text": "ping" }
        ],
        "timestamp": 1743330000000
      },
      {
        "role": "assistant",
        "content": [
          { "type": "output_text", "text": "pong" }
        ],
        "timestamp": 1743330001000
      }
    ]
  }
}
```

### demo 怎么用

demo 在 `src/gateway.ts` 中调用：

```ts
client.request("chat.history", { sessionKey, limit: 200 })
```

然后只提取可见文本用于 UI 展示：

- 优先读 `message.text`
- 否则遍历 `message.content[*].text`
- 空文本直接忽略

这一步有一个刻意限制：demo 不展示 reasoning / thinking 内容，只展示最终可见文本。

## 8. 接口 4：`chat.send`

### 用途

向指定 `sessionKey` 发送一条用户消息，触发一次新的聊天 run。

### 请求示例

```json
{
  "type": "req",
  "id": "req_send_1",
  "method": "chat.send",
  "params": {
    "sessionKey": "demo:websocket-chat",
    "message": "ping",
    "deliver": false,
    "idempotencyKey": "f33ff15f-8304-4fd4-af9f-402d823e7f65"
  }
}
```

### 关键字段解释

- `sessionKey`：聊天会话标识
- `message`：demo 直接传纯文本
- `deliver: false`：沿用 demo 当前实现
- `idempotencyKey`：demo 直接复用为 `runId`

### 响应特征

`chat.send` 的成功响应只代表“Gateway 已接受这次请求”，不代表答案已经生成完成。真正的流式内容要靠后续 `chat` 事件读取。

### demo 怎么用

demo 在 `src/gateway.ts` 中：

1. 先本地生成一个 `runId`
2. 立刻向浏览器发一条 `chat.started`
3. 调 `chat.send`
4. 再等待同一 `runId` 的 `chat` 事件流

对应代码语义是：

```ts
const runId = randomUUID();

await client.request("chat.send", {
  sessionKey,
  message,
  deliver: false,
  idempotencyKey: runId,
});
```

## 9. 接口 5：`chat` 事件

### 用途

承载聊天 run 的流式输出。demo 当前只处理以下状态：

- `delta`
- `final`
- `error`
- `aborted`

### 事件示例：`delta`

```json
{
  "type": "event",
  "event": "chat",
  "payload": {
    "runId": "f33ff15f-8304-4fd4-af9f-402d823e7f65",
    "sessionKey": "agent:main:demo:websocket-chat",
    "state": "delta",
    "message": {
      "role": "assistant",
      "content": [
        { "type": "output_text", "text": "po" }
      ]
    }
  }
}
```

### 事件示例：`final`

```json
{
  "type": "event",
  "event": "chat",
  "payload": {
    "runId": "f33ff15f-8304-4fd4-af9f-402d823e7f65",
    "sessionKey": "agent:main:demo:websocket-chat",
    "state": "final",
    "stopReason": "completed",
    "message": {
      "role": "assistant",
      "content": [
        { "type": "output_text", "text": "pong" }
      ],
      "timestamp": 1743330001000
    }
  }
}
```

### 事件示例：`error`

```json
{
  "type": "event",
  "event": "chat",
  "payload": {
    "runId": "f33ff15f-8304-4fd4-af9f-402d823e7f65",
    "state": "error",
    "errorMessage": "chat error"
  }
}
```

### demo 怎么用

demo 在 `src/gateway.ts` 里订阅所有 Gateway 事件，但只处理：

- `frame.event === "chat"`
- `payload.runId === 当前请求的 runId`

这点很重要：真实 Gateway 事件里的 `sessionKey` 可能会被规范化成类似 `agent:main:demo:websocket-chat` 的形式，所以 demo 不拿它做主关联键，而是用 `runId`。

状态映射关系如下：

- `delta` -> SSE `chat.delta`
- `final` -> SSE `chat.final`
- `error` -> SSE `chat.error`
- `aborted` -> SSE `chat.aborted`

前端再把这些 SSE 事件映射成 UI 状态：

- `chat.started`：插入一条空的 assistant 占位消息
- `chat.delta`：持续更新占位消息内容
- `chat.final`：收口为最终 assistant 消息
- `chat.error`：把占位消息标记为错误，或者追加一条系统错误消息

## 10. 聊天完整时序

这张图是 demo 当前真实链路：

```mermaid
sequenceDiagram
autonumber
actor User as 用户
participant Browser as Browser UI
participant Demo as Local Node Demo
participant Gateway as OpenClaw Gateway

User->>Browser: 输入消息并提交
Browser->>Demo: POST /api/chat { sessionKey, message }
Demo->>Demo: 生成 runId
Demo-->>Browser: SSE chat.started { runId, sessionKey }
Demo->>Gateway: req chat.send { sessionKey, message, deliver:false, idempotencyKey: runId }
Gateway-->>Demo: res ok
loop 流式输出期间
  Gateway-->>Demo: event chat { runId, state:"delta", message }
  Demo-->>Browser: SSE chat.delta { runId, text }
end
alt 成功结束
  Gateway-->>Demo: event chat { runId, state:"final", message, stopReason }
  Demo-->>Browser: SSE chat.final { runId, message, stopReason }
else 出错
  Gateway-->>Demo: event chat { runId, state:"error", errorMessage }
  Demo-->>Browser: SSE chat.error { runId, error }
end
Demo-->>Browser: SSE [DONE]
```

页面刷新时的历史恢复链路则更简单：

```mermaid
sequenceDiagram
autonumber
participant Browser as Browser UI
participant Demo as Local Node Demo
participant Gateway as OpenClaw Gateway

Browser->>Demo: GET /api/health
Demo->>Gateway: 建立或复用已握手连接
Gateway-->>Demo: connect.challenge + connect + hello-ok
Demo-->>Browser: 当前配置和连接状态
Browser->>Demo: GET /api/messages?sessionKey=demo:websocket-chat
Demo->>Gateway: req chat.history { sessionKey, limit: 200 }
Gateway-->>Demo: res { messages }
Demo-->>Browser: 可见消息列表
```

## 11. demo 本地 HTTP 封装

下面这几个接口不是 Gateway 官方接口，而是 demo 为浏览器做的本地封装：

### `GET /api/health`

用途：

- 检查 demo 配置是否完整
- 检查 Gateway 是否已连通
- 返回默认 `sessionKey`

浏览器启动时先调这个接口，再决定加载哪个会话。

### `GET /api/messages?sessionKey=...`

用途：

- 读取一个会话的历史消息

它内部其实就是：

```text
chat.history(sessionKey, limit=200)
```

然后把 Gateway 返回的消息转成前端更容易渲染的结构。

### `POST /api/chat`

用途：

- 发送一条用户消息
- 用 SSE 把 `chat.started` / `chat.delta` / `chat.final` / `chat.error` 回传给浏览器

请求示例：

```json
{
  "sessionKey": "demo:websocket-chat",
  "message": "ping"
}
```

返回不是 JSON，而是 `text/event-stream`。因此浏览器侧是：

1. 发一次普通 HTTP POST
2. 持续读取 SSE
3. 在本地把 SSE 事件转成聊天 UI

这样做的原因很直接：浏览器不用自己处理 Gateway token、device auth 和 WS 握手。

## 12. 最小接入建议

如果你要自己写一个最小 Gateway WS 客户端，按这个顺序就够了：

1. 打开 WebSocket
2. 等 `connect.challenge`
3. 用 challenge nonce 做 v3 device 签名
4. 发送 `connect`
5. 成功后调用 `chat.history`
6. 发送 `chat.send`
7. 用 `runId` 关联后续 `chat` 事件，直到 `final` 或 `error`

如果你只是想复用这个 demo 的浏览器接入方式，则不需要自己实现 Gateway WS，直接调用 demo 本地接口：

1. `GET /api/health`
2. `GET /api/messages`
3. `POST /api/chat`

## 13. 常见问题

### 为什么不能在 `ws.onopen` 后马上发 `connect`？

因为当前 Gateway 要求所有连接都签名 challenge nonce。demo 必须先等 `connect.challenge`，否则会出现 `DEVICE_AUTH_*` 类认证失败。

### 为什么 `chat.send` 成功了，但还没有答案？

因为 `chat.send` 只是“请求已接受”。真正的输出在后续 `chat` 事件里，通常会经历若干个 `delta`，最后才到 `final`。

### 为什么 demo 用 `runId` 关联事件，而不是直接用 `sessionKey`？

因为真实 Gateway 的事件 `sessionKey` 可能会被规范化。demo 实测链路里，稳定的一次请求关联键是 `runId`，而它正好也是 `chat.send.idempotencyKey`。

### 为什么历史消息里看不到 thinking？

这是 demo 的刻意行为。`chat.history` 的原始结构可能包含更多块，但 demo 只保留可见文本，避免把内部 reasoning 暴露到 UI。

## 14. 参考资料

官方文档：

- `/home/shen/dev/openclaw/docs/gateway/protocol.md`
- `/home/shen/dev/openclaw/docs/gateway/index.md`

demo 源码：

- `/mnt/d/02-Dev/openclaw-im/gateway-ws-chat-demo/src/gateway-client.ts`
- `/mnt/d/02-Dev/openclaw-im/gateway-ws-chat-demo/src/gateway.ts`
- `/mnt/d/02-Dev/openclaw-im/gateway-ws-chat-demo/src/server.ts`
- `/mnt/d/02-Dev/openclaw-im/gateway-ws-chat-demo/src/public/app.ts`
- `/mnt/d/02-Dev/openclaw-im/gateway-ws-chat-demo/src/public/chat-state.ts`
