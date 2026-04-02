"""
Mock IM backend for local OpenClaw integration tests.

Responsibilities:
1. Flask HTTP service for the demo UI and REST APIs
2. WebSocket service for OpenClaw instances and UI clients
3. In-memory conversation, account, and binding state
"""

import asyncio
import json
import os
import ssl
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from flask import Flask, jsonify, render_template, request
from websockets.exceptions import ConnectionClosed
from websockets.legacy.server import serve
from werkzeug.serving import make_ssl_devcert


def env_flag(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


HTTP_HOST = os.getenv("MOCK_IM_HTTP_HOST", "0.0.0.0")
HTTP_PORT = int(os.getenv("MOCK_IM_HTTP_PORT", "19090"))
WS_HOST = os.getenv("MOCK_IM_WS_HOST", "0.0.0.0")
UI_WS_PORT = int(os.getenv("MOCK_IM_UI_WS_PORT", "19091"))
OPENCLAW_WSS_PORT = int(os.getenv("MOCK_IM_OPENCLAW_WS_PORT", "19092"))
PUBLIC_HOST = os.getenv("MOCK_IM_PUBLIC_HOST", "127.0.0.1")
USE_TLS = env_flag("MOCK_IM_USE_TLS", False)
USE_WSS = env_flag("MOCK_IM_USE_WSS", True)
TLS_VERIFY_CLIENT = env_flag("MOCK_IM_TLS_VERIFY_CLIENT", False)
CERT_DIR = Path(__file__).parent / ".cert"
CERT_BASENAME = str(CERT_DIR / "mock-im")
UI_ORIGIN = f"http://{PUBLIC_HOST}:{HTTP_PORT}"

TOKEN_USER_BINDINGS = {
    "8fA2c9Lm1Qx7ZpR4": {"userId": "emp_8", "userName": "测试员工"},
    "K3nP7vT2mX9bQ4sL": {"userId": "emp_9", "userName": "测试员工2"},
    "R6wC1yH8uJ4dN2kM": {"userId": "emp_10", "userName": "测试员工3"},
    "T9qV3pL7zB2fW8nX": {"userId": "emp_11", "userName": "测试员工4"},
    "M4sD8kP1xR7vC2qZ": {"userId": "emp_12", "userName": "测试员工5"},
}

ACCOUNT_TOKEN_BINDINGS = {
    "emp-8-bot": "8fA2c9Lm1Qx7ZpR4",
    "emp-9-bot": "K3nP7vT2mX9bQ4sL",
    "emp-10-bot": "R6wC1yH8uJ4dN2kM",
    "emp-11-bot": "T9qV3pL7zB2fW8nX",
    "emp-12-bot": "M4sD8kP1xR7vC2qZ",
}

# 从 command-mapping.ts 提取的命令列表
# 用户输入这些命令时需要重新填写消息
RESERVED_COMMANDS = frozenset([
    "/new",
    "/reset",
    "/compact",
    "/clear",
    "/kill",
    "/stop",
    "/model",
    "/think",
    "/verbose",
    "/fast",
    "/skill",
    "/steer",
    "/status",
    "/help",
    "/session"
])


def contains_reserved_command(text: str) -> str | None:
    """检查消息中是否包含保留命令，返回匹配到的命令，否则返回 None。"""
    text_lower = text.lower()
    for cmd in RESERVED_COMMANDS:
        # 只要消息中包含该命令就拦截
        if cmd in text_lower:
            return cmd
    return None

MOCK_USERS = {
    "user1": {"userId": "emp_8", "userName": "测试用户1", "password": "123456", "userToken": "8fA2c9Lm1Qx7ZpR4"},
    "user2": {"userId": "emp_9", "userName": "测试用户2", "password": "123456", "userToken": "K3nP7vT2mX9bQ4sL"},
    "user3": {"userId": "emp_10", "userName": "测试用户3", "password": "123456", "userToken": "R6wC1yH8uJ4dN2kM"},
    "user4": {"userId": "emp_11", "userName": "测试用户4", "password": "123456", "userToken": "T9qV3pL7zB2fW8nX"},
    "user5": {"userId": "emp_12", "userName": "测试用户5", "password": "123456", "userToken": "M4sD8kP1xR7vC2qZ"},
}


def ensure_tls_material() -> tuple[str, str]:
    CERT_DIR.mkdir(parents=True, exist_ok=True)
    cert_file = f"{CERT_BASENAME}.crt"
    key_file = f"{CERT_BASENAME}.key"
    if not Path(cert_file).exists() or not Path(key_file).exists():
        make_ssl_devcert(CERT_BASENAME, host=PUBLIC_HOST)
    return cert_file, key_file


def create_ssl_context() -> ssl.SSLContext:
    cert_file, key_file = ensure_tls_material()
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certfile=cert_file, keyfile=key_file)
    return context


