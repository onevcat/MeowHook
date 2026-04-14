# MeowHook 集成 Argue（OpenClaw Delegate）可执行方案

状态：Draft（可开工）

## 0. 目标与边界

### 目标
- 在 GitHub 评论中支持：`@onevclaw @onevtail ... /argue` 触发多 agent 辩论。
- 由 MeowHook 内置 `@onevcat/argue` 引擎，调度 OpenClaw 完成 round/report/action。
- 最终把结果回贴到 GitHub（默认一条 summary 评论）。

### 非目标（本期不做）
- 不做 UI 面板。
- 不做跨平台（先 GitHub）。
- 不做 OpenClaw 侧“通用 schema 校验引擎”（本期由 MeowHook 校验）。

---

## 1. 用户侧用法（GitHub）

### 1.1 触发命令

最小触发：至少 2 个猫娘 mention + `/argue`

```text
@onevclaw @onevtail /argue 评估是否采用方案 B 修复这个 PR 的 flaky test
```

带 action：

```text
@onevclaw @onevtail @onevpaw /argue
 task: 判断是否应该 merge，并给出风险排序
 action: 基于共识生成可执行修复清单和 PR 评论草稿
```

### 1.2 解析规则
- 必须包含 `/argue`。
- mention 中命中的 agent（`onevclaw/onevtail/onevpaw`）作为 participants。
- `task:` 优先；无 `task:` 时取 `/argue` 后剩余正文。
- `action:` 可选，只有显式给出才执行 action phase。

---

## 2. 总体架构

1. GitHub webhook -> `GitHubSourceAdapter` 解析 CanonicalEvent。
2. `routing` 判断为 argue 模式。
3. MeowHook 启动 `ArgueEngine.start()`。
4. `OpenClawArgueDelegate.dispatch()` 对每个 argue task 调 `/hooks/agent`。
5. OpenClaw 跑完回调 `/callbacks/agent-status`。
6. MeowHook 收敛每个 task 结果，校验 schema，返回给 `ArgueEngine.awaitResult()`。
7. 引擎产出 `ArgueResult`，MeowHook 渲染 summary 并回贴 GitHub。

---

## 3. 实现拆分（MeowHook）

## 3.1 路由与命令解析

改动点：
- `src/core/mentions.ts`
- `src/adapters/github-source.ts`
- `src/types.ts`
- `src/core/routing.ts`

新增能力：
- 识别 `/argue` 指令。
- 在 `routing` 中新增 `mode: "default" | "argue"`。
- `routing.argue` 结构：
  - `task: string`
  - `action?: string`
  - `participants: string[]`
  - `threshold?: number`（可选，默认 0.67）

## 3.2 Argue Runner

新增目录建议：`src/core/argue/`

文件建议：
- `engine-runner.ts`：组装 `ArgueStartInput` 并运行引擎。
- `openclaw-delegate.ts`：`AgentTaskDelegate` 实现。
- `task-store.ts`：按 `taskId` 管理 pending/completed/failed。
- `prompt.ts`：构造 round/report/action 的任务 prompt。
- `github-render.ts`：把 `ArgueResult` 转成 GitHub 评论 markdown。

## 3.3 Index 主流程接入

改动点：`src/index.ts`

流程：
- `routing.mode === "argue"` 时，走 argue 专用分支。
- 仍保留 reaction（working/done/failed）。
- 结束后统一回贴 summary 评论。

---

## 4. Delegate 设计（复用现有 Hook 通道）

你们现有派发已经是：MeowHook -> OpenClaw `/hooks/agent` -> callback。
Argue Delegate 直接复用这条链路。

### dispatch(task)
- 生成 `taskId`（本地 UUID）。
- 组装 OpenClaw hook payload：
  - `agentId`: participant 对应 execution agent
  - `sessionMode: "sticky"`
  - `sessionKey`: `hook:meowhook:argue:{traceId}:{participantId}`
  - `message`: 包含
    - `task.kind/phase/round`
    - `task.prompt`
    - `task.metadata.context`（GitHub 元数据）
    - 期望输出 JSON schema（来自 `@onevcat/argue`）
  - `callback.body`: 回传关联字段
    - `traceId`
    - `argueTaskId`
    - `participantId`
    - `taskKind`
    - `phase`
    - `round`
    - `schemaRef`
    - （argue 任务不要求 terminal hook result block，直接消费 callback 的 `outputText`）

