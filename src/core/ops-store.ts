import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CanonicalEvent } from "../types.js";
import { expandHome } from "./secrets.js";

export type OpsAgentStatus = "running" | "done" | "failed" | "cancelling" | "cancelled" | "timed_out";
export type OpsJobStatus = "running" | "cancelling" | "succeeded" | "failed" | "cancelled" | "timed_out";

export interface OpsDispatchTarget {
  logicalAgentId: string;
  executionAgentId: string;
  sessionKey?: string;
}

export interface OpsAgentView {
  logicalAgentId: string;
  executionAgentId: string;
  sessionKey?: string;
  status: OpsAgentStatus;
  summary?: string;
  updatedAt: string;
}

export interface OpsJobView {
  traceId: string;
  status: OpsJobStatus;
  sourcePlatform: string;
  eventType: string;
  actor: string;
  prompt: string;
  targetRef: string;
  createdAt: string;
  updatedAt: string;
  deadlineAt: string;
  cancelRequestedBy?: string;
  agents: OpsAgentView[];
}

type DbRow = Record<string, unknown>;

export class OpsStore {
  private readonly db: DatabaseSync;

  constructor(stateDir: string) {
    const resolvedDir = expandHome(stateDir);
    mkdirSync(resolvedDir, { recursive: true });
    this.db = new DatabaseSync(join(resolvedDir, "ops.sqlite"));
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ops_jobs (
        trace_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        source_platform TEXT NOT NULL,
        event_type TEXT NOT NULL,
        actor TEXT NOT NULL,
        prompt TEXT NOT NULL,
        target_ref TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deadline_at TEXT NOT NULL,
        cancel_requested_by TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ops_job_agents (
        trace_id TEXT NOT NULL,
        logical_agent_id TEXT NOT NULL,
        execution_agent_id TEXT NOT NULL,
        session_key TEXT,
        status TEXT NOT NULL,
        summary TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (trace_id, logical_agent_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ops_events (
        id INTEGER PRIMARY KEY,
        trace_id TEXT NOT NULL,
        agent_id TEXT,
        kind TEXT NOT NULL,
        actor TEXT,
        detail TEXT,
        occurred_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS ops_events_trace_idx ON ops_events(trace_id, id DESC);
    `);
  }

  recordJob(event: CanonicalEvent, targets: OpsDispatchTarget[], deadlineAt: number): void {
    const now = new Date().toISOString();
    const deadline = new Date(deadlineAt).toISOString();
    this.db.prepare(`
      INSERT INTO ops_jobs (
        trace_id, status, source_platform, event_type, actor, prompt, target_ref, created_at, updated_at, deadline_at
      ) VALUES (?, 'running', ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(trace_id) DO NOTHING
    `).run(
      event.traceId,
      event.source.platform,
      event.source.eventType,
      event.actor.login,
      event.routing.userPrompt.slice(0, 1_000),
      event.reply.targetRef,
      now,
      now,
      deadline
    );

    const insertAgent = this.db.prepare(`
      INSERT INTO ops_job_agents (
        trace_id, logical_agent_id, execution_agent_id, session_key, status, updated_at
      ) VALUES (?, ?, ?, ?, 'running', ?)
      ON CONFLICT(trace_id, logical_agent_id) DO NOTHING
    `);
    for (const target of targets) {
      insertAgent.run(event.traceId, target.logicalAgentId, target.executionAgentId, target.sessionKey ?? null, now);
    }
    this.recordEvent(event.traceId, null, "dispatched", null, `${targets.length} agent(s) accepted by OpenClaw`);
  }

  markAgent(traceId: string, agentId: string, status: OpsAgentStatus, summary?: string): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      UPDATE ops_job_agents SET status = ?, summary = COALESCE(?, summary), updated_at = ?
      WHERE trace_id = ? AND logical_agent_id = ?
    `).run(status, summary?.slice(0, 2_000) ?? null, now, traceId, agentId);
    this.db.prepare("UPDATE ops_jobs SET updated_at = ? WHERE trace_id = ?").run(now, traceId);
    this.recordEvent(traceId, agentId, status, null, summary);
  }

  markCancelling(traceId: string, actor: string): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      UPDATE ops_jobs SET status = 'cancelling', cancel_requested_by = ?, updated_at = ? WHERE trace_id = ?
    `).run(actor, now, traceId);
    this.recordEvent(traceId, null, "cancel_requested", actor, "Dashboard cancellation requested");
  }

  finishJob(traceId: string, status: Exclude<OpsJobStatus, "running" | "cancelling">): void {
    const now = new Date().toISOString();
    this.db.prepare("UPDATE ops_jobs SET status = ?, updated_at = ? WHERE trace_id = ?").run(status, now, traceId);
    this.recordEvent(traceId, null, status, null, undefined);
  }

  recordEvent(traceId: string, agentId: string | null, kind: string, actor: string | null, detail?: string): void {
    this.db.prepare(`
      INSERT INTO ops_events (trace_id, agent_id, kind, actor, detail, occurred_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(traceId, agentId, kind, actor, detail?.slice(0, 2_000) ?? null, new Date().toISOString());
  }

  getDashboard(): { activeJobs: OpsJobView[]; recentJobs: OpsJobView[] } {
    return {
      activeJobs: this.readJobs("status IN ('running', 'cancelling')", 50),
      recentJobs: this.readJobs("status NOT IN ('running', 'cancelling')", 60)
    };
  }

  private readJobs(where: string, limit: number): OpsJobView[] {
    const jobRows = this.db.prepare(`
      SELECT trace_id, status, source_platform, event_type, actor, prompt, target_ref,
             created_at, updated_at, deadline_at, cancel_requested_by
      FROM ops_jobs WHERE ${where} ORDER BY updated_at DESC LIMIT ?
    `).all(limit) as unknown as DbRow[];
    if (jobRows.length === 0) return [];

    const readAgents = this.db.prepare(`
      SELECT logical_agent_id, execution_agent_id, session_key, status, summary, updated_at
      FROM ops_job_agents WHERE trace_id = ? ORDER BY logical_agent_id
    `);
    return jobRows.map((row) => ({
      traceId: String(row.trace_id),
      status: row.status as OpsJobStatus,
      sourcePlatform: String(row.source_platform),
      eventType: String(row.event_type),
      actor: String(row.actor),
      prompt: String(row.prompt),
      targetRef: String(row.target_ref),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      deadlineAt: String(row.deadline_at),
      cancelRequestedBy: row.cancel_requested_by ? String(row.cancel_requested_by) : undefined,
      agents: (readAgents.all(String(row.trace_id)) as unknown as DbRow[]).map((agent) => ({
        logicalAgentId: String(agent.logical_agent_id),
        executionAgentId: String(agent.execution_agent_id),
        sessionKey: agent.session_key ? String(agent.session_key) : undefined,
        status: agent.status as OpsAgentStatus,
        summary: agent.summary ? String(agent.summary) : undefined,
        updatedAt: String(agent.updated_at)
      }))
    }));
  }
}
