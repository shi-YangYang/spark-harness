# Acceptance

## A · 合并后 CI — 历史 PASS（已由首次创建 PR 检查取代）

### Spec Coverage
独立审阅通过。Verify 只在 PR 合并后检查事件中的合并提交。保留只读权限及原有检查，代码和用例必须在同一 PR 同步维护。

### Validation
S3。actionlint、5 项定向用例、ESLint、类型检查、隔离 npm ci（禁用生命周期脚本）通过。本地用 YAML 和 GitHub Actions 表达式库模拟开 PR、更新、重开、转为就绪、关闭未合并、合并、直接推送和手动事件；仅合并会执行检查。分页、改名、删除、空白变更、重复或缺页均有覆盖。

### Issues / Regression Risks
未真实触发 GitHub Actions。检查测试文件的增改不能证明用例覆盖了每个行为，仍需审查。合并后失败不阻止已发生的合并。

### Required Rework
无。


## B1 / B2 / C · 原生桌面草稿 — 历史 PASS（已被用户纠正范围取代）

### Spec Coverage
独立验收通过。仅 workflow_dispatch 选择 main 后固定 github.sha，Mac/Windows 两个平台构建成功并验证四个附件后才创建 Draft。仅草稿作业授予 contents: write；已有标签或草稿、错误分支、错误提交、缺包或校验不符均停止。原生 DSH 路径与本地默认路径分离，相关测试与中英文使用说明已同步。

### Validation
S3。原生发行与安装器 8 项、草稿流程 8 项、CI/内核 15 项通过；桌面服务测试修正过期 mock 后 1 项通过。新增清单分支使旧用例需要显式判别类型，修正断言后 typecheck 通过。actionlint、定向 ESLint、隔离生产 TypeScript 编译通过。原生 DSH 54 个入口/元数据文件校验及真实离线 SDK 握手通过。

### Issues / Regression Risks
未触发真实 GitHub Actions，未制作完整 DMG/EXE，未在 Windows 真机验证。gh 创建与回读通过受控执行器验证，不能视为云端发布成功。工作流需先合入默认分支才能手动运行。Mac 未公证，Windows 未签名。

### Required Rework
无。本轮不提交、推送或触发发布。验证日志、原始源码快照与回退记录在 `/private/tmp/spark-cicd-impy4uz2/`。


## 完整项目打包纠正 — PASS（S3，本地实施验收）

### Spec Coverage
用户要求完整项目 DSH。CD 现调用 `npm run dist -- ${{ matrix.platform }}`，撤销独立原生变体；既有发行脚本、内核清单契约及默认打包组成恢复原状，未改内核机制。手动 main、固定 SHA、Draft-only、附件校验和最小权限保留。

### Validation
新的独立验收 PASS。14 项定向用例、actionlint、typecheck、diff-check 全部通过。新回归用例检查项目默认入口及发布说明；此前桌面 mock 修正保留。

### Issues / Regression Risks
未执行完整 DMG/EXE 构建或远端 Actions。交付是完整项目打包的流水线配置，不是新生成的安装包。

### Required Rework
无。工作区 dev，未提交、推送或触发发布。仍复用 `/private/tmp/spark-cicd-impy4uz2/` 四角色；本轮基线 `BASELINE-full-project.tar`，上一版证据保存在 `native-draft-record/`。

## PR #1 合并后排查与 README — PASS（本地独立验收）

### Spec Coverage
异步读取 PR 文件清单，保留合并触发、权限、分页完整性和同 PR 测试要求。保存草稿后，后台在刷新列表时禁用了详情按钮，导致关闭抽屉时无法恢复焦点。修复后原按钮可以接收焦点，但刷新期间仍不能打开旧记录，行被移除则回退到标题。中英文 README 分开说明本地体验与团队安装，保留授权、数据处理、完整打包及手动草稿说明。

### Validation
- S3：实际 PR 的 6 页 508 个文件回放退出 0。Linux x64、Node 24.24.0 下安装、Lint、类型检查、生产构建、Chromium 安装通过。单测 233 项通过，2 项仅适用 macOS 而跳过。中转镜像构建通过。
- S1：浏览器首轮 90 过、1 败。延迟列表回读后，同一用例在原实现焦点断言失败，修复后定向通过，覆盖了键盘防误触及删除回退。相关静态检查、后台构建和镜像重建通过。
- S0：核对双语章节、链接、命令、配置和许可。

