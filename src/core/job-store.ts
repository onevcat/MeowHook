import type { CanonicalEvent } from "../types.js";

interface JobState {
  traceId: string;
  pending: Set<string>;
  done: Set<string>;
  failed: Set<string>;
  event: CanonicalEvent;
  workingReactionId: number | null;
  workingReactionActor: string | null;
  createdAt: number;
}

const jobs = new Map<string, JobState>();

export function createJob(
  traceId: string,
  agents: string[],
  event: CanonicalEvent,
  workingReactionId: number | null,
  workingReactionActor: string | null
): void {
  jobs.set(traceId, {
    traceId,
    pending: new Set(agents),
    done: new Set(),
    failed: new Set(),
    event,
    workingReactionId,
    workingReactionActor,
    createdAt: Date.now()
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

export function getJob(traceId: string): JobState | null {
  return jobs.get(traceId) ?? null;
}

export function finalizeJob(traceId: string): void {
  jobs.delete(traceId);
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
