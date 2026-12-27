# Acceptance
## Result
PASS。按轮保留初验与复验记录；持续运行结果与交付边界见文末。

## 01 · PASS — 独立中转包
- Spec Coverage：独立验收核对发布清单、导入链、Docker 输入与双语说明。输出为 12 个必要文件，依赖仅 zod。
- Validation：S3。污染重建 1/1，发布第二次重命名失败时原包和数据恢复；本机 Docker 构建、非 root 容器健康检查与注册/快照/退出通过。
- Issues / Required Rework：无阻断项。
- Regression Risks：备份不自动回收；两次重命名之间进程被强杀时须从备份人工恢复。

## 02 · PASS — 有界停服
- Spec Coverage：独立复核中转与工作台停机、SSE、重复信号和 SQLite 时序。
- Validation：S3。中转测试 5/5 与定向类型检查通过。SIGTERM 探针 11.219 → 3.010 秒，均退出 0，数据库检查正常。
- Issues / Required Rework：无。Regression Risks：3 秒是连接缓冲窗口，不是强杀事务或加密计算的期限。

## 03 · PASS — 旧窗口隔离
- Spec Coverage：从界面到中转历史、已读和删除均传递关系 ID，拒绝旧操作，不撤销新关系授权。
- Validation：S3。两组对照均保留 1 条未读和新关系，定向 6/6、Chrome 2/2、类型检查、TS/Web 构建通过。
- Issues / Required Rework：无。Regression Risks：旧 SDK 省略 ID 仍按当前关系处理；需先更新中转。

## 04 · FAIL — 初验
- Validation：S3。Chrome 和同登录重发逻辑通过；独立验收另复现限流期手动处理第 7 条失败，重启后模型自动调用由 7 增至 8。
- Issues / Required Rework：仅自动路径持久化认领。按 rework.md 保护手动处理的请求，不能跳过未处理的更早问题。

## 04 · FAIL — 第一次复验
- Validation：限流乱序与重发通过；并发实测授权尚未落库时手动推理，投递失败，授权完成后重启又生成并发出。
- Issues / Required Rework：同一关系授权变动窗口须与新手动推理互斥，见 rework.md。

## 04 · PASS — 重发及两处并发返工
- Spec Coverage：工作台的“重新发送”不触发新推理，未确认的原文只在本次登录内存中；新生成失败和投递失败的操作不同。
- Validation：S3。两组投递对照均由 2 次推理降到 1 次；乱序手答重启为 14 → 13 → 15，同关系授权交接返回 409 grant_pending，定向 8/8。
- Issues / Required Rework：无。Regression Risks：进程重启后用户明确重新作答仍可能计费；不是跨设备全局推理锁。

## 05 · PASS — 遮挡与自动已读
- Spec Coverage：聊天设置、原生抽屉与多层模态均保留未读；全部关闭后推进到当前关系最新可见游标，另一好友不受影响。
- Validation：S2。复核宿主挂载与卸载、滚动和缺口约束，Web 构建、Chrome 5 例与两组对照通过。
- Issues / Required Rework：无。Regression Risks：宿主升级时关注 inert 与 body 直属弹层约定。

## 06 · FAIL — 投递中关闭授权
- Validation：S3。独立回环投递暂停后关闭自动授权，再触发 503，待答没有重发 ID；手动操作后推理 2 次，收到 generated-2。
- Issues / Required Rework：撤权在 sending 阶段丢失了未确认的答复。见 rework.md，证据 06-accept-revoke-sending。

## 06 · FAIL — 第一次复验
- Validation：S3。仅关闭授权场景已通过。若在投递中申请删除好友，删除和投递同时返回 503，即使仍是原关系也无重发标识，重复推理 2 次。
- Issues / Required Rework：请求移除不是已确认的关系失效，见 rework.md、06-accept2-failed-remove。

## 06 · PASS — 单次答复与两次返工
- Spec Coverage：仅本人可停止指定运行；已投递不撤回、不自动补发；仅撤权及删除失败保留重发，确认删除或退出则失效。
- Validation：S3。独立复核同源、ID、队列、UI 和清理，Social 13/13、HTTP、Chrome 及两条撤权失败对照通过，均只生成一次。
- Issues / Required Rework：无。Regression Risks：停止需要原生响应器收尾，不能撤销已有操作和费用。

## 07 · FAIL — 首次事件流 503
- Validation：S2。快照故障对照通过；独立 Chrome 探针发现首次 /spark/events 返回一次 503，快照可用但页面 4.2 秒内未请求，误提示重新登录且无重试。
- Issues / Required Rework：不能用 EventSource.CLOSED 代替授权判断。见 rework.md，证据 07-accept-events503。

