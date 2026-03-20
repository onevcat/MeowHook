# MeowHook Goals

## 1) 项目愿景

MeowHook 提供一个统一入口，让外部平台通过 Webhook 触发 OpenClaw 中的 Agent 工作流，并将执行结果、状态和后续操作回写到触发源平台。

核心链路：

- 任意事件源（Webhook）
- 统一路由 / 平台识别
- 事件解析与标准化
- OpenClaw 执行
- 结果与操作回写原平台

## 2) 关键目标

- 支持多平台接入，而非绑定单一聊天应用。
- 在平台内直接触发 Agent（例如：GitHub @mention、Linear 评论指令）。
- 保留上下文：将事件上下文、任务意图和执行结果完整映射。
- 可观测可追踪：每次触发都有任务 ID、状态、日志线索。
- 安全可控：签名校验、权限边界、幂等、限流。

## 3) 架构原则

### 3.1 Adapter 抽象层

通过 Adapter 统一不同平台的接入差异：

- **Source Adapter**：识别事件来源平台并做验签/解码。
- **Event Parser**：把平台事件转换为标准事件模型（Canonical Event）。
- **Action Adapter**：将执行结果转换为各平台原生回写动作（评论、状态更新、标签变更等）。

### 3.2 自动平台识别

基于 webhook 头信息、payload 结构和签名策略识别来源平台，路由到对应 Source Adapter。

### 3.3 标准事件模型

统一抽象以下字段（示意）：

- `source.platform`
- `source.eventType`
- `source.resource`（issue/pr/comment/task）
- `actor`
- `context`
- `intent`
- `replyTarget`
- `traceId`

### 3.4 执行与回写

- 由标准事件驱动 OpenClaw 执行任务。
- 将执行进度/结果映射为平台动作并回写。
- 失败可见：异常也要回写，避免静默失败。

## 4) 近期里程碑（MVP）

### Milestone A: GitHub MVP

- 接收并验签 GitHub Webhook（issue_comment / PR comment）。
- 识别 `@agent` + 指令，生成标准事件。
- 触发 OpenClaw 执行。
- 在 GitHub 评论“已接单 / 已完成（含结果）”。

### Milestone B: Linear MVP

- 接入 Linear Comment/Webhook。
- 复用标准事件模型和执行引擎。
- 回写 Linear 评论与状态。

### Milestone C: Adapter 扩展机制

- Adapter 注册机制与能力声明。
- 平台兼容测试样例。
- 文档化接入规范（如何新增一个平台）。

## 5) 成功标准

- 用户可在平台内直接发起 Agent 任务。
- 不依赖 Discord 等聊天入口即可完成闭环。
- 从触发到回写全链路稳定可追踪。
- 新平台接入仅需实现 Adapter，而无需改动核心流程。
