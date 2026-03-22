# MeowHook MVP (GitHub)

## 1. Scope

本 MVP 仅覆盖 GitHub：

- 触发源：Issue / PR 评论
- 触发方式：`@agent + 自然语言指令`
- 执行：调用 OpenClaw（转发 raw webhook 给 agent）
- Webhook 层反馈：仅可使用 GitHub reaction（不发评论，默认关闭）
- 结果评论：仅由 Agent 以各自身份回写
- 授权：仅允许白名单用户（当前：`onevcat`）

> `/command` 语法可支持，但不是必须。

---

## 2. Supported Events

### 2.1 `issue_comment` (`action=created`)

用于 Issue 主评论区和 PR 主评论区。

### 2.2 `pull_request_review_comment` (`action=created`)

用于 PR diff 行内评论区。

> 其他 action（edited/deleted）默认忽略。

---

## 3. End-to-End Flow

1. GitHub Webhook -> `/webhooks/github`
2. 验签（`X-Hub-Signature-256`）
3. 幂等检查（`X-GitHub-Delivery`）
4. 构造轻量 `CanonicalEvent`（携带 raw headers/payload）
5. 白名单校验（`actor.login`）
6. 解析 mention + 用户自然语言正文（不强制 `/command`）
7. （可选）Webhook 层添加 reaction：`👀`（working，需开启）
8. 调 OpenClaw 执行（带 raw event）
9. Agent 完成后自行评论（每个 agent 各自回写）
10. Webhook 层等待 agent 回调后更新 reaction：全部完成打 `🚀`，失败打 `😕`
11. 写审计日志

---

## 4. Trigger Rules

支持示例：

```text
@onevtail 帮我 review 这个 PR 的风险点
@onevclaw 这个 CI 红了，帮我看下可能原因
@onevpaw 给我总结这条讨论线程并列 TODO
```

也支持（可选）命令风格：

```text
@onevtail /review
@onevclaw /fix failing tests
```

解析规则：

- 必须包含至少一个受支持 agent mention
- mention 之后的正文作为 `userPrompt`
- 可同时 mention 多个 agent（例如 `@onevtail @onevclaw`）
- 多 mention 时默认 `dispatch=parallel` 并行执行
- 如果只有 mention、没有正文：
  - 不触发执行；
  - 默认静默；若启用 reaction 可加 `❓`

---

## 5. GitHub -> CanonicalEvent（最小映射）

> MVP 只映射运行必需字段，业务细节放在 raw payload 里。

### 5.1 Headers

- `X-GitHub-Delivery` -> `source.deliveryId`
- `X-GitHub-Event` + `payload.action` -> `source.eventType`

### 5.2 Actor

- `payload.sender.login` -> `actor.login`
- `payload.sender.id` -> `actor.id`
- `payload.sender.type` -> `actor.type`

### 5.3 Routing

- `payload.comment.body` -> mention 解析 + `routing.userPrompt`
- mention 列表 -> `routing.mentionedAgents`
- 执行目标 -> `routing.targetAgents`
  - 固定映射规则：`@onevclaw` -> `agentId=main`
- 调度策略 -> `routing.dispatch`（默认 `parallel`）

### 5.4 Reply

- `reply.targetRef`：包含 GitHub 回写定位信息（opaque）
  - 例如 issue/pr number、comment id、repo full_name 等
  - 具体由 `GitHubActionAdapter` 消费，不在 CanonicalEvent 展开

### 5.5 Raw

- `raw.headers`：保留必要请求头（可脱敏）
- `raw.payload`：完整 GitHub payload

---

## 6. Authorization (Whitelist)

配置示例：

```yaml
auth:
  byPlatform:
    github:
      allowedUsers: ["onevcat"]
      denyMode: silent   # 默认

reactions:
  enabled: true          # 默认开启
```

行为：

- 非 `onevcat`：不执行
- `denyMode=silent`（默认）：静默忽略，不评论、不 reaction
- 若启用 reaction，可按策略添加 `🚫`
- 记录拒绝审计日志（至少包含：`actor.login`、`mentionedAgents`、`userPrompt`、`traceId`、`reason`）

---

## 7. Writeback Strategy

### 7.1 Webhook-layer Status Signals（Reaction only, optional）

