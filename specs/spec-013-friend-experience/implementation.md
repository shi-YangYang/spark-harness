# Implementation · 013

## 走查 · 5bd01ce
双桌面账号、真实中转与原生工作台，受控模型延迟 3.35 秒，执行临时工作区读文件。baseline：普通私信存 1 条、模型调用 0；授权单向；从列表到 Agent 聊天 2 次点击；无请求引导或选人器；个人模式发 2 次消息、4 次模型调用才拿到结果。首次脚本误用「新会话」可见文案，改用「新建会话」原生按钮名后完成。详见 round013/baseline 和 screens/before。

## A · 通讯录直达
实施 implement_013_entry，S2。Contacts、Friends、friends.css、inbox.spec：同一好友两枚原生按钮分别打开本人或 Agent，未读按频道展示，任务队列归 Agent，旧中转只有总数时不拆算。方向键不读消息，点击后焦点到可用输入框、否则到对应频道，返回恢复目标。无授权或服务端变更。
- a-impl-build1 与 a-impl-e2e1（8/8）。首版 a-flow1 发现悬停时白字浅底，徽标挤压造成行高跳变。改用原生选中态、徽标独立定位并按整列切换身份排布。
- a-impl-build2、a-impl-badges2（2/2）、a-flow2、a-state2 均 exit 0。8 位好友含同名、两个频道同时未读；960–1440 宽、深浅色实拍，按钮不重叠。已读前后行高在 1376 下均 64px，1136 下均 82px，选中悬停文字对比实测 9.59 和 16.24。仅桌面受影响范围，未跑全套。

## B0 · 相识
实施 implement_013_meet，S2。Contacts、friends.css、inbox.spec：空页与「我的账号」共用本人账号复制控件，只有点击才通过原生 writeClipboard 写入 @账号；拒绝后可手动选择。空页只保留一处居中添加。申请同意回执绑定首次观测到的关系 ID，主动点「发消息」才进普通会话；按钮不自动获焦，不触发任务或转移权限。
- b0-impl-diff-initial、b0-impl-build-first-contact、b0-impl-e2e-first-contact 2/2、b0-real-onboarding 皆 exit 0。32 位账号、复制成功与拒绝、同名与删除重加、键盘、未读；剪贴板使用替身，未读写系统剪贴板。桌面注册到两个好友建立期间，0 条消息、0 份授权、0 次推理。实拍 screens/b0。

## B1 · 第一次交办
实施 implement_013_first_task，S2。FriendChat、Friends、History、drafts、friends.css、inbox.spec：可见的「聊天设置」与双向说明。未授权只准备普通私信，有草稿可去聊天，不覆盖原文；已授权首次交办提供可修改的示例。草稿层 prepare 只填空白目标，继续使用原生输入与既有单开关、授权版本校验。未改协议及授权机制。
- b1-first-contact：真实桌面双账号从保留本人草稿、准备询问到主动开关、编辑示例、收到答案及撤权，服务器仅一条私信、任务问答两条，发送工作台模型调用 0，接收方 1，撤权后任务草稿仍在。实拍 screens/b1。
- 首次实拍后将第二个示例改为「准备会议」，强调反向授权。b1-impl-build-examples、b1-impl-changes、b1-impl-e2e-starters（7/7）通过，覆盖离线、旧中转、草稿、双向授权与已读。

## C0 · 识别个人会话当前的好友
实施 implement_013_recipient（S3）。`friendConversations.friendRecipient` 复用实际派发的身份和关系判断，经本机受保护的 `POST /spark/friendRecipient` 返回未选、已绑定（只给 friendshipId）或关系不可用。不改变派发、授权、数据库或远端协议；绑定不代表可交办。输入严格为 sessionId，使用现有登录和离线约束。
- c0-impl-host-build、c0-impl-changes、c0-impl-projection 均 0，定向测试 3/3。覆盖字段、来源、身份、来信、不可用和只读。
- c0-live-thread 双账号原生会话：一次任务后查询不增加模型调用，未读仍为 1；撤权仍识别原关系，删除和重加均不可用，旧线程不变。此次只提供本机读取，界面在 C1 接入。

