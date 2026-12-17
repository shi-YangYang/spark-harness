# Acceptance · 011

## A · FAIL
- Spec Coverage：账号保留、敏感项重置、申请账号与触控高度合格；320×568 通讯录昵称叠到时间。
- Validation：独立验收，S2；对照 diff、Web 构建、双端测试 1/1、a-screen.stdout、screens/a1-compare.png，未重跑。
- Issues / Regression Risks：.spark-identity 横排换行规则在纵排仍生效，两个 .spark-grow 各横溢 54px，页面本身无横滚。
- Required Rework：A1 限制昵称边界，保留完整账号；以窄屏有时间和状态的长条目验收。

## A1 · PASS
- Spec Coverage：登录切换保留账号、清空敏感字段；申请和通讯录长账号完整显示。原重叠已解决。
- Validation：新的独立验收者审阅 diff、双端用例、构建与 a1-bounds、a2-320。320、420、421、840、1366 均无内部横溢，间距最小 8px。
- Issues / Regression Risks / Required Rework：本轮无阻断。用户中途新增的登录窗口与拆分好友页另行实施。

## L · PASS
- Spec Coverage：原生登录窗口、关闭重开、切换和敏感项清空，错误和断线重试。
- Validation：S2 独立审阅构建、4/4 定向用例、l-phone 与 l-window 桌面、截图及宿主焦点规则，未重跑。
- Issues / Regression Risks：失败后焦点暂回 BODY，宿主 Tab 会收回；568×320 报错后底部按钮暂裁切 14px，滚动可达。均未阻断操作，留作表单短高优化依据。
- Required Rework：无。

## N1 · PASS
- Spec Coverage：默认只展示找人和聊天入口。申请分收发、添加、账号与退出确认均独立。
- Validation：S2，独立验收审阅 diff、定向 4/4、窗口边界和截图，未重复执行；320×568 首屏完整可见 0→5，管理操作不变更未读。
- Issues / Regression Risks / Required Rework：无阻断，N2 另验。

## N2 + B · PASS
- Spec Coverage：昵称与账号查找、同名核对、筛选返回、关系隔离和多行发送对齐。
- Validation：S2 独立验收审阅 diff、构建、5/5 定向结果与截图。320×568 保留 5 条完整联系人，单行/多行发送均为 57×40 且底边差 0。
- Issues / Regression Risks / Required Rework：本轮无阻断。极短高叠加提示的记录区高度随 C 处理。

## D · PASS
- Spec Coverage：统计、筛选和导出口径保留；零请求不再显示空图；有数据时窄屏可直接看到明细。
- Validation：S2 独立审阅 d-impl-build、2/2 定向用例、d-ui 和 d1-layout。
- Issues / Regression Risks / Required Rework：未发现阻断项，不重复运行。

## C · PASS
- Spec Coverage：后果确认、权限变化、待答翻页、原问题和极短视口已按计划覆盖。
- Validation：S2 独立审查 diff、8/8 定向结果和 c-ui、c-live 实测。三项警示完整可见；长题的操作按钮可达，392×260 记录区 38px，发送完整。
- Issues / Regression Risks / Required Rework：无阻断。短高为浏览器视口，不能等同于真机输入法。

## G · PASS
- Spec Coverage：完整账号区分、草稿替换、撤权、点击才发以及好友模式预览、批准、拒绝与查收。
- Validation：独立审阅代码、分享与好友模式各 3/3、g-mobile 和 g-ui，S2。320px 选人裁切从 26/136 降至 0。
- Issues / Regression Risks / Required Rework：无阻断。临时账号、隔离资料与受控模型，不代表真实账号或真实推理。

## E · PASS
- Spec Coverage：订阅与多地址编辑、清除确认、异常恢复和取消回焦。保留密钥与跨窗口保护。
- Validation：S2 独立审阅 diff、构建、3/3 定向用例和 e-screen。320、1440 长地址横溢均为 0；320×300 正文可滚、确认完整。
- Issues / Regression Risks / Required Rework：无阻断。隔离 Chromium、临时凭据与受控上游。

## F · PASS
- Spec Coverage：两个分区切换时显示完整起点；确认默认取消，保留草稿与冲突反馈。
- Validation：S2 独立审阅新组件、diff、构建和定向结果，复核 f-screen、f2-comparison。320×260 确认与检查操作可见。
- Issues / Regression Risks / Required Rework：无阻断。初跑 5/6，跨窗口冲突单项 3.8s 复验通过，首次 150s 超时原因未确定。

## L2 · PASS
- Spec Coverage：失败后焦点留在弹窗内，错误与操作可读可达，提交、切换、关闭和凭据清空逻辑未变。
- Validation：S1 只读审阅 SignIn.tsx、构建与 l-phone、l2-phone 对比，横屏按钮距底部 16px。
- Issues / Regression Risks / Required Rework：无阻断，无需返工。

## H1 · PASS
- Spec Coverage：待配置时收起侧栏可从输入区直达设置；展开与配置完成后不重复展示，草稿保留。
- Validation：S2 独立审阅变更、构建、h1-impl-ready 1/1、h1-sizes 与 h11-first。每个视口仅一个可点入口，取消回焦，模型零调用。
- Issues / Regression Risks / Required Rework：修正试验定位、模型就绪条件后无阻断。

## N3 · PASS
- Spec Coverage：申请独立滚动，处理后保留附近位置和非操作焦点，失败后可继续编辑；收发切换、关闭、撤回与未读符合预期。
- Validation：S2 独立审查 diff、构建、双端用例 1/1、n3-observe 和 n3-flow；320×260 仍有 104px 列表区域。操作前后另一好友未读均为 1。
- Issues / Regression Risks / Required Rework：无阻断，无需返工。

## H、H2 · PASS
- Spec Coverage：原生首页、模式、工作区、侧栏和设置导航按界面清单检查，使用说明与实际入口一致。
- Validation：只读审查 H 系列证据、7/7 定向用例、类型检查、17 个 TypeScript 文件 ESLint 结果和双语 README diff（文档 S0）。桌面与窄屏关闭菜单后保留草稿。
- Issues / Regression Risks / Required Rework：无阻断。自定义好友模式只有自身的简介和查看配置，没有上游内置模式专属的说明按钮。未创建真实任务或访问外部服务。

## I · PASS
- Spec Coverage：跨版本未读、草稿、撤权、重启与双窗口退出符合本轮标准。恢复提问权限未开启自动答复，私信无重复。
- Validation：S2 独立审阅 14,646 秒主长测、1,420 秒双窗口补验、同名好友流程、界面对照与交付方案。
- Issues / Regression Risks / Required Rework：主长测收起动画中点击超时，退出 1；定位、空态切换与停留补验分别通过，无阻断。最终归档、回滚与补丁重建基于清洁提交执行，在外部验证记录列出实际结果。
