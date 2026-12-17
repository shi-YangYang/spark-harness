# Implementation Report
## A · 厂商反馈
- 共享禁用清单新增 command-feedback。工作台禁用 message-feedback、ui-message-feedback、ui-settings-session-log，去除旧反馈文案覆盖；不是 CSS 隐藏。保留通用的本机日志下载、复制和转发，原生模型选择、订阅和自定义 API 不变。
- S2。受控回复原来赞踩各一项。a-impl-build、a-impl-profile 成功，a-impl-browser 用例首次误按正文定位操作栏，改用 data-turn-tail 后 a-impl-browser2 通过。原生消息无赞踩，复制和分享可见；命令菜单可下载日志且无反馈。未操作真实账号或模型。

## B1 · 收件权限与版本（S3）
- 在 src/relay/{contacts,index,messages}.ts、src/shared/{team,studio}.ts、src/studio/{routes,social}.ts 实现，覆盖 tests/{relay,social,studio-http}.test.ts。中转通过 agent_access 按关系和收件人事务检查；旧请求不再可答，离线设备的自动授权按 revision 失效。停止可取消的生成，不撤回已经投递的答复。
- 默认 snapshot() 与既有 SDK 兼容；snapshot({agentAccess:true}) 增强每名好友的 allowed / canAsk / revision / through，旧中转不含该对象、设置返回 501。pending 以 X-Spark-Agent-Access: 1 申明支持；无法识别撤销的旧客户端不再拉取发生过撤销的该方向待答。
- b1-impl-ts1、build1、node1（28/28）、owner1（1/1）、diffcheck 通过。协调者 b1-mixed：使用 88c9186 真实代码及临时旧库原地升级，旧版发送者不带关系 ID 也返回 403，私信、反向提问与答复正常；重开旧答复 409，旧接收端待答 0、新端 1，新答复抵达旧发送端。没有真实账户和付费推理。

## B2 · 聊天设置与发送入口（S2）
- web/src/{FriendChat,Share}.tsx、{drafts,team}.ts 与 tests/e2e/workspace.spec.ts。聊天设置中逐人控制，确认撤销时提示影响，旧窗口确认不沿用；禁问后保留输入与类型，禁止意外通过发送、回车或转发替换，区分明确拒绝与结果未知。
- Web 构建、类型、补丁检查、两项定向浏览器用例通过。首次跨窗口测试使用单页上下文失败，改用独立页复用测试登录状态后通过。协调者 b2-legacy-ui 在 360px 和旧中转上看到升级提示、没有可操作的权限开关，自动答复仍可设置，私信成功，模型请求 0。

## C1 · 查收与过往问答（S3）
- src/relay/{contacts,index,messages}.ts、src/shared/team.ts、src/studio/{agent-history,answer-job,responder,social}.ts、tests/{relay,social}.test.ts。GET /v1/agent-reply、TeamClient.agentReply(peer, friendshipId, clientId, signal?) 与 Social.agentReply 返回本人对应的 ask id 和 pending / answered（含 text）/ revoked，旧中转 501。
- 接收方以前 50 条为窗口，最多 4 组、每段 512 字符；仅纳入同一关系及方向、撤销之后、当前问题之前已完成的问答，作为背景而非指令。重发不重新生成，旧中转只按当前问题答复。
- c1-impl-{check,types,node} 通过，29/29 覆盖取消与登录变化、撤销重开和查询边界；C2 再接原生预设及受控推理。

## C2 · 原生好友工具（S3）
- src/studio/{friend-conversations,friend-tools,profile,host,social,responder}.ts、src/relay/{contacts,index,messages}.ts、src/shared/team.ts、手动和自动代答提示及相关测试。登记已有依赖。原生 spark-friends 预设注册查人、提问与查收；工具问答按登录和关系绑定，只存必要的本地发送映射。预览后核实 canAskRevision，写入事务再验 askRevision；保留旧协议。使用 spark-friend 文本来源，收件方同内核、自己的实时模型与偏好，禁用代答工具。
- c2-impl-*：构建修正 Hook 返回值后通过；类型、定向 ESLint、diff 通过。Node 36/38，修正测试登录参数后余下 2/2，追加协商与投递期间注销用例 4/4。原生浏览器 4/4，通过确认、取消、等待、查收、拒绝和来信边界。
- 协调者 c2-dual：两个原生工作台、临时中转、两个不同的受控模型完成 4 组问答，含后续追问、撤销后重新授权、反向提问。逐条观察到 ask → reply 对应，发送预览与实际正文一致；本人三个好友工具、接收侧零工具，各用各的模型和偏好，私信未入模，重开后不带旧问答。无浏览器错误。未调用真实账号或付费推理。

## C2-1 · 收到回执后查收失败
- 已收到投递回执后，将登录检查与查收错误一并留在查收阶段。失败只返回 sent、问题编号和稍后查收提示，不泄漏旧身份答复，不删除原账号映射。取消与发送未确认路径不变。
- src/studio/friend-conversations.ts、tests/social.test.ts；c2r1-impl-receipt 的成功回执后注销及删除好友 2/2 通过。

## D1 · 只读桌面摘要（S3）
- src/studio/desktop-{summaries,summary-log}.ts 与 tests/desktop-summaries.test.ts。仅按明确的绝对用户目录遍历，使用原生日志格式读取最新可用代的已完成摘要，支持明文和多帧 Zstd。过滤明显凭据，跳过越界路径。统计无摘要、不可读及截断，最多合并 1,024 份、总计 16,384 字符，单文件及解压各限 256 MiB，单行 8 Mi 字符。
- d1-impl-{types,lint,logs,logs2}：首次文件提前释放，显式等待管道结束后 4/4 通过，类型与定向 lint 通过。协调者 d1-native-scale 用 DSH v4 原生编码器合成 154 份校验和多帧 + 1 份明文总结、1 份无总结、1 份坏文件和外部链接；157 个会话、155 份不同总结、无旧/原文标志，合成目录哈希不变。不读真实桌面会话。

## D2 · 原生首次选择及合并（S3）
- 新增 src/studio/{friend-context,friend-approval}.ts，接入 index、host、social、friend-conversations、friend-tools 与相关测试。只在本人已登录、有可联系好友的顶层好友模式直接输入时检查目录。原生确认后把摘要以 spark-dsh-summaries 来源随原会话保存，跳过不读取，取消、注销、权限变化中断。主人发给好友的消息另行预览。中英文 README、技术栈与 Decision 017 同步。
- d2-impl-*：构建、类型、定向 ESLint、diff、浏览器 3/3、权限与取消 1/1 通过。验证只聊天、权限变化、重开工作台不重复读取等。
- 协调者 d2-dual：两工作台各放入独立合成桌面日志；选择带入前本机模型调用为 0。发问、工具返回及继续三次请求各有 8 个标记，不含旧摘要/失败摘要/原文；后来新增的测试摘要未补读。标题、对方模型、团队状态和中转历史均无这些标记，双方测试桌面哈希不变。收件方只见确认后的问题，使用自身模型及偏好、工具 0。仅验证受控数据，不保证任意模型不会复述摘要里的信息。