## C1 · 原生好友模式选人
实施 implement_013_pick，S2。FriendDock 只参与主面板打开的个人好友模式，在原生输入旁选好友、按昵称或 @账号过滤；未授权可去其 Agent 页。friendAddressSpan 通过带版本的原生范围编辑保护正文、富引用和附件。收件人只读投影在发送结束后刷新；授权和当前关系从好友快照读取。主动“查看 Agent 聊天”才切换，普通未读不受影响。
- c1-impl-ts 首次发现 3 个类型错误（Element.focus、两个未明确标注的回调参数），修正后 c1-impl-ts2 通过。c1-impl-build1、c1-impl-span（2/2）、c1-impl-e2e1（1/1）通过：登录、错误重试、切模式与迟到返回、歧义草稿和授权变化。
- c1-picker、c1-existing：Chromium 主工作台实操作，两个同名联系人和一个未授权联系人。键盘选对目标，敲字查询增量 0，发送前模型调用 0。一次实际任务只送达所选账号、个人模型两步；未读从人 1 / Agent 1 到人 1 / Agent 0，撤权后看原历史不恢复授权。另在深色下保留真实临时文件附件和正文，切换草稿账号无误发。

- 在审阅中发现昵称若为“一”，可能无端阻挡“帮我问一下…”等草稿。最终只保护称呼位置及显式多目标，c1-impl-span2（3/3）与 c1-impl-build2 通过；c1-impl-changes 已收录新增文件。

### C1 定向返工
rework_013_pick（局部 S1）。根因是手写称呼保护一次剥离所有引导词，把“和风”误作连接词。改为逐词先判断完整候选名，避免拆开“一下”等词；不改宿主解析。c1-rework-span 4/4，覆盖“请和风”“请和风和小李”“@beta 和和风”“请麻烦精”和普通短昵称。协调者生成 c1-rework-web 阶段包用于持续桌面任务。未重复无关检查。

## C2 · 从好友区请自己的 Agent 帮忙
实施 implement_013_handoff，S3（客户端插件装配）。新增 friend-handoff：使用工作台固有工作区导航与草稿初始化，沿用当前/最近工作区，换人绑定源工作区，只准备 @账号。异步切换前核验账号、关系、授权、工作区及会话。复用草稿时提示保留，不拼接。联系人区域直发与“让我的 Agent 帮忙”分开。已有会话“换一位”复用选人器，不改变原会话和默认模式。清单只显式声明已锁定的 UI Workspace 0.3.0-rc.1。
- c2-impl-types-1 报推断元素为 unknown，显式标明现有类型后 c2-impl-types-2 通过。c2-impl-web-1、c2-impl-package-1、c2-impl-revoke-1（1/1）均通过：撤权后不阻塞历史与换人，候选人变为不可交办时不误发。
- c2-handoff：同名好友切换，两段独立会话各交办一次，工具拒绝 0，个人侧共 4 步模型；旧对话内容、普通及直接任务草稿未混入请求，默认标准模式不变。c2-existing：已有 @coco 草稿和文件时从 @beta 请求协作，正文和文件保留并明确未填入 @beta，模型与发送均 0。

- C2 瞬时失败允许原处重试，不能把过期的当前会话当成空白会话复用；c2-impl-stale-1（1/1）、c2-impl-types-3、c2-impl-web-2、c2-impl-diff-1 通过。未声称多工作区并发、真实账号或网络实测。

## C3 · 先写任务后登录
实施 implement_013_login，S2。原来个人模式通过 open() 进入好友页面登录，登录后找不到原问题。SignInDialog 复用同一套表单和已有身份状态，在 FriendDock 的当前会话完成登录或注册，不再切换面板。取消回触发按钮，成功优先回当前可用编辑器，不改变认证逻辑。
- c3-impl-changes-1、c3-impl-web-1、c3-impl-signin-1（1/1）通过：取消清空密码，注册保留草稿、附件与焦点，原好友页关闭和重新打开可用。
- 对比 c1-auth-study 与 c3-auth-owner：相同已注册用户、有好友和一条普通未读，原生问题与选人入口从不可见变可见，主动点击仅填入对应账号，普通未读仍为 1，自动发送与模型调用均 0。

