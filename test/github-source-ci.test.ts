import { describe, expect, test } from "vitest";
import { GitHubSourceAdapter } from "../src/adapters/github-source.js";

function makeAdapter() {
  return new GitHubSourceAdapter({
    githubWebhookSecret: "test-secret",
    targetAgentLogins: ["onevclaw", "onevpaw", "onevtail"],
    defaultDispatch: "parallel",
    ciAutofixEnabled: true,
    ciAutofixRepoAllowlist: [],
    ciAutofixBranchAllowRegex: undefined,
    ciAutofixMaxRounds: 3
  } as any);
}

function makeWorkflowRunPayload(overrides: Record<string, unknown> = {}) {
  return {
    action: "completed",
    sender: { login: "github-actions[bot]", id: 1, type: "Bot" },
    repository: {
      owner: { login: "onevcat" },
      name: "MeowHook",
      full_name: "onevcat/MeowHook"
    },
    workflow_run: {
      id: 9527,
      name: "CI",
      html_url: "https://github.com/onevcat/MeowHook/actions/runs/9527",
      head_branch: "feature/auto-fix",
      head_sha: "abcdef0123456789",
      conclusion: "failure",
      triggering_actor: { login: "onevpaw", id: 2, type: "User" },
      actor: { login: "onevpaw", id: 2, type: "User" },
      pull_requests: [{ number: 12 }],
      ...overrides
    }
  };
}

describe("GitHubSourceAdapter workflow_run CI autofix", () => {
  test("routes failed workflow_run to the triggering agent", () => {
    const adapter = makeAdapter();
    const payload = makeWorkflowRunPayload();

    const event = adapter.parse(
      {
        headers: {
          "x-github-event": "workflow_run",
          "x-github-delivery": "delivery-1"
        },
        body: payload
      } as any,
      JSON.stringify(payload)
    );

    expect(event.source.eventType).toBe("workflow_run.completed");
    expect(event.actor.login).toBe("onevpaw");
    expect(event.routing.targetAgents).toEqual(["onevpaw"]);
    expect(event.routing.mentionedAgents).toEqual(["onevpaw"]);
    expect(event.routing.userPrompt).toContain("最多 3 轮");

    const target = JSON.parse(event.reply.targetRef);
    expect(target.owner).toBe("onevcat");
    expect(target.repo).toBe("MeowHook");
    expect(target.workflowRunId).toBe(9527);
    expect(target.ciAutofix).toBe(true);
  });

  test("maps onevclaw to main for CI autofix", () => {
    const adapter = makeAdapter();
    const payload = makeWorkflowRunPayload({
      triggering_actor: { login: "onevclaw", id: 3, type: "User" },
      actor: { login: "onevclaw", id: 3, type: "User" }
    });

    const event = adapter.parse(
      {
        headers: {
          "x-github-event": "workflow_run",
          "x-github-delivery": "delivery-2"
        },
        body: payload
      } as any,
      JSON.stringify(payload)
    );

    expect(event.routing.targetAgents).toEqual(["main"]);
    expect(event.routing.mentionedAgents).toEqual(["onevclaw"]);
  });


  test("keeps workflow run metadata in targetRef even when no agent is resolved", () => {
    const adapter = makeAdapter();
    const payload = makeWorkflowRunPayload({
      triggering_actor: { login: "onevcat", id: 9, type: "User" },
      actor: { login: "onevcat", id: 9, type: "User" }
    });

    const event = adapter.parse(
      {
        headers: {
          "x-github-event": "workflow_run",
          "x-github-delivery": "delivery-4"
        },
        body: payload
      } as any,
      JSON.stringify(payload)
    );

    expect(event.routing.targetAgents).toEqual([]);

    const target = JSON.parse(event.reply.targetRef);
    expect(target.workflowRunId).toBe(9527);
    expect(target.ciAutofix).toBe(true);
  });
  test("ignores successful workflow_run", () => {
    const adapter = makeAdapter();
    const payload = makeWorkflowRunPayload({ conclusion: "success" });

    const event = adapter.parse(
      {
        headers: {
          "x-github-event": "workflow_run",
          "x-github-delivery": "delivery-3"
        },
        body: payload
      } as any,
      JSON.stringify(payload)
    );

    expect(event.routing.targetAgents).toEqual([]);
    expect(event.routing.userPrompt).toBe("");
  });
});
