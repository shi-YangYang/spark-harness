# 当前 · Spec 044 · 管理台弱网上传
EXISTING，dev 基线 041f5cb 与 origin/dev 一致，origin/main 合并历史不同、文件树一致。按 Spec/Plan 044 末节和 Decision 058，已将管理台整文件 30 分钟硬时限改为分片续传、自动重试、速度和剩余时间展示及回执核对。隔离验证与独立验收通过，含 Chrome 丢回执后重放同一请求的场景。当前修改仅在 dev 工作区，未提交、推送、部署或更改线上数据。上线只需更新中转和管理台。

# 之前 · Spec 023、024 · 钉钉登录
EXISTING，dev 基线 7b80d4c 与 origin/dev 一致，PR #22 已合入 main 3c9c90d，文件树一致，合并历史未同步。用户报告 CD 安装版钉钉授权失败；回调把同一授权码同时放在两个别名下，旧中转提前拒绝。中转兼容无歧义的别名，桌面优先唤起钉钉，保留浏览器回退与原机验证。只用合成身份和隔离中转复测，不登录真实账号。授权分别提交并推送 dev，由用户合并并运行 Deploy Relay 和 Draft Release。

# 之前 · Spec 061 · Windows 签名作业超时
Draft Release #52968661125 下载 Windows 签名输入用时 20 分 12 秒，整个作业达到 30 分钟上限而被取消。总时限改为 60 分钟，下载独立限时 30 分钟，保留所有签名和验签要求。已通过本地定向测试和独立验收，未在 Windows Runner 重跑。用户授权与中转传输修复分开提交、一起推送 dev，合并和手动 CD 由用户执行。

# 之前 · Spec 057 · Deploy Relay 慢速传输
EXISTING，基线 dev fd863fe 与 origin/dev 一致，PR #21 已合入 main 7b75ace，文件树一致，合并历史未同步。Deploy Relay #52961547146 在 SSH 传输阶段退出 255，已确认认证成功，接收字节不足，无新版本落地。按 Spec 057 和 Decision 071 修复接收超时与失败提示，保留原凭据、主机校验和发布边界。
已通过独立验收，neibu 已原子替换部署接收器，预检通过；应用仍为 e6fda99，未重启。用户随后授权提交并推送 dev，不合并、不运行 CD。

# 之前 · Spec 061、044、098 · 整包更新、管理台上传、好友输入
EXISTING，dev 09e4127 与 origin/dev 一致，初始工作区干净。PR #20 已合入 main，文件树相同，合并历史未同步。按用户确认，工作台只随 macOS、Windows 的完整应用更新；中转只接收新版双平台合并包，不兼容旧三段包。Android 独立。控制台所有上传显示真实百分比；电脑端输入框的「选择好友 Agent」及已选好友不再独占一行。按 Spec/Plan 061、044、098 最新补充和 Decision 075 串行实施，隔离验证。本轮已通过独立验收。用户授权将本轮改动提交并推送至 origin/dev，不合并、不运行 CD、不部署、不更改现有发行。

# 之前 · Spec 061 · 发行草稿与 Git 版本标签
EXISTING，dev 0cad0a0 与 origin/dev 一致，初始工作区干净。PR #19 已合入 main，文件树相同，合并历史未同步。见 Spec 061、Plan 061 和 Decision 075 末节。只改以后 CD 的行为：新草稿和 .spark、.apk 核对通过后创建指向本次提交的公开 vX.Y.Z 标签，保留草稿，不补旧标签。用户授权将本轮改动提交并推送至 origin/dev，不合并、不运行 CD、不直接创建标签。

# 之前 · Spec 061 · CD 只保留合并更新和 Android 包
EXISTING，基线 dev 752cc2b，与 origin/dev 相同，起初工作区干净。PR #18 已合入 main，文件树相同、合并历史未同步。按本轮明确决定，手动 main 的 GitHub Releases 草稿仅附签名 .spark 和 .apk，不公开；Actions 成功后也仅保留这两项。见 Spec 061、Plan 061 与 Decision 075 中的两件交付规则。用户授权将本轮微信测试与 CD 改动提交并推送至 origin/dev，不合并、不改历史版本、不运行 CD 或部署。
独立的微信测试数据误报：仅调整 tests/wechat-maintenance.test.ts 中的模拟小程序 ID；按用户授权已将 GitHub Secret Scanning #1 标记为 used_in_tests。无需修改真实凭据、生产逻辑或扫描设置。

# 之前 · Spec 061 · Windows 验签超时
EXISTING，基线 dev 52bf6f5，与 origin/dev 一致，工作区起初干净。PR #17 已合入 main，文件树相同、合并历史未同步。见 Spec 061、Plan 061 末段及 Decision 075。仅修复 Draft Release #52897881484 暴露的验签进程问题。不得更改证书、信任设置或发行策略。用户授权提交本轮修复并推送至 origin/dev，不合并、不重跑 CD、不部署。
验签已按发版、安装前和安装后区分时限，并显式关闭无输入的验证进程标准输入。macOS 上完成进程与拒绝路径验证，尚未在 Windows Runner 上重跑。合入 main 后应手动新建 Draft Release 运行，重试旧任务不会采用新代码。

# 之前 · Spec 061 · Windows 安装包自签名
EXISTING，dev 640fb9b，工作区起初干净，与 origin/dev 相同；PR #16 已合入 main，树相同、合并历史未同步。见 Spec 061、Plan 061 的 Windows 补充，相关 Decision 031、044、075。本轮只改 Windows 发行签名及升级兼容，不动其他平台或中转。用户授权将本轮改动提交并推送至 origin/dev，不合并、不运行 CD、不部署。
按确认直接切换，不发布过渡版。已将独立三年期自签名凭据仅配置到 GitHub 的 main 专用 spark-release，本机不留正式私钥。已接入 Windows 主程序、安装器签名与升级证书核对。开发验证使用临时证书和测试程序，正式 Windows Runner 签发待代码合入 main 后由用户手动运行 Draft Release。

# 之前 · Spec 115 · 微信联系人首发与群消息
EXISTING，dev，保留上轮同步的未提交改动。只修复本轮微信流程中确认的问题，补 CI 回归并复测，不提交、不推送、不部署。用户明确允许本轮使用真实 OpenCode Go 选择工具和多轮对话；只用临时工作区、模拟上游和合成联系人。不登录个人微信、不向真实联系人发送。见 Spec 115 末段及 Decision 129。
已修复无会话好友首发与转发、同群成员定位及提醒、手动未读和已读回执。隔离联调和独立验收通过；同名时先问完整群昵称，补充后只取指定成员的消息。引用回复与私存使用真实 OpenCode Go 复测。微信侧为模拟上游，未验证真实投递或真实撤回。

# 之前 · Spec 114 / 115 · 同步本机内核与微信工具
EXISTING，dev，接手时工作区干净，含此前 38 个本地提交。本次只更新 DSH 0.4.0-rc.2、Unregulated 1.6.1、Easy-Search 0.1.2 和 wx-bridge 3823896 的完整微信工具，不改用量、不加市场。以 Spec 114 和 115 末段、对应 Plan、Decision 128/129 为准。取消针对工具次数、每轮一条、批量操作的 Spark 额外限制，遵循 DSH 当前权限和上游行为。不动源应用、账号、线上环境；仅隔离数据，不登录或发送真实微信，不调用付费模型。需要模拟时间时用隔离时钟，不休眠。本次未获新的 Git 提交推送或部署授权。
已完成同步及独立验收。隔离工作台登录后模型可见 56 项，退出后为 0；已用内置命令行与回环端点验证多步发送和任务回执。未替换安装版或发版。

# 之前 · Spec 115 / 微信工具与连续操作
EXISTING，dev。见 Spec 115、Plan 115 和 Decision 129。优先解决过早耗尽发送机会、工具不可见和流程开销，使用真实 OpenCode Go 和隔离微信数据；不登录或读取个人微信，不对外发送。按模块独立验收后只在 dev 本地提交，不推送、合并或部署。

# 之前 · Spec 023 / 中转管理员密码
EXISTING，dev。见 Spec 023、Plan 023 和 Decision 033。管理员密码取消长度和组合限制，已独立验收。按授权仅在 neibu 现有 `.env` 增加 `SPARK_ADMIN_PASSWORD`，保留旧配置，未重启或部署。本轮仅提交并推送 dev，由用户自行合入 main 并运行 Deploy Relay。

# 之前 · Spec 115 / 同步内置 wx-bridge
EXISTING，dev。已同步本机 wx-bridge 的桌面原生组件与受限队列（ad7c520，后续 d17dcd5 未改这些输入）。见 Spec 115、Plan 115 及 Decision 129。公开基础提交与本机目标得到同一原生源码树。macOS arm64 构建、隔离启动、队列及独立验收通过；未登录微信或实际投递，未运行 Windows CD。用户授权将已验收改动按模块分别提交并一起推至 dev，另打本地 Mac 安装包，不合并、不部署、不发版。上轮 PR #13 已合并，未同步合并历史。

# 之前 · Spec 009 / 034 / 115 · 工作台恢复与订阅体验
EXISTING，dev。各项已独立验收。本地改动未提交、推送或部署，未更改线上凭据。Spec 009 M 只调整聊天报错与管理台窄屏导航，保留历史诊断、第三方错误和用户文本。临时账号实测手机登录不会打断电脑；另一台电脑登录后，旧工作台取消待处理的订阅请求、撤下扫码并回到登录页。

