import { Octokit } from "@octokit/rest";
import type { AppConfig } from "../config.js";
import type { CanonicalEvent } from "../types.js";

type ReactionContent = "eyes" | "rocket" | "confused" | "-1" | "hooray";

const reactionMap: Record<"working" | "done" | "failed" | "denied" | "invalid", ReactionContent> = {
  working: "eyes",
  done: "rocket",
  failed: "confused",
  denied: "-1",
  invalid: "hooray"
};

export class GitHubActionAdapter {
  private octokit: Octokit | null;

  constructor(private readonly config: AppConfig) {
    this.octokit = config.githubToken ? new Octokit({ auth: config.githubToken }) : null;
  }

  async markWorking(event: CanonicalEvent): Promise<void> {
    await this.react(event, reactionMap.working);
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

  private async react(event: CanonicalEvent, content: ReactionContent): Promise<void> {
    if (!this.config.reactionsEnabled || !this.octokit) return;

    const target = JSON.parse(event.reply.targetRef) as {
      owner: string;
      repo: string;
      commentId: number;
    };

    await this.octokit.reactions.createForIssueComment({
      owner: target.owner,
      repo: target.repo,
      comment_id: target.commentId,
      content
    });
  }
}
