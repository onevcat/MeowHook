export interface CiAutofixLifecycleTarget {
  owner: string;
  repo: string;
  workflowRunId: number;
  workflowUrl: string;
  headBranch: string;
  headSha: string;
  pullRequestNumbers: number[];
}

export interface CiAutofixLifecycleCommentInput {
  traceId: string;
  agent: string;
  target: CiAutofixLifecycleTarget;
  status: "started" | "succeeded" | "failed" | "timed_out";
  summary?: string;
}

export function agentToGithubLogin(agent: string): string {
  if (agent === "main") return "onevclaw";
  return agent.toLowerCase();
}

export function buildCiAutofixLifecycleComment(input: CiAutofixLifecycleCommentInput): string {
  const agentLogin = agentToGithubLogin(input.agent);
  const statusLine = buildStatusLine(input.status);
  const lines = [
    `<!-- meowhook:ci-autofix trace=${input.traceId} -->`,
    `${buildHeading(input.status)} **${agentLogin}** ${buildHeadingSuffix(input.status)}`,
    "",
    `- Workflow run: ${renderWorkflowRun(input.target.workflowRunId, input.target.workflowUrl)}`,
    `- Branch: ${renderBranch(input.target.headBranch, input.target.headSha)}`,
    `- Status: ${statusLine}`
  ];

  if (input.summary?.trim()) {
    lines.push(`- Summary: ${sanitizeInline(input.summary.trim())}`);
  }

  lines.push(`- Trace: \`${input.traceId}\``);

  return lines.join("\n");
}

function buildHeading(status: CiAutofixLifecycleCommentInput["status"]): string {
  switch (status) {
    case "started":
      return "🤖";
    case "succeeded":
      return "✅";
    case "failed":
      return "⚠️";
    case "timed_out":
      return "⚠️";
  }
}

function buildHeadingSuffix(status: CiAutofixLifecycleCommentInput["status"]): string {
  switch (status) {
    case "started":
      return "is investigating this CI failure.";
    case "succeeded":
      return "completed this CI auto-fix task.";
    case "failed":
      return "could not complete this CI auto-fix task.";
    case "timed_out":
      return "timed out while handling this CI auto-fix task.";
  }
}

function buildStatusLine(status: CiAutofixLifecycleCommentInput["status"]): string {
  switch (status) {
    case "started":
      return "in progress";
    case "succeeded":
      return "completed";
    case "failed":
      return "failed";
    case "timed_out":
      return "timed out";
  }
}

function renderWorkflowRun(workflowRunId: number, workflowUrl: string): string {
  if (workflowUrl) {
    return `[#${workflowRunId}](${workflowUrl})`;
  }
  return `#${workflowRunId}`;
}

function renderBranch(branch: string, sha: string): string {
  const branchPart = branch ? `\`${branch}\`` : "`(unknown)`";
  const shaPart = sha ? ` @ \`${sha.slice(0, 12)}\`` : "";
  return `${branchPart}${shaPart}`;
}

function sanitizeInline(input: string): string {
  return input.replace(/\s+/g, " ");
}
