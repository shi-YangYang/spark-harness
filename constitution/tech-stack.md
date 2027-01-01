# 技术栈

Node.js 24.24.0（.nvmrc），npm 锁文件，TypeScript ESM。src/relay 使用 node:http、node:sqlite；
src/studio 组装原生 Web 宿主、模型配置、用量与团队服务，src/sdk 接入独立 SDK 子进程，src/shared 放协议与客户端。
桌面用量页通过本机 usagePricing 按需匿名读取 OpenRouter 公开价目表，工作台进程短期缓存；用量与模型只在本机匹配，离线回退到内置价格。仅用于基础费用估算，不查询个人账单。
桌面由 src/desktop 启动 Electron 44.8.0，固定入口 scripts/workbench/desktop/main.cjs 管理窗口和登录。锁定的 Web Profile 只用于应用内渲染；6666 由桌面主进程提供限本次会话的回环连接，保持原生宿主认证。web/src/plugin.tsx 只向原生 Client 提供界面扩展，复用宿主 React、
UI 原语与插槽，不渲染应用外壳。src/plugins 下的模板和计量代码作为库编译，不另装插件。
本机 SQLite 保存自定义接口与模型元数据、好友任务用量、团队授权、认领位置和受托会话指针。旧个人提示覆盖不再读写；显式启动配置和原生预设独立保留。会话内容使用原生持久化。
spark订阅（[Decision 015](../.ai/decisions/015-model-api.md)）与个人模型分开注册。由已登录的工作台经回环网关和中转 `/v1/official/chat/completions` 调用 OpenCode Go 的 `deepseek-v4.1-flash`。管理台 `/v1/admin/official` 不回显密钥；中转用 AES-256-GCM 保存运营方凭据，保护密钥独立于数据库。不将推理正文纳入好友消息或审计。
团队中转的聊天接口只提供 Agent 对话的历史与已读，旧私信不参与查询或模型输入。问答正文在中转由 messages 单表保存；通知使用每条 SSE 连接独立的刷新序号，心跳只校对进度。任务授权绑定收件登录、好友关系和授权版本，接收工作台还须有对应工作区的本机同意。旧问答授权不迁移。tests 使用 node:test 与 Playwright。
web/src/team.ts 的单一事件流复用不变快照。好友历史由 web/src/friends/History.tsx 维护全量已加载消息、搜索和已读；useHistoryWindow.tsx 控制长日志挂载、滚动位置、选区及焦点，不替换上游个人会话。
docs 存放产品资料。
web/src/plugin.tsx 是原生扩展入口。brand、friends、settings、usage 按功能归档界面与配套样式，team.ts 维护共享连接。
scripts/workbench 负责开发准备、工作台打包和分阶段发布。根目录 npm ci 安装依赖；npm run dev 准备运行资源与内核后直接运行 src/main.ts，不生成 dist/src。
npm run build 编译工作台和 SDK 到 dist/，npm start 运行编译版。开发和编译版打开同一桌面，内部工作台默认使用本机 6666，中转默认 6667。设置 SPARK_PUBLIC_HOST 或 SPARK_RELAY_URL 后直接连接指定的中转。
npm run build:web 只更新内置界面扩展和图标，npm run build:relay 单独打包中转到 dist/relay。生产构建后 npm run studio 只启动桌面，npm run relay 只启动无窗口的中转。远程中转必须使用 TLS 反代。
桌面微信插件（[Decision 129](../.ai/decisions/129-wechat.md)）由 src/studio/wechat、web/src/wechat 和原生侧栏、插件页组成。三档权限均可把按需查询的消息和下载的附件保存到内置 `$DSH_HOME/wechat/<账号>/{messages,attachments}`（`DSH_HOME` 为工作台数据目录下的 `native`）。工作区导出和对外发送分别需要当前会话的 `sandboxPolicy.resolve` 允许写入和完全权限，插件不另行询问。开发时首次使用先执行 `npm run build:wechat`；常规 `build`、中转、Android 不编译微信组件。桌面发行通过 scripts/workbench/wechat.mjs 将 wx、受限发送队列与许可证放入 dist/wechat，纳入桌面完整性检查。内置微信源修订由桌面构建固定，随完整应用升级。
桌面取得独占工作台锁后执行一次微信退出，对已标记的中断会话使用内置 wx 补退，空态不启动服务。新扫码须等退出完成。侧栏通过本机工作台状态流接收连接标志，不接收二维码或账号资料。
工具按本机 wx-bridge 3823896 的 56 项注册表适配，桌面个人标准会话按当前登录状态加载。联系人、群聊、消息、朋友圈、收藏、表情等通过固定的原生操作执行；本地资料和记忆保存在内置 DSH 的账号目录。协议入口和专用工具复用各域的参数与权限定义。对外变更需完全权限，同轮独立请求分开处理，按调用标识去重，结果未知不自动重放。
构建需 Git、Rust 1.99.0、CMake 和本机编译工具链。微信源版本和构建输入见 `vendor/wx-bridge/SOURCE.json`。默认从固定的公开基础提交取原生源码，合入仓库内的新版 CLI 源文件与静态表，核对完整 `native-core` 源码树。也可用 `SPARK_WECHAT_SOURCE` 指定含目标提交的本机 Git 仓库，不读取其工作区或用户配置。两条路径都从 Spark 内置的同版模块构建受限发送队列。Mac 交叉打包 Windows 时须提供同修订 Windows 构建的 `SPARK_WECHAT_WINDOWS_EXE` 绝对路径及独立可信的 `SPARK_WECHAT_WINDOWS_SHA256`；CD 在对应平台原生构建。

