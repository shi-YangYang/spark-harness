# Acceptance

## A · 合并后 CI — PASS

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
