import type { AppConfig } from "../config.js";
import type { CanonicalEvent, ExecutionResult } from "../types.js";

export async function dispatchToOpenClaw(config: AppConfig, event: CanonicalEvent): Promise<ExecutionResult> {
  const errors: Array<{ agent: string; error: string }> = [];

  const agents = event.routing.targetAgents;
  const runs = event.routing.dispatch === "sequential"
    ? runSequential(agents, (agent) => invokeAgent(config, event, agent, event.routing.userPrompt))
    : runParallel(agents, (agent) => invokeAgent(config, event, agent, event.routing.userPrompt));

  const results = await runs;
  for (const r of results) {
    if (!r.ok) errors.push({ agent: r.agent, error: r.error ?? "unknown_error" });
  }

  return {
    accepted: errors.length < agents.length,
    errors
  };
}

async function invokeAgent(
  config: AppConfig,
  event: CanonicalEvent,
  agent: string,
  userPrompt: string
): Promise<{ ok: boolean; agent: string; error?: string }> {
  const message = [
    `You are ${agent}.`,
    `Task source: GitHub webhook`,
    `TraceId: ${event.traceId}`,
    `User: @${event.actor.login}`,
    `Prompt: ${userPrompt}`,
    "",
    "Requirements:",
    "1) Do the requested work based on provided raw webhook context.",
    "2) Post the final result comment to GitHub using your own gh auth identity.",
    "3) Comment target is specified by targetRef; do not change target.",
    "4) Include traceId in your final comment.",
    "5) If GitHub comment fails (auth/permission/API), return structured error."
  ].join("\n");

  const response = await fetch(config.openclawHookUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.openclawHookToken}`
    },
    body: JSON.stringify({
      message,
      name: `MeowHook-GitHub-${agent}`,
      agentId: agent,
      wakeMode: "now",
      deliver: false,
      timeoutSeconds: 180,
      model: undefined,
      context: {
        traceId: event.traceId,
        reply: event.reply,
        raw: event.raw
      }
    })
  });

  if (!response.ok) {
    return { ok: false, agent, error: `openclaw_hook_http_${response.status}` };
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
