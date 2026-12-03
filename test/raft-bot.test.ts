import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { RaftBot } from "../src/core/raft-bot.js";
import type { CanonicalEvent } from "../src/types.js";

function event(commentId = 3): CanonicalEvent {
  return {
    actor: { login: "owner" }, source: { platform: "github", signatureValid: true, eventType: "issue_comment.created" },
    receivedAt: new Date().toISOString(), traceId: "first", raw: { headers: {}, payload: { issue: { number: 2 }, comment: { id: commentId } } },
    reply: { platform: "github", targetRef: JSON.stringify({ owner: "Acme", repo: "tools", commentId }) },
    routing: { mentionedAgents: ["onevclaw"], targetAgents: ["main"], dispatch: "parallel", userPrompt: "Please review" }
  };
}

function setup(timeout = 60_000) {
  const path = join(mkdtempSync(join(tmpdir(), "mh-raft-")), "raft.db");
  const transport = {
    send: vi.fn(async () => ({ id: "12345678-root", seq: 2, missed: false })),
    read: vi.fn(async (): Promise<{content:string; senderName:string; senderType:string; seq:number}[]> => [])
  };
  const github = {
    markWorking: vi.fn(async () => 9), clearReaction: vi.fn(), markDone: vi.fn(),
    markFailed: vi.fn(), verifyRaftComment: vi.fn(async () => true)
  };
  const open = () => new RaftBot(new DatabaseSync(path), { "acme/tools": "#work" }, transport, github, pino({enabled:false}), timeout);
  return { open, transport, github };
}

describe("Raft dispatch", () => {
  it("deduplicates poll/webhook deliveries across restart and verifies both receipt identities", async () => {
    const { open, transport, github } = setup();
    const first = open();
    const { traceId } = first.enqueue(event())!;
    await first.tick();
    expect(transport.send).toHaveBeenCalledWith("#work:12345678",
      expect.stringContaining(`\n> 🧵 MH-${traceId}\n`), `mh-work-${traceId}`, "onevclaw");
    const bot = open();
    expect(bot.enqueue({ ...event(), traceId: "redelivery" })).toEqual({ traceId, duplicate: true });
    const content = `MH-${traceId} ok 7`;
    transport.read.mockResolvedValueOnce([
      { senderType:"agent", senderName:"other", content, seq:3 },
      { senderType:"human", senderName:"onevclaw", content, seq:4 },
      { senderType:"agent", senderName:"onevclaw", content, seq:5 }
    ]);
    github.verifyRaftComment.mockResolvedValueOnce(false);
    await bot.tick();
    expect(github.verifyRaftComment).toHaveBeenCalledTimes(1);
    expect(github.markDone).not.toHaveBeenCalled();
    transport.read.mockResolvedValueOnce([{ senderType:"agent", senderName:"onevclaw", content, seq:6 }]);
    await bot.tick();
    await open().tick();
    expect(transport.send).toHaveBeenCalledTimes(2);
    expect(transport.read).toHaveBeenLastCalledWith("#work:12345678", 5);
    expect(github.verifyRaftComment).toHaveBeenCalledWith("acme/tools", 2, 7, "onevclaw", traceId);
    expect(github.markDone).toHaveBeenCalledOnce();
    expect(github.clearReaction).toHaveBeenCalledOnce();
    const next = open();
    next.enqueue(event(8));
    await next.tick();
    expect(transport.send).toHaveBeenCalledTimes(3);
  });

  it("retries a lost send using the same job and idempotency key", async () => {
    const { open, transport } = setup();
    const bot = open();
    bot.enqueue(event());
    transport.send.mockRejectedValueOnce(new Error("network"));
    await bot.tick();
    await open().tick();
    expect(transport.send.mock.calls[0]).toEqual(transport.send.mock.calls[1]);
    expect(transport.send).toHaveBeenCalledTimes(3);
  });

  it("settles a stored dispatch whose intended agent was unreachable", async () => {
    const { open, transport, github } = setup();
    const bot = open();
    bot.enqueue(event());
    transport.send.mockResolvedValueOnce({ id: "12345678-root", seq: 1, missed: false })
      .mockResolvedValueOnce({ id: "87654321-job", seq: 2, missed: true });
    await bot.tick();
    await bot.tick();
    expect(github.markFailed).toHaveBeenCalledOnce();
    expect(github.clearReaction).toHaveBeenCalledOnce();
    expect(transport.read).not.toHaveBeenCalled();
  });

  it("routes the opted-in comment path only and closes an expired job", async () => {
    const { open, github, transport } = setup(-1);
    const bot = open();
    const e = event();
    expect(bot.enqueue({ ...e, routing: { ...e.routing, mode: "argue" } })).toBeUndefined();
    expect(bot.enqueue({ ...e, routing: { ...e.routing, targetAgents: ["main","onevpaw"] } })).toBeUndefined();
    expect(bot.enqueue({ ...e, source: { ...e.source, eventType: "workflow_run.completed" } })).toBeUndefined();
    bot.enqueue(e);
    await bot.tick();
    expect(transport.send).not.toHaveBeenCalled();
    expect(github.markFailed).toHaveBeenCalledOnce();
  });
});
