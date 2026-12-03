import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRaftClient } from "@botiverse/raft-sdk";
import type { Logger } from "pino";
import { z } from "zod";
import type { GitHubActionAdapter } from "../adapters/github-action.js";
import type { CanonicalEvent } from "../types.js";
import { agentToGithubLogin } from "./ci-autofix-lifecycle.js";
import { expandHome } from "./secrets.js";

const repoName = z.string().regex(/^[\w.-]+\/[\w.-]+$/);
const repoRoutes = z.record(repoName, z.string().regex(/^#[^\s:#]+$/));
const positiveId = z.number().int().positive().safe();
const source = z.object({ issue: z.object({ number: positiveId }), comment: z.object({ id: positiveId }) });
type Job = {
  key: string; repo: string; issue: number; channel: string; actor: string; handle: string;
  event: string; deadline: number; thread: string | null; posted: number; cursor: number;
  reaction: number | null; outcome: string | null; closed: number;
};

export function raftTransport(credential: string) {
  const client = createRaftClient({ serverUrl: "https://api.raft.build", credential });
  return {
    async send(target: string, content: string, idempotencyKey: string, recipient?: string) {
      const result = await client.messages.send({ target, content, idempotencyKey });
      if (!result.ok) throw new Error(`Raft send failed: ${result.error.reason}`);
      const data = result.data;
      if (data.state !== "sent" && data.state !== "committed") throw new Error(`Raft send: ${data.state}`);
      const missed = data.state === "sent" && recipient !== undefined && (
        data.unresolvedMentionHandles?.includes(recipient) ||
        data.notStartedAgents?.some(agent => agent.name === recipient) ||
        (data.deliveredToAgents !== undefined && !data.deliveredToAgents.includes(recipient))
      );
      return { id: data.messageId, seq: data.messageSeq ?? 0, missed };
    },
    async read(channel: string, after: number) {
      const result = await client.routes.history.read({ query: { channel, after: String(after), limit: "50" } });
      if (!result.ok) throw new Error(`Raft read failed: ${result.error.reason}`);
      return result.data.messages;
    }
  };
}

export class RaftBot {
  private busy = false;
  constructor(private db: DatabaseSync, private routes: Record<string, string>,
    private transport: ReturnType<typeof raftTransport>, private github: Pick<GitHubActionAdapter,
    "markWorking" | "markDone" | "markFailed" | "clearReaction" | "verifyRaftComment">,
    private logger: Logger, private timeoutMs: number) {
    db.exec(`CREATE TABLE IF NOT EXISTS raft_jobs (
      key TEXT PRIMARY KEY, repo TEXT NOT NULL, issue INTEGER NOT NULL, channel TEXT NOT NULL,
      actor TEXT NOT NULL, handle TEXT NOT NULL, event TEXT NOT NULL, deadline INTEGER NOT NULL,
      thread TEXT, posted INTEGER DEFAULT 0, cursor INTEGER DEFAULT 0, reaction INTEGER,
      outcome TEXT, closed INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS raft_active ON raft_jobs(closed);
      CREATE TABLE IF NOT EXISTS raft_threads (root TEXT PRIMARY KEY, target TEXT NOT NULL);`);
  }

  enqueue(event: CanonicalEvent) {
    if (event.source.eventType !== "issue_comment.created" || event.routing.mode === "argue"
      || event.routing.targetAgents.length !== 1) return;
    const target = JSON.parse(event.reply.targetRef);
    const repo = String(target.owner + "/" + target.repo).toLowerCase();
    const key = createHash("sha256").update(repo + ":issue_comment:" + target.commentId).digest("hex");
    const prior = this.db.prepare("SELECT key FROM raft_jobs WHERE key=?").get(key);
    if (prior) return { duplicate: true, traceId: key };
    const channel = this.routes[repo];
    if (!channel) return;
    const { issue } = source.parse(event.raw.payload);
    const handle = agentToGithubLogin(event.routing.targetAgents[0]);
    const snapshot = { ...event, traceId: key, raw: { headers: {}, payload: null } };
    this.db.prepare(`INSERT INTO raft_jobs(key,repo,issue,channel,actor,handle,event,deadline)
      VALUES (?,?,?,?,?,?,?,?)`).run(key, repo, issue.number, channel, event.actor.login, handle,
      JSON.stringify(snapshot), Date.now() + this.timeoutMs);
    return { duplicate: false, traceId: key };
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const jobs = this.db.prepare("SELECT * FROM raft_jobs WHERE closed=0").all() as unknown as Job[];
      for (const job of jobs) {
        try { await this.advance(job); }
        catch (err) { this.logger.warn({ key: job.key, err }, "Raft job will retry"); }
      }
    } finally { this.busy = false; }
  }

  private async advance(job: Job) {
    const event: CanonicalEvent = JSON.parse(job.event);
    if (!job.outcome && Date.now() >= job.deadline) this.outcome(job, "timeout");
    if (job.outcome) {
      if (job.outcome === "ok") await this.github.markDone(event, job.handle);
      else await this.github.markFailed(event, job.handle);
      if (job.reaction) {
        try { await this.github.clearReaction(event, job.reaction, job.handle); }
        catch (err) { if ((err as {status?: number}).status !== 404) throw err; }
      }
      this.db.prepare("UPDATE raft_jobs SET closed=1 WHERE key=?").run(job.key);
      return;
    }
    if (job.reaction === null) {
      const id = await this.github.markWorking(event, job.handle);
      this.db.prepare("UPDATE raft_jobs SET reaction=? WHERE key=?").run(id ?? 0, job.key);
    }
    const issueUrl = `https://github.com/${job.repo}/issues/${job.issue}`;
    if (!job.thread) {
      const root = `${job.channel}/${job.repo}/${job.issue}`;
      const known = this.db.prepare("SELECT target FROM raft_threads WHERE root=?").get(root);
      if (known) job.thread = String(known.target);
      else {
        const { id } = await this.transport.send(job.channel, `MeowHook · ${issueUrl}`, "mh-root-" + createHash("sha256").update(root).digest("hex"));
        job.thread = job.channel + ":" + id.slice(0, 8);
        this.db.prepare("INSERT OR IGNORE INTO raft_threads VALUES (?,?)").run(root, job.thread);
      }
      this.db.prepare("UPDATE raft_jobs SET thread=? WHERE key=?").run(job.thread, job.key);
    }
    if (!job.posted) {
      const target = JSON.parse(event.reply.targetRef);
      const prompt = event.routing.userPrompt.replaceAll("@", "＠");
      const content = [
        `@${job.handle} GitHub request from ${job.actor}: ${issueUrl}#issuecomment-${target.commentId}`,
        "Process the signed request below within your existing permissions. Use your own GitHub identity.",
        `Request: ${JSON.stringify(prompt)}`,
        "End your GitHub result comment with a blank line followed by this exact Markdown blockquote:",
        `> 🧵 MH-${job.key}`,
        "Then reply in this Raft thread with exactly:",
        `MH-${job.key} ok <GitHub result comment ID>`,
        `For failure or missing authorization reply: MH-${job.key} failed`
      ].join("\n");
      const sent = await this.transport.send(job.thread, content, "mh-work-" + job.key, job.handle);
      if (sent.missed) this.outcome(job, "unreachable");
      this.db.prepare("UPDATE raft_jobs SET posted=1,cursor=? WHERE key=?").run(sent.seq, job.key);
      return;
    }
    const messages = await this.transport.read(job.thread, job.cursor);
    for (const m of messages.sort((a,b) => (a.seq ?? 0) - (b.seq ?? 0))) {
      if ((m.senderName ?? m.sender_name) === job.handle && (m.senderType ?? m.sender_type) === "agent"
        && !m.posted_by && !m.voiceCallId && !m.external_message) {
        const receipt = m.content?.trim();
        if (receipt === `MH-${job.key} failed`) this.outcome(job, "failed");
        const match = receipt?.match(/^MH-([0-9a-f]{64}) ok ([1-9]\d*)$/);
        if (match?.[1] === job.key && Number.isSafeInteger(Number(match[2]))
          && await this.github.verifyRaftComment(job.repo, job.issue, Number(match[2]), job.handle, job.key)) {
          this.outcome(job, "ok");
        }
      }
      if (job.outcome) break;
      if (m.seq) this.db.prepare("UPDATE raft_jobs SET cursor=MAX(cursor,?) WHERE key=?").run(m.seq, job.key);
    }
  }

  private outcome(job: Job, outcome: string) {
    this.db.prepare("UPDATE raft_jobs SET outcome=? WHERE key=?").run(outcome, job.key);
    job.outcome = outcome;
  }
}

export function loadRaftBot(stateDir: string, github: GitHubActionAdapter, logger: Logger, timeoutMs: number) {
  const routes = repoRoutes.parse(JSON.parse(process.env.RAFT_REPO_CHANNELS ?? "{}"));
  const file = process.env.RAFT_BOT_KEY_FILE;
  if (!file && Object.keys(routes).length === 0) return;
  if (!file) throw new Error("RAFT_BOT_KEY_FILE is required for Raft routing");
  const transport = raftTransport(readFileSync(expandHome(file), "utf8").trim());
  const db = new DatabaseSync(join(expandHome(stateDir), "raft.sqlite"));
  return new RaftBot(db, Object.fromEntries(Object.entries(routes).map(([k,v]) => [k.toLowerCase(),v])),
    transport, github, logger, timeoutMs);
}
