# Components · 组件来源

- The [open-source Web UI](https://github.com/deepseek-ai/deepseek-harness/tree/master/apps/web),
  Web Profile, CLI, client and protocol are pinned to 0.3.0-rc.1. The installed package serves its own
  browser entry and UI modules. Their license files stay with the dependencies.
- [Token dashboard](https://github.com/shi-YangYang/dsh-token-dashboard) 0.2.4:
  the built-in usage view reuses the local [event counter](../src/plugins/vendor/token/host/fold.ts)
  and pricing snapshot [under their license](../src/plugins/vendor/token/LICENSE). Estimates are not invoices.
- [Personal prompt plug-in](https://github.com/shi-YangYang/dsh-unregulated) 1.1.4:
  only the template formatter is adapted [under its license](../src/plugins/vendor/personal/LICENSE).
  The desktop host patcher, command wrappers and bundled prompt are not installed or run.

浏览器入口和工作台来自锁定的开源版本。品牌、好友、个人提示和用量通过原生插槽接入，不另建一套界面。
个人模式和用量不依赖单独安装的插件。个人提示只复用模板格式化器，不换包、不替换命令或改变审批。
统计基于本机能读到的会话用量和代答记录；标题等未记入会话的额外请求不包含在内，费用以模型服务商账单为准。

Local plugins remain available without a marketplace. Web fetching works directly; search needs a compatible
provider. Optional dictation needs a local speech model. Read-aloud uses system voices on macOS; other platforms
need a speech provider. The workbench has no built-in updater for the pinned core.

保留本地插件管理，不提供插件市场或内核自动更新。可直接抓取网页，搜索需另配服务。可选的听写功能需下载
本地识别模型。macOS 可选用系统音色朗读；其他平台需要兼容的语音合成服务。
