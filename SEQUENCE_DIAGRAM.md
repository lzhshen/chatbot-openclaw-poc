# Mock IM / Plugin / OpenClaw 时序图

这份文档基于当前仓库代码的真实行为整理，主要对应以下实现：

- `mock-im-app/mock-im-app/app.py`
- `mock-im-app/mock-im-app/templates/index.html`
- `openclaw-channel-internal-im/openclaw-channel-internal-im/index.js`

目标是把以下三者之间的关键交互画清楚：

- Mock IM App
- Plugin
- OpenClaw

同时补齐浏览器 UI、初始化、心跳、回写和失败分支。

## 1. 参与方

- `用户`：在浏览器中输入消息的人
- `浏览器 UI`：`index.html` 单页应用
- `Mock IM HTTP`：Flask HTTP API，端口 `19090`
- `Mock IM UI WS`：前端实时推送 WebSocket，端口 `19091`，路径 `/ws/ui`
- `Mock IM OpenClaw WS`：插件接入 WebSocket，端口 `19092`，路径 `/ws/openclaw`
- `Plugin`：`openclaw-channel-internal-im`
- `OpenClaw Runtime`：插件内部调用的 OpenClaw runtime / channel framework

## 2. 初始化时序图

```mermaid
%%{init: {'theme': 'base', 'themeVariables': { 'primaryColor': '#282c34', 'edgeLabelBackground':'#282c34', 'mainBkg': '#282c34', 'primaryTextColor': '#abb2bf', 'lineColor': '#abb2bf', 'tertiaryColor': '#21252b', 'fontFamily': 'arial', 'actorBkg': '#282c34', 'actorBorder': '#61afef', 'actorTextColor': '#abb2bf', 'signalColor': '#abb2bf', 'signalTextColor': '#abb2bf', 'noteBkgColor': '#21252b', 'noteTextColor': '#abb2bf', 'noteBorderColor': '#61afef'}}}%%
sequenceDiagram
autonumber
actor User as 用户
participant Browser as 浏览器 UI
participant MockHttp as Mock IM HTTP
participant MockUiWs as Mock IM UI WS
participant MockOcWs as Mock IM OpenClaw WS
participant Plugin as Plugin
participant OpenClaw as OpenClaw Runtime

Note over MockHttp,MockOcWs: Mock IM App 启动
MockHttp->>MockUiWs: 启动 UI WebSocket 线程
MockHttp->>MockOcWs: 启动 OpenClaw WebSocket 线程
MockOcWs-->>MockHttp: ws_ready = true
MockHttp->>MockHttp: 启动 Flask HTTP 服务

Note over OpenClaw,Plugin: OpenClaw Gateway / Plugin 初始化
OpenClaw->>Plugin: 加载插件并执行 register/apply
Plugin->>OpenClaw: registerChannel({ plugin })
alt OpenClaw 显式调用 gateway.startAccount
  OpenClaw->>Plugin: startAccount(ctx)
else 没有显式启动
  Plugin->>Plugin: 启动 passive runtime 定时兜底
end
Plugin->>Plugin: 解析账号配置和 userToken
Plugin->>MockOcWs: 建立 WebSocket 连接 wss://...:19092/ws/openclaw
Plugin->>MockOcWs: 发送 register(accountId, userToken, channel, inbound, outbound)
MockOcWs->>MockOcWs: 校验 accountId / userToken
MockOcWs->>MockOcWs: 记录 account_sockets[accountId]
MockOcWs->>MockOcWs: 更新 account_bindings
MockOcWs-->>Plugin: 返回 registered
MockOcWs-->>MockUiWs: 广播 presence(connected=true)
loop 连接存活期间
  Plugin->>MockOcWs: 发送 ping
  MockOcWs-->>Plugin: 返回 pong
end
opt 连接关闭或异常
  Plugin->>Plugin: 等待随机 500-5000ms
  Plugin->>MockOcWs: 重新连接并重新注册
end

Note over User,MockUiWs: 浏览器初始化
User->>Browser: 打开聊天页 /
Browser->>MockHttp: GET /
MockHttp-->>Browser: index.html + API_BASE_URL + UI_WS_URL
User->>Browser: 提交登录表单
Browser->>MockHttp: POST /api/login
MockHttp->>MockHttp: 生成内存 session token
MockHttp-->>Browser: 返回 token + user
Browser->>Browser: 写入 localStorage
Browser->>MockHttp: GET /api/accounts
MockHttp-->>Browser: 当前用户可见账号
Browser->>MockHttp: GET /api/bindings
MockHttp-->>Browser: 当前用户绑定关系
Browser->>MockHttp: GET /api/conversations
MockHttp-->>Browser: 会话列表
loop 对每个会话
  Browser->>MockHttp: GET /api/conversations/<id>/messages
  MockHttp-->>Browser: 历史消息
end
Browser->>MockUiWs: 连接 ws://...:19091/ws/ui
Browser->>MockUiWs: 发送 auth(token)
MockUiWs-->>Browser: 返回 snapshot(accounts, bindings, conversations)
Browser->>Browser: 渲染当前聊天页
```

