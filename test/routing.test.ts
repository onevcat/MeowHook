import { describe, expect, test } from "vitest";
import { decideRouting } from "../src/core/routing.js";
import type { CanonicalEvent } from "../src/types.js";

function makeEvent(overrides: Partial<CanonicalEvent["routing"]> = {}): CanonicalEvent {
  return {
    traceId: "test_123",
    receivedAt: new Date().toISOString(),
    source: { platform: "github", eventType: "issue_comment.created", signatureValid: true },
    actor: { login: "onevcat" },
    routing: {
      mentionedAgents: [],
      targetAgents: [],
      dispatch: "parallel",
      userPrompt: "",
      ...overrides
    },
    reply: { platform: "github", targetRef: "{}" },
    raw: { headers: {}, payload: {} }
  };
}

describe("routing decision", () => {
  test("no target agents → silent ignore (no reaction)", () => {
    const event = makeEvent({ targetAgents: [], userPrompt: "Closing as spam" });
    expect(decideRouting(event)).toEqual({
      action: "silent_ignore",
      reason: "no agent mentioned"
    });
  });

  test("target agent with empty prompt → mark invalid", () => {
    const event = makeEvent({ targetAgents: ["onevtail"], userPrompt: "" });
    expect(decideRouting(event)).toEqual({
      action: "mark_invalid",
      reason: "agent mentioned but empty prompt"
    });
  });

  test("target agent with prompt → dispatch", () => {
    const event = makeEvent({
      targetAgents: ["onevtail"],
      mentionedAgents: ["onevtail"],
      userPrompt: "帮我看看这个 PR"
    });
    expect(decideRouting(event)).toEqual({ action: "dispatch" });
  });

  test("multiple target agents with prompt → dispatch", () => {
    const event = makeEvent({
      targetAgents: ["onevtail", "onevclaw"],
      mentionedAgents: ["onevtail", "onevclaw"],
      userPrompt: "帮我 review"
    });
    expect(decideRouting(event)).toEqual({ action: "dispatch" });
  });
});