# 之前 · Spec 009 L / 会话可选模型
已完成并独立验收。未配置个人凭据的启动 OpenCode Go 不再出现在会话选择器。隔离实测旧绑定零上游请求，用户明确切换后一次发送成功。

# 之前 · Spec 034 / Android 会话新模型
已完成并独立验收。模拟器实测电脑切到新加入的模型，手机自动识别，保留草稿，手动发送一次只请求一次。定向回归验证翻页抢占也可恢复。

# 之前 · Spec 115 / 扫码回包丢失
已完成并独立验收。首帧身份未就绪前等待，启动回包丢失、通信恢复后可只读找回本页的二维码并取消，保留换号及窗口隔离。只使用隔离微信测试组件，未登录真实微信或发消息。

# 之前 · Spec 009 K / 订阅切换与中断恢复
已完成并独立验收。换钥、重连和手动刷新会清除旧测试结果；已用隔离上游实测重连不重试、换钥不中止已有请求且下次使用新配置。

# 之前 · Spec 009 J / spark订阅命名与手机失败提示
EXISTING，dev。桌面、Android、中转管理端统一显示「spark订阅」，不改已有标识、密钥或用户配置。已修复手机把订阅未开通和额度不足误报为需在电脑检查模型的问题。见 Spec 009 J、Plan J、Decision 015。已使用隔离服务与临时账号验证五类失败提示、恢复和新旧端双向兼容。旧电脑仍返回旧名称；未使用正式密钥，未提交、推送、部署或发版。

# 之前 · Spec 034 / 日常性能与使用体验
EXISTING，dev。沿用上一轮好友、微信、手机草稿与工具边界。用户要求继续两小时，优先减少常用流程中的重复计算、等待与操作。目标与验证见 Spec 034 末尾；隔离目录及临时账号实测，不跨账号缓存或更改权限，不接入新的评测入口，不提交、推送或部署。

# 之前 · Spec 115、034 / 多轮交办与产品流程
EXISTING，dev。按 Spec 115 末尾与 Decision 017、052、129 核对好友交办：开头点名唯一好友时认准本人所指，已绑定的会话不能误投给旧对象。按 Decision 019 对齐受托模型工具清单与现有执行限制。按 Spec 034 与 Decision 048 区分桌面占位页和手机待首发目标。只用隔离账号和数据验证，区分模型选择、实际效果和模拟回执。不添加评测入口、独立记录，不提交、不推送、不部署。

# 之前 · Spec 115 / 全工具辨识与跨模式引导
EXISTING，dev。见 Spec 115 末尾与 Decision 129 补充。学术引用兼容见 Spec 058 与 Decision 128 补充。已用真实 DeepSeek 排查工具声明、参数与回执；修复模式指引、微信最小权限与范围、好友交办和引用结果兼容。系统控制、持续任务和真实外发不执行，验收区分模型选择、隔离工具执行和模拟回执。不新增评测入口，不触及真实微信、外部投递、安装版、Git 写入或部署。

# 之前 · Spec 115 / 微信登录引导和模型调用
EXISTING，dev。未登录时仅本机本人标准会话可获得按需登录指引。已通过真实 DeepSeek 与隔离微信数据的调用测试及独立验收，见 Spec 115。未读取真实聊天或发消息，未提交、推送或部署。

# 之前 · Spec 115 / 微信消息与附件的本机保存
EXISTING，dev。按 Spec 115、Decision 129，三档均可按需保存至内置 DSH 的账号目录。工作区导出仍需写权限，发送仍需完全权限。S3 隔离验证和独立验收已通过；未接触真实账号、未替换安装版、未提交推送或部署。

# 之前 · Spec 115 / 微信侧栏和会话权限
EXISTING，dev。按补充的 Spec 115、Decision 129，原生侧栏紧邻 Easy-Search，微信工具服从宿主当前会话权限，不增加第二次确认。保留既有 DSH 及微信改动。S3，仅隔离验证，不触碰真实账号、不替换安装版、不操作 Git 写入或部署。已通过独立验收，见 Spec 115。以下为历史记录。

# 当前 · Spec 114 / 同步本机 DSH 0.4
EXISTING，dev。按 Decision 128、Spec 114 对齐桌面、SDK 和两个内置插件。遵循 Decision 036、074、076，S3。只更新项目，不改个人安装或偏好，不提交、推送、发版或部署。受托任务已按回合保留目录边界，独立复验通过，见 Spec 114 验收。以下为历史记录。

# 当前 · Spec 008 / 空会话的已读回归
EXISTING，dev。PR #10 已通过连续缩放，另有空会话检查和 Spec 066 不符。只调整 Spec 012 D2b 的测试前置断言，见 Spec 008 末尾，S1。验收后推送 dev，获准关闭本次创建的失败 PR 并新建 PR 检查，保留用户合并权。

# 当前 · Spec 008 / 11A 后续 · 好友聊天连续缩放
EXISTING，dev。修复 PR #9 的 Playwright 2/4，按 Spec 008 末尾补充与计划执行，沿用 Spec 085、107 和 Decision 044、073。S2，仅修改好友历史滚动与对应浏览器用例。独立验收后推送 dev，创建 dev → main PR 并跟到 CI 通过；用户合并，不部署、不发版。以下为历史记录。

