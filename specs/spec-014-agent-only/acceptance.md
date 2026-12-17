# Acceptance · 好友只聊 Agent

## Result
PASS

## Spec Coverage
A1/A2、B1/B2、C1/C2、D 和补充 E 分别通过独立验收。以下保留问题发现和修复记录。

## Validation
- Risk Level: S3，涉及消息契约及来源隔离。排版、说明各自按局部范围验收。
- Evidence Reviewed / Checks Performed: 中转和工作台定向检查、真实原生会话、受控模型、桌面交互、旧版本升级与未读隔离。交付包证据另见外部 ROUND014 记录。

## Issues
显式旧频道、单独更新 Web、无回复状态与短账号折行均已处理。

## Regression Risks
请先升级中转，再完整升级工作台。临时回环结果不代表线上部署或第三方模型表现。

## Required Rework
无未关闭项。

## A · 首次验收
- Result：FAIL。A2 通过，A1 仍存在显式旧频道被忽略的路径。
- Spec Coverage：协议问答、Agent 摘要、旧读进度与旧私信隔离符合。旧中转只取 Agent 分页和摘要。
- Validation：S3。独立审查原生宿主、工作台路由、A 的实现和测试差异、a-impl-* 日志。编译及定向补测通过，没有复跑已通过的检查。
- Issues / Regression Risks：原生宿主传递原始 req，工作台截断查询串。如果合法 JSON 请求的 URL 指定 channel=chat，history、read 或 send 会按 Agent 处理。代码路径判断，非越过授权，也不是把 text 转成 ask。
- Required Rework：对齐三个入口的显式频道校验，覆盖重复参数与副作用。见 rework.md。

## A1 · 返工复验
- Result：PASS。独立复验确认 A1 已解决，A2 未受到影响。
- Spec Coverage：已认证的三个工作台请求在分发前均校验显式频道，缺省或合法 agent 可用。无旧值、空值或重复混入值能改变 Agent 状态。
- Validation：局部 S1。复核 http.ts、studio-http.test.ts 和 a1-impl-query-{diff,native}；退出均为 0，定向 1/1。被拒绝后历史及待答为空，未读 1；合法已读后 0。
- Issues / Regression Risks / Required Rework：本阶段无待修复问题。

## B · 原生对话
- Result：PASS。
- Spec Coverage：B1/B2。原文及来源分离，账号附于匹配的运行中 Agent 和会话；不把输入当成本机主人 RPC。复核按关系、版本、工作区恢复的路径，撤权、取消、结果归属及工具策略未放宽。
- Validation：S3。独立审阅 responder、task-sessions、task-native 及相关调用链和 b-impl-{host,native,diff}。编译及差异检查通过，原生测试 2/2，多轮、读写、越界拒绝及取消均有覆盖。
- Issues / Regression Risks / Required Rework：无返工。非默认插件如独占系统提示词，可能抑制模型可见的账号描述；可信来源和授权不依赖该段文字。同名与旧库另验。

## C · 首次验收
- Result：FAIL。
- Spec Coverage：同版本的单入口、身份、草稿、滚动、回复关联、暂停/重试、分享与好友模式符合。旧测试的私信和切换频道断言废止，重要路径保留。
- Validation：S3。独立检查 web/src、tests/e2e、类型、浏览器 41 个场景和升级、交错发言/几何记录与明暗截图。
- Issues / Regression Risks：新 Web 单独搭配旧工作台和旧中转时，混合快照和默认历史可能把私信展示为 Agent 答复、误推进已读。该组合在首次升级测试外；另有已撤权的问题仍标为「等待回复」。
- Required Rework：在 Web 边界拒绝不兼容来源或只使用可证明为 Agent 的独立数据。无答案时使用中性状态，覆盖旧宿主与撤权场景。

## C · 兼容与未收回复复验
- Result：FAIL。两项原问题通过，C1 的可见身份仍有排版问题。
- Spec Coverage：混合快照和历史已隔离，已读限定 agent。旧宿主换 Web 后未读均为 1，未查历史或写入已读。撤权后无错误的等待提示，草稿不重投。
- Validation：S3。独立检查 c1-impl-* 定向 5/5、dual-before、dual-fixed、chat-matrix、incoming-author 和前后截图。
- Issues / Regression Risks：friends.css 的作者标签 max-width 在内容宽度上固定减去 5rem，无按钮或短引用时压缩姓名。1330px 窗口内单字消息回复前 @beta 宽 0、高 95.94px，回复后「我的 Agent」高 38.38px。身份数据本身正确。
- Required Rework：仅调整元信息行与作者宽度，复用极短问句验证。

## C1 · 极短消息复验
- Result：PASS，C1/C2 已关闭。
- Spec Coverage：元信息使用可用宽度，仅在相邻有状态或引用按钮时预留空间，保留对齐、换行和引用。
- Validation：S0。独立核对 CSS、History 结构、日志与截图。1330×800 复现由 5 行变为单行，回复前后 @beta 与「我的 Agent」均可读，查看回复和原文引用可见。incoming-author 退出 1，修复后 author-fixed 退出 0。
- Issues / Regression Risks / Required Rework：无返工。长账号窄窗仅就此 CSS 局部改动审阅样式。

## D · 指南
- Result：PASS。
- Spec Coverage：双语 README 与真实入口、四类发言人、单向授权以及升级顺序一致；API 说明与 ask/reply、授权版本、原标识查收、Agent 历史及已读契约一致。
- Validation：S0。独立阅读三份文档和相关实现、d-impl-diff 日志（退出 0）。未单独执行示例。
- Issues / Regression Risks / Required Rework：无待返工项。

## E · 精简好友消息
- Result：PASS。
- Spec Coverage：移除灰色引用、引号、箭头、查看原文和回复按钮、弹窗及专属查询。正文、发言身份、时间、未收到回复提示、按 replyTo 和方向匹配及队列详情保留。
- Validation：S2。独立核对本轮差异、源码、双语说明及 e-impl-* 记录，扩展构建和差异检查通过，定向浏览器场景 4/4，覆盖同页、跨页、乱序、队列、草稿、滚动和已读。
- Issues / Regression Risks / Required Rework：无返工。限本机隔离浏览器与合成账号，不代表线上环境。

## F · 桌面输入框 · PASS
- Spec Coverage：输入区、底栏和圆形发送键对齐主会话，仍只操作指定好友的 Agent。未改个人会话、授权和草稿逻辑。
- Validation：S2。独立审阅本轮增量、源码、定向用例及隔离 Chromium 截图。6/6 通过。终版桌面卡片高 108px，行高 24px，文字左上间距 14/16px，发送键 32px，焦点阴影一致；五行增高至 196px。键盘和按钮均可发送，无引用条。深色小窗口长账号和 22 行草稿不遮挡操作。
- Issues / Regression Risks / Required Rework：无返工。深色窄栏和定向用例在最后一行圆角修正前完成，终版以桌面截图和收发实测确认。限合成账号、本机回环中转与受控模型。

## G · 收件人提示 · PASS
独立审阅本轮差异、截图和已有结果（S1）。输入框内无重复收件人或空占位，授权变化仍阻止发送并保留草稿。定向用例 1/1，仅目标好友收到消息。无返工项。

## H · 权限提示 · PASS
S1，独立审阅通过。MessageDraft 静态渲染显示「何知夏未开启权限」；姓名与账号或 @账号 相同时显示「对方未开启权限」。未授权仍禁用发送并保留复制说明，等待同步、需升级、已授权状态不变。同步现有 5 处断言，未跑整套浏览器测试或构建。
