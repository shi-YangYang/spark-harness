# Plan
从 android/app/src/main 下 Common.Sheet 的可用高度、标题、内容和 footer 分配开始，同步检查 WorkspacePicker、Prompts 与 SessionActions 的输入约束。复用已有表单状态和组件。按需要给目标区域提供滚动，不嵌套无限高度 LazyColumn，不添加手动键盘管理开关。
S2：按真实低高度与常规窗口验证状态判定，复用既有 JVM 测试、离线 debug 构建和 lint。协调方以本地桌面提问、Android 实际输入和取消/确认验收。无数据迁移，可按提交回退。
