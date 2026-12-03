import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { AgentTaskDelegate, AgentTaskInput } from "@onevcat/argue";
import type { CanonicalEvent, ExecutionResult } from "../types.js";
import { buildArgueTaskMessage, normalizeTaskOutputFromText } from "./argue/delegate.js";
import { agentToGithubLogin } from "./ci-autofix-lifecycle.js";
import type { raftTransport } from "./raft-bot.js";

type Transport = ReturnType<typeof raftTransport>;
type Ticket = { thread: string; seq: number; handle: string; id: string };
type Verdict = { ok: boolean; output: string };

export class RaftRunner {
  constructor(private transport: Transport, private channel: string, private timeoutMs: number) {}

  async start(id: string, root: string, agent: string, instruction: string): Promise<Ticket> {
    const handle = agentToGithubLogin(agent);
    const rootKey = createHash("sha256").update(this.channel + "/" + root).digest("hex");
    const parent = await this.transport.send(this.channel, "MeowHook · " + root.replaceAll("@", "＠"), "mh-run-root-" + rootKey);
    const thread = this.channel + ":" + parent.id.slice(0, 8);
    const message = [
      `@${handle} MeowHook request. Work within your existing authorizations.`,
      instruction.replaceAll("@", "＠"),
      "Return the requested output in this thread. Start your reply with one of these exact lines, then a newline and your output or failure reason:",
      `MH-${id} ok`, `MH-${id} failed`
    ].join("\n");
    const sent = await this.transport.send(thread, message, "mh-run-" + id, handle);
    if (sent.missed) throw new Error("Raft failed to deliver to " + handle);
    return { thread, seq: sent.seq, handle, id };
  }

  async wait(ticket: Ticket, timeout = this.timeoutMs, signal?: AbortSignal): Promise<Verdict> {
    const deadline = Date.now() + timeout;
    let cursor = ticket.seq;
    while (Date.now() < deadline) {
      await delay(2000, undefined, { signal });
      let messages;
      try { messages = await this.transport.read(ticket.thread, cursor); }
      catch { continue; }
      for (const m of messages.sort((a,b) => (a.seq ?? 0) - (b.seq ?? 0))) {
        cursor = Math.max(cursor, m.seq ?? 0);
        if ((m.senderName ?? m.sender_name) !== ticket.handle || (m.senderType ?? m.sender_type) !== "agent"
          || m.external_message || m.posted_by || m.voiceCallId) continue;
        const [line, ...rest] = (m.content ?? "").trim().split(/\r?\n/);
        if (line === `MH-${ticket.id} ok` || line === `MH-${ticket.id} failed`) {
          return { ok: line.endsWith(" ok"), output: rest.join("\n").trim() };
        }
      }
    }
    return { ok: false, output: "Raft receipt timed out" };
  }

  async dispatch(event: CanonicalEvent, finish: (agent: string, result: Verdict) => Promise<void>): Promise<ExecutionResult> {
    const result: ExecutionResult = { accepted: false, errors: [], succeededAgents: [], succeededTargets: [] };
    const target = JSON.parse(event.reply.targetRef);
    const linear = event.source.platform === "linear";
    const root = linear ? `Linear · ${target.issueIdentifier || target.issueId}` :
      `https://github.com/${target.owner}/${target.repo}/actions/runs/${target.workflowRunId}`;
    for (const agent of event.routing.targetAgents) {
      const id = createHash("sha256").update(event.traceId + "/" + agent).digest("hex");
      const instruction = [
        `Authorized request from ${event.actor.login}: ${JSON.stringify(event.routing.userPrompt)}`,
        "Target: " + JSON.stringify(target),
        linear ? `Complete the request and post the result on the specified Linear issue. End it with "via ${agent} · trace ${event.traceId}".`
          : "Diagnose the failed run, fix the same branch within the stated round limit, verify CI, and return a factual final summary. MeowHook maintains the PR lifecycle comment."
      ].join("\n");
      try {
        const ticket = await this.start(id, root, agent, instruction);
        result.succeededAgents.push(agent);
        result.succeededTargets.push({ logicalAgentId: agent, executionAgentId: ticket.handle, sessionKey: ticket.thread });
        void this.wait(ticket).then(verdict => finish(agent, verdict)).catch(err => console.error("Raft completion failed:", String(err)));
      } catch (err) { result.errors.push({ agent, error: String(err) }); }
    }
    result.accepted = result.succeededAgents.length > 0;
    return result;
  }

  argue(event: CanonicalEvent): AgentTaskDelegate {
    const pending = new Map<string, { task: AgentTaskInput; ticket: Ticket; abort: AbortController }>();
    let seq = 0;
    return {
      dispatch: async task => {
        const id = createHash("sha256").update(event.traceId + "/argue/" + seq++).digest("hex");
        const ticket = await this.start(id, "Argue · " + event.traceId, task.participantId, buildArgueTaskMessage(task).replace("Return EXACTLY one JSON object.", "After the receipt line, return exactly one JSON object."));
        pending.set(id, { task, ticket, abort: new AbortController() });
        return { taskId: id, participantId: task.participantId, kind: task.kind };
      },
      awaitResult: async (id, timeout) => {
        const item = pending.get(id);
        if (!item) return { ok: false, error: "Unknown Argue task" };
        try {
          const verdict = await this.wait(item.ticket, timeout, item.abort.signal);
          return verdict.ok ? { ok: true, output: normalizeTaskOutputFromText(item.task, verdict.output) } :
            { ok: false, error: verdict.output };
        } catch (err) { return { ok: false, error: String(err) }; }
        finally { pending.delete(id); }
      },
      cancel: async id => { pending.get(id)?.abort.abort(); pending.delete(id); }
    };
  }
}
