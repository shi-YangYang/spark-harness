# 桌面好友协作：先选人，再说事

## Context
桌面双账号走查 5bd01ce：通讯录里看到任务仍得先进私信再换页；授权关闭时没有下一步；好友模式第一屏没有选人线索；3.35 秒的受控资料查询已经错过本轮查收，要再发一次消息。用户要更适合新手、更有质感的桌面体验，暂不开发手机端。

## Decision
- 保持 Decision 002、007、008、009、017、019、020 的原生工作台、同一内核、按关系隔离与交办语义。普通聊天、直接找对方 Agent、请自己的 Agent 联系对方，入口按意图区分。一级操作不进管理页。内容不因预览或悬停被已读；普通消息再像指令也不触发工具或授权。
- 点人仍找本人，旁边可直接找 Agent。没开通时能主动准备一条普通私信，不能替对方开，也不能冲掉草稿或直接发。对方通过自己的开关自主决定，完整披露单向访问、工作区、费用与不可回滚影响；没有二次确认。可交办时把例子放在首次使用处，选择只准备草稿。
- 个人「好友模式」允许通过原生插槽选择明确的 @账号。选择不是授权，昵称不是指令。始终需本人发送；一段会话一位好友，本地上下文、私信、凭据不能作为选人或转发内容。仅在一次受邀任务内有限地查收短时结果，不产生自动新回合、重发、跨会话读取或后台模型调用。长任务不冒充已执行。
- 以系统字体、层次、留白、细分隔、少量强调色和清晰选中态组织桌面。保留宿主深浅语义色和原生组件，避免整屏玻璃、宣传页、重复卡片或强制教程。不引入新框架、SDK、外部素材、服务或协议。
- 决策依据：[Apple HIG · Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars) 区分导航、列表和内容；[Materials](https://developer.apple.com/design/human-interface-guidelines/materials) 强调控件的层次与可读性；[Onboarding](https://developer.apple.com/design/human-interface-guidelines/onboarding) 就地教学；[Feedback](https://developer.apple.com/design/human-interface-guidelines/feedback/) 反馈贴近操作；[Mac 信息](https://support.apple.com/zh-hans/guide/messages/icht35827/mac) 可选联系人，不必记账号。

## Alternatives
不把普通聊天改成命令入口，不解析好友发来的特定文字为权限操作，不增加一套权限申请收件箱。不以更多模型轮询掩盖等待，也不为了省一步自动选择会话、自动上传摘要或绕开撤权。

## Consequences
发送人和收件人各自保有主动权。受控模型能复现工具调用和交互成本，不能代表云端模型速度或真实用户学习时间。桌面为本轮范围，保留现有窄窗退化能力。
