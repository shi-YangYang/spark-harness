
# 012 C1-R1
## 证据
C1 独立验收，Node 24.24.0、SQLite :memory: 和模拟 TeamClient，两个检查均主动捕获并退出 0，但观察到行为不符。基于合成 owner/peer，随机 friendshipId，已授权 revision=1。没有真实账户或网络。修改前涉及 src/studio/{social,task-grants}.ts：
- BEFORE DELETE ON local_task_grants → RAISE(ABORT, 'revoke storage failure')。taskAccess({peer,friendshipId,allowed:false,revision:1}) 后刷新新任务 2：localAccess:1, relayRevocations:0, executed:1, sends:1。
- 新实例任务 1 阻塞 responder，同类 DELETE 失败后 logout 并释放：status:online, localAccess:1, remoteLogouts:0, aborted:false, executed:1, sends:1。
- BEFORE UPDATE ON local_task_grants → RAISE(ABORT, 'claim storage failure')，订阅刷新任务 1：task-grants.ts:93 的错误从 social.ts 的 finally → #pump 逃逸，unhandledRejection；executed:0, sends:0, error:null, pending:[1]。
## 必须修复
- 让撤权、删除、退出与过期首先在内存失效，停止在途推理和结果投递、清理队列与重发资格，不让 DB 失败阻止相应中转操作。持久清理和远端撤权分开确认，不能因重连或重启重新接受已经失效的任务。若本机和中转都无法保存撤销，不声称持久撤销成功。
- 认领持久化异常在调度边界处理；未确认认领不执行，状态可见，不能未处理拒绝。不要因后台清理异常致宿主崩溃。
- 保留先前有效改动。用最小故障注入覆盖异常认领、撤权后新任务、阻塞退出、同根因路径。按 §16 创建新的实施者和新的独立验收者，不提前开放 C2 工具。

## C1-R2 · 失效会话的快照晚于重连
独立复验发现 src/studio/social.ts:171–176,198–205,305–315,561–584 和 src/shared/team.ts:327–339 的交错。合成账号和内存数据库，模拟订阅：版本 1 的快照已取到但延迟响应，断线期间另一登录撤权至版本 2，重连 online 后、首次 SSE refresh 前释放旧响应。原始观察如下，诊断退出 0 仅表示完成：
- delayed pre-disconnect snapshot after reconnect, before first SSE refresh: {"node":"v24.24.0","currentRelayRevision":2,"localRevision":1,"calls":1,"sends":0,"claimedThrough":1}
- after fresh SSE refresh: {"calls":1,"sends":0,"aborted":true,"localAccess":0}

离线即废弃旧的同步依据。重连后需完整取回新的 pending 和 snapshot 方可恢复授权相关操作、队列和投递。覆盖首次启动、重连、延迟旧响应与同根因预览，不误把仍有效的合法任务永久卡住，不让丢失 SSE 首帧时普通聊天无法显示。补最小交错回归，要求撤销任务不认领、不执行、不投递，旧存储返工保持有效。

## C2-R1 · 已完成任务的原生助手迟到
C2 验收：临时好友明确开启，本机确认仅做文字任务的原生 subagent。主回合先完成，已落盘和投递。task-tools.ts 的 close() 取消未完成的子会话，父会话后续收到本任务的 subagent-settled，出现 seq 25 通知、26–28 被阻挡的空回合。task-sessions.ts 的 recover() 对原始检查点至尾部做单回合检查，正确的结果从“主回合完成：蓝风铃”变成空。下一次同授权追问丢失上下文。c2-accept-late-child 退出 1，c2-accept-late-child-trace 记录原始时序；脚本副本见 round012/c2r1/late-child.mjs。
- 按当前任务的真实来源协调子会话和父会话收尾，已完成的主回合不能因同任务子会话迟到而失效。不能只放宽 taskResult、忽略任意其他回合或凭助手角色认领来源。混入其他真实输入、未完成、停止、撤权、过期子任务均不得越权执行、误回传或串接。
- 定向回归须证明同一会话追问看到已投递的上条 assistant，原生助手确实启动，仍只有一次任务一次结果，不因通知产生额外模型调用或投递，私人输入和未知来源仍隔离。保留本机权限策略。若收尾使用新增持久字段，检查真实旧版本升级。

### 用户最新修正（C2-R1 同时应用）
用户明确撤销了本轮先前额外的发送/执行核对设计。旧 c2-review 的人工许可结果仅作为历史证据，不是新验收目标。收件端取消附加的逐操作审批和本机等待字段；使用当前标准会话正常可用的工具，不自作主张代批或修改宿主安全策略。中转与本机已授予且当前有效才能执行，不能接受工具参数或系统命令 RPC。验证受权收件方工作区的合成便签读写和本任务文本子会话无需逐条点击，未授权和撤权不执行。C3 专门处理发件方好友模式工具，D 处理浏览器开关和会话交互。

## C3-R1 · 归还未开步的原生输入与错误收件人
验收 accept_012_sender，Node 24 --input-type=module，内存 SQLite、合成 inserted → pre-step 时撤权重开并取消 → 同 ID inserted → idle → pre-step，发送桩记录后抛 probe。原输出（未保留底层 exit 与独立 stderr）：

    stop: probe
    same owner rpcId, same message id, origin revisions: [ 1, 3 ] send stub inputs: [ [ 'beta', 3 ] ]
    请何知夏读取 card.txt resolved: card model proposed beta => denied
    请何知夏核对 test@card.example 的资料 resolved: card model proposed beta => denied
    请 @beta 读取 card.txt resolved: beta model proposed beta => probe
    stop: probe
    unintended recipient reached send stub: [ 'card', 3 ]

