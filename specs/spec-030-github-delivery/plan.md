# GitHub Actions

1. A：在现有 ci.yml 用 pull_request.closed 和 merged 条件控制作业，检出事件里的合并提交。在安装依赖前读取全部分页的 PR 文件清单，使用 scripts/ci-test-coverage.mjs 核对总数、路径和非空增改；同步 tests/ci.test.ts 与 AGENTS.md。保留既有项目检查。
2. B1：删除上一版误加的原生 DSH 变体及专用清单分支。CD 复用已有 npm run dist -- darwin / win32，保持项目完整发行组成和原有内核实现不变。同步回归用例，验证流程指向默认完整入口。
3. B2：增加独立 workflow_dispatch，先核对分支和版本，固定事件 SHA 生成产物，验证后在独立作业创建草稿。操作范围见 Spec。
4. C：同步中英文 README、开发与交接说明。各部分独立验收；本轮不提交、不推送、不触发远端工作流。
5. S3：发布权限和构建触发条件变更。以 actionlint、本地事件矩阵、定向单测和隔离的草稿调用验证，不对真实 GitHub 账号发起写请求。测试变动后才重跑相应检查。
