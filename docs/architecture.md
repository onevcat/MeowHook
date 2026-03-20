# MeowHook Architecture

## 1. Overview

MeowHook 采用统一事件管道：

1. Webhook Ingress
2. Platform Detection
3. Source Adapter (verify + decode)
4. Event Parser (to Canonical Event)
5. Authorization (platform whitelist)
6. Agent Executor (OpenClaw)
7. Action Adapter (write back to source platform)
8. Audit & Observability

当前 Phase 1 仅实现 GitHub Adapter，但核心接口按多平台扩展设计。

---

## 2. Canonical Event Schema

> 目标：把不同平台 webhook 统一成一种内部事件，后续执行层和回写层不关心平台细节。

```ts
export interface CanonicalEvent {
  // Trace
  traceId: string;           // 全链路唯一 ID
  receivedAt: string;        // ISO 时间

  // Source
  source: {
    platform: "github" | string;
    eventType: string;       // e.g. issue_comment.created
    deliveryId?: string;     // 平台投递 ID（幂等去重）
    signatureValid: boolean;
  };

  // Actor
  actor: {
    id?: string;
    login: string;           // e.g. onevcat
    type?: string;           // User/Bot/etc
  };

  // Resource context
  context: {
    repository?: string;     // owner/repo
    resourceType: "issue" | "pull_request" | "comment" | string;
    resourceId?: string;
    number?: number;         // issue/pr number
    url?: string;
    commentId?: string;
    commentUrl?: string;
    commentBody?: string;
    branch?: string;
    commitSha?: string;
  };

  // Intent extracted from content
  intent: {
    mentionedAgents: string[];   // e.g. ["onevtail"]
    command?: string;            // e.g. /review
    args?: string;               // trailing text
    rawText: string;
  };

  // Reply target
  replyTarget: {
    platform: string;
    channel?: string;
    targetId?: string;       // issue/pr/comment thread id
  };

  // Raw payload for debugging/audit (masked if needed)
  raw: unknown;
}
```

### 2.1 Notes

- `traceId`: 使用 `platform + deliveryId + hash` 组合，便于跨模块追踪。
- `source.deliveryId`: 幂等键核心字段之一。
- `intent`: 仅保留“触发执行”所需语义，避免 parser 与 executor 强耦合。
- `raw`: 审计可用，但要遵守脱敏策略。

---

## 3. Adapter Interfaces

### 3.1 Source Adapter

负责平台识别、验签、事件解码。

```ts
export interface SourceAdapter {
  platform: string;

  canHandle(req: IncomingRequest): boolean;

  verify(req: IncomingRequest): Promise<{ ok: true } | { ok: false; reason: string }>;

  parse(req: IncomingRequest): Promise<CanonicalEvent | null>;
}
```

### 3.2 Action Adapter

负责把执行状态与结果写回来源平台。

```ts
export interface ActionAdapter {
  platform: string;

  ack(event: CanonicalEvent, message: string): Promise<void>;      // 已接单

  success(event: CanonicalEvent, result: AgentResult): Promise<void>; // 成功回写

  failure(event: CanonicalEvent, error: ErrorLike): Promise<void>;    // 失败回写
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

## 4. Authorization Layer (Whitelist)

平台级白名单配置：

```ts
export interface AuthConfig {
  byPlatform: Record<string, {
    allowedUsers: string[];   // e.g. { github: ["onevcat"] }
    denyMode?: "silent" | "comment";
  }>;
}
```

判定逻辑：

1. 从 `CanonicalEvent.actor.login` 获取触发者。
2. 按 `source.platform` 读取白名单。
3. 不在白名单：
   - 不触发执行；
   - 按 `denyMode` 决定静默或回写拒绝提示；
   - 记录审计日志（traceId + actor + reason）。

---

## 5. Execution Boundary (OpenClaw)

Executor 输入：`CanonicalEvent` + runtime config。输出：`AgentResult`。

```ts
export interface AgentResult {
  summary: string;
  details?: string;
  artifacts?: Array<{ name: string; url?: string; content?: string }>;
  startedAt: string;
  endedAt: string;
  ok: boolean;
}
```

建议执行阶段：

1. `ack`（立即）
2. `run`（异步）
3. `success/failure`（最终回写）

---

## 6. Idempotency & Reliability

- 幂等键建议：`platform + deliveryId + eventType`。
- 重复投递直接返回 200 并跳过执行。
- 失败重试遵循指数退避，避免平台限流。
- 回写失败需单独重试，不应丢失执行结果。

---

## 7. Observability

最少日志字段：

- `traceId`
- `platform`
- `eventType`
- `actor`
- `resource`
- `authResult`
- `executionStatus`
- `writebackStatus`
- `durationMs`

建议后续增加：

- Metrics（触发量、拒绝量、成功率、平均耗时）
- Dead-letter queue（解析失败/回写失败）

---

## 8. Phase 1 Scope

当前只实现：

- `GitHubSourceAdapter`
- `GitHubActionAdapter`
- `WhitelistAuth(github: ["onevcat"])`
- `OpenClawExecutor`

其余平台保留接口，不进入当前实现。