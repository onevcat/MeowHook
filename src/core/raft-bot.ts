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
import { RaftRunner } from "./raft-runner.js";
import { expandHome } from "./secrets.js";

const repoName = z.string().regex(/^[\w.-]+\/[\w.-]+$/);
const repoRoutes = z.record(repoName, z.string().regex(/^#[^\s:#]+$/));
const positiveId = z.number().int().positive().safe();
const numbered = z.object({ number: positiveId });
const issueSource = z.object({ issue: numbered });
const reviewSource = z.object({ pull_request: numbered });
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
    private logger: Logger, private timeoutMs: number, readonly inbox?: string) {
    db.exec(`CREATE TABLE IF NOT EXISTS raft_jobs (
      key TEXT PRIMARY KEY, repo TEXT NOT NULL, issue INTEGER NOT NULL, channel TEXT NOT NULL,
      actor TEXT NOT NULL, handle TEXT NOT NULL, event TEXT NOT NULL, deadline INTEGER NOT NULL,
      thread TEXT, posted INTEGER DEFAULT 0, cursor INTEGER DEFAULT 0, reaction INTEGER,
      outcome TEXT, closed INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS raft_members (job TEXT PRIMARY KEY, leader TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS raft_leader ON raft_members(leader);
      CREATE INDEX IF NOT EXISTS raft_active ON raft_jobs(closed);
      CREATE TABLE IF NOT EXISTS raft_threads (root TEXT PRIMARY KEY, target TEXT NOT NULL);`);
  }

  get runner() { return this.inbox ? new RaftRunner(this.transport, this.inbox, this.timeoutMs) : undefined; }

  enqueue(event: CanonicalEvent) {
    const review = event.source.eventType === "pull_request_review_comment.created";
    if ((!review && event.source.eventType !== "issue_comment.created") || event.routing.mode === "argue"
      || !event.routing.targetAgents.length || (!this.inbox && event.routing.targetAgents.length !== 1)) return;
    const target = JSON.parse(event.reply.targetRef);
    const repo = String(target.owner + "/" + target.repo).toLowerCase();
    const key = createHash("sha256").update(repo + (review ? ":review_comment:" : ":issue_comment:") + positiveId.parse(target.commentId)).digest("hex");
    const prior = this.db.prepare("SELECT key FROM raft_jobs WHERE key=?").get(key);
    if (prior) return { duplicate: true, traceId: key };
    const channel = this.routes[repo] ?? this.inbox;
    if (!channel) return;
    const issue = review ? reviewSource.parse(event.raw.payload).pull_request : issueSource.parse(event.raw.payload).issue;
    const agents = [...new Set(event.routing.targetAgents)];
    const deadline = Date.now() + this.timeoutMs;
    this.db.exec("BEGIN");
    try {
      for (const [i, agent] of agents.entries()) {
        const memberKey = i === 0 ? key : createHash("sha256").update(key + "/" + agent).digest("hex");
        const snapshot = { ...event, traceId: memberKey, raw: { headers: {}, payload: null } };
        this.db.prepare(`INSERT INTO raft_jobs(key,repo,issue,channel,actor,handle,event,deadline)
          VALUES (?,?,?,?,?,?,?,?)`).run(memberKey, repo, issue.number, channel, event.actor.login,
          agentToGithubLogin(agent), JSON.stringify(snapshot), deadline);
        if (agents.length > 1) this.db.prepare("INSERT INTO raft_members VALUES (?,?)").run(memberKey, key);
      }
      this.db.exec("COMMIT");
    } catch (err) { this.db.exec("ROLLBACK"); throw err; }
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
    const group = this.db.prepare("SELECT leader FROM raft_members WHERE job=?").get(job.key);
    if (job.outcome) {
      if (group && group.leader !== job.key) return;
      const peers = group ? this.db.prepare(`SELECT outcome FROM raft_jobs j JOIN raft_members m ON j.key=m.job
        WHERE m.leader=?`).all(job.key) : [];
      if (peers.some(peer => !peer.outcome)) return;
      if (job.outcome === "ok" && peers.every(peer => peer.outcome === "ok")) await this.github.markDone(event, job.handle);
      else await this.github.markFailed(event, job.handle);
      if (job.reaction) {
        try { await this.github.clearReaction(event, job.reaction, job.handle); }
        catch (err) { if ((err as {status?: number}).status !== 404) throw err; }
      }
      this.db.prepare("UPDATE raft_jobs SET closed=1 WHERE key=? OR key IN (SELECT job FROM raft_members WHERE leader=?)").run(job.key, job.key);
      return;
    }
    if (job.reaction === null && (!group || group.leader === job.key)) {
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
      const review = event.source.eventType === "pull_request_review_comment.created";
      const sourceLink = review ? `https://github.com/${job.repo}/pull/${job.issue}#discussion_r${target.commentId}`
        : `${issueUrl}#issuecomment-${target.commentId}`;
      const content = [
        `@${job.handle} GitHub request from ${job.actor}: ${sourceLink}`,
        "Process the signed request below within your existing permissions. Use your own GitHub identity.",
        `Request: ${JSON.stringify(prompt)}`,
        "For repair requests, including questions about how to fix a failure, implement and verify the authorized fix or report the specific blocker. Respect requests for diagnosis only.",
        ...(review ? ["Read the linked review comment and post your result in the PR conversation."] : []),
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
  const inbox = z.string().regex(/^#[^\s:#]+$/).optional().parse(process.env.RAFT_INBOX);
  const file = process.env.RAFT_BOT_KEY_FILE;
  if (!file && !inbox && Object.keys(routes).length === 0) return;
  if (!file) throw new Error("RAFT_BOT_KEY_FILE is required for Raft routing");
  const transport = raftTransport(readFileSync(expandHome(file), "utf8").trim());
  const db = new DatabaseSync(join(expandHome(stateDir), "raft.sqlite"));
  return new RaftBot(db, Object.fromEntries(Object.entries(routes).map(([k,v]) => [k.toLowerCase(),v])),
    transport, github, logger, timeoutMs, inbox);
}
