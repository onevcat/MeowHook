import { randomUUID } from "node:crypto";
import type { AgentTaskDelegate, AgentTaskInput, AgentTaskResult, RoundTaskInput } from "@onevcat/argue";
import {
  ActionTaskResultSchema,
  AgentTaskResultSchema,
  DebateRoundTaskOutputContentSchema,
  FinalVoteTaskOutputContentSchema,
  InitialRoundTaskOutputContentSchema,
  ReportTaskOutputContentSchema,
} from "@onevcat/argue";
import type { AppConfig } from "../../config.js";
import type { CanonicalEvent } from "../../types.js";
import { OpenClawHookAcceptedSchema } from "../openclaw-contract.js";
import { resolveOpenClawDispatchTarget } from "../openclaw-executor.js";

type DeferredTaskResult = {
  task: AgentTaskInput;
  done: boolean;
  resolve: (value: { ok: boolean; output?: AgentTaskResult; error?: string }) => void;
  promise: Promise<{ ok: boolean; output?: AgentTaskResult; error?: string }>;
};

const pendingArgueTasks = new Map<string, DeferredTaskResult>();

export interface ArgueTaskCallbackPayload {
  ok: boolean;
  status?: string;
  error?: string;
  summary?: string;
  outputText?: string;
  argueTaskId?: string;
}

export class OpenClawArgueDelegate implements AgentTaskDelegate {
  private seq = 0;

  constructor(
    private readonly config: AppConfig,
    private readonly event: CanonicalEvent,
  ) {}