# 当前 · Spec 113 / Android 窄屏字号随窗口等比缩小
EXISTING，dev。400dp 及以上维持原字号，窄屏按窗口宽度等比缩小，保留系统字体设置和触控范围。 见 spec-113-android-window-typography 的规格与计划，依据 Decision 059，Spec 045、047、089、093、105、108，Decision 127。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 112 / 明确区分刚收到的新邀请和上一条拒绝回执
EXISTING，dev。让同一账号的新邀请替换旧拒绝提示，维持原位置和焦点。 见 spec-112-desktop-renewed-invitation-label 的规格与计划，依据 Decision 080，Spec 017、094、106、111。S1，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 111 / 看见同一好友随后发来的新申请
EXISTING，dev。旧回执不恢复旧操作；同一账号立即发来的新邀请在下一次确认同步后无需关窗重开。 见 spec-111-desktop-immediate-reinvite 的规格与计划，依据 Decision 080，Spec 017、066、077、090、094、106。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 110 / 中文称呼后可直接申请或改选好友
EXISTING，dev。明确 @账号 后使用中文标点或换行仍能原地申请；手动改选只换账号，不改文字。 见 spec-110-desktop-chinese-address 的规格与计划，依据 Decision 022、079、080，Spec 013、017、038、066、095、097。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 109 / 短窗口查找聊天记录时能看到匹配原文
EXISTING，dev。好友收回访问后短窗仍能查到并看清此前答复，长草稿和待处理的请求保留。 见 spec-109-desktop-restricted-search 的规格与计划，依据 Decision 080、098，Spec 017（H14、H15）、075、085、088、104、105、107。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 108 / 手机等来的长答复也从第一行开始
EXISTING，dev。Android 在当前对话等到长回复时从第一行开始看，不改变短消息、阅读确认和草稿。 见 spec-108-android-live-answer 的规格与计划，依据 Decision 086、098、101、121，Spec 072、074、079、084、086、093、105、107。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 107 / 等来的长答复从开头接着读
EXISTING，dev。停在提问处等来的多屏答复从标题开始显示，短消息仍自动跟随。 见 spec-107-desktop-live-answer 的规格与计划，依据 Decision 022、086、094、098，Spec 017、080、085、092，Decision 121。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 106 / 处理普通好友申请后不再重复显示刚处理的操作
EXISTING，dev。连续处理普通好友邀请时，不会再次落到已同意或拒绝的旧行。 见 spec-106-desktop-contact-decisions 的规格与计划，依据 Decision 080，Spec 017、065、066、077、090、094、100。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 105 / 收回授权后仍能回看已有的答复
EXISTING，dev。申请、取回原稿与回看历史在授权撤回后的小窗里都可用，不用重新申请才能看到旧答复。 见 spec-105-mobile-restricted-history 的规格与计划，依据 Decision 083、085，Spec 067、072、075、079、084、089、096。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 104 / 申请前后都能从好友对话按 Esc 返回
EXISTING，dev。桌面申请和等待时仍能按 Esc 回到刚才的好友，不会触发新的申请或发消息。 见 spec-104-desktop-friend-back 的规格与计划，依据 Decision 080，Spec 017、066、078、088、095、100、101。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 103 / 手机在列表顶部时直接看见最新回复
EXISTING，dev。手机在好友列表顶端等回复时直接显示最新联系人，滑到别处时保持原有读位。 见 spec-103-android-contact-position 的规格与计划，依据 Decision 083、087、101，Spec 069、073、083、087、091、102。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 102 / 新消息到达时留住正在看的好友
EXISTING，dev。其他好友的新活动不会把正在浏览的通讯录顶回第一行，键盘选中谁就仍能看见谁。 见 spec-102-desktop-contact-position 的规格与计划，依据 Decision 080，Spec 017、066、078、088、100。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 101 / 好友聊天不再把非发送组合键当成发送
EXISTING，dev。好友聊天不把个人输入框里的非发送组合键当成提交，保留普通回车和换行。 见 spec-101-desktop-draft-enter-gestures 的规格与计划，依据 Decision 080，Spec 017、066、078、088。S1，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 100 / 一位好友离开时，保留正在查找的另一位好友
EXISTING，dev。移除旧关系时，保留已转到通讯录的搜索和仍可操作的焦点，继续打字与按回车不串人。 见 spec-100-desktop-directory-search-continuity 的规格与计划，依据 Decision 022、080，Spec 017、066、078、088、090。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 099 / 好友模式展开后先看到人和答复
EXISTING，dev。已展开的好友工具先呈现可读内容，原始轨迹按需查看，不增加操作与委托。 见 spec-099-desktop-friend-receipt 的规格与计划，依据 Decision 021、022、052，Spec 010、013、038、080。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 098 / 回看个人会话时看清当前委托给谁
EXISTING，dev。好友模式的收件栏遮挡下层消息，回看时仍能看清当前对话对象。 见 spec-098-desktop-friend-dock 的规格与计划，依据 Decision 022、080，Spec 010、013、017、066、095、097。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 097 / 好友模式已经指名时直接申请访问
EXISTING，dev。好友模式已明确收件人时可原地申请，草稿仍在，获准不等于发送。 见 spec-097-desktop-addressed-request 的规格与计划，依据 Decision 022、079、080，Spec 010、013、017、038、065、066、068、095。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 096 / 旧好友已移除时能直接回到列表
EXISTING，dev。已失效的好友对话只引导回到列表，不让用户刷新一个不再存在的关系。 见 spec-096-mobile-friend-unavailable 的规格与计划，依据 Decision 081、083、085，Spec 067、071、075、076、083、087、091。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 095 / 申请权限后仍能在原选择器里继续操作
EXISTING，dev。好友模式和分享选择器发起申请后，搜索仍然可用，获准后方向键可继续选择。 见 spec-095-desktop-picker-requests 的规格与计划，依据 Decision 022、080，Spec 017、066、068、078、088、090。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 094 / 第一位好友已发来邀请时直接引导查看
EXISTING，dev。桌面没有好友但有待收申请时将「查看申请」放到页面中央，收到前后都只保留一处对应入口。 见 spec-094-first-invitation 的规格与计划，依据 Decision 080、082，Spec 017、066、068、077、090。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 093 / 手机上读清 Agent 答复中的表格
EXISTING，dev。手机上的 Agent 表格按列排版，适合小屏查看，保留复制所需的原文。 见 spec-093-android-agent-table 的规格与计划，依据 Decision 022、045、086，Spec 014、074、080、081、082、084、092。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 092 / 电脑好友答复里的排期和对比表直接对齐
EXISTING，dev。电脑把好友 Agent 回复里的明确表格排成对齐的行列，查找和复制仍按原文。 见 spec-092-desktop-agent-table 的规格与计划，依据 Decision 022、080，Spec 014、017、080、085。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 091 / 打开好友时只向电脑核对这一位
EXISTING，dev。Android 进入已有好友对话和从分页返回时按关系核对一位联系人，不再重复读取整页预览。 见 spec-091-mobile-friend-direct-lookup 的规格与计划，依据 Decision 045、083、087、101，Spec 069、073、083、086、087。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 090 / 连续处理好友访问申请时保留键盘位置
EXISTING，dev。处理完一条访问申请后，焦点停在相邻申请的身份上，Tab 可继续查看，不自动作出决定。 见 spec-090-desktop-requests-focus 的规格与计划，依据 Decision 079、080、082，Spec 017、065、066、068、077、078、088。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 089 / 小窗里仍能看清好友草稿和发送条件
EXISTING，dev。手机好友草稿在授权变化和高度不足时保持可读、可编辑，发前仍需主动修改。 见 spec-089-mobile-friend-input-height 的规格与计划，依据 Decision 045、059、081、085，Spec 045、052、067、074、075。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 088 / 获准使用 Agent 时不抢走正在输入的内容
EXISTING，dev。电脑收到对方许可时原地解锁编辑器，不劫持搜索、查找或弹窗中正在进行的输入。 见 spec-088-desktop-friend-focus 的规格与计划，依据 Decision 022、080，Spec 017、066、068、078。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 087 / 手机只在好友变化时刷新
EXISTING，dev。复用既有同账号事件通道，让可见好友列表和会话按变化刷新，旧版继续按原方式运行。 见 spec-087-mobile-friend-events 的规格与计划，依据 Decision 045、047、081、086、087，Spec 031、033、067、069、072、073、076、083、084、086，Decision 101。S3，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 086 / 手机回看时保留原消息，不用不相邻的新页替换
EXISTING，dev。手机回看遇到跨页的新消息时不替换眼下正文，用户主动回最新时切换到最新的一页。 见 spec-086-mobile-reading-gap 的规格与计划，依据 Decision 045、086、087、098，Spec 017 H9、072、073、079、084。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 085 / 电脑进入好友对话也从第一条未读的开头看
EXISTING，dev。桌面首次进入时显示完整未读的开头，沿用既有回到最新操作与可见确认规则。 见 spec-085-desktop-unread-start 的规格与计划，依据 Decision 020、022、086、098，Spec 017、080、084。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 084 / 手机打开好友对话从第一条未读开始看
EXISTING，dev。手机打开好友会话时，已加载的未读从第一条的开头显示，不再先看到末段或自己发的长消息。 见 spec-084-mobile-unread-start 的规格与计划，依据 Decision 045、086，Spec 072、074、079，Decision 098。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 083 / 手机切回 Spark 后继续刚才的好友搜索
EXISTING，dev。在同一电脑的短暂重连后延续好友搜索，精确定位原关系，重新核实状态。 见 spec-083-mobile-contact-return 的规格与计划，依据 Decision 045、083、087，Spec 069、071、073。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 082 / 手机不再把含反引号的答复显示为空白
EXISTING，dev。消除手机把行内反引号短答复误当作代码开栏导致的空白；保留多层示例和未完成的代码。 见 spec-082-mobile-code-answer 的规格与计划，依据 Decision 045、086，Spec 074、079、081。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 081 / 手机好友列表一眼看清最后是谁说的
EXISTING，dev。手机好友保持一行预览，能区分四种发言来源，草稿优先，Agent 预览以内容开头。 见 spec-081-mobile-friend-preview 的规格与计划，依据 Decision 045、081，Spec 069、071、074、075、080。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 080 / 桌面好友 Agent 的答复按内容排版
EXISTING，dev。电脑好友 Agent 的文字答复按内容排版，保留原文查找、复制和隐私边界。 见 spec-080-agent-answer-format 的规格与计划，依据 Spec 014、017、074，Decision 022、080，Decision 094。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 079 / 手机短暂误入好友对话不消掉未读
EXISTING，dev。手机好友已读与电脑一样等待 300 毫秒连续可见，快速返回保留提醒。 见 spec-079-mobile-reading 的规格与计划，依据 Decision 045、086，Spec 017、070、072、074。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 078 / 好友搜索按回车进入明确的会话
EXISTING，dev。桌面搜索确定唯一好友后按回车直接开聊，不自动发消息或申请。 见 spec-078-directory-keyboard 的规格与计划，依据 Spec 017、066、068，Decision 080。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 077 / 好友申请直接打开有内容的方向
EXISTING，dev。桌面好友申请有收到的先处理，否则直达已有的已发送；打开后不因列表变动跳转。 见 spec-077-request-entry 的规格与计划，依据 Spec 011、017、066、068，Decision 080、082。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 076 / 手机刷新恢复后收起过期错误，不覆盖用户正在处理的问题
EXISTING，dev。数据自动恢复后消除旧的刷新错误；后台忙不覆盖用户正在处理的其他错误。 见 spec-076-mobile-refresh-feedback 的规格与计划，依据 Decision 045、047、081，Spec 070、073。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 075 / 暂时不能发送时允许本人取回好友草稿
EXISTING，dev。手机在好友授权失效时仍可由本人手动取回原草稿，不必为了文字重新申请。 见 spec-075-friend-draft-recovery 的规格与计划，依据 Spec 017 H3、067、071，Decision 081、085。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 074 / 手机好友对话紧凑展示，按问题跟进回复
EXISTING，dev。手机好友消息不重复引用原问题，按关联显示未收到回复的提问，复制不再独占一行。 见 spec-074-friend-transcript 的规格与计划，依据 Decision 022、045、086，Spec 014、072。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 073 / 好友对话空闲时不反复下载正文
EXISTING，dev。已打开的手机好友对话优先核对当前联系人和消息位置；正文未变时不反复下载。 见 spec-073-friend-idle 的规格与计划，依据 Decision 047、081、083、085、086，Decision 087。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 072 / 手机不跨过尚未加载的好友未读
EXISTING，dev。手机只按可见来信确认已读；有更早未读时提供按页定位，不再跨页清空提醒。 见 spec-072-friend-unread 的规格与计划，依据 Decision 045、047、081、083，Spec 070，Decision 086。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 071 / 手机原样重试只对应一个好友任务
EXISTING，dev。手机发送标识跟随原草稿，不自动重发；授权换代时保留文字，须修改后才能提交。 见 spec-071-friend-intent 的规格与计划，依据 Decision 045、047、080、081、083，Decision 085。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 070 / 手机读过的好友回复在重访后正确清除未读
EXISTING，dev。区分手机已尝试和已确认的已读位置；弱网失败后重访可恢复，无需用户操作。 见 spec-070-friend-receipts 的规格与计划，依据 Decision 045、047、081、083。S2，按模块独立验收后仅本地提交；不推送、不部署、不替换安装版。独立验收已通过，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 068–069 / 回到同一好友
EXISTING，dev。桌面在已发送获准和粘贴已有账号时可以直接打开原对话（Decision 082、Spec 068）；Android 经本人电脑查找当前好友（Decision 083、Spec 069）。沿用 Decision 079–081 的单向授权，不增加私信、审批能力和消息同步。保留 062–067 及其他既有改动。隔离副本实施与独立验收，仅交本地工作文件，不提交、推送、部署或替换安装。两项均经独立验收，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 065–067 / 好友协作
EXISTING，dev。用户选择站内一键申请，在电脑查看风险并决定。中转和 SDK 见 Spec 065、Decision 079，桌面统一入口见 Spec 066、Decision 080，同账号 Android 仅发起见 Spec 067、Decision 081。 保留 Spec 062–064 本机改动。仅本地修改，不提交、推送、部署或替换安装。三项均经独立验收，见对应 acceptance.md。以下为历史记录。

