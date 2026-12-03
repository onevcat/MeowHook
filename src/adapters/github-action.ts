import fs from "node:fs";
import path from "node:path";
import { createAppAuth } from "@octokit/auth-app";
import { Octokit } from "@octokit/rest";
import type { AppConfig } from "../config.js";
import type { CanonicalEvent } from "../types.js";
import { expandHome } from "../core/secrets.js";

type ReactionContent = "eyes" | "rocket" | "confused" | "-1" | "hooray";

const reactionMap: Record<"working" | "done" | "failed" | "denied" | "invalid", ReactionContent> = {
  working: "eyes",
  done: "rocket",
  failed: "confused",
  denied: "-1",
  invalid: "confused"
};

export class GitHubActionAdapter {
  private octokitFromPat: Octokit | null;
  private installationOctokit: Octokit | null = null;
  private installationExpiresAtMs = 0;
  private agentOctokitCache = new Map<string, Octokit>();

  constructor(private readonly config: AppConfig) {
    this.octokitFromPat = config.githubToken ? new Octokit({ auth: config.githubToken }) : null;
  }

  async markWorking(event: CanonicalEvent, reactionActor?: string): Promise<number | null> {
    return this.react(event, reactionMap.working, reactionActor);
  }

  async markDone(event: CanonicalEvent, reactionActor?: string): Promise<void> {
    await this.react(event, reactionMap.done, reactionActor);
  }

  async markFailed(event: CanonicalEvent, reactionActor?: string): Promise<void> {
    await this.react(event, reactionMap.failed, reactionActor);
  }

  async markDenied(event: CanonicalEvent): Promise<void> {
    await this.react(event, reactionMap.denied);
  }

  async markInvalid(event: CanonicalEvent): Promise<void> {
    await this.react(event, reactionMap.invalid);
  }

  async clearReaction(event: CanonicalEvent, reactionId: number, reactionActor?: string): Promise<void> {
    if (!this.config.reactionsEnabled) return;

    const octokit = await this.getOctokitForReaction(reactionActor);
    if (!octokit) return;

    const target = JSON.parse(event.reply.targetRef) as {
      owner: string;
      repo: string;
      commentId: number;
    };

    const remove = event.source.eventType === "pull_request_review_comment.created"
      ? octokit.reactions.deleteForPullRequestComment : octokit.reactions.deleteForIssueComment;
    await remove({
      owner: target.owner,
      repo: target.repo,
      comment_id: target.commentId,
      reaction_id: reactionId
    });
  }

  private async react(event: CanonicalEvent, content: ReactionContent, reactionActor?: string): Promise<number | null> {
    if (!this.config.reactionsEnabled) return null;

    const octokit = await this.getOctokitForReaction(reactionActor);
    if (!octokit) return null;

    const target = JSON.parse(event.reply.targetRef) as {
      owner: string;
      repo: string;
      commentId: number;
    };

    const create = event.source.eventType === "pull_request_review_comment.created"
      ? octokit.reactions.createForPullRequestReviewComment : octokit.reactions.createForIssueComment;
    const result = await create({
      owner: target.owner,
      repo: target.repo,
      comment_id: target.commentId,
      content
    });

    return result.data.id ?? null;
  }

  private async getOctokitForReaction(reactionActor?: string): Promise<Octokit | null> {
    const actor = normalizeReactionActor(reactionActor);
    if (actor) {
      const agentOctokit = this.getAgentOctokit(actor);
      if (agentOctokit) return agentOctokit;
    }
    return this.getFallbackOctokit();
  }

  private getAgentOctokit(actor: string): Octokit | null {
    if (this.agentOctokitCache.has(actor)) {
      return this.agentOctokitCache.get(actor) ?? null;
    }

    const tokenFile = path.join(expandHome(this.config.githubMentionTokenDir), `${actor}.pat`);
    if (!fs.existsSync(tokenFile)) return null;

    const token = fs.readFileSync(tokenFile, "utf8").trim();
    if (!token) return null;

    const octokit = new Octokit({ auth: token });
    this.agentOctokitCache.set(actor, octokit);
    return octokit;
  }

