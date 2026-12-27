# Plan · 069
1. 临时 Android 14、同账号工作台与本地中转，建立 34 位好友、三位同名，记录旧版 320dp 字号放大的行为。
2. 沿用 web/src/friends/FriendChoices.tsx 的查找语义，抽到 src/shared/ 的纯函数或合适的已有共享模块。扩展 src/shared/mobile.ts 严格只读输入，在 src/studio/mobile-team.ts 的当前好友集合上先搜索、再分页。只按既有数据投影输出，不向中转新增 API。
3. 在 Android 的 team/Workbench.kt、workbench/People.kt、Desktop.kt、ui/Friends.kt 等处接入已有搜索与分页约定。兼容不支持查询的老桌面，保留旧协议的批准与申请边界；同名不能代替关系 ID。对照两位仅尾号不同的同名好友，仅在好友列表和对话页头按需展示完整账号；其他标题沿用原有单行规则。
4. S3：因跨设备共享协议与分页交互，运行相关 TS、桌面好友及 Android 单测、静态检查与 debug 构建。用两台本地工作台 + 受控模型、真实模拟器完成查找、返回与兼容性实测。独立验收只读差异、已有证据和实现报告。
5. 无迁移。需要回退时先退手机再退电脑，或使用旧版普通浏览。仅本地源码，不替换正式安装。
