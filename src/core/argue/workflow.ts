import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { ArgueEngine, DefaultWaitCoordinator, MemorySessionStore, type ArgueResult, type AgentTaskDelegate } from "@onevcat/argue";
import type { Logger } from "pino";
import { GitHubActionAdapter } from "../../adapters/github-action.js";
import type { AppConfig } from "../../config.js";
import type { CanonicalEvent } from "../../types.js";
import { agentToGithubLogin } from "../ci-autofix-lifecycle.js";
import { expandHome } from "../secrets.js";
import { OpenClawArgueDelegate } from "./delegate.js";

const execFileAsync = promisify(execFile);
const ARGUE_RESULTS_ROOT = expandHome("~/.openclaw/data/meowhook/argue-results");
const VIEWER_COMMAND = "argue";
const VIEWER_URL_MAX_CHARS_FOR_COMMENT = 60_000;
const GITHUB_COMMENT_BODY_MAX_CHARS = 65_536;

type ParsedCommentTarget = {
  owner: string;
  repo: string;
  commentId: number;
};

export async function runArgueWorkflow(params: {
  config: AppConfig;
  delegate?: AgentTaskDelegate;
  event: CanonicalEvent;
  githubAction: GitHubActionAdapter;
  logger: Logger;
}): Promise<{ result: ArgueResult; summary: string }> {
  const { config, event, githubAction, logger } = params;
  const argue = event.routing.argue;
  if (!argue) {
    throw new Error("missing_argue_routing");
  }

  const threshold = typeof argue.threshold === "number" ? argue.threshold : 0.67;
  const participants = argue.participants.length > 0 ? argue.participants : event.routing.targetAgents;
  if (participants.length < 2) {
    throw new Error("argue_requires_at_least_two_participants");
  }

  const delegate = params.delegate ?? new OpenClawArgueDelegate(config, event);
  const engine = new ArgueEngine({
    taskDelegate: delegate,
    sessionStore: new MemorySessionStore(),
    waitCoordinator: new DefaultWaitCoordinator(delegate),
  });

  const result = await engine.start({
    requestId: `${event.traceId}:argue`,
    task: argue.task,
    participants: participants.map((participantId) => ({ id: participantId })),
    roundPolicy: {
      minRounds: 2,
      maxRounds: 3,
    },
    consensusPolicy: {
      threshold,
    },
    reportPolicy: {
      composer: "representative",
      includeDeliberationTrace: false,
      traceLevel: "compact",
    },
    ...(argue.action
      ? {
          actionPolicy: {
            prompt: argue.action,
            includeFullResult: true,
          },
        }
      : {}),
    context: buildArgueContext(event),
  });

  const reportArtifact = await persistArgueReportAndResolveViewerUrl({
    event,
    result,
    logger,
  });

  let summary = renderArgueSummary({
    event,
    result,
    requiredResolvedRatio: 0.8,
    actionPrompt: argue.action,
    reportUrl: reportArtifact.viewerUrl,
  });

  if (summary.length > GITHUB_COMMENT_BODY_MAX_CHARS && reportArtifact.viewerUrl) {
    logger.warn(
      {
        traceId: event.traceId,
        summaryLength: summary.length,
        maxChars: GITHUB_COMMENT_BODY_MAX_CHARS,
      },
      "argue summary exceeds github limit with report link; retry without link",
    );

    summary = renderArgueSummary({
      event,
      result,
      requiredResolvedRatio: 0.8,
      actionPrompt: argue.action,
    });
  }

  if (summary.length > GITHUB_COMMENT_BODY_MAX_CHARS) {
    logger.warn(
      {
        traceId: event.traceId,
        summaryLength: summary.length,
        maxChars: GITHUB_COMMENT_BODY_MAX_CHARS,
      },
      "argue summary still exceeds github limit; truncate before writeback",
    );

    summary = `${summary.slice(0, GITHUB_COMMENT_BODY_MAX_CHARS - 128)}\n\n...(truncated by MeowHook: comment exceeded GitHub limit)`;
  }

  await postArgueSummaryComment({
    githubAction,
    event,
    body: summary,
    actor: agentToGithubLogin(result.representative.participantId),
    logger,
  });

  return { result, summary };
}

function buildArgueContext(event: CanonicalEvent) {
  return {
    source: event.source,
    actor: event.actor,
    reply: event.reply,
    routing: {
      mentionedAgents: event.routing.mentionedAgents,
      targetAgents: event.routing.targetAgents,
      mode: event.routing.mode,
    },
    github: {
      targetRef: event.reply.targetRef,
      payload: event.raw.payload,
      headers: event.raw.headers,
    },
  };
}

