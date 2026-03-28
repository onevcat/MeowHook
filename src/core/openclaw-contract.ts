import { z } from "zod";
import type { CanonicalEvent } from "../types.js";

export const OpenClawHookRequestSchema = z.object({
  message: z.string().min(1),
  name: z.string().min(1),
  agentId: z.string().min(1),
  wakeMode: z.enum(["now", "next-heartbeat"]).default("now"),
  deliver: z.boolean().default(false),
  model: z.string().min(1).optional(),
  fallbacks: z.array(z.string().min(1)).optional(),
  timeoutSeconds: z.number().int().positive().max(1800),
  callback: z.object({
    url: z.string().url(),
    token: z.string().min(1),
    body: z.record(z.unknown()).optional()
  }).optional(),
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
  agent: string
): string {
  const target = safeParseTargetRef(event.reply.targetRef);
  const ghLoginForAccess = resolveGithubLoginForAccess(agent, event.routing.mentionedAgents);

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
    "1) Prioritize one-turn completion with useful final output. Only ask follow-up questions when absolutely necessary.",
    `2) Expected GitHub author identity for this task is: ${ghLoginForAccess}.`,
    "3) BEFORE any GitHub write, enforce identity:",
    `   gh auth switch --user ${ghLoginForAccess} && gh api user --jq .login`,
    `   If result is not exactly '${ghLoginForAccess}', STOP and report failure via callback (do not post as another user).`,
    "4) Use ONLY reply.targetRef as the writeback target.",
    "5) Format traceId as a quote line at the end, e.g. '> traceId: <id>'.",
    "6) If GitHub comment fails (auth/permission/API), return a structured error message including root cause and command output.",
    "7) Do not ask MeowHook to post comments on your behalf.",
    "8) When posting GitHub comments via gh, DO NOT embed literal \\n in command strings; use heredoc or @file for multiline body.",
    "9) For local repo work: first look under ~/Projects/<repo>. If not found locally, clone it before operating.",
    "10) It is STRICTLY FORBIDDEN to post with account onevcat for this automation path unless expected identity is onevcat.",
    "",
    "Recommended GitHub writeback steps:",
    target
      ? `- Preflight access: gh repo view ${target.owner}/${target.repo} --json viewerPermission --jq .viewerPermission`
      : "- Parse owner/repo/commentId from reply.targetRef first, then run preflight gh repo view owner/repo.",
    "- If preflight fails and repo owner is onevcat, run auto-access script:",
    target
      ? `  /Users/onevcat/.openclaw/workspace/skills-shared/repo-access/scripts/ensure-repo-access.sh ${target.owner}/${target.repo} ${ghLoginForAccess} push`
      : "  /Users/onevcat/.openclaw/workspace/skills-shared/repo-access/scripts/ensure-repo-access.sh <owner/repo> <agent-login> push",
    "- Re-run preflight to ensure permission is ready.",
    "- Extract issue/PR number from source comment (works for both issues and PRs):",
    target
      ? `  ISSUE_NUM=$(gh api repos/${target.owner}/${target.repo}/issues/comments/${target.commentId} --jq '.issue_url | split("/") | last')`
      : "  ISSUE_NUM=$(gh api repos/<owner>/<repo>/issues/comments/<commentId> --jq '.issue_url | split(\"/\") | last')",
    "- Write reply to /tmp/mh-reply.md (append '> traceId: <id>' at the end), then post:",
    target
      ? `  gh issue comment "$ISSUE_NUM" --repo ${target.owner}/${target.repo} --body-file /tmp/mh-reply.md`
      : '  gh issue comment "$ISSUE_NUM" --repo <owner>/<repo> --body-file /tmp/mh-reply.md',
    "  Note: gh issue comment works for both issues and PRs — no need to distinguish.",

    "",
    "MeowHook callback is handled by platform-level hook callback (no manual curl callback required).",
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

function resolveGithubLoginForAccess(agentId: string, mentionedAgents: string[]): string {
  if (agentId === "main" && mentionedAgents.map((x) => x.toLowerCase()).includes("onevclaw")) {
    return "onevclaw";
  }
  return agentId;
}
