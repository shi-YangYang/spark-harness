# 模型 API 的归属与默认路由
## Context
用户指定读取本机 DSH 的 OpenCode Go，而不是要求启动本地模型。订阅还需要 DeepSeek 官方 API，另有用户自己的兼容接口。
## Decision
Go 为无覆盖时的默认提供商。只读获取选中的 Go 模型及固定引用，忽略桌面中的端点和其他账号。OpenCode Go 的 OpenAI 兼容入口固定为 https://opencode.ai/inference/go/openai/v1，DeepSeek 官方入口为 https://api.deepseek.com。自定义 API 必须有独立配置。
## Reason
读取本机密钥不等于授权导出密钥，不得通过切换到第三方地址、错误消息、子进程环境或浏览器 API 泄漏。每个用户使用自己的凭据与当前默认模型，来信不单独选择 SDK。
## Consequences
未配置密钥时不替用户调用其他服务。保留工作台本地数据和原生用户选择；显式自定义地址不继承 Go 密钥。本次真实调用限协调者用最小合成内容验证用户指定的 Go 路由。