## 07 · PASS — 快照与订阅恢复
- Spec Coverage：快照故障单路重试，流关闭先判授权，登录失效停止；草稿保留、写入不重放。
- Validation：S2。独立复核五种 Chrome 故障对照、手动操作与认证终止 2/2，订阅失效后已恢复。
- Issues / Required Rework：无。Regression Risks：CONNECTING 的重连时间由浏览器决定。

## 08 · PASS — SDK 订阅分帧
- Spec Coverage：兼容代理换行、完整消息与跨块元数据；超长和无关帧不触发，取消及重连保留。
- Validation：S3。独立核对 HTTP 对照、4/4 定向结果、TS 构建与独立包边界。
- Issues / Required Rework：无。Regression Risks：真实公网代理不在本次回环覆盖范围。

## 09 · PASS — 计量生命周期
- Spec Coverage：按会话回收，活动子会话不受影响，保留既有同一步替换、重试及持久明细。
- Validation：S3。独立复核原生事件绑定、事务和预编译；定向 2/2、编译和类型、长会话及前后两次 60 条原生来信冷重启对照通过。
- Issues / Required Rework：无。Regression Risks：观察器堆分配下降不代表整个工作台常驻内存同比例下降。

## 10 · PASS — 同一 SDK 构造
- Spec Coverage：工厂返回真实 SparkHarness，显式目录、内核启动选项与上游导出兼容，无效工作区没有创建配置。
- Validation：S3。独立核对四种子进程目录、SDK 5 例、构建与类型、入口及工作区对照通过。
- Issues / Required Rework：无。Regression Risks：以前依赖父进程 DSH_HOME 的 Spark 调用方需显式设置 dshHome。

## 11A · PASS — 贴底几何
- Spec Coverage：布局调整与人工上滚区分，已读条件不放宽。
- Validation：S2。独立复核几何和游标、Web 构建与定向类型、Chrome 3/3、短对照 12/12。
- Issues / Required Rework：无。Regression Risks：更长的多次断线场景纳入持续观察。

## 11B · PASS — 发送与草稿一致
- Spec Coverage：切换后保留在途状态，确认只清原稿；失去回执同 ID 重试；转发与账号切换隔离。
- Validation：S2。独立核对状态归属、Chrome 2/2、延迟确认及切换账号对照、Web 构建及定向类型。
- Issues / Required Rework：无。Regression Risks：草稿仅在本页内存中保存，刷新页面不恢复。

## 12 · PASS — 原提问
- Spec Coverage：同页缓存与跨页定向回查共用详情，校验双方、ID、类型。草稿、未读与滚动位置保持正确。
- Validation：S2。独立核对 UI 与待答契约、Chrome 3 例、360px 对照截图、类型和构建证据。
- Issues / Required Rework：无。Regression Risks：触控为 Chrome 模拟，不代表移动真机。

## 13 · FAIL — 发布后的浏览器回归
- Spec Coverage：发布事务和清单边界通过，浏览器入口验收未通过。
- Validation：S3。独立核对隔离候选、故障注入、CLI 两次、Node 51/51、Chrome 20/23。
- Issues / Required Rework：新旧目录启动停在工作区菜单；极简模式沿用未适配依赖的完整前缀假设。修正等待条件及不符产品的断言，重跑失败的三项正式用例。
- Regression Risks：多目录切换遇强杀不原子；暂存保留和恢复说明已就位。

## 13 返工 · PASS — 发布后的浏览器回归
- Spec Coverage：核对正式测试和发布脚本与隔离候选一致，含旧目录、新目录、真实预设、个性化及工具不变。
- Validation：S3 / 返工 S2。复核构建、清单、CLI、故障恢复、Node 51/51，Chrome 首轮 20/23 及修改后原失败三项 3/3。无全量重复运行。
- Issues / Required Rework：无。Regression Risks：按 Decision 012 保留强杀后的人工恢复边界。

## 14 · PASS — 运行检查
- Spec Coverage：返回时读取当前团队和默认模型，保留共享探测、2.5 秒超时与响应限制。未发送模型请求。
- Validation：S2。独立核对同输入对照、Node 3/3、Chrome 2/2、类型和构建结果。
- Issues / Required Rework：无。Regression Risks：“已配置”不等于真实模型可用。

## 15 · PASS — 偏好编辑连续性
- Spec Coverage：按 Client 隔离草稿和写入回执。过期保存与恢复返回 409，可明确放弃或覆盖；授权不变。
- Validation：S2。独立核对 390px 对照、Node 3/3、Chrome 首轮 3/4 与修正测试上下文后单例通过。
- Issues / Required Rework：无。Regression Risks：刷新后丢弃草稿，旧客户端无 ifMatch 时按原语义提交。

## 16 · PASS — 工作台运行目录
- Spec Coverage：同目录（含别名）第二实例被拒绝，原实例可用。不同目录可并行，生命周期结束可重用目录。
- Validation：S3。独立核对启动互斥、生命周期 2/2、真正 CLI 的路径别名、登录和强杀恢复对照。
- Issues / Required Rework：无。Regression Risks：依赖本地 SQLite 文件锁；强杀覆盖启动完成后的进程。

