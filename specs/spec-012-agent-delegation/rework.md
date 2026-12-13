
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