def build_server_ssl_context() -> ssl.SSLContext | None:
    if not USE_TLS:
        return None
    return create_ssl_context()


def utc_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


@dataclass
class Conversation:
    id: str
    title: str
    chat_type: str = "direct"
    user_id: str | None = None
    user_name: str | None = None
    account_id: str | None = None
    created_at: str = field(default_factory=utc_now)
    messages: list[dict[str, Any]] = field(default_factory=list)


@dataclass
class AccountConnection:
    account_id: str
    connected_at: str
    user_token: str | None = None
    user_id: str | None = None
    user_name: str | None = None
    socket: Any | None = None


class MockImState:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.conversations: dict[str, Conversation] = {}
        self.account_sockets: dict[str, AccountConnection] = {}
        self.account_bindings: dict[str, dict[str, str]] = {}
        self.tokens: dict[str, dict[str, str]] = {}
        self.ui_clients: dict[Any, str | None] = {}
        self.ws_loop: asyncio.AbstractEventLoop | None = None
        self.ws_ready = threading.Event()

        for binding in TOKEN_USER_BINDINGS.values():
            self.ensure_conversation_for_user(binding["userId"], binding.get("userName"))
        for account_id, user_token in ACCOUNT_TOKEN_BINDINGS.items():
            token_binding = TOKEN_USER_BINDINGS[user_token]
            self.account_bindings[account_id] = {
                "userToken": user_token,
                "userId": token_binding["userId"],
                "userName": token_binding.get("userName") or token_binding["userId"],
            }
            self.ensure_conversation_for_user(
                token_binding["userId"],
                token_binding.get("userName") or token_binding["userId"],
                account_id,
            )
        for user in MOCK_USERS.values():
            self.ensure_conversation_for_user(user["userId"], user["userName"])

    def user_bindings(self) -> dict[str, str]:
        with self.lock:
            return {
                binding["userId"]: account_id
                for account_id, binding in self.account_bindings.items()
                if binding.get("userId")
            }

    def create_token(self, username: str) -> dict[str, str] | None:
        user = MOCK_USERS.get(username)
        if user is None:
            return None
        token = f"mock_{uuid.uuid4().hex}"
        session = {
            "token": token,
            "username": username,
            "userId": user["userId"],
            "userName": user["userName"],
            "userToken": user["userToken"],
        }
        with self.lock:
            self.tokens[token] = session
        return session

    def get_session(self, token: str | None) -> dict[str, str] | None:
        if not token:
            return None
        with self.lock:
            return self.tokens.get(token)

    def set_account_socket(self, account_id: str, user_token: str, socket: Any) -> dict[str, Any]:
        with self.lock:
            token_binding = TOKEN_USER_BINDINGS.get(user_token)
            if token_binding is None:
                raise ValueError("invalid userToken")
            connection = self.account_sockets.get(account_id)
            if connection is None:
                connection = AccountConnection(account_id=account_id, connected_at=utc_now())
                self.account_sockets[account_id] = connection
            connection.connected_at = utc_now()
            connection.socket = socket
            connection.user_token = user_token
            connection.user_id = token_binding["userId"]
            connection.user_name = token_binding.get("userName")
            binding = {
                "userToken": user_token,
                "userId": token_binding["userId"],
                "userName": token_binding.get("userName") or token_binding["userId"],
            }
            self.account_bindings[account_id] = binding
            self.ensure_conversation_for_user(binding["userId"], binding.get("userName"), account_id)
            return self.serialize_account(account_id)

    def clear_account_socket(self, account_id: str, socket: Any) -> dict[str, Any] | None:
        with self.lock:
            connection = self.account_sockets.get(account_id)
            if connection is None or connection.socket is not socket:
                return None
            connection.socket = None
            return self.serialize_account(account_id)

    def bind_account(self, account_id: str, user_token: str) -> None:
        token_binding = TOKEN_USER_BINDINGS.get(user_token)
        if token_binding is None:
            raise ValueError("invalid userToken")
        with self.lock:
            self.account_bindings[account_id] = {
                "userToken": user_token,
                "userId": token_binding["userId"],
                "userName": token_binding.get("userName") or token_binding["userId"],
            }
            self.ensure_conversation_for_user(
                token_binding["userId"],
                token_binding.get("userName") or token_binding["userId"],
                account_id,
            )

    def get_account_for_user(self, user_id: str) -> str | None:
        with self.lock:
            for account_id, binding in self.account_bindings.items():
                if binding.get("userId") == user_id:
                    return account_id
        return None

    def get_account_socket(self, account_id: str) -> Any | None:
        with self.lock:
            return self.account_sockets.get(account_id).socket if self.account_sockets.get(account_id) else None

    def ensure_conversation_for_user(
        self,
        user_id: str,
        user_name: str | None = None,
        account_id: str | None = None,
    ) -> Conversation:
        conversation_id = f"direct:{user_id}"
        with self.lock:
            conversation = self.conversations.get(conversation_id)
            if conversation is None:
                conversation = Conversation(
                    id=conversation_id,
                    title=user_name or user_id,
                    user_id=user_id,
                    user_name=user_name or user_id,
                    account_id=account_id,
                )
                self.conversations[conversation_id] = conversation
            else:
                conversation.user_id = user_id
                if user_name:
                    conversation.user_name = user_name
                    conversation.title = user_name
                if account_id:
                    conversation.account_id = account_id
            return conversation

    def ensure_conversation(
        self,
        conversation_id: str,
        *,
        user_id: str | None = None,
        user_name: str | None = None,
        account_id: str | None = None,
    ) -> Conversation:
        with self.lock:
            conversation = self.conversations.get(conversation_id)
            if conversation is None:
                conversation = Conversation(
                    id=conversation_id,
                    title=user_name or user_id or conversation_id,
                    user_id=user_id,
                    user_name=user_name or user_id,
                    account_id=account_id,
                )
                self.conversations[conversation_id] = conversation
            else:
                if user_id:
                    conversation.user_id = user_id
                if user_name:
                    conversation.user_name = user_name
                    conversation.title = user_name
                if account_id:
                    conversation.account_id = account_id
            return conversation

    def build_message(
        self,
        *,
        conversation_id: str,
        sender_id: str,
        sender_name: str,
        text: str,
        source: str,
        account_id: str | None,
        user_id: str | None,
        message_id: str | None = None,
        reply_to_message_id: str | None = None,
        segment_index: int = 0,
        update_mode: str = "create",
        stream_phase: str = "final",
        is_final: bool = True,
    ) -> dict[str, Any]:
        return {
            "id": message_id or f"{source}_{uuid.uuid4().hex[:10]}",
            "conversationId": conversation_id,
            "senderId": sender_id,
            "senderName": sender_name,
            "text": text,
            "source": source,
            "accountId": account_id,
            "userId": user_id,
            "replyToMessageId": reply_to_message_id,
            "segmentIndex": segment_index,
            "createdAt": utc_now(),
            "updatedAt": utc_now(),
            "updateMode": update_mode,
            "streamPhase": stream_phase,
            "isFinal": is_final,
        }

    def add_message(self, message: dict[str, Any]) -> Conversation:
        conversation_id = message["conversationId"]
        user_id = message.get("userId")
        account_id = message.get("accountId")
        conversation = self.ensure_conversation(
            conversation_id,
            user_id=user_id,
            user_name=message.get("userName") or user_id,
            account_id=account_id,
        )
        with self.lock:
            if account_id:
                conversation.account_id = account_id
            if user_id:
                conversation.user_id = user_id
            conversation.messages.append(message)
        return conversation

    def serialize_account(self, account_id: str) -> dict[str, Any]:
        binding = self.account_bindings.get(account_id, {})
        connection = self.account_sockets.get(account_id)
        connected = bool(connection and connection.socket is not None)
        return {
            "accountId": account_id,
            "connected": connected,
            "connectedAt": connection.connected_at if connection else None,
            "userToken": binding.get("userToken"),
            "userId": binding.get("userId"),
            "userName": binding.get("userName"),
        }

    def serialize_binding(self, account_id: str) -> dict[str, Any]:
        binding = self.account_bindings.get(account_id, {})
        return {
            "accountId": account_id,
            "userToken": binding.get("userToken"),
            "userId": binding.get("userId"),
            "userName": binding.get("userName"),
        }

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            conversations = [
                {
                    "id": conversation.id,
                    "title": conversation.title,
                    "chatType": conversation.chat_type,
                    "createdAt": conversation.created_at,
                    "userId": conversation.user_id,
                    "userName": conversation.user_name,
                    "accountId": conversation.account_id,
                    "messages": list(conversation.messages),
                }
                for conversation in self.conversations.values()
            ]
            account_ids = sorted(set(self.account_bindings.keys()) | set(self.account_sockets.keys()))
            accounts = [self.serialize_account(account_id) for account_id in account_ids]
            bindings = [self.serialize_binding(account_id) for account_id in account_ids]
        return {
            "type": "snapshot",
            "accounts": accounts,
            "bindings": bindings,
            "conversations": conversations,
        }

    def snapshot_for_user(self, user_id: str) -> dict[str, Any]:
        snapshot = self.snapshot()
        snapshot["bindings"] = [item for item in snapshot["bindings"] if item.get("userId") == user_id]
        allowed_accounts = {item["accountId"] for item in snapshot["bindings"]}
        snapshot["accounts"] = [item for item in snapshot["accounts"] if item["accountId"] in allowed_accounts]
        snapshot["conversations"] = [item for item in snapshot["conversations"] if item.get("userId") == user_id]
        return snapshot

    async def _broadcast(self, payload: dict[str, Any]) -> None:
        raw = json.dumps(payload, ensure_ascii=False)
        dead_clients = []
        target_user_id = payload.get("message", {}).get("userId") or payload.get("userId")
        target_account_id = payload.get("accountId") or payload.get("account", {}).get("accountId")
        for client, user_id in list(self.ui_clients.items()):
            if payload.get("type") == "message.created" and target_user_id and user_id != target_user_id:
                continue
            if payload.get("type") == "presence" and target_account_id:
                allowed_account = self.get_account_for_user(user_id) if user_id else None
                if allowed_account != target_account_id:
                    continue
            try:
                await client.send(raw)
            except Exception:
                dead_clients.append(client)
        for client in dead_clients:
            self.ui_clients.pop(client, None)

    def broadcast(self, payload: dict[str, Any]) -> None:
        if self.ws_loop is None:
            return
        asyncio.run_coroutine_threadsafe(self._broadcast(payload), self.ws_loop)