# 当前 · Spec 064、063 / 全套测试与工作台优化
EXISTING，dev。见 Spec 064、Decision 078；同时保留 Spec 063 的设置竞态修复和 Spec 062 未提交的本机同步。用量总览只取汇总，兼容旧版完整报告与手机协议。不提交、不推送、不部署、不替换安装版。两项均经独立验收，见对应 acceptance.md。以下为历史记录。

# Spec 063 / 全套测试与首次打开设置
EXISTING，dev。见 Spec 063、Decision 077。保留 Spec 062 未提交的本机同步，以真实工作台验证并修复就绪竞态，优化重复操作。不提交、不推送、不部署、不替换安装版。以下为历史记录。

# 当前 · Spec 062 / 本机 DSH 版本同步
EXISTING，dev。Spec 062、Decision 076。当前实施范围为精确同步 0.3.0-rc.5 和 Unregulated 1.5.5，搜索为本机已启用的 Easy-Search 0.1.0，不加 Free-Search。保留用户选择和权限，不提交、不推送、不部署，不操作独立安装版。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 061 / 精简发行附件
EXISTING，dev。见 Spec 061、Decision 075。草稿与本地发行不写出单独的校验文件，保留签发与摘要核对。本轮不提交、推送、打包上线或部署。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 060 / 按本机版本升级 DSH
EXISTING，dev。见 Spec 060、Decision 074。按已核对的 DSH 0.3.0-rc.4、dsh-unregulated 1.5.1 与 Easy-Search 0.1.0 更新 Spark 工程，保留既有授权、数据和 Easy-Search。仅在隔离副本实施；不修改个人安装版、插件仓库或服务，不提交、推送、发版或部署。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 059 / PR 检查提速
EXISTING，dev。见 Spec 059、Decision 073，承接 Decision 044。保留首次 PR 检查和 CI 名称，文档轻检、纯桌面省去 Android、浏览器四组并行，其他范围默认全检。保留先前 Easy-Search。本轮不提交、推送、合并、发版或部署。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 058 / 内置 Easy-Search
EXISTING，dev。见 Spec 058、Decision 072。在隔离副本接入本机同版本的搜索插件，保持个人配置可编辑和好友工具边界。只交付 Spark 的源码，不改个人 DSH、安装版或线上服务。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 057 / 一键部署中转站
EXISTING，dev。见 Spec 057、Decision 071。仅加手动 main 的 Deploy Relay，中转、下载页、管理台一起更新；直接 SSH，失败回退。实施仅在隔离副本，协调者验收后负责本地提交、与此前 25 个提交一起推送 dev 及一次性连接配置。用户自行合并和首次运行。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 056 / 电脑与手机各限一台
EXISTING，dev。用户撤回同类多设备并行，改为电脑和手机各保留最后一次成功登录。不做聊天同步或远程指定设备退出。见 Spec 056、Decision 070。实施仅在隔离副本；验收后由协调者在 dev 本地提交并仅部署 neibu 中转本次改动。不推送、不发版、不替换安装版。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 055 / 中转站入口
EXISTING，dev。见 Spec 055、Decision 069。普通访问 / 直达 /download/，管理台 /myadmin。仅在本机隔离副本实施；协调者负责验证归档、dev 本地提交和限定路由变更的 neibu 部署。不得推送、修改认证与数据或部署其它变更。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 054 / 切换自定义模型配置方式
EXISTING，dev。见 Spec 054、Decision 068。解决从快速配置进入高级协议时的文案与焦点问题。不要转移输入值或新增确认。 用户要求五小时跨端体验与稳定性迭代，按模块独立验收后在 dev 分别本地提交，不推送、不部署、不替换安装版。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 053 / 说明会话用量的统计范围
EXISTING，dev。见 Spec 053、Decision 067。仅调整实际消耗 Token 的已有按需说明和同文断言，无计价改变。 用户要求五小时跨端体验与稳定性迭代，按模块独立验收后在 dev 分别本地提交，不推送、不部署、不替换安装版。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 052 / 手机弹窗中的输入与确认
EXISTING，dev。见 Spec 052、Decision 066。基于 AVD 屏幕而非仅凭 UI 树判断是否可见；保留用户明确确认与已有权限。 用户要求五小时跨端体验与稳定性迭代，按模块独立验收后在 dev 分别本地提交，不推送、不部署、不替换安装版。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 051 / 登录页的输入连续性
EXISTING，dev。见 Spec 051、Decision 065。仅处理登录账号草稿与可用高度，不扩大密码或其他敏感信息的持有范围。 用户要求五小时跨端体验与稳定性迭代，按模块独立验收后在 dev 分别本地提交，不推送、不部署、不替换安装版。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 050 / 小屏下载信息排版
EXISTING，dev。见 Spec 050、Decision 064。仅限公开下载卡片窄屏断行，保留 054、058 的焦点和交互要求。 用户要求五小时跨端体验与稳定性迭代，按模块独立验收后在 dev 分别本地提交，不推送、不部署、不替换安装版。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 049 / 桌面用量的真实空状态
EXISTING，dev。见 Spec 049、Decision 063。沿用 049、055、057，本次处理桌面用量空态与部分读取的展示。 用户要求五小时跨端体验与稳定性迭代，按模块独立验收后在 dev 分别本地提交，不推送、不部署、不替换安装版。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 048 / 模型配置的编辑与恢复
EXISTING，dev。见 Spec 048、Decision 062。决策 049、056 继续有效，聚焦普通刷新导致的编辑丢失与操作层级。 用户要求五小时跨端体验与稳定性迭代，按模块独立验收后在 dev 分别本地提交，不推送、不部署、不替换安装版。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 047 / 横屏键盘下的消息编辑
EXISTING，dev。见 Spec 047、Decision 061。本模块基于 Android 14 窄屏加大字号的横屏复现；保留 045、048、052、059 的功能约束。 用户要求五小时跨端体验与稳定性迭代，按模块独立验收后在 dev 分别本地提交，不推送、不部署、不替换安装版。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 046 / 桌面入口与设备状态
EXISTING，dev。见 Spec 046、Decision 060。关注入口、运行检查与设备短时故障。保留 046、049、050、051 的功能与安全边界。 用户要求五小时跨端体验与稳定性迭代，按模块独立验收后在 dev 分别本地提交，不推送、不部署、不替换安装版。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 045 / Android 会话与小屏操作
EXISTING，dev。见 Spec 045、Decision 059。沿用 045、048、049、053，优先处理 Android 编辑、阅读和小屏用量。 用户要求五小时跨端体验与稳定性迭代，按模块独立验收后在 dev 分别本地提交，不推送、不部署、不替换安装版。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 044 / 中转管理和公开下载
EXISTING，dev。见 Spec 044、Decision 058。沿用 046、048、054，聚焦中转管理和下载。 用户要求五小时跨端体验与稳定性迭代，按模块独立验收后在 dev 分别本地提交，不推送、不部署、不替换安装版。独立验收通过，见 acceptance.md。以下为历史记录。

# 当前 · Spec 043 / Token 用量下方汇总
EXISTING / dev。见 Spec 043 和 Decision 057。用户确认实际消耗含缓存读取，下方显示完整值；按需匿名取 OpenRouter 整份公开价格，本地估算，离线用内置价。独立复验通过，见 acceptance.md。本次仅在 dev 单独本地提交，不推送、部署或替换安装版。以下为历史记录。

# 当前 · Spec 042 / 模型设置与连通性
EXISTING / dev。见 Spec 042、Decision 056。用户确认「测试连通性」仅在点击时向所选模型发一次极短请求；获取模型不触发推理。用本机隔离服务及 macOS 开发版验证，独立验收通过，见 acceptance.md。用量和模型分别本地提交，不推送、不部署、不替换安装版。以下为历史记录。

