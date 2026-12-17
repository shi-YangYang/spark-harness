# Implementation Report

## Summary
在原有 dev 快照的独立副本完成。升级 DSH 到本机 0.3.0-rc.2；dsh-unregulated 只同步 1.4.1 只读诊断，不运行完整插件。原工作区与安装版不作为临时构建目录。

## Files Changed
- package.json / package-lock.json：28 项直接依赖和 380 个 DSH 锁条目精确对齐。rc.2 不再引用旧的 dsh-cua-bundle。非 DSH 版本、Spark、Electron、Node 不变。
- vendor/dsh-unregulated 与 scripts：许可、诊断实现和测试来自本机 98b2414 原始字节，派生包描述单独标记，SOURCE.json 固定来源。构建不导入第三方插件，去掉旧宿主补丁入口。
- src/kernel-contract.ts 与 src/updates/runtime.ts：锁、实际入口与来源共同约束兼容性，明确 diagnostics-only、patches: 0。构建、开发缓存、安装版及升级兼容检查使用相同版本身份。
- src/studio/profile.ts：原生极简预设的 complete 会抑制公共身份区段。宿主在工厂模板里复用个人身份与样式槽，保留原生内容、工具及权限。沿用旧工厂快照精确匹配，不覆盖自定义行。调整受影响的内核、SDK、装配和浏览器断言。

## Important Decisions
Decision 035。npm 初次遇到 Cordis peer 冲突；仅对本轮 DSH 族定向重解，临时约束原有兼容版本，最终恢复根依赖声明，未强制安装或跳过 peer 检查。安装的插件与本机 dev 同号，后者多了同一发行多附件选择修复，诊断采用该提交。保留真实授权，未移植干预工具权限或模型拒绝的模块。

## Validation
S3，记录在 round038，命令、输出、退出码按标签分开保存。
- lock-native、ci-native、source-proof：锁包无跨版，按锁安装；Mac 中 379 个 DSH 包，52 个清单文件逐字节对齐未修改的 npm 安装。diagnostics 15/15。
- impl-typecheck-2、impl-lint、impl-profile-stamp：首次断言误读 SDK 配置层，现观测实际握手参数，类型检查与针对性 ESLint 通过。
- preview-build、api-runtime 17/17、native-contract 36/36：SDK 初始化、工具、会话恢复、程序保护、缓存、内核入口与更新兼容。browser-routes 首轮两个双端好友场景通过，极简身份断言失败。
- candidate-build：修正后的候选与 preview 仅差极简宿主配置及对应两项测试。profile-retest 7/7，browser-profile-fixed 3/3；新旧状态下标准、聊天、极简三种预设及显式个人模板通过。migration 使用旧产物生成的真实工厂配置，升级后与全新默认值一致，自定义行、注释与再次启动结果不变。

- dist / inspect / version-*-aligned：Mac DMG、Windows EXE 均为本地测试包，各含 379 个 DSH 包、52 个受检文件，目标平台元数据和内容匹配。Mac 通过只读挂载、临时安装目录签名校验与 ASAR 校验。packaged-session 首轮输入早于工作区挂载，发送按钮禁用；packaged-session-ready 改用等待模型、工作区、模式均可见的项目输入助手，在真实安装版服务、独立 Chromium 与临时账号间完成登录和普通问答，模型为本地模拟。
- dev-dependencies：基于现有开发依赖预装增量，最终 974 个安装项与干净 ci 的版本、完整性逐条一致；保留原有 Electron 二进制。

## Known Limitations
模型调用由回环服务模拟，未测试付费服务、生产环境或 Windows 真机。版本号指来源，不表示安装或移植完整插件。未签署发行版、提交、推送或部署。

## Remaining Questions
用户最后已确认直接更新工程，不另备份旧源码。
