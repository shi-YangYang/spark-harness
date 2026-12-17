# Decision
## Context
Spec 025 仅保留了 dsh-unregulated 1.4.1 的只读诊断兼容。用户现在要求把我们的 dsh-unregulated 内置到 Spark 内核，
而 Spec 006 已确认内置指默认内核行为，不是页面、工具或运行时启停。

## Decision
1. 构建期在内核临时产物上应用 dsh-unregulated 的完整补丁表与 0.3.0-rc.2 宿主修补。
2. 内核携带一个只含宿主行为的内置运行时包 `spark-harness-unregulated`，在 `dsh-base` 的补丁层默认插入并由其 package.json 依赖绑定到内核包；
   它复用 vendor 的提示词、预设门控、调参、审计和拒绝重试模块，不携带 UI、HTTP 路由、Agent 工具、激活/换包或自更新。
3. 提示词由该包注册，默认启用并忽略旧 prompt-state 关闭状态；拒绝重试直接注入 `llm` 服务，以标记重试并修正结构化消息内容。
4. 内核身份升级为完整内置范围，清单覆盖补丁目标、运行时文件、提示词和 base 配置；旧诊断-only 缓存不再有效。
5. 补丁 #40 的 0.3.0 分支派生保留 `spark-harness:program-files` section，使 complete 预设仍收到 Spark 的程序文件保护规则；
   移除宿主原先把该规则拼入 `spark_personal_style` 变量的兜底，避免完整预设中重复。

## Reason
构建期补丁与默认加载的宿主包同时覆盖个人 Web 和 SDK，且无需用户副本、插件启停或修改 DSH 的 llm 服务源码。
复用 vendor 能保留失败阶梯的既有语义，并把 0.3.0 的消息内容块和 `llm` 服务访问差异留在适配层。
将包声明为 base 的依赖，DSH 的 profile 解析才会把默认 plugin 行绑定到内核内的实际模块，而不是静默忽略。

## Alternatives
- 只修改 system-prompt 包：保留旧的一键兼容方式，但无法承载当前 dsh-unregulated 的拒绝重试、调参和预设门控。
- 把插件放进用户 profile 或 Spark 的启动 overlay：可行但不是内核默认组成，且 sdk-minimal 等 profile 不覆盖。
- 只用 `applyPatches` 加提示词，不移植重试：实现更小，但不满足“我们的 dsh-unregulated”当前核心行为。
- 修改 DSH 的 `llm` 包内联重试：会侵入上游服务实现，更依赖 DSH 内部结构。

## Consequences
DSH 版本必须保持锁定并重新构建才能更新；严格补丁锚点缺失会使构建失败。内核清单与发行指纹变化，必须重新构建安装版。
不提供用户界面或开关；高层调参仍可通过 DSH home 的 `dsh-unregulated/tuning.json` 改变，旧启停状态不生效。
本机已安装的 DSH 与 dsh-unregulated 源仓库不被修改；不提交、推送、发布或部署。
