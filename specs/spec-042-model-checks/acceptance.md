# Acceptance
## Result
PASS
## Spec Coverage
单一新增入口，保留内层自定义 API 和高级协议；订阅来源、默认配置与未配置状态可辨。获取列表和单次测试分离，取消或切换模型后不沿用旧结果。只有明确保存才更改默认，重启后保留选择。
## Validation
- Risk Level: S3
- Evidence Reviewed / Checks Performed: 独立审阅源码差异、测试、日志和截图。定向单测 12/12，后续相关回归 4/4、2/2；浏览器 13/13。构建、类型检查与相关 ESLint 均通过。
- Mac 开发版：打开设置未自动请求，获取列表仅一次 GET，测试仅一次 POST，所选本地 Qwen 输出上限 8 Token，实际输出 2 Token。未调用付费服务。
## Issues
无阻塞问题。
## Regression Risks
自定义面板接入依赖当前锁定的原生组件结构，升级 DSH 时需复核；未验证真实商业订阅。
## Required Rework
无。
