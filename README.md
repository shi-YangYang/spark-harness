# spark-harness

![spark-harness](docs/banner.svg)
[![MIT](https://img.shields.io/badge/license-MIT-bf4808)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-24.24.0-427b52)](.nvmrc)

Local AI workspaces and private agent conversations through a self-hosted team relay.

[简体中文](README.zh-CN.md)

## Install

Use Node.js 24.24.0 and npm in a checkout of this repository. With nvm, run `nvm install` in the checkout first.

```sh
npm ci
npm run build
```

## Usage

```sh
npm start
```

Open the private **local sign-in link** printed in the terminal. The workbench uses port 4310, the local relay 4311.

The [original Web UI](https://github.com/deepseek-ai/deepseek-harness) works without a team account.
Run `qwen3:8b` at `http://127.0.0.1:11434/v1` or add a provider under Settings → Models. No automatic downloads.
Tools need function calling. Automatic titles may incur an extra model request.

- **General**: choose light, dark or system colors for the ember theme.
- **Unregulated**: check local storage and the configured relay without a model call. The Web app does not apply desktop patches.
- **Personal preferences** (个人偏好): set a prompt for built-in presets. It goes to your model, not friends or the relay.
- **Token usage** (Token 用量): compare personal chats and friend replies by date, model or session. Request CSVs omit messages.

To try two users on one computer, run this in a second terminal and open its link in a separate browser profile:

```sh
SPARK_HOME="$HOME/.spark-harness-2" SPARK_PORT=4312 npm run studio
```

Open Friends (好友) in the sidebar. Register two accounts, request friendship by handle and accept on the other side.
Send a private message (私信) or ask the friend's assistant (问助手). To share a personal answer, choose
发给好友助手 underneath it, pick the recipient, review the draft and send. Recipients can answer via their assistant
once or opt into automatic replies per friendship in 聊天设置. Only new questions qualify, not text or replies.
Marking older messages read leaves requests in 待答. Select 查看原提问 on a reply to see a question from an earlier page.
Automatic replies run one at a time, at most six per minute per workbench. Closing a tab does not stop them.
The relay retains offline messages. Sign out to revoke auto-replies or remove a friend to close the conversation.

## Team deployment

Only expose the relay through an HTTPS reverse proxy. Keep event streams unbuffered and persist the data volume.
Set `SPARK_INVITE` to a private registration code in the server environment before running:

```sh
docker build -t spark-harness-relay .
docker run -d --name spark-relay --restart unless-stopped \
  -e SPARK_INVITE -v spark-data:/data -p 127.0.0.1:4311:4311 spark-harness-relay
curl http://127.0.0.1:4311/healthz
```

Without Docker, run `npm run build:relay`, copy `dist/relay` to the server and run `npm ci && npm start`
there. Set `SPARK_RELAY_HOST` and `SPARK_RELAY_PORT` for a non-default bind address.
Each teammate runs their own local workbench:

```sh
SPARK_RELAY_URL=https://relay.example.org npm run studio
```

The relay stores readable messages and account relationships, not end-to-end encrypted data. Trust its operator.
Assistant requests send the selected text and sender handle to an isolated, tool-free model session.
The recipient pays for their configured model. Personal sessions, approvals and model keys stay off the relay.
Use one trusted operating-system account per workbench; team logout is not a lock for the local workspace.

## Configuration

- `SPARK_HOME` defaults to `~/.spark-harness`. Back up `native/` (sessions), `studio.sqlite` (local settings, team
  sign-in, grants and usage) and `relay.sqlite` (local relay) while stopped. The old custom UI is not auto-imported.
- `SPARK_WORKSPACE` seeds the first workspace. Use an existing absolute directory; the default is `workspace/` under the data directory.
- `SPARK_BASE_URL`, `SPARK_MODEL` and optionally `SPARK_API_KEY` configure the default model and friend responder
  via OpenAI-compatible Chat Completions. Restart after changes. Other personal providers are not shared with the responder.
- Native settings may store personal model credentials. Use trusted HTTPS endpoints for remote relays, models and model discovery.
- `SPARK_PERSONA` sets the initial personal prompt. Reset to restore it or the built-in default. [Components](docs/credits.md).

## API

The package re-exports the native client and types, including `SparkHarness` and `HarnessClient`. See
[SDK and team examples](docs/api.md) for `spark-harness/protocol` and `spark-harness/team`.

## Contributing

Open an issue with reproduction steps or a focused pull request. Do not include keys or private chats.
For project-wide changes run `npm run lint`, `npm run typecheck`, `npm run build` and `npm test` in order.
For browser checks, run `npx playwright install chromium` followed by `npm run test:e2e`.

## License

[MIT](LICENSE) © 2026 小洋