# 当前 · Spec 041 / 桌面用量总览
EXISTING / dev。见 Spec 041 和 Decision 055。移除桌面明细和 CSV，四个范围一起筛选指标和图，默认全部。独立验收通过，见 acceptance.md。用户指定分项提交到本地 dev，不推送、不部署或替换安装版。以下为历史记录。

# 当前 · Spec 040 / 下载页安装说明焦点
EXISTING / dev。见 Spec 040、Decision 054。仅修复下载页说明弹窗关闭后抢走新焦点的问题，独立验收后逐项本地提交，不推送或部署。以下为历史记录。
本地实现与独立验收已完成，见 Spec 040 acceptance.md。关闭安装说明后保留用户已选中的新平台，通常的焦点归还不变。

# 当前 · Spec 039 / Android 归档反馈
EXISTING / dev。见 Spec 039、Decision 053。全功能测试发现归档成功提示残留到个人页和聊天页，仅修复此问题，独立验收后单独本地提交，不推送或部署。以下为历史记录。
本地实现与独立验收已完成，见 Spec 039 acceptance.md。归档和恢复不再遗留跨页面成功提示，确认与失败处理不变。

# 当前 · Spec 038 / 好友模式工具边界
EXISTING / dev。见 038 和 Decision 052。全量测试发现的产品问题按原功能逐项修复、独立验收和本地提交。不要推送或部署。以下为历史任务。
本地实现与独立验收已完成，见 Spec 038 acceptance.md。好友模式只提供原有三项好友工具，无生产操作。

# 当前 · Spec 037 / 登录设备在线状态
EXISTING / dev。参阅 Spec 037、Decision 051。按登录显示各设备在线与离线，不恢复手机开关；保留原有修改，未授权提交、推送、部署。以下为历史记录。
本地实现与独立验收已完成，见 Spec 037 acceptance.md。登录设备按各自的在线状态展示，未部署或提交。

# 当前 · Spec 036 / 同账号手机自动接入
EXISTING / dev。参阅 Spec 036、Decision 050。删除设备管理的连接开关和状态区；保留旧设备名与同账号隔离。不提交、推送、发版或部署。下列为旧任务。
本地实现与独立验收已完成，见 Spec 036 acceptance.md。保留电脑名称，忽略旧启停值，未部署或提交。

# 当前 · Spec 035 / 设备、模型与个人用量
EXISTING / dev。参阅 Spec 035 和 Decision 049；追加当前账号登录设备列表、去除电脑等技术编号；保留 032–034 工作，不提交、推送或部署。以下为历史任务。
本地实现与独立验收已完成，见 Spec 035 acceptance.md。保留用户既有设置、权限与历史工作，不操作已安装的应用或线上发行。

# 当前 · Spec 034 / 日常使用体验
EXISTING，dev，参见 Decision 048、Spec 034。用户确认至少五小时，Android、电脑工作台、中转站管理与下载页都系统优化；手机新会话先写，第一次发送时才创建。保留原有的全部本地修改、提醒和权限边界。本轮未授权提交、推送、部署或发布，以下为历史任务。
已完成本地迭代与独立验收。Android 首发、电脑好友与检查、管理台、下载页见 Spec 034 acceptance.md。测试使用本地中转、受控模型和 Android 14 模拟器；不是线上版本。保留 Spec 032、033 的已有工作，未提交、推送、部署或发版。

# 当前 · Spec 033 / 手机接续与任务提醒
EXISTING，dev，保留 Spec 032 本地改动。见 Decision 047、Spec 033。用户已确认自家中转、主动开启后的一条常驻提醒、电脑连接仍默认开启。电脑单独聊天不新增同步。仅隔离实现及验证；未授权 Git 写操作、部署、签发或更换任何正式包。以下为过往任务。
本地改动已独立验收，包含电脑按需接续、Android「我的 → 任务提醒」和双语说明。测试为 Android 14 模拟器与隔离中转，使用受控模型，不代表线上安装包已更新。保留 Spec 032 未提交修改，待用户审阅。未提交、推送、部署或发版。

# 当前 · Spec 032 / 登录、下载与产品界面
EXISTING，dev，S3（构建白名单），见 Decision 046 和 Spec 032。删除手机、桌面、中转界面的中转地址，清理不必要的实现术语，下载说明跟随实际登录方式。精简 Android 登录页，移除副标题与手动刷新，自动低频读取可用登录方式。保留配置、管理员复制和必要风险提示。仅本地实现及模拟器演示，不涉及生产部署、正式签发或 Git 写操作。下方授权均为旧阶段记录。
本轮独立验收通过，见 Spec 032 acceptance.md。模拟器已运行独立预览版，线上下载包未替换。dev 工作区待用户审阅，未授权提交、推送或部署。

# Spec 031 / 手填 Android 编号
EXISTING，dev，S3，见 Decision 045 和 Spec 031 末节。自动编号方案已经取消，没有提交或部署。仅正式发行强制输入 Android 编号，保持桌面单独构建与 Android 调试正常。用户指定正式首版 0.1.0 / 1，授权本机实际打包，用三端新包一次替换中转旧测试包，验证下载后清理旧文件；不中断服务，不改账号或密钥。仅提交并推送 dev，GitHub 合并和发版由用户执行。已完成正式签发和三端切换，旧中转安装包已清理，线上下载现为 0.1.0 / 1。后续发行需同时提高版本号和 Android 编号。下方是旧阶段记录。

# Spec 031 / 指定发行版本
EXISTING，dev，S3。参见 Decision 045 和 Spec 031 末节。Actions 选择 main 后填写 version 和可选 android_version_code，本地用 --version 与 --android-version-code。中转以 APK 内实际编号防止升级倒退，旧包仍可下载。用户仅授权本次部署 neibu 中转服务并提交推送 dev，未授权合并、触发 CD 或上架任何测试包。独立验收通过，中转已部署，现有安装包未变。下方是旧阶段记录。

# Spec 031 / 下载页和 Android 首次上架
EXISTING，dev，见 Decision 045 和 Spec 031 末节。公开安装说明只提钉钉，不展示校验值。保留管理端校验、认证和已有桌面下载。Android 正式包改为本机和受保护的 spark-release 共用同一新身份（V2），既有签名不覆盖。后续升级必须沿用 V2 并提高版本号。不得提交密钥或密码。
Android 0.1.2 已上架，公网下载与本地正式包一致；Mac 和 Windows 0.1.1 下载未改。登录方式未改，提示文案不等于已启用钉钉。本次授权为上架正式 APK、部署下载页和提交推送 dev；合并与 GitHub 手动发版由用户操作。以下为历史记录，不沿用当时的操作授权。

# Spec 031 / 0.1.2
EXISTING，S3，见 Decision 045 与 Spec 031 末节。dev 上原 0.1.1 工作区已通过本地验收。本轮处理同名工作区、失效后重新选择、三端版本对齐、安装和中转交付。用户已单独授权 commit + push dev、无备份直装 Mac、升级中转并上架。不得代合并、触发 CD、替换认证数据或上架调试包。以下旧阶段权限记录仅描述当时状态。
0.1.2 源码独立验收通过；中转已升级，Mac 已直装，双端 0.1.1 新装下载生效。Android 正式包与桌面在线更新等待用户合并后手动 CD。Git 提交和推送状态以实际引用为准。

# Spec 031 · Android 工作台
EXISTING，dev，承接本地 Spec 030 工作区。见 Decision 045、specs/spec-031-android-workbench/。仅 Android，同一个团队账号连接本人在线电脑，不配对；沿用电脑上的会话、模型、工作区、文件、工具确认、好友 Agent 和用量。电脑负责执行，手机不管理密钥、不远控系统。APK 在手动 main 草稿和中转站下载页独立分发。按 plan 串行实施，S3，隔离临时账号、模拟器和受控模型，独立验收。首次 Android 签名已配置到 GitHub spark-release；不要重新生成或覆盖。无提交、推送、合并、运行正式 CD 或生产部署授权。
独立验收通过，见 Spec 031 acceptance.md。当前版本 0.1.1，Android versionCode 1002。已验证本地构建、模拟器、临时签名和中转分发，尚未正式发版、部署或提交推送。正式升级沿用现有身份。

# Spec 030 · 安装包统一与手动草稿
EXISTING，Decision 044。开发基线 dev 和 origin/dev 同为 f6e18a9；PR #4 已开，CI 通过。origin/main 为 d25df15。当前未授权提交、推送、分支同步或远程发布。

本地与 CD 共用团队安装配置，保持本地独立构建。默认读取 GitHub 仓库变量，也可显式传入相同的地址与公钥。配置不全不出包。仅创建 PR 时自动运行 CI；手动 main 运行 CD 生成完整双平台安装包、合并更新包和校验文件。

GitHub 初始发行设置已完成：spark-release 限 main，发行私钥只保存在环境 Secret，仓库变量提供团队地址和安装包公钥。不公开实际值，不触碰生产配置。尚未运行正式 CD。

## 当前：管理员上传与公开下载
Spec 030 末节和 Decision 044 末节取代旧的中转验签约束。后台允许直接上传 .dmg/.exe 和一份合并 .spark；中转不验签，客户端仍验签，前台独立下载页仅 Mac 和 Windows。隔离开发与验证，不提交、不推送、不部署。
独立验收及慢速下载返工均通过，见 Spec 030 验收记录。公开安装包支持断点续传；使用随附容器时需同时更新中转和 Caddyfile，管理和旧更新时限不变。