1. friend-context 的 inserted 对每次归队都 begin，与 dsh-api-session-controller/src/commands.ts:566（keepInbox）、dsh-agent-loop/src/agent.ts:398–400（returnClaims）、inbox.ts:164–179,313–315（重新 inserted）交错。只绑定真实首次主人输入。不让已取消、重复入队、冷恢复或失效的旧指令重新获得当前授权，含摘要选项。不可通过长期缓存所有历史正文或修改上游解决。
2. friend-conversations 不能把任意正文账号词、文件名、路径、邮箱或 URL 片段当成优先收件人。保留明确账号、唯一昵称及同一好友的自然追问；不明或多目标时宁可不发，不能让工具生成的错误账号获权。新鲜有效指令直接送达，不加确认。
3. 使用最小回归验证同 ID 归队跨授权、两个具体误匹配、明确指定及自然追问，保留已有验证语义。只调整这两类根因及涉及的测试。

## C3-R2 · 指定收件人与任务正文分离
C3-R1 已解决原输入的归队、冷恢复与文件名误匹配，保持这些保护。accept_012_sender_requeue 只读验证，c3r1-accept-body（含原命令）退出 1，stderr 为空。@beta=何知夏、@card=小李都已授权，模型指定 card，以下每条均进入发送桩：
- 请说明访问 card 服务的步骤。
- 麻烦@beta 检查访问 card 服务时遇到的问题。
- 麻烦何知夏查找 card 这个单词的词义。

修复 friend-conversations.ts 的解析边界，而不是继续在正文全局搜点名动词或给反例打补丁。首个明确 @账号（包含紧邻中文）或开头清楚点名的唯一昵称、账号可用。裸名仅在明确收件人位置解释，不让后续正文覆盖或抢走目标。没有点名、多个收件人、名字冲突不可推断新收件人。绑定好友的同一会话仍可自然追问。以上三条提议 card 都应拒绝，后两条正确 beta 仍能交办。保留直接授权和免核对，不改变摘要、收件端或原生队列。

## C3-R3 · 路径标点不能构成点名
accept_012_recipient 在同一双授权发送桩发现：请读取 /tmp/report(@card).txt 的内容。 → card 到达发送桩；请何知夏读取 /tmp/report(@card).txt 的内容。 → beta 被误拒。命令与输出见 c3r2-accept-file。
- 只改 friend-conversations.ts 及现有点名回归。显式提及应明确独立，不能从路径、文件名、网址或邮件内部的标点重新开一个提及。不要针对单个括号加例外；用提及的正向边界定义，不能让正文里的标点改变目标。保留开头昵称、独立 @账号、紧邻中文的清晰点名、并列拒发、原好友追问。未点名时无发送桩调用，明确点名后只有 beta 收到。其余模块不变。

## D1-R1 · 隔离编辑器原生撤销栈
独立验收 accept_012_two_chats，d1-accept-draft-undo 原始 Chromium 命令、输出和退出码见证据目录。输入普通聊天标记，删除后在同频道 Cmd/Ctrl+Z 可恢复；再次全选删除，切至空白且已授权的 Agent 聊天，按 Cmd/Ctrl+Z 意外恢复私聊内容，「发送任务」启用。MessageDraft 的受控值已隔离，但切换时复用了实际 textarea。
- 在 FriendChat.tsx 按频道隔离原生编辑器或撤销栈。保留现有草稿、发送状态、过期授权保护和原生 Shift+Enter / IME。不能通过禁用撤销或拦截键盘来掩盖问题。InlineEditor 有 autoFocus，不能抢走 SegmentedControl 键盘切换后的焦点，尤其防止暗中把 Enter 从频道导航变成发任务。
- 补最小回归：同频道正常撤销，跨频道不能带入对方内容，能用方向键往返、仍能恢复各自草稿。仅重建 Web 与受影响定向检查。协调者复测原命令。

## D2b · 从旧窗口返回时已读过早
- 9206f54 长测 staleWindow 预期普通未读 1 条，实际 0。d2-quick-before 在 1a6acb3 的前端复现：进入后 95ms 即发 chat 回执，4ms 后已切至 Agent；旧授权草稿本身没有发出。设置确实打开后第二条消息未读，关闭后正常可读。
- 根因：History.ReadReceipt 首次 ResizeObserver 看到未遮挡、抵达底部的消息即上报，不能区分切换过渡和持续可读。修在该处，勿改服务端协议和主动已读。验收对照同一脚本，保留长测失败记录。

## D3-R1 · 逐条时间须能主动查看
- 首次独立验收指出：在连续消息里，title 和读屏属性不足以给没有鼠标的用户查阅准确时间。
- 不将全部消息恢复为重复的可见时间。为任意消息提供真实可查到秒的手势/键盘入口。保持文字复制、原任务链接、等待/停止动作、滚动位置、可见性和草稿，避免逐条堆叠操作或每个气泡都有装饰。保留身份与分组。只定向验证触控及键盘，不重跑无关项。
