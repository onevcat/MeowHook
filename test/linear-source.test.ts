import { describe, expect, test } from "vitest";
import { LinearSourceAdapter } from "../src/adapters/linear-source.js";

function makeAdapter() {
  return new LinearSourceAdapter({
    linearWebhookSecret: "linear-secret",
    targetAgentLogins: ["onevclaw", "onevpaw", "onevtail"],
    defaultDispatch: "parallel",
  } as any);
}

describe("LinearSourceAdapter", () => {
  test("parses comment mention event", () => {
    const adapter = makeAdapter();
    const payload = {
      action: "create",
      type: "Comment",
      actor: { id: "u1", email: "onevcat@gmail.com", type: "user" },
      url: "https://linear.app/onevcat/issue/CLAW-22/example#comment-cmt-1",
      data: {
        id: "cmt-1",
        body: "@onevpaw 帮我看下这个问题并给出修复方案",
        issueId: "issue-1",
        issueIdentifier: "CLAW-22",
      },
    };

    const event = adapter.parse(
      {
        headers: {
          "linear-delivery": "delivery-linear-1",
          "linear-signature": "abc",
        },
        body: payload,
      } as any,
      JSON.stringify(payload),
    );

    expect(event.source.platform).toBe("linear");
    expect(event.source.eventType).toBe("comment.create");
    expect(event.actor.login).toBe("onevcat");
    expect(event.routing.targetAgents).toEqual(["onevpaw"]);
    expect(event.routing.userPrompt).toContain("帮我看下这个问题并给出修复方案");

    const target = JSON.parse(event.reply.targetRef);
    expect(target.platform).toBe("linear");
    expect(target.issueIdentifier).toBe("CLAW-22");
    expect(target.commentId).toBe("cmt-1");
  });

  test("parses issue assignment update event", () => {
    const adapter = makeAdapter();
    const payload = {
      action: "update",
      type: "Issue",
      actor: { id: "u1", email: "onevcat@gmail.com", type: "user" },
      url: "https://linear.app/onevcat/issue/CLAW-23/example",
      updatedFrom: {
        assigneeId: "prev-user",
      },
      data: {
        id: "issue-2",
        identifier: "CLAW-23",
        title: "Fix webhook failure",
        assignee: {
          id: "u-paw",
          email: "onevpaw@onev.dev",
          name: "onevpaw",
        },
      },
    };

    const event = adapter.parse(
      {
        headers: {
          "linear-delivery": "delivery-linear-2",
          "linear-signature": "abc",
        },
        body: payload,
      } as any,
      JSON.stringify(payload),
    );

    expect(event.source.eventType).toBe("issue.update");
    expect(event.routing.targetAgents).toEqual(["onevpaw"]);
    expect(event.routing.userPrompt).toContain("CLAW-23");
    expect(event.routing.userPrompt).toContain("Fix webhook failure");
  });
});
