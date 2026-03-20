# MeowHook Goals

## 1) 项目愿景

MeowHook 提供一个统一入口，让外部平台通过 Webhook 触发 OpenClaw 中的 Agent 工作流，并将执行结果、状态和后续操作回写到触发源平台。

核心链路：

- 任意事件源（Webhook）
- 统一路由 / 平台识别
- 事件解析与标准化
- OpenClaw 执行
- 结果与操作回写原平台

## 2) 当前范围（Phase 1）

当前阶段 **只做 GitHub**，先把一条链路稳定跑通，再扩展到其他平台。

- 触发源：GitHub（Issue / PR 评论）
- 触发方式：`@agent` + 指令
- 执行后回写：GitHub 评论

> 多平台能力保留在架构设计中，但不进入当前 MVP 的交付范围。

## 3) 关键目标

- 在 GitHub 内直接触发 Agent（通过 @mention + 指令）。
- 保留上下文：将事件上下文、任务意图和执行结果完整映射。
- 可观测可追踪：每次触发都有任务 ID、状态、日志线索。
- 安全可控：签名校验、权限边界、幂等、限流。
- 明确授权：仅允许白名单用户触发。

## 4) 架构原则

### 4.1 Adapter 抽象层

通过 Adapter 统一不同平台的接入差异（当前先实现 GitHub Adapter）：

- **Source Adapter**：识别事件来源平台并做验签/解码。
- **Event Parser**：把平台事件转换为标准事件模型（Canonical Event）。
- **Action Adapter**：将执行结果转换为平台原生回写动作（评论、状态更新、标签变更等）。

### 4.2 自动平台识别

基于 webhook 头信息、payload 结构和签名策略识别来源平台，路由到对应 Source Adapter。

### 4.3 标准事件模型

统一抽象以下字段（示意）：

- `source.platform`
- `source.eventType`
- `source.resource`（issue/pr/comment/task）
- `actor`
- `context`
- `intent`
- `replyTarget`
- `traceId`

### 4.4 执行与回写

- 由标准事件驱动 OpenClaw 执行任务。
- 将执行进度/结果映射为平台动作并回写。
- 失败可见：异常也要回写，避免静默失败。

### 4.5 授权与白名单

按平台配置授权白名单，仅接受白名单用户指令。

示例（当前 GitHub）：

- `platform: github`
- `allowedUsers: ["onevcat"]`

非白名单用户触发时：

- 不执行任务；
- 可选回写一条简短拒绝提示（或静默忽略，按配置）；
- 记录审计日志（含触发用户、事件 ID、拒绝原因）。

## 5) 近期里程碑（MVP）

### Milestone A: GitHub MVP（唯一里程碑）

- 接收并验签 GitHub Webhook（`issue_comment` / `pull_request_review_comment`）。
- 识别 `@agent` + 指令，生成标准事件。
- 执行 GitHub 用户白名单校验（仅 `onevcat`）。
- 触发 OpenClaw 执行。
- 在 GitHub 评论“已接单 / 已完成（含结果）”。
- 非白名单请求按策略拒绝并记录日志。

## 6) 成功标准

- `@onevcat` 在 GitHub 中可以稳定触发 Agent 并拿到回写结果。
- 非白名单用户无法触发执行。
- 不依赖 Discord 等聊天入口即可完成闭环。
- 从触发到回写全链路稳定可追踪。
- 后续扩展平台时仅需新增 Adapter，不改核心流程。
