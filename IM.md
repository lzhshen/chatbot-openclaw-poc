这里是一份 `OpenClaw + internal-im 插件 + 模拟 IM` 的本地运行说明。

这套东西一共分两部分：

- `OpenClaw 插件`：放到你本机的 OpenClaw 扩展目录里
- `模拟 IM 服务`：本地启动一个 Flask + WebSocket 的 IM 后端和网页前端

跑通后，可以在浏览器打开模拟 IM 页面，像聊天一样和 OpenClaw 对话。

---

## **一、你需要准备什么**

请先确认本机已经有：

- `OpenClaw`
- `Python 3.10+`
- `Node.js`
- 浏览器
- 两个目录/文件：
  - `openclaw-channel-internal-im` 插件目录
  - `mock-im-app` 模拟 IM 目录

如果你的 OpenClaw 数据目录不是默认位置，也没关系，后面按实际路径替换。

---

## **二、放置插件目录**

把插件目录放到你本机的 OpenClaw 扩展目录下：

- Windows 默认目录一般是：
  - `C:\Users\你的用户名\.openclaw\extensions\openclaw-channel-internal-im`

也就是最终结构类似这样：

- `C:\Users\你的用户名\.openclaw\extensions\openclaw-channel-internal-im\index.js`
- `C:\Users\你的用户名\.openclaw\extensions\openclaw-channel-internal-im\openclaw.plugin.json`
- `C:\Users\你的用户名\.openclaw\extensions\openclaw-channel-internal-im\package.json`

注意：
- `extensions/openclaw-channel-internal-im` 目录下只放插件文件
- 不要把 `mock-im-app` 也放进去

---

## **三、准备模拟 IM 服务**

把 `mock-im-app` 放到任意你方便运行的位置，例如：

- `C:\Users\你的用户名\.openclaw\mock-im-app`

进入这个目录后，安装 Python 依赖：

```powershell
cd C:\Users\你的用户名\.openclaw\mock-im-app
pip install -r requirements.txt
```

如果你用 conda/venv，也可以先激活环境再安装。

---

## **四、确认端口没有被占用**

默认会用到两个端口：

- `19090`：Flask HTTP 服务
- `19091`：WebSocket 服务

可以先简单检查一下有没有冲突。  
如果被别的程序占用，需要先停掉，或者改 `mock-im-app/app.py` 和插件里的地址配置。

---

## **五、启动模拟 IM 服务**

在 `mock-im-app` 目录下运行：

```powershell
python .\app.py
```

正常情况下会看到类似输出：

```powershell
[mock-im-app] WebSocket listening on ws://127.0.0.1:19091
[mock-im-app] Flask listening on http://127.0.0.1:19090
```

说明模拟 IM 后端已经起来了。

---

## **六、确认插件里的默认地址**

打开插件文件：

- `C:\Users\你的用户名\.openclaw\extensions\openclaw-channel-internal-im\index.js`

确认默认配置大致是这样：

```js
const DEFAULTS = {
  wsUrl: "ws://127.0.0.1:19091/ws/openclaw",
  apiBaseUrl: "http://127.0.0.1:19090",
  reconnectDelayMs: 2000,
  heartbeatIntervalMs: 30000,
  outboundChunkDelayMs: 450,
};
```

这两个地址的含义是：

- `wsUrl`
  - 插件连接模拟 IM 后端的 WebSocket 入站地址
- `apiBaseUrl`
  - 插件向模拟 IM 后端发送机器人消息的 HTTP 地址

如果你的模拟 IM 服务就跑在本机，并且端口没改，这里一般不用改。

---

## **七、配置 OpenClaw 启用插件**

打开 OpenClaw 配置文件：

- Windows 默认一般是：
  - `C:\Users\你的用户名\.openclaw\openclaw.json`

需要确认两件事：

1）插件在 allowlist 中

确保有类似配置：

```json
{
  "plugins": {
    "allow": [
      "openclaw-channel-internal-im"
    ],
    "entries": {
      "openclaw-channel-internal-im": {
        "enabled": true
      }
    }
  }
}
```

2）channel 配置存在并启用

确保有类似配置：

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
    },
  }
}
```

如果不配置 `accounts`，插件会默认注册 `default` 账户，而模拟 IM 后端期望的是 `emp-8-bot` 等账户，导致消息发送时出现 `OpenClaw account xxx is not connected` 错误。

如果你本机以前有别的自定义 IM 插件，建议先禁用或删掉，避免冲突。

---

## **八、启动 OpenClaw Gateway**

进入任意目录后运行：

```powershell
openclaw gateway
```

或者：

```powershell
openclaw gateway run
```

正常情况下，你应该能在日志里看到类似信息：

```text
[Internal IM] Starting inbound runtime for account=default
[Internal IM] Connecting to inbound stream ws://127.0.0.1:19091/ws/openclaw
[Internal IM] Connected to inbound stream ws://127.0.0.1:19091/ws/openclaw
```

如果看到这些，说明插件已经成功连上模拟 IM 后端。

---

## **九、打开模拟 IM 页面**

浏览器打开：

- `http://127.0.0.1:19090/`

打开后你应该能看到一个聊天页面。

如果一切正常，页面通常会有这些表现：

- 能显示一个默认会话
- OpenClaw 在线状态正常
- 可以输入消息

---

## **十、开始测试**

你可以在前端输入一句话，比如：

- `你好`

正常链路应该是：

1. 前端先显示你发出的用户消息
2. OpenClaw 插件收到消息并转给 OpenClaw
3. OpenClaw 返回回复
4. 前端收到一条或多条机器人消息

有时会先看到一条类似：

- `思考中，请稍候...`

这是插件主动发出的提示消息，属于正常现象。