# Spec 019 D · macOS 一体化标题栏
承接 dev 019fccc，Decision 043，独立验收 PASS。macOS 采用系统三色按钮与侧栏开关同行、品牌在下的布局。Web Profile 快捷键服务就绪后启用 Mac 标记。隔离窗口实测标题行从 32 点降至 0，收展、全屏、拖动和登录输入正常。其他平台保留原窗口样式，未做实机测试。未操作用户原有窗口或本机 DSH，仅本地提交，不打包、不推送。

# Spec 014 H · 好友聊天权限提示
dev 485ae79。输入框提示改为「姓名未开启权限」，无独立姓名时用「对方」。本次及后续同类提示不使用账号 ID 称呼好友。保留同名辨识、复制开通说明和实际授权逻辑。

# Spec 029 · 桌面应用标识与本机开发账号
追加 D（Decision 042），承接 dev 72f80b8，独立验收 PASS。两平台 npm run dev 无需解压或配置即可使用本机测试账号 111 / 111，显式自定义开发身份优先，不重置已有账号。已用空目录验证实际表单登录；编译版和独立中转测试库均未创建该账号，未在 Windows 真机运行。

EXISTING，dev，承接 9d01c19。A 修正开发 Dock 图标和系统名称（Decision 039，840fd13）。B 在源码开发的本机中转提供 111 测试账号（Decision 040，8c24450），本机初始化后配置只留账号名，保留个人工作区免登录及生产认证边界。C 同步 Windows 应用标识、图标与开发账号配置说明（Decision 041），已核对真实 x64 资源和模拟启动，未在 Windows 真机运行。三部分分别独立验收 PASS，按功能本地提交。未改内核、原 Electron、正式账号、旧安装包和生产服务；不打包、不发布、不推送。

# Spec 028 · 企业团队与好友
EXISTING，dev，承接 12f92ed。用户选择同一企业通过钉钉登录过的启用账号互见，走原好友申请，不自动授权。A 中转、工作台协议与独立中转构建；B 团队/好友入口和名单。见 Decision 038。A（32ca4eb）、B 分别独立验收 PASS。本地独立中转及锁文件已对齐到 0.1.1；双端验证成员增减同步、好友申请及无自动授权。未重制桌面安装包。只用隔离身份、数据库和回环服务。实施和验收分离，分阶段本地提交；不推送或部署。

# Spec 027 · 开发桌面免团队登录
独立验收 PASS。源码使用独立 development/ 目录，个人工作区直接打开，团队操作按需登录；编译与安装版仍有登录门禁。见 Decision 037。dev 按功能本地提交，不推送、不部署。

# Spec 026 · 将 dsh-unregulated 核心内置到内核
独立验收 PASS。默认内核现已包含 dsh-unregulated 1.4.1 的完整宿主补丁表、随包提示词、拒绝重试（含洗稿与调参/排除）和审计；不再只是只读诊断。
内核默认通过 dsh-base 插件行绑定 `spark-harness-unregulated`，无 Unregulated 页面、工具、路由、启停、换包或自更新；旧 prompt-state/state 关闭状态不能关闭内置行为。DSH 0.3.0 的结构化消息内容、真实用户文本提取、Cordis `next()` 不可改写参数及补丁 #40 保留 Spark 程序规则均已处理。
EXISTING，dev，保留原有未提交改动；Spec 026 / Decision 036；S3。Node 24.24.0；本机 DSH 与 `/Users/yang/project/dsh-unregulated` 源仓库未改。验证：`npm run build`、typecheck、lint、`npm run test:unregulated` 93/93、`npm test` 212/212、Chrome e2e unregulated 3/3 及 workspace 11/11、macOS 干净 `npm ci` 依赖的内核组装通过；跨平台完整发行构建和全量 e2e 未执行。未提交、推送、发布或部署。

# Spec 025 · 本机内核与诊断兼容
候选独立验收 PASS。Mac 安装版服务与临时模型回环通过，Windows 仅交叉构建和静态检查。升级后的内核是官方 rc.2，非完整上游插件；沿用应用 0.1.1，不替换正式发行版本。实际工程交付见 round038。
EXISTING，dev a3c4572，保留非本次范围的未提交改动。Spec 025 / Decision 035；S3。round038/work 隔离实施与验证，用户已明确要求直接更新 Spark 工程、不另备份旧源码。官方 DSH rc.2，1.4.1 只读诊断兼容子集，不执行权限绕过或改写模型请求。禁止修改用户安装、参考源码、个人配置或外部服务。未授权提交、推送和发布。实施与验收独立。

# Spec 024 · 先登录与整应用更新
返工后独立复验 A–F PASS。证据 round037/candidate，0.1.1 的 Mac DMG 与 Windows EXE 为本地试用产物；实测 Mac 整包升级和登录恢复。Windows 仅交叉构建、静态校验和下载，未真机安装。未签发生产版本、未部署、未提交或推送。正式启用前先升级中转，旧客户端手动接入一次。
最新 F：Spark Harness 内禁止退回上一版本，覆盖早期手动退回要求。区别于取消尚未安装的更新、激活失败时自动保留原安装。
首轮问题见 rework.md，已修正。追加 E：用户要求仅显示登录卡片，无大背景。桌面窗口切换与升级回执共用受信状态，但登录壳显示不代表工作区就绪。
EXISTING，dev a3c4572，原有未提交成果冻结于 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round037/BASELINE-037.tar。见 Spec 024、Decision 034、026、027、028、031、033。S3，串行实施 A 入口与续期、B 整包发行与中转、C 桌面更新；协调者维护规格与集成，验收者独立。禁止再委派、分支写操作、真实用户凭据、生产部署或发布。验证使用临时副本与测试签名。

# Spec 023 · 中转控制台与企业登录
EXISTING，dev a3c4572，保留原有未提交成果。见 Spec 023、Decision 033 和 round036/BASELINE-036.tar。A–D 独立验收通过。E 已由协调者在 neibu 部署，保留原站点，共用 Caddy 的 Let's Encrypt IP 证书。真实 HTTPS 联调与隔离发版通过。上线后 10 个观测点、重启 0 次；用户取消剩余复查，不恢复计时。
管理凭据和发行配置在本机私有目录 ~/.config/spark-harness/neibu，成员仅使用 client.env。发行机签名并上传单个 .spark 文件，私钥不上传。真实钉钉未接入，开关关闭。未改本机 DSH，未提交、推送或对用户发布正式版本。

# Spec 022 · 对话补同步与运行时保护
追加 C 独立验收 PASS。系统规则已覆盖默认 SDK、本人及好友路径；不会拦截终端进程。发布时请同步更新基础安装和宿主。新会话直接收到 system 规则，续聊旧会话时兼容端点可能收到单独的 system-reminder。未使用真实付费模型，未发布。
追加 C（S2）：用户明确选择通过系统规则要求 Agent 拒绝操作 Spark 自身程序文件，不做新的系统隔离，不停用终端。见 Decision 032，父版本为 round033 完成的 A/B；本轮在 round034 使用隔离副本、原生 SDK、临时模拟模型检查系统消息与正常命令。沿用 dev，保护全部已有改动，未授权提交或发布。
独立验收 A/B 均 PASS。升级中转和桌面端启用两段漏通知补读；中转沿用原问答记录，不加正文副本。启动校验和原生文件策略需更新基础安装。Mac 隔离安装、临时签名升级和回退通过；Windows 仅交叉构建与静态校验。无代码保密或系统沙箱承诺。无本轮提交、推送或部署。
A：S2 对话，Decision 030。B：S3 桌面关键资源完整性与原生文件工具边界，Decision 031。范围限本地执行与现有中转历史；不修改内核模型策略，不部署或签发生产版本。
EXISTING，dev a3c4572。沿用 018–021 未提交结果。见 specs/spec-022-chat-integrity 与 Decision 007/008/009/016/020/022/028。协调者负责文档、隔离测试、交付；实施者与验收者独立，串行，不再委派。证据 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round033。仅用临时配置，不访问用户配置和真实服务，不修改本机 DSH，无提交、推送、部署或发布授权。

# Spec 021 · 桌面设置精简
补充：API 默认模型未配置展示，S1 独立验收 PASS。只改默认模型的展示，不改路由、凭证策略或本机 DSH。空白首启、保存选择、清除的隔离实测见 round031。开发分支与提交边界不变。
EXISTING，dev a3c4572，保留 018–020 未提交结果。见 specs/spec-021-settings、Decision 029。返工后独立验收 PASS。API 为唯一模型配置入口；退役旧偏好，好友摘要在「好友 → 我的账号」。配置文件入口移到左侧，通用设置移除内核版本。生产模式仅有新版才提示下载，开发模式仍可检查。证据 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round030，隔离工作台临时签名版本与 Chromium。未动本机 DSH、用户配置、生产服务或现有安装包，未提交、推送或发布。

