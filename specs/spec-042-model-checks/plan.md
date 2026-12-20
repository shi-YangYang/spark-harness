# Plan
1. 沿 src/shared/studio.ts、src/studio/routes.ts、src/studio/model-api.ts 接入列表与单次测试。凭据在宿主按路线解析，启动凭据只走现有固定上游的本机通道。必要时同步工作台的启动配置与网关，保留原有 SDK 行为。由 src/sdk/model-probe.ts 处理短请求和安全解析，src/studio/model-catalog.ts 区分启动、订阅和自定义记录。local_subscription_model 只为明确保存的新增订阅模型 ID 建表，不迁移或覆盖先前表。
2. 在 web/src/settings 复用现有模型设置和原生添加提供商，合并重复入口、状态与选择。将异步探测和编辑逻辑按职责分离，不依赖读取原生密钥字段。保持已有用户切换模型、维护已有自定义 API 的路径。
3. S3（本机 API、上游凭据边界）：同步相关 tests/*.test.ts 与 tests/e2e 中的设置、列表、单次请求、错误/竞态和保存流程，针对性构建、类型与本机交互检查；只使用本地服务和临时账号。验收后仅在 dev 本地提交，既不部署也不替换安装版。回退源码不清理用户配置。