## 3. 用户发送消息到收到回复的完整时序图

```mermaid
%%{init: {'theme': 'base', 'themeVariables': { 'primaryColor': '#282c34', 'edgeLabelBackground':'#282c34', 'mainBkg': '#282c34', 'primaryTextColor': '#abb2bf', 'lineColor': '#abb2bf', 'tertiaryColor': '#21252b', 'fontFamily': 'arial', 'actorBkg': '#282c34', 'actorBorder': '#61afef', 'actorTextColor': '#abb2bf', 'signalColor': '#abb2bf', 'signalTextColor': '#abb2bf', 'noteBkgColor': '#21252b', 'noteTextColor': '#abb2bf', 'noteBorderColor': '#61afef'}}}%%
sequenceDiagram
autonumber
actor User as 用户
participant Browser as 浏览器 UI
participant MockHttp as Mock IM HTTP
participant MockUiWs as Mock IM UI WS
participant MockOcWs as Mock IM OpenClaw WS
participant Plugin as Plugin
participant OpenClaw as OpenClaw Runtime

User->>Browser: 输入消息并按 Enter
Browser->>MockHttp: POST /api/user-messages<br/>X-Mock-Token + {conversationId, text}

MockHttp->>MockHttp: require_session()
MockHttp->>MockHttp: 校验 text
MockHttp->>MockHttp: contains_reserved_command(text)

alt 命中保留命令
  MockHttp-->>Browser: 400 reservedCommand
  Browser->>Browser: toast 显示错误
else 文本合法
  MockHttp->>MockHttp: 通过 userId -> accountId 找绑定账号
  MockHttp->>MockHttp: ensure_conversation(conversationId)
  MockHttp->>MockHttp: build_message(source=user)
  MockHttp->>MockHttp: add_message() 写入内存
  MockHttp-->>MockUiWs: 广播 message.created(user)
  MockUiWs-->>Browser: 推送 message.created(user)
  Browser->>Browser: upsertConversationMessage() + render()

  alt Plugin 已连接
    MockHttp->>MockOcWs: 发送 chat.message
    MockOcWs-->>Plugin: WebSocket message
    MockHttp-->>Browser: 200 ok

    Plugin->>Plugin: handleInboundMessage({ ctx, account, data })
    Plugin->>Plugin: 提取 senderId / conversationId / text
    Plugin->>OpenClaw: resolveAgentRoute(...)
    Plugin->>OpenClaw: recordInboundSession(...)

    Plugin->>MockHttp: POST /api/messages<br/>thinking 占位消息
    MockHttp->>MockHttp: 校验 accountId / userId / userToken
    MockHttp->>MockHttp: build_message(source=openclaw, streamPhase=thinking)
    MockHttp->>MockHttp: add_message() 写入内存
    MockHttp-->>MockUiWs: 广播 message.created(thinking)
    MockUiWs-->>Browser: 推送 message.created(thinking)
    Browser->>Browser: 渲染“思考中，请稍候...”

    Plugin->>OpenClaw: dispatchReplyWithBufferedBlockDispatcher(...)
    OpenClaw-->>Plugin: 返回回复块 / Markdown / 工具输出

    loop 每个回复块
      Plugin->>MockHttp: POST /api/messages<br/>{text, replyToMessageId, segmentIndex, messageId, updateMode, streamPhase, isFinal}
      MockHttp->>MockHttp: 生成 OpenClaw 消息对象
      MockHttp->>MockHttp: add_message() 写入内存
      MockHttp-->>MockUiWs: 广播 message.created(chunk)
      MockUiWs-->>Browser: 推送 message.created(chunk)
      Browser->>Browser: 追加到会话并重渲染
    end

    Note over Browser,MockHttp: 当前前端不会按 messageId 合并流式片段<br/>而是直接追加显示
  else Plugin 未连接
    MockHttp->>MockHttp: get_account_socket(accountId) 失败
    MockHttp-->>Browser: 503 OpenClaw account ... is not connected
    Note over Browser,MockHttp: 注意：虽然 HTTP 返回失败<br/>但用户消息已经先写入内存并通过 UI WebSocket 广播
  end
end
```

