# 技术栈

Node.js 24.24.0（.nvmrc），npm 锁文件，TypeScript ESM。src/relay 使用 node:http、node:sqlite；
src/studio 组装原生 Web 宿主、个人偏好、用量与团队服务，src/sdk 接入独立 SDK 子进程，src/shared 放协议与客户端。
工作台直接运行锁定的 Web Profile 和浏览器发行包。web/src 只向原生 Client 提供界面扩展，复用宿主 React、
UI 原语与插槽，不渲染应用外壳。src/plugins 下的模板和计量代码作为库编译，不另装插件。
本机 SQLite 保存个人偏好、好友任务用量、团队授权、认领位置和受托会话指针。会话内容使用原生持久化。
团队中转只提供 Agent 对话的历史与已读，旧私信不参与查询或模型输入。任务授权绑定收件登录、好友关系和授权版本，接收工作台还须有对应工作区的本机同意。旧问答授权不迁移。tests 使用 node:test 与 Playwright。
docs 存放产品资料。
标准命令：npm ci、npm run dev、npm run lint、npm run typecheck、npm run build、npm test、
npm run test:e2e。使用 ESLint，沿用现有格式。npm start 同时运行中转和本机原生工作台，
npm run relay 与 npm run studio 支持独立启动。远程中转必须使用 TLS 反代。


dsh-unregulated 1.2.0 原源码在 vendor/dsh-unregulated，SOURCE.json 固定来源及哈希。
scripts/build-kernel.mjs 在构建时复制锁定依赖并用限定权限的 patch-kernel.mjs 生成 dist/kernel；提示直接写入内核注册器。
个人 Web、openSparkHarness 及 SparkHarness 默认加载同一内核。工作台通过原生 spark-friends 预设注册发件工具，不另建好友 SDK/profile。运行时无内核启停页或每用户内核副本。
接收端用 sessionController / agents 维护按好友授权隔离的标准会话。只注入有明确来源的任务文本，不展开本机引用，不接受对方指定的工具或会话。沿用本机默认模型、个人偏好和工具策略，已授权任务不增加逐条审批；只有当次已完成回合的最终文字可以回传。
好友模式在原生主人输入时绑定身份及好友授权版本，调用 ask_friend_agent 直接交办。本人可在「个人偏好」选择让新好友模式会话带入本机摘要；开关只存于本次登录的内存中，默认关闭。启用后的首次摘要使用原生 agent/pre-step 与独立消息来源 spark-dsh-summaries。桌面日志由 src/studio/desktop-summaries.ts 和 desktop-summary-log.ts 流式只读解析，支持 JSONL 及 Node Zstd 多帧，不通过中转同步。
原依赖及本机DSH不变；旧版每用户数据保留但不再决定内核。构建执行语法与真实SDK握手预检后发布，输入不变且产物校验通过时复用。
