import { describe, expect, test, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  __resolveMentionEventForTests as resolveMentionEvent,
  __loadSeenNotificationsForTests as loadSeenNotifications,
  __saveSeenNotificationsForTests as saveSeenNotifications,
  __resetSeenNotificationsForTests as resetSeen,
  __getSeenNotificationsForTests as getSeenSet
} from "../src/core/github-mention-poller.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mockOctokit(opts: {
  issue: any;
  issueComments: any[];
  reviewComments?: any[];
}) {
  return {
    request: async () => ({ data: opts.issue }),
    issues: {
      listComments: async () => ({ data: opts.issueComments })
    },
    pulls: {
      listReviewComments: async () => ({ data: opts.reviewComments ?? [] })
    }
  } as any;
}

function makeNotification(overrides: Record<string, any> = {}) {
  return {
    id: "100",
    reason: "mention",
    updated_at: new Date().toISOString(),
    repository: { full_name: "onevcat/test-repo" },
    subject: { type: "Issue", url: "https://api.github.com/repos/onevcat/test-repo/issues/1" },
    ...overrides
  };
}

function makeComment(id: number, login: string, body: string, updatedAt: string) {
  return { id, body, user: { login, id: id * 10, type: "User" }, updated_at: updatedAt };
}

const nullLogger = { info: () => {}, warn: () => {} } as any;

// ---------------------------------------------------------------------------
// P1: resolveMentionEvent returns ALL matching comments
// ---------------------------------------------------------------------------

