import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { OpsStore } from "../src/core/ops-store.js";
import type { CanonicalEvent } from "../src/types.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeEvent(): CanonicalEvent {
  return {
    traceId: "ops-trace-1",
    receivedAt: "2026-07-22T12:00:00.000Z",
    source: { platform: "github", eventType: "issue_comment.created", signatureValid: true },
    actor: { login: "onevcat" },
    routing: {
      mentionedAgents: ["onevclaw"],
      targetAgents: ["onevclaw"],
      dispatch: "parallel",
      userPrompt: "Inspect the release candidate"
    },
    reply: { platform: "github", targetRef: "{\"owner\":\"onevcat\"}" },
    raw: { headers: {}, payload: {} }
  };
}

describe("OpsStore", () => {
  test("persists a job, its agent state, and terminal history", () => {
    const dir = mkdtempSync(join(tmpdir(), "meowhook-ops-"));
    tempDirs.push(dir);
    const store = new OpsStore(dir);

    store.recordJob(makeEvent(), [{
      logicalAgentId: "onevclaw",
      executionAgentId: "main",
      sessionKey: "hook:meowhook:onevclaw:ctx:gh:onevcat:repo:issue:1:onevclaw:m202607"
    }], Date.now() + 60_000);

    expect(store.getDashboard().activeJobs).toMatchObject([{
      traceId: "ops-trace-1",
      status: "running",
      agents: [{ logicalAgentId: "onevclaw", executionAgentId: "main", status: "running" }]
    }]);

    store.markAgent("ops-trace-1", "onevclaw", "cancelled", "Cancelled from Ops dashboard");
    store.finishJob("ops-trace-1", "cancelled");

    const dashboard = store.getDashboard();
    expect(dashboard.activeJobs).toEqual([]);
    expect(dashboard.recentJobs).toMatchObject([{
      traceId: "ops-trace-1",
      status: "cancelled",
      agents: [{ logicalAgentId: "onevclaw", status: "cancelled", summary: "Cancelled from Ops dashboard" }]
    }]);
  });
});
