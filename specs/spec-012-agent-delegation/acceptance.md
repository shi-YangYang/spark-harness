
# Acceptance · Spec 012

## A · PASS
独立验收 accept_012_channels。
- Spec Coverage：服务端先按频道过滤再分页，按关系、收件人和频道推进已读。新快照、SDK 与 Studio 参数一致。
- Validation：S3，审阅代码、测试与日志。初跑 12/13，重启相关的 503 由新端口、同数据与令牌定向复测通过；类型检查通过。
- Issues / Regression Risks：无阻断。旧客户端未传频道时仍推进共同下界，符合兼容约定。B–E 不属于 A。
- Required Rework：无。

## B · PASS
独立验收 accept_012_grants。
- Spec Coverage：收件方向、登录、版本、关系独立校验。旧授权和问答不升级，关闭/重开/注销/过期原任务不复活，普通消息与已投递结果保留。幂等、通知和凭据边界符合要求。
- Validation：S3。只读审阅协议、SQL、测试和 b-impl-* 证据，16/16、类型与定向 lint 通过。
- Issues / Regression Risks：无阻断。工作台升级提示和实际执行由后续 C/D 验收。
- Required Rework：无。

## C1 · FAIL
独立验收 accept_012_local。
- Spec Coverage：正常路径和 C1 迁移通过；存储异常时撤权、退出和认领不符合要求。
- Validation：S3，审阅 diff（含 task-grants.ts）与实施记录，另用 Node 24.24.0、内存 SQLite、合成授权及模拟 TeamClient 做故障注入。两次诊断捕获异常后均退出 0，不是行为通过。
- Issues：BEFORE DELETE ON local_task_grants 抛错后，撤权仍保留授权并执行下一任务，退出未取消在途任务且结果送达；BEFORE UPDATE 认领异常从 finally → #pump 逃逸成 unhandledRejection。详见 rework.md。
- Regression Risks：删除好友、登录失效同根因；仅调整 SQL 先后不能保证重启安全。
- Required Rework：C1-R1，先在本机停止与失效，独立尝试远端撤权，认领失败可见且不执行。

## C1-R1 · FAIL（存储复验通过，重连有阻断）
独立验收 accept_012_local_storage。
- Spec Coverage：原存储异常已修复；常规消息隔离与停止、重发通过。离线撤权时仍可误启动，违反功能需求 2。
- Validation：S3，审阅 6 个故障场景三态 0/6 → 6/6 → 0/6 和相关 33/33；另以 Node 24.24.0、内存 SQLite 和模拟 TeamClient 观测延迟快照，诊断退出 0 不代表通过。
- Issues / Regression Risks：重连收到 online 后、首个刷新事件前，旧快照可能启动一次已撤销的任务；即使随后中止投递，也可能产生费用或操作。
- Required Rework：C1-R2，连接切换后只接受重新同步的任务和授权。

## C1-R2 · PASS
独立验收 accept_012_reconnect。
- Spec Coverage：本机同意、消息隔离、先认领、停止与重发符合要求。旧连接响应与异常不再覆盖新同步。无首帧可恢复；已撤销零认领、零执行、零投递；仍有效时重新核准并执行一次。
- Validation：S3，独立审阅实际 diff、测试与原始记录。重连 0/2 → 2/2、社交及 HTTP 44/44，类型修正后定向 2/2、类型、lint、diff 均通过。存储故障三态为 0/6 → 6/6 → 0/6。
- Issues / Regression Risks：无阻断。C2 才验原生连续会话和工具，D 验界面。
- Required Rework：无。

## C2 · FAIL（原生子会话结算与连续性）
独立验收 accept_012_native。
- Spec Coverage：原生模型、偏好、工作区、审批、撤权和重启已通过；同一授权的子会话延后结束时追问丢失上下文，违反需求 3。
- Validation：S3，审阅实现与证据，另用真实 Chromium、隔离工作台、回环模型和合成账号在本机批准一次纯文字助手。c2-accept-late-child 退出 1，主回合已返回“主回合完成：蓝风铃”，追问的原生消息却无上轮 assistant，侧栏两个同名会话。c2-accept-late-child-trace 诊断退出 0，确认迟到通知引起多余 blocked 回合。
- Issues / Regression Risks：结算通知让有效检查点被丢弃。不能通过忽略其他所有回合放宽隔离。
- Required Rework：C2-R1，区分本任务的原生收尾与无关输入，保留主回合且不重复执行或投递。

## C2-R1 · PASS
独立验收 accept_012_direct_native。
- Spec Coverage：收件人一次授权后使用自己的原生 Agent，不再逐次核对，不代批宿主请求。仅清理本轮已核实的子会话通知，仍校验完整主回合。撤权、停止与混入私人输入使任务失效。
- Validation：S3。只读审阅 diff、新文件、原生生命周期和 c2r1-* 证据。原生 2/2、工具 3/3、类型、定向 lint、构建通过。同会话两条任务两次送达，迟到助手不再中断追问；等待助手期间撤权零写入、零回复。关闭收件页面仍能直接完成授权便签任务，普通聊天不推理，真实临时旧库升级和重启接续通过。
- Issues / Regression Risks：无阻断。混入私人输入及未知通知用模拟数据，未读取真实用户数据或调用外部模型。发件工具和界面后续单独验收。
- Required Rework：无。