export function renderArgueSummary(params: {
  event: CanonicalEvent;
  result: ArgueResult;
  requiredResolvedRatio: number;
  actionPrompt?: string;
  reportUrl?: string;
}): string {
  const { event, result, requiredResolvedRatio, actionPrompt, reportUrl } = params;
  const totalClaims = result.claimResolutions.length;
  const resolvedClaims = result.claimResolutions.filter((item) => item.status === "resolved").length;
  const unresolvedClaims = totalClaims - resolvedClaims;
  const resolvedRatio = totalClaims > 0 ? resolvedClaims / totalClaims : 0;
  const passGate = resolvedRatio >= requiredResolvedRatio;

  const lines: string[] = [
    "## 🤖 Argue 研判结果",
    "",
    `- Trace: \`${event.traceId}\``,
    `- Session status: **${result.status}**`,
    `- Participants: ${result.scoreboard
      .map((item) => formatParticipantForDisplay(item.participantId, event.reply.platform))
      .join(", ")}`,
    `- Rounds: ${result.metrics.totalRounds}`,
    `- Claims: ${resolvedClaims}/${totalClaims} resolved, ${unresolvedClaims} unresolved`,
    `- Verdict: **${passGate ? "pass" : "needs-review"}**`,
    "",
    "### Representative",
    `- Agent: \`${result.representative.participantId}\``,
    `- Score: ${result.representative.score.toFixed(2)}`,
    "",
    "### Summary",
    result.report.finalSummary,
    "",
    "### All claims",
  ];

  const claimsById = new Map(result.finalClaims.map((claim) => [claim.claimId, claim]));
  for (const resolution of result.claimResolutions) {
    const claim = claimsById.get(resolution.claimId);
    const title = claim?.title ?? resolution.claimId;
    const statement = claim?.statement ?? "(no statement)";
    const badge = resolution.status === "resolved" ? "✅" : "⚠️";
    lines.push(`- ${badge} ${title} (${resolution.acceptCount}/${resolution.totalVoters})`);
    lines.push(`  - Claim ID: \`${resolution.claimId}\``);
    lines.push(`  - Statement: ${statement}`);
  }

  lines.push("");

  if (actionPrompt) {
    lines.push("### Action");
    lines.push("#### Prompt");
    lines.push("```text");
    lines.push(actionPrompt);
    lines.push("```");
    lines.push("#### Result");

    if (result.action?.status === "completed") {
      const actionText = extractActionFullResponse(result.action);
      lines.push(`✅ ${actionText ?? "completed"}`);
    } else if (result.action?.status === "failed") {
      lines.push(`❌ ${result.action.error ?? "failed"}`);
    } else {
      lines.push("(not executed)");
    }
    lines.push("");
  }

  if (reportUrl) {
    lines.push("### Report");
    lines.push(`- 🔎 ${renderOpenReportLink(reportUrl)}`);
    lines.push("");
  }

  lines.push("---");
  lines.push(`> 🧵 ${event.traceId}`);
  lines.push("> 🐾 MeowHook Argue");
  lines.push("> ⚙️ Powered by [onevcat/argue engine](https://github.com/onevcat/argue)");

  return lines.join("\n");
}

export function renderOpenReportLink(reportUrl: string): string {
  return `[Open Report](<${reportUrl}>)`;
}

export function extractViewerUrlFromArgueOutput(output: string): string | null {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.startsWith("http://") && !line.startsWith("https://")) {
      continue;
    }

    try {
      // eslint-disable-next-line no-new
      new URL(line);
      return line;
    } catch {
      // continue scanning
    }
  }

  return null;
}

async function persistArgueReportAndResolveViewerUrl(params: {
  event: CanonicalEvent;
  result: ArgueResult;
  logger: Logger;
}): Promise<{ resultPath: string; viewerUrl?: string }> {
  const runDir = join(ARGUE_RESULTS_ROOT, sanitizePathSegment(params.result.requestId || params.event.traceId));
  await mkdir(runDir, { recursive: true });

  const resultPath = join(runDir, "result.json");
  await writeFile(resultPath, `${JSON.stringify(params.result, null, 2)}\n`, "utf8");

  const viewerUrl = await resolveViewerUrl({
    resultPath,
    traceId: params.event.traceId,
    logger: params.logger,
  });

  if (!viewerUrl) {
    return { resultPath };
  }

  if (viewerUrl.length > VIEWER_URL_MAX_CHARS_FOR_COMMENT) {
    params.logger.warn(
      {
        traceId: params.event.traceId,
        urlChars: viewerUrl.length,
        maxChars: VIEWER_URL_MAX_CHARS_FOR_COMMENT,
      },
      "argue viewer url too long for comment embedding; skip report link",
    );
    return { resultPath };
  }

  return { resultPath, viewerUrl };
}

