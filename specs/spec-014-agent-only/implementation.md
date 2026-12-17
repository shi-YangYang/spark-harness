# Implementation Report · Agent 唯一会话

## 基线
dev 08bce3a，初始工作区和暂存区干净。临时中转、本机原生桌面、两个同名合成好友、回环模型。baseline-direct：两个入口，普通发送 HTTP 200、SDK 接受，三轮原生输入均有任务前缀；同一好友追问、不同好友隔离、默认拒绝与撤权有效。证据位于外部 round014。

## A · 消息协议与数据
src/shared/{team,studio}、src/relay/{contacts,messages,index}、src/studio/{routes,social} 及 tests/{relay,social,studio-http}.test.ts。原先默认读写混合私信和问答；现只接受显式的 Agent 问答，工作台发送 ask，reply 仍须关联。查询在分页、未读和排序前限定 Agent，兼容旧表及已读下界，不迁移旧内容。SDK 使用 channels.agent，公开 friend.last/unread，拒绝无法区分频道的旧响应。保留原授权代次和撤权校验。

S3：a-impl-host 通过，a-impl-protocol 初次 73/74；旧夹具从私信改为只读一方时不再刷新另一方快照，改为双方分别同步，a-impl-legacy 定向 1/1 通过。A 阶段差异检查通过。原生会话和 Web 旧调用在 B/C 收口。未提交或部署。

## A1 · 显式频道返工
src/studio/http.ts 保留原鉴权与 JSON 解析，在 send、history、read 分发前逐项拒绝 URL 上非 agent 的 channel，复用 agentOnly()，不涉及其他方法。tests/studio-http.test.ts 覆盖单个、双顺序混入、空值、无频道、合法 agent 及副作用。S1：a1-impl-query-diff 和 a1-impl-query-native 退出 0，定向 1/1。使用源码原生宿主、合成账号及回环服务。

## B · 原生对话
src/studio/responder.ts 直接把 request.text 交给原生 user message。source 继续记录 spark-friend、relay、认证账号及消息 ID。单独的 system section 只对匹配的运行中 Agent、会话及未取消的本次请求提供发言账号，结束或失败清理；不根据正文或昵称识别用户。task-sessions.ts 只给新建会话使用「我的 Agent · @账号」标题。未变更本机策略、授权、恢复或工具权限。

S3：b-impl-{host,native,diff} 退出 0。tests/task-native.test.ts 定向 2/2，覆盖保留空白及换行的冒称正文、真实账号、追问、工具读写与权限边界。未测试非默认插件整体接管系统提示词的配置。跨版本和同名场景由协调者验证。

## 旧库和双向对话走查
协调者使用桌面构建 c-impl-web 和已编译的 A/B，数据均来自本次临时目录和回环模型。

- upgrade-current：逐文件比对归档版本 src 与 web/src 共 94 份源码。旧端实际写入一组问答和一条私信。新 SDK 读旧中转只得到该组问答。复用同一临时库和工作台重启新版，沿用原好友与授权，旧版再次发私信收到 400。旧私信原行保留且不进模型；原话题接续，重新授权后上下文隔离，另开的本机对话不含好友身份与内容。
- 两台原生工作台刻意让第二句先得到答复，实际顺序为两问、两答、追问和答复。两端发言身份、关联和查看回复正确，双方上下文不交叉。bilateral / cross-geometry 均在行为断言后因额外的布局判定退出 1。复用实测几何数据比对样式：两个控件的可见外伸均为预设的 6px 负边距。layout-measured 通过，1376 和 1200 两个桌面窗口无整页横向滚动，截图未见控件裁切。

## C · 桌面
web/src 的通讯录、对话、消息、草稿、好友模式和分享等入口及样式只保留单一会话，移除私信通道和请求模板。按认证账号区分双方发言与两侧 Agent。点联系人直接打字，保留原文、回复关联、队列及停止/重发、授权版本、撤权和草稿保护。首次全项目类型检查遇到宿主和浏览器对 Context.sessions 的不同声明；现在 Web 插件入口显式采用官方 ISessions，其他入口按需取服务，不影响依赖和运行时。

S3：c-impl-web、c-impl-types-client、c-impl-diff 通过。tests/e2e/{team-fixture.ts,workspace.spec.ts,inbox.spec.ts} 迁移至单一对话。c-impl-workspace 1/3，调整夹具对 DSH 自动时间提醒的识别，精确匹配原文，c-impl-workspace-input 2/2；c-impl-inbox 37/38，按设置弹窗遮挡而不卸载的实际语义检查未读和滚动位置，c-impl-inbox-reading 1/1。共 41 个相关桌面场景，未跑无关全量套件。

