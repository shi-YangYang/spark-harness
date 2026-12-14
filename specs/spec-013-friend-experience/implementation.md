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
