# MeowHook

MeowHook 是一个可扩展的事件驱动 Agent 网关：

> 任意事件源（Webhook） → 统一路由/最小解析 → OpenClaw 执行 → 回写到原平台

当前支持 GitHub 与 Linear 触发：
- GitHub：评论 mention 与 CI 失败自愈触发
- Linear：issue assign 与 comment mention

## Dev

```bash
cp .env.example .env
npm install
npm run dev
```

### Endpoint

- `POST /webhooks/github`
- `POST /webhooks/linear`
- `GET /healthz`

## Quality

```bash
npm run check
npm test
```

## Local smoke test

Start service first, then:

```bash
GITHUB_WEBHOOK_SECRET=... npm run smoke:github
```

## Current behavior (MVP)

- 评论 mention 触发：白名单默认仅 `onevcat`
- Linear assign/mention 触发：白名单默认仅 `onevcat`
- CI 自愈触发：`workflow_run.completed` 且 `conclusion=failure`，当触发者是 agent（`onevclaw/onevpaw/onevtail`）时自动分配给对应 agent
- 无权限默认：静默拒绝（仅日志）
- reaction 默认开启（GitHub/Linear：👀 处理中；🚀 全部完成；😕 失败）
- 最终评论由各 agent 自己回写（MeowHook 本身不发业务评论）
- 可选 mention polling 模式（通过 GitHub notifications 轮询 `reason=mention`）
- CI 自愈可通过环境变量控制：`CI_AUTOFIX_ENABLED` / `CI_AUTOFIX_REPO_ALLOWLIST` / `CI_AUTOFIX_BRANCH_ALLOW_REGEX` / `CI_AUTOFIX_MAX_ROUNDS`
- 可选逻辑身份/执行后端拆分：通过 `OPENCLAW_AGENT_EXECUTION_TARGETS` 把某个 GitHub mention 逻辑身份映射到另一条 OpenClaw 执行路径（例如 `onevtail=claude`），并可用 `OPENCLAW_AGENT_SESSION_KEYS` 指定专用 hook session 基准前缀
- 评论 mention 默认按「同 repo + 同 PR/Issue + 同 logical agent」复用会话 key；不同 PR/Issue 隔离。会话映射保存在进程内内存，每月 1 日 03:00（本地时区）自动清空一轮
