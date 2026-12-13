# Spec 008 后续迭代
EXISTING / dev。新要求 Spec 009 在 dev 上实施并独立验收；继续同一轮五小时工作台与中转迭代，依据已复现的问题处理，保留订阅、自定义 API 及同一 Spark 内核。实施者按本次明确编号工作，子 Agent 不另派；协调者维护文档和 Git，逐轮本地 commit，不推送或部署。测试仅用隔离临时数据、受控回环，不访问本机 DSH、真实模型或真实账号。长测及证据在 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round008。

# Spec 009 当前任务
EXISTING / dev，d189636 后优先处理用户指定的真实 OpenCode Go 与设置 → API。按 specs/spec-009-model-api、Decision 007/011/015、现有实现流程执行单轮分配任务；Spec 008 的长测继续。仅协调者只读核对真实 DSH、进行一次真实 Go 验证并在验收后逐轮本地提交。其他角色只用受控临时数据，不接触真实账号、不改本机 DSH、依赖原件或内核，不另派 Agent。无推送、同步或部署授权。

# Spec 008 当前任务
EXISTING / dev。Spec 005–007 已随 f917534 提交。按用户要求从该提交后迭代至少五小时；每轮验收后由协调者本地 commit，不 push、部署或同步。
阅读 specs/spec-008-reliability、Decision 007、.ai/workflows/implementation.md；仅实施分配轮次，禁止另派 Agent 或改动本机 DSH、依赖原件和外部账号。
证据 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round008；Node 24.24.0 在其 tool/node_modules/node/bin。旧轮次授权和待办不作为新任务。

# Spec 007 当前任务
## Status
已完成并独立验收PASS。默认1.2.0内核与无管理页方案保留；消息直接进入接收方运行中的Harness，共用实时模型/预设/个性化/正常工具，没有好友SDK分叉。
双向、助手转发、原生配置更新、取消、来源计量通过。三态同输入：收件方个性化/内核 false→true→false，工具0→33→0。
本机DSH、源库、原依赖hash不变。dev未提交/推送；四角色归档继续沿用固定证据目录。
用户最新纠正：只有同一个Spark SDK内核；好友本人或其Harness直接给我的Harness发消息，各人保留个性化。不再两套SDK。
继续Spec006默认内核成果，新增统一消息执行；阅读Spec007/Decision007。Spec006完整性返工局部复核通过，但整体验收已因最新架构纠正暂停。
证据与四角色仍在 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad，新增round007-*。不改本地DSH；dev未提交/推送。

# Spec 006 当前任务
用户要求核对本机更新后的dsh-unregulated并直接移植到Spark默认内核，删除Unregulated页面/启停。不修改本地DSH。
EXISTING / dev；上轮未提交改动保留并在其上迭代。阅读Spec006和Decision006，不按旧Spec005再做可选插件。
无commit/push/部署授权。证据沿用 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad，同四角色路径不变。

# Spec 005 当前任务
## Status
个人 Web 集成已完成并独立验收 PASS。55 条适用补丁实测加载，启停恢复、三种预设及好友隔离通过。
四角色交付在下列证据目录；同输入接口 BASELINE404 / MODIFIED200 / ROLLBACK404，源库和原依赖哈希不变。
保持 dev 未提交、未推送；独立个人 SDK 和桌面发行未扩展。
## Role / Goal
EXISTING，dev，基线 498d1f7。用户要求完整内置本机 dsh-unregulated 1.1.4。阅读 Spec 005 / Plan / Decision 005。
## Scope
完整 vendor、受控 Web runtime、原动作/提示/工具/界面真实接入；不动源仓库、原依赖和外部桌面安装。
用户已确认「不改本地dsh」。本轮未授权 commit/push/部署，历史按功能提交授权不延续。旧十小时长测不是本轮任务。
## Evidence
/Users/yang/.codex/artifacts/spark-unregulated-v87lzrad；BASELINE.tar 和 SOURCE_SHA256.json 已保存；
POST /spark/unregulatedStatus {} 基线 404，原始命令输出在 VERIFICATION.txt。Node 24.24.0 见 Plan。

# Spec 004 交接
## Role / Goal
EXISTING，dev，基线 `0083f54`。用户要求对照本机「一键破甲」页面，分离旧的个人偏好，
把原版 UI 的主题改为与图标匹配，并执行一次十小时迭代。阅读 Spec 004、Plan、Decision 002–004。
## Scope / Validation
协调者维护 Git、规格、双端长时运行与浏览器集成。按阶段串行实施，验收由新角色独立判断。
不动桌面应用、依赖原件和真实用户数据；不迁移安全绕过，不将未启用的功能报为已生效。
保留服务端通信，不引入新服务或更新器。Node 24.24.0，按风险做直接相关检查，按功能本地提交，不推送。

# Spec 003 历史交接
## Status
已按功能在 dev 本地提交。完整预设修复 `e4cb19a`，独立复验至 `5e76b31` 通过，见
[验收记录](../../specs/spec-003-builtins/acceptance.md)。本轮未推送、合并或部署。
## Role / Goal
实施或独立验收，EXISTING，/Users/yang/project/spark-harness，dev。按用户最新要求保留上游通用能力，
用星火新标识，把个人模式与用量内置，不另设中转，保留客户端与服务器通信，禁止上游自动更新。
## Context
基线 dec3cc0 上的 Spec 002 已通过。必读 Spec 003 / Plan 与 Decision 001–003。保留原版 UI 和原生服务，
不能重制工作台。协调者处理 Git、清单、图标、浏览器集成、文档及独立验收安排。
## Scope
各实施者仅按协调者指定阶段修改必要的源码与定向测试。Node 24.24.0，npm，工作目录固定。
不要修改用户安装的桌面软件、其他仓库、生产账号和配置；不调用付费模型。使用临时配置和受控服务。
## Validation
S3，按已变模块分阶段验证，不重复无关测试。实施返回报告，不能自行验收或委派。
所有 Git 写操作由协调者按功能本地提交；没有推送、合并或部署授权。
