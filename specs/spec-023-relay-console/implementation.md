# Implementation Report
## Summary
A：签名包经服务端验签后作为草稿保存，独立管理标题与备注。整包替换、发布、撤回、历史清理受修订号约束。版本下限独立存储；删除历史不能用来降级。公开端只提供当前包。

B：关闭自助注册。管理员可建号、查询、停用、恢复和重置本地密码。沿用原密码及会话表。权限撤销和审计与数据更新共用事务，提交后断开对应事件流。钉钉按已验证的企业和稳定身份绑定；关闭或更换登录配置使有关会话与授权失效。

C：桌面使用系统浏览器和一次性原机交接。Studio 管理回环端口、随机校验材料和会话，不向界面交付令牌。过期、断开、取消或切换登录时清理，失败可改用密码。删除自助注册 API、路由、表单与旧测试建号依赖。

D：控制台按版本、账号、登录和操作记录分区。草稿与分发状态分开，公钥缺失时不阻断建号。详情抽屉复用确认与焦点恢复逻辑。管理令牌限本页内存和同源请求；401 清空、412 要求重载。更新包体不改写，只有重新签名的草稿可整包替换。

## Files Changed
- 中转与共享协议：src/relay、src/shared、src/main.ts、.env.example、compose.yaml、scripts/package-relay.mjs、.dockerignore。
- 工作台：src/studio、web/src/friends、scripts/workbench/desktop/packaged.cjs。相关回归在 tests 与 tests/e2e。
- 管理界面与构建：web/src/admin、scripts/build-admin.mjs、tests/package-relay.test.ts、tests/e2e/relay-admin.spec.ts。
- 使用说明：README 双语版、docs/api.md。决策与规格见 033、023。
## Important Decisions
签名内容由发行机决定，后台仅独立令牌可用。团队成员不能通过昵称认领旧账号或凭客户端声明的组织加入。未配置企业应用时不显示一键登录，不影响本机工作和密码登录。
## Validation
- Risk Level: S3。协调者在 round036 隔离快照执行，验收者另行审阅。证据目录：/Users/yang/.codex/artifacts/spark-unregulated-v87lzrad/round036。
- catalog-test、identity-tests、current-accounts、legacy：版本、账号、中转和环境行为；旧库真实升级、重启、完整性和原包字节一致。
- team-checks、desktop-login、check-dingtalk、ui-login：工作台与任务、桌面进程、钉钉受控上游和真实回环、Chromium 登录弹窗。client-types、client-style 通过。
- team-friends-ui 的 74 条路径中有一条旧断言误将「复制消息」视作任务按钮。pilot-actions 精确断言停止后仅保留复制，连同结果重发通过；无聊天业务改动。管理端测试先后修正入场动画期间的布局采样和已有值的备注框定位，见 drawer-measure、preview-crud 和 visual-crud。
- signed-demo、build-relay-demo、package-relay-demo、docker-proof：临时签名、分包、真实 Docker Compose + 回环 HTTPS。篡改被拒，草稿不公开，发布后重建容器仍可登录、下载原包，撤回后原地址失效。未发布到生产。
## Known Limitations
不接入真实钉钉应用或成员；模拟上游不代表已获真实企业授权。用户确认后才能安装公开更新。本次不更改已安装的 DSH、不提交或推送。
## Remaining Questions
无未决产品选择。生产钉钉由部署方在后台配置并开启。

## 返工 1 · 本地准入
实施者 impl_023_rework1。修改 src/studio/social.ts、src/shared/team.ts 和对应的 tests/studio-dingtalk.test.ts。首次目录读取可取消，身份与请求状态确认后同步提交登录。未提交时中止只撤销该令牌；已经提交后不响应迟到的清理。离线快照不能替代事件流上线后的权限复核。退出最多额外等 3 秒；断网时不保证已在远端注销。

scripts/build-admin.mjs 固定 esbuild 的 alwaysStrict，tests/package-relay.test.ts 在有、无项目 tsconfig 的条件下比对管理脚本，不扩大 Docker 输入。integrated 的类型、定向 ESLint 和 67 个登录/好友/宿主用例通过；包含首次目录读取时取消、断开、关闭。重新构建与签名的样包只用于隔离测试。初次 image-match 过早读取了尚未生成的本机分发目录，待构建成功后 image-final-match 确认 27 项文件逐字节一致。admin-reviewed 与 client-reviewed 表明两套浏览器资源和已测试副本完全一致。

## E · neibu
2026-12-16 18:04 UTC 上线。经本地准入后仅传输已核对的 linux/amd64 镜像及独立服务端配置，不上传项目目录或发行私钥。部署在 /srv/spark-harness，生产使用独立 Compose、数据卷和 spark_front 网络。Caddy 沿用原有 Let's Encrypt IP 证书，新增 /admin、/admin/*、/v1/*、/healthz，保留原 API 与其他路由。未对主机发布 6667。

实际切换前用私有路由和临时容器完成账号、停用断流、密钥配置、授权请求与取消、签名草稿、冲突、发布、下载、撤回、删除及审计测试。临时账号、密钥、数据和路由已撤除。生产以新空库启动，未向客户端发布样本，未启用真实钉钉。公网 Chromium 访问四区、退出、重载及临时桌面宿主未登录自动检查均通过。记录见 transfer、init-neibu、canary、prepublish、deploy-live、edge-after、browser-live、client-live。

管理员在本地私有配置目录取得独立凭据，成员只使用 client.env。服务器 OPERATIONS.txt 记录网络和入口恢复方法。restore-edge.sh 按哈希保护现有配置，已检查活动入口、Caddy 双配置和手工恢复前置条件，未在运营中的服务上实际切回。替换原代理容器时需重新接入 spark_front。