state = MockImState()
app = Flask(__name__, template_folder=str(Path(__file__).parent / "templates"))


def build_api_base_url() -> str:
    return f"http://{PUBLIC_HOST}:{HTTP_PORT}"


def build_ui_ws_url() -> str:
    return f"ws://{PUBLIC_HOST}:{UI_WS_PORT}/ws/ui"


def build_openclaw_ws_url() -> str:
    scheme = "wss" if USE_WSS else "ws"
    return f"{scheme}://{PUBLIC_HOST}:{OPENCLAW_WSS_PORT}/ws/openclaw"


def build_ws_ssl_context() -> ssl.SSLContext | None:
    if not USE_WSS:
        return None
    return create_ssl_context()


@app.after_request
def add_cors_headers(response):
    response.headers["Access-Control-Allow-Origin"] = UI_ORIGIN
    response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization, X-Mock-Token"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    response.headers["Access-Control-Allow-Credentials"] = "false"
    return response


def extract_token() -> str | None:
    header = request.headers.get("X-Mock-Token", "").strip()
    if header:
        return header
    auth = request.headers.get("Authorization", "").strip()
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return None


def require_session() -> dict[str, str]:
    token = extract_token()
    session = state.get_session(token)
    if session is None:
        raise PermissionError("login required")
    return session