macOS 和 Windows 本地桌面由 scripts/workbench/mac-local.mjs 和 windows-local.mjs 在项目 .spark-desktop/ 按指纹缓存独立的 Electron 运行时。Mac 使用本机临时签名的 Spark Harness.app，Windows 用 resedit 写入 Spark Harness.exe 的名称与图标，开发与安装版使用不同的任务栏标识。desktop-icon.mjs 为 ICNS 和多尺寸 ICO 提供相同底板，工作台仍使用原始透明标识。
scripts/workbench/desktop/ 共用窗口、菜单、隔离会话及退出逻辑。每个 SPARK_HOME 只保留一个主窗口；关闭即退出，不驻留。安装版先锁定个人目录，再以 IPC 启动应用内的 Node 服务。窗口正常尺寸与最大化状态保存在 SPARK_HOME/desktop/window.json。
macOS 使用 hiddenInset 和原生窗口按钮。preload 只标记 data-spark-platform 和全屏状态；web/src/plugin.tsx 等 Web Profile 快捷键服务初始化后再设置 data-platform，避免误选 DSH 桌面键盘接口。其他平台保留系统标题栏。
npm run dist 按本机构建；dist:mac 生成 Apple Silicon DMG，dist:win 在 Mac 或 Windows 使用 NSIS 生成 Windows x64 安装程序。scripts/workbench/distribution-*.mjs 通过隔离的 npm ci 组装一份生产内核，打包器和 Fuses 用于封装 ASAR 及设置完整性检查。Electron、Node、内核和宿主编译产物随应用交付；安装包写入 dist/installers/，不再单独生成校验文件。此命令不使用发行证书、不公证、不上传。
compose.yaml 让 Caddy 终止 HTTPS、持久化 certs/，代理到单实例中转及其 relay-data 卷。入口从安装目录的 .env 或 SPARK_ENV_FILE 选择配置，进程值优先，Docker 只传服务所需变量。
web/src/admin 分开构建 React 管理页 /myadmin 和访客下载页 /download/。根路径重定向至 /download/，管理接口仍在 /v1/admin/（[Decision 069](../.ai/decisions/069-relay-entry.md)）。管理页通过 Radix 确认操作；scripts/build-admin.mjs 用 esbuild 生成静态资源，不向中转引入 DSH。独立包 dist/relay 的运行依赖只有 zod。版本、账号、登录设置与审计只接受独立管理员密码（服务端 SPARK_ADMIN_PASSWORD），不接受团队会话。relay.sqlite 保存草稿、发行记录、版本下限、安装包索引、账号与审计；管理员可改管理信息，签名内容只能由发行机重新打包。
团队不提供自助注册。管理员创建本地密码账号；可开启限定 CorpId 的钉钉企业登录。中转以独立的 SPARK_DINGTALK_KEY 加密应用密钥，从固定公网 HTTPS 回调验证企业和用户身份。macOS 和 Windows 优先唤起本机钉钉，无法唤起时使用系统浏览器。桌面以回环端口、随机挑战和一次性票据完成登录。团队令牌不经过浏览器，后台令牌不进入工作台。
企业名册复用 dingtalk_identities 和现有账号状态。GET /v1/team-members 只按当前会话查询本企业其他启用成员，按需搜索和分页。支持该功能的客户端在快照中协商 teamRevision，通过现有 SSE 刷新打开的名册。成员关系不产生好友关系或 Agent 授权。
源码桌面自带的回环中转默认从 scripts/workbench/dev-member.env 读取公开测试身份。macOS 和 Windows 直接运行 npm run dev 即可使用。SPARK_HOME/development/.env 中的 SPARK_DEV_HANDLE 和初始 SPARK_DEV_PASSWORD 可指定其他测试身份。只为选定成员接受三位起的口令，不覆盖已有账号。默认数据不随独立中转或正式桌面交付，外部连接不创建成员。
src/studio/entry.ts 管理桌面入口，web/src/entry 提供登录界面。源码桌面仅用本机一次性入口直接打开个人工作区，团队功能另行登录；源码桌面和随行中转使用 SPARK_HOME/development/，不沿用正式目录。编译桌面和安装版未登录时只展示原生小窗，工作区尺寸单独保存。一次性本机凭据不等于团队登录；校验已保存的团队身份或完成登录后才启动原生宿主。src/studio/desktop-access.ts 管理工作区授权和在线复核，GET /v1/session 仅返回当前账号。中转给有效的活跃会话滚动续期 30 天，按小时合并写入。退出、停用、重置密码不能续期。独立 SDK 和中转不启动桌面入口。
npm run update:keys、update:desktop 在发行机管理仓库外的 Ed25519 密钥和 dist/releases/ 的签名包。src/shared/release.ts、desktop-release.ts 和 release-bundle.ts 定义发行契约。只有 macOS arm64 和 Windows x64 两个桌面通道。格式 2 包由一行签名清单和原始 DMG 或 NSIS 安装文件构成；中转以文件流收发整包，SQLite 记录签名元数据，数据库与相邻的 relay.sqlite.desktop/ 一起持久化。
src/updates 管理版本。开发模式仍用源码，安装版只加载应用内置工作台，不启用旧的独立工作台覆盖包。安装版以 runtime/package.json 的 sparkRuntime: desktop-v1 标识使用独立布局，从 SPARK_HOME/.env 读取配置。
仅安装版检查对应平台的完整更新。由登录入口控制更新，在原生确认后下载，重启时复核签名、文件、版本与发布状态，退出后由原安装内的更新程序接手。macOS 挂载只读磁盘映像，验证应用身份、架构与签名后切换；Windows 以当前用户运行 NSIS，在注册目录执行替换。只有已认证的原生工作区就绪后才能提交切换。只允许升级，待装可取消，激活失败自动恢复不提供用户降级入口。个人数据、配置和可选的 HTTPS 中转专用 SPARK_RELAY_CA_FILE 均置于安装目录之外。
安装版的 app.asar 单独携带构建摘要。服务启动前验证 kernel.json 及其所列文件、内置 Node、应用清单和 dist；不把未列入内核清单的第三方文件算作已校验。完整性保护与发行签名、源码保密是不同问题。
src/program-paths.ts 和 src/sdk/program-files.ts 负责本地运行时的工作区、原生文件工具目标检查。宿主从基础安装加载，SDK 经静态配置加载；编译和桌面打包共用 stageSdkPolicy。受托任务另保留原登录、授权和工作区约束，不对任意系统命令或外部插件作沙箱承诺。
程序文件保护的行为要求通过原生 systemPrompt.section 注册。完整预设由内置补丁 #40 在 systemPrompt 组装中保留该 section，不改个人预设文件或外发的用户文本。终端行为要求不替代工具执行权限。
检查入口：npm run lint（ESLint）、npm run typecheck、npm test、npm run test:e2e。GitHub Verify（[Decision 073](../.ai/decisions/073-ci-parallel.md)）仅在 pull_request.opened 检查一次创建时的合并预览 github.sha。根据分页文件清单核对测试同步：纯文档免重检查，明确的纯桌面改动免 Android，其余全检。核心（含中转镜像）、Playwright 四组用例分片和 Android 可并行，PR Checks 由 CI 汇总。测试用锁内 yaml 解析工作流。
GitHub Deploy Relay（[Decision 071](../.ai/decisions/071-relay-cd.md)）仅手动选择 main，固定事件 SHA。沿用 Linux amd64 Dockerfile 构建；scripts/relay-cd 将中转、下载页和管理页的 /app 一起打包，部署作业只在独立 spark-relay 环境通过受限 SSH 交付。服务器预装 Python 3 标准库接收器，沿用已登记的 Docker Compose 运行时与 /data，只切换 relay 的只读应用目录。HTTPS 检查失败回退应用，不自动迁移或回退业务数据；不触发客户端发行。
GitHub Draft Release 仅手动选择 main，绑定事件 SHA，version 和 android_version_code 均须手填，无默认编号。版本经 SPARK_RELEASE_VERSION 和 SPARK_ANDROID_VERSION_CODE 传入，scripts/release-version.mjs 解析发行参数，不改写项目或依赖版本。每个应用包含完整 DSH 和工作台。格式 4 的 .spark 只含签名清单及 DMG、EXE。草稿只附 .spark 和独立签名的 Android APK。只有草稿作业有 contents: write，回读草稿及两个附件、核对签发摘要后创建指向事件 SHA 的公开轻量标签 `vX.Y.Z`，不自动公开 Release、部署或向团队分发。标签核实成功后仅清理本次 Actions 运行的四项中间制品，保留两个原文件（[Decision 075](../.ai/decisions/075-release-assets.md)）。
受保护的 spark-release 环境仅向直接解析与签名的 Node 步骤提供 SPARK_UPDATE_PRIVATE_KEY。桌面安装包和更新应用前复核都信任内置公钥，显式 SPARK_UPDATE_PUBLIC_KEY 优先。中转不需要发行密钥，不验签；接收时校验格式、平台、版本、大小及文件完整性，原样分发用户端所需的清单及签名。本地保留单平台整包签发入口。

