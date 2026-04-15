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
    ciAutofixMaxRounds: 3,
  } as any);
}

describe("GitHubSourceAdapter /argue parsing", () => {
  test("extracts argue routing intent from issue comment", () => {
    const adapter = makeAdapter();
    const payload = {
      action: "created",
      sender: { login: "onevcat", id: 1, type: "User" },
      repository: {
        owner: { login: "onevcat" },
        name: "MeowHook",
        full_name: "onevcat/MeowHook",
      },
      issue: { number: 42 },
      comment: {
        id: 1001,
        body: [
          "@onevtail @onevpaw /argue",
          "task: 对 callback schema 扩展给出共识结论",
          "action: 输出最终 patch list",
          "threshold: 0.8",
        ].join("\n"),
      },
    };

    const event = adapter.parse(
      {
        headers: {
          "x-github-event": "issue_comment",
          "x-github-delivery": "delivery-argue-1",
        },
        body: payload,
      } as any,
      JSON.stringify(payload),
    );

    expect(event.source.eventType).toBe("issue_comment.created");
    expect(event.routing.mode).toBe("argue");
    expect(event.routing.targetAgents).toEqual(["onevtail", "onevpaw"]);
    expect(event.routing.userPrompt).toBe("对 callback schema 扩展给出共识结论");
    expect(event.routing.argue).toEqual({
      task: "对 callback schema 扩展给出共识结论",
      action: "输出最终 patch list",
      threshold: 0.8,
      participants: ["onevtail", "onevpaw"],
    });
  });

  test("does not treat path-like /argue text as command", () => {
    const adapter = makeAdapter();
    const payload = {
      action: "created",
      sender: { login: "onevcat", id: 1, type: "User" },
      repository: {
        owner: { login: "onevcat" },
        name: "argue",
        full_name: "onevcat/argue",
      },
      issue: { number: 55 },
      comment: {
        id: 1002,
        body: [
          "@onevpaw",
          "README 和 skills/argue/SKILL.md 还没更新完",
          "请补齐 interrupted 相关配置说明",
        ].join("\n\n"),
      },
    };

    const event = adapter.parse(
      {
        headers: {
          "x-github-event": "issue_comment",
          "x-github-delivery": "delivery-argue-2",
        },
        body: payload,
      } as any,
      JSON.stringify(payload),
    );

    expect(event.routing.mode).toBe("default");
    expect(event.routing.targetAgents).toEqual(["onevpaw"]);
    expect(event.routing.userPrompt).toContain("skills/argue/SKILL.md");
    expect(event.routing.argue).toBeUndefined();
  });
});