@app.get("/")
def index():
    return render_template(
        "index.html",
        api_base_url=build_api_base_url(),
        ui_ws_url=build_ui_ws_url(),
    )


@app.post("/api/login")
def login():
    body = request.get_json(force=True, silent=False)
    username = str(body.get("username") or "").strip()
    password = str(body.get("password") or "").strip()
    user = MOCK_USERS.get(username)
    if user is None or password != user["password"]:
        return jsonify({"ok": False, "error": "用户名或密码错误"}), 401
    session = state.create_token(username)
    return jsonify(
        {
            "ok": True,
            "token": session["token"],
            "user": {
                "username": session["username"],
                "userId": session["userId"],
                "userName": session["userName"],
                "userToken": session["userToken"],
            },
        }
    )


@app.get("/api/me")
def me():
    try:
        session = require_session()
    except PermissionError as error:
        return jsonify({"ok": False, "error": str(error)}), 401
    return jsonify(
        {
            "ok": True,
            "user": {
                "username": session["username"],
                "userId": session["userId"],
                "userName": session["userName"],
                "userToken": session["userToken"],
            },
        }
    )


@app.get("/api/health")
def health():
    snapshot = state.snapshot()
    connected_accounts = [item["accountId"] for item in snapshot["accounts"] if item["connected"]]
    return jsonify(
        {
            "ok": True,
            "connectedAccounts": connected_accounts,
            "accountCount": len(snapshot["accounts"]),
            "conversationCount": len(snapshot["conversations"]),
            "now": utc_now(),
        }
    )


