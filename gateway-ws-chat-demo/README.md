# gateway-ws-chat-demo

一个独立的 TypeScript + Node.js 示例，使用 OpenClaw Gateway 的原生 WebSocket 协议实现最小聊天页。

它对接的是真实 Gateway WS 控制面，而不是 `POST /v1/responses` 兼容 HTTP 面：

- `connect`
- `chat.history`
- `chat.send`
- `chat` 事件流

接口和时序说明见：

- `WS_API_GUIDE.md`

## 配置来源

服务端按以下顺序读取配置：

1. 环境变量
2. `/home/shen/.openclaw/openclaw.json`
3. 默认值

支持的环境变量：

- `OPENCLAW_GATEWAY_WS_URL`
- `OPENCLAW_GATEWAY_TOKEN`
- `OPENCLAW_OPERATOR_SCOPES`
- `OPENCLAW_DEMO_SESSION_KEY`
- `OPENCLAW_DEMO_STATE_DIR`
- `OPENCLAW_CONFIG_DIR`
- `OPENCLAW_CONFIG_PATH`
- `DEMO_PORT`

默认配置目录：

```text
/home/shen/.openclaw
```

默认会话 key：

```text
demo:websocket-chat
```

默认本地凭据目录：

```text
/home/shen/.openclaw/gateway-ws-chat-demo
```

这里会保存 demo 自己的 device identity 和 Gateway 下发的 device token。

## 运行前提

先确认本机 Gateway 已启动：

```bash
openclaw gateway --port 18789
```

如果你的 Gateway 已经用默认配置监听在 `ws://127.0.0.1:18789`，demo 会自动读取：

- `gateway.port`
- `gateway.auth.token`

## 启动

```bash
npm install
npm run build
npm start
```

默认访问：

```text
http://127.0.0.1:19096
```

## 开发

```bash
npm run dev
```

## 测试

运行单元和集成测试：

```bash
npm test
```

运行真实 Gateway smoke test：

```bash
npm run smoke:real
```

`smoke:real` 会执行：

1. Gateway WS `connect`
2. `chat.history`
3. `chat.send`
4. 等待 `chat` final 事件

## UI 行为

- 浏览器只访问本地 Node demo 服务
- Gateway token 不暴露到前端
- 页面首次加载会用当前 `sessionKey` 拉取 `chat.history`
- “新建会话”会切换到一个新的 demo session key，不会删除 Gateway 里的旧历史
