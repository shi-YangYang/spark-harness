
# Implementation Report · 012
## A · 频道
实施者 implement_012_channels。旧接口先混排再分页且共用一个已读位；现由 src/relay/{contacts,messages,index}.ts 按 channel_messages 派生频道及索引，channel_reads 存独立水位，旧共同水位为下界。同一事务检查关系和频道。src/shared/{team,studio}.ts、src/studio/{routes,social}.ts 和 tests/relay.test.ts 增可选频道及协商。原有无频道调用保持，权限和 UI 留待后续。
S3。a-impl-relay 初跑 12/13；新增用例同端口原连接重开时 503。改为新临时端口、同一数据库及登录令牌，只有这条失败用例定向复测 a-impl-channel-reopen 通过；a-impl-types 通过。覆盖交错分页、双向未读、旧水位、重启、错频道和关系重建。无需修改连接策略。未调外部服务。

## B · 中转授权与任务协议
实施者 implement_012_grants。修改 src/relay/{contacts,http,index,messages}.ts、src/shared/team.ts、tests/relay.test.ts。task_access 用收件登录、关系、版本和切点决定当前授权。旧授权不迁入，agent_tasks 与明确携带 taskRevision 的 ask 同事务写入。只允许授权的登录处理与回复，注销或到期使授权失效，别的设备能撤销而不能直接接管。只有协商新协议的客户端才能接收任务，旧授权写返回 426。通知与 ETag 区分任务协议；旧历史和已完成结果保留。
S3：b-impl-relay 16/16、b-impl-types、b-impl-lint 和局部 diff 检查通过。C1 将处理旧中转的 agent_access_unsupported，确保禁用执行时普通聊天仍同步。未提前验收工作台或界面。

## C1 · 本机授权和队列
实施者 implement_012_local。新增 src/studio/task-grants.ts 并调整 social、routes、answer-job、shared/studio、friend-conversations、friend-tools、profile、responder 及相关 social/studio-http/local-model 测试。删除只供代答拼接背景的 agent-history.ts。授权单独绑定中转、账号、关系、好友、工作区与版本，先持久认领后执行。停止、撤销、退出、移除、失联及重复投递不重放。工作台只重发本登录已生成的原结果，失败/停止/已认领无结果不会永远挂在待处理队列。本人好友模式保留明确确认和按会话查收。
S3：c1-impl-social-http 首跑 34/35；旧中转误报工作台过旧，已前置能力检查。c1-impl-access-correction 7/7，含本机授权写入失败；类型和定向 lint 通过。测试为临时账号、回环及受控 responder。C2 将接入原生会话和工具，此处仍禁工具。D 用 taskAccessSupported、localTaskAccess，未协商频道时不发共同已读。旧 auto 仅留空占位，旧写固定 426。发件端 pending 只代表尚未收到结果，不推断执行或成功。

## C1-R1 · 授权存储异常返工
新实施者 rework_012_local_storage。src/studio/social.ts、task-grants.ts 和 tests/social.test.ts。撤权、删除、注销和到期先切断执行与投递再清理，远端操作和本机清理分别报告。同步只重试删除，不回载失败记录。认领失败不执行和不推进，提示本机存储问题。两处均无法保存撤销时提示重启风险。
S3：新增 6 个内存 SQLite 故障场景，在原 C1、修复版、原 C1 回滚副本分别为 0/6、6/6、0/6（退出 1、0、1）。相关既有社交和 HTTP 用例 33/33，定向 lint、类型、diff 通过。补充证据 round012/c1r1。未触及 C2 工具。

## C1-R2 · 重连同步
新实施者 rework_012_reconnect。src/studio/social.ts 将刷新、状态与合并标志绑定连接。只有本次连接完成待处理和快照同步后才允许认领、预览及投递。重连主动同步，不等首条事件；断线保留聊天，旧响应或异常无效。tests/social.test.ts 加乱序与无首帧回归。
S3：c1r2-before 0/2；c1r2-after 2/2，c1r2-social-http 44/44。测试回调初次类型检查 TS2722，收窄类型并增强断言后 c1r2-after-scope 2/2、类型、lint 与 diff 通过。离线撤销的任务零认领、零执行、零投递；授权有效者在重新同步后执行并送达一次。

