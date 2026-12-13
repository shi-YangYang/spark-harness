# Plan
1. 保存上轮工作区源码归档为本轮BASELINE-006.tar，沿用四角色绝对路径；基线请求 /spark/unregulatedStatus {} 返回200/1.1.4。
2. 只读核对本机安装版与源1.2.0；单一实施Agent串行完成构建内核、启动解析、SDK边界、删除插件式管理与UI。
3. 将补丁应用转移至构建阶段的项目产物，不写原node_modules。运行期不再复制依赖、不读取旧启停状态。
4. S3：构建/类型/相关服务与SDK检查，真实浏览器新home和旧off升级/三种预设/无UI/好友隔离；复用已经适用的结果，不机械重复。
5. 独立验收Agent只读审阅及必要补验。协调者同输入MODIFIED404、ROLLBACK200核验；最终补丁从本轮基线重建源码，更新同四角色。

证据：/Users/yang/.codex/artifacts/spark-unregulated-v87lzrad，round006-*文件扩展原账本。
Node：/private/tmp/spark-harness.0D18yiQv/node_modules/node/bin/node。
