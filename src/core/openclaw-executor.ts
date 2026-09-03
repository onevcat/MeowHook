import type { AppConfig } from "../config.js";
import type { CanonicalEvent, ExecutionResult } from "../types.js";
import { buildAgentInstruction } from "./openclaw-contract.js";
import { launchOpenClawAgentRun, type OpenClawCliRunHandle } from "./openclaw-cli-runner.js";
import { resolveKnownOpenClawSessionId } from "./openclaw-session-store.js";
import { resolveConversationSessionKey } from "./conversation-session-store.js";

export interface OpenClawDispatchTarget {
  logicalAgentId: string;
  executionAgentId: string;
  sessionKey?: string;
  sessionMode?: "isolated" | "sticky";
}

export interface OpenClawDispatchOptions {
  onCallbackDeliveryFailed?: (info: { traceId: string; logicalAgentId: string; detail: string }) => void;
}

// Live CLI runs keyed by trace + logical agent so the Ops dashboard can cancel them in-process.
const activeRuns = new Map<string, OpenClawCliRunHandle>();

function runKey(traceId: string, logicalAgentId: string): string {
  return `${traceId}\u0000${logicalAgentId}`;
}

/** Sends SIGTERM to the live CLI run; the CLI aborts the Gateway run itself on termination. */
export function cancelOpenClawRun(traceId: string, logicalAgentId: string): boolean {
  const run = activeRuns.get(runKey(traceId, logicalAgentId));
  if (!run) return false;
  run.cancel();
  return true;
}

export function resolveOpenClawDispatchTarget(
  config: AppConfig,
  logicalAgentId: string,
  event?: CanonicalEvent
): OpenClawDispatchTarget {
  const executionAgentId = config.openclawAgentExecutionTargets[logicalAgentId] ?? logicalAgentId;
  const baseSessionKey =
    config.openclawAgentSessionKeys[logicalAgentId]
    ?? `hook:meowhook:${logicalAgentId}`;

  if (event) {
    const conversationSessionKey = resolveConversationSessionKey({
      event,
      logicalAgentId,
      baseSessionKey
    });

    if (conversationSessionKey) {
      return {
        logicalAgentId,
        executionAgentId,
        sessionKey: conversationSessionKey,
        sessionMode: "sticky"
      };
    }

    return {
      logicalAgentId,
      executionAgentId,
      sessionKey: baseSessionKey,
      sessionMode: "isolated"
    };
  }

  const sessionKey =
    config.openclawAgentSessionKeys[logicalAgentId]
    ?? (executionAgentId !== logicalAgentId ? `hook:meowhook:${logicalAgentId}` : undefined);

  return {
    logicalAgentId,
    executionAgentId,
    sessionKey
  };
}

export async function dispatchToOpenClaw(
  config: AppConfig,
  event: CanonicalEvent,
  options: OpenClawDispatchOptions = {}
): Promise<ExecutionResult> {
  const errors: Array<{ agent: string; error: string }> = [];
  const succeededAgents: string[] = [];
  const succeededTargets: OpenClawDispatchTarget[] = [];

  const agents = event.routing.targetAgents.map((agent) => resolveOpenClawDispatchTarget(config, agent, event));
  const invoke = (agent: OpenClawDispatchTarget) => invokeAgent(config, event, agent, event.routing.userPrompt, options);
  const runs = event.routing.dispatch === "sequential"
    ? runSequential(agents, invoke)
    : runParallel(agents, invoke);

  const results = await runs;
  for (const [index, r] of results.entries()) {
    if (!r.ok) errors.push({ agent: r.agent, error: r.error ?? "unknown_error" });
    else {
      succeededAgents.push(r.agent);
      // Report the session key the run was actually started with (isolated runs get a per-trace suffix).
      succeededTargets.push({ ...agents[index], sessionKey: r.sessionKey });
    }
  }

  return {
    accepted: errors.length < agents.length,
    succeededAgents,
    succeededTargets,
    errors
  };
}

async function invokeAgent(
  config: AppConfig,
  event: CanonicalEvent,
  target: OpenClawDispatchTarget,
  userPrompt: string,
  options: OpenClawDispatchOptions
): Promise<{ ok: boolean; agent: string; sessionKey: string; error?: string }> {
  const baseSessionKey = target.sessionKey ?? `hook:meowhook:${target.logicalAgentId}`;
  const sessionKey = target.sessionMode === "isolated"
    ? `${baseSessionKey}:isolated:${event.traceId}`
    : baseSessionKey;
  const message = buildAgentInstruction(
    {
      ...event,
      routing: { ...event.routing, userPrompt }
    },
    target.logicalAgentId,
    {
      executionAgentId: target.executionAgentId,
      sessionKey,
      sessionRef: toFooterSessionRef(sessionKey),
      sessionId: resolveKnownOpenClawSessionId(target.executionAgentId, sessionKey),
      repoAccessScript: config.repoAccessScript
    }
  );
  const run = launchOpenClawAgentRun({
    cliPath: config.openclawCliPath,
    agentId: target.executionAgentId,
    sessionKey,
    message,
    timeoutSeconds: config.openclawHookTimeoutSeconds,
    callbackUrl: config.agentCallbackUrl,
    callbackToken: config.agentCallbackToken,
    callbackBody: {
      traceId: event.traceId,
      agent: target.logicalAgentId,
      logicalAgentId: target.logicalAgentId,
      executionAgentId: target.executionAgentId
    },
    onCallbackDeliveryFailed: (detail) =>
      options.onCallbackDeliveryFailed?.({ traceId: event.traceId, logicalAgentId: target.logicalAgentId, detail })
  });

  try {
    await run.started;
    const key = runKey(event.traceId, target.logicalAgentId);
    activeRuns.set(key, run);
    void run.completion.finally(() => {
      if (activeRuns.get(key) === run) activeRuns.delete(key);
    });
    return { ok: true, agent: target.logicalAgentId, sessionKey };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, agent: target.logicalAgentId, sessionKey, error: `openclaw_cli_spawn_failed: ${detail}` };
  }
}

async function runParallel<T>(items: OpenClawDispatchTarget[], fn: (item: OpenClawDispatchTarget) => Promise<T>): Promise<T[]> {
  return Promise.all(items.map(fn));
}

async function runSequential<T>(items: OpenClawDispatchTarget[], fn: (item: OpenClawDispatchTarget) => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  for (const item of items) {
    out.push(await fn(item));
  }
  return out;
}

function toFooterSessionRef(sessionKey?: string): string | undefined {
  if (!sessionKey) return undefined;
  const trimmed = sessionKey.trim();
  if (!trimmed) return undefined;

  const contextMarker = ":ctx:";
  const markerIndex = trimmed.indexOf(contextMarker);
  if (markerIndex >= 0) {
    return trimmed.slice(markerIndex + contextMarker.length);
  }

  return trimmed;
}