async function resolveViewerUrl(params: {
  resultPath: string;
  traceId: string;
  logger: Logger;
}): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      VIEWER_COMMAND,
      ["view", "--no-open", "--result", params.resultPath],
      {
        timeout: 30_000,
        maxBuffer: 2 * 1024 * 1024,
      },
    );

    const url = extractViewerUrlFromArgueOutput(stdout);
    if (!url) {
      params.logger.warn(
        { traceId: params.traceId, resultPath: params.resultPath },
        "argue view returned no URL; skip report link",
      );
      return null;
    }

    return url;
  } catch (error) {
    params.logger.warn(
      { traceId: params.traceId, resultPath: params.resultPath, error },
      "argue view failed; skip report link",
    );
    return null;
  }
}

async function postArgueSummaryComment(params: {
  githubAction: GitHubActionAdapter;
  event: CanonicalEvent;
  body: string;
  actor: string;
  logger: Logger;
}) {
  const target = parseCommentTarget(params.event.reply.targetRef);
  if (!target) {
    params.logger.warn({ traceId: params.event.traceId }, "argue summary skipped: unsupported reply target");
    return;
  }

  const payload = params.event.raw.payload as { pull_request?: { number?: number } } | null;
  const issueNumber = payload?.pull_request?.number ?? await params.githubAction.getIssueNumberFromComment(
    target.owner,
    target.repo,
    target.commentId,
  );

  if (!issueNumber) {
    params.logger.warn(
      { traceId: params.event.traceId, owner: target.owner, repo: target.repo, commentId: target.commentId },
      "argue summary skipped: unable to resolve issue number from source comment",
    );
    return;
  }

  await params.githubAction.postComment(target.owner, target.repo, issueNumber, params.body, params.actor);
}

function formatParticipantForDisplay(participantId: string, platform: string): string {
  if (platform !== "github") {
    return `\`${participantId}\``;
  }

  return `@${toGithubLogin(participantId)}`;
}

function toGithubLogin(agentId: string): string {
  if (agentId === "main") {
    return "onevclaw";
  }

  if (agentId === "onevtail" || agentId === "onevpaw") {
    return agentId;
  }

  return agentId.toLowerCase();
}

function extractActionFullResponse(action: NonNullable<ArgueResult["action"]>): string | null {
  const fromFullResponse = action.fullResponse?.trim();
  if (fromFullResponse) {
    return fromFullResponse;
  }

  const fromSummary = action.summary?.trim();
  if (!fromSummary) {
    return null;
  }

  const parsed = tryParseJson(fromSummary);
  if (parsed && typeof parsed === "object") {
    const wrapped = parsed as {
      kind?: unknown;
      fullResponse?: unknown;
      output?: { fullResponse?: unknown };
    };

    if (wrapped.kind === "action" && typeof wrapped.output?.fullResponse === "string") {
      return wrapped.output.fullResponse.trim();
    }

    if (typeof wrapped.fullResponse === "string") {
      return wrapped.fullResponse.trim();
    }

    if (typeof wrapped.output?.fullResponse === "string") {
      return wrapped.output.fullResponse.trim();
    }
  }

  return fromSummary;
}

function tryParseJson(text: string): unknown | null {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1]?.trim() ?? trimmed;

  try {
    return JSON.parse(fenced);
  } catch {
    return null;
  }
}

function parseCommentTarget(targetRef: string): ParsedCommentTarget | null {
  try {
    const parsed = JSON.parse(targetRef) as { owner?: string; repo?: string; commentId?: number };
    if (!parsed.owner || !parsed.repo || typeof parsed.commentId !== "number") {
      return null;
    }

    return {
      owner: parsed.owner,
      repo: parsed.repo,
      commentId: parsed.commentId,
    };
  } catch {
    return null;
  }
}

function sanitizePathSegment(input: string): string {
  const normalized = input
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");

  return normalized || `argue-${Date.now()}`;
}
