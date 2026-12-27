# Decision 076 · 本机 DSH 0.3.0-rc.5
## Context
本机 DSH 为 0.3.0-rc.5，dsh-unregulated 1.5.5 的 50 个安装文件与提交 44cf2a8369e6d8ae9ac4f461411f4004cb86fd4f 一致。
## Decision
沿用 Decision 074 的范围，以同版正式分发包锁定 DSH 及 SDK。Unregulated 只跟随现有内置来源，保留原适配、授权及配置边界。
按照用户澄清，仅同步已启用的 Easy-Search 0.1.0，不引入虽已安装但未加载的 dsh-free-search。
## Reason
与旧来源相比，既有内置范围内只有上游包元数据改变；不引入独立插件安装流程，也不重复复制相同文件。
## Alternatives
不使用浮动标签、个人桌面绝对路径或临时关闭依赖检查。
## Consequences
旧内核缓存失效；已安装的用户需要完整桌面更新，不靠工作台小包更换内核。Spark 应用与签发版本规则不变。
