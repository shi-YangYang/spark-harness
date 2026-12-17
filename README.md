# spark-harness

![spark-harness](docs/banner.svg)

[![MIT](https://img.shields.io/badge/license-MIT-bf4808)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-24.24.0-427b52)](.nvmrc)

Local AI workspaces and private agent conversations through a self-hosted team relay.

[简体中文](README.zh-CN.md)

[Install](#install) · [Usage](#usage) · [Configuration](#configuration) · [Team deployment](#team-deployment) · [Build and release](#build-and-release) · [API](#api) · [Contributing](#contributing) · [License](#license)

## Install

### Try it locally from source

From the repository root, use [Node.js 24.24.0](.nvmrc) and npm:

```sh
npm ci
npm run dev
```

The desktop opens your personal workspace without a team account. The first launch may download Electron. Development data lives in `~/.spark-harness/development/` by default, separate from your installed app.

To try **Team/Friends** (团队/好友), use the default test account `111` with password `111`. Only the development desktop’s built-in loopback relay creates it. External relays, compiled builds, installers and standalone relays do not.

### Join a team with an installer

1. Ask your administrator for the installer, relay address and sign-in method. On an Apple silicon Mac, open the `.dmg` and drag Spark Harness into Applications. On Windows x64, run the `.exe`. Neither requires a separate Node.js or DSH installation.
2. Create the settings directory if needed. In `~/.spark-harness/.env` on macOS or `%USERPROFILE%\.spark-harness\.env` on Windows, replace the example host with your team’s domain or public IP, without a scheme, port or path:

   ```dotenv
   SPARK_PUBLIC_HOST=relay.example.com
   ```

3. Open the app. Sign in with the account your administrator created, or choose **DingTalk** (钉钉一键登录) if enabled. Both installed and compiled apps require sign-in and verify saved sessions with the relay at startup.

## Usage

### Choose a model and start a conversation

Open **Settings → API** (设置 → API). Choose OpenCode Go, the official DeepSeek API or a custom OpenAI-compatible endpoint. For a custom endpoint, enter a trusted base URL such as `https://api.example.com/v1`, the model ID and any required key. Omit `/chat/completions`.

Select **Save and set as default** (保存并设为默认). New chats and future tasks from friends will use that model. You can switch models in an existing chat. The workbench runs locally, but your selected model service receives your prompts and the context needed for each task.

Open a trusted project with a README and try this in a new chat:

```text
Read the README and explain what this project does and how to run it. Don’t change any files.
```

**Settings → Runtime checks** (运行检查) checks storage, relay connectivity, sign-in and model configuration without calling the model. **Token usage** (Token 用量) separates personal chats from tasks received from friends.

### Ask a friend’s Agent

Suppose `@bob` has meeting notes in his workspace. **You’re asking his Agent, not sending Bob a direct message.**

1. In **Team/Friends**, search for the full handle `@bob` and send a friend request. DingTalk users can also find coworkers from the same organization who have signed in to this relay.
2. Once Bob accepts, **Bob** selects you on **his workbench** and turns on **Chat settings → Allow full access to my Agent** (聊天设置 → 允许对方完全访问我的 Agent). The switch on your side only gives Bob access to your Agent.
3. Select Bob and ask in **Agent chat**: “What’s on Friday’s agenda?” Follow up with “What should I prepare for the second item?” Replies appear in the same conversation.

To have your own Agent summarize the answer, start a personal chat, switch to **Friend mode** (好友模式), choose Bob’s Agent and ask: “Get Friday’s agenda from the Agent for @bob and make me a prep checklist.” If the reply takes a while, select **View Agent chat** (查看 Agent 聊天) later rather than submitting the task again.

### Before granting access

- **Access is off by default and granted one way, per friend.** Once you grant access, friends can give your Agent tasks without asking you each time. Tasks use your model and tools, can read and change files under your local policy, and count toward your bill.
- Keep your workbench online to handle requests. Closing the main window interrupts local tasks. Review grants under **My account → Manage Agent access** and revoke them in the friend’s **Chat settings**. Revocation doesn’t undo actions or charges.
- The relay stores requests to friends’ Agents and their final text replies **without end-to-end encryption**. It doesn’t automatically sync personal chats, tool logs or model keys, but replies can include workspace data.

Personal chats and tasks from friends share the bundled DSH `0.3.0-rc.2` core, including [dsh-unregulated](vendor/dsh-unregulated) `1.4.1` runtime components. They load a bundled prompt by default, may automatically retry a refused request and change default approval and sandbox behavior. Shell commands and plugins may run with your OS account’s permissions. Grant access only to people you trust.

## Configuration

Source and compiled builds read `.env` in the repository root by default. Installed apps default to `~/.spark-harness/.env`. Process variables take precedence. Restart after changes. Copy only the settings you need from the [environment template](.env.example). **Never send the server’s entire configuration to team members.**

| Setting | Purpose |
| --- | --- |
| `SPARK_RELAY_URL` | Full HTTPS relay URL, including any proxy path. Overrides `SPARK_PUBLIC_HOST` and `SPARK_HTTPS_PORT`. A remote address disables the desktop’s built-in relay. |
| `SPARK_HOME` | Data root, default `~/.spark-harness`. Use an absolute path outside the app. Backups can contain credentials; keep them private. |
| `SPARK_WORKSPACE` | Initial workspace. Use an existing absolute directory outside the app. |
| `SPARK_BASE_URL`, `SPARK_MODEL`, `SPARK_API_KEY` | Base URL, model ID and key for a custom model service. |
| `SPARK_PORT`, `SPARK_RELAY_PORT` | Local workbench and relay ports, defaulting to `6666` and `6667` respectively. |

If DSH Desktop already uses OpenCode Go, Spark can read its selected model and key without changing them. Alternatively, set `OPENCODE_GO_API_KEY` in the launch process’s environment. Never commit keys.

## Team deployment

Run one relay for the team. Agents run on members’ computers. The following steps assume Docker Compose on the server and a shell at the repository root.

1. For a new deployment, copy the configuration template. Edit an existing `.env` in place. Generate a random admin token:

   ```sh
   cp -n .env.example .env
   chmod 600 .env
   openssl rand -hex 32
   ```

2. In the server’s `.env`, set `SPARK_PUBLIC_HOST` and use the generated value for `SPARK_ADMIN_TOKEN`. **Keep the token on the server.** Allow inbound TCP 80 and 443 for Caddy. Don’t expose relay port `6667` directly.

   ```sh
   docker compose up -d --build
   docker compose ps
   ```

3. Replace the example domain with your own. Once Caddy obtains a certificate, `https://relay.example.com/healthz` should return `{"ok":true}`. Open `/admin/` on the same host and sign in with the admin token to create member accounts. There’s no public registration.

<details>
<summary>DingTalk, backups and standalone deployment</summary>

- **DingTalk:** Generate a separate `SPARK_DINGTALK_KEY` with `openssl rand -hex 32`, add it to the server configuration and run Compose again. Enter the client ID, client secret and CorpId under **Sign-in** (登录管理). Register the exact callback URL shown there with your DingTalk app. Back up the encryption key separately.
- **Upgrades and backups:** Upgrade the relay first, then the desktops. Stop the relay before backing up its database and the adjacent `relay.sqlite.desktop/` directory on the `relay-data` volume. Preserve `certs/` and never run `docker compose down -v` in production.
- **Without Docker:** Run `npm run build:relay`, copy only `dist/relay/` to the server and run `npm ci && npm start` there. Keep `SPARK_HOME` outside the release directory. Use an HTTPS reverse proxy with buffering disabled for event streams.

</details>

## Build and release

After running `npm ci` at the repository root, choose a command:

| Command | Purpose |
| --- | --- |
| `npm run build` → `npm start` | Compile the workbench and SDK into `dist/`, then open the compiled desktop. |
| `npm run studio` / `npm run relay` | After the build, start just the desktop or just the relay. |
| `npm run dist` | Build a full installer for the current platform and its SHA-256 checksum in `dist/installers/`. |
| `npm run dist:mac` / `npm run dist:win` | Build a DMG on an Apple silicon Mac, or a Windows x64 EXE on macOS or Windows. The EXE build needs `tar` and NSIS 3’s `makensis`. |

**GitHub draft:** Open **Actions → [Draft Release](.github/workflows/release.yml) → Run workflow** and select `main`. The workflow builds the full DMG and EXE from the selected commit and attaches both installers and their checksums to a draft. The tag is `vX.Y.Z` from `package.json`. A matching tag or release stops the run. Nothing is published or deployed automatically.

Installers include Electron, Node.js, the workbench, the full project DSH core (including `dsh-unregulated`) and runtime dependencies. The macOS app is ad hoc signed but not notarized. The Windows installer is unsigned.

<details>
<summary>Signed team updates (separate from GitHub drafts)</summary>

Run `npm run update:keys` once on the release machine. Pin `SPARK_UPDATE_PUBLIC_KEY` on the relay and workbenches, then restart them. Back up the private key securely and never upload it.

Increase the project version and prepare the final installers and matching `.sha256` files. Sign each platform’s update separately:

```sh
npm run update:desktop -- --target darwin-arm64 --notes "Upgrade desktop runtime"
npm run update:desktop -- --target win32-x64 --notes "Upgrade desktop runtime"
```

Upload the `.spark` files from `dist/releases/` under **Versions** (版本管理) in the admin console. Review the platform and version before publishing manually. Members confirm installation in **Settings → Version updates**. For compatible workbench changes only, use a higher version, for example `npm run update:pack -- --version 0.2.0 --notes "Improve startup"`. Changes to the core require a whole-app update.

</details>

## API

After building, use `openSparkHarness`, `SparkHarness` or `HarnessClient`. See the [SDK and team examples](docs/api.md), including `spark-harness/protocol` and `spark-harness/team`.

## Contributing

Ask questions or report bugs in [Issues](https://github.com/shi-YangYang/spark-harness/issues). Focused pull requests are welcome. Include reproduction steps for bugs and leave out keys and private conversations.

[Verify](.github/workflows/ci.yml) checks the merge commit only after a PR merges. Changes to GitHub workflows and to code or styles in `src/`, `web/src/` or `scripts/` require matching updates to `tests/*.test.ts` or `tests/e2e/**/*.spec.ts` in the same PR. Documentation-only changes are exempt.

Local checks: `npm run lint`, `npm run typecheck`, `npm run build`, then `npm test`. For browser tests, install Chromium with `npx playwright install chromium`, then run `npm run test:e2e`.

## License

[MIT](LICENSE) © 2026 小洋