## 4. 关键链路拆解

### 4.1 用户消息入站

1. 浏览器通过 `POST /api/user-messages` 发送文本。
2. Mock IM App 先做 session 校验、保留命令拦截、用户和账号绑定解析。
3. 用户消息先写入内存会话，再通过 UI WebSocket 立即推给当前用户页面。
4. 随后才把这条消息封装成 `chat.message`，转发给 Plugin 所连的 `/ws/openclaw` 通道。

这意味着用户在浏览器里通常会先看到自己的消息，再等待 OpenClaw 回复。

### 4.2 Plugin 与 OpenClaw 的关系

Plugin 不直接“生成答案”，它做的是桥接：

1. 从 Mock IM App 的 OpenClaw WebSocket 收到 `chat.message`
2. 把消息转成 OpenClaw runtime 能理解的 inbound context
3. 调用 OpenClaw channel runtime 完成路由、session 记录、回复分发
4. 把 OpenClaw 产出的回复块重新通过 `POST /api/messages` 回写给 Mock IM App

所以链路是：

`Mock IM App -> Plugin -> OpenClaw Runtime -> Plugin -> Mock IM App`

### 4.3 回复为什么会分多段

Plugin 会在真正回复前先发一条占位消息：

- `🤖 思考中，请稍候...`

之后再按 `dispatchReplyWithBufferedBlockDispatcher(...)` 的输出块逐段回写，每段都带：

- `segmentIndex`
- `messageId`
- `streamPhase`
- `isFinal`

但当前 Mock IM App 和前端都没有做“同一消息更新合并”，所以浏览器看到的是多条消息依次追加，而不是一条消息逐步刷新。

## 5. 架构视角泳道图

这张图比前面的业务时序图更细，重点是把 Mock IM App 内部拆开，展示状态存取和两条 WebSocket 通道分别承担什么职责。

