# MeowHook Goals

## 1) 项目愿景

MeowHook 是一个“薄 webhook 调度层”：

> 任意事件源（Webhook） → 统一路由/最小解析 → OpenClaw 执行 → 回写到原平台

在当前阶段，目标是让你可以直接在 GitHub 里 @ agents 干活，不依赖 Discord 等聊天入口。

---

## 2) 当前范围（Phase 1）

当前只做 GitHub MVP：

- 触发源：GitHub `issue_comment.created` / `pull_request_review_comment.created`
- 触发方式：`@agent + 自然语言`
- 多 agent：支持同时 mention，多 agent 默认并行
- 回写方式：
  - Webhook 层：不发评论（reaction 能力保留但默认关闭）
  - Agent 层：由每个 agent 用自己的 GitHub 身份各自评论结果
- 白名单：仅接受 `onevcat`
- 非白名单默认：静默忽略

---

## 3) 核心设计原则

1. **Webhook 层尽量薄**
   - 只做验签、幂等、白名单、路由、审计
   - 不在 webhook 层做重业务语义

2. **轻量 CanonicalEvent**
   - 只承载运行必需字段
   - 平台细节保留在 `raw payload`

3. **自然语言优先**
   - 不强制 `/command`
   - mention 后正文直接作为任务提示

4. **多 agent 协作优先**
   - 多 mention 时默认并行分发
   - 每个 agent 各自回写，避免中心汇总成为瓶颈

5. **失败可见且可追踪**
   - 全链路 traceId
   - agent 回写失败时必须告警（Bark 或 Email）

---

## 4) 安全与权限目标

- GitHub webhook 严格验签
- 幂等去重（按 delivery id）
- 平台级白名单（当前 `github: ["onevcat"]`）
- 非白名单默认静默拒绝（可按配置启用 reaction 提示）
- 审计日志记录：触发者、事件、决策、执行结果

---

## 5) MVP 里程碑（唯一）

### Milestone A: GitHub MVP

- 接收并验签 GitHub webhook
- 识别被 mention 的 agent 与自然语言任务
- 白名单校验（仅 onevcat）
- 调用 OpenClaw 执行（支持多 agent 并行）
- 由各 agent 自行回写评论
- 回写失败可告警到 onevcat（Bark/Email）

---

## 6) 成功标准

- 你可以在 GitHub 评论里直接 @agent 下自然语言指令并触发执行。
- 同时 @ 多个 agent 时会并行工作，并各自回写。
- Webhook 层不发评论（reaction 默认关闭，按需开启）。
- 非白名单请求默认静默，不会触发执行。
- agent 回写失败能及时通知你人工介入。
