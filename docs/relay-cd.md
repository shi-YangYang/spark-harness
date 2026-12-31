# 更新中转站

合入 `main` 后，在 GitHub **Actions → Deploy Relay** 选择 **main → Run workflow**。无需填写版本号。中转会短暂重启，下载页和管理页随服务一起更新。此操作不发布客户端，不更换安装包或重启共享 HTTPS 代理。

## 首次配置

适用于独立的 Linux x86-64 中转站：`compose.yaml` 只有一个 `relay` 服务，使用已安装的固定中转镜像、独立的 `/data` 命名卷和外部 HTTPS 代理。代理应在本机回环地址的同一端口提供有效证书，转发 `/`、`/healthz`、`/download/`、`/myadmin` 及其资源和 API。仓库的双服务 Compose 示例不是该模式，不能直接覆盖线上配置。

**管理台密码**：在服务器的 `.env` 设置 `SPARK_ADMIN_PASSWORD`（见 [配置示例](../.env.example)）。支持数字、字母、中文和特殊符号，不要求组合，不设固定长度。请使用独立的长密码，不能只填空白。通过 HTTPS 打开 `/myadmin`，只填密码。修改密码后，Node 服务需重启，Compose 服务需重新创建容器以读取新值。

**从旧版升级**：Deploy Relay 不会改写服务器配置。若现有 Compose 逐项传入环境变量，首次升级前在 `services.relay.environment` 中加入：

```yaml
SPARK_ADMIN_PASSWORD: "${SPARK_ADMIN_PASSWORD:?Set SPARK_ADMIN_PASSWORD in the server environment}"
```

修改 `compose.yaml` 后，核对并更新下表的 `compose_sha256`。新版不接受旧令牌。若仍需自动回退到依赖旧令牌的版本，保留旧版原有变量及映射至回退期结束，不要将新密码填入旧变量。

1. 确认原服务健康，基础镜像来自本仓库 Dockerfile 固定的 Node 24.24.0（Linux/amd64）。确认主机已安装 Python 3、Docker、Compose、curl 和 OpenSSH，项目没有其他 Compose 覆盖文件。日常部署不安装工具、不拉取镜像。
2. 在现有 `compose.yaml` 旁创建仅部署账号可访问的 `.spark-cd/`（权限 700）。将审核过的 [receive.py](../scripts/relay-cd/receive.py) 放入其中。新建 `.spark-cd/config.json`（权限 600），按下表填写字符串字段。不要把主机配置提交到仓库。

| 字段 | 值 |
| --- | --- |
| `origin` | 团队 HTTPS 地址，如 `https://relay.example.com`，不带路径或末尾斜杠 |
| `image` | `docker compose config --images` 显示的固定镜像标签 |
| `image_id` | `docker image inspect --format '{{.Id}}' 镜像标签` 的完整值，含 `sha256:` |
| `volume` | 运行中容器的 `/data` 挂载卷实际名称，含项目名前缀 |
| `compose_sha256` | `sha256sum compose.yaml` 第一列 |
| `docker` | `docker version --format '{{.Server.Version}}'` |
| `compose` | `docker compose version --short` |
| `python` | `/usr/bin/python3 -c 'import platform; print(platform.python_version())'` |

3. 为此工作流专设 Ed25519 SSH 身份。部署账号须能管理该 Compose 服务。只在其 `authorized_keys` 增加受限公钥，替换下面的路径与公钥，不要另加同一公钥的普通登录项：

   ```text
   restrict,command="/usr/bin/python3 -I /srv/spark-harness/.spark-cd/receive.py" ssh-ed25519 公钥内容
   ```

4. 在 GitHub 创建 **spark-relay** 环境。部署规则只允许分支 `main`，不允许标签。在该环境设置以下 Secrets，不复用个人 SSH 身份、客户端签名或管理员密码：

   - `SPARK_RELAY_SSH_TARGET`：`用户名@主机`，SSH 端口 22。
   - `SPARK_RELAY_SSH_HOST_KEY`：从已核实的服务器取得主机 Ed25519 公钥，只保留 `ssh-ed25519` 和 Base64 内容，不带主机名或注释。
   - `SPARK_RELAY_SSH_KEY`：专用 OpenSSH 私钥，供非交互式登录。

5. 通过已验证主机身份的专用连接执行 `check`。显示 `Relay preflight passed` 即可。此命令只核对环境、容器、安装清单和页面，不切换版本。

**已有服务器升级接收器**：接收器不在应用包内，运行 Deploy Relay 不会更新它。旧版会在上传满 120 秒时中断。请在没有部署运行时，用已审核的 [receive.py](../scripts/relay-cd/receive.py) 原子替换服务器上的 `.spark-cd/receive.py`，保留属主和权限，然后执行 `check`。无需重启中转。

## 开通「spark订阅」

先部署中转，再更新桌面。在 HTTPS 管理台 `/myadmin` 打开「spark订阅」，填写 OpenCode Go API Key 并保存。更换也在这里完成，后续请求使用新密钥，不必重新打包。所有登录成员共享该密钥的额度，模型固定为 `deepseek-v4.1-flash`。反向代理需允许 `/v1/official` 及其子路径，保留流式响应。

中转数据库只保存密文。首次保存时，中转自动在数据卷创建专用保护文件 `/data/relay.sqlite.official.key`，仅供运行服务的用户读取。备份时将它与数据库分开保管。迁移或恢复需要匹配的保护文件；不要把数据卷、保护文件或 API Key 放进构建目录或 Git。

## 失败与回退

- 新接收器允许持续上传最多 8 分钟，连续 120 秒没收到数据才判定传输停滞。若提示接收超时，应用尚未切换。若只看到 SSH 退出码 `255`，单凭该状态无法判断是否切换，先按下方步骤核实线上版本。
- 工作流绑定运行时选中的提交。构建或传输失败不会切换应用。基础工具、镜像或 Compose 配置有变化时，先由管理员单独核准更新，不能跳过检查。
- 接收器把应用保存在 `.spark-cd/releases/`，使用受管的 `compose.override.yaml` 只读挂载到 `/app`。请在原目录使用默认的 `docker compose`，不要用 `-f compose.yaml` 绕过覆盖文件。
- 切换后检查服务健康、页面资源、管理接口权限和安装清单。失败会恢复上一版挂载（首次回退使用原镜像），再次验证并让工作流失败。SSH 在完整上传后断开时，先执行 `check` 并核对覆盖文件中的 `x-spark-relay`（提交与制品摘要），再决定是否重试。
- 看到 `Deployment and rollback failed` 时，不要重复上线。检查原卷和镜像、容器日志及代理；修复后在原目录运行 `docker compose up -d --no-build --pull never --no-deps --wait relay`，再执行 `check`。回退只恢复程序，不回滚数据库；不兼容的数据迁移须另行安排。
