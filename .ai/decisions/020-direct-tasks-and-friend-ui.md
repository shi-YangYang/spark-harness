# 直接交办与好友界面
## Context
用户进一步明确：“开启好友 Agent 聊天”就是授予该好友完全访问，不再逐条核对确认。现有暖色大面积覆盖缺少原版 DeepSeek Harness 的质感，要求调研成熟通讯产品并重新设计。取代 Decision 019 中额外的逐次确认、017 中发送核对及 004 中的全局暖色覆盖。

## Decision
- 由收件人主动操作单个开关，即刻单向授权或撤销，不再弹出第二个确认框。默认关闭，操作前就地说明对象、工作区、模型成本和影响。普通聊天仍只在服务器保存、同步，不进入任务。
- 发件人在 Agent 聊天发送，或本人在好友模式交办，不再弹发送核对。收件人授权的 Spark 使用自己的标准会话、工作区、上下文和可用工具执行，不再有 Spark 专门为好友增加的逐工具审批。授权仅适用于已绑定的身份、关系、设备、工作区和版本。保留停止和撤权；不让旧提问授权获得新能力，不冒充本机主人或代批宿主拒绝的行为，不增加远程命令、文件或工具 RPC。
- 原生工具策略仍由宿主负责。需要额外授权而当前不可用的能力不授予；不得偷偷勾选放行。本机 DSH 摘要是独立个人隐私偏好，移出发送流程，当前登录的本人可选择让新好友模式会话带入，默认关闭。不会因好友授权自动读取。删除好友是独立破坏性操作。
- 恢复原生中性层次和深浅主题；保留 Spark 标识，品牌色不再充满大面积底板。宽屏以可保留选择的会话列表和内容双栏为主，窄屏逐级导航。常用沟通优先，申请、添加和账户按需出现。频道和未读状态独立，明确区分发给本人或 Agent。不得因默认选中、组件切换、后台标签或被遮挡而误读消息。

## Design references
- [DeepSeek Harness · UI Theme](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-theme/README.md)：用上游锁定版本的语义令牌、焦点、字体与层级，不再给背景、文字和控件叠加整套暖色。
- [腾讯云 IM · 会话预览](https://cloud.tencent.com/document/product/269/111489)：昵称、最近消息、时间和未读计数各自有位置，不能把最新活动当成整段会话的已读状态。
- [Slack · Direct messages](https://slack.com/help/articles/212281468-Understand-direct-messages)：以查找和进入会话为主，管理入口不占据正文。
- [Microsoft Teams · Chat list](https://support.microsoft.com/en-us/teams/personal/chat/new-chat-experience-teams-personal)：按最近活动检索、支持未读筛选，不要求用户先经过通讯录管理页。
- [Apple HIG · Split views](https://developer.apple.com/design/human-interface-guidelines/split-views)：宽屏保持选择、窄屏单列，按可用空间决定布局。
- [Fluent 2 · Color](https://fluent2.microsoft.design/color/)：中性表面建立层次，强调色留给主要操作和有意义的选中状态。
- [腾讯云 IM · 消息列表](https://cloud.tencent.com/document/product/269/121066)：把时间分隔和连续消息归组分开处理。采用五分钟同人归组，跨日显示日期，单条仍可查准确时间。
- [Apple HIG · 分段控件](https://developer.apple.com/design/human-interface-guidelines/segmented-controls)：两段只切换当前会话目标，不混入打开管理页的动作。
- [Fluent 2 · 徽标](https://fluent2.microsoft.design/components/web/react/core/badge/usage)：未读数字靠近对应对象，限制视觉宽度，同时保留精确的无障碍描述。
- [Apple 信息 · 时间戳](https://support.apple.com/zh-cn/guide/iphone/iph82fb73ba3/ios)：将精确时间留给主动查询。Web 不依赖鼠标悬停或私有手势，触屏和键盘都能查看。
- [Fluent 2 · Dialog](https://fluent2.microsoft.design/components/web/react/core/dialog/usage)、[Switch](https://fluent2.microsoft.design/components/web/react/core/switch/usage)：每个窗口聚焦一个任务。开关标签紧邻操作，改变即保存，明确交代当前状态。
- [web.dev · 登录表单](https://web.dev/articles/sign-in-form-best-practices)：登录和注册有各自清楚的提交动作，保留密码管理器可识别的字段和焦点顺序，短屏能滚动完成。

## Consequences
只有可信好友应获得授权。任务可能实际改变工作区、消耗收件人模型额度，并把结果里的资料返回给对方。撤权不回滚已发生的操作。无另一个“自动答复”开关，无逐条同意的替代通道。