# Spec 020 · 桌面与发行
EXISTING，dev a3c4572，基线含 018、019 未提交结果。见 Decision 028 和 specs/spec-020-electron-delivery。A–D 独立验收 PASS：沿用 Electron，精简内核、长历史按需渲染、单窗口关闭即退出。npm run dist / dist:mac / dist:win，0.1.0 安装包和校验值在 dist/installers/。Mac 实测安装、菜单、退出、临时签名工作台更新与回退；Windows 交叉构建及静态验包，待 Windows 真机。未动个人 DSH 或运行中的开发实例。Mac 仅 ad hoc，Windows 未签名；未公证、上线、提交或推送。证据 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round028。

# Spec 019 · Spark Harness 独立桌面
EXISTING，dev a3c4572，见 Decision 027、Spec 019。独立验收 PASS。npm run dev / npm start / npm run studio 直接打开 Spark Harness 桌面，取代旧网页登录入口；内部工作台默认 6666，本机中转 6667。按用户授权正常停止了旧版。修正受限端口后，原数据目录已实测启动，健康检查 200，窗口保持运行；状态为当次快照，后续按需重新核对。证据 round027、BASELINE-027.tar，包含此前 Spec 018 的未提交基线。未提交、推送或部署。

# Spec 018 · HTTPS 中转和在线更新
EXISTING，dev a3c4572。Spec 015–017 已按用户要求本地提交，未推送。Spec 018 A–G 独立验收 PASS。G 将中转默认切到 6667；证据 round027。F 用单行「有新版本」替代旧卡片，进入「版本更新」查看详情并确认安装。Decision 026，证据 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round024、BASELINE-024.tar；F 增量为 round025、BASELINE-025.tar。真实回环 HTTPS 启动检查、确认安装、重启和回退通过；未申请公网证书或上线。开发 .env 仅本机保存，不显示、上传或复制给成员。新改动未获提交或推送授权。

补充 Spec 016 E：本机 QQ 占用原 4310。按要求把工作台默认改为 6666，中转随后由 Spec 018 G 改为 6667，开发时默认端口冲突自动改用空闲端口。当时使用浏览器验证，后续启动方式见 Spec 019。独立验收 PASS，见 round026、BASELINE-026.tar；未提交、推送或改真实环境。

# Spec 017 · 桌面工作台的日常使用
EXISTING，dev f59e456。Spec 017 A–G、H1–15 和组合验收 PASS。补充 I 已通过：移除已答复后的提示与清除按钮，原文与防重发保留，增量见 round022 和 BASELINE-022.tar。补充 J 已通过：移除好友输入框左下角委托按钮；从个人会话的好友模式选人。见 round023 和 BASELINE-023.tar。好友、Agent 查找与草稿、配置和用量为桌面 Web 增量，单一 SDK、授权语义和服务端不变。见 specs/spec-017-desktop-journeys、Decision 025。证据 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round021；BASELINE-021.tar 含此前 015、016 未提交改动，不按 HEAD 回退。仅隔离账号与回环模型，未改本机 DSH，未提交、推送或部署。

# Spec 016 · 开发与打包
EXISTING，dev f59e456。Spec 016 独立验收 PASS：npm run dev 直接启动源码，npm run build 打包生产版本，npm start 运行产物。工作台脚本在 scripts/workbench，Web 组件和样式按功能归档。见 specs/spec-016-development-workflow、Decision 024 和 round020。基线 BASELINE-020.tar 含未提交的 Spec 015；本轮仍未提交、推送或部署。

# Spec 015 · Spark 桌面主题
补充 D 已验收：新会话中文标题为「探索星火」，去掉「预览版」和占位。与上轮主题一起保留在工作区，未提交或推送。基线 BASELINE-019.tar，证据 round019。

EXISTING，dev f59e456。Spec 014 的 47 个文件已单独本地提交。Spec 015 主题独立验收 PASS：沿用火焰标识，完成桌面明暗配色与布局、焦点和层次调整。见 specs/spec-015-ember-desktop、Decision 023。证据与离线对比页在 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round018。本次主题未提交，未推送、部署或改动本机 DSH。

# Spec 014 · 好友只聊 Agent
补充 G 已验收：已删输入框内重复的「直接发给 @账号 的 Agent」，保留会话顶部身份、授权提示和委托操作。基线 BASELINE-017.tar，证据 round017。未提交、推送或部署。

补充 F 已验收：桌面好友 Agent 输入框对齐 Spark Harness 主会话，保留收件人和委托按钮。仅调整 MessageDraft 与 friends.css，未改发送逻辑。基线 BASELINE-016.tar，实测及截图见 round016，旧证据见 round016/previous。未提交、推送或部署。

补充 E 已验收：去掉好友消息上方的灰色原文引用条、箭头和「查看回复」，不以其他查阅按钮替换。保留回复归属、未回复提示和队列。基于上轮已验收的未提交工作区；交付增量以 BASELINE-015.tar 为基准，证据 round015。上轮记录保存在 round015/previous。本轮仍未提交或推送。

EXISTING / dev，基线 08bce3a。用户最新要求砍掉普通聊天，只保留像本机直接与 DSH 交流的 Agent 聊天，区分发言人。见 specs/spec-014-agent-only、Decision 022，取代下方人际聊天、双入口及私信请求开通的设计。保留 002/007/008/009/014/017/019/020/021 中原生宿主、同一内核、按好友单向授权、本机策略和隔离原则。不要改本机 DSH、原依赖、真实账号、服务或手机端。

点好友进入对方 Agent；正文直接作为原生用户输入，认证 @账号 单独标注。默认无权，聊天设置里的开关只决定对方能否使用我的 Agent。旧私信留原库，不显示、不计未读、不参与模型输入。中转和 SDK 只接受 Agent 问答，工作台只发送明确的 ask。升级时先更新中转，再完整升级各工作台。旧工作台仅换 Web 时提示升级，不接受双通道快照。

协调者维护规格、Git 与外部归档；串行实施，独立验收，子 Agent 不再分派。A/B/C/D 含兼容、身份和短消息返工均已验收。合成账号、临时工作台、回环中转与受控模型。证据根目录 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round014；复用 round008 的 Node 24 与隔离 Chromium。升级实测见 upgrade-current、dual-before / dual-fixed，双向交错见 chat-matrix。结果以父目录 VERIFICATION.txt 的 ROUND014 及 TRANSACTION_RESULTS.json 为准。回退仅作用于源码包副本，保留同目录的 BASELINE-014.tar。

Git 基于本地缓存：dev 包含 origin/main 89a1ab4，未见 origin/dev，未核实远端与 PR。本次工作区变更未暂存、未提交，不推送、合并、部署或沿用已结束时长任务的提交授权。以下为历史。

# Spec 013 · 桌面好友协作
EXISTING / dev，基线 5bd01ce。用户要求本轮再迭代五小时，暂不做手机端；桌面向 Apple 式质感打磨，以非技术用户能否直接让自己的 Agent 找好友的 Agent 办事为主线。2026-12-14 04:05:50 UTC 开始。读 specs/spec-013-friend-experience、Decision 021，保留 002/007/008/009/014/017/018/019/020 的有效边界。聊天是人际消息；Agent 聊天用明确单向授权、收件人本机同一内核和自身上下文与工具，无逐次确认；个人好友模式只转交本人指定的单个目标。不要改本机 DSH、原依赖、真实账号或服务。
按计划分轮串行，实施与独立验收分开，子 Agent 不再分派；协调者维护文档、Git 与归档。仅授权逐轮本地提交，不推送、合并、部署。证据 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round013；沿用 round008 隔离 Node 24 与 Chromium、临时工作台和受控模型。过往时长不计作本轮。

本轮已完成，业务至 90d0d77，双语使用说明至 91c79be。用户路径：点好友名给人发私信；名字旁的 Agent 可直接交办。对方未开启时只准备一条可以自己编辑的私信。单向完全访问的授权只能由对方在聊天设置中开启，保留本机工具策略。让自己的 Agent 帮忙会转到个人好友模式；可选人、改选、查看对应的 Agent 聊天。先写了问题时，只在身份、授权、会话和纯文本都没变的情况下提供一次明确的“填入 @账号”。不会自动合并或发送。已有任务可按原引用查看结果，慢任务不自动重投。移动端、已安装 DSH 均未改动。

双端长时运行 290.2 分钟，13/13 通过，最终于 09:06:04 UTC 重启后保留 3 条私信、4 个任务与 4 条回复，撤权有效，重复 0。基线从 2026-12-14 04:05:50 UTC 的 5bd01ce 开始。实测基于隔离原生桌面工作台、回环中转、合成账号和受控模型；未调用外部服务、付费模型或真人账号。分轮记录见 Spec 013。证据目录中离线对照为 PREVIEW.html，详细交付以其上级目录 VERIFICATION.txt 的 ROUND013、ROLE_MANIFEST.json 与 TRANSACTION_RESULTS.json 为准。BASELINE-013.tar 为 5bd01ce 的源码；ROLLBACK.sh 与该文件同放，只对独立的交付包副本还原。

Git 只核对本地缓存，dev 包含 origin/main 89a1ab4，未见 origin/dev，远端和 PR 未核实。未推送、合并或部署。

