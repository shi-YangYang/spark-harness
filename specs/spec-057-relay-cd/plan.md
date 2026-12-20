# Plan
## 模块和修改顺序
1. 新增 .github/workflows/deploy-relay.yml，分离普通 Runner 构建和 spark-relay 生产部署作业；不改 ci.yml 与 release.yml。
2. scripts/relay-cd/ 只放中转构建传输与受限接收程序，复用 Dockerfile，维护脚本测试门禁、tests 和简短双语说明。
## 接口与数据流
固定提交 → Linux/amd64 Docker 构建和服务验收 → 从 /app 取独立运行包 → 绑定 SHA 与校验值 → 严格校验主机的 SSH → 预装固定命令接收 → 同机原运行时只读挂载版本目录 → Compose 仅重建 relay → 经 HTTPS 检查页面与接口。构建作业无生产凭据。
## 风险与迁移
S3：生产部署及凭据边界。沿用根 compose.yaml、原持久化 /data、账号和已发布文件，单独管理只读 /app 映射。切换前保留上一版映射或首次部署的无覆盖状态，失败恢复并重新检查。环境、主机信任、基础镜像和接收程序仅在一次性安装时配置；不在日常部署执行主机初始化。无需迁移数据库。
## 测试计划
检查 workflow_dispatch 与权限、构建产物、清单校验、预检与异常路径。协调者另用隔离 Docker Compose 实测升级及回滚，验证不改其它服务；生产仅检查连接约束、预检和当前服务未切换。用户合并到 main 后首次触发。
