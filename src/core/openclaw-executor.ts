import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AppConfig } from "../config.js";
import type { CanonicalEvent, ExecutionResult } from "../types.js";
import {
  OpenClawHookAcceptedSchema,
  OpenClawHookRequestSchema,
  buildAgentInstruction
} from "./openclaw-contract.js";
import { resolveConversationSessionKey } from "./conversation-session-store.js";

export interface OpenClawDispatchTarget {
  logicalAgentId: string;
  executionAgentId: string;
  sessionKey?: string;
  sessionMode?: "isolated" | "sticky";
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

export async function dispatchToOpenClaw(config: AppConfig, event: CanonicalEvent): Promise<ExecutionResult> {
  const errors: Array<{ agent: string; error: string }> = [];
  const succeededAgents: string[] = [];

  const agents = event.routing.targetAgents.map((agent) => resolveOpenClawDispatchTarget(config, agent, event));
  const runs = event.routing.dispatch === "sequential"
    ? runSequential(agents, (agent) => invokeAgent(config, event, agent, event.routing.userPrompt))
    : runParallel(agents, (agent) => invokeAgent(config, event, agent, event.routing.userPrompt));

  const results = await runs;
  for (const r of results) {
    if (!r.ok) errors.push({ agent: r.agent, error: r.error ?? "unknown_error" });
    else succeededAgents.push(r.agent);
  }

  return {
    accepted: errors.length < agents.length,
    succeededAgents,
    errors
  };
}

async function invokeAgent(
  config: AppConfig,
  event: CanonicalEvent,
  target: OpenClawDispatchTarget,
  userPrompt: string
): Promise<{ ok: boolean; agent: string; error?: string }> {
  const requestPayload = OpenClawHookRequestSchema.parse({
    message: buildAgentInstruction(
      {
        ...event,
        routing: { ...event.routing, userPrompt }
      },
      target.logicalAgentId,
      {
        executionAgentId: target.executionAgentId,
        sessionKey: target.sessionKey ?? "hook:meowhook",
        sessionRef: toFooterSessionRef(target.sessionKey),
        sessionId: resolveKnownOpenClawSessionId(target.executionAgentId, target.sessionKey),
        repoAccessScript: config.repoAccessScript
      }
    ),
    name: `MeowHook-GitHub-${target.logicalAgentId}`,
    agentId: target.executionAgentId,
    sessionKey: target.sessionKey,
    wakeMode: "now",
    sessionMode: target.sessionMode,
    deliver: false,
    timeoutSeconds: config.openclawHookTimeoutSeconds,
    callback: {
      url: config.agentCallbackUrl,
      token: config.agentCallbackToken,
      body: {
        traceId: event.traceId,
        logicalAgentId: target.logicalAgentId,
        executionAgentId: target.executionAgentId,
        requireTerminalHookResult: true
      }
    },
    context: {
      traceId: event.traceId,
      reply: event.reply,
      raw: event.raw
    }
  });

  const response = await fetch(config.openclawHookUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.openclawHookToken}`
    },
    body: JSON.stringify(requestPayload)
  });

  if (!response.ok) {
    return { ok: false, agent: target.logicalAgentId, error: `openclaw_hook_http_${response.status}` };
  }

  const rawText = await response.text();
  let parsed: unknown = {};
  if (rawText.trim().length > 0) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return { ok: false, agent: target.logicalAgentId, error: "openclaw_hook_invalid_json" };
    }
  }

  const accepted = OpenClawHookAcceptedSchema.safeParse(parsed);
  if (!accepted.success) {
    return { ok: false, agent: target.logicalAgentId, error: "openclaw_hook_unexpected_response" };
  }

  if (accepted.data.error) {
    return { ok: false, agent: target.logicalAgentId, error: `openclaw_hook_error_${accepted.data.error}` };
  }

  return { ok: true, agent: target.logicalAgentId };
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

function resolveKnownOpenClawSessionId(executionAgentId: string, sessionKey?: string): string | undefined {
  const normalizedSessionKey = sessionKey?.trim();
  if (!normalizedSessionKey) return undefined;

  const normalizedAgentId = executionAgentId.trim();
  if (!normalizedAgentId) return undefined;

  const sessionsRoot = process.env.OPENCLAW_AGENT_SESSIONS_ROOT?.trim()
    || join(homedir(), ".openclaw", "agents");
  const storePath = join(sessionsRoot, normalizedAgentId, "sessions", "sessions.json");

  try {
    const raw = readFileSync(storePath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, { sessionId?: unknown }>;
    const primaryKey = `agent:${normalizedAgentId}:${normalizedSessionKey}`;
    const fallbackKey = normalizedSessionKey;

    const sessionId = parsed[primaryKey]?.sessionId ?? parsed[fallbackKey]?.sessionId;
    if (typeof sessionId === "string" && sessionId.trim()) {
      return sessionId;
    }
    return undefined;
  } catch {
    return undefined;
  }
}
