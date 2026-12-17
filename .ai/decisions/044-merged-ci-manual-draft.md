# 合并检查与发版分离

## Context
用户要求只在 PR 合并后跑 CI，人工从 GitHub Actions 指定 main 打包草稿。

## Decision
CI 只处理 pull_request.closed 且 merged 为真的结果，用事件中的合并 SHA，保留只读检查。每次改代码同步维护测试，按 PR 文件清单核对，语义覆盖由审查者把关。禁止 push、workflow_run 或合并直接发行。CD 只允许 workflow_dispatch 选择 refs/heads/main，绑定该次触发的 SHA，仅创建未发布草稿。

## Reason
直接推送不等于 PR 合并，发布也是独立的人工决定。检出固定 SHA 避免后续提交混入产物。

## Consequences
关闭未合并时作业可显示为跳过，CI 为事后检查，不能兼作合并前的必需检查。远端规则若要求原先的合并前检查，需要维护者另行调整。
