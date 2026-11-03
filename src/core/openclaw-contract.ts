import type { CanonicalEvent } from "../types.js";

type CommentTarget = { owner: string; repo: string; commentId: number };
type CiAutofixTarget = {
  owner: string;
  repo: string;
  workflowRunId: number;
  workflowUrl: string;
  headBranch: string;
  headSha: string;
  pullRequestNumbers: number[];
  maxRounds: number;
  ciAutofix: true;
};

type LinearIssueTarget = {
  platform: "linear";
  issueId: string;
  issueIdentifier?: string;
  issueTitle?: string;
  issueUrl?: string;
  commentId?: string;
};

type DiagnosticFooterContext = {
  executionAgentId: string;
  sessionKey: string;
  sessionRef?: string;
  sessionId?: string;
  repoAccessScript?: string;
};

export function buildAgentInstruction(
  event: CanonicalEvent,
  logicalAgentId: string,
  diagnostics?: DiagnosticFooterContext
): string {
  const parsedTarget = parseTargetRef(event.reply.targetRef);
  const ghLoginForAccess = resolveGithubLoginForAccess(logicalAgentId, event.routing.mentionedAgents);

  if (parsedTarget?.kind === "linear-issue") {
    return buildLinearIssueInstruction(event, parsedTarget.value, logicalAgentId);
  }

  if (parsedTarget?.kind === "ci-autofix") {
    return buildCiAutofixInstruction(event, parsedTarget.value, ghLoginForAccess, logicalAgentId);
  }

  const target = parsedTarget?.kind === "comment" ? parsedTarget.value : null;
  const repoAccessScript = diagnostics?.repoAccessScript?.trim();
  const repoAccessCommand = repoAccessScript
    ? formatRepoAccessCommand(repoAccessScript, target, ghLoginForAccess)
    : null;
  // Rendered at the write step, not only in the contract header: OpenClaw may drop the head of this
  // instruction when it reassembles context for a continuation turn.
  const footerLines = [
    `> 🧵 ${event.traceId} · 🐾 ${logicalAgentId} → ${diagnostics?.executionAgentId ?? logicalAgentId}`,
    `> 🪝 ${diagnostics?.sessionRef ?? diagnostics?.sessionKey ?? "hook:meowhook"}`,
    `> 🆔 ${diagnostics?.sessionId ?? "${OPENCLAW_SESSION_ID:-pending}"}`
  ];

  return [
    `You are ${logicalAgentId}.`,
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
    "5) Append a compact diagnostics footer at the very end of the GitHub comment.",
    "6) The exact footer lines are listed in the writeback steps below; copy them verbatim as visible quote lines (🆔 should resolve from OPENCLAW_SESSION_ID when available).",
    "7) Keep the footer minimal. Icons are the only labels: do not add textual or key=value labels, and never move the footer into an HTML comment.",
    "8) Treat GitHub comments as human-facing public conversation: write natural, decision-relevant prose and include discussion/tradeoffs when useful.",
    "9) Do not paste raw tool/bash output into GitHub comments. Summarize command results instead, and never include local absolute paths, callback URLs, raw webhook payloads, full command logs, stack traces, environment dumps, or exhaustive lint/test output.",
    "10) If GitHub comment fails (auth/permission/API), return a structured error message including root cause and command output via the hook result, not as a public comment.",
    "11) Do not ask MeowHook to post comments on your behalf.",
    "12) When posting GitHub comments via gh, DO NOT embed literal \\n in command strings; use heredoc or @file for multiline body.",
    "13) For local repo work: first look under ~/Projects/<repo>. If not found locally, clone it before operating.",
    "14) It is STRICTLY FORBIDDEN to post with account onevcat for this automation path unless expected identity is onevcat.",
    "15) Do not finish the task or produce your final answer until you have reached a terminal state: either the requested writeback is fully completed, or you are genuinely blocked with no safe next remediation step.",
    "16) A failed intermediate command is NOT terminal if there is a clear next recovery step you can take right now.",
    "17) Do not leave background exec/process work unresolved. If a command is still running or may emit a follow-up result, wait/poll for the terminal outcome before your final answer.",
    ...buildTerminalHookResultContract(),
    "",
    "Recommended GitHub writeback steps:",
    target
      ? `- Optional preflight: gh repo view ${target.owner}/${target.repo} --json viewerPermission --jq .viewerPermission`
      : "- Parse owner/repo/commentId from reply.targetRef first; a repo preflight is optional.",
    "- A viewerPermission value of READ/PULL does not prove that you cannot comment, particularly on an unlocked public issue or pull request. Never request repository access from that value alone.",
    "- Extract issue/PR number from source comment (works for both issues and PRs):",
    target
      ? `  ISSUE_NUM=$(gh api repos/${target.owner}/${target.repo}/issues/comments/${target.commentId} --jq '.issue_url | split("/") | last')`
      : "  ISSUE_NUM=$(gh api repos/<owner>/<repo>/issues/comments/<commentId> --jq '.issue_url | split(\"/\") | last')",
    "- Write reply to /tmp/mh-reply.md, append the compact diagnostics footer block at the end, then post.",
    "  The footer block is exactly these visible quote lines, separated from the reply by one blank line:",
    ...footerLines.map((line) => `  ${line}`),
    "- Post:",
    target
      ? `  gh --as ${ghLoginForAccess} issue comment "$ISSUE_NUM" --repo ${target.owner}/${target.repo} --body-file /tmp/mh-reply.md`
      : `  gh --as ${ghLoginForAccess} issue comment "$ISSUE_NUM" --repo <owner>/<repo> --body-file /tmp/mh-reply.md`,
    "  Note: gh issue comment works for both issues and PRs — no need to distinguish.",

    "- Always attempt the requested GitHub comment once before requesting repository access.",
    "- If that attempt fails, run REPO_ACCESS_SCRIPT and retry the exact same post once only when that failure is clearly an authorization or permission error:",
    repoAccessCommand ? `  ${repoAccessCommand}` : "  ${REPO_ACCESS_SCRIPT} <owner/repo> <agent-login> push",
    "- After a successful access script, optionally re-run the preflight, then retry the same comment exactly once.",
    "- Do not run the access script for a non-permission failure, and do not request access before the first comment attempt.",
    "",
    "MeowHook awaits this run through the Gateway-backed OpenClaw CLI; do not send a manual callback.",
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

function formatRepoAccessCommand(
  scriptPath: string,
  target: CommentTarget | null,
  ghLoginForAccess: string
): string {
  const repo = target ? `${target.owner}/${target.repo}` : "<owner/repo>";
  return `${shellQuote(scriptPath)} ${repo} ${ghLoginForAccess} push`;
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function buildCiAutofixInstruction(
  event: CanonicalEvent,
  target: CiAutofixTarget,
  ghLoginForAccess: string,
  agent: string
): string {
  const pullRequests = target.pullRequestNumbers.length > 0
    ? target.pullRequestNumbers.map((n) => `#${n}`).join(", ")
    : "(none)";

  return [
    `You are ${agent}.`,
    "Task source: GitHub workflow_run webhook (CI auto-fix mode)",
    `TraceId: ${event.traceId}`,
    `Trigger actor: @${event.actor.login}`,
    `Prompt: ${event.routing.userPrompt}`,
    "",
    "CI target:",
    `- repo: ${target.owner}/${target.repo}`,
    `- workflow_run_id: ${target.workflowRunId}`,
    `- workflow_url: ${target.workflowUrl}`,
    `- branch: ${target.headBranch}`,
    `- head_sha: ${target.headSha}`,
    `- related_prs: ${pullRequests}`,
    `- max_rounds: ${target.maxRounds}`,
    "",
    "Execution contract:",
    `1) You MUST use GitHub identity '${ghLoginForAccess}' for all writes.`,
    `2) Before any write, run: gh auth switch --user ${ghLoginForAccess} && gh api user --jq .login`,
    `   If result is not exactly '${ghLoginForAccess}', STOP and report failure clearly.`,
    "3) Diagnose failure using gh run logs first, then apply the smallest safe fix.",
    "4) Push fix commits to the SAME branch, then wait for the next CI result.",
    "5) Retry up to max_rounds. Stop early if fixed or if there is no meaningful progress.",
    "6) Never force-push unless absolutely required and explicitly justified.",
    "7) MeowHook will maintain a single human-visible lifecycle comment for CI status on the related PR when possible.",
    "8) Do not spend turns posting status-only comments. Only leave an extra PR comment if human attention is required, a blocker must be escalated, or a non-obvious tradeoff should be explained.",
    "9) Do not finish the task or produce your final answer until you have reached a terminal state: CI is green, or you are genuinely blocked/exhausted with no safe next remediation step.",
    "10) Do not emit a failure terminal result for an intermediate command error if a clear next remediation step exists (for example: auth fix, access fix, push retry, branch correction, or follow-up verification).",
    "11) Do not leave background exec/process work unresolved. If a command is still running or may emit a follow-up result, wait/poll for the terminal outcome before your final answer.",
    "12) If exhausted, report root cause, what was tried, and the exact blocker.",
    ...buildTerminalHookResultContract(),
    "",
    "Recommended command sequence:",
    `- gh repo view ${target.owner}/${target.repo} --json viewerPermission --jq .viewerPermission`,
    "- If permission missing and owner is onevcat, run ensure-repo-access script then retry preflight.",
    `- Inspect failed run: gh run view ${target.workflowRunId} --repo ${target.owner}/${target.repo} --log-failed`,
    `- Ensure local branch matches target branch '${target.headBranch}', make fix, commit, push.`,
    `- Observe next run status with gh run list/view and continue until success or max_rounds reached.`,
    "",
    "MeowHook awaits this run through the Gateway-backed OpenClaw CLI; do not send a manual callback.",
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

function buildLinearIssueInstruction(
  event: CanonicalEvent,
  target: LinearIssueTarget,
  agent: string,
): string {
  const issueRef = target.issueIdentifier ?? target.issueId;

  return [
    `You are ${agent}.`,
    "Task source: Linear webhook",
    `TraceId: ${event.traceId}`,
    `User: @${event.actor.login}`,
    `Prompt: ${event.routing.userPrompt}`,
    "",
    "Writeback target (MUST use this):",
    `reply.targetRef: ${event.reply.targetRef}`,
    `issue_ref: ${issueRef}`,
    target.issueTitle ? `issue_title: ${target.issueTitle}` : "",
    target.issueUrl ? `issue_url: ${target.issueUrl}` : "",
    "",
    "Execution contract:",
    "1) Use Linear CLI for all Linear writeback actions.",
    "2) Reuse the existing authenticated Linear token in this runtime; do not require new credentials.",
    "3) BEFORE writing comment, produce final body in /tmp/mh-linear-reply.md (multiline real newlines, no literal \\n).",
    "4) Append an explicit marker at the end of the comment body:",
    `   ---`,
    `   via ${agent} · trace ${event.traceId}`,
    "5) Post the comment with:",
    `   linear issue comment add \"${issueRef}\" --body-file /tmp/mh-linear-reply.md`,
    "6) If comment writeback fails, return a structured error summary with failing command output.",
    "7) Do not ask MeowHook to post comments on your behalf.",
    "8) Do not finish the task or produce your final answer until you have reached a terminal state: either writeback completed, or you are genuinely blocked with no safe remediation step.",
    ...buildTerminalHookResultContract(),
    "",
    "Webhook context (JSON):",
    JSON.stringify(
      {
        source: event.source,
        actor: event.actor,
        routing: event.routing,
        reply: event.reply,
        rawPayload: event.raw.payload,
      },
      null,
      2,
    ),
  ].filter(Boolean).join("\n");
}

function buildTerminalHookResultContract(): string[] {
  return [
    "Single-turn contract:",
    "- MeowHook only observes the turn it started. When that turn ends, the task is settled from its final response; any later continuation is never reported back.",
    "- NEVER call sessions_yield, and never end or pause this turn to wait for subagents, background processes, or scheduled follow-ups.",
    "- If you delegate to subagents, wait for them inside this same turn (e.g. the subagents tool with action=wait), then finish the writeback and the final response yourself.",
    "Terminal hook callback contract:",
    "- Your final response for this hook task MUST end with exactly one machine-readable block using these tags:",
    "  <openclaw_hook_result>",
    '  {"status":"ok","summary":"brief terminal summary"}',
    "  </openclaw_hook_result>",
    "- Use status='ok' only when the task is actually complete.",
    "- Keep summary public-safe if reused: no local absolute paths, raw logs, stack traces, or exhaustive command output.",
    "- Use status='failed' only for a true terminal failure/blocker, and include an 'error' field.",
    "- Put the block at the very end of your final response."
  ];
}

function parseTargetRef(input: string):
  | { kind: "comment"; value: CommentTarget }
  | { kind: "ci-autofix"; value: CiAutofixTarget }
  | { kind: "linear-issue"; value: LinearIssueTarget }
  | null {
  try {
    const parsed = JSON.parse(input) as {
      owner?: string;
      repo?: string;
      commentId?: number | string;
      workflowRunId?: number;
      workflowUrl?: string;
      headBranch?: string;
      headSha?: string;
      pullRequestNumbers?: number[];
      maxRounds?: number;
      ciAutofix?: boolean;
      platform?: string;
      issueId?: string;
      issueIdentifier?: string;
      issueTitle?: string;
      issueUrl?: string;
      linearCommentId?: string;
      commentIdText?: string;
    };

    if (parsed.platform === "linear") {
      const issueId = parsed.issueId ?? parsed.issueIdentifier;
      if (!issueId) return null;

      return {
        kind: "linear-issue",
        value: {
          platform: "linear",
          issueId,
          issueIdentifier: parsed.issueIdentifier,
          issueTitle: parsed.issueTitle,
          issueUrl: parsed.issueUrl,
          commentId:
            parsed.linearCommentId
            ?? parsed.commentIdText
            ?? (typeof parsed.commentId === "string" ? parsed.commentId : undefined),
        },
      };
    }

    if (!parsed.owner || !parsed.repo) return null;

    if (parsed.ciAutofix) {
      if (typeof parsed.workflowRunId !== "number") return null;
      return {
        kind: "ci-autofix",
        value: {
          owner: parsed.owner,
          repo: parsed.repo,
          workflowRunId: parsed.workflowRunId,
          workflowUrl: parsed.workflowUrl ?? "",
          headBranch: parsed.headBranch ?? "",
          headSha: parsed.headSha ?? "",
          pullRequestNumbers: Array.isArray(parsed.pullRequestNumbers)
            ? parsed.pullRequestNumbers.filter((n): n is number => typeof n === "number")
            : [],
          maxRounds: typeof parsed.maxRounds === "number" && parsed.maxRounds > 0 ? parsed.maxRounds : 3,
          ciAutofix: true
        }
      };
    }

    if (typeof parsed.commentId !== "number") return null;
    return {
      kind: "comment",
      value: {
        owner: parsed.owner,
        repo: parsed.repo,
        commentId: parsed.commentId
      }
    };
  } catch {
    return null;
  }
}

function resolveGithubLoginForAccess(agentId: string, mentionedAgents: string[]): string {
  if (agentId === "main" && mentionedAgents.map((x) => x.toLowerCase()).includes("onevclaw")) {
    return "onevclaw";
  }
  if (agentId === "main") return "onevclaw";
  return agentId;
}
