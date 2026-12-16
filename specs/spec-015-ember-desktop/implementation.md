# Implementation Report

## Summary
用火焰标识衍生主操作色，浅色用焦橙配白字，深色用亮橙配深字。侧栏、阅读区和浮层以中性色区分。统一首页构图、列表与消息、登录、设置、API、运行检查和用量的字阶、间距与状态反馈。

## Files Changed
- web/src/brand.css：桌面语义变量、原生导航与编辑器、首页和弹窗。
- web/src/{friends,friend-directory,friend-forms,friend-dock}.css：好友页、登录、会话和停靠输入。
- web/src/{model-api,unregulated,usage}.css：设置面板、运行检查与用量。
- tests/e2e/appearance.spec.ts：验证实际前景、底色、焦点与三态对比度、偏好切换与持久化。

## Important Decisions
不改宿主交互和消息数据。首版走查发现模型菜单误用发送阴影，菜单与状态说明偏淡，焦点近似报错且背景内容干扰弹窗。终版将主按钮与菜单分开，焦点独立用琥珀色，只在支持且允许时轻微虚化弹窗背景。保留减少动态、强制色及系统主题。详见 Decision 023。

## Validation
- Risk Level: S2
- 终版限定范围 diff、Web 扩展构建和 appearance.spec.ts 均通过。主按钮普通、悬停、按下三态前景最低对比度浅色 4.72、深色 6.60；与相邻面最低分别为 4.72、5.26。
- 隔离 Chromium 的 21 个画面覆盖 1376×856 桌面与 1040×620 窄窗。明暗下登录、主会话及好友发送按钮绘制一致，好友输入区高度保持 108px。草稿保留，合成对话顺序 ask/reply/ask/reply，无页面错误。
- 补充走查模式菜单、委托选择、插件和自动化列表、添加与申请、键盘操作和强制色。未发生横向溢出，强制色聚焦轮廓为 2px。离线对比页可切换主题与拖动对照。
- 证据见 round018：baseline、modified、states-after、theme-impl-*-02、preview 及 screens/{before,after,states-after}。

## Known Limitations
隔离 Web 宿主使用合成账号和本地模型替身；未访问真实服务、启动用户本机 DSH 或做全量发布验证。

## Remaining Questions
无。

## 补充 D · 首页标题
中文 `hero.headline` 改为「探索星火」，通过会话静态词条 `hero.preview` 去掉标签文本。主标题旁的空标签不参与排版，删除原来为标签设置的三列网格与多余间距。沿用原生居中。S0：对照 BASELINE-019.tar 的增量只涉及 brandLocale.ts 和 brand.css 两处业务文件；未运行构建、测试或界面实测。
