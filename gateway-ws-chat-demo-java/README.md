# gateway-ws-chat-demo-java

一个独立的 Java 17 + Maven 示例，使用 OpenClaw Gateway 的原生 WebSocket 协议实现最小聊天页。

它复刻的是现有 `gateway-ws-chat-demo` 的三段式架构：

```text
Browser UI -> Local Java Demo -> OpenClaw Gateway WS
```

浏览器只访问本地 Java 服务，Gateway token 不暴露到前端。

## 对接协议

这个 demo 直接对接 OpenClaw Gateway 的原生 WebSocket 控制面，最小链路为：

- `connect.challenge`
- `connect`
- `chat.history`
- `chat.send`
- `chat` 事件流

## 配置来源

按以下顺序读取配置：

1. 环境变量
2. `~/.openclaw/openclaw.json`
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

默认值：

- Demo 端口：`19097`
- 默认会话：`demo:websocket-chat`
- Java demo state 目录：`~/.openclaw/gateway-ws-chat-demo-java`

该 state 目录会保存：

- `device-identity.json`
- `device-token.json`

## 运行前提

先确认本机 Gateway 已启动：

```bash
openclaw gateway run --port 18789
```

如果你的 `~/.openclaw/openclaw.json` 已配置默认 Gateway token，demo 会自动读取：

- `gateway.port`
- `gateway.auth.token`

## 启动 Web Demo

```bash
mvn package
java -jar target/gateway-ws-chat-demo-java-1.0.0.jar
```

默认访问：

```text
http://127.0.0.1:19097
```

## 真实联调 Smoke Test

```bash
java -jar target/gateway-ws-chat-demo-java-1.0.0.jar smoke-real
```

该命令会执行：

1. Gateway WS `connect`
2. `chat.history`
3. `chat.send`
4. 等待 `chat.final`

## 健康检查

```bash
java -jar target/gateway-ws-chat-demo-java-1.0.0.jar health
```
