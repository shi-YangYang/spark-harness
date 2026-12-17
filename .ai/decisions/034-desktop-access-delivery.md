# 桌面登录门禁与平台更新
## Context
用户明确要求整应用更新、打开时必须登录、会话可续。沿用此前确认的启动检查、确认安装、原有团队账户和目标平台。本次覆盖 Decision 026–028 中仅允许工作台更新的范围和 023 之前的免登录个人工作区模式。
## Decision
桌面入口和团队会话共用一个身份来源。启动先验证，30 天滑动续期，不以保存的用户名或渲染层遮罩作为授权。服务端撤销优先；已有个人目录仍归同一系统用户，登录并非多用户磁盘隔离。专用登录页面不载入个人工作区。

保留格式 1 小包，增加按 OS 与架构隔离的完整安装包。沿用发行公钥，签名同时绑定安装目标和字节，管理服务不接收私钥。整包通过现有控制台分发，用户确认后才下载、切换。禁止以更新为由修改独立 DSH、扩大权限或发送本机配置。平台正式签名和公证仍由发行人处理。
按用户补充要求，未登录时使用原生单卡片小窗，登录壳就绪不是整应用升级成功。原有登录态需完成新版宿主恢复后才提交切换；远程认证失败不能作为清除旧程序的成功回执。

保持 [Electron 安全熔丝](https://www.electronjs.org/docs/latest/tutorial/fuses)。自建 CA 仅接受本机显式的中转专用证书路径，不接收服务端指定 CA、不影响外部模型、不关闭主机名/TLS 检查。默认仍使用系统与运行时信任链。
用户随后明确不允许在应用中退回上一版本；这覆盖早期工作台手动退回规则和首次验收中保留该操作的要求。取消待装不改变当前版本。失败恢复只保护尚未成功提交的新安装。成功后如需修正，用更高版本号重新签发。管理端撤回只停止分发。
## Reason
工作台包无法替换自己的 Electron 或 DSH。桌面壳和更新执行器必须来自可信基础安装。单独的桌面凭据会导致团队注销后工作区仍保留误用权限。
## Alternatives
不放宽旧包运行时检查；不接受管理端任意地址或脚本。保留当前 DMG 和 NSIS 发行链，不假设 Electron 内置更新器能接管现有 NSIS 和本地临时签名。

[Electron autoUpdater](https://www.electronjs.org/docs/latest/api/auto-updater) 在 macOS 依赖签名，在 Windows 面向 Squirrel/MSIX；本项目现有当前用户安装器使用 [NSIS](https://nsis.sourceforge.io/Docs/Chapter3.html)。发行清单签名独立于[系统代码签名和公证](https://www.electronjs.org/docs/latest/tutorial/code-signing)。登录会话的服务端过期与撤销参照 [OWASP 会话管理](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)。
## Consequences
旧桌面需先安装带更新器的新版本一次。升级自托管中转后获得整包分发与滑动续期，旧工作台包仍兼容。生产部署和向用户发布仍各需明确授权。
