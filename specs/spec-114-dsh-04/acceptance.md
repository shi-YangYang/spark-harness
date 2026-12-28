# Acceptance · 114
## Result
PASS · 独立复验通过。
## Spec Coverage
- Spark 0.1.0 内置 DSH/SDK 0.4.0-rc.1、Unregulated 1.6.0 和 Easy-Search 0.1.1。与本机桌面共有的 381 个 DSH 包版本一致；搜索包 80 个文件逐一相同，Unregulated 保留两处已有适配。
- 用独立临时配置从旧版创建会话再用新版打开，工作区与会话标识、主目录、关闭的搜索和网页读取设置均保留。手机使用主目录，好友不继承个人额外目录。
## Validation
- Risk Level: S3
- 干净安装、类型、lint、构建、内核 183 个文件校验、macOS 原生 SDK 握手通过。Node 323 项、内置插件 95 项、相关浏览器用例 48 项分批通过。
- macOS arm64 与 Windows x64 发行运行目录和桌面壳完整性通过。Windows 只交叉构建，未在 Windows 上启动。
## Issues
首次验收发现 DSH 会保留回合起点的目录，移除后恢复的外部目录可能漏检。已按任务和 Agent 隔离保存，新增回归先复现后通过。回环实测未授权的多目录受托请求在调用模型前停止，个人配置不变。
## Regression Risks
旧内核不能直接复用；已安装用户需完整桌面更新。本次未替换安装版、部署或发版。
## Required Rework
无。
