import type { AppConfig } from "../config.js";
import type { CanonicalEvent, ExecutionResult } from "../types.js";
import {
  OpenClawHookAcceptedSchema,
  OpenClawHookRequestSchema,
  buildAgentInstruction
} from "./openclaw-contract.js";

export async function dispatchToOpenClaw(config: AppConfig, event: CanonicalEvent): Promise<ExecutionResult> {
  const errors: Array<{ agent: string; error: string }> = [];
  const succeededAgents: string[] = [];

  const agents = event.routing.targetAgents;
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
  agent: string,
  userPrompt: string
): Promise<{ ok: boolean; agent: string; error?: string }> {
  const requestPayload = OpenClawHookRequestSchema.parse({
    message: buildAgentInstruction(
      {
        ...event,
        routing: { ...event.routing, userPrompt }
      },
      agent
    ),
    name: `MeowHook-GitHub-${agent}`,
    agentId: agent,
    wakeMode: "now",
    deliver: false,
    model: config.openclawHookModel,
    fallbacks: [],
    timeoutSeconds: config.openclawHookTimeoutSeconds,
    callback: {
      url: config.agentCallbackUrl,
      token: config.agentCallbackToken,
      body: {
        traceId: event.traceId,
        agent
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
    return { ok: false, agent, error: `openclaw_hook_http_${response.status}` };
  }

  const rawText = await response.text();
  let parsed: unknown = {};
  if (rawText.trim().length > 0) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return { ok: false, agent, error: "openclaw_hook_invalid_json" };
    }
  }

  const accepted = OpenClawHookAcceptedSchema.safeParse(parsed);
  if (!accepted.success) {
    return { ok: false, agent, error: "openclaw_hook_unexpected_response" };
  }

  if (accepted.data.error) {
    return { ok: false, agent, error: `openclaw_hook_error_${accepted.data.error}` };
  }

  return { ok: true, agent };
}

async function runParallel<T>(items: string[], fn: (item: string) => Promise<T>): Promise<T[]> {
  return Promise.all(items.map(fn));
}

async function runSequential<T>(items: string[], fn: (item: string) => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  for (const item of items) {
    out.push(await fn(item));
  }
  return out;
}
