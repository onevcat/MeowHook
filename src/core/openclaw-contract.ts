import { z } from "zod";
import type { CanonicalEvent } from "../types.js";

export const OpenClawHookRequestSchema = z.object({
  message: z.string().min(1),
  name: z.string().min(1),
  agentId: z.string().min(1),
  wakeMode: z.enum(["now", "next-heartbeat"]).default("now"),
  deliver: z.boolean().default(false),
  timeoutSeconds: z.number().int().positive().max(1800),
  context: z.object({
    traceId: z.string().min(1),
    reply: z.object({
      platform: z.string().min(1),
      targetRef: z.string().min(1)
    }),
    raw: z.object({
      headers: z.record(z.string()),
      payload: z.unknown()
    })
  })
});

export const OpenClawHookAcceptedSchema = z.object({
  ok: z.boolean().optional(),
  accepted: z.boolean().optional(),
  status: z.string().optional(),
  error: z.string().optional()
});

export function buildAgentInstruction(
  event: CanonicalEvent,
  agent: string,
  callback: { url: string; token: string }
): string {
  const target = safeParseTargetRef(event.reply.targetRef);

  return [
    `You are ${agent}.`,
    "Task source: GitHub webhook",
    `TraceId: ${event.traceId}`,
    `User: @${event.actor.login}`,
    `Prompt: ${event.routing.userPrompt}`,
    "",
    "Writeback target (MUST use this):",
    `reply.targetRef: ${event.reply.targetRef}`,
    "",
    "Execution contract:",
    "1) Understand the task from userPrompt and webhook context below.",
    "2) Post the FINAL result to GitHub using your own gh auth identity.",
    "3) Use ONLY reply.targetRef as the writeback target.",
    "4) Include traceId in your final GitHub comment.",
    "5) If GitHub comment fails (auth/permission/API), return a structured error message including root cause and command output.",
    "6) Do not ask MeowHook to post comments on your behalf.",
    "",
    "Recommended GitHub writeback steps:",
    target
      ? `- Fetch source comment: gh api repos/${target.owner}/${target.repo}/issues/comments/${target.commentId}`
      : "- Parse owner/repo/commentId from reply.targetRef first.",
    "- Extract issue_url from returned JSON.",
    "- Post issue/PR comment via: gh api <issue_url>/comments -f body='...'.",
    "",
    "After posting GitHub comment, notify MeowHook callback:",
    `- Success callback: curl -sS -X POST '${callback.url}' -H 'content-type: application/json' -H 'x-meowhook-callback-token: ${callback.token}' -d '{\"traceId\":\"${event.traceId}\",\"agent\":\"${agent}\",\"ok\":true}'`,
    `- Failure callback: curl -sS -X POST '${callback.url}' -H 'content-type: application/json' -H 'x-meowhook-callback-token: ${callback.token}' -d '{\"traceId\":\"${event.traceId}\",\"agent\":\"${agent}\",\"ok\":false,\"error\":\"<reason>\"}'`,
    "",
    "Webhook context (JSON):",
    JSON.stringify(
      {
        source: event.source,
        actor: event.actor,
        routing: event.routing,
        reply: event.reply,
        rawPayload: event.raw.payload
      },
      null,
      2
    )
  ].join("\n");
}

function safeParseTargetRef(input: string): { owner: string; repo: string; commentId: number } | null {
  try {
    const parsed = JSON.parse(input) as { owner?: string; repo?: string; commentId?: number };
    if (!parsed.owner || !parsed.repo || typeof parsed.commentId !== "number") return null;
    return { owner: parsed.owner, repo: parsed.repo, commentId: parsed.commentId };
  } catch {
    return null;
  }
}
