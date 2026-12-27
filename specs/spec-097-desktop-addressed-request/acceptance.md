# Acceptance
## Result
PASS
## Spec Coverage
- 明确 @账号和已绑定会话撤权后均可原地申请。混合称呼、保留草稿冲突、关系失效及任务处理中不开放误选入口，仍可改选或查看原对话。
- 申请沿用关系和对方授权版本校验，不附草稿。失败可显式重试；按住回车、获得授权均不发送，编辑内容和焦点保留。
## Validation
- Risk Level: S2
- Evidence Reviewed / Checks Performed: 审阅相关差异、身份绑定与申请链路、定向用例及已有日志；Web 构建、类型检查及 7 项 E2E 通过，含 503 延迟失败、同名账号和旧授权拒绝。未重复运行。
- 对照本机双工作台脚本、日志及 895×585 截图：原需改选，现连按回车仅一次申请，载荷仅 action、peer、friendshipId、revision，使用对方版本 2 而非本人版本 0。获准后原稿仍在，任务和模型调用均为 0。
## Issues
无。
## Regression Risks
旧中转、关系重建和未确认任务按现有代码路径核对，不作为本次双工作台实测项。
## Required Rework
无。
