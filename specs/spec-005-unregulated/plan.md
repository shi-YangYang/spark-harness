# Plan
1. 保存基线源码与源项目哈希，运行同输入 API 基线：POST /spark/unregulatedStatus {} 返回 404。
2. 原样 vendor 原发行源码及测试，添加来源清单；使用一个实施 Agent 串行完成耦合的宿主、构建与客户端集成。
3. 新增 scoped engine/worker/runtime 管理层，调用原编排而非原全局发现；显式受控副本，原依赖不变。
4. 处理 0.3.0 完整提示与加载路径兼容、状态持久化和重启标识；保持个人/好友分离。
5. 在现有鉴权 RPC 和个人工具中接入动作；客户端使用原生组件/插槽，运行检查另列，保留个人偏好。
6. S3：必要的 lint/typecheck/build、原 vendor 自检、相关服务与 SDK 回归、受控真实启动/激活/恢复及浏览器检查。
   已通过项不无故重跑；失败记录原因与退出码，再执行修改后的命令。禁止收费模型和外部桌面操作。
7. 新独立验收 Agent 只读复核规格、diff 与实际证据；交付修改源码归档、补丁、验证账本和可执行回滚。

证据目录：/Users/yang/.codex/artifacts/spark-unregulated-v87lzrad。
原行为探针：该目录 probe.mjs，固定请求 POST /spark/unregulatedStatus {}，BASELINE 已退出 0。
运行 Node：/private/tmp/spark-harness.0D18yiQv/node_modules/node/bin/node（已确认 v24.24.0）。
