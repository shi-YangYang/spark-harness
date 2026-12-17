# Implementation Report
## Summary
已将核对后的 dsh-unregulated 1.2.0 适配直接编入 Spark 默认内核，不再加载启停插件。
构建产物为 `dist/kernel`；个人 Web、`openSparkHarness` 和命名构造器 `SparkHarness` 默认使用它。
没有修改本机 DSH、原项目、原依赖或全局命令，没有提交/推送或调用收费模型。

## Files Changed
- `vendor/dsh-unregulated`：49 份原始文件原样更新到提交 `2a94a0dc2d2010b90ff52da7872f58759c5bfb58`，SOURCE.json 记录哈希。
- `scripts/build-kernel.mjs`、`patch-kernel.mjs`、`kernel-preflight.mjs`：受控构建、原完整补丁表、新目标映射、固定正文写入核心构造器、语法与原生SDK握手预检、完成后发布。
- `src/kernel.ts`、`src/studio/index.ts`、`src/sdk/runtime.ts`、`src/sdk/spark.ts`：默认解析已构建内核；缺构建明确报错，不静默回退。
- 移除 `src/studio/unregulated/` 运行时管理模块、`src/shared/unregulated.ts`、`web/src/Unregulated.tsx`、设置/快捷入口、6个管理RPC及3个管理工具。
- 个人偏好旧RPC和 `src/studio/unregulated.ts` 保留。`profile.ts` 精确迁移工厂行，内核空变量兼容旧自定义模板的占位符；不删除旧用户runtime或状态。
- 同步相关测试、双语README、技术栈与SDK/组件说明。

## Important Decisions
- 构建时把原依赖复制到项目受控目录，再限定Node permission写入该目录并禁子进程；全局发现/命令包装/桌面操作不接入。
- 使用1.2.0完整82条表和目标发现，删除上一轮单独#40兼容层。核心 `SystemPrompt` 构造器直接注册固定正文，原新版#40保留完整模板的独立段。无启动时activate、个人代次/lease或持久开关。
- 构建失败保留先前已完成产物，未通过语法/SDK握手不发布；锁文件、源清单和构建脚本不变且目标文件哈希完整时复用产物。
- 个人SDK的dshBin实际指向内核；好友SDK仍为原无工具隔离profile。原名 `DeepSeekHarness`/`HarnessClient` 继续完整导出以保持上游契约；`SparkHarness`为原类子类，默认内核但尊重显式dshBin。
- 本地查证由协调者调研角色完成：真实桌面0.3.0-rc.1插件symlink指向1.2.0源，安装内核可见新markers；6份原始备份与Spark未改依赖相同。未仅凭仓库版本推断安装状态。

## Validation
Risk Level: S3。证据目录：`/Users/yang/.codex/artifacts/spark-unregulated-v87lzrad`。
- `round006-vendor.log`：`npm run test:unregulated`，149测试和16包自检通过，exit0。
- `round006-checks-2.log`：最终typecheck、build退出0；构建真实处理82条：**57 applied、7 already、7 missing_file、6 skipped、5 na、0 failed**。64项适用/已有，不将18项其他状态称为生效。
- 同一日志的13项SDK/图像工具/原生宿主/鉴权/路径/预设检查全部通过。实际个人SDK进程的dshBin在dist/kernel，请求内置正文一次；好友请求没有正文或管理工具。
- `round006-browser-1.log`：4项macOS Chrome真实浏览器检查通过。全新home与旧off状态各覆盖标准/聊天/极简两轮（每个home6个受控模型请求），正文恰好一份，无管理工具/页面，没有执行activate。旧off文件仍false且未删除；全新home不产生unregulated目录。运行检查桌面/窄屏和个人偏好入口保留。
- `round006-browser-false.json`、`round006-browser-true.json`：两种状态均0浏览器错误；截图 `round006-default-false.png` / `round006-default-true.png`。
- `round006-final-static.log`：修改后的lint和diff检查退出0；未重复已通过的业务检查。