## C2 · 收件人的原生 Agent
实施者 implement_012_native。更新 src/studio/{host,responder,answer-job,social}.ts、src/shared/studio.ts，新增 task-sessions.ts、task-tools.ts 及 tests/{task-native,task-tools}.test.ts。先前每条来信创建无工具预设，无法真正执行或追问。现在由同一宿主按本机授权恢复标准原生会话，采用收件人当前默认模型、个人偏好和工作区。只保留受托会话指针和最近有效回合边界；混入主人输入、未完成或撤权时不回传旧结果。只在本机等待操作确认时发布 answerStage.approvalSessionId。
普通工作区文件的原生读取沿用宿主策略；其他操作需本机按次同意，120 秒内未确认不执行。禁用好友再转发、跨会话发送、插件管理与持久调度。暂停或撤权后未使用的同意失效。
S3：c2-impl-* 首轮修正等待条件、原生 skill-catalog 上下文来源及停止接口 202 预期。原生回合及工具 2/2，审批边界 1/1（子会话为模拟），社交和 HTTP 44/44，补充测试的 TS7006 修正后类型、局部 lint、构建与 diff 检查通过。未调用实机命令或商业模型。
协调者在同一构建上运行 c2-upgrade 与 c2-review，均退出 0。用 2d68f53 建临时账号、自动答复权限与数据库，再用新版接管：旧聊天和旧提问分别未读 1、2，旧任务零调度；新授权的原生 read 成功，重启后保留前次原生答复，重开权限不携带前文，3 项任务的 4 次模型调用按好友计入。注销后不再可发。Chromium 实测收件人确认前文件不存在、对端只有任务且状态 pending；确认后临时便签内容匹配，中转只有任务和最终结果。

## C2-R1 · 已授权任务直接执行与子会话收尾
实施者 rework_012_direct_native。按用户最新要求和 Decision 020，取消额外本机核对、操作等待和 approvalSessionId；没有修改宿主自身工具策略，需另行授权的动作不可代批。仍校验有效本机任务、工作区和子会话来源。原生 runMaintenance 和 waitForTreeWork 等待助手工作并只清理本次已知子会话的结算通知，不放宽唯一完整主回合约束。旧测试版中的审批截图和用例不代表当前行为。
S3：c2r1-impl-native 2/2、c2r1-impl-tools 3/3，类型、定向 lint、构建、diff 通过。协调者用隔离工作台验证：c2r1-late-direct 延后助手追问可见前次结果，原生会话从两个变一个，两条任务两条结果，无额外唤醒；c2r1-child-workspace 先等助手写完才投递，另一任务等待期间撤权，零写入零回复；c2r1-direct-write 同一句话普通聊天零推理、零写入，给 Agent 后收件人浏览器已关闭也能直接创建临时便签；c2r1-upgrade 保持升级、重启接续、重新授权、新旧版本和用量的预期结果。以上四项均退出 0，均为回环模型与合成账号。

## C3 · 好友模式的直接交办
- 移除发件核对、首条摘要弹窗和 friend-approval。friend-context、friend-conversations、friend-tools 在主人原生输入时绑定登录、收件人和授权版本，不再到工具调用时才取最新权限。首次点名账号或唯一昵称，绑定后可自然追问。查收或交办后本回合不接力、不盲重发。
- 本机摘要由个人偏好独立选择。host、profile、social、routes、共享状态及对应 Web 入口使用本次登录的内存偏好与随机版本；默认关闭，关闭、断线或授权失效时中断。新好友模式会话首回合按需读取，旧会话不回填，重启不继承开关。仅改 Spark。
- S3：c3-impl-social-http 45/45、c3-impl-e2e 3/3（启动、重启、权限更替和防转发），c3-impl-types、lint、build、diff 通过。c3-handoff 联通两个独立原生工作台：查好友并直接交办，指定好友实际读取其工作区并返回，查收 answered，追问沿用收件人的上一轮；撤权后无新增任务、收件方模型调用或普通消息。无确认窗口，默认未读取合成桌面摘要。仅临时身份和本地回环 provider。

## C3-R1 · 原生归队与明确点名
- friend-context 在原生 agent/created 时标明已有排队 ID，首次进入队列时才绑定有效主人、预设和授权。归还、重复插入、原 ID 编辑转向与冷恢复不重新取权，空闲后只保留未结算队列的 ID。friend-conversations 限定点名位置和独立账号，文件、路径、邮箱和网址不作收件人。歧义不发，同一好友可继续追问。
- S3：两项新回归 0/2 → 连同原点名 3/3，社交定向 9/9。首次预设校验放得过早，浏览器 1/3、三账号错误地全部阻断。改为创建时只登记队列，输入及调用时检查预设。最终 c3r1-impl-owner-preset 1/1、c3r1-impl-e2e-preset 3/3；修复测试桩 TS2532 后类型、定向 lint、服务端编译和 diff 检查通过。
- 三个真实临时账号，两个收件人都授权。c3r1-routing-before：模型将邮箱片段当账号，card 收到 1 条错误任务，beta 无任务。c3r1-routing-after 与 trace：首次调整后全部被拒。c3r1-routing-after-preset：同一输入模型误选的 card 收到 0 条，按昵称交办和自然追问均到达 beta（2 条），人际聊天 0 条。归队取消与恢复采用合成生命周期，不涉及真实账号。

