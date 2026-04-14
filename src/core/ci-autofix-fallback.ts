import type { CanonicalEvent } from "../types.js";

interface WorkflowRunPayload {
  repository?: {
    full_name?: string;
    owner?: { login?: string };
    name?: string;
  };
  workflow_run?: {
    id?: number;
    name?: string;
    html_url?: string;
    url?: string;
    head_branch?: string;
    head_sha?: string;
    conclusion?: string | null;
    pull_requests?: Array<{ number?: number }>;
  };
}

export interface CiAutofixFallbackResolution {
  routing: CanonicalEvent["routing"];
  replyTargetRef: string;
  resolvedAgentLogin: string;
  source: "head_sha_commit_author";
}

export async function resolveCiAutofixFallbackByHeadSha(params: {
  eventType: string;
  payload: unknown;
  targetAgentLogins: string[];
  maxRounds: number;
  resolveCommitAuthorLogin: (owner: string, repo: string, headSha: string) => Promise<string | null>;
}): Promise<CiAutofixFallbackResolution | null> {
  if (params.eventType !== "workflow_run.completed") return null;

  const payload = params.payload as WorkflowRunPayload;
  const run = payload.workflow_run;
  if (!run || run.conclusion !== "failure") return null;

  const owner = payload.repository?.owner?.login
    ?? payload.repository?.full_name?.split("/")[0]
    ?? "";
  const repo = payload.repository?.name
    ?? payload.repository?.full_name?.split("/")[1]
    ?? "";
  const headSha = run.head_sha ?? "";

  if (!owner || !repo || !headSha) return null;

  const authorLoginRaw = await params.resolveCommitAuthorLogin(owner, repo, headSha);
  const authorLogin = authorLoginRaw?.toLowerCase() ?? "";
  if (!authorLogin) return null;

  const knownAgentSet = new Set(params.targetAgentLogins.map((x) => x.toLowerCase()));
  if (!knownAgentSet.has(authorLogin)) return null;

  const targetAgent = resolveAgentId(authorLogin);
  const runUrl = run.html_url ?? run.url ?? "";
  const branch = run.head_branch ?? "(unknown)";
  const sha = headSha.slice(0, 12);
  const workflowName = run.name ?? "workflow";
  const prNumbers = (run.pull_requests ?? [])
    .map((x) => x.number)
    .filter((x): x is number => typeof x === "number");
  const prInfo = prNumbers.length > 0 ? `关联 PR: #${prNumbers.join(", #")}` : "关联 PR: (none)";

  return {
    routing: {
      mentionedAgents: [authorLogin],
      targetAgents: [targetAgent],
      dispatch: "sequential",
      userPrompt: [
        `你的提交触发了 CI 失败（${workflowName}）。`,
        `触发者不是 agent，已按 head_sha 回退到提交作者 @${authorLogin} 派发。`,
        `请在仓库中排查并修复，最多 ${params.maxRounds} 轮，直到 CI 通过或确认无法继续。`,
        `run: ${run.id ?? "unknown"} ${runUrl}`,
        `branch: ${branch} @ ${sha}`,
        prInfo
      ].join("\n")
    },
    replyTargetRef: JSON.stringify({
      owner,
      repo,
      workflowRunId: run.id ?? 0,
      workflowUrl: runUrl,
      headBranch: run.head_branch ?? "",
      headSha,
      pullRequestNumbers: prNumbers,
      ciAutofix: true,
      maxRounds: params.maxRounds
    }),
    resolvedAgentLogin: authorLogin,
    source: "head_sha_commit_author"
  };
}

function resolveAgentId(login: string): string {
  if (login === "onevclaw") return "main";
  return login;
}
