import { createAppAuth } from "@octokit/auth-app";
import { Octokit } from "@octokit/rest";
import type { AppConfig } from "../config.js";
import type { CanonicalEvent } from "../types.js";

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

  constructor(private readonly config: AppConfig) {
    this.octokitFromPat = config.githubToken ? new Octokit({ auth: config.githubToken }) : null;
  }

  async markWorking(event: CanonicalEvent): Promise<number | null> {
    return this.react(event, reactionMap.working);
  }

  async markDone(event: CanonicalEvent): Promise<void> {
    await this.react(event, reactionMap.done);
  }

  async markFailed(event: CanonicalEvent): Promise<void> {
    await this.react(event, reactionMap.failed);
  }

  async markDenied(event: CanonicalEvent): Promise<void> {
    await this.react(event, reactionMap.denied);
  }

  async markInvalid(event: CanonicalEvent): Promise<void> {
    await this.react(event, reactionMap.invalid);
  }

  async clearReaction(event: CanonicalEvent, reactionId: number): Promise<void> {
    if (!this.config.reactionsEnabled) return;

    const octokit = await this.getOctokit();
    if (!octokit) return;

    const target = JSON.parse(event.reply.targetRef) as {
      owner: string;
      repo: string;
      commentId: number;
    };

    await octokit.reactions.deleteForIssueComment({
      owner: target.owner,
      repo: target.repo,
      comment_id: target.commentId,
      reaction_id: reactionId
    });
  }

  private async react(event: CanonicalEvent, content: ReactionContent): Promise<number | null> {
    if (!this.config.reactionsEnabled) return null;

    const octokit = await this.getOctokit();
    if (!octokit) return null;

    const target = JSON.parse(event.reply.targetRef) as {
      owner: string;
      repo: string;
      commentId: number;
    };

    const result = await octokit.reactions.createForIssueComment({
      owner: target.owner,
      repo: target.repo,
      comment_id: target.commentId,
      content
    });

    return result.data.id ?? null;
  }

  private async getOctokit(): Promise<Octokit | null> {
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
}
