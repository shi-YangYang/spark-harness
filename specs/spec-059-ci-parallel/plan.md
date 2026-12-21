# Plan
1. 以已验收的本机 dev 工作区（含 Easy-Search）为基线。在隔离目录用同一组 PR 输入运行原工作流探针，核对 PR #5 的时间和分片依据。
2. 在 scripts/ci-test-coverage.mjs 原有数据边界输出 docs、desktop 或 full 的范围。测试同步规则优先；不新增第二套 PR 文件筛选器。
3. .github/workflows/ci.yml 保留 opened 和合并预览，将范围、核心、浏览器矩阵、Android 与结果汇总分离。以 tests/ci.test.ts 覆盖真实脚本与配置、正常和失败结果，不仅匹配字符串。
4. S3（检查门禁与构建调度）。执行 actionlint、CI 测试、证据化的清单/汇总场景。使用临时目录实际分片运行浏览器，检查分片并集与交集；核对未改变的 Android 和 Docker 命令。真实 GitHub 等待时间由下一次新 PR 验证。
5. 更新项目规则、技术栈、Decision 073。独立验收后只将已审查差异应用至本机；在另一份归档上回退并复验。
