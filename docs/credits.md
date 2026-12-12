# Components · 组件来源

- The [open-source Web UI](https://github.com/deepseek-ai/deepseek-harness/tree/master/apps/web),
  Web Profile, CLI, client and protocol are pinned to 0.3.0-rc.1. The installed package serves its own
  browser entry and UI modules. Their license files stay with the dependencies.
- [Token dashboard](https://github.com/shi-YangYang/dsh-token-dashboard) 0.2.4:
  `vendor/dsh-token-dashboard-0.2.4.tgz` contains the local build's host, client, dictionaries, assets and
  licenses, including beUI notices. The local client differs from the registry release of the same version.
  Its own ledger reads native personal sessions. The isolated friend responder uses the local
  [fold implementation](../src/plugins/vendor/token/host/fold.ts) under [its license](../src/plugins/vendor/token/LICENSE).
- [Personal prompt plug-in](https://github.com/shi-YangYang/dsh-unregulated) 1.1.4:
  only the template formatter is adapted [under its license](../src/plugins/vendor/personal/LICENSE).
  The desktop host patcher, command wrappers and bundled prompt are not installed or run.

浏览器入口和主界面直接来自锁定版软件包。项目只提供品牌和好友扩展，不分发另一套页面。
用量仪表盘包含本机编译的 Host 和 Client，估价仅供参考。个人提示仅移植模板格式化部分，不修改其他软件。
