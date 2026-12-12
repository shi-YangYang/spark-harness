# 返工 1 — 统一原生模型发现和推理的地址限制

## 原因与目标
原生设置的 ModelListEditor 调用 llm.discoverModels，随后由 llm-pi-ai 独立发起列表查询。
它不经过 llm-pi-ai/request-headers。工作台必须在发起外部请求和交付凭据前拒绝非回环 HTTP、
含内嵌凭据等不合规地址。未填 baseURL 的内置目录、回环 HTTP 和合法 HTTPS 不应被破坏。

## 范围
只改本项目 Host 及相关测试。优先使用公开服务接口和生命周期，保持原生发现和取消语义。
统一复用 src/shared/model-endpoint.ts。不改上游包、原生界面、持久配置或全局 fetch。
不向外部地址发请求，不使用真实凭据。核对原生设置实际错误呈现与回环服务列出模型。
实施、提交与重新独立验收分开进行。

## Implementation Report
新实施者在 `src/studio/host.ts` 里为该工作台实例的公开发现方法安装可撤销校验。
有地址的请求先调用与推理入口相同的 normalizeModelEndpoint；纯目录查询交给原服务。
保留取消信号、上游错误和原方法接收者，卸载时恢复。未改依赖文件和全局网络行为。
S3。真实 Cordis 与 LlmRuntime 的隔离测试通过：不合规草稿到达受控委托 0 次；目录、HTTPS 与本机 HTTP 正常。
另在 Chrome 原版设置中实际点击获取列表，拒绝提示与本机服务返回的模型均可见。提交 a9cf975、ba703c7。
