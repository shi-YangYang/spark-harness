# Plan
沿原始 UI 静态资源、web/src/entry、brand、plugin.tsx、src/studio/host.ts 的品牌渲染和 web/src/settings 的实际状态归属处理。运行检查简化到最新一次读取，不删除其他设置共用确认。设备失败恢复复用已有刷新节奏和取消管线，不改变 API。
S2：围绕变更更新对应 studio-http、console、team-login、mobile-workbench 及工作台中涉及品牌的 CI 用例。使用现有构建和相关浏览器用例，协调方检查临时中转 503 恢复及深浅布局。无迁移，独立提交可回退。
