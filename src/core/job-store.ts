import type { CanonicalEvent } from "../types.js";

export interface CiAutofixCommentRef {
  owner: string;
  repo: string;
  issueNumber: number;
  commentId: number;
  actor: string;
}

export interface JobState {
  traceId: string;
  pending: Set<string>;
  done: Set<string>;
  failed: Set<string>;
  summaries: Map<string, string>;
  event: CanonicalEvent;
  workingReactionId: number | string | null;
  workingReactionActor: string | null;
  ciAutofixComments: CiAutofixCommentRef[];
  createdAt: number;
  deadlineAt: number;
}

const jobs = new Map<string, JobState>();

export function createJob(
  traceId: string,
  agents: string[],
  event: CanonicalEvent,
  workingReactionId: number | string | null,
  workingReactionActor: string | null,
  timeoutSeconds: number,
  ciAutofixComments: CiAutofixCommentRef[] = [],
  graceSeconds = 30
): void {
  jobs.set(traceId, {
    traceId,
    pending: new Set(agents),
    done: new Set(),
    failed: new Set(),
    summaries: new Map(),
    event,
    workingReactionId,
    workingReactionActor,
    ciAutofixComments,
    createdAt: Date.now(),
    deadlineAt: Date.now() + (timeoutSeconds + graceSeconds) * 1000
  });

  sweepOldJobs();
}

export function markAgentDone(traceId: string, agent: string, ok: boolean): JobState | null {
  const job = jobs.get(traceId);
  if (!job) return null;

  if (job.pending.has(agent)) {
    job.pending.delete(agent);
  }

  if (ok) {
    job.done.add(agent);
  } else {
    job.failed.add(agent);
  }

  return job;
}

export function setAgentSummary(traceId: string, agent: string, summary: string): void {
  const job = jobs.get(traceId);
  if (job) job.summaries.set(agent, summary);
}

export function getJob(traceId: string): JobState | null {
  return jobs.get(traceId) ?? null;
}

export function finalizeJob(traceId: string): void {
  jobs.delete(traceId);
}

export function getTimedOutJobs(now = Date.now()): JobState[] {
  const timedOut: JobState[] = [];
  for (const job of jobs.values()) {
    if (job.pending.size > 0 && now >= job.deadlineAt) {
      timedOut.push(job);
    }
  }
  return timedOut;
}

function sweepOldJobs(): void {
  const now = Date.now();
  const ttlMs = 6 * 60 * 60 * 1000;
  for (const [traceId, job] of jobs.entries()) {
    if (now - job.createdAt > ttlMs) {
      jobs.delete(traceId);
    }
  }
}