## C3-R2 · 分清称呼和正文
- friend-conversations.recipient 只把开头称呼与紧邻的并列项作为裸名位置。独立 @账号 可紧邻中文，路径、邮箱不作为点名。查找对象需要独立分句；名单不明、多人及账号昵称冲突不猜。保留原生队列、摘要、授权和收件端行为。
- S3：c3r2-impl-before 复现误发，修正后 c3r2-impl-social 3/3，c3r2-impl-e2e 定向 1/1。c3r2-previous-probe 重放验收原命令，三项错误提议均拒绝，后两个解析为 beta，发送桩为空。随后针对中文路径左边界 c3r2-impl-path-before 0/1 → c3r2-impl-path 2/2；最终服务端构建、局部 lint 与 diff 通过。不将有限的输入规则称为任意自然语言意图理解。

## C3-R3 · 独立提及
- 将显式 @账号 的可用位置限定在开头称呼、紧邻的并列收件人和空白后的独立提及，不再在连续路径或网址内从任意标点重新识别。仅影响 recipient 与定向用例。
- S3：c3r3-impl-before 复现，c3r3-impl-social 点名与边界 2/2；最终 server、局部 lint、diff 通过。c3r3-previous-probe 重放 C3-R2 验收原命令，未点名不进入发送桩，明确点名何知夏时只到达 beta。发送桩主动抛错，检查调用方向而非真实送达。

## D0 · 还原 DSH 主题
- 原来的 theme.ts 与 overrideTokens 改写了工作台大部分语义色，brand.css 还染色了选区、导航、输入焦点。删除覆盖、唯一引用及 dsh.client.inject 中仅用于覆盖的重复项。宿主 ui-layout 继续加载原生主题。保留图标、标题、连接器规则和原生外观设置；无依赖和锁文件改动。
- S2：d0-impl-before 旧发送按钮 rgb(191,72,8) 与原生不符。build:web 通过；首次新测试发现 Chromium 把 BlinkMacSystemFont 序列化为 system-ui，调整对应断言后 d0-impl-appearance-system-font 1/1、diff 通过。实际画布、侧栏、输入卡、系统切换、深色重载、登录焦点与明暗按钮已核对，screens/d0 含四张真实截图。
- 正文、登录按钮对比度 ≥4.5；发送按钮与输入卡约 4.23/5.99。锁定版本原生深色白箭头与浅蓝按钮是 2.33:1，按原版保留，非宣称达到 3:1。

## D1 · 独立会话与单开关
- 旧界面在一个历史上切换私信与提问，且共用已读、草稿、回执与权限。FriendChat、History、MessageParts、drafts 与 team 按关系及频道隔离，保留每个频道已浏览的位置，关闭非活动观察；share 只进入 Agent 草稿。发送携带起草时对方的有效授权版本。旧中转无合并已读，提示升级。
- 聊天设置单个「允许对方完全访问我的 Agent」直接生效，展示方向、当前设备、费用、可读写工作区、结果可见性及撤权限制。移除自动和逐条答复。按真实来源区分任务与结果；保留队列、停止、失败与仅重发原结果。用量及 API 设置对应改为好友任务。
- S3：d1-impl-web、类型、定向 lint 和 diff 通过。相关浏览器首轮 16/18，裁切场景仍有文字可见，改用实际执行控件完全盖住的场景；持续会话保留起始 system 消息，检查后续个人偏好替换提醒。d1-impl-clipped 与 d1-impl-workspace-live 各 1/1，受影响 18 项均有通过记录。
- d1-legacy：临时旧中转 390×820，历史分开，允许私聊，不发合并已读或授权调用。d1-two-devices：同一团队账号登录两个隔离工作台，键盘 A 开、B 关、B 开仅三次请求，两台各执行一次新任务，未传前一个工作区上下文。d1-duo：两个临时账号、两个模型端点，桌面和手机，已授权后两条普通消息均不调用模型。Agent 读收件人工作区、追问，再按上文写入 colors.txt，真实文件核对成功，无第二次确认，发件端零调用；撤销后普通草稿和聊天仍可用。只用本机回环服务。

## D1-R1 · 浏览器编辑器按频道隔离
- 受控草稿虽已分开，浏览器原生撤销栈仍属于旧 textarea。切换时按频道重新挂载 InlineEditor；仅切换挂载瞬间阻止自动抢焦点，方向键和 Enter 仍在分段控件上。未禁用快捷键，也未改动授权或存储逻辑。
- S3：Web 构建、键盘与草稿相关 Chromium 5/5、类型、局部 lint 和 diff 通过。d1r1-replay 原验收输入同频道撤销仍可用，personDraftInAgentAfterUndo=false，agentSendEnabled=false，消息和模型调用均为 0。覆盖 Shift+Enter；未以真实设备输入法测试。