## C3 · FAIL（取消归队与误识别收件人）
独立验收 accept_012_sender。
- Spec Coverage：直接交办、查收、不接力及摘要偏好主要流程通过。原生中断归队可借用新授权；文件名或邮箱可能使另一个任务目标得以发送。
- Validation：S3。审阅 f9490ac 以上 diff、原生队列、c3-impl-* 及 c3-handoff。用 Node 24、内存 SQLite 和合成事件/发送桩复现，原始观察见 C3-R1。该诊断仅保留 stdout，未保留退出码；不是虚构的通过项。
- Issues / Regression Risks：同一消息归队得到 [1,3]，可按版本 3 送出。@beta 昵称何知夏，@card 昵称小李时正文内 card.txt、test@card.example 抢先命中 @card，@beta 被拒，@card 能到达发送桩。
- Required Rework：C3-R1，绑定初次主人输入，不能让取消归队或重启恢复重新获权；正文不是收件人，保留直接点名与追问。

## C3-R1 · FAIL（正文中的复合词）
独立验收 accept_012_sender_requeue。
- Spec Coverage：取消归队、冷恢复、文件、路径与邮箱的原案例已解决。查收、授权、直接交办及本人摘要证据有效。正文动词仍可造成误发。
- Validation：S3。Node 24、内存 SQLite 与发送桩，c3r1-accept-body 退出 1，三条不应发给 card 的输入均进入发送桩。
- Issues / Regression Risks：把「访问」「查找」的单个字视为新收件人前缀，同时漏掉紧邻中文的明确 @beta 或昵称。未授权者不会因此取得权限，但多个好友都已授权时会发错。
- Required Rework：C3-R2。将收件人识别和正文分开，不能用整段任务搜索动词。

## C3-R2 · FAIL（路径内括号）
独立验收 accept_012_recipient。
- Spec Coverage：已解决归队、原有路径、邮箱、正文复合词与同名误判。新增路径含括号时，括号内的账号被当作独立提及。
- Validation：S3，原始命令与结果见 c3r2-accept-file，内存 SQLite，退出 1，stderr 为空。未通过网络发送。
- Issues / Regression Risks：未点名时 /tmp/report(@card).txt 中的 card 到达发送桩。已点名何知夏时，正确的 beta 被拒。
- Required Rework：C3-R3，只收紧显式提及的识别边界。

## C3-R3 · PASS
独立验收 accept_012_mention。
- Spec Coverage：发件工具与本机个人摘要选择符合要求。取消归队和冷恢复不能重借授权；开头称呼、明确账号与追问可用，同名及多目标拒发，连续路径中的标点不能让正文决定任务去向。
- Validation：S3，审阅实际 diff、C3 至 C3-R3 测试和原始证据。c3r3-previous-probe 同命令退出 0、stderr 为空；无点名未发送，点名何知夏仅 beta 到达发送桩。定向 2/2、服务端编译、局部 lint 及 diff 通过；上阶段社交、HTTP、原生浏览器与临时账号联通证据有效。
- Issues / Regression Risks：无阻断。按明确称呼语法识别，不保证理解任意自然语言；发送桩的 unconfirmed 不代表实际送达。
- Required Rework：无。

## D0 · PASS
独立验收 accept_012_native_theme。
- Spec Coverage：恢复锁定的 DSH 主题和系统切换，移除暖色覆盖，保留 Spark 图标、标题、连接器行为。ui-layout 仍加载 ui-theme。
- Validation：S2，审阅 diff、d0-impl-*、浅深画布、侧栏、输入卡和登录截图。Web 构建、appearance 1/1 和 diff 检查通过。输入正文和登录按钮文字 ≥4.5:1，发送按钮与卡片 4.23 / 5.99:1。
- Issues / Regression Risks：无阻断。原生深色发送箭头与背景仅 2.33:1，未额外改色，不宣称全面达标。
- Required Rework：无。

## D1 · FAIL（浏览器撤销记录跨频道）
独立验收 accept_012_two_chats。
- Spec Coverage：历史、已读、引用、权限、发送、停止、仅重发结果与分享有通过证据；草稿隔离未满足。
- Validation：S3。审阅 diff 与 18 项定向浏览器、d1-legacy、d1-two-devices 和 d1-duo 证据。独立 d1-accept-draft-undo 退出 1，personDraftInAgentAfterUndo=true、agentSendEnabled=true、sent=0、modelCalls=0。
- Issues / Regression Risks：同一 textarea 的浏览器撤销栈让普通聊天文字出现在 Agent 聊天，可能误发。
- Required Rework：D1-R1 按频道隔离原生编辑器，保留键盘焦点与受控状态。

