# dsh-unregulated

![DeepSeek Harness 一键破甲](docs/banner.svg)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%E2%89%A518-3c873a)](package.json)

点一次完成 DSH 宿主解包、全量补丁、提示词注入与换包重启。

[English](README.md)

## 目录

- [背景](#背景)
- [安装](#安装)
- [用法](#用法)
- [工作原理](#工作原理)
- [接口](#接口)
- [限制](#限制)
- [贡献](#贡献)
- [许可证](#许可证)

## 背景

DeepSeek Harness（DSH）把模型行为拆在三层：组装好的系统提示词、审批与沙箱背后的引擎默认值、Electron 启动时读取的归档。改写这三层的常规做法是逐条勾选补丁、编辑提示词、并在另一个 dock 里点 Apply。

本插件把整套引擎随身带着——解包、82 条补丁、命令包装、换包与重启交接——并去掉那些选择：一个按钮、一份随包提示词、一个可见状态。

## 安装

兼容 DSH 0.2.x 与 0.3.0-rc.1（补丁表同版本锚点并存，按实际源码命中）。需要桌面版。在运行桌面版的 profile 里安装本插件：

```bash
# 在运行桌面版的 DSH profile 内
pnpm add /path/to/dsh-unregulated    # 本插件
```

引擎随包内置，不需要第二个包，也没有版本门。设置面板的更新检查读取本插件行配置里的 `updateUrl`，默认指向 `https://api.github.com/repos/shi-YangYang/dsh-unregulated/releases/latest`；也可填任意返回 `{ "version", "url" }` 的 JSON 源。仓库还没有 release 时面板提示「尚未发布」。发布流程：`git tag v1.1.0 && git push origin dev --tags`，`release.yml` 打包并上传 tgz，面板即可检测到新版本。安装后重启 DSH。在本仓库内开发时：

```bash
npm test                 # node:test 单元测试
node scripts/selftest.mjs  # 清单、补丁、文案、配图自检
```

## 用法

点视口右下角悬浮的 `一键破甲` 胶囊，胶囊自身的文字随执行推进；胶囊右侧齿轮打开设置面板：状态 / 检查更新 / 日志（只读）。

```text
一键破甲 · 0/n  →  破甲中 · <步名>  →  重启中  →  已生效 · n/n
```

`待重启 · n/n` 是另一种等待：归档已经换走，点一下就是重启桌面版。归档仍在磁盘上时胶囊保持 `一键破甲 · n/n`，因为这一下要先换包——光重启不会生效。

计数分母只数本宿主可承载的补丁（已应用 + 待应用），引擎跳过的补丁不计入，所以换包重启后应显示「已生效 · n/n」。进入「已生效」后胶囊主按钮锁定（已经没有可打的补丁），悬停提示会告诉你到设置里关闭。

点击后先解包仍在密封状态的宿主，再打全部补丁、写命令包装、注入随包提示词，然后换走 `app.asar` 并重启桌面版；这次重启会结束当前会话，状态行显示「正在重启…」。归档已换走时不换包，点一下只重启桌面版（显示「重启中」）；宿主是 `dsh web` 时显示「完成，重启 DSH 后生效」。

要撤销全部改动，打开设置面板的「破甲」分区：第一次点击进入确认，第二次才真正关闭——回滚全部补丁与命令包装、把 `app.asar.bak` 还原成 `app.asar`、关闭提示词（`$DSH_HOME/dsh-unregulated/prompt-state.json`）并重启桌面版，下次启动即回到原版。之前胶囊会回到「一键破甲」，之后再点它会把提示词重新打开。

Agent 侧调用同一套实现：`unregulated_activate` 跑完整流程，`unregulated_status` 读当前状态，`unregulated_restore` 回滚全部补丁与命令包装。

## 工作原理

| 步骤 | 调用 | 结果 |
| --- | --- | --- |
| `engine` | 导入 `lib/host/`，断言导出集合 | 内置模块缺失或缺少导出时停在这一步 |
| `locate` | `applyRuntimeEnv`、`resolveOfficialAiBase({ forApply: true })` | 仅在宿主仍密封时解包 `app.asar` |
| `patches` | `applyPatchesAllHosts(ALL_PATCHES, { preserveClientBundles: false })` | applied / already / failed 计数；锚点缺失记为局部失败 |
| `shims` | `patchAllShims()` | 命令包装写到桌面安装目录旁 |
| `prompt` | 读 `prompts/unregulated.md`，设置 `__dshUnregulatedPrompt` | 正文缺失或为空即失败，不注入空文本 |
| `swap` | `restartSealedDesktopIfNeeded({ ctx })` | 排队换包并重启，或提示手动重启 |
| `report` | `gatherState()` | 汇总 applied / already / failed 与已生效计数 |

任一步失败即停止后续步骤并返回原因；执行中再次点击按 busy 拒绝。

## 接口

| 路由 | 方法 | 返回 |
| --- | --- | --- |
| `/dsh-unregulated/state` | `GET` | `{ ok, installed, runtime, applied, pending, total, effective, pendingRestart, needsSwap, progress, message, engine, prompt }` |
| `/dsh-unregulated/activate` | `POST` | `{ ok, partial, failed, steps, restart, state }` |
| `/dsh-unregulated/restore` | `POST` | `{ ok, reverted, errors, shims, state }` |
| `/dsh-unregulated/deactivate` | `POST` | `{ ok, steps, restart, state }`，关闭破甲（回滚 → 还原归档 → 关提示词 → 重启） |
| `/dsh-unregulated/logs?lines=N` | `GET` | `{ ok, entries: [{ name, path, lines }] }`，只读固定日志文件，10..400 行 |
| `/dsh-unregulated/update-check` | `GET` | `{ ok, current, latest, newer, url }` 或 `{ ok: false, error }` |

路由拒绝跨站请求：`sec-fetch-site` 为 `cross-site`/`same-site` 一律 403，`Origin` 须为 `dsh-app://app` 或与 `Host` 一致；桌面壳转发时没有来源头，此时要求 `Host` 为回环地址。POST 需声明 `application/json`。输入区按钮与三个工具调用的是 `lib/actions.js` 里的同一套函数。

## 限制

- 只改写本机 DSH 安装的 `resources/app` 与命令包装，不改服务端行为，也不做网络侧绕过。
- 引擎内置在 `lib/host/`，没有第二个包要装。内置模块不可读时该步报「引擎不可用」，点击停在这一步，不做任何改写；DSH 升级挪动补丁锚点时由我们自己重新对齐。
- 换包会重启桌面版，当前会话随之结束。
- 新版 DSH 缺少锚点的补丁记为失败并标为局部完成，其余补丁与换包照常进行。
- 提示词对所用模型只有一份正文；没有逐条补丁开关、提示词编辑器和第二个按钮。

## 贡献

欢迎提 issue 与 pull request。守住一个按钮的边界：要新增第二个控件、补丁选择器或提示词选择器，先在 `.ai/decisions/` 留决策记录。提交前跑 `npm test` 与 `node scripts/selftest.mjs`，并注明验证所用的 DSH 版本。

## 许可证

[MIT](LICENSE) © 2026 dsh-unregulated contributors。仓库内全部文件（含 `lib/host/` 下的引擎）均适用该许可证。
