# Plan
1. 在 src/relay/index.ts 与 admin.ts 调整页面分发和白名单，更新 web/src/admin/index.html、admin.tsx 中的管理资源路径。保留构建目录和 /v1/admin/。同步 .env.example、双语 README、技术栈以及现有测试。
2. 变更跨路由、静态资源和线上共享代理。S2 定向 node:test + Playwright 验证，部署按 S3 管理。独立审阅路由差异与验收证据，协调者在 dev 本地提交。
3. 以线上已验证的构建输入为基线，仅迁入上述四个运行文件的路由差异。隔离验收镜像，检查共享代理配置，保留旧镜像和可恢复配置后切换；用受信 HTTPS 检查两个入口、静态资源、旧路径、授权与安装包清单。不重启其它业务，不改账号或发布数据。
