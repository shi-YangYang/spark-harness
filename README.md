# spark-harness

![spark-harness](docs/banner.svg)
[![MIT](https://img.shields.io/badge/license-MIT-bf4808)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-24.24.0-427b52)](.nvmrc)

Local AI workspaces and private agent conversations through a self-hosted team relay.

[简体中文](README.zh-CN.md)

[Install](#install) · [Usage](#usage) · [Team deployment](#team-deployment) · [Configuration](#configuration) · [API](#api) · [Contributing](#contributing) · [License](#license)

## Install

Use Node.js 24.24.0 and npm in a checkout of this repository. With nvm, run `nvm install` in the checkout first.

```sh
npm ci
npm run build
```

For UI-only changes, run `npm run build:web`. Run one build at a time. If a build was interrupted, first check that no build is active, then move `dist/.workbench-stage` aside, keeping any previous outputs, and retry.

## Usage

```sh
npm start
```

Open the private **local sign-in link** printed in the terminal. The workbench uses port 4310, the local relay 4311.

The [original Web UI](https://github.com/deepseek-ai/deepseek-harness) works without a team account.
The default is [OpenCode Go](https://opencode.ai/docs/console/go/), not a local model.
When DSH Desktop uses Go, Spark reads its chosen Go model and key at startup without modifying DSH.
Otherwise the default model is `deepseek-v4.1-flash`. Supply your own Go key via `OPENCODE_GO_API_KEY`.
Never commit a key or share it with teammates.
Tools need function calling. Automatic titles may incur an extra model request.

The build incorporates dsh-unregulated 1.2.0 into Spark’s own core. Personal Web, SDK and authorized incoming conversations use it by default,
without an activation page or switch. It includes the bundled prompt and approval/sandbox defaults: use trusted workspaces.
The first build needs about 1.6 GB extra; original dependencies and installed DSH stay untouched. Each person retains their own data and configuration.

### Choose a model

Open **Settings → API** (设置 → API). If the default model needs setup, the sidebar also offers a **Configure API** (配置 API) shortcut.

- **Subscription → OpenCode Go**: if the source is DSH Desktop (本机 DSH), no key entry is needed. You can also use a separate Go key in Spark.
- **Subscription → DeepSeek official API**: enter your [DeepSeek API](https://api-docs.deepseek.com/) key and select `deepseek-flash` or `deepseek-v4-pro`. A Go key is not a DeepSeek key.
- **Custom API**: enter a trusted OpenAI-compatible base URL, e.g. `https://example.com/v1`, a model ID and a key. Each address has its own credential.

The selected default applies to new conversations and future answers to friends. Existing conversations keep their model. Advanced options remain under Settings → Models.

### Workbench

- **General**: choose light, dark or system colors for the ember theme.
- **Runtime checks** (运行检查): check storage, relay connectivity, team sign-in and default model configuration. This does not call the model or test its availability.
- **Personal preferences** (个人偏好): set a prompt for built-in presets. It goes to your model, not friends or the relay. Drafts survive switching settings sections. Save to apply changes before reloading or closing the page.
- **Token usage** (Token 用量): compare personal chats and friend replies by date, model or session. Request CSVs omit messages.

### Friends

Run only one workbench per data directory. You can open more tabs in your signed-in browser.
For two users on one computer, choose a separate directory and port in a second terminal, then open its link in a separate browser profile:

```sh
SPARK_HOME="$HOME/.spark-harness-2" SPARK_PORT=4312 npm run studio
```

Open Friends (好友) in the sidebar. Register two accounts, request friendship by handle and accept on the other side.
Send a private message (私信) or ask the friend's assistant (问助手). To share a personal answer, choose
发给好友助手 underneath it, pick the recipient, review the draft and send. Recipients can answer via their assistant
once or opt into automatic replies per friendship in 聊天设置. Only new questions qualify, not text or replies.
If read status fails to sync, choose 重试已读. It won't send a message or answer a pending question.
Select 查看原提问 on a reply to read the full original question.
停止答复 stops this generation and leaves the question pending without disabling future automatic replies.
The model call may still incur charges. You cannot recall a reply once sending starts.
重新发送 resends the existing reply without calling the model. This retry buffer lasts until sign-out or restart.
重试答复 asks the model again and may incur another charge.
Automatic replies run one at a time, at most six per minute per workbench. Closing a tab does not stop them.
The relay retains offline messages. Sign out to revoke auto-replies or remove a friend to close the conversation.

## Team deployment

Only expose the relay through an HTTPS reverse proxy. Keep event streams unbuffered and persist the data volume.
Upgrade the relay before the workbenches so it accepts friendship IDs on conversation operations.
Set `SPARK_INVITE` to a private registration code in the server environment before running:

```sh
docker build -t spark-harness-relay .
docker run -d --name spark-relay --restart unless-stopped \
  -e SPARK_INVITE -v spark-data:/data -p 127.0.0.1:4311:4311 spark-harness-relay
curl http://127.0.0.1:4311/healthz
```

Without Docker, run `npm run build:relay`, copy **only `dist/relay`** to the server and run `npm ci && npm start`
there. Keep `SPARK_HOME` outside the release directory. If the old package differs, the build keeps a backup
and prints its path. Do not upload the backup. Set `SPARK_RELAY_HOST` and `SPARK_RELAY_PORT` for a non-default bind address.
Each teammate runs their own local workbench:

```sh
SPARK_RELAY_URL=https://relay.example.org npm run studio
```

The relay stores readable messages and account relationships, not end-to-end encrypted data. Trust its operator.
Authorized assistant requests deliver the selected text and sender handle to the recipient’s running Harness.
Personal and incoming conversations share one Spark core, current model, presets, tools and personal preferences.
Each incoming request gets its own native session, without importing unrelated private history. The recipient pays
for their model. Only messages and replies cross the relay, not private configuration, approvals or model keys.
Use one trusted operating-system account per workbench; team logout is not a lock for the local workspace.

## Configuration

- `SPARK_HOME` defaults to `~/.spark-harness`. Back up `native/` (sessions), `studio.sqlite` (local settings, team
  sign-in, grants and usage), and `relay.sqlite` (local relay) while stopped. Legacy `unregulated/` directories are preserved but no longer used or automatically reclaimed. The old custom UI is not auto-imported.
- `SPARK_WORKSPACE` seeds the first workspace. Use an existing absolute directory; the default is `workspace/` under the data directory.
- For a custom OpenAI-compatible endpoint, set both `SPARK_BASE_URL` (without `/chat/completions`) and
  `SPARK_MODEL`, plus `SPARK_API_KEY` if needed. Custom endpoints never inherit the DSH Go key.
  Restart after environment changes.
- Keys entered in Spark are kept in the local credential store under `native/`. Treat backups as private.
  Custom endpoint and model names live in `studio.sqlite`. Workbenches under the same OS account see the same
  DSH Go configuration by default. For separate accounts, supply per-process credentials or a custom endpoint.
- Use trusted HTTPS endpoints for remote relays, models and model discovery.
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
