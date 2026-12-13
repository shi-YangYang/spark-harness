# Plan · 两种会话
- A（频道）：src/shared/team.ts 的新快照协商返回 friend.channels.chat / agent，均有 last 和 unread。src/relay/contacts.ts、messages.ts、index.ts 按频道过滤后分页；已读沿用旧共同水位下界，新水位单独维护。src/shared/studio.ts 与 src/studio/{routes,social}.ts 透传 channel。保留未指定频道的旧客户端视图，观察聚合未读。用交错消息与跨页、错误已读和旧数据验证。
- B（授权协议）：升级中转与 TeamClient。显式 taskAccess 绑定接收登录、授权代次、关系及切点，不从 agent_access 的旧值推断。新 ask 必须使用 taskRevision，投递、查收、待处理和回复检查资格。旧写请求不能给自己或他人提权，旧消息仍能按频道回看。仅增量表或兼容字段，不删原始数据。验证原始 HTTP 及 SDK 权限矩阵。
- C（接收工作台）：同一 Studio 中采用与旧 local_grants 不混用的授权；不继承自动代答。Studio /spark/taskAccess、send、原生好友工具与队列使用 B 契约。会话由 sessionController 管理，本机存受托会话标识，不接受发件人指定会话、模型、工具或路径。按 native turn 读取结果，避免串会话或误发上轮。沿用来源标记与用量。S3 定向社交、SDK/工具生命周期测试，受控工作台使用普通演示便签验证。
- D（界面）：原生好友对话分开聊天 / Agent 聊天；消息、草稿、未读、待处理、引用、分享和重试绑定正确频道。单一完全访问开关，明确方向、成本、接收设备、停止与撤权边界。更新受影响的 Playwright 流程，保持登录、列表与原生工作台不变。
- E（交付）：同步双语 README、架构约束和交接。检查当前改动所及的构建、类型、打包与真实浏览器流程，不重复已通过且未变化的检查。仅用回环模型和隔离工作台，绝不读取实际会话或发送付费请求。记录命令和原始结果。按阶段独立实施、验收；失败按 rework.md 返工。只在 dev 提交，不 push。
- 回退：以 2d68f53 的原始字节及其 SHA-256 为基线，保留旧归档与验证记录。外部生成可重建源码的补丁和回滚脚本，单独拷贝复测。源码回退不回滚用户数据、运行时副作用或外部服务；升级和回退均先停止受托处理，不能同时运行两版服务。

## 接口约定
- A：TeamClient.snapshot({agentAccess:true}) 协商频道摘要。history(peer, before?, limit?, friendshipId?, signal?, channel?)、read(peer, through, friendshipId?, channel?)；本机同名 RPC 增可选 channel。旧窗口不加频道时仍可读原合并历史。
- B：使用独立的 taskAccess(peer, friendshipId, allowed, revision)，同名本机 RPC 参数为 {peer,friendshipId,allowed,revision}，与此前可提问及 auto 分开。新快照的 agentAccess.onThisDevice 标记是否授权给本登录，allowed 是本人是否允许对方，canAsk/canAskRevision 对应对方。新 ask 输入必须带 friendshipId 与 taskRevision；旧式 askRevision 与旧 auto、agentAccess 均不能发起任务或开启授权。新协议显式协商，旧方不显示可用。保留历史读取、旧的已交付结果查收以及普通消息兼容。
- 中转验证会话有效性，只认当前签入的收件方实例处理该方向的新任务。另一台设备上本人可关闭，不会自行接管工作。关闭、重开或退出均不得复活旧待处理项。发送 task、读取待处理、回复和查收校验同一条任务记录，发送标识保证幂等。不得在快照、URL、日志传令牌或令牌哈希。
- C：本地受托授权及认领以 relay、owner、friendshipId 和 revision 为作用域；不因原来的旧记录或单独中转开关启动。好友工具和浏览器使用预览时的授权版本，过期不擅自替换。退出、断线丢失授权依据、撤销、移除时停止在途处理，重新连接不补跑已认领任务。已生成未确认送达可重发原结果。已执行过的工具不自动重做。
- 可用工具来自接收方原生标准会话，执行始终服从接收端策略。来信不是本机交互授权：带外部副作用、超出工作区或具系统影响的动作须经接收人本机明确确认，严禁自动同意、本机未授权的任意执行或代转发。可在获授权工作区使用便签等无破坏性样本验证真实工具循环。失败、停止和撤权都不应把上一次结果当成本次结果发回。
