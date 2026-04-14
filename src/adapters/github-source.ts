import crypto from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { AppConfig } from "../config.js";
import type { CanonicalEvent } from "../types.js";
import { buildPrompt, parseArgueCommand, parseMentions, stripMentions } from "../core/mentions.js";

interface GitHubSender {
  login: string;
  id?: number;
  type?: string;
}

interface GitHubPayload {
  action?: string;
  sender: GitHubSender;
  repository?: { full_name?: string; owner?: { login?: string }; name?: string };
  issue?: { number?: number };
  pull_request?: { number?: number };
  comment?: { id?: number; body?: string };
  workflow_run?: {
    id?: number;
    name?: string;
    html_url?: string;
    url?: string;
    head_branch?: string;
    head_sha?: string;
    conclusion?: string | null;
    run_attempt?: number;
    actor?: GitHubSender;
    triggering_actor?: GitHubSender;
    head_commit?: {
      author?: { username?: string };
      committer?: { username?: string };
    };
    pull_requests?: Array<{ number?: number }>;
  };
}

export class GitHubSourceAdapter {
  constructor(private readonly config: AppConfig) {}

  canHandle(request: FastifyRequest): boolean {
    return Boolean(request.headers["x-github-event"]);
  }

  verify(bodyRaw: string, signatureHeader?: string): boolean {
    if (!signatureHeader) return false;

    const expected = `sha256=${crypto
      .createHmac("sha256", this.config.githubWebhookSecret)
      .update(bodyRaw)
      .digest("hex")}`;

    try {
      return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signatureHeader));
    } catch {
      return false;
    }
  }

  parse(request: FastifyRequest, bodyRaw: string): CanonicalEvent {
    const payload = request.body as GitHubPayload;
    const event = String(request.headers["x-github-event"] ?? "unknown");
    const action = payload.action ?? "unknown";
    const sourceEvent = `${event}.${action}`;

    const deliveryId = String(request.headers["x-github-delivery"] ?? "");

    const mentionRouting = this.parseMentionRouting(payload.comment?.body ?? "");
    const ciAutofixRouting = this.parseCiAutofixRouting(sourceEvent, payload);
    const routing = ciAutofixRouting ?? mentionRouting;

    const owner = payload.repository?.owner?.login ?? payload.repository?.full_name?.split("/")[0] ?? "";
    const repo = payload.repository?.name ?? payload.repository?.full_name?.split("/")[1] ?? "";
    const commentId = payload.comment?.id ?? 0;
    const actor = resolveActor(payload, sourceEvent);

    const isWorkflowRunCompleted = sourceEvent === "workflow_run.completed";
    const replyTargetRef = (ciAutofixRouting || isWorkflowRunCompleted)
      ? JSON.stringify({
          owner,
          repo,
          workflowRunId: payload.workflow_run?.id ?? 0,
          workflowUrl: payload.workflow_run?.html_url ?? payload.workflow_run?.url ?? "",
          headBranch: payload.workflow_run?.head_branch ?? "",
          headSha: payload.workflow_run?.head_sha ?? "",
          pullRequestNumbers: (payload.workflow_run?.pull_requests ?? [])
            .map((x) => x.number)
            .filter((x): x is number => typeof x === "number"),
          ciAutofix: true,
          maxRounds: this.config.ciAutofixMaxRounds
        })
      : JSON.stringify({ owner, repo, commentId });

    return {
      traceId: `mh_${Date.now()}_${deliveryId.slice(0, 8)}`,
      receivedAt: new Date().toISOString(),
      source: {
        platform: "github",
        eventType: sourceEvent,
        deliveryId,
        signatureValid: true
      },
      actor: {
        login: actor.login,
        id: actor.id,
        type: actor.type
      },
      routing,
      reply: {
        platform: "github",
        targetRef: replyTargetRef
      },
      raw: {
        headers: normalizeHeaders(request.headers),
        payload
      }
    };
  }

  private parseMentionRouting(body: string): CanonicalEvent["routing"] {
    const mentionedAgents = parseMentions(body);
    const targetAgents = [...new Set(
      mentionedAgents
        .filter((x) => this.config.targetAgentLogins.map((s) => s.toLowerCase()).includes(x.toLowerCase()))
        .map((x) => resolveAgentId(x))
    )];

    const promptWithLineBreaks = stripMentions(body, mentionedAgents);
    const parsedArgue = parseArgueCommand(promptWithLineBreaks);

    if (parsedArgue) {
      return {
        mentionedAgents,
        targetAgents,
        dispatch: this.config.defaultDispatch,
        userPrompt: parsedArgue.task,
        mode: "argue",
        argue: {
          task: parsedArgue.task,
          ...(parsedArgue.action ? { action: parsedArgue.action } : {}),
          ...(typeof parsedArgue.threshold === "number" ? { threshold: parsedArgue.threshold } : {}),
          participants: targetAgents
        }
      };
    }

    const userPrompt = buildPrompt(body, mentionedAgents);

    return {
      mentionedAgents,
      targetAgents,
      dispatch: this.config.defaultDispatch,
      userPrompt,
      mode: "default"
    };
  }

  private parseCiAutofixRouting(sourceEvent: string, payload: GitHubPayload): CanonicalEvent["routing"] | null {
    if (!this.config.ciAutofixEnabled) return null;
    if (sourceEvent !== "workflow_run.completed") return null;

    const run = payload.workflow_run;
    if (!run || run.conclusion !== "failure") return null;

    const repoFullName = payload.repository?.full_name;
    if (
      this.config.ciAutofixRepoAllowlist.length > 0
      && (!repoFullName || !this.config.ciAutofixRepoAllowlist.includes(repoFullName))
    ) {
      return null;
    }

    if (this.config.ciAutofixBranchAllowRegex) {
      const branch = run.head_branch ?? "";
      if (!this.config.ciAutofixBranchAllowRegex.test(branch)) return null;
    }

    const knownAgentSet = new Set(this.config.targetAgentLogins.map((x) => x.toLowerCase()));
    const agentLogin = [
      run.triggering_actor?.login,
      run.actor?.login,
      payload.sender?.login,
      run.head_commit?.author?.username,
      run.head_commit?.committer?.username
    ]
      .filter((x): x is string => typeof x === "string" && x.length > 0)
      .map((x) => x.toLowerCase())
      .find((x) => knownAgentSet.has(x));

    if (!agentLogin) return null;

    const targetAgent = resolveAgentId(agentLogin);
    const runUrl = run.html_url ?? run.url ?? "";
    const branch = run.head_branch ?? "(unknown)";
    const sha = run.head_sha ? run.head_sha.slice(0, 12) : "(unknown)";
    const workflowName = run.name ?? "workflow";
    const prNumbers = (run.pull_requests ?? [])
      .map((x) => x.number)
      .filter((x): x is number => typeof x === "number");
    const prInfo = prNumbers.length > 0 ? `关联 PR: #${prNumbers.join(", #")}` : "关联 PR: (none)";

    const userPrompt = [
      `你的提交触发了 CI 失败（${workflowName}）。`,
      `请在仓库中排查并修复，最多 ${this.config.ciAutofixMaxRounds} 轮，直到 CI 通过或确认无法继续。`,
      `run: ${run.id ?? "unknown"} ${runUrl}`,
      `branch: ${branch} @ ${sha}`,
      prInfo
    ].join("\n");

    return {
      mentionedAgents: [agentLogin],
      targetAgents: [targetAgent],
      dispatch: "sequential",
      userPrompt
    };
  }
}

function normalizeHeaders(headers: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (Array.isArray(v)) out[k] = v.join(",");
    else if (typeof v === "string") out[k] = v;
    else if (typeof v === "number") out[k] = String(v);
  }
  return out;
}

function resolveAgentId(mentionedAgent: string): string {
  const id = mentionedAgent.toLowerCase();
  if (id === "onevclaw") return "main";
  return id;
}

function resolveActor(
  payload: GitHubPayload,
  sourceEvent: string
): { login: string; id?: string; type?: string } {
  if (sourceEvent === "workflow_run.completed") {
    const actor = payload.workflow_run?.triggering_actor
      ?? payload.workflow_run?.actor
      ?? payload.sender;
    return {
      login: actor?.login ?? payload.sender.login,
      id: actor?.id ? String(actor.id) : undefined,
      type: actor?.type
    };
  }

  return {
    login: payload.sender.login,
    id: payload.sender.id ? String(payload.sender.id) : undefined,
    type: payload.sender.type
  };
}
