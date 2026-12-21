# Decision 074 · 对齐本机 DSH 与内置组件
## Context
用户指定版本来自本机，不是 npm 的最新标签。Mac 桌面的 DSH 为 0.3.0-rc.4，实际 profile 中的 dsh-unregulated 为 1.5.1，对应已核对的 e881106afda1a74cd620f0279da2ca19d47be636。
## Decision
使用官方精确版本及锁文件，保持 Spec 026 的内置范围，不复制独立桌面、用户数据或新增管理功能。按上游原始字节核对已有源文件，保留两处 Spark 既有适配。本次不调整任何授权、隔离或模型运行策略。同步满足 rc.4 所需的 Cordis 4.2.1 及 include 1.2.1。Easy-Search 与本机 DSH 相同，继续只接入工作台：直接加载 @shi-yangyang/dsh-easy-search@0.1.0，替代 Decision 072 针对旧内核的适配包和四项 peer 特例。仅将旧 Web profile 里 id 为 easy-search、名称为 @spark-harness/easy-search 的绑定迁移到原包名，用户设置不变。
## Reason
1.5.1 与旧来源在所需的 lib 和 prompts 中内容相同，差异集中在独立插件的界面和兼容性检查。没有必要把独立插件的安装器或自更新带进 Spark；本机 SDK 使用同一版本单独发布的包。
本机 DSH 安装的 Easy-Search 与锁定依赖 80 个文件完全相同，随包保留的 68 个运行文件也与本机源码链接一致。旧名称若不迁移，升级时用户自选的搜索引擎和原生网页读取会被重设。
## Alternatives
不使用浮动版本、本机绝对路径、带有个人状态的应用目录或域外依赖。无需安装独立应用即可从仓库复现。
## Consequences
旧内核缓存不复用，替换已安装客户端需要完整桌面更新；移动端沿用连接电脑的运行时。延续 Decision 073 的 CI 策略，本次只在项目中升级。