@app.get("/api/accounts")
def accounts():
    try:
        session = require_session()
    except PermissionError as error:
        return jsonify({"ok": False, "error": str(error)}), 401
    return jsonify({"accounts": state.snapshot_for_user(session["userId"])["accounts"]})


@app.get("/api/bindings")
def bindings():
    try:
        session = require_session()
    except PermissionError as error:
        return jsonify({"ok": False, "error": str(error)}), 401
    return jsonify({"bindings": state.snapshot_for_user(session["userId"])["bindings"]})


@app.get("/api/conversations")
def conversations():
    try:
        session = require_session()
    except PermissionError as error:
        return jsonify({"ok": False, "error": str(error)}), 401
    items = []
    for conversation in state.snapshot_for_user(session["userId"])["conversations"]:
        last_message = conversation["messages"][-1] if conversation["messages"] else None
        items.append(
            {
                "id": conversation["id"],
                "title": conversation["title"],
                "chatType": conversation["chatType"],
                "createdAt": conversation["createdAt"],
                "userId": conversation["userId"],
                "userName": conversation["userName"],
                "accountId": conversation["accountId"],
                "lastMessage": last_message,
            }
        )
    return jsonify({"conversations": items})


@app.get("/api/conversations/<conversation_id>/messages")
def conversation_messages(conversation_id: str):
    try:
        session = require_session()
    except PermissionError as error:
        return jsonify({"ok": False, "error": str(error)}), 401
    conversation = state.conversations.get(conversation_id)
    if conversation is None or conversation.user_id != session["userId"]:
        return jsonify({"conversationId": conversation_id, "messages": []})
    return jsonify({"conversationId": conversation.id, "messages": conversation.messages})


def forward_user_message_to_openclaw(*, account_id: str, conversation_id: str, user_id: str, user_name: str, text: str) -> None:
    socket = state.get_account_socket(account_id)
    if socket is None:
        raise RuntimeError(f"OpenClaw account {account_id} is not connected.")

    payload = {
        "type": "chat.message",
        "accountId": account_id,
        "message": {
            "message_id": f"in_{uuid.uuid4().hex[:10]}",
            "conversation_id": conversation_id,
            "chat_type": "direct",
            "sender_attributes": {
                "uid": user_id,
                "name": user_name,
                "role": "researcher",
                "scene": "internal_office",
            },
            "content": {
                "type": "text",
                "text": text,
            },
        },
    }
    asyncio.run_coroutine_threadsafe(
        socket.send(json.dumps(payload, ensure_ascii=False)),
        state.ws_loop,
    ).result(timeout=5)