### Issues / Regression Risks
[Verify 50051764634](https://github.com/shi-YangYang/spark-harness/actions/runs/50051764634) 的退出码 139 未在本地复现，修复避开原同步读取路径。未在 GitHub 重跑，也未重复执行已通过的浏览器用例。

### Required Rework
无。

## 团队版开箱登录 — PASS（S3，独立验收）

### Spec Coverage
已按授权设置并回读 Actions 仓库变量。团队安装包从校验保护的清单取得默认中转；显式客户端地址优先，更新前复核沿用相同规则。两种安装包均不要求用户先编辑配置。未把真实地址写入源码。

### Validation
HTTPS 健康检查返回 200，证书校验通过。actionlint、Lint、类型检查、生产构建和 35 项定向测试通过。用回读值本地制作 0.1.1 DMG 与 EXE，两份 SHA-256 校验通过。挂载 DMG 和解开 NSIS 后的运行时清单与预期一致。使用 DMG 内置服务和空用户目录打开了登录页，没有生成本地中转数据库。

### Issues / Regression Risks
尚未运行远端工作流、Windows 安装器或真实账号登录。地址可从安装包读取，变更仓库变量不会改变旧包。先前有手动配置的用户需要清除旧地址才会恢复默认设置。

### Required Rework
无。

## 安装与交付回归 — PASS（独立验收）

### Spec Coverage
150 条模拟发行记录原本导致查重报 `ENOBUFS`，改为逐页精确计数后能区分可用版本、同名草稿、正式版和标签，查询失败仍停止。12 组打包地址从 7 组结果不符变为全部符合预期。桌面首开断网可就地重试获取登录方式，不清空或提交表单；明确关闭钉钉时不显示错误。

### Validation
S3（发布与安装，登录交互为 S2）。9 项草稿、18 项桌面与安装测试通过；定向 ESLint、类型检查、生产构建和本次文件清单的 CI 规则检查通过。重新构建两平台 0.1.1 包并验证 SHA-256、中转地址及运行时完整性。

从 DMG 提取桌面服务和运行时，在 Chrome 和本机隔离中转上验证首次离线半小时后登录、在线一小时后离线重启、恢复连接、正常重启与 130 秒断线锁定。每次恢复均回到原账号，只有首次主动登录发出密码请求。

### Issues / Regression Risks
未在 Windows 实机运行，未使用真实钉钉或生产账号；登录页面验证不代表原生窗口交互。未触发云端打包和发布。

### Required Rework
无。

## 一次打包与统一发布

### Result
PASS（S3，本地独立验收）。

### Spec Coverage
一次手动 main 运行组装双平台完整 DSH、一个合并更新包及三份 SHA-256，只创建草稿。中转按一次选择和一次确认验签并提交三个通道。旧版下载、更新和历史管理接口保留。

### Validation
S3。55 项定向测试、6 项中转后台浏览器测试、45 文件变更的 CI 测试同步检查、actionlint、改动模块 ESLint、类型检查、生产构建、独立中转构建和 Docker 镜像启动检查通过。用内存临时密钥和真实构建的 DMG、EXE、工作台生成 574710849 字节的 .spark。模拟 GitHub CLI 创建并回读六附件草稿，核对两个安装包的运行时完整性、团队地址和内置公钥。

在 Chrome 中向隔离的独立中转选包并确认一次，只有一次 POST，返回 201。桌面和窄屏都显示两个安装包下载入口。重启中转后工作台 97 个文件验签成功，两个下载的 SHA-256 与原安装包一致，两平台原更新逻辑均只选一个更新。

### Issues / Regression Risks
未操作生产环境或正式私钥，未在 GitHub 实际触发工作流。Windows 只解包核验；Mac 为临时签名、未公证。上线需升级中转、配置受保护的 GitHub 环境并在中转固定对应公钥。旧客户端若没有已信任的公钥需先安装新版。

GitHub Release 草稿不会自动转正式版。公开仓库的 Actions 临时制品在保留期间可由已登录且有仓库读取权限的人下载。

### Required Rework
无。

## A · 首次创建 PR 时运行 CI

### Result
PASS（S3，本地独立验收）。

### Spec Coverage
PR #3 在合并后才出现 project 检查。改为只监听 pull_request.opened，Checks 中的作业显示为 CI；检出 github.sha 所指的合并预览，保留只读权限、代码与测试同步检查及其余完整流程。CD 未改。

### Validation
S3（CI 触发配置）。actionlint、tests/ci.test.ts 的 6 项定向测试和本次 9 份改动的测试同步检查通过。本地对比 8 种事件，原配置只在合并后运行，新配置仅在创建 PR 时运行。追加提交、重开、转为就绪、关闭、合并、push 和手动调用都不会自动触发 CI。

### Issues / Regression Risks
未创建远端 PR 或修改分支保护。是否在 GitHub 页面正常显示须在采用新工作流的下一份 PR 上确认。新提交不自动获得之前的结果。

### Required Rework
无。
