# Acceptance · 返工复验
## Result
PASS
## Spec Coverage
新独立验收者 accept_024_recheck，按用户最新 A–F 要求复验。

- A：入口凭据不足以调用模型，HTTP、事件流和 WebSocket 受控。实际重启复用登录，模拟时钟第 47 天有效、再闲置 31 天失效，停用和退出均锁回。
- B：两平台签名、分发权限、草稿隔离、发布、撤回与版本下限符合要求。独立中转重建后保留登录与发布。
- C：私有 CA HTTPS 下实测 Mac 应用 0.1.1 至 0.1.2，Electron、Node、DSH 与登录恢复。宿主失败不提交切换；锁冲突只清理本次暂存并留失败通知。
- D：双语 README、API、技术栈与决策已同步，未触及生产或本机 DSH。
- E：原生登录小窗 400×500，进入恢复 1000×660，锁回保留工作区偏好。亮暗、错误与模拟钉钉内容可见。
- F：已登录后旧接口也返回 404。旧队列不再把 0.1.5 降到 0.1.4。实测新旧界面均不提供降级，仍可检查、向新版本更新和取消待装。
## Validation
- Risk Level: S3
- Evidence Reviewed / Checks Performed: 只读审查 candidate 103 项增量清单与补丁、测试、日志、集成脚本、界面截图。详细命令和纠正过程见 implementation.md 与 round037。未重复运行检查。
## Issues
未发现需返工的直接缺陷。首次验收与最新 F 相冲突的手动退版要求已由用户明确替代。
## Regression Risks
Windows 只做交叉构建、静态验包和真实下载；Mac 原生更新弹窗由测试回调代答。未验证正式签名与公证、真实钉钉租户或切换 Electron、DSH 依赖版本后的行为。
## Required Rework
无。

# Acceptance · 第一次（历史）
## Result
FAIL
## Spec Coverage
独立验收者 accept_024_delivery：A 常规登录、续期可用，升级后的自动恢复未通过；B 双平台分发、管理和校验通过；C 升级确认、旧版兼容和安装交接未通过；D 文档和范围已检查。用户随后补充的 E 尚不在本轮验收内。
## Validation
- Risk Level: S3
- Evidence Reviewed / Checks Performed: 只读审查 84 项增量、规格、决策、实现、测试、日志和截图。delivery-qa 实际切换后启动了新版，但未恢复工作区，退出码 1。未重复运行已有检查。
## Issues
1. P1：打包熔丝过滤 NODE_EXTRA_CA_CERTS，隔离私有 CA 环境新版无法恢复登录。
2. P1：首次 POST /spark/state 200 只证明登录壳存活，却已发升级就绪回执。原生宿主尚未启动，旧版可能过早删除。
3. P1：旧版工作台只订阅旧通知，无法及时消费新版本状态；整包可用时还会隐藏手动检查与工作台回退。
4. P2：交接后父进程退出超时或锁冲突发生在清理范围之外，未记录可见失败，暂存残留。
## Regression Risks
不能放宽证书保护，不能在其他实例运行时替换安装。Windows 仅有交叉构建和静态验证。
## Required Rework
见 rework.md。需要新的实施者和独立验收者。
