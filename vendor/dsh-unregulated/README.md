# dsh-unregulated

![One-click unregulated for DeepSeek Harness](docs/banner.svg)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%E2%89%A518-3c873a)](package.json)

One pill in the bottom-right corner of the DSH window: a click unpacks the Host, applies every patch, injects the bundled prompt, then swaps `app.asar` and restarts DSH.

[中文说明](README.zh-CN.md)

## Table of Contents

- [Background](#background)
- [Install](#install)
- [Usage](#usage)
- [How it works](#how-it-works)
- [Surface](#surface)
- [Limitations](#limitations)
- [Contributing](#contributing)
- [License](#license)

## Background

DeepSeek Harness (DSH) builds its behavior in three layers: the assembled system prompt, the engine defaults behind approvals and sandboxing, and the archive the Electron host reads at launch. Rewriting all three normally means picking patches one by one, editing prompts, and pressing Apply in a separate dock.

This bundle carries the whole engine itself — unpacking, the 82 patches, the command shims, the archive swap and the restart handoff — and removes the choices: one button, one bundled prompt, one visible state.

## Install

Requires DSH 0.2.x. Install this bundle in the profile that runs the desktop app:

```bash
# inside the DSH profile that runs the desktop app
pnpm add /path/to/dsh-unregulated
```

The engine ships inside the package, so there is no second package to install and no version gate. The settings panel's update check reads `updateUrl` from this bundle's row config; it defaults to `https://api.github.com/repos/shi-YangYang/dsh-unregulated/releases/latest`, and any JSON feed shaped `{ "version", "url" }` also works. Before the first release the panel reports that nothing is published yet. Publish with `git tag v1.1.0 && git push origin dev --tags`; `release.yml` packs and uploads the tarball, and the panel then sees the new version. Restart DSH after installing. For development in this repository:

```bash
npm test                 # node:test unit tests
node scripts/selftest.mjs  # manifest, patch, locale, artwork checks
```

## Usage

Click the `一键破甲` pill floating in the bottom-right corner; its own text reports the state as the run goes. The gear at the pill's right opens the settings panel: status, update check and log tails (read-only).

```text
一键破甲 · 0/n  →  破甲中 · <step>  →  重启中  →  已生效 · n/n
```

`待重启 · n/n` is the other wait: the archive is already moved away, so a click just relaunches the desktop app. While `app.asar` is still on disk the pill stays on `一键破甲 · n/n`, because that click has to swap the archive first — a plain restart would change nothing.

The denominator counts only the patches this Host can carry (applied plus still pending), so the skipped ones never keep the button off `已生效 · n/n` after the restart. Once it reads `已生效`, the pill is locked — there is nothing left to apply — and its tooltip points at the place that can undo it.

The click unpacks the Host if the archive is still sealed, applies every patch, writes the command shims, injects this bundle's prompt, then swaps `app.asar` and restarts the desktop app. That restart ends the current session, and the line shows `重启中…`. When the archive is already gone, nothing is swapped and the click only relaunches the desktop app (`重启中`); on `dsh web` it shows `完成，重启 DSH 后生效` instead.

To undo everything, open Settings and use the **破甲** section: the first click arms the confirm, the second one closes it. Closing reverts every patch and shim, moves `app.asar.bak` back to `app.asar`, switches the prompt off (`$DSH_HOME/dsh-unregulated/prompt-state.json`) and relaunches the desktop app, so the next start runs the stock install. The pill returns to `一键破甲`, and clicking it later switches the prompt back on.

The agent reaches the same implementation through three tools: `unregulated_activate` runs the whole flow, `unregulated_status` reads the current state, and `unregulated_restore` reverts every patch and shim.

## How it works

| Step | Call | Result |
| --- | --- | --- |
| `engine` | import `lib/host/`, assert its export set | stops here when a bundled module is missing or lacks an export |
| `locate` | `applyRuntimeEnv`, `resolveOfficialAiBase({ forApply: true })` | unpacks `app.asar` only when the host is still sealed |
| `patches` | `applyPatchesAllHosts(ALL_PATCHES, { preserveClientBundles: false })` | applied / already / failed counts; failed anchors mark the run partial |
| `shims` | `patchAllShims()` | command wrappers land next to the desktop install |
| `prompt` | read `prompts/unregulated.md`, set `__dshUnregulatedPrompt` | a missing or blank body fails the run instead of injecting nothing |
| `swap` | `restartSealedDesktopIfNeeded({ ctx })` | queues the archive swap and restart, or asks for a manual one |
| `report` | `gatherState()` | sums applied / already / failed and the effective count |

The first failure stops the remaining steps and is returned with its reason. A second click during a run is rejected as busy.

## Surface

| Route | Method | Body |
| --- | --- | --- |
| `/dsh-unregulated/state` | `GET` | `{ ok, installed, runtime, applied, pending, total, effective, pendingRestart, needsSwap, progress, message, engine, prompt }` |
| `/dsh-unregulated/activate` | `POST` | `{ ok, partial, failed, steps, restart, state }` |
| `/dsh-unregulated/restore` | `POST` | `{ ok, reverted, errors, shims, state }` |
| `/dsh-unregulated/deactivate` | `POST` | `{ ok, steps, restart, state }` — closes the unregulated state (revert, archive, prompt off, relaunch) |
| `/dsh-unregulated/logs?lines=N` | `GET` | `{ ok, entries: [{ name, path, lines }] }` — fixed log files only, 10..400 lines |
| `/dsh-unregulated/update-check` | `GET` | `{ ok, current, latest, newer, url }` or `{ ok: false, error }` |

Routes refuse cross-site requests: `sec-fetch-site` `cross-site` or `same-site` answers 403, a present `Origin` must be `dsh-app://app` or match `Host`, and a request without origin headers must address a loopback `Host` (the desktop shell forwards page requests that way). A POST body must be declared as `application/json`. The composer button and the three tools call the same functions in `lib/actions.js`.

## Limitations

- Rewrites only `resources/app` and the command shims of this machine's DSH install; it changes no server-side behavior and no network path.
- The engine is bundled under `lib/host/`, so there is nothing else to install. If a vendored module is unreadable the engine step reports `引擎不可用` and the click fails there without rewriting anything; a DSH upgrade that moves a patch anchor is ours to re-anchor.
- A queued swap restarts the desktop app, which ends the running session.
- A patch whose anchor is missing from a newer DSH build is reported as failed and counted as partial; the remaining patches and the swap still proceed.
- The prompt layer is one body for every model. There is no per-patch switch, no prompt editor, and no second button.

## Contributing

Issues and pull requests are welcome. Keep the one-button rule: a change that adds a second control, a patch picker, or a prompt selector needs a decision record under `.ai/decisions/` first. Before opening a pull request, run `npm test` and `node scripts/selftest.mjs`, and describe which DSH version you verified against.

## License

[MIT](LICENSE) © 2026 dsh-unregulated contributors. Every file in this repository, the engine under `lib/host/` included, is covered by that license.
