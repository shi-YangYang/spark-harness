# Components · 组件来源

- The [open-source Web UI](https://github.com/deepseek-ai/deepseek-harness/tree/master/apps/web),
  Web Profile, CLI, client and protocol are pinned to 0.3.0-rc.1. The installed package serves its own
  browser entry and UI modules. Their license files stay with the dependencies.
- [Token dashboard](https://github.com/shi-YangYang/dsh-token-dashboard) 0.2.4:
  the built-in usage view reuses the local [event counter](../src/plugins/vendor/token/host/fold.ts)
  and pricing snapshot [under their license](../src/plugins/vendor/token/LICENSE). Estimates are not invoices.
- [dsh-unregulated](https://github.com/shi-YangYang/dsh-unregulated) 1.2.0:
  the complete original engine, prompt, client, resources and tests are preserved in
  [vendor/dsh-unregulated](../vendor/dsh-unregulated), under its [MIT license](../vendor/dsh-unregulated/LICENSE).
  [SOURCE.json](../vendor/dsh-unregulated/SOURCE.json) records the source commit and file hashes.
  Spark applies the verified 0.3.0 adaptations to its build-time core, not to an installed desktop app.
  The prompt is compiled into the core registry; no runtime activation plug-in is loaded.
  Desktop archive and global-launcher code remains available as source but is not executed by Spark Web.

浏览器入口和工作台来自锁定的开源版本。品牌、好友、个人提示和用量通过原生插槽接入，不另建一套界面。
个人偏好与用量通过原生扩展接入。内核默认采用已适配的补丁及提示，无需单独安装或启用；不改已安装的 DSH、原依赖或全局命令。同一内核处理本人和获授权的好友请求，审批与沙箱默认行为已改变，仅使用可信工作区并谨慎授权好友。
统计基于本机能读到的个人会话和好友任务用量；标题等未记入会话的额外请求不包含在内，费用以模型服务商账单为准。

Local plugins remain available without a marketplace. Web fetching works directly; search needs a compatible
provider. Optional dictation needs a local speech model. Read-aloud uses system voices on macOS; other platforms
need a speech provider. The workbench has no built-in updater for the pinned core.

保留本地插件管理，不提供插件市场或内核自动更新。可直接抓取网页，搜索需另配服务。可选的听写功能需下载
本地识别模型。macOS 可选用系统音色朗读；其他平台需要兼容的语音合成服务。