describe("resolveMentionEvent (P1)", () => {
  test("returns all allowed mentions within the window", async () => {
    const now = Date.now();
    const octokit = mockOctokit({
      issue: { number: 1 },
      issueComments: [
        makeComment(101, "onevcat", "@onevtail do X", new Date(now - 10_000).toISOString()),
        makeComment(102, "onevcat", "@onevtail do Y", new Date(now - 5_000).toISOString())
      ]
    });

    const result = await resolveMentionEvent(
      octokit,
      makeNotification({ updated_at: new Date(now).toISOString() }),
      "onevtail",
      ["onevcat"],
      60
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.values).toHaveLength(2);
    expect(result.values[0].payload.comment.id).toBe(101);
    expect(result.values[1].payload.comment.id).toBe(102);
    expect(result.values[0].event).toBe("issue_comment");
  });

  test("filters out non-allowed senders while keeping allowed ones", async () => {
    const now = Date.now();
    const octokit = mockOctokit({
      issue: { number: 1 },
      issueComments: [
        makeComment(101, "onevcat", "@onevtail help", new Date(now - 10_000).toISOString()),
        makeComment(102, "stranger", "@onevtail me too", new Date(now - 5_000).toISOString()),
        makeComment(103, "onevcat", "@onevtail also this", new Date(now - 3_000).toISOString())
      ]
    });

    const result = await resolveMentionEvent(
      octokit,
      makeNotification({ updated_at: new Date(now).toISOString() }),
      "onevtail",
      ["onevcat"],
      60
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.values).toHaveLength(2);
    expect(result.values.map((v) => v.payload.comment.id)).toEqual([101, 103]);
  });

  test("returns sender_not_allowed when only non-allowed mentions exist", async () => {
    const now = Date.now();
    const octokit = mockOctokit({
      issue: { number: 1 },
      issueComments: [
        makeComment(101, "stranger", "@onevtail help", new Date(now - 5_000).toISOString())
      ]
    });

    const result = await resolveMentionEvent(
      octokit,
      makeNotification({ updated_at: new Date(now).toISOString() }),
      "onevtail",
      ["onevcat"],
      60
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("sender_not_allowed");
    expect(result.detail).toBe("stranger");
  });

  test("skips comments outside match window", async () => {
    const now = Date.now();
    const octokit = mockOctokit({
      issue: { number: 1 },
      issueComments: [
        makeComment(101, "onevcat", "@onevtail old", new Date(now - 120_000).toISOString()),
        makeComment(102, "onevcat", "@onevtail new", new Date(now - 5_000).toISOString())
      ]
    });

    const result = await resolveMentionEvent(
      octokit,
      makeNotification({ updated_at: new Date(now).toISOString() }),
      "onevtail",
      ["onevcat"],
      60
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.values).toHaveLength(1);
    expect(result.values[0].payload.comment.id).toBe(102);
  });

  test("includes PR review comments when issue is a pull request", async () => {
    const now = Date.now();
    const octokit = mockOctokit({
      issue: { number: 1, pull_request: {} },
      issueComments: [
        makeComment(101, "onevcat", "@onevtail issue comment", new Date(now - 10_000).toISOString())
      ],
      reviewComments: [
        makeComment(201, "onevcat", "@onevtail review comment", new Date(now - 5_000).toISOString())
      ]
    });

    const result = await resolveMentionEvent(
      octokit,
      makeNotification({ updated_at: new Date(now).toISOString() }),
      "onevtail",
      ["onevcat"],
      60
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.values).toHaveLength(2);
    expect(result.values[0].event).toBe("issue_comment");
    expect(result.values[0].payload.comment.id).toBe(101);
    expect(result.values[1].event).toBe("pull_request_review_comment");
    expect(result.values[1].payload.comment.id).toBe(201);
  });

  test("returns no_fresh_comment when no mentions found in window", async () => {
    const now = Date.now();
    const octokit = mockOctokit({
      issue: { number: 1 },
      issueComments: [
        makeComment(101, "onevcat", "no mention here", new Date(now - 5_000).toISOString())
      ]
    });

    const result = await resolveMentionEvent(
      octokit,
      makeNotification({ updated_at: new Date(now).toISOString() }),
      "onevtail",
      ["onevcat"],
      60
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("no_fresh_comment_with_agent_mention");
  });

  test("handles missing subject or repo gracefully", async () => {
    const octokit = mockOctokit({ issue: {}, issueComments: [] });
    const result = await resolveMentionEvent(
      octokit,
      { id: "1", reason: "mention" } as any,
      "onevtail",
      ["onevcat"],
      60
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("missing_subject_or_repo");
  });
});

// ---------------------------------------------------------------------------
// P2: Seen notifications persistence
// ---------------------------------------------------------------------------

describe("seen notifications persistence (P2)", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "meowhook-test-"));
    resetSeen();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const makeConfig = (stateDir: string) =>
    ({ githubMentionStateDir: stateDir }) as any;

  test("save and load round-trip", () => {
    const config = makeConfig(tmpDir);

    getSeenSet().add("a:1:ts1");
    getSeenSet().add("b:2:ts2");
    saveSeenNotifications(config, nullLogger);

    // Simulate restart
    resetSeen();
    expect(getSeenSet().size).toBe(0);

    const loaded = loadSeenNotifications(config, nullLogger);
    expect(loaded.size).toBe(2);
    expect(loaded.has("a:1:ts1")).toBe(true);
    expect(loaded.has("b:2:ts2")).toBe(true);
  });

  test("load returns empty set when file does not exist", () => {
    const config = makeConfig(path.join(tmpDir, "nonexistent"));
    const loaded = loadSeenNotifications(config, nullLogger);
    expect(loaded.size).toBe(0);
  });

  test("load handles corrupted file gracefully", () => {
    const config = makeConfig(tmpDir);
    fs.writeFileSync(path.join(tmpDir, "seen-notifications.json"), "not json at all");
    const loaded = loadSeenNotifications(config, nullLogger);
    expect(loaded.size).toBe(0);
  });

  test("load handles non-array JSON gracefully", () => {
    const config = makeConfig(tmpDir);
    fs.writeFileSync(path.join(tmpDir, "seen-notifications.json"), '{"key":"value"}');
    const loaded = loadSeenNotifications(config, nullLogger);
    expect(loaded.size).toBe(0);
  });

  test("save creates intermediate directories", () => {
    const nested = path.join(tmpDir, "deep", "nested", "dir");
    const config = makeConfig(nested);

    getSeenSet().add("x:1:ts");
    saveSeenNotifications(config, nullLogger);

    expect(fs.existsSync(path.join(nested, "seen-notifications.json"))).toBe(true);
  });
});
