# Acceptance
## Result
FAIL（首轮，dfa5972..d576404）

## Spec Coverage
第 1–3 条通过，官方入口和原生设置、好友和分享授权、Token 面板均有新证据。
第 4 条中签名登录、工作台退出、SDK 和中转通过，但原生模型发现未沿用非回环地址约束。
第 5 条的依赖、构建、文档和本地提交已核对，需返工后重新验收。

## Validation
- Risk Level: S3
- Evidence Reviewed / Checks Performed: 只读审查代码差异、依赖源码、测试、Chrome 截图和运行日志。
  浏览器 3 项、SDK 等 9 项通过，仪表盘 2 次请求计 60 Token，组合启动和容器退出正常。

## Issues
宿主只在推理时校验。官方设置的模型发现走独立调用，可能向远程 HTTP 端点发送输入或保存的模型密钥。
静态链路确认，未向外部地址发送测试凭据。

## Regression Risks
模型发现和推理的地址限制不一致。

## Required Rework
模型发现入口复用地址校验，保留内置目录、回环 HTTP、可信 HTTPS。详见 [返工](rework.md)。