```mermaid
%%{init: {'theme': 'base', 'themeVariables': { 'primaryColor': '#282c34', 'edgeLabelBackground':'#282c34', 'mainBkg': '#282c34', 'primaryTextColor': '#abb2bf', 'lineColor': '#abb2bf', 'tertiaryColor': '#21252b', 'fontFamily': 'arial', 'actorBkg': '#282c34', 'actorBorder': '#61afef', 'actorTextColor': '#abb2bf', 'signalColor': '#abb2bf', 'signalTextColor': '#abb2bf', 'noteBkgColor': '#21252b', 'noteTextColor': '#abb2bf', 'noteBorderColor': '#61afef'}}}%%
sequenceDiagram
autonumber
actor User as 用户
participant Browser as 浏览器 UI
participant Flask as Mock IM Flask HTTP
participant UiWs as Mock IM UI WS
participant OcWs as Mock IM OpenClaw WS
participant State as MockImState
participant Plugin as Plugin
participant OpenClaw as OpenClaw Runtime

Note over Plugin,OcWs: 账号注册与在线态建立
Plugin->>OcWs: WebSocket connect /ws/openclaw
Plugin->>OcWs: register(accountId, userToken)
OcWs->>State: set_account_socket(accountId, userToken, socket)
State-->>OcWs: account snapshot
OcWs-->>Plugin: registered
OcWs->>UiWs: broadcast(presence connected=true)
UiWs-->>Browser: presence

Note over User,UiWs: 登录与页面初始化
User->>Browser: 打开页面并登录
Browser->>Flask: POST /api/login
Flask->>State: create_token(username)
State-->>Flask: session token
Flask-->>Browser: token + user

Browser->>Flask: GET /api/accounts
Flask->>State: snapshot_for_user(userId)
State-->>Flask: accounts
Flask-->>Browser: accounts

Browser->>Flask: GET /api/bindings
Flask->>State: snapshot_for_user(userId)
State-->>Flask: bindings
Flask-->>Browser: bindings

Browser->>Flask: GET /api/conversations
Flask->>State: snapshot_for_user(userId)
State-->>Flask: conversations
Flask-->>Browser: conversations

Browser->>UiWs: WebSocket connect /ws/ui
Browser->>UiWs: auth(token)
UiWs->>State: get_session(token)
State-->>UiWs: session
UiWs->>State: snapshot_for_user(userId)
State-->>UiWs: snapshot
UiWs-->>Browser: snapshot

Note over User,OpenClaw: 用户消息到回复闭环
User->>Browser: 输入消息并发送
Browser->>Flask: POST /api/user-messages
Flask->>State: get_session(token)
State-->>Flask: session
Flask->>Flask: 校验 text / 保留命令
Flask->>State: get_account_for_user(userId)
State-->>Flask: accountId
Flask->>State: ensure_conversation(conversationId, userId, userName, accountId)
State-->>Flask: conversation
Flask->>State: build_message(source=user)
State-->>Flask: user message
Flask->>State: add_message(message)
State-->>Flask: conversation updated
Flask->>UiWs: broadcast(message.created user)
UiWs-->>Browser: message.created
Flask->>State: get_account_socket(accountId)
State-->>Flask: openclaw websocket

alt Plugin 已连接
  Flask->>OcWs: chat.message
  OcWs-->>Plugin: inbound event
  Flask-->>Browser: 200 ok

  Plugin->>OpenClaw: resolveAgentRoute
  Plugin->>OpenClaw: recordInboundSession
  Plugin->>Flask: POST /api/messages thinking
  Flask->>State: 读取 account_bindings
  Flask->>State: ensure_conversation(...)
  Flask->>State: build_message(source=openclaw, streamPhase=thinking)
  Flask->>State: add_message(message)
  Flask->>UiWs: broadcast(message.created thinking)
  UiWs-->>Browser: message.created

  Plugin->>OpenClaw: dispatchReplyWithBufferedBlockDispatcher
  OpenClaw-->>Plugin: 回复块

  loop 每个回复块
    Plugin->>Flask: POST /api/messages reply chunk
    Flask->>State: 校验绑定与会话归属
    Flask->>State: build_message(source=openclaw, streamPhase, segmentIndex, isFinal)
    Flask->>State: add_message(message)
    Flask->>UiWs: broadcast(message.created chunk)
    UiWs-->>Browser: message.created
  end
else Plugin 未连接
  Flask-->>Browser: 503 OpenClaw account is not connected
  Note over Browser,Flask: 但用户消息已写入 State<br/>且已通过 UI WS 推给页面
end
```

### 5.1 两个 WebSocket 线程的职责边界图

上一版关系图不够直观。这里改成“先看表，再看两条独立回路”。

#### 先看结论

| 线程 | 路径 | 服务对象 | 建连后第一件事 | 主要接收什么 | 主要发出什么 | 核心角色 |
| --- | --- | --- | --- | --- | --- | --- |
| `UI WS` | `/ws/ui` | 浏览器前端 | `auth(token)` | 基本上不接业务消息，只等前端保持连接 | `snapshot`、`presence`、`message.created` | 给前端做“实时订阅推送” |
| `OpenClaw WS` | `/ws/openclaw` | Plugin | `register(accountId, userToken)` | `register`、`ping` | `registered`、`pong`、`chat.message` | 给 Plugin 做“账号接入和入站投递” |

最容易混淆的一点是：

- 用户消息去 Plugin，走的是 `Mock IM HTTP -> Mock IM OpenClaw WS -> Plugin`
- Plugin 回复回 Mock IM，不走 `/ws/openclaw`，而是走 `Plugin -> POST /api/messages -> Mock IM HTTP -> Mock IM UI WS -> Browser`

#### 图 A: `UI WS` 线程只负责浏览器实时订阅

```mermaid
%%{init: {'theme': 'base', 'themeVariables': { 'primaryColor': '#282c34', 'edgeLabelBackground':'#282c34', 'mainBkg': '#282c34', 'primaryTextColor': '#abb2bf', 'lineColor': '#abb2bf', 'tertiaryColor': '#21252b', 'fontFamily': 'arial', 'actorBkg': '#282c34', 'actorBorder': '#61afef', 'actorTextColor': '#abb2bf', 'signalColor': '#abb2bf', 'signalTextColor': '#abb2bf', 'noteBkgColor': '#21252b', 'noteTextColor': '#abb2bf', 'noteBorderColor': '#61afef'}}}%%
sequenceDiagram
autonumber
actor User as 用户
participant Browser as 浏览器 UI
participant UiWs as Mock IM UI WS
participant State as MockImState
participant Flask as Mock IM HTTP

Note over Browser,UiWs: 这条连接只服务浏览器前端
User->>Browser: 打开页面并登录
Browser->>UiWs: WebSocket connect /ws/ui
Browser->>UiWs: auth(token)
UiWs->>State: get_session(token)
UiWs->>State: snapshot_for_user(userId)
UiWs-->>Browser: snapshot(accounts, bindings, conversations)

Note over Flask,UiWs: 后续 UI WS 只负责“推送”，不负责把用户消息发给 Plugin
Flask->>UiWs: broadcast(presence)
UiWs-->>Browser: presence
Flask->>UiWs: broadcast(message.created)
UiWs-->>Browser: message.created
```

