# MeowHook

> 这是一个个人自用的实验/参考项目，不是通用产品，也不是 production-ready 的服务模板。公开代码主要用于展示事件路由、agent 调度和回写流程；真实部署前需要自行完成安全审计、权限模型、运维隔离、监控告警和密钥管理。

MeowHook 是一个可扩展的事件驱动 Agent 网关：

> 任意事件源（Webhook） → 统一路由/最小解析 → Raft 或 OpenClaw 执行 → 回写到原平台

当前支持 GitHub 与 Linear 触发：
- GitHub：评论 mention 与 CI 失败自愈触发
- Linear：issue assign 与 comment mention

## Dev

```bash
cp .env.example .env
npm install
npm run dev:local
```

### Endpoint

- `POST /webhooks/github`
- `POST /webhooks/linear`
- `GET /healthz`
- `GET /ops` (optional, password protected)

### Ops dashboard

设置 `OPS_DASHBOARD_PASSWORD` 后启用 `/ops` 本地运维面板。它展示
`onevclaw`、`onevpaw` 与 `onevtail` 的当前及近期任务、polling 健康状态和每个
agent 的进度，并可取消尚未完成的 OpenClaw 工作。任务历史保存在
`OPS_STATE_DIR`（默认 `~/.openclaw/data/meowhook/ops.sqlite`）。

面板使用 HTTP Basic Auth；未设置密码时端点刻意返回 404。服务应继续绑定
`127.0.0.1`。若通过 Cloudflare Tunnel 暴露 webhook，请额外为 `/ops*` 配置单独的
Cloudflare Access 身份策略；不要在 Tunnel 后将来源 IP 过滤作为主要保护措施。页面只会在
打开时轮询 `/ops/api/state`，不会整页刷新。

取消操作会优先终止 MeowHook 自己拉起的 `openclaw agent` 子进程（CLI 收到 SIGTERM 后会
自行中止 Gateway 上的运行）；若本进程已不再持有该运行的句柄，则回退为
`openclaw tasks cancel <session-key>`。仅当取消成功后任务才标记为已取消；否则保留运行态，
并在面板记录取消错误。

## Quality

```bash
npm run check
npm test
```

## Local smoke test

Start service first, then:

```bash
GITHUB_WEBHOOK_SECRET=replace-with-secret npm run smoke:local
```

## Production Status

这个仓库不承诺生产环境可用性。当前实现假设运行者完全理解自己的 GitHub App、Linear、OpenClaw、agent 账号和回写权限配置；默认配置仅作为示例。若要部署到公网，请至少自行处理：

- 使用独立的 GitHub App / token / webhook secret，并放在环境变量或本机 secret 文件中。
- 将公网 webhook 入口、反向代理、TLS、访问控制和 rate limit 放到仓库外配置。
- 为 agent 账号设置最小权限，并审计所有自动回写路径。
- 配置 `ALLOWED_GITHUB_USERS` / `ALLOWED_LINEAR_USERS` / `TARGET_AGENT_LOGINS` / `REPO_ACCESS_SCRIPT` 等本地环境变量。
- 建立日志脱敏、告警、备份、升级和 incident response 流程。

## Current behavior (MVP)

- 评论 mention 触发：通过 `ALLOWED_GITHUB_USERS` 控制白名单
- Linear assign/mention 触发：通过 `ALLOWED_LINEAR_USERS` 控制白名单
- CI 自愈触发：`workflow_run.completed` 且 `conclusion=failure`，当触发者是 agent（`onevclaw/onevpaw/onevtail`）时自动分配给对应 agent
- 无权限默认：静默拒绝（仅日志）
- reaction 默认开启（GitHub/Linear：👀 处理中；🚀 全部完成；😕 失败）
- 最终评论由各 agent 自己回写（MeowHook 本身不发业务评论）
- 可选 mention polling 模式（通过 GitHub notifications 轮询 `reason=mention`）
- CI 自愈可通过环境变量控制：`CI_AUTOFIX_ENABLED` / `CI_AUTOFIX_REPO_ALLOWLIST` / `CI_AUTOFIX_BRANCH_ALLOW_REGEX` / `CI_AUTOFIX_MAX_ROUNDS`
- OpenClaw transport 使用 Gateway-backed `openclaw agent --json`，等待权威 final 后由 MeowHook 本地完成状态回调；不依赖 OpenClaw core callback patch
- 可选逻辑身份/执行后端拆分：通过 `OPENCLAW_AGENT_EXECUTION_TARGETS` 把某个 GitHub mention 逻辑身份映射到另一条 OpenClaw 执行路径（例如 `onevtail=claude`），并可用 `OPENCLAW_AGENT_SESSION_KEYS` 指定专用 session 基准前缀
- 评论 mention 默认按「同 repo + 同 PR/Issue + 同 logical agent」复用会话 key；不同 PR/Issue 隔离。会话映射保存在进程内内存，每月 1 日 03:00（本地时区）自动清空一轮

## Raft App Bot

设置 `RAFT_INBOX` 后，所有仓库的 GitHub 评论、PR 行内提及、CI、Argue 及 Linear 派单统一走 Raft。仅设置仓库映射时仍可按仓库试点。安装、验证和回退步骤见 [Raft App Bot](docs/raft-bot.md)。