@app.post("/api/user-messages")
def user_messages():
    try:
        session = require_session()
    except PermissionError as error:
        return jsonify({"ok": False, "error": str(error)}), 401
    body = request.get_json(force=True, silent=False)
    user_id = session["userId"]
    text = str(body.get("text") or "").strip()
    if not text:
        return jsonify({"ok": False, "error": "text is required"}), 400

    # 检查是否包含保留命令
    reserved_cmd = contains_reserved_command(text)
    if reserved_cmd:
        return jsonify({
            "ok": False,
            "error": f"消息不能以保留命令 {reserved_cmd} 开头，请重新输入消息内容",
            "reservedCommand": reserved_cmd,
        }), 400

    account_id = state.get_account_for_user(user_id)
    if not account_id:
        return jsonify({"ok": False, "error": f"user {user_id} is not bound to an account"}), 409

    binding = state.account_bindings.get(account_id, {})
    user_name = str(session["userName"] or binding.get("userName") or user_id)
    conversation_id = str(body.get("conversationId") or f"direct:{user_id}")
    state.ensure_conversation(
        conversation_id,
        user_id=user_id,
        user_name=user_name,
        account_id=account_id,
    )

    message = state.build_message(
        conversation_id=conversation_id,
        sender_id=user_id,
        sender_name=user_name,
        text=text,
        source="user",
        account_id=account_id,
        user_id=user_id,
    )
    state.add_message(message)
    state.broadcast({"type": "message.created", "message": message})

    try:
        forward_user_message_to_openclaw(
            account_id=account_id,
            conversation_id=conversation_id,
            user_id=user_id,
            user_name=user_name,
            text=text,
        )
    except Exception as error:
        return jsonify({"ok": False, "error": str(error), "message": message}), 503

    return jsonify({"ok": True, "message": message})


@app.post("/api/messages")
def outbound_messages():
    body = request.get_json(force=True, silent=False)
    account_id = str(body.get("accountId") or "").strip()
    conversation_id = str(body.get("conversationId") or "").strip()
    text = str(body.get("text") or "").strip()
    if not account_id:
        return jsonify({"ok": False, "error": "accountId is required"}), 400
    if not conversation_id:
        return jsonify({"ok": False, "error": "conversationId is required"}), 400
    if not text:
        return jsonify({"ok": False, "error": "text is required"}), 400

    binding = state.account_bindings.get(account_id)
    expected_user_id = binding.get("userId") if binding else None
    expected_user_token = binding.get("userToken") if binding else None
    user_id = str(body.get("userId") or expected_user_id or "").strip() or None
    user_token = str(body.get("userToken") or expected_user_token or "").strip() or None
    if expected_user_id and user_id and user_id != expected_user_id:
        return jsonify({"ok": False, "error": "accountId and userId binding mismatch"}), 400
    if expected_user_token and user_token and user_token != expected_user_token:
        return jsonify({"ok": False, "error": "accountId and userToken binding mismatch"}), 400

    conversation = state.conversations.get(conversation_id)
    if conversation and conversation.account_id and conversation.account_id != account_id:
        return jsonify({"ok": False, "error": "conversation is owned by another account"}), 400

    user_name = binding.get("userName") if binding else user_id
    if user_id:
        state.ensure_conversation(
            conversation_id,
            user_id=user_id,
            user_name=user_name,
            account_id=account_id,
        )

    message = state.build_message(
        conversation_id=conversation_id,
        sender_id=str(body.get("senderId") or "openclaw"),
        sender_name=str(body.get("senderName") or "OpenClaw"),
        text=text,
        source=str(body.get("source") or "openclaw"),
        account_id=account_id,
        user_id=user_id,
        message_id=body.get("messageId"),
        reply_to_message_id=body.get("replyToMessageId"),
        segment_index=int(body.get("segmentIndex") or 0),
        update_mode=str(body.get("updateMode") or "create"),
        stream_phase=str(body.get("streamPhase") or "final"),
        is_final=bool(body.get("isFinal", True)),
    )
    state.add_message(message)
    state.broadcast({"type": "message.created", "message": message})
    return jsonify({"ok": True, "message": message, "eventType": "message.created"})


