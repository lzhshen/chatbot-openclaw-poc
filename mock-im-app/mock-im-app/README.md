# mock-im-app

一个用于本地联调和集成测试的模拟 IM（即时通讯）项目。它把一个最小可用的聊天前端、Flask HTTP API、以及两条 WebSocket 通道放在一起，专门用来模拟“用户 ↔ Mock IM ↔ OpenClaw”之间的消息流。

项目当前实现是单文件后端 `app.py` 加单页面前端 `templates/index.html`，所有会话、账号绑定和消息都只保存在内存中，适合本地调试、协议验证、消息转发测试，不适合生产环境。

## 项目能做什么

- 提供一个浏览器聊天界面，支持登录、查看会话、发送消息、实时接收消息
- 提供 HTTP API，供前端登录、读取账号/会话/消息、提交用户消息
- 提供面向 UI 的 WebSocket，实时推送快照、在线状态和新消息
- 提供面向 OpenClaw 的 WebSocket，模拟外部 IM 网关，把用户消息转发给 OpenClaw
- 提供 OpenClaw 回写消息入口，允许 OpenClaw 通过 HTTP 把回复注入当前会话
- 预置多组测试账号、`userToken` 和 bot 账号绑定关系，方便直接联调
- 对保留命令做拦截，避免测试消息误触发 OpenClaw slash command

## 整体架构