  async dispatch(task: AgentTaskInput) {
    const taskId = `argue-${this.event.traceId}-${this.seq++}-${randomUUID()}`;
    const deferred = createDeferred(task);
    pendingArgueTasks.set(taskId, deferred);

    const target = resolveOpenClawDispatchTarget(this.config, task.participantId, this.event);
    const sessionKey = `hook:meowhook:argue:${this.event.traceId}:${task.participantId}`;

    const response = await fetch(this.config.openclawHookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.config.openclawHookToken}`,
      },
      body: JSON.stringify({
        message: buildArgueTaskMessage(task),
        name: `MeowHook-Argue-${task.participantId}`,
        agentId: target.executionAgentId,
        sessionKey,
        sessionMode: "sticky",
        wakeMode: "now",
        deliver: false,
        timeoutSeconds: this.config.openclawHookTimeoutSeconds,
        callback: {
          url: this.config.agentCallbackUrl,
          token: this.config.agentCallbackToken,
          body: {
            traceId: this.event.traceId,
            logicalAgentId: task.participantId,
            executionAgentId: target.executionAgentId,
            argueTaskId: taskId,
            taskKind: task.kind,
            ...(task.kind === "round" ? { phase: task.phase, round: task.round } : {}),
          },
        },
        context: {
          traceId: this.event.traceId,
          reply: this.event.reply,
          raw: this.event.raw,
        },
      }),
    });

    if (!response.ok) {
      pendingArgueTasks.delete(taskId);
      throw new Error(`openclaw_hook_http_${response.status}`);
    }

    const rawText = await response.text();
    let parsed: unknown = {};
    if (rawText.trim()) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        pendingArgueTasks.delete(taskId);
        throw new Error("openclaw_hook_invalid_json");
      }
    }

    const accepted = OpenClawHookAcceptedSchema.safeParse(parsed);
    if (!accepted.success) {
      pendingArgueTasks.delete(taskId);
      throw new Error("openclaw_hook_unexpected_response");
    }

    if (accepted.data.error) {
      pendingArgueTasks.delete(taskId);
      throw new Error(`openclaw_hook_error_${accepted.data.error}`);
    }

    return {
      taskId,
      participantId: task.participantId,
      kind: task.kind,
    };
  }

  async awaitResult(taskId: string, timeoutMs?: number) {
    const pending = pendingArgueTasks.get(taskId);
    if (!pending) {
      return { ok: false, error: `unknown_task_id:${taskId}` };
    }

    const effectiveTimeoutMs =
      typeof timeoutMs === "number" && timeoutMs > 0
        ? timeoutMs
        : Math.max(1, this.config.openclawHookTimeoutSeconds * 1_000);

    try {
      return await withTimeout(pending.promise, effectiveTimeoutMs);
    } catch {
      return { ok: false, error: "__timeout__" };
    } finally {
      pendingArgueTasks.delete(taskId);
    }
  }

  async cancel(taskId: string) {
    const pending = pendingArgueTasks.get(taskId);
    if (!pending) {
      return;
    }
    if (!pending.done) {
      pending.done = true;
      pending.resolve({ ok: false, error: "cancelled" });
    }
    pendingArgueTasks.delete(taskId);
  }
}

export function settleArgueTaskFromCallback(payload: ArgueTaskCallbackPayload): boolean {
  const taskId = payload.argueTaskId?.trim();
  if (!taskId) {
    return false;
  }

  const pending = pendingArgueTasks.get(taskId);
  if (!pending || pending.done) {
    return false;
  }

  pending.done = true;

  if (!payload.ok) {
    pending.resolve({ ok: false, error: payload.error ?? payload.status ?? "task_failed" });
    return true;
  }

  const candidateText = (payload.outputText ?? payload.summary ?? "").trim();
  if (!candidateText) {
    pending.resolve({ ok: false, error: "missing_output_text" });
    return true;
  }

  try {
    const output = normalizeTaskOutputFromText(pending.task, candidateText);
    pending.resolve({ ok: true, output });
  } catch (error) {
    pending.resolve({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }

  return true;
}

function createDeferred(task: AgentTaskInput): DeferredTaskResult {
  let resolveFn: DeferredTaskResult["resolve"] | null = null;
  const promise = new Promise<{ ok: boolean; output?: AgentTaskResult; error?: string }>((resolve) => {
    resolveFn = resolve;
  });

  return {
    task,
    done: false,
    resolve: (value) => resolveFn?.(value),
    promise,
  };
}

function buildArgueTaskMessage(task: AgentTaskInput): string {
  if (task.kind === "action") {
    return [
      "You are executing one ACTION task in MeowHook argue mode.",
      "Return EXACTLY one JSON object. No markdown/code fences.",
      "Preferred output shape:",
      '{"kind":"action","output":{"fullResponse":"...","summary":"..."}}',
      "",
      "Task JSON:",
      JSON.stringify(task, null, 2),
    ].join("\n");
  }

  if (task.kind === "report") {
    return [
      "You are executing one REPORT task in MeowHook argue mode.",
      "Return EXACTLY one JSON object. No markdown/code fences.",
      "You can return either:",
      "1) wrapped result: {kind:'report', output:{...}}",
      "2) direct report content object matching FinalReport",
      "",
      "Task JSON:",
      JSON.stringify(task, null, 2),
    ].join("\n");
  }

  return [
    "You are executing one ROUND task in MeowHook argue mode.",
    "Return EXACTLY one JSON object. No markdown/code fences.",
    "You can return either:",
    "1) wrapped result: {kind:'round', output:{...}}",
    "2) direct round content object (fullResponse/summary/judgements/...)",
    "",
    "Task JSON:",
    JSON.stringify(task, null, 2),
  ].join("\n");
}

function normalizeTaskOutputFromText(task: AgentTaskInput, text: string): AgentTaskResult {
  if (task.kind === "action") {
    return {
      kind: "action",
      output: {
        fullResponse: text,
        summary: text.length > 200 ? `${text.slice(0, 200)}...` : text,
      },
    };
  }

  return normalizeTaskOutput(task, parseJsonObject(text));
}

function normalizeTaskOutput(task: AgentTaskInput, candidate: unknown): AgentTaskResult {
  const wrapped = AgentTaskResultSchema.safeParse(candidate);
  if (wrapped.success) {
    assertWrappedOutputMatchesTask(task, wrapped.data);
    return wrapped.data;
  }

  if (task.kind === "action") {
    const structured = ActionTaskResultSchema.safeParse({
      kind: "action",
      output: candidate,
    });
    if (structured.success) {
      return structured.data;
    }

    const text = typeof candidate === "string" ? candidate : JSON.stringify(candidate);
    return {
      kind: "action",
      output: {
        fullResponse: text,
        summary: text.length > 200 ? `${text.slice(0, 200)}...` : text,
      },
    };
  }

  if (task.kind === "report") {
    const content = ReportTaskOutputContentSchema.parse(candidate);
    return {
      kind: "report",
      output: content,
    };
  }

  const roundContent = getRoundContentSchema(task).parse(normalizeRoundCandidate(task, candidate));
  return {
    kind: "round",
    output: {
      participantId: task.participantId,
      phase: task.phase,
      round: task.round,
      ...roundContent,
    } as any,
  };
}

function normalizeRoundCandidate(task: RoundTaskInput, candidate: unknown): unknown {
  if (task.phase !== "initial") {
    return candidate;
  }

  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return candidate;
  }

  const value = candidate as Record<string, unknown>;
  const taskTitle = typeof value.taskTitle === "string" ? value.taskTitle.trim() : "";
  if (taskTitle.length > 0) {
    return candidate;
  }

  return {
    ...value,
    taskTitle: deriveInitialTaskTitle(task.prompt),
  };
}

function deriveInitialTaskTitle(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, " ").trim();
  if (!singleLine) {
    return "Argue task";
  }

  const maxChars = 60;
  return singleLine.length > maxChars ? `${singleLine.slice(0, maxChars - 3)}...` : singleLine;
}

function getRoundContentSchema(task: RoundTaskInput) {
  if (task.phase === "initial") {
    return InitialRoundTaskOutputContentSchema;
  }

  if (task.phase === "debate") {
    return DebateRoundTaskOutputContentSchema;
  }

  return FinalVoteTaskOutputContentSchema;
}

function assertWrappedOutputMatchesTask(task: AgentTaskInput, result: AgentTaskResult): void {
  if (task.kind !== result.kind) {
    throw new Error(`Task/result kind mismatch: expected ${task.kind}, got ${result.kind}`);
  }

  if (task.kind !== "round" || result.kind !== "round") {
    return;
  }

  if (result.output.participantId !== task.participantId) {
    throw new Error(
      `Round output participant mismatch: expected ${task.participantId}, got ${result.output.participantId}`,
    );
  }

  if (String(result.output.phase) !== String(task.phase)) {
    throw new Error(`Round output phase mismatch: expected ${task.phase}, got ${result.output.phase}`);
  }

  if (result.output.round !== task.round) {
    throw new Error(`Round output round mismatch: expected ${task.round}, got ${result.output.round}`);
  }
}

function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch?.[1]) {
    return fenceMatch[1].trim();
  }
  return trimmed;
}

function extractJsonObject(text: string): string | null {
  const cleaned = stripCodeFences(text);
  if (!cleaned) return null;

  if (cleaned.startsWith("{") && cleaned.endsWith("}")) {
    return cleaned;
  }

  const objectStart = cleaned.indexOf("{");
  if (objectStart === -1) {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = objectStart; index < cleaned.length; index += 1) {
    const char = cleaned[index];

    if (escaped) {
      escaped = false;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      continue;
    }

    if (char === '"') {
      inString = !inString;
      continue;
    }

    if (inString) {
      continue;
    }

    if (char === "{") {
      depth += 1;
      continue;
    }

    if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return cleaned.slice(objectStart, index + 1);
      }
    }
  }

  return null;
}

function parseJsonObject(text: string): unknown {
  const candidate = extractJsonObject(text);
  if (!candidate) {
    throw new Error("No JSON object found in output");
  }

  try {
    return JSON.parse(candidate);
  } catch (error) {
    throw new Error(`Invalid JSON output: ${String(error)}`);
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs?: number): Promise<T> {
  if (typeof timeoutMs !== "number" || timeoutMs <= 0) {
    return promise;
  }

  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    timer.unref?.();

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