async def ws_handler(websocket, path: str):
    if path == "/ws/openclaw":
        account_id = None
        try:
            raw = await websocket.recv()
            event = json.loads(raw)
            if event.get("type") != "register":
                await websocket.close(code=1008, reason="register required")
                return

            account_id = str(event.get("accountId") or "").strip()
            user_token = str(event.get("userToken") or "").strip()
            if not account_id:
                await websocket.close(code=1008, reason="accountId required")
                return
            if not user_token:
                await websocket.close(code=1008, reason="userToken required")
                return

            try:
                account_snapshot = state.set_account_socket(account_id, user_token, websocket)
            except ValueError:
                await websocket.close(code=1008, reason="invalid userToken")
                return
            await websocket.send(
                json.dumps(
                    {
                        "type": "registered",
                        "role": "openclaw",
                        "accountId": account_id,
                        "userToken": user_token,
                    },
                    ensure_ascii=False,
                )
            )
            state.broadcast(
                {
                    "type": "presence",
                    "accountId": account_id,
                    "connected": True,
                    "account": account_snapshot,
                }
            )

            try:
                async for raw in websocket:
                    event = json.loads(raw)
                    if event.get("type") == "ping":
                        await websocket.send(json.dumps({"type": "pong", "ts": int(time.time() * 1000)}))
            except ConnectionClosed:
                pass
        except ConnectionClosed:
            pass
        finally:
            if account_id:
                account_snapshot = state.clear_account_socket(account_id, websocket)
                if account_snapshot:
                    state.broadcast(
                        {
                            "type": "presence",
                            "accountId": account_id,
                            "connected": False,
                            "account": account_snapshot,
                        }
                    )
        return

    if path == "/ws/ui":
        try:
            raw = await websocket.recv()
            event = json.loads(raw)
            if event.get("type") != "auth":
                await websocket.close(code=1008, reason="auth required")
                return

            token = str(event.get("token") or "").strip()
            session = state.get_session(token)
            if session is None:
                await websocket.close(code=1008, reason="invalid token")
                return

            state.ui_clients[websocket] = session["userId"]
            await websocket.send(json.dumps(state.snapshot_for_user(session["userId"]), ensure_ascii=False))

            try:
                async for _ in websocket:
                    pass
            except ConnectionClosed:
                pass
        except ConnectionClosed:
            pass
        finally:
            state.ui_clients.pop(websocket, None)
        return

    await websocket.close(code=1008, reason="Unsupported path")


async def openclaw_ws_handler(websocket, path: str):
    if path != "/ws/openclaw":
        await websocket.close(code=1008, reason="Unsupported path")
        return
    await ws_handler(websocket, path)


async def ui_ws_handler(websocket, path: str):
    if path != "/ws/ui":
        await websocket.close(code=1008, reason="Unsupported path")
        return
    await ws_handler(websocket, path)


def start_openclaw_ws_server() -> None:
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    state.ws_loop = loop
    ssl_context = build_ws_ssl_context()

    async def run_server():
        async with serve(openclaw_ws_handler, WS_HOST, OPENCLAW_WSS_PORT, ssl=ssl_context):
            scheme = "wss" if ssl_context else "ws"
            print(f"[mock-im-app] OpenClaw WS listening on {scheme}://{PUBLIC_HOST}:{OPENCLAW_WSS_PORT}")
            state.ws_ready.set()
            await asyncio.Future()

    loop.run_until_complete(run_server())


def start_ui_ws_server() -> None:
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)

    async def run_server():
        async with serve(ui_ws_handler, WS_HOST, UI_WS_PORT):
            print(f"[mock-im-app] UI WS listening on ws://{PUBLIC_HOST}:{UI_WS_PORT}")
            await asyncio.Future()

    loop.run_until_complete(run_server())


if __name__ == "__main__":
    ui_ws_thread = threading.Thread(target=start_ui_ws_server, daemon=True)
    ui_ws_thread.start()
    openclaw_ws_thread = threading.Thread(target=start_openclaw_ws_server, daemon=True)
    openclaw_ws_thread.start()
    if not state.ws_ready.wait(timeout=5):
        raise RuntimeError("WebSocket server failed to start within 5 seconds.")
    print(f"[mock-im-app] HTTP UI/API listening on http://{PUBLIC_HOST}:{HTTP_PORT}")
    app.run(host=HTTP_HOST, port=HTTP_PORT, debug=False, use_reloader=False)
