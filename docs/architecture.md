# MeowHook Architecture

## 1. 设计目标

MeowHook 的 webhook 层保持“薄”：

- **做少量必要结构化**（验签、幂等、授权、回写定位）
- **尽量不做业务语义判断**
- **把原始事件（raw）转发给 Agent 理解**

核心链路：

1. Webhook Ingress
2. Platform Detection
3. Source Adapter（verify + normalize envelope）
4. Authorization（platform whitelist）
5. Agent Executor（OpenClaw，携带 raw event）
6. Action Adapter（回写来源平台）
7. Audit & Observability

当前已实现 GitHub + Linear，但抽象仍可扩展到其他平台。

---

## 2. Canonical Event（轻量 Envelope）

> CanonicalEvent 只承载“系统运行必须信息”，而不是平台业务细节。

```ts
export interface CanonicalEvent {
  // Trace
  traceId: string;          // 全链路 ID
  receivedAt: string;       // ISO 时间

  // Source
  source: {
    platform: string;       // e.g. github
    eventType: string;      // e.g. issue_comment.created
    deliveryId?: string;    // 幂等关键字段
    signatureValid: boolean;
  };

  // Who triggered this
  actor: {
    login: string;          // e.g. onevcat
    id?: string;
    type?: string;
  };

  // Lightweight routing intent
  routing: {
    mentionedAgents: string[]; // from raw text, e.g. ["onevtail", "onevclaw"]
    targetAgents: string[];    // resolved execution targets (supports multi-agent)
    dispatch: "parallel" | "sequential";
    userPrompt: string;        // mention 后正文（自然语言，不强制 /command）
  };

  // Writeback target (opaque ref)
  reply: {
    platform: string;
    targetRef: string;      // 平台侧回写定位符，具体结构由 adapter 自己解析
  };

  // Raw webhook for agent understanding + audit
  raw: {
    headers: Record<string, string>;
    payload: unknown;
  };
}
```

### 2.1 关键原则

- 不把 `issue/pr/comment` 字段硬编码进 CanonicalEvent。
- 平台细节优先留在 `raw.payload`。
- Agent 通过 raw 和少量引导词自行理解上下文。
- 多 mention 默认多 agent 执行，`dispatch` 默认 `parallel`。
- 多 agent 结果默认“各自回写”，不强制中心化汇总。

---

## 3. Adapter Interfaces

### 3.1 Source Adapter

职责：平台识别、验签、构造轻量 CanonicalEvent。

```ts
export interface SourceAdapter {
  platform: string;

  canHandle(req: IncomingRequest): boolean;

  verify(req: IncomingRequest): Promise<{ ok: true } | { ok: false; reason: string }>;

  parse(req: IncomingRequest): Promise<CanonicalEvent | null>;
}
```

### 3.2 Action Adapter

职责：在 webhook 层写入轻量状态信号（通常是 reaction）。多 agent 场景下，最终业务结果由各 agent 各自评论回写。

```ts
export interface ActionAdapter {
  platform: string;

  markWorking(event: CanonicalEvent): Promise<void>; // optional reaction
  markDone(event: CanonicalEvent): Promise<void>;    // optional reaction
  markFailed(event: CanonicalEvent): Promise<void>;  // optional reaction
}
```

### 3.3 Adapter Registry

```ts
export interface AdapterRegistry {
  registerSource(adapter: SourceAdapter): void;
  registerAction(adapter: ActionAdapter): void;
  resolveSource(req: IncomingRequest): SourceAdapter | null;
  resolveAction(platform: string): ActionAdapter | null;
}
```

---

## 4. Authorization（平台级白名单）

```ts
export interface AuthConfig {
  byPlatform: Record<string, {
    allowedUsers: string[];        // e.g. github: ["onevcat"]
    denyMode?: "silent" | "reaction"; // default: silent
  }>;
}
```

判定流程：

1. 从 `event.actor.login` 获取触发用户
2. 按 `event.source.platform` 取白名单
3. 不在白名单则拒绝执行
   - `denyMode=silent`：静默忽略（默认）
   - `denyMode=reaction`：可选打 `🚫` reaction
4. 写审计日志（traceId、actor、reason、intent）

---

## 5. Execution Boundary（OpenClaw）

Executor 输入：`CanonicalEvent` + runtime config。

Executor 应该把以下内容交给 Agent：

- `routing.userPrompt`（自然语言正文）
- `routing.targetAgents` + `routing.dispatch`（支持多 agent 并行/串行）
- `raw.headers + raw.payload`（脱敏后）
- `traceId`

```ts
export interface AgentResult {
  ok: boolean;
  summary: string;
  details?: string;
  artifacts?: Array<{ name: string; url?: string; content?: string }>;
  startedAt: string;
  endedAt: string;
}
```

执行阶段建议：

1. `markWorking`（reaction）
2. `run`（异步执行；多 agent 可并行）
3. `agent comment writeback`（最终回写；由每个 agent 各自回写自己的结果）
4. `markDone/markFailed`（reaction）

---

## 6. Idempotency & Reliability

- 幂等键建议：`platform + deliveryId + eventType`。
- 重复投递返回 200 并跳过执行。
- 执行和回写分离重试，避免结果丢失。
- 回写失败进入重试队列/死信队列。

---

## 7. Observability

最小日志字段：

- `traceId`
- `platform`
- `eventType`
- `deliveryId`
- `actor.login`（触发用户名）
- `authResult`（allow/deny）
- `denyReason`（如 not_in_whitelist）
- `intent.userPrompt`（可截断）
- `intent.mentionedAgents`
- `executionStatus`
- `writebackStatus`
- `durationMs`

---

## 8. 实现状态（GitHub + Linear）

当前实现范围：

- `GitHubSourceAdapter`
- `LinearSourceAdapter`
- `GitHubActionAdapter`
- `WhitelistAuth(github/linear: ["onevcat"])`
- `OpenClawExecutor`

其余平台暂不实现，但接口保持兼容。