### Corrections retained
- `round006-checks-1.log` 预检initialize缺provider，构建失败且stage未发布。
- `round006-build-3.log`：静态查证provider导出为provider-row.js而非猜测的provider.js，提前终止该构建（143），改用正式package resolver；保留原输出。
- `round006-build-4.log`：sdk-minimal只插provider-row不提供主adapter，预检拒绝spark-build；改为显式注册llm-pi-ai主适配器。`round006-preflight-fix.log`真实握手PREFLIGHT_OK，之后完整构建通过。
- diff发现2个末尾空行，仅去掉空行；记录 `round006-format-correction.txt`，最终diff通过。中断遗留的自有stage已清理。

## Known Limitations
- 首次构建需要约1.6GB依赖副本；运行时不会为每位用户复制。旧用户副本仅保留，不再使用，不自动清理。
- 桌面专属项、缺失可选包和退役机制如实报告，不等于82条都在Web生效；未测试Windows或真实收费模型。
- 原名底层SDK导出保留上游行为；Spark应用入口默认内核。没有桌面换包/自动更新/Unregulated控制面。
- 最终源/依赖/桌面哈希、固定BASELINE/MODIFIED/ROLLBACK探针、四角色差异重建及独立验收由协调者完成。

## Remaining Questions
无实施阻断问题。


## Rework — 内核完整性与文档（独立验收 FAIL 后）
### 根因与修复
缓存只记录补丁目标，而启动使用允许向父目录搜索的普通 Node resolver；两者没有共用必需入口约束，导致缺CLI仍可复用并回退原依赖。
新增 `src/kernel-contract.ts`，由构建清单、缓存判定、SDK预检和运行启动共用。清单现在覆盖 73 份补丁目标、CLI/provider/默认profile入口及包元信息；必需入口必须存在且与哈希相符。
每次返回的 resolve 还校验实路径位于内核自己的 node_modules，缺失或外链不得静默回退。`SparkHarness` 显式 dshBin 覆盖契约不变。
双语README移除旧恢复/关闭/检查更新及自动回收说明，明确内核默认启用，旧目录仅保留而不使用。
本轮只改共享完整性约束、三个构建脚本、selector、最小回归和README；未修改用户数据、原依赖或本机DSH。原FAIL报告保留，待新验收角色判断。

### 实际验证（S3局部返工）
- `round006-rework-checks-1.log`：typecheck 0；最初临时测试1过1失败。失败原因是删除后Node缓存旧解析路径，返回MODULE_NOT_FOUND而不是预想的父级回退；不影响产品反例已成立的事实。
- `round006-rework-checks-2.log`：准确断言删除后必须拒绝解析；2项回归、lint、diff均0。
- `round006-rework-fresh-fallback.log`：补充新进程避免Node路径缓存，证明原Node实际解析到父级依赖时，新缓存判定为false、启动明确拒绝；缺provider、元信息改变、外部symlink同样拒绝。2项通过，exit0。
- `round006-rework-build.log`：真实重建，82条结果仍57 applied/7 already/7 missing_file/6 skipped/5 na，0失败；所有补丁JS语法与真实SDK握手通过后发布，build exit0。
- `round006-rework-final-checks.log`：最终typecheck、6项个人/好友SDK、原生宿主鉴权与产物检查、定向lint、diff检查均exit0。
- 没有重复原149项vendor或4项浏览器检查；本轮未改提示正文、页面流程或模型路由，正常路径既有证据仍适用。

### 边界
本报告是返工实施记录，不是独立验收。没有commit/push/部署；整体四角色归档与保护哈希由协调者完成。

## 后续用户纠正
上述好友独立SDK的实现和验证属于当时状态，已被用户明确否定。当前统一SDK与接收方Harness消息目标见Spec007/Decision007；默认内核和完整性返工仍沿用，不以旧好友隔离断言验收新任务。
