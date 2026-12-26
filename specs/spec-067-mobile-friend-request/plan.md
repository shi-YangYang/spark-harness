# Plan
1. 读取 Spec 065 服务契约、Desk/People 与现有移动协议。S3：只增一个受限的发起命令，读取经能力协商，旧客户端形状不变。
2. 先落地 src/shared/mobile.ts 及 src/studio/mobile-* 的投影和处理，再修改 Android 的 team、workbench 和 ui，复用已有请求互斥和回读。按现有习惯增加 tests/mobile* 与 Android 单测。
3. 验证旧新双方、收据及申请状态、拒绝过期操作、空态和恢复。协调方统一执行 Gradle、工作台构建和模拟器实测。仅本机测试，不上传。