Windows 发行包在独立的 windows_sign 作业中完成 Authenticode 签名。仅此步骤从 spark-release 读取 SPARK_WINDOWS_CERTIFICATE_BASE64（加密 PFX）和 SPARK_WINDOWS_CERTIFICATE_PASSWORD；环境变量 SPARK_WINDOWS_CERT_SHA256 是证书 DER 的 SHA-256（大写，无分隔符），写入发行版 runtime/package.json 的 sparkWindowsCertSha256。先签已完成资源和 Fuses 修改的应用，再封装 NSIS 并签安装包。签发和在线升级使用同一套 WinVerifyTrust 与证书指纹校验，不更改 Windows 信任库；合并更新仍对最终 EXE 使用原有发行签名。
中转管理接口 GET /v1/admin/bundle 提供组合版本标识和现有安装包链接；POST 同一路径用 If-Match 提交一次格式 4 合并包，不接收旧三段包。由同一数据库事务切换两个桌面通道，提交后才清理旧文件。客户端只通过本平台格式 2 接口下载。管理员可独立上传 DMG、EXE 或 APK 到 /v1/admin/installers/:target/:version，不改变桌面在线更新。GET /v1/downloads 仅列出当前可用的安装包。
管理台版本文件通过已鉴权的 `/v1/admin/uploads` 分片传输，按 2 MiB 分片摘要、目标、版本快照和草稿元数据匹配续传。中转只暂存未发布的字节，按确认偏移续传。全部收齐后，管理台在原发布或保存接口携带 `X-Spark-Upload-Id`；回执丢失按原标识查询，不自动重复发布。会话与回执限时保存在单个中转进程中，重启不保留。旧客户端仍可按原接口单次上传。
本地桌面版与 Actions 共用打包清单，必须提供 SPARK_INSTALLER_RELAY_URL 和 SPARK_INSTALLER_UPDATE_PUBLIC_KEY，写入 runtime/package.json 的 sparkRelayUrl、sparkUpdatePublicKey。本地未设置这两个变量时通过 gh 获取同名仓库变量。CD 从私钥派生公钥，并核对已设置的仓库公钥。客户端按 SPARK_RELAY_URL、SPARK_PUBLIC_HOST（含可选端口）、安装包默认地址的顺序选择中转。

