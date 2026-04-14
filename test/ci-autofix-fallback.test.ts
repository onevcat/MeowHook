import { describe, expect, test, vi } from "vitest";
import { resolveCiAutofixFallbackByHeadSha } from "../src/core/ci-autofix-fallback.js";

function makePayload(overrides: Record<string, unknown> = {}) {
  return {
    repository: {
      owner: { login: "onevcat" },
      name: "argue",
      full_name: "onevcat/argue"
    },
    workflow_run: {
      id: 24380671796,
      name: "CI",
      html_url: "https://github.com/onevcat/argue/actions/runs/24380671796",
      head_branch: "codex/fix-merge-replay-view",
      head_sha: "ca3d61d0685772357446481f885cf35271325d22",
      conclusion: "failure",
      pull_requests: [{ number: 47 }],
      ...overrides
    }
  };
}

describe("resolveCiAutofixFallbackByHeadSha", () => {
  test("falls back to commit author when triggering actor is not an agent", async () => {
    const resolveCommitAuthorLogin = vi.fn(async () => "onevtail");

    const result = await resolveCiAutofixFallbackByHeadSha({
      eventType: "workflow_run.completed",
      payload: makePayload(),
      targetAgentLogins: ["onevclaw", "onevpaw", "onevtail"],
      maxRounds: 3,
      resolveCommitAuthorLogin
    });

    expect(resolveCommitAuthorLogin).toHaveBeenCalledWith(
      "onevcat",
      "argue",
      "ca3d61d0685772357446481f885cf35271325d22"
    );
    expect(result?.routing.targetAgents).toEqual(["onevtail"]);
    expect(result?.routing.mentionedAgents).toEqual(["onevtail"]);
    expect(result?.routing.userPrompt).toContain("回退到提交作者 @onevtail");

    const target = result ? JSON.parse(result.replyTargetRef) : null;
    expect(target?.workflowRunId).toBe(24380671796);
    expect(target?.ciAutofix).toBe(true);
  });

  test("maps onevclaw commit author to main agent", async () => {
    const result = await resolveCiAutofixFallbackByHeadSha({
      eventType: "workflow_run.completed",
      payload: makePayload(),
      targetAgentLogins: ["onevclaw", "onevpaw", "onevtail"],
      maxRounds: 3,
      resolveCommitAuthorLogin: async () => "onevclaw"
    });

    expect(result?.routing.targetAgents).toEqual(["main"]);
    expect(result?.routing.mentionedAgents).toEqual(["onevclaw"]);
  });

  test("returns null when commit author is not a configured agent", async () => {
    const result = await resolveCiAutofixFallbackByHeadSha({
      eventType: "workflow_run.completed",
      payload: makePayload(),
      targetAgentLogins: ["onevclaw", "onevpaw", "onevtail"],
      maxRounds: 3,
      resolveCommitAuthorLogin: async () => "onevcat"
    });

    expect(result).toBeNull();
  });

  test("returns null for non-workflow events", async () => {
    const result = await resolveCiAutofixFallbackByHeadSha({
      eventType: "issue_comment.created",
      payload: makePayload(),
      targetAgentLogins: ["onevclaw", "onevpaw", "onevtail"],
      maxRounds: 3,
      resolveCommitAuthorLogin: async () => "onevtail"
    });

    expect(result).toBeNull();
  });
});