## D1 · 同步查收
实施 implement_013_reply，S3。friendConversations.ask 不再固定等 2.2 秒。Social.waitForReplyHint 在本次登录内按关系、双方、问题 id、消息类型匹配快照信号，立即或最迟 7 秒后查一次原 clientId，查询限 1 秒。结果不来自预览，id 不符或授权失效不会带入结果。完成/取消清理等待，原有消息、授权和回执保留。不新增中转接口、重发或模型轮次。
- d1-impl-build-1、d1-impl-social-1（15/15）、d1-impl-inbox-1（1/1）、d1-impl-changes-1 通过。涵盖通知合并、无频道兜底、取消、撤权、超时、错误 id、旧记录。退出测试用受控闸门确保确实在回复前变更授权。
- d1-response-time：同线程三次和两条无关消息，120ms / 4350ms / 11300ms 受控回复，工具结果分别约 142ms / 4385ms / 6986ms，answered / answered / pending；每条只按 clientId 查 1 次，普通未读不变。慢任务可在 Agent 聊天看到结果，未重发。时间从中转可观察到请求起算；不代表云端。
- d1-stop-recover：两个隔离的真实工作台，接收端已收到后，发送端点“停止生成”约 129ms 停止本次等待。已提交任务仍由接收方处理一次，没有后台查收；用户之后主动查收一次拿到原结果，Agent 聊天仍有 1 未读。

## D2 · 草稿下一步与迟到回复
实施 implement_013_hints，S2。friendDraftAddress 只在原生编辑中的单一明确 @ 前缀给下一步提示，不替代宿主收件人，保留歧义和冲突警告。已绑定后“查看 Agent 聊天”只显示这段关系的 Agent 频道未读，实际数量对辅助技术可见，不把未读当作下发成功。
- d2-impl-changes-1、web-1、types-1、hint-1（1/1）与 inbox-1（2/2）通过，限定草稿、撤权、未读隔离和选人。
- d2-story：当前好友普通/Agent 未读 1/0 → 1/1 → 1/2，焦点未移、按钮宽 111px 不跳动，960 宽深色撤权时仍可查看；主动打开才到 1/0，另一位始终 0/1。推送引发绑定查询 0。未使用真实读屏器。

## D3 · 明白正在做什么
实施 implement_013_progress，S3（已锁定的 UI Tool 0.3.0-rc.1 声明为客户端直接依赖）。仅在三个好友工具的公开 tool.call.toolview 插槽内使用原生 DisclosureRow、useDisclosure 与 InspectButton。区分准备、联系、等待、收到回复、未知、未受理、撤权、中止和失败；不让正文冒充状态，保留原参数、原结果和轨迹，不改工具运行或宿主汇总。
- 对照 d1-progress-study / d3-roles：同一模拟场景从“工具调用 · ask_friend_agent · beta”变为“正在联系 @beta 的 Agent”。查看好友、向指定账号交办和主动查收三次操作只投递一条任务，键盘展开与折叠，重开后深色窄桌面可回看。日志中的 inspectionAvailable 在折叠后取值。
- d3-impl-denied-1：深色未获授权、长文本及键盘滚动；展开后 Tab 选中检查轨迹，回车实际进入轨迹页，投递 0，检查未增加模型调用。d3-impl-progress-1 四项状态测试、类型、清单与 Web 构建通过。