DSH 和 SDK 精确锁定 0.4.0-rc.2，配套 Cordis 4.3.0、cordis-plugin-include 1.3.0（[Decision 128](../.ai/decisions/128-dsh-04.md)）。vendor/dsh-unregulated 保存内核所需的 1.6.1 补丁引擎、提示词、拒绝重试及配套模块、测试和来源哈希；SOURCE.json 记录范围、来源、派生改动和逐文件哈希，构建不依赖邻接源仓库。scripts/kernel-patch.mjs 在隔离 HOME、DSH_HOME 和 Node 权限模式的子进程中向临时内核应用完整补丁表与宿主修补，并报告真实结果。
scripts/build-kernel.mjs 用 kernel-runtime.mjs 按锁文件、依赖嵌套及目标平台精简运行包，在无上级依赖的目录核验内核版本、入口契约及本机 SDK 握手，通过后发布 dist/kernel；kernel-cache.mjs 只在构建时校验产物缓存。构建把 spark-harness-unregulated 运行时包装入内核，在 dsh-base 的默认补丁行和 package.json 依赖中绑定它。运行时始终注册随包提示词（忽略旧 prompt-state），并在 llm/stream 上用注入的 llm 服务执行带标记的拒绝重试；DSH 的结构化消息内容在重试前规范成文本内容块。内核清单覆盖补丁目标、运行时文件、提示词和 base 绑定；旧诊断-only 缓存或清单不复用。无 Unregulated 页面、工具、路由、换包或自更新，默认权限与沙箱跟随内置补丁表，Spark 的本人/好友授权、工作区与程序文件边界仍由宿主强制执行。
Easy-Search（[Decision 072](../.ai/decisions/072-easy-search.md)）随桌面工作台内置，精确锁定 @shi-yangyang/dsh-easy-search 0.1.2，在构建副本接入原生搜索和网页读取。[Decision 074](../.ai/decisions/074-local-dsh.md) 起直接绑定本机同版原包，不再需要旧内核的适配包和 peer 特例。个人偏好保存到工作台的原生 profile，Android 复用电脑会话，独立中转不加载搜索插件。
DSH 0.4 通过默认环境记录工作区目录，由原生注册表迁移旧记录。手机文件浏览只使用主目录。受托回合若因跟随环境而获授权工作区之外的额外目录，会在模型请求前停止；不改变个人会话的多目录设置。
个人桌面、openSparkHarness 及 SparkHarness 默认加载同一内核。工作台通过原生 spark-friends 预设注册发件工具，不另建好友 SDK/profile。运行时无内核启停页或每用户内核副本。
接收端用 sessionController / agents 维护按好友授权隔离的标准会话。只注入有明确来源的任务文本，不展开本机引用，不接受对方指定的工具或会话。沿用本机默认模型、显式启动配置和工具策略，已授权任务不增加逐条审批；只有当次已完成回合的最终文字可以回传。
好友模式在原生主人输入时绑定身份及好友授权版本，调用 ask_friend_agent 直接交办。本人可在「好友 → 我的账号」选择让新好友模式会话带入本机摘要；开关只存于本次登录的内存中，默认关闭。启用后的首次摘要使用原生 agent/pre-step 与独立消息来源 spark-dsh-summaries。桌面日志由 src/studio/desktop-summaries.ts 和 desktop-summary-log.ts 流式只读解析，支持 JSONL 及 Node Zstd 多帧，不通过中转同步。
原依赖及本机DSH不变；旧版每用户数据保留但不再决定内核。构建执行语法与真实SDK握手预检后发布，输入不变且产物校验通过时复用。