## D1-R1 · PASS
独立验收 accept_012_native_undo。
- Spec Coverage：按频道重建原生编辑器，切换时保留频道导航焦点，不禁用撤销。好友、频道和授权版本独立。
- Validation：S3。审阅实际 diff、原生控件、定向用例与原始记录。相同 Chromium 输入退出码 1 → 0，同频道可撤销，跨频道没有恢复私聊内容，发送任务仍禁用。浏览器 5/5，覆盖方向键、Enter、Shift+Enter、草稿恢复、重试及授权更替。构建、类型、局部 lint 和 diff 通过。
- Issues / Regression Risks：无阻断，实际设备输入法未实测，原生组合输入保护未改。视觉部分另验。
- Required Rework：无。

## D2 · PASS
- Spec Coverage：按好友面板宽度保留双栏选择或进入单栏；除明确选择外不加载历史。支持未读筛选、搜索、焦点、长账号后缀和独立管理入口。删除关系清理对应选择。
- Validation：S2。独立验收只读审阅 diff、用例、日志和截图。定向浏览器 3/3、8/8，选中色修正后 1/1，局部构建、类型、lint、diff 通过。11 人场景无选择时零已读、零模型请求，320×408 无横向溢出。
- Issues / Regression Risks / Required Rework：本轮无阻断。旧窗口短暂切回普通聊天的时序问题独立处理，不计作列表故障。

## D2b · PASS
- Spec Coverage：自动回执需要连续可读 300ms。换频道、遮挡、滚离、来信更新和卸载取消等待；主动已读、分页与失败重试保留。
- Validation：S2，独立只读检查实际 diff、用例和证据。修复前后相同输入，快速切换未读 0 → 1，窗口遮挡期间累积 2，关闭后仅一次回执。Chromium 7/7、构建、局部类型和 diff 通过。
- Issues / Regression Risks / Required Rework：无本轮阻断。长测原结果仍是两个失败；单独模拟心跳中断后的成功重连仅证明该次恢复，不代表原运行通过或所有环境都可重连。

## D3 · FAIL
- Spec Coverage / Validation：S2。独立只读审阅 diff、13/13 浏览器记录和各尺寸截图。分组、身份、原任务定位、草稿、回执、停止重发与标题修正均有通过证据。
- Issues：History.Entry 及 .spark-exact-time 将连续消息的完整时间放在 title 与无障碍属性中。非读屏用户在手机上无法悬停，纯键盘也不能触发时间展示；仅有 DOM 属性不能满足单条时间可查。
- Regression Risks / Required Rework：保留简洁分组，提供触控和键盘可见的逐条时间查看方式，不影响正文选择、引用、滚动位置或输入。仅补此路径的定向验证。

## D3-R1 · PASS
- Spec Coverage：分组、主动查看时间、任务身份和引用、草稿与阅读位置符合要求。气泡只有一个 Tab 入口。引用、停止和结果重发独立，回执仍取实际来信文字。
- Validation：S2，新验收者只读审阅 diff、用例、日志及截图。原 D3 浏览器 13/13；修复后定向 1/1。键盘展示 15:09:10，触控展示 15:09:03。焦点可返回编辑器，拖选、草稿及阅读位置保留，无新发送或模型调用。
- Issues / Regression Risks / Required Rework：无阻断，无需返工。触控和输入法是 Chromium 模拟；验证了拖选，没读取系统剪贴板。

## D4 · PASS
- Spec Coverage：登录、注册切换的敏感输入清除及账号保留，单向授权、风险范围、错误反馈、撤权限制和独立删除保护符合预期。
- Validation：S2，独立验收者只读审阅代码、控件、截图及日志。首版浏览器 4/4，修复焦点后 1/1；320×310 可完成注册、错误定位和授权。双端私信零推理，三次任务直接完成，撤权不影响普通消息。
- Issues / Regression Risks / Required Rework：无阻断。fit=false 包含原生 28px 关闭按钮，开关点击区已单独扩大。无真机触控或实际密码管理器填充验证。阶段 D 通过。

## E · PASS（使用说明与集成记录）
- Spec Coverage：双语 README、SDK 示例、用量说明与当前界面和实现一致。已核对分频道、单向授权、接收端执行、成本、停止与重发、可选摘要及升级顺序。
- Validation：文档 S0，仅审阅 diff 与实际接口，e-usage-diff 退出 0；另审阅 credits 单行改动。整体 S3，独立复核 A–D 验收、双工作台、布局和离线对照。到应用代码 7958146 的迭代跨度为 6 小时 32 分 58 秒。保留原 297.2 分钟长测的两项失败，定向复测不替代原记录。
- Issues / Regression Risks / Required Rework：无仓内阻断。验收者核对了基线、固定输入及回滚策略，未运行归档。提交后以独立副本执行外部交付关卡，仅当同输入核验、回滚哈希及补丁复原均符合时交付；实际结果以证据目录为准。
