# Implementation Report
## Summary
EXISTING，dev a3c4572 及 018、019 的未提交工作。Spec 020 由四个阶段串行实施，协调者在仓库之外保留原始源码、构建和验证材料。证据目录：/Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round028。

## A · 内核运行包
- 实施：impl_020_kernel。scripts/build-kernel.mjs、kernel-preflight.mjs，新增 kernel-runtime.mjs、kernel-cache.mjs 和 tests/kernel-runtime.test.ts。
- 原因：近乎整个 npm 安装树都被复制到内核，开发依赖和多份同版 Zod 占用显著。现按锁文件遍历与平台匹配的运行依赖，校验隐藏锁和实际包身份；仅在不影响解析的前提下让 DSH 内同一 Zod 共用一份。保留对应原生预构建、插件资源、上游收据要求的素材和许可证。
- 缓存覆盖规则、平台、实际交付文件和可执行位。内核在项目以外构建并预检，发布失败保留旧版。prepareKernel 共用于发行，跨目标组装明确不做虚假原生握手。
- S3：实施者定向测试 4/4。协调者在隔离目录完成 build-a1、native-a1 和 wingraph-a1。Darwin 真实 SDK 握手，PTY、ripgrep、Koffi、Sharp、Office 和 SDK 收据验证通过，239 次模块解析均在内核树内。Windows 目标检查 CUA、ConPTY、Office SDK 收据和内核清单。原 133,822 个文件、1,373,064,631 字节；A1 共 15,171 个文件、386,663,035 字节。未将文件精简推算成进程内存。
- 限制：Windows 非原生；发行用独立 npm ci，隐藏锁不是源文件逐字节认证。

## B · 长会话与重复更新
- 实施：impl_020_memory。web/src/team.ts、plugin.tsx、settings/WorkbenchUpdates.tsx 与 friends 的 History、HistoryEntry、useHistoryWindow、MessageParts、Contacts、Friends、AgentAccess 和样式；tests/e2e/inbox.spec.ts。
- 好友消息以前整表挂载，每次快照都通知观察者。现复用未变化的 JSON 分支、按需订阅，取消已离开会话的分页请求。索引、回复和未读仍由完整数据计算；超过 128 条时按视口挂载并保留选区、搜索命中和键盘焦点。个人会话保留宿主原生渲染。
- S3 子系统：regress-b0 的好友历史、权限、回执等 30/30，补充远距命中上下文后 b1-long 的 600 条滚动、跨屏选择、键盘、调整窗口与实时尾部通过，b1-types 通过。最终同输入 qhist-b0 → qhist-b2（见 history-results.json）：12 页均可检索，命中 597→5→597；600→23 行、6,602→257 个日志子元素，五轮重复快照 3,005→0 次重复格式化。返回列表后两者均零行。中间 b0 的 18 行不作为最终指标。
- 同一 Chromium 页面在测量点的 JS 堆分别为 33,543,644 和 28,779,100 字节，不代表整机或所有 Electron 进程。未显示消息仍保留原文，选中长文本时会暂留选区涉及的行。

## C · 原生窗口
- 实施：impl_020_native。scripts/workbench/desktop 下拆分启动与退出、鉴权、窗口状态、菜单及沙箱预加载，src/desktop/index.ts 区分启动期间正常退出和失败，web/src/plugin.tsx 对接宿主操作，tests/desktop.test.ts 覆盖几何约束。
- 按独立 profile 加锁。恢复缩放前的正常窗口位置并夹紧到可用屏幕，单独持久化窗口几何；启动阶段仅保留退出菜单。菜单通过单向通道向原生界面发四种固定导航命令；预加载不向页面暴露 IPC 或 Node API。关闭时先中止启动、关闭窗口及转发，再等待属于本次的服务。
- S3：首次外部探针把 6666 适配层的 403 当成直连预期；实际直连匿名请求得到 401，没有放宽服务校验。校正探针后 C2 通过 6 项定向测试。隔离 npm run dev 实测已就绪、健康 200、非登录 401；SIGINT 退出 0，两个端口释放，.launch- 临时目录归零、数据保留。安装版的关窗、快捷键和窗口恢复见 D。

