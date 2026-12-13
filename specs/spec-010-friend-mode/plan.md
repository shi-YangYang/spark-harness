# Plan
dev 88c9186。沿用现有目录，互相依赖的改动按 A → B → C → D 串行实施。每轮由新角色验收，必要时新角色返工与复验，协调者本地 commit。保留每轮受控验证和最终同输入的三态源码验证。
## A · 删除厂商反馈能力（S2）
- 原生工作台 baseline：同一受控回复有“好的回答”“有问题的回答”和“发给好友助手”各一项。检查 Web / base 的 message-feedback、ui-message-feedback、command-feedback、其他仅面向厂商的配套入口、当前禁用清单和原生 UI。优先删注册/禁用服务，不做 CSS 遮盖和文字替换。去掉只为旧入口而设的本地化覆盖。不要删除通用操作、第三方连接器、桌面 DSH 只读接入、官方 API 选项或直接改原依赖。
- 沿用 src/studio/profile.ts、src/sdk/runtime.ts、web/src/brandLocale.ts 及相关测试。受控原生回复验证无赞踩、无反馈命令、复制与转发仍可用；已有配置能打开。不得调用真实上游。记录具体删留范围。
