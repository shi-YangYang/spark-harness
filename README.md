# spark-harness

![spark-harness](docs/banner.svg)
[![MIT](https://img.shields.io/badge/license-MIT-6656dd)](LICENSE)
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

Open the **local sign-in link** printed in the terminal. It grants access to your local workbench
(port 4310 by default), not a vendor account. Keep it private. This also starts a local relay on port 4311.

The workbench runs the [upstream Web UI](https://github.com/deepseek-ai/deepseek-harness) directly.
Personal sessions need no team account. By default it expects `qwen3:8b` at `http://127.0.0.1:11434/v1`.
No model is downloaded. For tools, choose a model with function calling. To add a personal provider, use
Settings → Models → Add model provider. The Token usage sidebar plug-in tracks native personal sessions.

To try two users on one computer, run this in a second terminal and open its link in a separate browser profile:

```sh
SPARK_HOME="$HOME/.spark-harness-2" SPARK_PORT=4312 npm run studio
```

Open Friends (好友) in the sidebar. Register two accounts, request friendship by handle and accept on the other side.
Send a private message (私信) or ask the friend's assistant (问助手). To share a personal answer, choose
发给好友助手 underneath it, pick the recipient, review the draft and send. Recipients can answer via their assistant
once or opt into automatic replies per friendship in 聊天设置. Only new questions qualify, not text or replies.
Automatic replies run one at a time, at most six per minute per workbench. Closing a tab does not stop them.
Stopping the process leaves messages on the relay. Signing out revokes local automatic reply permissions.
Removing a friend closes that conversation.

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

- `SPARK_HOME` defaults to `~/.spark-harness`. It holds native sessions and preferences in `native/`, team login
  and grants in `studio.sqlite` and local relay data in `relay.sqlite`. Stop the processes before backing it up.
  Personal sessions from the old custom UI are not automatically imported.
- `SPARK_WORKSPACE` seeds the first workspace. Use an existing absolute directory; the default is `workspace/` under the data directory.
- `SPARK_BASE_URL`, `SPARK_MODEL` and optionally `SPARK_API_KEY` configure the default model and friend responder
  via OpenAI-compatible Chat Completions. Restart after changes. Other personal providers are not shared with the responder.
- Native settings may store personal model credentials. Use trusted HTTPS endpoints for remote relays, models and model discovery.
- `SPARK_PERSONA` adds instructions to personal sessions only. [Plug-in details and limits](docs/credits.md).

## API

The package root re-exports the native client and types, including `SparkHarness` and `HarnessClient`.
Use `spark-harness/protocol` for wire types and `spark-harness/team` for the relay client.
[SDK and team examples](docs/api.md).

## Contributing

Open an issue with reproduction steps or a focused pull request. Do not include keys or private chats.
For project-wide changes run `npm run lint`, `npm run typecheck`, `npm run build` and `npm test` in order.
For browser checks, run `npx playwright install chromium` followed by `npm run test:e2e`.

## License

[MIT](LICENSE) © 2026 小洋
