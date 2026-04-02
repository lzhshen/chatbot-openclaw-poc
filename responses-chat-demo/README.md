# responses-chat-demo

一个独立的 TypeScript + Node.js 示例，使用 OpenClaw Gateway 的 `POST /v1/responses` 和 SSE 流式事件实现最小聊天页。

这个 demo 的目标是对标当前仓库里 chatbot demo 的核心能力：

- 发送消息
- 流式展示回复
- 保留上下文
- Markdown 渲染
- 错误展示
- 清空当前会话

它不再模拟 IM 网关、多 bot、登录态或双 WebSocket 链路。

## 目录

```text
responses-chat-demo/
├─ package.json
├─ tsconfig.json
├─ src/
│  ├─ config.ts
│  ├─ gateway.ts
│  ├─ server.ts
│  ├─ types.ts
│  └─ public/
│     ├─ app.ts
│     ├─ chat-state.ts
│     ├─ index.html
│     ├─ sse.ts
│     └─ styles.css
├─ scripts/
│  └─ smoke-real.ts
└─ tests/
```

## 配置来源

服务端会按以下顺序读取配置：

1. 环境变量
2. `/home/shen/.openclaw/openclaw.json`
3. 默认值

支持的环境变量：

- `OPENCLAW_GATEWAY_BASE_URL`
- `OPENCLAW_GATEWAY_TOKEN`
- `OPENCLAW_AGENT_ID`
- `OPENCLAW_BACKEND_MODEL`
- `OPENCLAW_OPERATOR_SCOPES`
- `OPENCLAW_CONFIG_DIR`
- `OPENCLAW_CONFIG_PATH`
- `DEMO_PORT`

默认配置目录是：

```text
/home/shen/.openclaw
```

默认会发送：

```text
x-openclaw-scopes: operator.read,operator.write
```

这是当前本机 OpenClaw 版本访问 `/v1/models` 和 `/v1/responses` 所必需的请求头；只带 `Authorization: Bearer <gateway.auth.token>` 会通过基础认证，但仍可能被兼容 HTTP 面返回 `missing scope: operator.read/write`。

## 启动

```bash
npm install
npm run build
npm start
```

默认打开：

```text
http://127.0.0.1:19095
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

运行真实 OpenClaw smoke test：

```bash
npm run smoke:real
```

`smoke:real` 会做两步检查：

1. `GET /v1/models`
2. `POST /v1/responses`

如果 `POST /v1/responses` 返回 `404`，通常表示还没有启用：

```json
{
  "gateway": {
    "http": {
      "endpoints": {
        "responses": {
          "enabled": true
        }
      }
    }
  }
}
```

## UI 行为

- 浏览器只访问本地 Node 代理
- Gateway token 只保存在服务端
- 前端将最新 `response.id` 保存到 `localStorage`
- 下一轮请求自动带上 `previous_response_id`
- “清空会话”会同时清空消息列表和上下文锚点
