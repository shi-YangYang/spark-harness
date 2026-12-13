# Implementation Report
## A · OpenCode Go 默认路由
- 根因：工作台把模型和服务地址写死为本地地址，网关也没有携带会话标识。仅更换名称不会使用订阅。
- src/studio/desktop-go.ts 和 settings.ts 只读识别 DSH 的 Go 选择、能力与固定凭据，index.ts 只把隔离后的公开设置交给原生进程。profile.ts 只迁移完全匹配的旧工厂行。host.ts 识别未配密钥。
- src/sdk/{model-headers,gateway,runtime}.ts 与 src/shared/{studio,model-endpoint}.ts：固定 Go 端点、网关鉴权、真实会话稳定标识和多轮推理能力。SDK 显式调用仍由调用方提供参数。自定义入口不继承 Go 密钥。双语说明、SDK 示例和定向测试同步。
- S3：22a-impl-model 13/13，相关 lint 通过。类型检查 TS7006 经补全数组类型后通过，构建通过。22-default-before/after 同输入从本地默认变为 Go。22-live-once：由协调者使用已构建的 studioModel、studioSettings、model-headers、modelGateway 与真实 DSH 只读凭据，发送一次无私密内容的 JS 求和问题，HTTP 200、流正常结束、结果 10、55 tokens，桌面配置与凭据文件属性不变。验证的是实际网关，不是整个 Web 自动化；未向 DeepSeek 官方计费账号请求。
- 剩余：B 设置界面与持久切换。无远端 Git 操作或部署。

## B1 · 工作台订阅和自定义 API
- 根因：启动网关仅能支持一条固定路由，原生高级编辑器可以任意改变地址，不能把桌面密钥或旧凭据挪给新提供商。
- src/studio/{model-api,host,routes,profile}.ts、src/sdk/{model-route,model-headers,runtime,gateway}.ts 和 src/shared：本机所有者 modelApi / saveModelApi / clearModelKey 复用原生默认选择、凭据记录、piAiProviders 和回环网关。已保存自定义地址独立绑定，探测只取已知清单。写入异常回收变更，切换失败说明真实状态。package.json 与 lock 仅显式声明已安装的凭据包。
- S3：tests/model-api.test.ts 与 studio-discovery.test.ts。首次测试助手误把未登录纯文本当 JSON 后修正。22b1-impl-scenarios 2/2、discovery 1/1，回归 14/15 后修复未传来源时多出 undefined 属性，失败项复测 1/1。定向 lint、类型、构建通过；22b1-ci-lock 使用新清单离线安装 890 项，凭据包导入成功。
- 22b1-inflight 真实工作台和好友链路、受控上游：A 回复中切换 B，不中止原答复；下一问走 B，重启仍走 B，再选回 A 无需重填。4 条原提问均收到对应答复，含辅助请求共 8 次鉴权正确，个人偏好保留，无额外付费调用。UI 由 B2 实施。

## B2 · 设置 → API
- 原生设置分区先显示订阅，保留高级模型入口。OpenCode Go 展示本机来源并可一键选回，DeepSeek 官方 API 与自定义接口使用独立密码框。不同路由或地址间不复用输入；默认选择按服务端的提供商及模型共同判断。
- web/src/{plugin,ModelApiSettings}.tsx、model-api.css、tests/e2e/model-api.spec.ts 及双语 README。S3：定向 lint、类型、Web 构建通过；首批嵌套 select 的 getByLabel 失败，改用可访问角色后 22b2-impl-subs 和 mobile 各 1/1。桌面验证订阅、清除与跨窗口冲突；390px 受控地址完成新会话，模型为 custom-next。
- 额外的 22b2-web-go 首次因外部临时数据少一个右括号未执行，修正后 22b2-web-go2 通过：使用临时 DSH 配置与受控上游，浏览器连续两次个人会话消息及一次独立好友代答，均使用 deepseek-v4.1-flash、max、相同的 33 项工具，真实会话 ID 稳定、私密历史分隔。没有额外计费调用。
- 后续 C：22c-follow-before 已发现从手填模型切回启动来源后再改桌面模型重启，原生默认名称仍停在旧值。B2 正确显示需要重选及入口；启动引用持久化另修。