## D1 · 自带运行时与只读更新
- 实施：impl_020_packaged_host。scripts/workbench/desktop/{main,packaged}.cjs、src/main.ts、kernel.ts、shared/environment.ts、studio/{index,host}.ts 和 updates/{launcher,runtime}.ts。增加安装专用测试及签名更新兼容性用例。
- 安装版从固定的 runtime/bin/node[.exe] 启动，和工作台共用一棵内核依赖。安装清单 marker 区分源码与专用入口，单实例获锁后才派生进程。登录仅走 IPC。安装版读取用户配置，不允许 .env 重定向已加锁的目录。验签后在私有目录加载工作台，链接到只读安装的依赖，退出清理。
- S3：d10-stage/d10-lease 只读副本登录 303、检查存储和中转健康、IPC 断开退出 0，端口释放。d11-tests 签名、回退和只读更新等 10 项通过，进程测试超时。d11-trace 定位到仅有 IPC 的 Node 子进程断开后发出 exit 0，但未发出 close；改由 exit 及创建失败的 error 分支收尾，仅在本次子进程仍运行时升级终止。d12-tests 覆盖正常退出、启动中取消及缺失 Node 可执行文件，1/1 通过。

## D2 · 发行命令与 Mac 实测
- 实施：impl_020_installers。package.json 与锁文件、scripts/workbench/{dist,distribution-*}.mjs、setup.nsi、tests/package-installers.test.ts。增加 47 项开发锁定条目，没有重锁原有包。隔离 npm ci（d20-ci），运行时按目标平台另作生产安装，Node、许可、Electron 和打包缓存均有固定校验值。
- npm run dist / dist:mac / dist:win 在外部临时目录构建，校验通过再排他写入 dist/installers/，不替换已有文件。单份生产依赖供服务、SDK、DSH、签名更新共用。9 个 CJS 及最小清单组成 app.asar；关闭 RunAsNode、NODE_OPTIONS 和命令行调试，强制 ASAR 与内置完整性。使用品牌图标；无签名账户、自动上传或系统证书操作。
- S3 整合：modified-build 原生握手及构建通过，modified 仍为 15,171 个内核文件、386,663,035 字节。lint、types、tests（162/162，含独立中转和更新）、original-ui（4/4，运行检查、插件和原生个人会话）及菜单事件探针 menu-cli 通过。Windows 专属安装脚本在语法夹具发现未引用的卸载初始化及中间文件名警告后修正（d23）；整合测试中的清单函数接口不变。
- DMG：mac-d21、mac-sha、dmg-install。实测只读挂载与 Applications 链接，复制到隔离安装位置，严格校验本机临时签名。mac-audit 初次把 LICENSE.node 误当动态库，改为检查该文件的官方许可摘要。mac-audit2 核实 0.1.0、arm64、ASAR、图标、原生模块、发行指纹和运行资源；mac-native 用自带的 Node 24.24.0 通过 PTY 等原生能力验证。
- mac-ui1～3：实机桌面只使用自带运行时和临时配置。首次重复启动未建立第二套服务；最大化和还原尺寸跨重启保持。菜单、⌘2、⌘1、⌘N、⌘逗号、弹层内保护、草稿全选及右键菜单实测。关窗、原生菜单退出及 ⌘Q 均以 0 退出，两个端口释放且临时目录清空。mac-empty 在含中文与空格的新目录无 .env、无 DSH、无账号启动，点击「配置 API」可选订阅或自定义，⌘W 正常退出。
- update-stage 在隔离配置中用内存临时签名密钥模拟已确认的发行版本，非真实服务器下载。真实 App 重启后显示「已更新至 0.1.1」，点击「退回上一版」→「确认退回」，当前保持 0.1.1，重启显示「已退回到 0.1.0」。update-restored 记录内置版本、待切换项为空、临时目录为零。观察记录见 interaction.txt。

## Windows 分发与剩余边界
- Windows 的 Electron 归档首次下载中断，使用分段续传及公开镜像，完整 ZIP 与 Electron 锁定的 SHA-256 一致，未修改仓库下载源。win-d23 在 Mac 经 npm run dist:win 和 NSIS 3.13 交叉构建，无上述编译警告。由当前用户安装，有开始菜单、桌面和卸载入口。升级时拒绝覆盖未识别目录、占用中的可执行文件或链接，先暂存再切换；清理仅限预编译文件清单，布局不一致保留旧目录并提示。
- win-sha、win-extract、win-setup 和 win-audit：EXE 为 NSIS Unicode 安装器（x86 引导、asInvoker、长路径），完整解开 15,346 个文件，含卸载器；应用、Node 和 7 个原生扩展都是 x64。图标、版本、ASAR 完整性、内核契约、宿主资源和更新指纹通过静态检查。未在 Windows 真机启动、升级或卸载。
- 可交付的 0.1.0 测试安装包：Spark-Harness-0.1.0-darwin-arm64.dmg（342,182,226 字节）与 Spark-Harness-0.1.0-win32-x64.exe（232,186,115 字节），各有同名 .sha256。Mac 为本地 ad hoc，不是 Developer ID 公证版；Windows 未签名。本次没有公开发行、使用真实模型、修改本机 DSH 或改写仍在使用的工作台。
