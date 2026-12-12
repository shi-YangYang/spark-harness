# Acceptance
## Result
FAIL（首次独立验收，基线 89a1ab4 至 d0be7a7）
## Spec Coverage
原生 SDK 和协议完整转导出，未引入桌面登录或市场。插件按 Decision 001 适配。中转验证身份、
好友关系、去重和回复约束。临时无工具代答与逐好友授权边界清晰，分享草稿须本人发送。
## Validation
- Risk Level: S3
- Evidence Reviewed / Checks Performed: 独立验收者只读核对变更、运行入口、消息权限、界面、
  测试和实施记录。浏览器日志两项通过；其他分阶段结果引用实施报告，不重复运行。
## Issues
公开工厂没有使用工作台的地址校验。原 src/sdk/runtime.ts 直接将 settings.baseUrl 交给网关。
## Regression Risks
SDK 调用方误用非回环 HTTP 时可能将密钥及输入明文传输。静态发现，没有对外发送请求。
## Required Rework
提取共享规则，在创建资源前拒绝不合规地址；补工厂定向用例。[返工要求](rework.md)。
