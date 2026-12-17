# Acceptance · Spec 023
## Result
PASS · 本地 A–D 返工后独立复验通过。E 已部署实测；按用户要求结束观测，不追加独立复查。
## Spec Coverage
版本管理、管理员建号与账号生命周期、关闭注册、企业身份与单次兑换、四区管理界面、桌面登录和独立构建均通过本地验收。
## Validation
- Risk Level: S3。
- 新验收者 accept_023_recheck 在 integrated-review/review.patch 和五个返工文件上独立完成 A–D 复验。integrated-dingtalk 67/67、类型、定向 ESLint、临时签名、最小打包通过；首次目录中断测试覆盖取消、断开、关闭与迟到清理。image-final-match 验证 Linux 镜像与独立包 27 项逐字节一致。admin-reviewed、client-reviewed 与已验收 Chromium 副本一致。
- 准入镜像：linux/amd64，sha256:9766d8c0b98257ae4fab5b591bbfbef360adcdbd4188ad0396dc75a68a1d9108。
- E 为协调者实测：canary 在临时容器完成账号、权限、签名更新流程；edge-after、browser-live、client-live 记录正式 HTTPS、管理台和未登录检查更新。未对外发布样包。
- 2026-12-17 北京时间 02:04:39 上线。02:05:04 至 10:17:53 共 10 个观测点，启动时间相同、重启 0 次，管理页、登录方式、健康及原首页均 200，匿名管理 401，公开更新 204。证书链和 IP 校验通过，未覆盖证书续期。用户随后明确“不用复查了”，不将观测时长记为十小时。

### 首轮记录（未通过，问题已关闭）
- 独立验收者 accept_023_console 审阅 candidate 相对 round036/a 的 67 处文件变更、测试记录和 Chromium 截图，另以内存数据库、模拟已授权会话及延迟目录读取复现取消竞态。
- 协调者预检 Linux 镜像，27 项中 26 项一致。见 image-content、compare-js、strict-isolation。
## Issues
1. 已修复：首次同步前过早挂载账号，取消后仍可能留下会话。
2. 已修复：完整仓库与最小 Docker 上下文的管理脚本相差 `"use strict";`。
## Regression Risks
钉钉上游为模拟，未实测真实企业授权。断网时不能保证远程注销立即完成。
## Required Rework
本地无待返工项。线上钉钉保持关闭，真实企业授权未实测。