## E1 · 桌面工作台
实施 implement_013_shell，S2。限定原生插槽，保留宿主字号、折叠侧栏、预览标签与自定义文案。中英文出厂首页换为具体问题，导航、模式、输入、当前项和 API/运行检查快捷操作有共同的明暗语义色与层次。其他语言不替换。
- e1-impl-build-1/2、限定类型、diff、shortcuts-1、locale-1、ink-1、rail-2。未配置使用隔离状态替身；展开与收起只出现一个可见配置入口，键盘可用，原草稿保留。浅色发送对比 5.49:1。rail-1 直接比较 color-mix 与解析值不成立，改为实际 RGBA 检查，日文、明暗、收起居中通过。
- e1-study-probe-desktop-shell、e1-study-design-workspace：1060–1512 桌面空闲和运行、普通问题、选好友只填草稿、明暗和强制色。没有横向溢出，选人器与输入区外宽一致。原有“选择好友 Agent”文字估计浅 3.64、深 4.12，E3 调整。

## E2a · 通讯录
实施 implement_013_directory，S2。目录样式由 friend-directory.css 独立负责，仍由 plugin.tsx 与已有样式一起载入；头像在 friends.css 共用。当前整行与所属 Agent 动作分层，原生按钮不重复着色。搜索和未读宽度稳定，首访与未选择状态有相同的图标和标题语法。
- e2a-ui-inbox-tour 与 entry-states：8 位好友含同名、长尾号与两边未读，960–1440 桌面无横向溢出和碰撞。只打开 Agent 后人际未读保留，角标消失前后行高与按钮横坐标一致；选中对白字 5.49。
- e2a-impl-build-1/2、web-types-1、changes-1。directory-1 的极端计数使用模拟，键盘、强制色和已读走查，末尾按下对比 4.22 未通过。降低悬停优先级并加强二级文字，directory-2 浅色按下/选中悬停最低 4.91/4.80，深色 6.06/6.92，模型调用 0。

## E2b · 对话与交办
实施 implement_013_chat，S2。FriendChat 与 friends.css：原生箭头发送保留按钮名、忙碌和禁用态；桌面用实蓝/中性色区分两侧，按发言侧收小同组内圆角。更新频道、引用、例子与未就绪提示。重新开通时同时说明收件人和旧草稿不可发送。
- e2b-reading-baseline / e2b-ui-probe-reading：三种桌面窗口尺寸、四种场景，自己的消息与主发送对比 5.49；“让我的 Agent 帮忙”浅色从 4.23 到 6.76、深色从 5.99 到 7.35。6 条含长串、两组相邻消息、键盘、原任务查看和两份草稿无横向溢出。e2b-ui-first-task 双端授权、询问、例子和撤权后保留草稿通过。
- e2b-impl-build-1/2、web-types-1、changes-1/2、renewed-1：1120×645 深色长账号与过期提示同属输入区描述，重新授权后直接 Enter 无投递，编辑后才重新启用。

## E1-R · 深色主操作
新实施 implement_013_contrast，S2。输入底 #232a32，深色主操作 #1874dc，悬停 #226ef2（先前建议的 #1873da 与登录底面仅 2.99）。登录主操作复用相同颜色，保留原生光标及字号。appearance.spec.ts 按实际 SVG、按钮及所在表面检查，不改低对比门槛；保留偏好、系统主题、重载、清空口令、侧栏与焦点检查。
- e1r-impl-build-1、changes-1、appearance-1 通过 1/1。三种状态下深色白字/箭头最小 4.58、发送按钮边界最小 3.15、登录主操作边界最小 3.03。e1r-ui-probe-dark-action 实测 Agent 发送边界 3.15/3.16/3.16，入口文字 4.59，代办提示 7.91，移出松开后 0 投递、0 推理。

## E3a · 账号与申请
实施 implement_013_forms，S3（登录表单）。复制出的 @ + 32 位账号原本被 maxlength 截短且不符合模式。表单层共用 HandleInput、accountHandle、RelayAddress，完整验证一个可选 @、账号及外侧空白，小写标准账号才提交；不改服务端、凭据或权限。桌面登录与申请沿用原生控件，账号确认优先聚焦取消，退出失败时显示弹窗内反馈，取消回原动作。
- e3a-account-before / e3a-ui-probe-my-id：原 33 字符只保留 32、登录须改写；新界面可直接登录同一账号，多 @、过短、过长不通过。注册入口对比 4.23 → 6.76。e3a-ui-probe-forms、e3a-ui-onboarding：明暗、强制色、1040×493 矮窗错误、真实注册/添加/同意，入口焦点和凭据清空，无模型调用。
- e3a-impl-web-1、web-types-1、forms-1（4/4 含模拟退出失败与外观）、changes-2 通过。changes-1 由于 git diff --no-index 将存在差异视作 1 中止，区分后通过。