# Spec 012 · 聊天和 Agent 聊天
EXISTING / dev，基线 2d68f53，未推送。执行 specs/spec-012-agent-delegation 与 Decision 019/020，参考 007/008/009/010/014/015/016/018。用户明确纠正旧“代答”含义：聊天是服务器保存的人对人消息；Agent 聊天是在对方逐好友同意后交给其自己的 Agent，使用接收端上下文和原生工具完成任务。两种会话的历史、草稿、未读与发送不能混用。先升级中转再升级工作台，旧聊天授权不能升级。阶段 A–E 串行，协调者维护文档、Git、交付归档，实施及独立验收分开。只按分工处理，不另派 Agent。用户已授权本轮逐次本地提交，未授权推送或部署。临时工作台、回环模型、合成数据，禁止修改本机 DSH、原依赖、真实权限或调用外部模型。证据与工具环境 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round012，复用 round008 Node 24.24.0 和隔离 Chromium。

最新用户修正（Decision 020）：仅对该好友授权自己的 Agent，开启代表完全访问该 Agent，不再核对发送或逐次审批；保留宿主策略与撤权。旧审批截图是被替代的中间态。A–D 已通过独立验收，业务提交至 7958146。双栏/单栏、私信和任务的历史、草稿及未读分开，默认沿用 DSH 中性主题。个人和好友任务使用同一 Spark 内核。桌面摘要独立自选，不默认读取。

本轮从 2026-12-13 18:57 UTC（6c51b34）起已超过五小时。原 297.2 分钟运行两项报错，不作为全通过证据。快速切换误读由 c144c17 修复，d2b-quick-after 验证设置遮挡后一次合并回执；收尾离线在独立 d2-idle-reconnect 观察到短暂断线后重新握手，不能倒推原运行。d-final-duo 验证三次真实任务调度、原生读写和普通聊天，模型为回环夹具。离线界面对照 round012/PREVIEW.html，分轮报告见 Spec 012。交付以证据根目录 VERIFICATION.txt 中的 ROUND012、ROLE_MANIFEST.json 与 TRANSACTION_RESULTS.json 为准；BASELINE-012.tar 是 2d68f53 的源码，只对独立副本回滚。Git 状态只核实了本地缓存：包含 origin/main 89a1ab4，没有 origin/dev 引用；远端和 PR 未核实，未推送、合并或部署。

# Spec 011 · 工作台流程与界面
EXISTING / dev。基线 7a89c77，业务改动至 18ec64f，双语使用说明 7c36944。用户授权本任务逐轮本地提交，未授权 push、合并或部署。仅基于本地缓存：dev 包含 origin/main 89a1ab4，无 origin/dev 引用；远端和 PR 未核实。

登录在独立窗口，好友首页以搜索和聊天为主，添加、申请收发、账号管理按需打开。遵循 Decision 018 和现有原生扩展边界；不动本机 DSH。测试使用临时账号、隔离工作台与受控模型。分轮验收见 specs/spec-011-flow-layout，证据和离线界面对照见 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round011。跨版本原长测有一次抽屉收起时点击超时，i-dark-recovery 和 i-dark-duration2 分别核对切换及停留；不把原脚本记为零失败。回退基准为 BASELINE-011.tar，交付归档在同一证据根目录。

# Spec 010 · 好友模式
EXISTING / dev，基线 88c9186 已提交，未推送。用户要求新增原生好友模式、逐好友权限、首次聊天带入本机 DSH 会话摘要，删赞踩等厂商专用功能。遵循 specs/spec-010-friend-mode、Decision 007/008/015/017 和实施工作流；只做分配阶段，不另派 Agent。实施和独立验收分开，协调者维护文档和 Git，逐轮本地提交。仅用临时账号、受控模型与合成会话。不得操作本机 DSH、真实账号、原依赖或外部模型。记录在 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round010，工具及隔离 Chromium 复用 round008。

## 交付状态
Spec 010 A–D 独立验收已通过。好友模式、逐人授权、首次本人同意后的本机摘要与反馈移除已实现；C2-1 修复已投递后注销误报。详见 Spec 010 及 Decision 017。受控模型、合成桌面和临时账号验证，不包含真实私密数据或外部推理。本轮授权限本地 dev 逐轮提交，未推送或上线。部署已有团队时先更新中转，再更新工作台。基线 BASELINE-010.tar，与外部四角色及 round010 留在上述证据目录。

# Spec 008 / 009 · 历史交接

EXISTING / dev。已从 f917534 开始按轮本地提交，业务改动至 6c96c4c。详见各 Spec 验收记录。未推送、合并、开 PR 或部署；本地缓存 origin/main 为 89a1ab4，未核实远端 dev 和 PR。
工作台默认只读使用桌面 OpenCode Go；「设置 → API」可选两项订阅或自定义地址。本人和好友代答共用 Spark 内核和模型选择，不要另建好友 SDK。用户要求不修改本机 DSH，不持久化桌面密钥。
仅协调者已做过一次真实 Go 求和请求，其余验证使用隔离数据和受控上游。未经新授权不重发收费请求。证据与四个交付文件位于 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad；长测及命令位于 round008。旧轮次状态和授权仅供回溯。

# Spec 007 历史交接
## Status
已完成并独立验收PASS。默认1.2.0内核与无管理页方案保留；消息直接进入接收方运行中的Harness，共用实时模型/预设/个性化/正常工具，没有好友SDK分叉。
双向、助手转发、原生配置更新、取消、来源计量通过。三态同输入：收件方个性化/内核 false→true→false，工具0→33→0。
本机DSH、源库、原依赖hash不变。dev未提交/推送；四角色归档继续沿用固定证据目录。
用户最新纠正：只有同一个Spark SDK内核；好友本人或其Harness直接给我的Harness发消息，各人保留个性化。不再两套SDK。
继续Spec006默认内核成果，新增统一消息执行；阅读Spec007/Decision007。Spec006完整性返工局部复核通过，但整体验收已因最新架构纠正暂停。
证据与四角色仍在 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad，新增round007-*。不改本地DSH；dev未提交/推送。

# Spec 006 当前任务
用户要求核对本机更新后的dsh-unregulated并直接移植到Spark默认内核，删除Unregulated页面/启停。不修改本地DSH。
EXISTING / dev；上轮未提交改动保留并在其上迭代。阅读Spec006和Decision006，不按旧Spec005再做可选插件。
无commit/push/部署授权。证据沿用 /Users/yang/.codex/artifacts/spark-unregulated-v87lzrad，同四角色路径不变。

# Spec 005 当前任务
## Status
个人 Web 集成已完成并独立验收 PASS。55 条适用补丁实测加载，启停恢复、三种预设及好友隔离通过。
四角色交付在下列证据目录；同输入接口 BASELINE404 / MODIFIED200 / ROLLBACK404，源库和原依赖哈希不变。
保持 dev 未提交、未推送；独立个人 SDK 和桌面发行未扩展。
## Role / Goal
EXISTING，dev，基线 498d1f7。用户要求完整内置本机 dsh-unregulated 1.1.4。阅读 Spec 005 / Plan / Decision 005。
## Scope
完整 vendor、受控 Web runtime、原动作/提示/工具/界面真实接入；不动源仓库、原依赖和外部桌面安装。
用户已确认「不改本地dsh」。本轮未授权 commit/push/部署，历史按功能提交授权不延续。旧十小时长测不是本轮任务。
## Evidence
/Users/yang/.codex/artifacts/spark-unregulated-v87lzrad；BASELINE.tar 和 SOURCE_SHA256.json 已保存；
POST /spark/unregulatedStatus {} 基线 404，原始命令输出在 VERIFICATION.txt。Node 24.24.0 见 Plan。

# Spec 004 交接
## Role / Goal
EXISTING，dev，基线 `0083f54`。用户要求对照本机「一键破甲」页面，分离旧的个人偏好，
把原版 UI 的主题改为与图标匹配，并执行一次十小时迭代。阅读 Spec 004、Plan、Decision 002–004。
## Scope / Validation
协调者维护 Git、规格、双端长时运行与浏览器集成。按阶段串行实施，验收由新角色独立判断。
不动桌面应用、依赖原件和真实用户数据；不迁移安全绕过，不将未启用的功能报为已生效。
保留服务端通信，不引入新服务或更新器。Node 24.24.0，按风险做直接相关检查，按功能本地提交，不推送。

# Spec 003 历史交接
## Status
已按功能在 dev 本地提交。完整预设修复 `e4cb19a`，独立复验至 `5e76b31` 通过，见
[验收记录](../../specs/spec-003-builtins/acceptance.md)。本轮未推送、合并或部署。
## Role / Goal
实施或独立验收，EXISTING，/Users/yang/project/spark-harness，dev。按用户最新要求保留上游通用能力，
用星火新标识，把个人模式与用量内置，不另设中转，保留客户端与服务器通信，禁止上游自动更新。
## Context
基线 dec3cc0 上的 Spec 002 已通过。必读 Spec 003 / Plan 与 Decision 001–003。保留原版 UI 和原生服务，
不能重制工作台。协调者处理 Git、清单、图标、浏览器集成、文档及独立验收安排。
## Scope
各实施者仅按协调者指定阶段修改必要的源码与定向测试。Node 24.24.0，npm，工作目录固定。
不要修改用户安装的桌面软件、其他仓库、生产账号和配置；不调用付费模型。使用临时配置和受控服务。
## Validation
S3，按已变模块分阶段验证，不重复无关测试。实施返回报告，不能自行验收或委派。
所有 Git 写操作由协调者按功能本地提交；没有推送、合并或部署授权。