## D2 · 常驻会话列表与单栏导航
- 使用好友面板本身的 760px 容器断点，宽屏让会话列表常驻，窄屏只显示当前一级。未选不加载，点击同一好友保持频道。恢复离开前的搜索、筛选与键盘焦点；读完后筛掉当前行，焦点回筛选按钮。账号或关系变更清理相应状态。
- 沿用服务器最近活动排序。两行展示头像、身份、时间、预览、未读和队列，长账号保留末尾并可查完整身份。添加、好友申请、账号各有入口。布局改动限定于好友前端及对应测试。
- S2：d2-impl-search 3/3、d2-impl-requests-badges 8/8，通过搜索返回、申请收发、频道切换、分页和未读。d2-directory 验证 11 人中 5 条未读、1 个申请、两个长同名账号、宽窄切换与 320×408；无自动读取或模型调用。根据实测，修正鼠标悬停覆盖选中态和请求徽标延伸 3px，d2-impl-web-highlight、highlight 1/1、局部类型、lint、diff 通过。旧版长测的快速切换和瞬时离线另行核验。

## D2b · 已读与重连
- ReadReceipt 自动回执等待 300ms；持续可见期间仍须对应当前来信、到达尾部且消息至少一行可见。切换频道、换人、滚开、遮挡、隐藏、换来信或卸载取消等待；使用已有的可见性逻辑，取消定时器和监听，不改变主动全部标记或服务端协议。
- S2：d2b-impl-before 在 180ms 切换时复现错误。修改后 Web 构建、局部类型与定向浏览器回执 7/7 通过，含旧状态手动同步、分页、可见性、弹窗、回执失败及滚动位置。d2b-quick-after 以 d2-quick-before 相同输入，在 390×780 返回旧窗口直接切 Agent，普通未读仍为 1，旧授权草稿未发出；打开设置时收到第二条，未读为 2，关闭后仅一次合并回执，普通私信正常发送，模型调用 0。
- 原长测 session-012，2026-12-13 19:13:49 至 2026-12-14 00:10:59 UTC，297.2 分钟，20 步中 staleWindow 和 final 报错；因提前失败，原 obscured 步没有打开预定弹窗，不能证明其保护效果。收尾比原计划晚 749 秒，在一次采样中读到 offline；没有证据确定当时环境或之后的状态。d2-idle-reconnect 只在临时 Node 子进程阻塞 48,003ms，观察实际新事件流和 offline → online，两次采样相距 85ms。既有未读保留，重加好友不继承授权，新消息送达，零模型请求与页面错误。不改连接机制，也不把原长测记为通过。

## D3 · 消息阅读与撰写
- 双向沿用 UserMessageBubble 和原生色板；普通消息按同侧相邻关系收紧间距，任务和结果即使同侧也有不同作者。相邻间隔满五分钟或跨日显示新的时间，单条保留含秒的完整时间。原任务预览与定位合并为一个可键盘打开的动作，保留跨页查询。来信回执只量文字，不把气泡留白算成已读。
- 编辑及发送合在同一个输入区，保留发送方向、失效、禁用原因、独立草稿与快捷键。大屏头部与分段同排；较窄时控件独占第二行。首版因 max-width 截断了整行的 flex-basis，1080px 下只剩约一像素给姓名，改由外层分行、内层限制控件宽度。
- S2：d3-reading 临时库跨日的 9 条私信，3 处时间分隔、每条保留准确时间，连续间隔 4px、换人 16px；暗色长词与多行草稿无横向滚动，320×310 可看任务与停止，历史高 109px。d3-titles 修正后在 320–1330px 范围 10 个标题场景，未覆盖或裁掉操作；1080px 时有/无队列分别留 262/350px 显示身份。
- d3-impl-browser 13/13，覆盖跨年、提示与授权变化、任务停止、结果重发、引用与键盘、分页和位置等。d3-impl-web-header、定向 lint、diff 通过；d3-impl-types 首次测试元素联合类型 TS2339，改用 getAttribute 后 d3-impl-types-title 通过。输入法为 Chromium 合成事件，非真机输入法。

## D3-R1 · 查看消息发送时间
- 在消息气泡上轻点，或用 Tab 聚焦消息后按上下键、Enter 或空格，以原生 Toast 临时显示完整日期和时间。Esc 或再点可收起；离开焦点、频道或会话不会继续显示。每个记录区只有一条气泡占用 Tab 位，选取正文不触发查询。原任务和队列操作仍在气泡外。
- S2：d3r1-impl-before 复现，d3r1-impl-touch-visible 定向 Chromium 1/1，390×620 键盘切换至 15:09:10，320×310 模拟触摸展示 15:09:03，未更改阅读位置或旧草稿，无新消息或模型调用。首次元素类型不匹配，限定原生节点后通过；验证先测触摸再测已有文本选区，保留原生 Toast 动画。Web、类型和 diff 通过。未声称真机验证。
