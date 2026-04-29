import type { Logger } from "pino";
import type { GitHubActionAdapter } from "../adapters/github-action.js";
import type { CanonicalEvent } from "../types.js";
import { sanitizePublicInline } from "./public-comment.js";

export const WRITEBACK_CHECK_DELAY_MS = 15_000;

export interface WritebackCheckParams {
  traceId: string;
  event: CanonicalEvent;
  doneAgents: string[];
  summaries: Map<string, string>;
  createdAt: number;
  githubAction: GitHubActionAdapter;
  logger: Logger;
}

function agentToGithubLogin(agent: string): string {
  if (agent === "main") return "onevclaw";
  return agent.toLowerCase();
}

export async function verifyWritebacks(params: WritebackCheckParams): Promise<void> {
  const { traceId, event, doneAgents, summaries, githubAction, logger } = params;

  let target: { owner: string; repo: string; commentId: number };
  try {
    target = JSON.parse(event.reply.targetRef);
    if (!target.owner || !target.repo || !target.commentId) return;
  } catch {
    return;
  }

  const issueNumber = await githubAction.getIssueNumberFromComment(
    target.owner,
    target.repo,
    target.commentId
  );
  if (!issueNumber) {
    logger.warn({ traceId }, "writeback verify: could not resolve issue number");
    return;
  }

  const since = new Date(params.createdAt);
  const comments = await githubAction.findCommentsAfter(
    target.owner,
    target.repo,
    issueNumber,
    since
  );
  const commentAuthors = new Set(comments.map((c) => c.login));

  for (const agent of doneAgents) {
    const expectedLogin = agentToGithubLogin(agent);
    if (commentAuthors.has(expectedLogin)) continue;

    const summary = summaries.get(agent);
    const fallbackBody = buildFallbackComment(traceId, agent, summary);

    logger.warn(
      { traceId, agent, expectedLogin },
      "writeback verify: no comment found from agent, posting fallback"
    );

    await githubAction.postComment(
      target.owner,
      target.repo,
      issueNumber,
      fallbackBody,
      expectedLogin
    );
  }
}

function buildFallbackComment(
  traceId: string,
  agent: string,
  summary?: string
): string {
  const lines: string[] = [
    `> ⚠️ **${agent}** completed the task but did not post a response.`
  ];

  if (summary) {
    lines.push("", "**Summary from agent:**", "", sanitizePublicInline(summary));
  } else {
    lines.push(
      "",
      "_No summary available. Please check agent logs for details._"
    );
  }

  lines.push(
    "",
    "---",
    "_This is a fallback message posted by MeowHook because the agent did not write back to this thread. The full result may differ from this summary._",
    "",
    `> traceId: ${traceId}`
  );

  return lines.join("\n");
}
