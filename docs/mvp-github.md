# MeowHook MVP (GitHub)

## 1. Scope

本 MVP 仅覆盖 GitHub：

- 触发源：Issue 评论、PR 评论
- 触发动作：`@agent` + 指令
- 执行：调用 OpenClaw
- 回写：GitHub 评论
- 授权：仅允许白名单用户（当前：`onevcat`）

---

## 2. Supported GitHub Events

### 2.1 `issue_comment`

- action: `created`
- 场景：Issue 或 PR 的主评论区触发

### 2.2 `pull_request_review_comment`

- action: `created`
- 场景：PR diff 行内评论触发

> 其他 action（edited/deleted）默认忽略。

---

## 3. End-to-End Flow

1. GitHub Webhook -> `/webhooks/github`
2. 验签（`X-Hub-Signature-256`）
3. 读取 `X-GitHub-Event` + payload
4. 解析为 `CanonicalEvent`
5. 白名单授权检查（`actor.login`）
6. 命中触发规则（包含指定 agent mention）
7. 立即回写 ack："收到，开始处理（traceId）"
8. 调用 OpenClaw 执行
9. 成功/失败回写最终评论
10. 记录审计日志

---

## 4. Trigger Syntax

建议统一格式：

```text
@onevtail /review
@onevclaw /fix failing tests
@onevpaw /summarize changes in this PR
```

解析规则：

- 必须包含 agent mention（`@onevtail` / `@onevclaw` / `@onevpaw`）
- mention 后建议带 `/command`
- 若只有 mention 没有 command：
  - 默认回复 usage 提示，不触发执行

---

## 5. Field Mapping (GitHub -> CanonicalEvent)

## 5.1 Common Headers

- `X-GitHub-Delivery` -> `source.deliveryId`
- `X-GitHub-Event` -> `source.eventType`（结合 action 规范化）

### 5.2 issue_comment.created

- `payload.sender.login` -> `actor.login`
- `payload.repository.full_name` -> `context.repository`
- `payload.issue.number` -> `context.number`
- `payload.comment.id` -> `context.commentId`
- `payload.comment.html_url` -> `context.commentUrl`
- `payload.comment.body` -> `context.commentBody`
- `payload.issue.pull_request != null` -> `context.resourceType = "pull_request"` else `"issue"`

### 5.3 pull_request_review_comment.created

- `payload.sender.login` -> `actor.login`
- `payload.repository.full_name` -> `context.repository`
- `payload.pull_request.number` -> `context.number`
- `payload.comment.id` -> `context.commentId`
- `payload.comment.html_url` -> `context.commentUrl`
- `payload.comment.body` -> `context.commentBody`
- `context.resourceType = "pull_request"`

---

## 6. Authorization (Whitelist)

配置示例：

```yaml
auth:
  byPlatform:
    github:
      allowedUsers:
        - onevcat
      denyMode: comment
```

行为：

- 非 `onevcat` 触发：不执行任务
- `denyMode: comment` 时回写：
  - "抱歉，这个机器人当前只接受白名单用户指令。"
- 始终记录审计日志

---

## 7. Writeback Strategy

## 7.1 Ack Comment（快速反馈）

示例：

```text
✅ 已收到 @onevtail 指令，开始处理中…
traceId: mh_20260320_xxxxx
```

### 7.2 Final Comment（完成反馈）

成功示例：

```text
✅ 处理完成
- Summary: ...
- Actions: ...
- Notes: ...
traceId: mh_20260320_xxxxx
```

失败示例：

```text
❌ 处理失败
- Error: ...
- Retry: ...
traceId: mh_20260320_xxxxx
```

---

## 8. OpenClaw Execution Contract (MVP)

输入（最小集合）：

- repository / issue-or-pr number / comment url
- actor.login
- parsed command + args
- traceId

输出（最小集合）：

- `ok`（bool）
- `summary`
- `details`（可选）
- `artifacts`（可选）

---

## 9. Non-Goals (MVP)

- 不做 GitHub App 权限细粒度策略引擎
- 不做多平台统一 UI
- 不做复杂多轮会话编排
- 不做跨仓库自动扩散执行

---

## 10. Acceptance Criteria

1. `onevcat` 在 GitHub 评论里 `@agent + /command` 可稳定触发执行。
2. 首条 ack 评论在短时间内出现。
3. 完成后有最终评论（成功/失败都可见）。
4. 非白名单用户不会触发执行。
5. 重复 delivery 不会重复执行。
