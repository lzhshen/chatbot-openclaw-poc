# Mock IM API 接口文档

**版本：** v1.0\
**基础地址：** `http://127.0.0.1:19090`\
**最后更新：** 2026年3月27日

***

## 目录

1. [概述](#一概述)
2. [认证方式](#二认证方式)
3. [HTTP API](#三http-api)
4. [WebSocket 协议](#四websocket-协议)
5. [数据模型](#五数据模型)
6. [错误码](#六错误码)
7. [配置说明](#七配置说明)
8. [快速开始](#八快速开始)

***

## 一、概述

Mock IM 是一个用于本地联调和集成测试的模拟 IM（即时通讯）服务，提供 HTTP REST API 和 WebSocket 实时通信能力。

### 服务地址

| 服务                 | 地址                                  | 说明          |
| ------------------ | ----------------------------------- | ----------- |
| HTTP API           | `http://127.0.0.1:19090`            | REST API 接口 |
| UI WebSocket       | `ws://127.0.0.1:19091/ws/ui`        | 前端实时通信      |
| OpenClaw WebSocket | `wss://127.0.0.1:19092/ws/openclaw` | OpenClaw 接入 |

### 测试账号

| 用户名   | 密码     | userId  | userToken        |
| ----- | ------ | ------- | ---------------- |
| user1 | 123456 | emp\_8  | 8fA2c9Lm1Qx7ZpR4 |
| user2 | 123456 | emp\_9  | K3nP7vT2mX9bQ4sL |
| user3 | 123456 | emp\_10 | R6wC1yH8uJ4dN2kM |
| user4 | 123456 | emp\_11 | T9qV3pL7zB2fW8nX |
| user5 | 123456 | emp\_12 | M4sD8kP1xR7vC2qZ |

### 账号绑定关系

| Bot 账号     | 绑定用户            | userToken        |
| ---------- | --------------- | ---------------- |
| emp-8-bot  | emp\_8 (user1)  | 8fA2c9Lm1Qx7ZpR4 |
| emp-9-bot  | emp\_9 (user2)  | K3nP7vT2mX9bQ4sL |
| emp-10-bot | emp\_10 (user3) | R6wC1yH8uJ4dN2kM |
| emp-11-bot | emp\_11 (user4) | T9qV3pL7zB2fW8nX |
| emp-12-bot | emp\_12 (user5) | M4sD8kP1xR7vC2qZ |

***

## 二、认证方式

### Token 传递方式

支持两种方式传递认证 Token：

**方式一：自定义 Header（推荐）**

```
X-Mock-Token: <token>
```

**方式二：Authorization Header**

```
Authorization: Bearer <token>
```

### 保留命令拦截

以下命令在消息内容中会被拦截并返回 400 错误：

- `/new`, `/reset`, `/compact`, `/clear`
- `/kill`, `/stop`, `/model`, `/think`
- `/verbose`, `/fast`, `/skill`, `/steer`
- `/status`, `/help`, `/session`

***

## 三、HTTP API

### 1. 页面渲染

#### GET /

返回聊天页面 HTML。

**响应：** HTML 页面

***

### 2. 用户认证

#### POST /api/login

用户登录，获取访问 Token。

**请求体：**

```json
{
  "username": "user1",
  "password": "123456"
}
```

**参数说明：**

| 字段       | 类型     | 必填 | 说明                |
| -------- | ------ | -- | ----------------- |
| username | string | 是  | 用户名，如 user1-user5 |
| password | string | 是  | 密码，统一为 123456     |

**成功响应（200）：**

```json
{
  "ok": true,
  "token": "mock_a1b2c3d4e5f6",
  "user": {
    "username": "user1",
    "userId": "emp_8",
    "userName": "测试用户1",
    "userToken": "8fA2c9Lm1Qx7ZpR4"
  }
}
```

**失败响应（401）：**

```json
{
  "ok": false,
  "error": "用户名或密码错误"
}
```

***

#### GET /api/me

获取当前登录用户信息。

**认证：** 需要

**成功响应（200）：**

```json
{
  "ok": true,
  "user": {
    "username": "user1",
    "userId": "emp_8",
    "userName": "测试用户1",
    "userToken": "8fA2c9Lm1Qx7ZpR4"
  }
}
```

**失败响应（401）：**

```json
{
  "ok": false,
  "error": "login required"
}
```

***

### 3. 健康检查

#### GET /api/health

获取服务健康状态，无需认证。

**成功响应（200）：**

```json
{
  "ok": true,
  "connectedAccounts": ["emp-8-bot"],
  "accountCount": 5,
  "conversationCount": 10,
  "now": "2026-03-27T12:00:00Z"
}
```

| 字段                | 类型     | 说明        |
| ----------------- | ------ | --------- |
| connectedAccounts | array  | 当前在线的账号列表 |
| accountCount      | number | 总账号数      |
| conversationCount | number | 总会话数      |
| now               | string | 当前 UTC 时间 |

***

### 4. 账号管理

#### GET /api/accounts

获取当前用户可见的账号列表及其连接状态。

**认证：** 需要

**成功响应（200）：**

```json
{
  "accounts": [
    {
      "accountId": "emp-8-bot",
      "connected": true,
      "connectedAt": "2026-03-27T12:00:00Z",
      "userToken": "8fA2c9Lm1Qx7ZpR4",
      "userId": "emp_8",
      "userName": "测试员工"
    }
  ]
}
```

**Account 对象说明：**

| 字段          | 类型      | 说明        |
| ----------- | ------- | --------- |
| accountId   | string  | 机器人账号唯一标识 |
| connected   | boolean | 是否在线      |
| connectedAt | string  | 连接时间（UTC） |
| userToken   | string  | 用户令牌      |
| userId      | string  | 绑定的用户 ID  |
| userName    | string  | 绑定的用户名称   |

***

#### GET /api/bindings

获取当前用户的账号绑定关系。

**认证：** 需要

**成功响应（200）：**

```json
{
  "bindings": [
    {
      "accountId": "emp-8-bot",
      "userToken": "8fA2c9Lm1Qx7ZpR4",
      "userId": "emp_8",
      "userName": "测试员工"
    }
  ]
}
```

***

### 5. 会话管理

#### GET /api/conversations

获取当前用户的会话列表。

**认证：** 需要

**成功响应（200）：**

```json
{
  "conversations": [
    {
      "id": "direct:emp_8",
      "title": "测试用户1",
      "chatType": "direct",
      "createdAt": "2026-03-27T12:00:00Z",
      "userId": "emp_8",
      "userName": "测试用户1",
      "accountId": "emp-8-bot",
      "lastMessage": {
        "id": "user_a1b2c3d4",
        "conversationId": "direct:emp_8",
        "text": "你好",
        "source": "user",
        "createdAt": "2026-03-27T12:00:00Z"
      }
    }
  ]
}
```

**Conversation 对象说明：**

| 字段          | 类型     | 说明                           |
| ----------- | ------ | ---------------------------- |
| id          | string | 会话唯一标识，格式为 `direct:{userId}` |
| title       | string | 会话标题                         |
| chatType    | string | 聊天类型，固定为 `direct`            |
| createdAt   | string | 创建时间（UTC）                    |
| userId      | string | 所属用户 ID                      |
| userName    | string | 所属用户名称                       |
| accountId   | string | 绑定的机器人账号                     |
| lastMessage | object | 最后一条消息（可能为 null）             |

***

#### GET /api/conversations/{conversation\_id}/messages

获取指定会话的消息列表。

**认证：** 需要

**路径参数：**

| 参数               | 类型     | 说明                     |
| ---------------- | ------ | ---------------------- |
| conversation\_id | string | 会话 ID，如 `direct:emp_8` |

**成功响应（200）：**

```json
{
  "conversationId": "direct:emp_8",
  "messages": [
    {
      "id": "user_a1b2c3d4",
      "conversationId": "direct:emp_8",
      "senderId": "emp_8",
      "senderName": "测试用户1",
      "text": "你好",
      "source": "user",
      "accountId": "emp-8-bot",
      "userId": "emp_8",
      "replyToMessageId": null,
      "segmentIndex": 0,
      "createdAt": "2026-03-27T12:00:00Z",
      "updatedAt": "2026-03-27T12:00:00Z",
      "updateMode": "create",
      "streamPhase": "final",
      "isFinal": true
    }
  ]
}
```

**Message 对象说明：**

| 字段               | 类型      | 说明                     |
| ---------------- | ------- | ---------------------- |
| id               | string  | 消息唯一标识                 |
| conversationId   | string  | 所属会话 ID                |
| senderId         | string  | 发送者 ID                 |
| senderName       | string  | 发送者名称                  |
| text             | string  | 消息内容                   |
| source           | string  | 来源：`user` 或 `openclaw` |
| accountId        | string  | 所属机器人账号                |
| userId           | string  | 所属用户 ID                |
| replyToMessageId | string  | 回复目标消息 ID              |
| segmentIndex     | number  | 分段索引                   |
| createdAt        | string  | 创建时间（UTC）              |
| updatedAt        | string  | 更新时间（UTC）              |
| updateMode       | string  | 更新模式：`create`/`update` |
| streamPhase      | string  | 流式阶段：`partial`/`final` |
| isFinal          | boolean | 是否最终消息                 |

***

### 6. 消息发送

#### POST /api/user-messages

用户发送消息，服务端会保存消息并转发给 OpenClaw。

**认证：** 需要

**请求体：**

```json
{
  "conversationId": "direct:emp_8",
  "text": "你好"
}
```

**参数说明：**

| 字段             | 类型     | 必填 | 说明                            |
| -------------- | ------ | -- | ----------------------------- |
| conversationId | string | 否  | 会话 ID，不传则默认 `direct:{userId}` |
| text           | string | 是  | 消息内容                          |

**成功响应（200）：**

```json
{
  "ok": true,
  "message": {
    "id": "user_a1b2c3d4",
    "conversationId": "direct:emp_8",
    "senderId": "emp_8",
    "senderName": "测试用户1",
    "text": "你好",
    "source": "user",
    "accountId": "emp-8-bot",
    "userId": "emp_8",
    "createdAt": "2026-03-27T12:00:00Z",
    "updatedAt": "2026-03-27T12:00:00Z",
    "isFinal": true
  }
}
```

**错误响应：**

| 状态码 | 错误信息                                    | 说明            |
| --- | --------------------------------------- | ------------- |
| 400 | `text is required`                      | 消息内容为空        |
| 400 | `消息不能以保留命令 xxx 开头`                      | 包含保留命令        |
| 401 | `login required`                        | 未登录或 Token 无效 |
| 409 | `user xxx is not bound to an account`   | 用户未绑定机器人账号    |
| 503 | `OpenClaw account xxx is not connected` | OpenClaw 未连接  |

***

#### POST /api/messages

OpenClaw 回写消息（机器人回复），供 OpenClaw 插件调用。

**认证：** 不需要

**请求体：**

```json
{
  "accountId": "emp-8-bot",
  "conversationId": "direct:emp_8",
  "text": "你好！有什么可以帮助你的？",
  "senderId": "openclaw",
  "senderName": "OpenClaw",
  "source": "openclaw",
  "messageId": "msg_xxx",
  "replyToMessageId": null,
  "segmentIndex": 0,
  "updateMode": "create",
  "streamPhase": "final",
  "isFinal": true
}
```

**参数说明：**

| 字段               | 类型      | 必填 | 默认值        | 说明                     |
| ---------------- | ------- | -- | ---------- | ---------------------- |
| accountId        | string  | 是  | -          | 机器人账号 ID               |
| conversationId   | string  | 是  | -          | 会话 ID                  |
| text             | string  | 是  | -          | 消息内容                   |
| senderId         | string  | 否  | `openclaw` | 发送者 ID                 |
| senderName       | string  | 否  | `OpenClaw` | 发送者名称                  |
| source           | string  | 否  | `openclaw` | 消息来源                   |
| messageId        | string  | 否  | 自动生成       | 消息唯一 ID                |
| replyToMessageId | string  | 否  | null       | 回复的目标消息 ID             |
| segmentIndex     | number  | 否  | 0          | 分段索引                   |
| updateMode       | string  | 否  | `create`   | 更新模式：`create`/`update` |
| streamPhase      | string  | 否  | `final`    | 流式阶段：`partial`/`final` |
| isFinal          | boolean | 否  | true       | 是否最终消息                 |

**成功响应（200）：**

```json
{
  "ok": true,
  "message": { ... },
  "eventType": "message.created"
}
```

**错误响应（400）：**

```json
{
  "ok": false,
  "error": "accountId is required"
}
```

***

## 四、WebSocket 协议

### 1. UI WebSocket（前端使用）

**连接地址：** `ws://127.0.0.1:19091/ws/ui`

#### 连接流程

**Step 1: 建立连接后发送认证**

```json
{
  "type": "auth",
  "token": "mock_a1b2c3d4e5f6"
}
```

**Step 2: 认证成功后接收全量快照**

```json
{
  "type": "snapshot",
  "accounts": [...],
  "bindings": [...],
  "conversations": [...]
}
```

#### 事件类型

| 事件类型              | 方向 | 说明       |
| ----------------- | -- | -------- |
| `auth`            | 发送 | 连接认证     |
| `snapshot`        | 接收 | 全量数据快照   |
| `presence`        | 接收 | 账号在线状态变更 |
| `message.created` | 接收 | 新消息通知    |

#### presence 事件

当机器人账号上线或离线时推送：

```json
{
  "type": "presence",
  "accountId": "emp-8-bot",
  "connected": true,
  "account": {
    "accountId": "emp-8-bot",
    "connected": true,
    "connectedAt": "2026-03-27T12:00:00Z",
    "userToken": "8fA2c9Lm1Qx7ZpR4",
    "userId": "emp_8",
    "userName": "测试员工"
  }
}
```

#### message.created 事件

当有新消息时推送：

```json
{
  "type": "message.created",
  "message": {
    "id": "openclaw_a1b2c3d4",
    "conversationId": "direct:emp_8",
    "senderId": "openclaw",
    "senderName": "OpenClaw",
    "text": "你好！",
    "source": "openclaw",
    "accountId": "emp-8-bot",
    "userId": "emp_8",
    "createdAt": "2026-03-27T12:00:00Z",
    "updatedAt": "2026-03-27T12:00:00Z",
    "isFinal": true
  }
}
```

#### 连接关闭码

| 关闭码  | 原因              | 说明           |
| ---- | --------------- | ------------ |
| 1008 | `auth required` | 未发送认证消息      |
| 1008 | `invalid token` | Token 无效或已过期 |

***

### 2. OpenClaw WebSocket（OpenClaw 插件使用）

**连接地址：** `wss://127.0.0.1:19092/ws/openclaw`

#### 连接流程

**Step 1: 建立连接后发送注册**

```json
{
  "type": "register",
  "accountId": "emp-8-bot",
  "userToken": "8fA2c9Lm1Qx7ZpR4"
}
```

**参数说明：**

| 字段        | 类型     | 必填 | 说明                        |
| --------- | ------ | -- | ------------------------- |
| type      | string | 是  | 固定为 `register`            |
| accountId | string | 是  | 机器人账号 ID，如 `emp-8-bot`    |
| userToken | string | 是  | 用户令牌，如 `8fA2c9Lm1Qx7ZpR4` |

**Step 2: 注册成功响应**

```json
{
  "type": "registered",
  "role": "openclaw",
  "accountId": "emp-8-bot",
  "userToken": "8fA2c9Lm1Qx7ZpR4"
}
```

#### 接收用户消息

当用户发送消息时，OpenClaw 会收到：

```json
{
  "type": "chat.message",
  "accountId": "emp-8-bot",
  "message": {
    "message_id": "in_a1b2c3d4",
    "conversation_id": "direct:emp_8",
    "chat_type": "direct",
    "sender_attributes": {
      "uid": "emp_8",
      "name": "测试用户1",
      "role": "researcher",
      "scene": "internal_office"
    },
    "content": {
      "type": "text",
      "text": "你好"
    }
  }
}
```

#### 保活心跳

**发送 ping：**

```json
{
  "type": "ping"
}
```

**接收 pong：**

```json
{
  "type": "pong",
  "ts": 1711536000000
}
```

#### 连接关闭码

| 关闭码  | 原因                   | 说明           |
| ---- | -------------------- | ------------ |
| 1008 | `register required`  | 未发送注册消息      |
| 1008 | `accountId required` | 缺少 accountId |
| 1008 | `userToken required` | 缺少 userToken |
| 1008 | `invalid userToken`  | userToken 无效 |

***

## 五、数据模型

### 完整 Message 对象

```json
{
  "id": "user_a1b2c3d4e5",
  "conversationId": "direct:emp_8",
  "senderId": "emp_8",
  "senderName": "测试用户1",
  "text": "消息内容",
  "source": "user",
  "accountId": "emp-8-bot",
  "userId": "emp_8",
  "replyToMessageId": null,
  "segmentIndex": 0,
  "createdAt": "2026-03-27T12:00:00Z",
  "updatedAt": "2026-03-27T12:00:00Z",
  "updateMode": "create",
  "streamPhase": "final",
  "isFinal": true
}
```

### 完整 Conversation 对象

```json
{
  "id": "direct:emp_8",
  "title": "测试用户1",
  "chatType": "direct",
  "userId": "emp_8",
  "userName": "测试用户1",
  "accountId": "emp-8-bot",
  "createdAt": "2026-03-27T12:00:00Z",
  "messages": []
}
```

### 完整 Account 对象

```json
{
  "accountId": "emp-8-bot",
  "connected": true,
  "connectedAt": "2026-03-27T12:00:00Z",
  "userToken": "8fA2c9Lm1Qx7ZpR4",
  "userId": "emp_8",
  "userName": "测试员工"
}
```

***

## 六、错误码

### HTTP 状态码

| 状态码 | 含义    | 常见场景         |
| --- | ----- | ------------ |
| 200 | 成功    | 请求处理成功       |
| 400 | 参数错误  | 请求参数缺失或无效    |
| 401 | 未认证   | Token 无效或已过期 |
| 403 | 禁止访问  | 无权限访问该资源     |
| 409 | 资源冲突  | 用户未绑定账号      |
| 503 | 服务不可用 | OpenClaw 未连接 |

### 常见错误信息

| 错误信息                                       | 原因                | 解决方式                 |
| ------------------------------------------ | ----------------- | -------------------- |
| `login required`                           | 未提供有效 Token       | 重新登录获取 Token         |
| `用户名或密码错误`                                 | 用户名或密码错误          | 检查用户名密码              |
| `user xxx is not bound to an account`      | 用户未绑定机器人账号        | 检查账号绑定配置             |
| `OpenClaw account xxx is not connected`    | OpenClaw 未连接      | 启动 OpenClaw Gateway  |
| `text is required`                         | 消息内容为空            | 填写消息内容               |
| `accountId is required`                    | 缺少 accountId      | 提供 accountId 参数      |
| `conversationId is required`               | 缺少 conversationId | 提供 conversationId 参数 |
| `accountId and userId binding mismatch`    | 账号与用户不匹配          | 检查绑定关系               |
| `accountId and userToken binding mismatch` | 账号与令牌不匹配          | 检查绑定关系               |
| `conversation is owned by another account` | 会话属于其他账号          | 检查会话归属               |

***

## 七、配置说明

### 服务端配置（app.py）

```python
HTTP_HOST = "0.0.0.0"           # HTTP 服务监听地址
HTTP_PORT = 19090                # HTTP 服务端口
WS_HOST = "0.0.0.0"              # WebSocket 监听地址
UI_WS_PORT = 19091               # UI WebSocket 端口
OPENCLAW_WSS_PORT = 19092        # OpenClaw WebSocket 端口
PUBLIC_HOST = "127.0.0.1"        # 对外暴露的地址
USE_TLS = False                  # 是否启用 TLS
USE_WSS = True                   # OpenClaw 是否使用 WSS
```

### 插件配置（OpenClaw 插件 index.js）

```javascript
const DEFAULTS = {
  wsUrl: "ws://127.0.0.1:19092/ws/openclaw",  // OpenClaw WebSocket 地址
  apiBaseUrl: "http://127.0.0.1:19090",        // HTTP API 地址
  reconnectDelayMs: 2000,                      // 重连延迟
  heartbeatIntervalMs: 30000,                  // 心跳间隔
  outboundChunkDelayMs: 450,                   // 消息分片延迟
};
```

### OpenClaw 配置（openclaw\.json）

```json
{
  "channels": {
    "channel-internal-im": {
      "enabled": true,
      "accounts": {
        "emp-8-bot": {
          "enabled": true,
          "wsUrl": "wss://localhost:19092/ws/openclaw",
          "apiBaseUrl": "http://localhost:19090",
          "userToken": "8fA2c9Lm1Qx7ZpR4",
          "tlsVerify": false
        }
      }
    }
  }
}
```

***

## 八、快速开始

### 1. 启动服务

```bash
cd /path/to/mock-im-app
pip install -r requirements.txt
python app.py
```

### 2. 登录获取 Token

```bash
curl -X POST http://127.0.0.1:19090/api/login \
  -H "Content-Type: application/json" \
  -d '{"username": "user1", "password": "123456"}'
```

### 3. 获取用户信息

```bash
curl http://127.0.0.1:19090/api/me \
  -H "X-Mock-Token: mock_xxx"
```

### 4. 发送消息

```bash
curl -X POST http://127.0.0.1:19090/api/user-messages \
  -H "Content-Type: application/json" \
  -H "X-Mock-Token: mock_xxx" \
  -d '{"text": "你好"}'
```

### 5. 获取会话消息

```bash
curl http://127.0.0.1:19090/api/conversations/direct:emp_8/messages \
  -H "X-Mock-Token: mock_xxx"
```

### 6. OpenClaw 回写消息

```bash
curl -X POST http://127.0.0.1:19090/api/messages \
  -H "Content-Type: application/json" \
  -d '{
    "accountId": "emp-8-bot",
    "conversationId": "direct:emp_8",
    "text": "你好！我是 OpenClaw。"
  }'
```

***

**文档结束**