#### 图 B: `OpenClaw WS` 线程只负责 Plugin 接入和入站投递

```mermaid
%%{init: {'theme': 'base', 'themeVariables': { 'primaryColor': '#282c34', 'edgeLabelBackground':'#282c34', 'mainBkg': '#282c34', 'primaryTextColor': '#abb2bf', 'lineColor': '#abb2bf', 'tertiaryColor': '#21252b', 'fontFamily': 'arial', 'actorBkg': '#282c34', 'actorBorder': '#61afef', 'actorTextColor': '#abb2bf', 'signalColor': '#abb2bf', 'signalTextColor': '#abb2bf', 'noteBkgColor': '#21252b', 'noteTextColor': '#abb2bf', 'noteBorderColor': '#61afef'}}}%%
sequenceDiagram
autonumber
participant Flask as Mock IM HTTP
participant OcWs as Mock IM OpenClaw WS
participant State as MockImState
participant Plugin as Plugin
participant OpenClaw as OpenClaw Runtime

Note over Plugin,OcWs: 这条连接只服务 Plugin，不给浏览器用
Plugin->>OcWs: WebSocket connect /ws/openclaw
Plugin->>OcWs: register(accountId, userToken)
OcWs->>State: set_account_socket(accountId, userToken, socket)
OcWs-->>Plugin: registered

loop 保活
  Plugin->>OcWs: ping
  OcWs-->>Plugin: pong
end

Note over Flask,Plugin: 当用户发消息时，HTTP 会借这条连接把消息投递给 Plugin
Flask->>State: get_account_socket(accountId)
State-->>Flask: plugin websocket
Flask->>OcWs: send chat.message
OcWs-->>Plugin: chat.message
Plugin->>OpenClaw: 调用 runtime

Note over Plugin,Flask: Plugin 回复时不走这条 WS 回来
Plugin->>Flask: POST /api/messages
Flask->>Flask: add_message + broadcast
```

如果只记一句话：

- `UI WS` 解决“页面怎么实时看到变化”
- `OpenClaw WS` 解决“Plugin 怎么挂进来并接收用户消息”
- 回复回来的最后一跳，走的是 HTTP，不是 `OpenClaw WS`

## 6. 关键协议点

### 6.1 Browser -> Mock IM App

- `POST /api/login`
- `GET /api/accounts`
- `GET /api/bindings`
- `GET /api/conversations`
- `GET /api/conversations/<id>/messages`
- `POST /api/user-messages`
- `WS /ws/ui`：`auth -> snapshot / presence / message.created`

### 6.2 Plugin -> Mock IM App

- `WS /ws/openclaw`
  - 注册：`register`
  - 心跳：`ping / pong`
  - 入站：接收 `chat.message`
- `POST /api/messages`
  - 回写占位消息
  - 回写正式回复
  - 回写流式分片

### 6.3 Plugin -> OpenClaw Runtime

- `resolveAgentRoute(...)`
- `recordInboundSession(...)`
- `dispatchReplyWithBufferedBlockDispatcher(...)`

这些调用发生在 Plugin 内部，对 Mock IM App 来说不可见，但决定了最终回复内容和分段方式。

## 7. 一句话总结

这套链路的本质是：

1. 浏览器把用户消息交给 Mock IM App
2. Mock IM App 通过 WebSocket 把消息转给 Plugin
3. Plugin 把消息交给 OpenClaw Runtime 处理
4. Plugin 再通过 HTTP 把回复回写给 Mock IM App
5. Mock IM App 通过 UI WebSocket 把回复实时推回浏览器

如果只看最核心的闭环，就是：

`User -> Browser -> Mock IM App -> Plugin -> OpenClaw -> Plugin -> Mock IM App -> Browser`
