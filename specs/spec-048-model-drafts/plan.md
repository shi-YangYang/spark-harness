# Plan
检查 web/src/settings 的 ModelApiSettings、ModelEditor、useModelCheck 及关联样式，收拢当前编辑时的动作并优化按钮间距；依据实际数据流处理竞态。保留用户主动重载冲突版本的出口。复用原有 React 和 DSH 控件。
S2：修改 tests/e2e/model-api.spec.ts 中相关用例，定向构建及浏览器验证。协调者以本机合成账号重演手写 ID 及普通刷新路径，查看真实窄窗。无数据迁移或新配置。
