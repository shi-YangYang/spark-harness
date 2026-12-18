# 合并检查与发版分离

## Context
用户要求只在 PR 合并后跑 CI，人工从 GitHub Actions 指定 main 打包草稿。

## Decision
CI 只处理 pull_request.closed 且 merged 为真的结果，用事件中的合并 SHA，保留只读检查。每次改代码同步维护测试，按 PR 文件清单核对，语义覆盖由审查者把关。禁止 push、workflow_run 或合并直接发行。CD 只允许 workflow_dispatch 选择 refs/heads/main，绑定该次触发的 SHA，仅创建未发布草稿。

## Reason
直接推送不等于 PR 合并，发布也是独立的人工决定。检出固定 SHA 避免后续提交混入产物。

## Consequences
关闭未合并时作业可显示为跳过，CI 为事后检查，不能兼作合并前的必需检查。远端规则若要求原先的合并前检查，需要维护者另行调整。

## 草稿内容
用户明确要求“打包我们项目完整的 dsh”，替代上一版由 Agent 自行引入的原生精简变体。Actions 复用项目现有 npm run dist -- darwin / win32，完整交付桌面、内置 DSH 及运行依赖，不另建发行口味、不改内核实现。保留项目三段版本、DMG、Windows EXE 与 SHA-256；不包含用户配置，不自动公开、签发团队更新或部署。

## 团队安装包的默认中转

用户选择把团队 HTTPS 地址保存在 GitHub Actions 仓库变量 `SPARK_INSTALLER_RELAY_URL`，不把实际地址写进公开源码。地址随安装包分发，不是秘密。只把经校验的 HTTPS 源站写入受完整性校验的运行时清单，不复制服务器或构建机的环境文件。修改变量仅影响后续打包。

首次安装可直接登录；显式客户端配置仍优先。登录和安装更新前的远端复核使用同一地址。Actions 缺少有效地址时不出包，本地未指定变量时仍可制作通用包。
