import { describe, expect, test } from "vitest";
import { buildAgentInstruction } from "../src/core/openclaw-contract.js";
import type { CanonicalEvent } from "../src/types.js";

function makeEvent(targetRef: string): CanonicalEvent {
  return {
    traceId: "trace_1",
    receivedAt: new Date().toISOString(),
    source: {
      platform: "github",
      eventType: "workflow_run.completed",
      signatureValid: true,
      deliveryId: "d1"
    },
    actor: { login: "onevpaw" },
    routing: {
      mentionedAgents: ["onevpaw"],
      targetAgents: ["onevpaw"],
      dispatch: "sequential",
      userPrompt: "CI failed"
    },
    reply: { platform: "github", targetRef },
    raw: { headers: {}, payload: {} }
  };
}

describe("buildAgentInstruction", () => {
  test("builds CI autofix contract for workflow_run target", () => {
    const targetRef = JSON.stringify({
      owner: "onevcat",
      repo: "MeowHook",
      workflowRunId: 9527,
      workflowUrl: "https://github.com/onevcat/MeowHook/actions/runs/9527",
      headBranch: "feature/auto-fix",
      headSha: "abcdef0123456789",
      pullRequestNumbers: [12],
      maxRounds: 3,
      ciAutofix: true
    });

    const instruction = buildAgentInstruction(makeEvent(targetRef), "onevpaw");

    expect(instruction).toContain("CI auto-fix mode");
    expect(instruction).toContain("workflow_run_id: 9527");
    expect(instruction).toContain("max_rounds: 3");
    expect(instruction).toContain("gh run view 9527");
  });
});
