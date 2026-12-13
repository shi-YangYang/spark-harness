# Implementation Report
## Summary
完整内置 dsh-unregulated 1.1.4：48 份原始源码、资源、测试与许可逐文件保持原字节，来源为
`888f3c3d9471c64da7cf0beb445c4058330d25cf`。原引擎 82 条补丁通过独立 Web 适配器执行，不调用原多宿主发现入口。
未修改源项目、原 node_modules、已安装 DSH 或全局命令；未提交、推送、部署或调用收费模型。

## Files Changed
- `vendor/dsh-unregulated/`：完整源包与 SOURCE.json；`scripts/package-unregulated.mjs` 校验并复制到发行目录。
- `src/studio/unregulated/`：限定路径/权限的补丁 worker、0.3 完整提示兼容、运行副本/状态/日志/工具与原生提示。
- `src/studio/index.ts`、`profile.ts`、`host.ts`、`routes.ts`、`src/shared/`：选择真实加载的 CLI/provider，原有本机鉴权 RPC，工厂预设精确迁移。
- `web/src/Unregulated.tsx`：一键动作、进度、状态、明细、恢复/关闭确认、日志和只读更新检查；`RuntimeInspection.tsx` 保留独立运行检查。
- 相关测试、双语 README、组件来源和技术栈说明。

## Important Decisions
- 操作只写独立 inode 的依赖副本；复制时解除符号链接，worker 再检查实路径。Node permission 仅允许写该副本，禁止派生子进程；不把它称为网络沙箱。
- 保留原 actions 编排及完整表，仅在适配层为 #40 添加 0.3 的实际锚点。未命中、缺文件和不适用分别报告，未完成的副本不会被选择。
- 激活后先真实启动受控原生 Web 进程预检，成功才选择新代次。Web 手动重启；写入与本次加载标识分开。
- 恢复在另一个副本执行，不就地破坏仍运行的模块。恢复仅撤销补丁，关闭才同时关提示。运行代次有进程租约，未选择且无活跃持有者的副本才回收。
- 工厂 complete 预设在未打补丁时引用动态提示变量；激活时改用 #40 保留的原生独立段。只替换逐字节匹配的工厂行，不改用户自定义模板。
- 原生工具与 HTTP 使用同一服务和互斥；工具取消在准备后/提交前检查，并终止所属 worker、等待清理。

## Validation
- Risk Level: S3。
- 证据根目录：`/Users/yang/.codex/artifacts/spark-unregulated-v87lzrad`。
- `checks-1.log`：原 vendor 138 项测试与 16 项自检通过；其后未修改 vendor。
- `activation-2.log`：真实独立副本应用 **48 applied、7 already、15 skipped、7 missing_file、5 na、0 failed**；全部 82 项结果保留。预检 Web 进程能启动；返回待重启、effective=0。
- `checks-2.log`：原项目全量 35 项中 34 过，1 项暴露 macOS /var 实路径规范化问题；修复后定向复验，不重复无关通过项。
- `checks-3.log`：12 项相关 SDK、路径、状态和预设检查通过；好友 SDK 没有内置正文或工具。
- `browser-2.log`：两项原运行检查浏览器检查通过（桌面、窄屏）。默认 Playwright 浏览器缺失，改用已安装 Chrome，未下载浏览器。
- `browser-3.log`、`builtin-browser-result.json`：真实激活副本标准/聊天/极简各两轮，正文恰好一次；原生 `unregulated_restore` 工具真实运行；恢复后提示仍开、当前 effective 仍55且待重启；关闭提示再重启后 effective=0，新请求无正文。9 个受控模型请求、0 浏览器错误。
- `builtin-active-mobile.png`：390px 下真实已加载副本页面；55 已生效、27 跳过/不适用、0 未完成。
- 全新未激活宿主的 complete 预设曾丢正文，已通过工厂模板变量修复；`browser-4.log` 的个人偏好开/关及异步状态轮询两项通过。断言改用正文哈希，避免失败日志展开资源正文。
- `checks-final.log`：最终 typecheck、lint、build 退出0，7 项本机鉴权/路径/状态/取消相关检查通过。构建产物校验 48 份源文件。
- 失败原始日志保留：首次 worker IPC 未断开，修复后通过；浏览器初次缺少已下载 Chromium，随后显式 Chrome；独立测试页缺 locale 导致中文定位等待，修正后通过。

## Known Limitations
- 这是现有 Web 工作台集成。桌面归档、桌面重启和全局启动器代码保留在原包，但明确不执行。
- 82 是完整定义数，不是声称 82 条在 0.3.0 Web 都生效；实际分布见上。
- 首次完整依赖复制约 1.6 GB，可能需数分钟；不会自动重启当前工作台。
- 公共 SDK 的独立 `openRuntime(peer:false)` 仍沿用原 SDK profile；本次补丁选择作用于个人 Web 宿主。好友 SDK 继续隔离。
- 手动更新查询沿用原只读实现，未向 GitHub 实际请求；不自动安装。
- 项目整体归档、固定同输入 BASELINE/MODIFIED/ROLLBACK 探针、原依赖和源库最终哈希核对、独立验收由协调者完成，本报告不冒充最终验收。

## Remaining Questions
无实施阻断问题。是否另行扩展独立 SDK 的个人 profile 或桌面发行，应作为明确的新范围；本轮不操作本地 DSH。