### awaitResult(taskId)
- 从 `task-store` 等回调落地。
- 取 callback 的 `outputText`（见第 6 节 OpenClaw 最小改动）。
- 解析 JSON 并用 `@onevcat/argue` 的对应 `*TaskResultSchema` 校验。
- 成功 -> `{ ok: true, output }`
- 失败 -> `{ ok: false, error }`

---

## 5. Argue 参数与策略（默认）

- `participants`: 来自 mentions，至少 2。
- `roundPolicy`: `minRounds=2`, `maxRounds=3`
- `consensusPolicy.threshold=0.67`（可由 `threshold:` 覆盖）
- `reportPolicy.composer="representative"`
- `actionPolicy`: 仅当命令里有 `action:` 才启用。
- MeowHook 额外整体门槛：`resolvedClaims / totalClaims >= 0.8` 才标记 `pass`，否则 `needs-review`。

### 阈值是否按人数动态调整
本期不做动态调整，固定 `0.67`。

原因：
- argue 本身按 claim 逐条投票，分母已按有效参与者自动处理。
- 固定阈值更稳定、可预期。

---

## 6. OpenClaw 最小改动（必须）

## 6.1 目的
让 MeowHook 能拿到可解析的完整输出，而不是仅 summary。

## 6.2 改动内容（最小）
在 hook callback payload 中新增：
- `outputText?: string`（agent 最终可见文本）

建议改动文件：
- `src/gateway/hook-callback.ts`
  - `buildHookCallbackPayload()` 返回体追加 `outputText: params.result.outputText`

说明：
- `callback.body` 已支持透传上下文字段（`traceId/argueTaskId/...`），本期无需再扩 OpenClaw 请求 schema。
- 输出 schema 校验放在 MeowHook 完成，保持 OpenClaw 改动最小。

## 6.3 分支策略（按你的要求）

在 `~/Projects/openclaw`：

```bash
git checkout onevcat/build-v2026.4.10-patches
git pull --ff-only
git checkout -b onevcat/feature/meowhook-argue-callback-output
```

完成后先在该分支验证；稳定再 cherry-pick 到 `onevcat/patches`。

---

## 7. GitHub 回贴策略

默认只发一条 summary 评论（不发附件文件）：
- 结论状态：`consensus | partial_consensus | unresolved`
- participants + rounds + threshold
- 通过的关键 claims（3-5 条）
- 未达成共识但高风险项（<=3 条）
- representative + score
- action 执行结果摘要（如果有）
- trace 信息（便于排障）

`result.json/events.jsonl` 先保存在本地调试目录（不默认贴 GitHub）。

---

## 8. 代码落地顺序（可直接开工）

### Step 1（MeowHook）
- 加 `/argue` 解析与 routing mode。
- 增加 `ArgueRunner` 空壳，先返回 mock 结果，打通主流程与回贴。

### Step 2（OpenClaw）
- 增加 callback `outputText` 字段。
- 跑网关 hooks 相关测试。

### Step 3（MeowHook）
- 实现 `OpenClawArgueDelegate.dispatch/awaitResult`。
- 用 `@onevcat/argue` schema 做结果校验。

### Step 4（MeowHook）
- 接入真实 `ArgueEngine.start()` + action phase。
- 完成 GitHub summary 渲染。

### Step 5（联调）
- 用真实 issue/PR 评论做 2-agent 与 3-agent 冒烟。
- 验证失败路径（某 agent 超时、JSON 不合法、action 失败）。

---

## 9. 验收标准

- `@A @B /argue ...` 能触发并完成至少 2 轮辩论。
- 结果能稳定回贴 GitHub summary。
- `action:` 可选，给了就执行并汇总结果。
- 任一 agent 失败时流程可收敛，不会卡死。
- OpenClaw 改动仅限 callback outputText，且不破坏现有 MeowHook 回调流程。

---

## 10. 风险与对策

- 风险：模型输出非 JSON。
  - 对策：prompt 强约束 + schema 校验失败即回报，必要时重试 1 次（MeowHook 层）。

- 风险：输出过长导致回调/评论噪声大。
  - 对策：GitHub 只贴 summary，完整内容本地存档。

- 风险：3-agent + 多轮耗时高。
  - 对策：默认 `2~3` 轮，超时淘汰由 argue 机制处理。

---

## 11. 后续可选增强（非本期）

- OpenClaw 原生支持 `outputSchema` 请求字段并在 gateway 侧校验。
- `/argue` 支持参数：`--threshold`、`--max-rounds`、`--composer`。
- 结果产物上传 gist 并在 summary 中附链接。
