import { execFileSync } from "node:child_process";
import type { AppConfig } from "../config.js";
import type { CanonicalEvent } from "../types.js";

type LinearReaction = "👀" | "🚀" | "😕";

type LinearTargetRef = {
  platform: "linear";
  issueId: string;
  issueIdentifier?: string;
};

const reactionMap: Record<"working" | "done" | "failed", LinearReaction> = {
  working: "👀",
  done: "🚀",
  failed: "😕",
};

interface LinearGraphqlResponse<T> {
  data?: T;
  errors?: Array<{ message?: string }>;
}

export class LinearActionAdapter {
  private tokenCache: string | null = null;

  constructor(private readonly config: AppConfig) {}

  async markWorking(event: CanonicalEvent): Promise<string | null> {
    return this.react(event, reactionMap.working);
  }

  async markDone(event: CanonicalEvent): Promise<void> {
    await this.react(event, reactionMap.done);
  }

  async markFailed(event: CanonicalEvent): Promise<void> {
    await this.react(event, reactionMap.failed);
  }

  async clearReaction(event: CanonicalEvent, reactionId: string): Promise<void> {
    if (!this.config.reactionsEnabled) return;
    if (!reactionId) return;

    await this.graphql<{ reactionDelete: { success: boolean } }>(
      `mutation ReactionDelete($id: String!) {
        reactionDelete(id: $id) {
          success
        }
      }`,
      { id: reactionId },
    );
  }

  private async react(event: CanonicalEvent, emoji: LinearReaction): Promise<string | null> {
    if (!this.config.reactionsEnabled) return null;

    const target = this.parseTarget(event.reply.targetRef);
    if (!target) return null;

    const issueId = target.issueId || target.issueIdentifier;
    if (!issueId) return null;

    const result = await this.graphql<{
      reactionCreate: {
        success: boolean;
        reaction?: { id?: string | null };
      };
    }>(
      `mutation ReactionCreate($input: ReactionCreateInput!) {
        reactionCreate(input: $input) {
          success
          reaction {
            id
          }
        }
      }`,
      {
        input: {
          issueId,
          emoji,
        },
      },
    );

    if (!result.reactionCreate.success) return null;
    return result.reactionCreate.reaction?.id ?? null;
  }

  private parseTarget(raw: string): LinearTargetRef | null {
    try {
      const parsed = JSON.parse(raw) as Partial<LinearTargetRef>;
      if (parsed.platform !== "linear") return null;
      if (!parsed.issueId && !parsed.issueIdentifier) return null;
      return {
        platform: "linear",
        issueId: parsed.issueId ?? "",
        issueIdentifier: parsed.issueIdentifier,
      };
    } catch {
      return null;
    }
  }

  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const token = this.getToken();
    if (!token) throw new Error("linear_token_missing");

    const response = await fetch("https://api.linear.app/graphql", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: token,
      },
      body: JSON.stringify({ query, variables }),
    });

    if (!response.ok) {
      throw new Error(`linear_graphql_http_${response.status}`);
    }

    const payload = await response.json() as LinearGraphqlResponse<T>;
    if (payload.errors && payload.errors.length > 0) {
      const msg = payload.errors.map((e) => e.message ?? "unknown_error").join("; ");
      throw new Error(`linear_graphql_error:${msg}`);
    }

    if (!payload.data) {
      throw new Error("linear_graphql_empty_data");
    }

    return payload.data;
  }

  private getToken(): string | null {
    if (this.tokenCache) return this.tokenCache;

    const fromConfig = this.config.linearApiToken?.trim();
    if (fromConfig) {
      this.tokenCache = fromConfig;
      return this.tokenCache;
    }

    try {
      const token = execFileSync("linear", ["auth", "token"], { encoding: "utf8" }).trim();
      if (!token) return null;
      this.tokenCache = token;
      return this.tokenCache;
    } catch {
      return null;
    }
  }
}