## 登录与接续
密码登录和钉钉换票统一由账号模块发放登录，同一账号最多同时保留一个桌面登录和一个 Android 登录；同类新登录成功后，撤销原登录及其连接。见 [Decision 070](../.ai/decisions/070-login-limits.md)。

## Android 工作台
android/ 为独立 Kotlin + Jetpack Compose/Material 工程。Android 使用同一个团队的 HTTPS 地址和账号，不存放模型配置或 API 密钥。中转在已有认证后处理 /v1/mobile/：电脑主动轮询，手机通过电脑注册 ID 选择同账号的在线桌面；两端按信道短时加密传送有类型的工作台请求，无回环端口透传。src/shared/mobile*.ts 负责协议，src/relay/mobile.ts 在内存中维护联系与撤销，src/studio/mobile*.ts 以当前账号、工作区和本人会话为界执行。中转负责登录及公钥发现，不能抵抗被恶意控制的中转。桌面退出登录或关闭工作台后不接受新操作；已交给 DSH 的任务由原生控制器管理，网络恢复不自动重放。
设备管理（[Decision 051](../.ai/decisions/051-device-presence.md)）：GET /v1/devices 按本账号有效登录返回设备。新桌面协商每项在线状态，中转按现有事件流、电脑和手机活动在内存判断，不持久化活跃历史，不改变授权。
手机接续（[Decision 047](../.ai/decisions/047-mobile-events.md)、[050](../.ai/decisions/050-auto-mobile.md)）：电脑登录后自动允许同账号手机连接，没有手机在用时只维持在线。桌面以当前账号和工作区为界，在内存中短暂保留有界的状态事件。Android 通过同一通道的只读 `watch` 获取变化，只在前台按需要拉取列表、当前会话增量和待办；旧电脑保留前台兼容路径。后台任务提醒由用户主动开启，使用带常驻通知的 Android 跨设备消息服务，不接第三方推送，不保存另一份会话正文。
Android APK 不进入 .spark。正式环境单独使用 SPARK_ANDROID_SIGNING_BUNDLE_V2 和 SPARK_ANDROID_CERT_SHA256_V2，见 [Decision 045](../.ai/decisions/045-android-workbench.md)。本地正式签名使用同一证书，加密 PKCS#12 放在 Git 忽略目录，密码单独保存在 Mac 钥匙串。Android 构建作业无签名私钥；受保护的签发步骤校验版本、包名和证书。设备升级要求包名相同、沿用签名并递增版本。

