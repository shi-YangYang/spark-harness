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