- 开始处理 / agent 工作中：`👀`
- 全部 agent 完成后：`🚀`
- 任一 agent 回调失败或分发失败：`😕`
- 无有效指令：`😕`（confused）
- 无权限（仅 denyMode=reaction）：`🚫`

> Webhook 层不发任何评论，仅负责调度；reaction 能力保留但默认关闭。

### 7.2 Agent Final Success（单个 agent 评论示例）

```text
✅ @onevtail 处理完成
- Summary: ...
- Notes: ...

> traceId: mh_20260320_xxxxx
```

### 7.3 Multi-agent Writeback Policy

- 多 agent 场景下，**每个 agent 单独回写一条自己的结果评论**。
- 默认不要求中心化汇总评论（可后续作为可选功能）。
- 这样便于明确责任归属、重试单个 agent、观察各自耗时。

### 7.4 Agent Final Failure（单个 agent 评论示例）

```text
❌ @onevtail 处理失败
- Error: ...
- Next step: ...

> traceId: mh_20260320_xxxxx
```

---

## 8. OpenClaw Input Contract（MVP）

MeowHook 传给 OpenClaw 的最小输入：

- `traceId`
- `platform=github`
- `actor`
- `routing.userPrompt`
- `routing.targetAgents`
- `routing.dispatch`
- `raw.headers` + `raw.payload`
- `reply.targetRef`（供 agent 回写）

OpenClaw 返回最小结果：

- `ok`（bool）
- `summary`
- `details`（可选）
- `artifacts`（可选）

### 8.1 Agent Prompt Contract（关键）

Webhook 层在调用 agent 时必须包含如下约束：

1. 你正在处理 GitHub webhook 触发任务。
2. 尽量在 **1 turn** 内给出可用结果；仅在确实必要时再做二次确认。
3. 你必须使用你自己的 GitHub 身份（已有 `gh auth`）回写评论。
4. 评论目标来自 `reply.targetRef`，不可随意改目标。
5. 先做仓库权限预检查（`gh repo view owner/repo`）。
6. 若无权限且仓库 owner 是 `onevcat`，自动执行脚本：
   - `/Users/onevcat/.openclaw/workspace/skills-shared/repo-access/scripts/ensure-repo-access.sh <owner/repo> <agent-login> push`
   然后重试权限检查与评论流程。
7. 使用 `gh` 评论多行文本时，不要在命令里直接写 `\n`，改用 **heredoc** 或 **@file**。
8. 评论正文末尾包含 traceId 引用行，格式：
   - `> traceId: xxxxxx`
9. 若涉及本地仓库操作，优先在 `~/Projects/<repo>` 查找；不存在再 `git clone`。
10. 若评论失败（权限/认证/API 错误），必须返回结构化错误。

---

## 9. Failure Escalation（告警）

若出现以下情况，需要通知 onevcat 人工介入：

- agent 执行成功但评论回写失败
- `gh auth` 不可用或权限不足（403/404 due to permission）
- 平台 API 连续失败超出重试阈值

告警渠道（至少一种，支持多路）：

- Bark push
- Email

告警内容最小字段：

- `traceId`
- repo / issue-or-pr 标识
- agent 名称
- 错误摘要
- 重试次数
- 原 comment URL

---

## 10. Non-Goals (MVP)

- 不做复杂 command DSL
- 不做平台统一 UI
- 不做多平台并行接入
- 不做复杂多轮编排

---

## 11. Acceptance Criteria

1. `onevcat` 在 GitHub 使用自然语言 mention 可触发执行。
2. `/command` 可用但非必需。
3. Webhook 层不发评论；若开启 reactions，可看到 `👀/✅/❌` 状态。
4. 最终由 agent 自己发出 success/failure 评论。
5. 非白名单用户无法触发执行；默认静默忽略（不打 `🚫`，除非显式切到 `denyMode=reaction`）。
6. 同时 mention 多个 agent 时可并行执行，且每个 agent 会各自回写自己的结果评论。
7. 重复 delivery 不会重复执行。
8. agent 评论失败时可通过 Bark 或 Email 收到告警。
9. 非白名单静默拒绝时，日志中可追踪到触发用户名与意图信息。图信息。信息。