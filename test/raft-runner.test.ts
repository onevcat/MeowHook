import { describe, expect, it, vi } from "vitest";
import type { raftTransport } from "../src/core/raft-bot.js";
import { RaftRunner } from "../src/core/raft-runner.js";
import type { CanonicalEvent } from "../src/types.js";

type Message = Awaited<ReturnType<ReturnType<typeof raftTransport>["read"]>>[number];
function message(sender: string, content: string, seq: number) {
  return { senderType: "agent", senderName: sender, content, seq } as Message;
}

vi.mock("node:timers/promises", () => ({ setTimeout: () => new Promise(resolve => setTimeout(resolve, 15)) }));

describe("Raft workflow transport", () => {
  it.each(["linear", "github"])("delivers %s and accepts only the assigned agent's receipt", async platform => {
    const transport = {
      send: vi.fn(async (_target: string, _content: string, _id: string, _handle?: string) =>
        ({ id: "12345678-abcd", seq: 1, missed: false })),
      read: vi.fn(async (): Promise<Message[]> => [])
    };
    const event: CanonicalEvent = {
      traceId: "trace", receivedAt: new Date().toISOString(),
      actor: { login: "owner" }, source: { platform, eventType: "test", signatureValid: true },
      reply: { platform, targetRef: JSON.stringify(platform === "linear" ? {issueId: "issue", issueIdentifier: "T-1"}
        : {owner: "new", repo: "repo", workflowRunId: 73, maxRounds: 2}) },
      routing: { targetAgents: ["main"], mentionedAgents: [], dispatch: "parallel", userPrompt: "check" },
      raw: { headers: {}, payload: null }
    };
    const finish = vi.fn(async () => {});
    const result = await new RaftRunner(transport, "#inbox", 10_000).dispatch(event, finish);
    expect(result.accepted).toBe(true);
    const [, , key, recipient] = transport.send.mock.calls[1];
    expect(recipient).toBe("onevclaw");
    const prefix = "MH-" + key.slice("mh-run-".length);
    transport.read.mockResolvedValueOnce([message("other", prefix + " ok\nwrong", 2)]);
    await vi.waitFor(() => expect(transport.read).toHaveBeenCalled());
    expect(finish).not.toHaveBeenCalled();
    transport.read.mockResolvedValueOnce([message("onevclaw", prefix + " ok\nverified", 3)]);
    await vi.waitFor(() => expect(finish).toHaveBeenCalled());
    expect(finish).toHaveBeenCalledWith("main", {ok:true, output:"verified"});
    expect(transport.read).toHaveBeenLastCalledWith("#inbox:12345678", 2);
  });
});
