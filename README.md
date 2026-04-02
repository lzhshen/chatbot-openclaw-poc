# chatbot-openclaw-poc

PoC repository for OpenClaw chatbot, gateway, and internal IM integration demos.

## Repository layout

- `API.md`: API notes and interface drafts.
- `IM.md`: IM integration notes.
- `SEQUENCE_DIAGRAM.md`: sequence diagrams for the overall flow.
- `交互过程.md`: interaction walkthrough and protocol notes.
- `responses-chat-demo/`: TypeScript demo using `POST /v1/responses` plus SSE.
- `gateway-ws-chat-demo/`: TypeScript demo using the native OpenClaw Gateway WebSocket protocol.
- `gateway-ws-chat-demo-java/`: Java 17 + Maven version of the Gateway WebSocket demo.
- `mock-im-app/mock-im-app/`: local mock IM app for end-to-end integration testing.
- `openclaw-channel-internal-im/openclaw-channel-internal-im/`: OpenClaw internal IM channel plugin PoC.

## What is intentionally not committed

The repository ignores generated and machine-local artifacts, including:

- `node_modules/`
- `dist/`
- `target/`
- Python virtual environments and `__pycache__`
- generated TLS certificates under `mock-im-app/mock-im-app/.cert/`
- device identity and device token cache files
- local archive exports such as `*.zip`

## Project-level entry points

- [responses-chat-demo/README.md](responses-chat-demo/README.md)
- [gateway-ws-chat-demo/README.md](gateway-ws-chat-demo/README.md)
- [gateway-ws-chat-demo-java/README.md](gateway-ws-chat-demo-java/README.md)
- [mock-im-app/mock-im-app/README.md](mock-im-app/mock-im-app/README.md)
