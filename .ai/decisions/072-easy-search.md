# Decision 072 · Easy-Search 的内置方式
## Context
用户的本地 DSH 桌面指向 dsh-easy-search 工作目录。其运行代码、客户端和语言资源与作用域 npm 包 0.1.0 一致，发布提交 2211bd17de5425fe07d709f248cbee66a1c00f22。
## Decision
精确锁定 @shi-yangyang/dsh-easy-search@0.1.0。Spark 的 DSH 0.3.0-rc.2 不整体升级；仅对此版本插件映射所需四项可选 peer，并在隔离内核验证实际接入。仅为工作台的 dsh-web-app 构建 @spark-harness/easy-search 适配包，复用上游 Host 入口，并让浏览器模块 ID 与适配包一致。保留上游包及其最低版本声明，不向用户配置写入兼容例外。沿用插件原生侧栏与命令，默认接通搜索和读取。好友模式保持原范围。
## Reason
锁定包和完整性让本地与 CD 使用相同资源。接入原生才能保留原来 web_search、web_fetch、用户设置和权限边界。
## Alternatives
不要求安装独立 DSH，不使用链接目录、浮动分支或用户机器上的配置，不在中转或 Android 另起搜索服务。
## Consequences
安装版通过完整桌面升级获取新内核。搜索词和目标网址在调用时会传给所选来源；不需要另配搜索密钥，模型使用的计费仍由模型提供商决定。
