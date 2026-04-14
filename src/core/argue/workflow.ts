import { ArgueEngine, DefaultWaitCoordinator, MemorySessionStore, type ArgueResult } from "@onevcat/argue";
import type { Logger } from "pino";
import type { AppConfig } from "../../config.js";
import type { CanonicalEvent } from "../../types.js";
import { GitHubActionAdapter } from "../../adapters/github-action.js";
import { agentToGithubLogin } from "../ci-autofix-lifecycle.js";
import { OpenClawArgueDelegate } from "./delegate.js";

type ParsedCommentTarget = {
  owner: string;
  repo: string;
  commentId: number;
};

export async function runArgueWorkflow(params: {
  config: AppConfig;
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

  const delegate = new OpenClawArgueDelegate(config, event);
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

  const summary = renderArgueSummary({
    event,
    result,
    requiredResolvedRatio: 0.8,
    actionPrompt: argue.action,
  });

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
}): string {
  const { event, result, requiredResolvedRatio, actionPrompt } = params;
  const totalClaims = result.claimResolutions.length;
  const resolvedClaims = result.claimResolutions.filter((item) => item.status === "resolved").length;
  const unresolvedClaims = totalClaims - resolvedClaims;
  const resolvedRatio = totalClaims > 0 ? resolvedClaims / totalClaims : 0;
  const passGate = resolvedRatio >= requiredResolvedRatio;

  const lines: string[] = [
    `## 🤖 Argue 研判结果`,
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
    `### Representative`,
    `- Agent: \`${result.representative.participantId}\``,
    `- Score: ${result.representative.score.toFixed(2)}`,
    "",
    `### Summary`,
    result.report.finalSummary,
    "",
    `### All claims`,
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

  lines.push("---");
  lines.push(`> 🧵 ${event.traceId}`);
  lines.push(`> 🐾 MeowHook Argue`);
  lines.push(`> ⚙️ Powered by [onevcat/argue engine](https://github.com/onevcat/argue)`);

  return lines.join("\n");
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

  const issueNumber = await params.githubAction.getIssueNumberFromComment(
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
