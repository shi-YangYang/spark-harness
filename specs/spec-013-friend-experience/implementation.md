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
