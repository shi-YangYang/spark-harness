# Plan
在 android/app/src/main 的工作台可用高度及 Composer 布局层处理极低高度，统一 DraftScreen、Conversation 和好友输入的策略，保留状态所有者和分发入口。核对低高度时附件及重要非编辑提示。更新 android/app/src/test 对应行为测试，不为了测样式而捕获实现细节。
S2：离线 debug 单元、构建与 lint；Android 14 隔离模拟器用本地服务检查横屏真键盘下文本、附件、发送及回转，基于实际变更选择竖屏回归。不改服务端或桌面，独立提交可撤销。