JDK 17、Gradle Wrapper 9.4.1，应用 ID 为 `com.sparkharness.android`（调试版加 `.debug`）。`versionName` 使用本次指定的 X.Y.Z，本地未指定时取根目录 package.json。各段无前导零；X 为 0–2099，Y、Z 为 0–999，正式 versionCode 由发行人填写 1 至 2100000000 的十进制整数，无前导零，不按版本自动计算。首版 0.1.0 填 1。Gradle 仅在正式构建要求编号，调试包编号独立为 1。

入口在 `android/app/`（Kotlin、Compose Material 3、Android Gradle Plugin 9.2.1，最低 API 26，编译和目标 API 36）。本机准备 JDK 17、Android SDK 36，从仓库根目录运行 `./android/gradlew -p android :app:testDebugUnitTest :app:assembleDebug`。调试 APK 在 `android/app/build/outputs/apk/debug/`，默认只连测试回环 `http://127.0.0.1:18849`。对接测试中转可将模拟器的 18849 端口用 adb reverse 转到该中转。显式传入 `SPARK_INSTALLER_RELAY_URL` 时使用与桌面一致的 HTTPS 原点；正式构建必须设置该值，执行 `:app:assembleRelease` 只出经 R8 优化和资源精简的未签名 APK。不要把调试包或未签名包当作发行包上传。

本地发行用 `npm run dist:mac -- --version 0.1.0`、`npm run dist:win -- --version 0.1.0` 或 `npm run dist:android -- --version 0.1.0 --android-version-code 1`。本地正式 Android 命令必须带 --android-version-code，不继承终端残留的编号。Android 需要 Mac 上的 JDK 17（JAVA_HOME）、Android SDK（ANDROID_HOME，Build Tools 36.0.0）、用户专属加密文件 `.spark-signing/android-release.p12`（权限 600，别名 spark-android）以及钥匙串专用项（服务 Spark Harness Android Release，账号 com.sparkharness.android）。签发前后校验清单，成品证书须与 V2 指纹一致。构建任务不接收密码。

中转沿用 installer_uploads 管理单独的 APK，不增加桌面更新通道。管理入口为 `/v1/admin/installers/android/:version`，只接受原名 `Spark-Harness-X.Y.Z-android.apk` 对应的版本。版本号与 Android 编码由 `src/shared/android-version.ts` 定义，收到文件后检查二进制清单、包名、版本、格式与摘要，不验发行签名。Android 版本号与 APK 内实际 versionCode 必须同时递增。Android 专属 desktop_control.floor 随上架事务记录真实编号，撤回保留。旧记录为 NULL 时才按原公式恢复下限，桌面通道不变。浏览器从 `/v1/downloads` 取得可下载地址，支持 HEAD 和单段 Range。
