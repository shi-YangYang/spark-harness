# Acceptance · 013

## A · 通讯录直达
### Result
PASS · accept_013_entry
### Spec Coverage
本人和 Agent 入口、当前项、未读、队列、焦点、同名、草稿和筛选。悬停与方向键不读取，未授权发送禁用。
### Validation
S2。只读审阅差异、规格、a-impl-e2e1（8/8）、a-impl-badges2（2/2）、a-flow2、a-state2 和 960–1440px 桌面深浅色截图。
### Issues
无阻断。
### Regression Risks
旧中转仅有总未读数时仍显示合计；本轮未单独实测旧中转。
### Required Rework
无。

## B0 · 相识
### Result
PASS · accept_013_meet
### Spec Coverage
首次页或账号窗口均能复制，受阻可手动选择。申请同意后只有主动点击才进对应好友的普通聊天；未读、焦点、同名好友及旧收件入口符合预期。
### Validation
S2。只读复核变更、b0-* 记录、桌面实拍与消息链路，定向 E2E 2/2。无真实剪贴板读写。
### Issues
无阻断。
### Regression Risks
接口只返回成功，按客户端首次观测的关系 ID 绑定。已覆盖观测后删除重加，未覆盖首次同步前多端删加被合并为一次快照。
### Required Rework
无。

## B1 · 第一次交办
### Result
PASS · accept_013_first_task
### Spec Coverage
询问只填普通草稿，已有、发送中和失败的草稿不覆盖；单一开关、单向披露，示例可编辑。重授权、离线、旧中转和已有历史保留。
### Validation
S2。只读审阅差异、状态处理、b1-first-contact 双端截图及 b1-impl-* 构建与 7/7 定向检查。预填没有发送；主动发送后私信一条、任务及答复两条。
### Issues
无阻断。
### Regression Risks
双端实拍早于最后两处文案调整，最终文案有定向检查；未使用真实外部模型。
### Required Rework
无。

## C0 · PASS
accept_013_recipient 独立审阅（S3）。输入限本机会话；账号、中转、关系、来信限制正确，没有新增写入或授权。定向检查 3/3、构建与双账号线程证据通过，查询后仍 1 未读，模型增量 0。撤权保留绑定；C1 必须从实时通讯录判断能否交办，不得以绑定代替授权。无阻断、无需返工。