```text
浏览器 UI
  ├─ HTTP      -> Flask API (`/api/*`)
  └─ WS        -> UI WebSocket (`/ws/ui`)

Mock IM Server
  ├─ 内存态：session / account binding / conversation / messages
  ├─ 用户消息入站：`POST /api/user-messages`
  └─ OpenClaw 回写：`POST /api/messages`

OpenClaw / Bot
  └─ WSS 注册  -> OpenClaw WebSocket (`/ws/openclaw`)
```

核心消息链路如下：

1. 用户在前端登录并进入聊天页
2. 前端通过 HTTP 拉取初始化数据，通过 UI WebSocket 订阅实时事件
3. 用户发送消息到 `POST /api/user-messages`
4. 服务端先把消息写入内存并广播给当前用户 UI
5. 服务端再把消息封装成 `chat.message` 事件，通过 OpenClaw WebSocket 转发给对应 bot 账号
6. OpenClaw 处理完成后，调用 `POST /api/messages` 把回复写回
7. 服务端广播 `message.created` 事件，前端实时更新消息列表

## 目录结构

```text
mock-im-app/
├─ app.py                 # Flask + WebSocket 服务，全部后端逻辑
├─ requirements.txt       # Python 依赖
├─ templates/
│  └─ index.html          # 单页聊天 UI
└─ .cert/                 # 运行时生成的自签名证书
```

## 后端组成

### 1. Flask HTTP 服务

`app.py` 同时承担页面渲染和 REST API：

- `GET /`：返回聊天页面
- `POST /api/login`：使用内置测试账号登录，返回临时 session token
- `GET /api/me`：读取当前登录用户信息
- `GET /api/health`：查看服务健康状态、在线账号数、会话数
- `GET /api/accounts`：读取当前用户可见的 bot 账号连接状态
- `GET /api/bindings`：读取当前用户和 bot 的绑定关系
- `GET /api/conversations`：读取当前用户会话列表
- `GET /api/conversations/<conversation_id>/messages`：读取指定会话消息
- `POST /api/user-messages`：用户发消息，服务端会转发给 OpenClaw
- `POST /api/messages`：OpenClaw 或测试脚本回写消息到会话

认证方式很简单：登录后获得一个内存 session token，后续请求通过 `X-Mock-Token` 或 `Authorization: Bearer <token>` 传递。

### 2. UI WebSocket

UI 通道默认地址为：

```text
ws://<PUBLIC_HOST>:19091/ws/ui
```

连接建立后，前端先发送：

```json
{ "type": "auth", "token": "<mock-session-token>" }
```

服务端会返回当前用户可见的数据快照，并持续推送以下事件：

- `snapshot`：当前用户的账号、绑定、会话全量快照
- `presence`：bot 账号在线/离线变化
- `message.created`：会话中新消息创建

### 3. OpenClaw WebSocket

OpenClaw 通道默认地址为：

```text
wss://<PUBLIC_HOST>:19092/ws/openclaw
```

OpenClaw 建立连接后，需先发送注册事件：

```json
{
  "type": "register",
  "accountId": "emp-8-bot",
  "userToken": "8fA2c9Lm1Qx7ZpR4"
}
```

注册成功后，服务端返回：

```json
{
  "type": "registered",
  "role": "openclaw",
  "accountId": "emp-8-bot",
  "userToken": "8fA2c9Lm1Qx7ZpR4"
}
```

之后当用户发消息时，OpenClaw 会收到一条 `chat.message`：

```json
{
  "type": "chat.message",
  "accountId": "emp-8-bot",
  "message": {
    "message_id": "in_xxx",
    "conversation_id": "direct:emp_8",
    "chat_type": "direct",
    "sender_attributes": {
      "uid": "emp_8",
      "name": "user display name",
      "role": "researcher",
      "scene": "internal_office"
    },
    "content": {
      "type": "text",
      "text": "hello"
    }
  }
}
```

当前 WebSocket 入站只处理两类事件：

- `register`：OpenClaw 注册 bot 账号
- `ping`：保活，服务端回复 `pong`

## 前端页面内容

`templates/index.html` 是一个原生 HTML/CSS/JS 单页应用，主要包含两部分：

- 登录页：使用预置测试账号登录
- 聊天页：显示当前用户、bot 在线状态、消息列表和发送输入框

页面行为包括：

- 登录成功后把 token 和用户信息保存到 `localStorage`
- 刷新页面后自动尝试恢复登录状态
- 初始化时通过 `/api/accounts`、`/api/bindings`、`/api/conversations` 拉取数据
- 通过 UI WebSocket 实时接收 `snapshot`、`presence`、`message.created`
- 支持 Enter 发送消息
- 对 AI/助手消息启用 Markdown 渲染，使用 `marked` + `DOMPurify` 做安全渲染
- 对用户消息默认保持纯文本显示

## 内置测试数据

项目预置了 5 个测试用户、5 个 `userToken`、5 个 bot 账号绑定，开箱即用。

### 登录账号

- 用户名：`user1`，密码：`123456`
- 用户名：`user2`，密码：`123456`
- 用户名：`user3`，密码：`123456`
- 用户名：`user4`，密码：`123456`
- 用户名：`user5`，密码：`123456`

### 用户与 bot 绑定

| 用户名 | userId | bot 账号 | userToken |
| --- | --- | --- | --- |
| `user1` | `emp_8` | `emp-8-bot` | `8fA2c9Lm1Qx7ZpR4` |
| `user2` | `emp_9` | `emp-9-bot` | `K3nP7vT2mX9bQ4sL` |
| `user3` | `emp_10` | `emp-10-bot` | `R6wC1yH8uJ4dN2kM` |
| `user4` | `emp_11` | `emp-11-bot` | `T9qV3pL7zB2fW8nX` |
| `user5` | `emp_12` | `emp-12-bot` | `M4sD8kP1xR7vC2qZ` |

## 消息模型

服务端将消息保存为统一结构，关键字段包括：

- `id`：消息 ID
- `conversationId`：会话 ID，默认形如 `direct:<userId>`
- `senderId` / `senderName`：发送者身份
- `source`：消息来源，常见值为 `user` 或 `openclaw`
- `accountId`：所属 bot 账号
- `userId`：所属用户
- `replyToMessageId`：回复目标消息 ID
- `segmentIndex` / `updateMode` / `streamPhase` / `isFinal`：为流式或分段输出预留
- `createdAt` / `updatedAt`：UTC 时间戳

这意味着 `POST /api/messages` 不只能写普通文本，也可以用于模拟分段消息、增量更新或流式输出。

## 保留命令拦截

为避免测试消息误触发 OpenClaw 指令，用户发送到 `POST /api/user-messages` 的文本会检查是否包含以下保留命令：

- `/new`
- `/reset`
- `/compact`
- `/clear`
- `/kill`
- `/stop`
- `/model`
- `/think`
- `/verbose`
- `/fast`
- `/skill`
- `/steer`
- `/status`
- `/help`
- `/session`

命中后接口会返回 `400`，要求重新输入普通消息内容。

## 运行方式

建议使用 Python 3.10+。

### 1. 安装依赖

```bash
pip install -r requirements.txt
```

### 2. 启动服务

```bash
python app.py
```

启动后会同时拉起：

- HTTP UI/API：`http://<PUBLIC_HOST>:19090`
- UI WebSocket：`ws://<PUBLIC_HOST>:19091/ws/ui`
- OpenClaw WebSocket：`wss://<PUBLIC_HOST>:19092/ws/openclaw`

如果 `.cert/` 下不存在证书文件，程序会自动生成开发用自签名证书。

## 配置说明

当前关键配置都写死在 `app.py` 顶部常量中：

- `HTTP_PORT = 19090`
- `UI_WS_PORT = 19091`
- `OPENCLAW_WSS_PORT = 19092`
- `PUBLIC_HOST = "106.75.44.135"`
- `USE_TLS = False`
- `USE_WSS = True`

这意味着：

- 页面访问默认走 HTTP
- UI 的实时推送默认走明文 `ws`
- OpenClaw 接入默认走 `wss`
- 对外展示地址依赖 `PUBLIC_HOST`

如果你是在本机开发，通常需要先把 `PUBLIC_HOST` 改成你的实际 IP、域名或 `127.0.0.1`，否则前端页面中注入的 API / WebSocket 地址可能不可用。

## 适用场景

- 本地模拟企业 IM 接入层
- 联调 OpenClaw 消息接入/消息回写流程
- 测试 bot 在线状态、账号绑定和会话隔离逻辑
- 演示一个最小可用的“前端聊天页 + Mock 后端 + Bot 接入”闭环

## 当前限制

- 所有数据仅保存在内存中，重启即丢失
- 没有数据库、用户系统和权限模型
- 账号、密码、token、绑定关系全部硬编码
- 不适合公网生产部署
- 自签名证书仅适合开发环境
- 当前 OpenClaw WebSocket 主要负责注册和接收用户消息，bot 回复仍通过 HTTP 回写

## 一句话总结

这个项目本质上是一个“OpenClaw 联调沙箱”：它用最小实现模拟了 IM 登录、会话、消息转发和 bot 回写流程，方便你快速验证协议、页面和端到端交互。
