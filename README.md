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

Open [your workspace](http://127.0.0.1:4310). This also starts a private relay on port 4311.
No team account is needed for personal sessions. In Settings (设置), enter an OpenAI-compatible
Chat Completions base URL and model. The initial defaults are `http://127.0.0.1:11434/v1` and
`qwen3:8b`; no model is downloaded. For tools, choose a model that supports function calling.

To try two users on one computer, run this in a second terminal and open [port 4312](http://127.0.0.1:4312):

```sh
SPARK_HOME="$HOME/.spark-harness-2" SPARK_PORT=4312 npm run studio
```

Register two team accounts, request friendship by handle and accept on the other side.
Send a private message or address the friend's assistant. The recipient can request a single answer or
enable automatic replies for that friendship. Only new assistant requests qualify, not regular text or replies.
Automatic answers run one at a time, at most six per minute per workbench. Closing the workbench pauses delivery;
signing out also revokes local automatic reply permissions. Removing a friend closes that conversation.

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

Data lives in `SPARK_HOME` (default `~/.spark-harness`). Keep it private; stop the processes before backing it up.
`SPARK_WORKSPACE`, `SPARK_BASE_URL` and `SPARK_MODEL` seed initial preferences. Saved preferences take priority.
Keys entered in Settings last only for the current process. An environment `SPARK_API_KEY` is used only for
the matching `SPARK_BASE_URL`. Remote endpoints must use HTTPS. [Component notes](docs/credits.md).

## API

The package root re-exports the native client and types, including `SparkHarness` and `HarnessClient`.
Use `spark-harness/protocol` for wire types and `spark-harness/team` for the relay client.
[SDK and team examples](docs/api.md).

## Contributing

Open an issue with reproduction steps or a focused pull request. Do not include keys or private chats.
Run `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` for project-wide changes.
For browser checks, run `npx playwright install chromium` followed by `npm run test:e2e`.

## License

[MIT](LICENSE) © 2026 小洋