## C1/C2 · 旧宿主兼容及状态返工
web/src/{team,Friends,History} 与 tests/e2e/{inbox,workspace}。Web 不发布不兼容的好友快照；提示升级，保留本机设置、连接和后续恢复。所有历史和已读显式使用 agent，拒绝出现旧私信的混合历史。未回复一律只说明「未收到回复」，不推断是否还在执行。

S3：c1-impl-{web,types,diff,inbox} 通过，定向 5/5。协调者将旧中转、旧工作台分别配上返工前后的 Web，dual-before 复现了私信预览、历史和误清已读，dual-fixed 只提示升级，两个通道未读都保留为 1，浏览器未发历史和已读请求。chat-matrix 复核双向交错、未收到回复状态及真实控件边界通过，两个桌面窗口均无裁切。

另在收到极短问题时发现人名布局问题。incoming-author 实测 1330px 窗口：回复前 @beta 被排成 5 行，宽度为 0；收到单字问句的回复标签也折行。待验收定位。

## C1 · 极短消息身份排版
仅 web/src/friends.css：元信息行使用可用宽度，无相邻按钮时不预扣操作空间，保留双方的对齐和长账号折行。S0：c2-impl-diff 通过。协调者用 c2-web 生成浏览器扩展并定点复现上次失败的来信。author-fixed 退出 0：回复前后 @beta 均宽 36.875px，「我的 Agent」宽 80.94px，均单行高约 19.19px。

## D · 用法与接口说明
README.md、README.zh-CN.md、docs/api.md 更新为点好友直接对话，说明发言身份、问答关联、单向权限、委托入口、旧数据、升级与存储边界。示例使用同一 TeamClient 和授权版本，保留原引用查收。S0：d-impl-diff 通过，未单独运行文档示例。

## E · 基线
以此前未提交的 304 份源码为基线。两组双向问答在桌面产生两条引用、两个「查看回复」和四个对话框入口，第一条提问显示两次。

## E · 精简好友消息
History.Entry 去掉引用、查看按钮和关联弹窗；History 只按 replyTo 及双方方向判断是否已回答。MessageParts 和 PendingQuestions 保留队列详情，去掉专属历史查询。同步清理样式、工具提示及双语用法。未改接口、授权或消息存储。

S2：e-impl-diff、e-impl-web、e-impl-inbox 均通过。既有场景迁移后定向 4/4，覆盖队列、乱序、同页键盘导航、跨页加载和草稿/已读。仅使用临时账号和隔离浏览器。

## F · 主聊天与好友输入框基线
1376 × 856 桌面，主聊天卡片高 108px，文字距左上 14/16px，行高 24px，32px 发送键在独立底栏。好友框高 84px，收件人行在输入区上方，文字距左上 16/47px，行高 22px，36px 发送键与文字并排。两者均已使用同一焦点阴影。

## F · 输入框调整
FriendChat.MessageDraft 和 friends.css 使用同一组原生 InlineEditor、Button 与 StateDot，桌面通过 Grid 将整行输入放在工具栏之上，右下角改为与主会话同尺寸的向上箭头。保留现有键盘顺序、草稿、收件人和授权判断。窄屏沿用同行布局；不挂载个人会话的模型、文件和命令。

S2：f-impl-diff、f-impl-web 和 f-impl-inbox 均通过。定向浏览器用例 6/6，覆盖同名账号、委托、授权、草稿及输入法、键盘、缩放和滚动。narrow：1040 × 540 深色窗口、32 字符账号与 22 行草稿，文字可滚动，账号、帮助与发送键未重叠，未误发送。

桌面预览发现全局超椭圆令圆形按钮略方，按原生按钮补充 corner-shape: round。f-impl-round-diff 仅此一行，f-composer-web 生成最终扩展。初次对照两次停在个人工作区选择器，测试改为等待参照框可编辑再输入。baseline / modified 用相同脚本与输入：卡片 84 → 108px，行高 22 → 24px，发送键 36 → 32px 移到底栏。终版测量与主聊天一致，Enter、Shift+Enter 和点击发送均符合预期。

## G · 删除收件人提示
MessageDraft 只在受限或授权变化时渲染状态和对应的 aria-describedby。身份保留在聊天顶部，委托和发送逻辑不变。同名好友分享用例改查顶部账号及输入框不重复显示账号，仍确认只有正确好友收到消息。S1：g-diff、g-extension、g-inbox（1/1）通过。空白、输入中和旧授权草稿中的重复提示均从 1 处降至 0 处。