  private async getFallbackOctokit(): Promise<Octokit | null> {
    if (this.octokitFromPat) return this.octokitFromPat;

    const { githubAppId, githubInstallationId, githubPrivateKey } = this.config;
    if (!githubAppId || !githubInstallationId || !githubPrivateKey) {
      return null;
    }

    const now = Date.now();
    if (this.installationOctokit && now < this.installationExpiresAtMs - 30_000) {
      return this.installationOctokit;
    }

    const auth = createAppAuth({
      appId: githubAppId,
      privateKey: githubPrivateKey
    });

    const token = await auth({
      type: "installation",
      installationId: githubInstallationId
    });

    this.installationExpiresAtMs = new Date(token.expiresAt).getTime();
    this.installationOctokit = new Octokit({ auth: token.token });
    return this.installationOctokit;
  }

  async verifyRaftComment(repository: string, issue: number, commentId: number, handle: string, key: string): Promise<boolean> {
    const [owner, repo] = repository.split("/");
    const octokit = this.getAgentOctokit(handle) ?? await this.getFallbackOctokit();
    if (!octokit) throw new Error("Missing GitHub credentials for writeback verification");
    try {
      const { data } = await octokit.issues.getComment({ owner, repo, comment_id: commentId });
      return data.issue_url.toLowerCase().endsWith(`/repos/${repository}/issues/${issue}`)
        && data.user?.login.toLowerCase() === handle && Boolean(data.body?.includes(`MH-${key}`));
    } catch (err) {
      if ((err as {status?: number}).status === 404) return false;
      throw err;
    }
  }

  async getIssueNumberFromComment(
    owner: string,
    repo: string,
    commentId: number
  ): Promise<number | null> {
    const octokit = await this.getFallbackOctokit();
    if (!octokit) return null;
    try {
      const { data } = await octokit.issues.getComment({
        owner,
        repo,
        comment_id: commentId
      });
      const match = data.issue_url.match(/\/issues\/(\d+)$/);
      return match ? parseInt(match[1], 10) : null;
    } catch {
      return null;
    }
  }

  async findCommentsAfter(
    owner: string,
    repo: string,
    issueNumber: number,
    since: Date
  ): Promise<Array<{ login: string; createdAt: string }>> {
    const octokit = await this.getFallbackOctokit();
    if (!octokit) return [];
    try {
      const { data } = await octokit.issues.listComments({
        owner,
        repo,
        issue_number: issueNumber,
        since: since.toISOString(),
        per_page: 100
      });
      return data.map((c) => ({
        login: c.user?.login?.toLowerCase() ?? "",
        createdAt: c.created_at
      }));
    } catch {
      return [];
    }
  }

  async getCommitAuthorLogin(
    owner: string,
    repo: string,
    sha: string
  ): Promise<string | null> {
    const octokit = await this.getFallbackOctokit();
    if (!octokit) return null;

    try {
      const { data } = await octokit.repos.getCommit({
        owner,
        repo,
        ref: sha
      });

      return data.author?.login
        ?? data.committer?.login
        ?? null;
    } catch {
      return null;
    }
  }

  async createIssueComment(
    owner: string,
    repo: string,
    issueNumber: number,
    body: string,
    actor?: string
  ): Promise<number | null> {
    const octokit = (actor ? this.getAgentOctokit(actor) : null)
      ?? await this.getFallbackOctokit();
    if (!octokit) return null;
    const result = await octokit.issues.createComment({
      owner,
      repo,
      issue_number: issueNumber,
      body
    });
    return result.data.id ?? null;
  }

  async updateIssueComment(
    owner: string,
    repo: string,
    commentId: number,
    body: string,
    actor?: string
  ): Promise<void> {
    const octokit = (actor ? this.getAgentOctokit(actor) : null)
      ?? await this.getFallbackOctokit();
    if (!octokit) return;
    await octokit.issues.updateComment({
      owner,
      repo,
      comment_id: commentId,
      body
    });
  }

  async postComment(
    owner: string,
    repo: string,
    issueNumber: number,
    body: string,
    actor?: string
  ): Promise<void> {
    await this.createIssueComment(owner, repo, issueNumber, body, actor);
  }
}

function normalizeReactionActor(input?: string): string | null {
  if (!input) return null;
  const v = input.toLowerCase();
  if (v === "main") return "onevclaw";
  return v;
}
