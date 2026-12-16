# Implementation Report

## Summary
根目录的 dev 不再调用生产构建和第二层 npm。开发与打包复用脚本，开发准备好 Web、清单资源和内核后由同一进程加载 src/main.ts；生产保留编译、入口检查和发布回退，并提示 dist/ 与 npm start。

## Files Changed
- package.json、scripts/workbench/：收纳工作台脚本；中转和内核的独立构建入口未改。
- web/src/：保留 plugin.tsx、team.ts、styles.d.ts；组件和样式按 brand、friends、settings、usage 归类。好友模式的输入区和工具在 friends/handoff。
- tests/package-workbench.test.ts：覆盖源码启动、保留旧生产入口、准备失败不启动或覆盖已发布 Web。三个直接导入前端模块的测试跟随路径。
- 中英文 README、constitution/tech-stack.md 及决策 024：区分一次安装、本地开发和生产构建。

## Important Decisions
使用现有 Node 版本和 TypeScript 支持，不引入监视进程和新依赖。保持原 SDK 导出、生产路径、构建锁、数据目录和单独中转包。仅移动同一模块内的文件，不重写界面或变更运行逻辑。

## Validation
- S3；证据目录 round020。npm run lint、npm run typecheck、npm run build、npm test 通过，130/130。新旧的 dist/src（112 文件）、Web（3 文件）和清单资源（50 文件）逐文件一致。五个包导出可解析，构建版 SDK 可导入。
- Node 24.24.0、隔离配置与端口、真实 Chromium。无 dist/src 时，原 dev 生成生产入口，新 dev 保持无生产入口。二者和生产 npm start 均打开「探索星火」、可见好友入口、中转 /healthz 返回 200，Ctrl+C 后服务关闭。当前终端 Node 24.20.0 另用现成内核启动成功，推荐版本仍为 .nvmrc。
- 独立 build:web 与 build:relay 命令均通过。只复制生成的 12 个中转包文件，离线 npm ci 装入一个依赖，npm start 的健康检查返回 200，关闭正常。
- 辅助记录 artifacts 已比对产物与导出，末尾文档检查误读英文散文和脚本名中的数字；修正检查器后 doc-npm 通过，两份 README 本地链接与命令一致。

## Known Limitations
不代表跨平台、Docker 构建或生产部署。使用临时数据和本地未调用的模型地址，不访问用户配置或真实模型。

## Remaining Questions
无。
