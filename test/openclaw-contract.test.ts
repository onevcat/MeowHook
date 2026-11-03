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
  test("builds Linear writeback contract with agent marker", () => {
    const event: CanonicalEvent = {
      traceId: "trace_linear_1",
      receivedAt: new Date().toISOString(),
      source: {
        platform: "linear",
        eventType: "comment.create",
        signatureValid: true,
        deliveryId: "l1",
      },
      actor: { login: "onevcat" },
      routing: {
        mentionedAgents: ["onevpaw"],
        targetAgents: ["onevpaw"],
        dispatch: "sequential",
        userPrompt: "请调查并修复",
      },
      reply: {
        platform: "linear",
        targetRef: JSON.stringify({
          platform: "linear",
          issueId: "b2ac9db3-6ec0-4d77-8d95-0f65b4df7230",
          issueIdentifier: "CLAW-22",
          issueTitle: "Example issue",
          issueUrl: "https://linear.app/onevcat/issue/CLAW-22/example",
          commentId: "cmt-1",
        }),
      },
      raw: { headers: {}, payload: {} },
    };

    const instruction = buildAgentInstruction(event, "onevpaw", {
      executionAgentId: "onevpaw",
      sessionKey: "hook:meowhook:onevpaw",
    });

    expect(instruction).toContain("Task source: Linear webhook");
    expect(instruction).toContain("linear issue comment add \"CLAW-22\" --body-file /tmp/mh-linear-reply.md");
    expect(instruction).toContain("via onevpaw · trace trace_linear_1");
    expect(instruction).toContain("<openclaw_hook_result>");
  });

  test("builds diagnostic footer contract with public-safe rules for comment writebacks", () => {
    const targetRef = JSON.stringify({
      owner: "onevcat",
      repo: "MeowHook",
      commentId: 123
    });

    const instruction = buildAgentInstruction(makeEvent(targetRef), "onevtail", {
      executionAgentId: "claude",
      sessionKey: "hook:meowhook:onevtail-acp",
      sessionRef: "gh:onevcat:meowhook:issue:123:onevtail:m202604",
      sessionId: "123e4567-e89b-12d3-a456-426614174000"
    });

    expect(instruction).toContain("Append a compact diagnostics footer at the very end of the GitHub comment");
    expect(instruction).toContain("> 🧵 trace_1 · 🐾 onevtail → claude");
    expect(instruction).toContain("> 🪝 gh:onevcat:meowhook:issue:123:onevtail:m202604");
    expect(instruction).toContain("> 🆔 123e4567-e89b-12d3-a456-426614174000");
    expect(instruction).toContain("human-facing public conversation");
    expect(instruction).toContain("Do not paste raw tool/bash output");
    expect(instruction).toContain("never include local absolute paths");
    expect(instruction).toContain("Write reply to /tmp/mh-reply.md, append the compact diagnostics footer block");
    expect(instruction).toContain("Do not finish the task or produce your final answer until you have reached a terminal state");
    expect(instruction).toContain("Do not leave background exec/process work unresolved");
    expect(instruction).toContain("<openclaw_hook_result>");
    expect(instruction).not.toContain("runtimeModel");
    expect(instruction).not.toContain("logicalAgent:");
    expect(instruction).not.toContain("executionAgent:");
    expect(instruction).not.toContain("hookSession:");
    expect(instruction).not.toContain("sessionId:");
    expect(instruction).not.toContain("traceId/logicalAgent");
    expect(instruction).toContain("never move the footer into an HTML comment");
  });

  test("renders the exact footer lines at the write step so a truncated contract header cannot lose them", () => {
    const targetRef = JSON.stringify({
      owner: "onevcat",
      repo: "MeowHook",
      commentId: 123
    });

    const instruction = buildAgentInstruction(makeEvent(targetRef), "onevtail", {
      executionAgentId: "claude",
      sessionKey: "hook:meowhook:onevtail-acp",
      sessionRef: "gh:onevcat:meowhook:issue:123:onevtail:m202604",
      sessionId: "123e4567-e89b-12d3-a456-426614174000"
    });

    const writeStepIndex = instruction.indexOf("Write reply to /tmp/mh-reply.md");
    const footerIndex = instruction.indexOf("  > 🧵 trace_1 · 🐾 onevtail → claude");
    const postIndex = instruction.indexOf('gh --as onevtail issue comment "$ISSUE_NUM"');
    expect(writeStepIndex).toBeGreaterThan(-1);
    expect(footerIndex).toBeGreaterThan(writeStepIndex);
    expect(postIndex).toBeGreaterThan(footerIndex);
    expect(instruction.slice(footerIndex, postIndex)).toContain("  > 🆔 123e4567-e89b-12d3-a456-426614174000");
  });

  test("forbids yielding the turn in every hook contract", () => {
    const commentRef = JSON.stringify({ owner: "onevcat", repo: "MeowHook", commentId: 123 });
    const ciRef = JSON.stringify({
      owner: "onevcat",
      repo: "MeowHook",
      workflowRunId: 9527,
      ciAutofix: true
    });
    const linearRef = JSON.stringify({ platform: "linear", issueId: "CLAW-22" });

    for (const targetRef of [commentRef, ciRef, linearRef]) {
      const instruction = buildAgentInstruction(makeEvent(targetRef), "onevpaw", {
        executionAgentId: "onevpaw",
        sessionKey: "hook:meowhook:onevpaw"
      });
      expect(instruction).toContain("NEVER call sessions_yield");
      expect(instruction).toContain("subagents tool with action=wait");
    }
  });

  test("attempts a GitHub comment before requesting repository access", () => {
    const targetRef = JSON.stringify({
      owner: "outside-org",
      repo: "public-repo",
      commentId: 123,
    });

    const instruction = buildAgentInstruction(makeEvent(targetRef), "onevtail", {
      executionAgentId: "onevtail",
      sessionKey: "hook:meowhook:onevtail",
      repoAccessScript: "/usr/local/bin/ensure-repo-access",
    });

    expect(instruction).toContain("READ/PULL does not prove that you cannot comment");
    expect(instruction).toContain("Always attempt the requested GitHub comment once before requesting repository access");
    expect(instruction).toContain("only when that failure is clearly an authorization or permission error");
    const commentCommandIndex = instruction.indexOf('gh --as onevtail issue comment "$ISSUE_NUM"');
    const accessCommandIndex = instruction.indexOf("/usr/local/bin/ensure-repo-access outside-org/public-repo onevtail push");
    expect(commentCommandIndex).toBeGreaterThan(-1);
    expect(commentCommandIndex).toBeLessThan(accessCommandIndex);
  });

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

    const instruction = buildAgentInstruction(makeEvent(targetRef), "onevpaw", {
      executionAgentId: "onevpaw",
      sessionKey: "hook:meowhook"
    });

    expect(instruction).toContain("CI auto-fix mode");
    expect(instruction).toContain("workflow_run_id: 9527");
    expect(instruction).toContain("max_rounds: 3");
    expect(instruction).toContain("gh run view 9527");
    expect(instruction).toContain("single human-visible lifecycle comment for CI status");
    expect(instruction).toContain("Do not spend turns posting status-only comments");
    expect(instruction).toContain("Do not emit a failure terminal result for an intermediate command error if a clear next remediation step exists");
    expect(instruction).toContain("<openclaw_hook_result>");
  });
});