## 19 · PASS — 待答条件同步
- Spec Coverage：先认证、查询再校验当前页，客户端限 8 页私有副本。不可信的条件回取全量，旧版兼容。双语 API 说明符合真实语义。
- Validation：S3。独立审查 diff、23/23、类型、lint、构建。72 页未变正文 12,781,656 → 0 字节，新增、异地答复、解除关系和新旧混用通过。
- Issues / Required Rework：无。Regression Risks：仍有查询、序列化、认证成本，超出缓存上限的页仍传正文。

## 17 · PASS — 首次通知连接（独立验收 review_initial_stream）
- Spec Coverage：通知首帧挂起时可用，手动恢复只替换旧流；迟到通知不打断读取失败的退避，认证失效和关闭终止重试，未改变写入。
- Validation：S2。独立审阅改动、宿主首帧及 17-* 记录。挂起从 11 秒无快照变为可登录可重试；恢复后两次连接、三次读取、并发峰值 1、零推理。Web 构建、Playwright 3/3、关闭清理通过。
- Issues / Required Rework：无。Regression Risks：首帧慢于 350ms 可能短暂出现重连提示；仅受控回环。

## 18 · PASS — 用量明细（独立验收 review_usage_filter）
- Spec Coverage：刷新保留维度及有效页码，切换查询条件或维度从第一页开始。费用说明区分估算和实际订阅。
- Validation：S1。独立审阅改动和 18-usage-{before,after}。390px 下请求明细依次为 2/3、2/2、1/2、1/2，加载时旧行隐藏、不可导出，模型调用 0。
- Issues / Required Rework：无。Regression Risks：低；小时与按天、失败处理按代码核对。

## 20 + 21 · FAIL — 初验（review_receipt_flow）
- Spec Coverage / Validation：S2。正文可见性和自动回执重试符合预期，Web 构建、定向类型、Playwright 6/6 通过。
- Issues / Required Rework：21-explicit-first 仍只有一次请求、未读 1。重试只重置标记，丢失显式确认意图。区分显式和自动路径，保留原关系、游标，扩展长消息用例。
- Regression Risks：自动确认不得绕过可见性，不得跨关系、游标重放。

## 20 + 21 · PASS — 独立复验 review_explicit_retry
- Spec Coverage：显式重试只确认原关系和游标；自动重试仍检查正文可见、遮挡、前后台、缺页、贴底，切换后迟到失败不污染新状态。
- Validation：S2。独立审阅代码、用例与已有证据，返工构建及 Playwright 2/2 通过。21-explicit-reworked 一次重试 [1] → [1,1]、未读 1 → 0，模型调用 0；横屏正文可见高度 0 → 22.39px。
- Issues / Required Rework：无。Regression Risks：本机回环、模拟视口，未覆盖真机软键盘。

## 持续运行 · PASS — 独立验收 accept_soak_record
- Spec Coverage：从 f917534 到 6c96c4c 跨 5 小时 10 分 56 秒，基线后按轮提交 26 次。稳定性、交互、同一 SDK 与打包均有独立验收，前述各轮返工后通过。
- Validation：S0 汇总，核对已有记录未复跑。中转 300/300、16 次重启、8 次切版，数据库检查正常；双端 61/61；窄屏 90 分钟 121/121、零误发。长测使用受控响应。真实 Go 仅 Spec 009 的单次请求，HTTP 200，结果 10，55 tokens。
- Issues / Required Rework：无。Regression Risks：跨版本本地长测，不是最终版本连续运行五小时，不代表生产或真机。
- 交付边界：最终提交后，以外部 VERIFICATION.txt 的 ROUND008 段与 TRANSACTION_RESULTS.json 为源码归档、回滚副本、重施补丁的实际结果，不计入此独立验收。

## 11A 后续 · PASS — 连续缩放与手动回看
- Spec Coverage：在相邻两次布局间保留原有跟随意图，不改首次未读、长答复、查找或已读规则。原时间分组、末条可见、横向溢出断言和 CI 门槛均保留。
- Validation：S2。独立审阅差异及实测结果。原用例在 Chrome 复现；同帧缩放回归在旧版距底 471px，修复后贴底。Web 构建、8 项相关 Chrome 用例和两文件的 ESLint、TypeScript 诊断通过。
- Issues / Required Rework：无。Regression Risks：首次上滚与被动缩放同帧且事件尚未送达时，按此前记录的跟随状态处理。

## 空会话的已读回归 · PASS
- S1。独立核对空会话的访问入口、日志挂载和首条消息可见性，切换、遮挡与回执断言未变。历史返回 0 条且日志高度为 0 时原测试超时，修正后通过，原 Playwright 命令也通过 1/1。无业务改动，无须返工。
