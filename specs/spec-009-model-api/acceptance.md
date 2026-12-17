# Acceptance
## Result
A · PASS（独立验收 accept_go_route）
## Spec Coverage
默认 OpenCode Go；只读解析固定密钥与桌面模型。显式自定义不继承。缺密钥拒绝推理而保留设置入口。原生选择、同一 SDK 与真实会话归属保持。
## Validation
- Risk Level: S3
- Evidence Reviewed / Checks Performed: 代码、子进程环境、双语文档、22a-impl-model 13/13、类型修复后检查、构建、lint 及 22-live-once。真实网关 HTTP 200，结果 10，共 55 tokens。独立验收未重复调用。
## Issues
A 无阻断问题。
## Regression Risks
真实推理仅覆盖网关；Web 切换留给 B，未调用其他付费服务。
## Required Rework
无。

## B1 · PASS — 工作台 API（独立验收 accept_subscription_api）
- Spec Coverage：本机所有者可选启动配置、两项订阅和自定义 API，凭据隔离，原生默认选择统一生效。
- Validation：S3。审查代码、用例及 22b1-* 记录：故障恢复 2/2、模型发现 1/1，回归 14/15 后失败项修复并复测通过。类型、构建、lint、离线安装通过。4 次来信按 A → B → B → A 成功路由，8 次鉴权正确。
- Issues / Required Rework：无。Regression Risks：受控服务不代表 DeepSeek 官方账号可用。B2 独立验收浏览器。

## B2 · PASS — API 设置界面（独立验收 accept_api_settings_ui）
- Spec Coverage：原生设置增加 API 并保留模型入口。两种订阅、当前来源、使用 DSH、自定义接口、密钥清除确认和冲突恢复均覆盖。
- Validation：S3。审阅代码、说明、截图和现有记录。定向 lint、类型、Web 构建通过，修正 select 定位器后桌面和窄屏各 1/1。受控 Go 模型服务覆盖两次个人消息、一次好友代答，工具一致、历史独立。
- Issues / Required Rework：B2 无。Regression Risks：重启跟随来源的服务端问题由 C 处理。

## C · PASS — 启动模型引用（独立验收 accept_startup_source）
- Spec Coverage：选择本机 DSH 恢复与新工作台同一动态引用，保持其他手动选择。结合 A、B1、B2，Spec 009 整体 PASS。
- Validation：S2。独立审查代码、测试及 22c-*，定向 8/8、构建通过。桌面更换模型重启后从 pro / missing 修复为 flash / configured，Spark 工作台数据未含 DSH Go 密钥。
- Issues / Required Rework：无。Regression Risks：A 已实测真实 Go，未调用 DeepSeek 官方账户。

## D · PASS — 配置入口（独立验收 review_api_setup）
- Spec Coverage：缺配置时在发送前可从侧栏直达 API；清除、恢复当前密钥后跨窗口更新。只新增可选布尔项，保留运行检查、原生高级选择和密钥隔离，不误报显式免密自定义服务。
- Validation：S2。独立审阅代码、双语说明、390px 截图和 22d-* 记录。构建通过，修正测试上下文后 Playwright 1/1。隔离环境中同输入点击后两项订阅与自定义 API 均可见，外部推理 0 次。
- Issues / Required Rework：无。Regression Risks：配置状态不代表可用性，无密钥仍直接发送时沿用原生错误。
