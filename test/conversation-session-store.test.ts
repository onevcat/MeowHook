import { describe, expect, test, afterEach } from "vitest";
import {
  __getConversationStoreSnapshotForTests,
  __resetConversationStoreForTests,
  resolveConversationSessionKey,
  resolveMonthlyResetDelayMs
} from "../src/core/conversation-session-store.js";
import type { CanonicalEvent } from "../src/types.js";

function makeIssueCommentEvent(issueNumber: number, isPr = false): CanonicalEvent {
  return {
    traceId: `trace_${issueNumber}`,
    receivedAt: new Date().toISOString(),
    source: {
      platform: "github",
      eventType: "issue_comment.created",
      signatureValid: true,
      deliveryId: "d1"
    },
    actor: { login: "onevcat" },
    routing: {
      mentionedAgents: ["onevtail"],
      targetAgents: ["onevtail"],
      dispatch: "sequential",
      userPrompt: "test"
    },
    reply: {
      platform: "github",
      targetRef: JSON.stringify({ owner: "onevcat", repo: "Prowl", commentId: 1 })
    },
    raw: {
      headers: {},
      payload: {
        repository: { owner: { login: "onevcat" }, name: "Prowl" },
        issue: {
          number: issueNumber,
          ...(isPr ? { pull_request: {} } : {})
        }
      }
    }
  };
}

afterEach(() => {
  __resetConversationStoreForTests(new Date("2026-04-01T03:00:00+09:00"));
});

describe("conversation session store", () => {
  test("bounds long monthly reset timers to Node's supported range", () => {
    const start = new Date("2026-09-01T01:00:00+09:00");
    expect(resolveMonthlyResetDelayMs(start)).toBe(2_147_000_000);

    const nearReset = new Date("2026-09-30T03:00:00+09:00");
    expect(resolveMonthlyResetDelayMs(nearReset)).toBe(86_400_000);
  });

  test("returns same session key for same issue + logical agent", () => {
    const event = makeIssueCommentEvent(123, false);

    const first = resolveConversationSessionKey({
      event,
      logicalAgentId: "onevtail",
      baseSessionKey: "hook:meowhook:onevtail"
    });

    const second = resolveConversationSessionKey({
      event,
      logicalAgentId: "onevtail",
      baseSessionKey: "hook:meowhook:onevtail"
    });

    expect(first).toBeTruthy();
    expect(first).toBe(second);
  });

  test("uses different session key between two PRs", () => {
    const pr1 = makeIssueCommentEvent(140, true);
    const pr2 = makeIssueCommentEvent(141, true);

    const first = resolveConversationSessionKey({
      event: pr1,
      logicalAgentId: "onevtail",
      baseSessionKey: "hook:meowhook:onevtail"
    });
    const second = resolveConversationSessionKey({
      event: pr2,
      logicalAgentId: "onevtail",
      baseSessionKey: "hook:meowhook:onevtail"
    });

    expect(first).not.toBe(second);

    const snapshot = __getConversationStoreSnapshotForTests();
    expect(Object.keys(snapshot.conversations).length).toBe(2);
  });
});
