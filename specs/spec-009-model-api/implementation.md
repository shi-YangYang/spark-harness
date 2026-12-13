# Implementation Report
## A · OpenCode Go 默认路由
- 根因：工作台把模型和服务地址写死为本地地址，网关也没有携带会话标识。仅更换名称不会使用订阅。
- src/studio/desktop-go.ts 和 settings.ts 只读识别 DSH 的 Go 选择、能力与固定凭据，index.ts 只把隔离后的公开设置交给原生进程。profile.ts 只迁移完全匹配的旧工厂行。host.ts 识别未配密钥。
- src/sdk/{model-headers,gateway,runtime}.ts 与 src/shared/{studio,model-endpoint}.ts：固定 Go 端点、网关鉴权、真实会话稳定标识和多轮推理能力。SDK 显式调用仍由调用方提供参数。自定义入口不继承 Go 密钥。双语说明、SDK 示例和定向测试同步。
- S3：22a-impl-model 13/13，相关 lint 通过。类型检查 TS7006 经补全数组类型后通过，构建通过。22-default-before/after 同输入从本地默认变为 Go。22-live-once：由协调者使用已构建的 studioModel、studioSettings、model-headers、modelGateway 与真实 DSH 只读凭据，发送一次无私密内容的 JS 求和问题，HTTP 200、流正常结束、结果 10、55 tokens，桌面配置与凭据文件属性不变。验证的是实际网关，不是整个 Web 自动化；未向 DeepSeek 官方计费账号请求。
- 剩余：B 设置界面与持久切换。无远端 Git 操作或部署。
