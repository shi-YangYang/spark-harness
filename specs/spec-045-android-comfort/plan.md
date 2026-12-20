# Plan
在 android/app 的 workbench/Pages、Desktop、People 等实际状态拥有者统一草稿有效性与退出行为，不改变编辑过程中输入的原文。定位对应 ui 页面，复用已有组件改善会话阅读、草稿编辑、菜单和用量。保留真实的错误态、退回路径、可访问标签和发送锁。不改 API，不迁移用户数据。
S2：更新 src/test JVM 用例，离线执行 :app:testDebugUnitTest、:app:assembleDebug、:app:lintDebug。协调方以独立 Android 14 和环回中转观察输入空格后返回、原样恢复、点选日期和深浅色布局，检查不产生多余会话或模型请求。按模块退回即可，不涉及安装版。