## E3b · 两个授权方向
实施 implement_013_settings，S2 仅 UI。身份下方只读“我能请对方的 Agent 做事吗？”，与授予对方完全访问的开关分开。状态与风险在操作前可见，删除单独确认，原任务和任务队列对齐视觉及键盘反馈。授权请求、版本和执行逻辑不变。
- e3b-ui-probe-directions：32 位账号四个方向组合、短窗失败和强制色，模拟 1 次失败后明确开关各 1 次，取消删除，0 条消息和模型调用。e3b-impl-queue-1 通过 1/1，original-1 在 1100×520 深色长文本滚动、焦点及草稿通过。
- 宿主 Tag 的同权重覆盖使“对方已允许”和“在线”浅色对比只有 2.09；“离线”1.96（e3b-impl-tones-1、tags-2）。仅在这两个弹窗提高标签文字优先级，tags-3 浅深成功 5.32/7.14、警告 5.11/7.07；离线为模拟。web-1/2/3、web-types-1 和 changes-1 通过。

## E3c · 选人
- 个人原生 FriendDock 和分享 Share 提取 FriendChoices，统一昵称 / @账号搜索、方向键、空结果和同名识别。能力由调用处提供：个人未开通可去看说明，分享禁选，不能通过复用越过权限或直接发送。取消替换时还在搜索结果。选择 / 改选按钮可见名和无障碍名一致。
- S2：e3c-impl-web-1、web-types-1、changes-1、choices-1（inbox 定向 5/5）通过。e3c-ui-probe-share-readable：1192×680、12 人弹框从 632 到 543px，同名按账号区分、键盘点选、原草稿保护、只带所选答复，自动发出 0 条。e3c-ui-probe-picker-ink：与工作区、输入框左缘偏差 0px，间距 8px，浅深对比 5.98 / 7.57，换人后保留正文、0 条消息、0 次模型。实拍含强制色；未验真实读屏器。

## E3d · 从分享回到原答复
- Share 原先用空参数 choose 跳到通讯录。现在与个人好友模式共用 SignInDialog，在当前答复上按团队状态恢复选人；取消不保留密码，错误可重试。补足冲突对话框焦点环的下沿。没有改登录协议、草稿和发送行为。
- S2：e3d-impl-web-1、web-types-1、changes-1、share-1（定向 2/2）通过。e3d-login 在 e3c-share-login-before 现场基础上加入带输入取消和键盘焦点：成功后原答复与选人均可见，搜索框获焦、私信未读仍为 1、无自动发送、生成答复后无新模型调用。e3d-conflict 复拍：取消按钮键盘焦点可见，滚动区底端余 4px，焦点环外延 4px。

## E4 · 谁在办、用量算哪边
- src/studio/task-sessions.ts 新建受托会话的默认标题改成“本机任务 · 来自 @账号”，老会话不重命名。Usage.tsx 的两种视图按实际会话标记解释归属，usage.css 接入 brand.css 既有色板；未改统计、历史、授权、模型或导出。
- S2：e4-impl-{changes,host,web,web-types}-1 和 e4-impl-usage-1 通过。定向 1/1 含日期、明细、CSV、空态及重启。e4-ui-probe-whose-usage：近 7 天明暗对比由 3.64/4.12 到 5.44/5.82，两档桌面无横向溢出或控件裁切；个人、好友任务、普通聊天实测各 1、1、0 次请求。e4-ui-probe-local-or-friend：本机追问后仍是原来的两条 Agent 消息，好友任务 2、个人 0。仅隔离环境。
