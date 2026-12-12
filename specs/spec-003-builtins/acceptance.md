# Acceptance
## Result
FAIL（首轮独立验收 `dec3cc0..3e2b867`）

## Spec Coverage
原生入口、星火标识、通用工具与厂商入口边界、双端通信、鉴权、代答隔离及用量均有相应证据。
个人偏好在完整提示预设下未通过。

## Validation
- Risk Level: S3
- Evidence Reviewed / Checks Performed: 独立只读检查版本差异、原生预设及组装逻辑、实现报告、日志与截图。
  已有 13 项干净安装定向测试、6 项 Chrome 及本机模型往返记录。未重复运行。

## Issues
普通提示段会被原生 `complete: true` 的聊天和极简预设剔除，打开个人模式后这两种预设仍收不到偏好。
首轮由锁定源码发现，原有浏览器验证只覆盖标准预设。

## Regression Risks
不能粗暴取消完整模式、重新引入受抑制的其他提示、改变工具或覆盖自定义预设。

## Required Rework
按[返工要求](rework.md)修复后，由新的独立验收者复核。
