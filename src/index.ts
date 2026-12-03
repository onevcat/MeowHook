import "dotenv/config";
import dotenv from "dotenv";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import rawBody from "fastify-raw-body";
import sensible from "@fastify/sensible";
import pino, { type Logger } from "pino";
import { timingSafeEqual } from "node:crypto";
import { loadConfig } from "./config.js";
import { GitHubSourceAdapter } from "./adapters/github-source.js";
import { LinearSourceAdapter } from "./adapters/linear-source.js";
import { GitHubActionAdapter } from "./adapters/github-action.js";
import { LinearActionAdapter } from "./adapters/linear-action.js";
import { isDuplicate } from "./core/idempotency.js";
import { checkWhitelist } from "./core/auth.js";
import { cancelOpenClawRun, dispatchToOpenClaw, type OpenClawDispatchOptions } from "./core/openclaw-executor.js";
import { notifyEscalation } from "./core/notifier.js";
import { createJob, finalizeJob, getJob, getTimedOutJobs, markAgentCancelled, markAgentDone, setAgentSummary, type CiAutofixCommentRef, type JobState } from "./core/job-store.js";
import { verifyWritebacks, WRITEBACK_CHECK_DELAY_MS } from "./core/writeback-verifier.js";
import { loadRaftBot } from "./core/raft-bot.js";
import { decideRouting } from "./core/routing.js";
import { agentToGithubLogin, buildCiAutofixLifecycleComment, type CiAutofixLifecycleTarget } from "./core/ci-autofix-lifecycle.js";
import { resolveCiAutofixFallbackByHeadSha } from "./core/ci-autofix-fallback.js";
import { z } from "zod";
import { startGithubMentionPolling } from "./core/github-mention-poller.js";
import { getPollingStatus } from "./core/polling-status.js";
import { resolveLogicalAgentIdFromCallback } from "./core/callback-identity.js";
import { runArgueWorkflow } from "./core/argue/workflow.js";
import { settleArgueTaskFromCallback } from "./core/argue/delegate.js";
import { formatLogError } from "./core/error-format.js";
import { applyTerminalHookVerdict } from "./core/terminal-hook-result.js";
import { OpsStore, type OpsJobStatus } from "./core/ops-store.js";
import { cancelOpenClawTask } from "./core/openclaw-control.js";
import { renderOpsDashboard } from "./core/ops-dashboard.js";
import { isOpsAvatarId, readOpsAvatar } from "./core/ops-avatars.js";
import type { CanonicalEvent } from "./types.js";

dotenv.config({
  path: process.env.MEOWHOOK_LAUNCHD_ENV_FILE ?? ".meowhook-launchd.env",
  override: true
});

const config = loadConfig();
const logger = pino({ level: "info" });
const opsStore = new OpsStore(config.opsStateDir);

const app = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024 });
await app.register(rawBody, {
  field: "rawBody",
  global: false,
  encoding: "utf8",
  runFirst: true
});
await app.register(sensible);

const githubSource = new GitHubSourceAdapter(config);
const linearSource = new LinearSourceAdapter(config);
const githubAction = new GitHubActionAdapter(config);
const raftBot = loadRaftBot(config.opsStateDir, githubAction, logger, config.openclawHookTimeoutSeconds * 1000);
const raftRunner = raftBot?.runner;
const linearAction = new LinearActionAdapter(config);
const activeCiAutofixKeys = new Set<string>();
const traceToCiAutofixKey = new Map<string, string>();

const AgentCallbackSchema = z.object({
  traceId: z.string().min(1),
  agent: z.string().min(1),
  logicalAgentId: z.string().min(1).optional(),
  executionAgentId: z.string().min(1).optional(),
  ok: z.boolean(),
  error: z.string().optional(),
  summary: z.string().optional(),
  outputText: z.string().optional(),
  argueTaskId: z.string().min(1).optional(),
  taskKind: z.enum(["round", "report", "action"]).optional(),
  phase: z.enum(["initial", "debate", "final_vote"]).optional(),
  round: z.number().int().min(0).optional(),
});

app.get("/healthz", async () => ({
  ok: true,
  dispatchBackend: raftRunner ? "raft" : raftBot ? "mixed" : "openclaw",
  polling: getPollingStatus()
}));

app.get("/ops", async (request, reply) => {
  if (!requireOpsAuth(request.headers.authorization, reply)) return;
  return reply.type("text/html; charset=utf-8").send(renderOpsDashboard());
});

app.get("/ops/api/state", async (request, reply) => {
  if (!requireOpsAuth(request.headers.authorization, reply)) return;
  return {
    now: new Date().toISOString(),
    polling: getPollingStatus(),
    ...opsStore.getDashboard()
  };
});

app.get("/ops/assets/:avatarId", async (request, reply) => {
  if (!requireOpsAuth(request.headers.authorization, reply)) return;
  const avatarId = String((request.params as { avatarId?: string }).avatarId ?? "");
  if (!isOpsAvatarId(avatarId)) return reply.code(404).send({ ok: false, reason: "avatar_not_found" });
  try {
    return reply.type("image/png").send(await readOpsAvatar(avatarId));
  } catch (error) {
    logger.warn({ avatarId, ...formatLogError(error) }, "ops avatar could not be loaded");
    return reply.code(404).send({ ok: false, reason: "avatar_not_available" });
  }
});

app.post("/ops/api/jobs/:traceId/cancel", async (request, reply) => {
  if (!requireOpsAuth(request.headers.authorization, reply)) return;
  const traceId = String((request.params as { traceId?: string }).traceId ?? "").trim();
  const job = getJob(traceId);
  if (!job) return reply.code(404).send({ ok: false, reason: "job_not_running" });
  if (job.pending.size === 0) return reply.code(409).send({ ok: false, reason: "job_has_no_pending_agents" });

  opsStore.markCancelling(traceId, "ops-dashboard");
  const cancelledAgents: string[] = [];
  const errors: Array<{ agent: string; error: string }> = [];

  for (const agent of [...job.pending]) {
    opsStore.markAgent(traceId, agent, "cancelling");
    try {
      // Prefer the in-process CLI handle; fall back to the Gateway task registry for runs we no longer hold.
      if (raftRunner) throw new Error("Raft does not expose remote run cancellation; contact the assigned agent in its thread.");
      if (!cancelOpenClawRun(traceId, agent)) {
        const sessionKey = job.dispatchTargets.get(agent)?.sessionKey;
        if (!sessionKey) throw new Error("openclaw_run_not_found");
        await cancelOpenClawTask(config, sessionKey);
      }
      markAgentCancelled(traceId, agent);
      opsStore.markAgent(traceId, agent, "cancelled", "Cancelled from Ops dashboard");
      cancelledAgents.push(agent);
    } catch (error) {
      const detail = formatLogError(error).errorString;
      errors.push({ agent, error: detail });
      opsStore.markAgent(traceId, agent, "running");
      opsStore.recordEvent(traceId, agent, "cancel_failed", "ops-dashboard", detail);
    }
  }

  if (job.pending.size === 0) {
    await settleTerminalJob(job, "cancelled");
  }

  return reply.code(errors.length === 0 ? 200 : 207).send({ ok: errors.length === 0, cancelledAgents, errors });
});

app.post("/webhooks/github", { config: { rawBody: true } }, async (request, reply) => {
  const rawBody = ((request as FastifyRequest & { rawBody?: string }).rawBody ?? "");
  if (!rawBody) {
    logger.warn({ ip: request.ip }, "missing raw body");
    return reply.code(400).send({ ok: false, reason: "missing_raw_body" });
  }
  const signature = request.headers["x-hub-signature-256"] as string | undefined;

  const verified = githubSource.verify(rawBody, signature);
  if (!verified) {
    logger.warn({ ip: request.ip }, "signature verification failed");
    return reply.code(401).send({ ok: false });
  }

  if (!githubSource.canHandle(request)) {
    return reply.code(400).send({ ok: false, reason: "unsupported_event" });
  }

  const event = githubSource.parse(request, rawBody);
  if (!isSupportedGithubEvent(event.source.eventType)) {
    logger.info({ traceId: event.traceId, eventType: event.source.eventType }, "unsupported github event action ignored");
    return reply.code(200).send({ ok: true, ignored: true });
  }

  if (!event.routing.targetAgents.length && event.source.eventType === "workflow_run.completed") {
    const fallbackResolution = await resolveCiAutofixFallbackByHeadSha({
      eventType: event.source.eventType,
      payload: event.raw.payload,
      targetAgentLogins: config.targetAgentLogins,
      maxRounds: config.ciAutofixMaxRounds,
      resolveCommitAuthorLogin: (owner, repo, headSha) => githubAction.getCommitAuthorLogin(owner, repo, headSha)
    });

    if (fallbackResolution) {
      event.routing = fallbackResolution.routing;
      event.reply.targetRef = fallbackResolution.replyTargetRef;
      logger.info(
        {
          traceId: event.traceId,
          resolvedAgent: fallbackResolution.resolvedAgentLogin,
          source: fallbackResolution.source
        },
        "resolved ci autofix agent by head_sha fallback"
      );
    }
  }

  if (raftBot && checkWhitelist(event.actor.login, config.allowedGithubUsers).allowed
    && decideRouting(event).action === "dispatch") {
    const queued = raftBot.enqueue(event);
    if (queued) return reply.code(200).send({ ok: true, backend: "raft", ...queued });
  }

  const idemKey = `${event.source.platform}:${event.source.deliveryId}:${event.source.eventType}`;
  if (isDuplicate(idemKey)) {
    logger.info({ traceId: event.traceId, idemKey }, "duplicate delivery ignored");
    return reply.code(200).send({ ok: true, duplicate: true });
  }

  const semanticEventKey = buildSemanticEventKey(event);
  if (semanticEventKey && isDuplicate(`semantic:${semanticEventKey}`)) {
    logger.info({ traceId: event.traceId, semanticEventKey }, "duplicate semantic event ignored");
    return reply.code(200).send({ ok: true, duplicate: true, semantic: true });
  }

  const auth = checkWhitelist(event.actor.login, config.allowedGithubUsers);
  const ciAutofixTarget = parseCiAutofixTarget(event.reply.targetRef);
  const isAgentCiAutofixEvent = Boolean(ciAutofixTarget && event.routing.targetAgents.length > 0);

  if (!auth.allowed && !isAgentCiAutofixEvent) {
    if (config.denyMode === "reaction" && hasCommentTarget(event.reply.targetRef)) {
      await safeReaction(() => githubAction.markDenied(event), logger, event.traceId, "denied");
    }

    logger.info({
      traceId: event.traceId,
      actor: event.actor.login,
      reason: auth.reason,
      mentionedAgents: event.routing.mentionedAgents,
      userPrompt: event.routing.userPrompt.slice(0, 200)
    }, "request denied by whitelist");

    return reply.code(200).send({ ok: true, denied: true });
  }

  const routing = decideRouting(event);
  if (ciAutofixTarget) {
    const ciKey = buildCiAutofixKey(ciAutofixTarget, event.routing.targetAgents[0] ?? "unknown");
    if (activeCiAutofixKeys.has(ciKey)) {
      logger.info({ traceId: event.traceId, ciKey }, "ci autofix skipped because same target is already running");
      return reply.code(200).send({ ok: true, ignored: true, busy: true });
    }
  }
  if (routing.action === "silent_ignore") {
    logger.info({ traceId: event.traceId, actor: event.actor.login, reason: routing.reason }, "silently ignored");
    return reply.code(200).send({ ok: true, ignored: true });
  }
  if (routing.action === "mark_invalid") {
    if (hasCommentTarget(event.reply.targetRef)) {
      await safeReaction(() => githubAction.markInvalid(event), logger, event.traceId, "invalid");
    }
    logger.info({ traceId: event.traceId, actor: event.actor.login, reason: routing.reason }, "marked invalid");
    return reply.code(200).send({ ok: true, ignored: true });
  }

  if (event.routing.mode === "argue") {
    const reactionActor = resolveReactionActor(event);
    const canReact = hasCommentTarget(event.reply.targetRef);
    const workingReactionId = canReact
      ? await safeWorkingReaction(
        () => githubAction.markWorking(event, reactionActor ?? undefined),
        logger,
        event.traceId,
      )
      : null;

    void runArgueWorkflow({ config, event, githubAction, logger, delegate: raftRunner?.argue(event) })
      .then(async ({ summary }) => {
        if (workingReactionId) {
          await safeReaction(
            () => githubAction.clearReaction(event, workingReactionId, reactionActor ?? undefined),
            logger,
            event.traceId,
            "clear-working",
          );
        }

        if (canReact) {
          await safeReaction(() => githubAction.markDone(event, reactionActor ?? undefined), logger, event.traceId, "done");
        }

        logger.info(
          {
            traceId: event.traceId,
            actor: event.actor.login,
            targets: event.routing.targetAgents,
            summary: summary.slice(0, 200),
          },
          "argue workflow completed",
        );
      })
      .catch(async (error) => {
        if (workingReactionId) {
          await safeReaction(
            () => githubAction.clearReaction(event, workingReactionId, reactionActor ?? undefined),
            logger,
            event.traceId,
            "clear-working",
          );
        }
        if (canReact) {
          await safeReaction(() => githubAction.markFailed(event, reactionActor ?? undefined), logger, event.traceId, "failed");
        }

        await notifyEscalation(
          config,
          "MeowHook: argue workflow failed",
          JSON.stringify({ traceId: event.traceId, error: String(error) }, null, 2),
        );

        logger.error({ traceId: event.traceId, ...formatLogError(error) }, "argue workflow failed");
      });

    logger.info(
      {
        traceId: event.traceId,
        actor: event.actor.login,
        targets: event.routing.targetAgents,
        prompt: event.routing.userPrompt.slice(0, 200),
      },
      "argue workflow accepted and started",
    );

    return reply.code(200).send({ ok: true, traceId: event.traceId, mode: "argue" });
  }

  const reactionActor = resolveReactionActor(event);
  const canReact = hasCommentTarget(event.reply.targetRef);
  const workingReactionId = canReact
    ? await safeWorkingReaction(
      () => githubAction.markWorking(event, reactionActor ?? undefined),
      logger,
      event.traceId
    )
    : null;

  const result = await dispatchEvent(event);
  if (!result.accepted) {
    if (workingReactionId) {
      await safeReaction(
        () => githubAction.clearReaction(event, workingReactionId, reactionActor ?? undefined),
        logger,
        event.traceId,
        "clear-working"
      );
    }
    if (canReact) {
      await safeReaction(() => githubAction.markFailed(event, reactionActor ?? undefined), logger, event.traceId, "failed");
    }

    await notifyEscalation(
      config,
      "MeowHook: agent dispatch failed",
      JSON.stringify({ traceId: event.traceId, errors: result.errors }, null, 2)
    );

    logger.error({ traceId: event.traceId, errors: result.errors }, "all agent dispatches failed");
    return reply.code(500).send({ ok: false });
  }

  if (result.errors.length > 0) {
    await notifyEscalation(
      config,
      "MeowHook: partial dispatch failure",
      JSON.stringify({ traceId: event.traceId, errors: result.errors }, null, 2)
    );
  }

  const ciAutofixComments = ciAutofixTarget
    ? await safeCreateCiAutofixComments(event, ciAutofixTarget)
    : [];

  createJob(
    event.traceId,
    result.succeededAgents,
    event,
    workingReactionId,
    reactionActor,
    config.openclawHookTimeoutSeconds,
    ciAutofixComments,
    30,
    result.succeededTargets
  );
  const createdJob = getJob(event.traceId);
  if (createdJob) opsStore.recordJob(event, result.succeededTargets, createdJob.deadlineAt);

  if (ciAutofixTarget) {
    const ciKey = buildCiAutofixKey(ciAutofixTarget, event.routing.targetAgents[0] ?? "unknown");
    activeCiAutofixKeys.add(ciKey);
    traceToCiAutofixKey.set(event.traceId, ciKey);
  }

  logger.info({
    traceId: event.traceId,
    actor: event.actor.login,
    targets: event.routing.targetAgents,
    runningAgents: result.succeededAgents,
    prompt: event.routing.userPrompt.slice(0, 200)
  }, "request accepted and dispatched; waiting agent callbacks");

  return reply.code(200).send({ ok: true, traceId: event.traceId });
});

app.post("/webhooks/linear", { config: { rawBody: true } }, async (request, reply) => {
  if (!config.linearWebhookSecret) {
    logger.warn({ traceId: "n/a" }, "linear webhook received but LINEAR_WEBHOOK_SECRET is not configured");
    return reply.code(503).send({ ok: false, reason: "linear_webhook_secret_not_configured" });
  }

  const rawBody = ((request as FastifyRequest & { rawBody?: string }).rawBody ?? "");
  if (!rawBody) {
    logger.warn({ ip: request.ip }, "missing raw body");
    return reply.code(400).send({ ok: false, reason: "missing_raw_body" });
  }

  const signature = request.headers["linear-signature"] as string | undefined;
  const verified = linearSource.verify(rawBody, signature);
  if (!verified) {
    logger.warn({ ip: request.ip }, "linear signature verification failed");
    return reply.code(401).send({ ok: false });
  }

  if (!linearSource.canHandle(request)) {
    return reply.code(400).send({ ok: false, reason: "unsupported_event" });
  }

  const event = linearSource.parse(request, rawBody);
  if (!isSupportedLinearEvent(event.source.eventType)) {
    logger.info({ traceId: event.traceId, eventType: event.source.eventType }, "unsupported linear event action ignored");
    return reply.code(200).send({ ok: true, ignored: true });
  }

  const idemKey = `${event.source.platform}:${event.source.deliveryId}:${event.source.eventType}`;
  if (isDuplicate(idemKey)) {
    logger.info({ traceId: event.traceId, idemKey }, "duplicate delivery ignored");
    return reply.code(200).send({ ok: true, duplicate: true });
  }

  const semanticEventKey = buildSemanticEventKey(event);
  if (semanticEventKey && isDuplicate(`semantic:${semanticEventKey}`)) {
    logger.info({ traceId: event.traceId, semanticEventKey }, "duplicate semantic event ignored");
    return reply.code(200).send({ ok: true, duplicate: true, semantic: true });
  }

  const auth = checkWhitelist(event.actor.login, config.allowedLinearUsers);
  if (!auth.allowed) {
    logger.info({
      traceId: event.traceId,
      actor: event.actor.login,
      reason: auth.reason,
      mentionedAgents: event.routing.mentionedAgents,
      userPrompt: event.routing.userPrompt.slice(0, 200)
    }, "linear request denied by whitelist");

    return reply.code(200).send({ ok: true, denied: true });
  }

  const routing = decideRouting(event);
  if (routing.action === "silent_ignore") {
    logger.info({ traceId: event.traceId, actor: event.actor.login, reason: routing.reason }, "silently ignored");
    return reply.code(200).send({ ok: true, ignored: true });
  }
  if (routing.action === "mark_invalid") {
    logger.info({ traceId: event.traceId, actor: event.actor.login, reason: routing.reason }, "marked invalid");
    return reply.code(200).send({ ok: true, ignored: true });
  }

  const result = await dispatchEvent(event);
  if (!result.accepted) {
    await notifyEscalation(
      config,
      "MeowHook: agent dispatch failed (Linear)",
      JSON.stringify({ traceId: event.traceId, errors: result.errors }, null, 2)
    );

    logger.error({ traceId: event.traceId, errors: result.errors }, "all linear agent dispatches failed");
    return reply.code(500).send({ ok: false });
  }

  if (result.errors.length > 0) {
    await notifyEscalation(
      config,
      "MeowHook: partial dispatch failure (Linear)",
      JSON.stringify({ traceId: event.traceId, errors: result.errors }, null, 2)
    );
  }

  const linearWorkingReactionId = await safeLinearWorkingReaction(
    () => linearAction.markWorking(event),
    logger,
    event.traceId
  );

  createJob(
    event.traceId,
    result.succeededAgents,
    event,
    linearWorkingReactionId,
    null,
    config.openclawHookTimeoutSeconds,
    [],
    30,
    result.succeededTargets
  );
  const createdJob = getJob(event.traceId);
  if (createdJob) opsStore.recordJob(event, result.succeededTargets, createdJob.deadlineAt);

  logger.info({
    traceId: event.traceId,
    actor: event.actor.login,
    targets: event.routing.targetAgents,
    runningAgents: result.succeededAgents,
    prompt: event.routing.userPrompt.slice(0, 200)
  }, "linear request accepted and dispatched; waiting agent callbacks");

  return reply.code(200).send({ ok: true, traceId: event.traceId });
});

app.post("/callbacks/agent-status", async (request, reply) => {
  const token = request.headers["x-meowhook-callback-token"];
  if (token !== config.agentCallbackToken) {
    logger.warn({ ip: request.ip }, "invalid callback token");
    return reply.code(401).send({ ok: false });
  }

  const parsed = AgentCallbackSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ ok: false, reason: "invalid_body" });
  }

  const payload = raftRunner ? parsed.data : applyTerminalHookVerdict(parsed.data);

  if (settleArgueTaskFromCallback(payload)) {
    return reply.code(200).send({ ok: true, argue: true });
  }

  const logicalAgentId = resolveLogicalAgentIdFromCallback(payload);
  const wasPending = getJob(payload.traceId)?.pending.has(logicalAgentId) ?? false;
  const job = markAgentDone(payload.traceId, logicalAgentId, payload.ok);
  if (payload.summary && wasPending) {
    setAgentSummary(payload.traceId, logicalAgentId, payload.summary);
  }
  if (!job) {
    logger.warn({ traceId: payload.traceId, agent: payload.agent, logicalAgentId }, "callback for unknown job");
    return reply.code(200).send({ ok: true, ignored: true });
  }

  if (!wasPending) {
    logger.info({ traceId: payload.traceId, agent: logicalAgentId }, "late callback ignored");
    return reply.code(200).send({ ok: true, ignored: true });
  }

  opsStore.markAgent(payload.traceId, logicalAgentId, payload.ok ? "done" : "failed", payload.summary);

  logger.info({
    traceId: payload.traceId,
    agent: logicalAgentId,
    executionAgentId: payload.executionAgentId ?? payload.agent,
    ok: payload.ok,
    pending: [...job.pending],
    failed: [...job.failed]
  }, "agent callback received");

  if (!payload.ok) {
    await notifyEscalation(
      config,
      "MeowHook: agent reported failure",
      JSON.stringify(
        {
          traceId: payload.traceId,
          agent: logicalAgentId,
          executionAgentId: payload.executionAgentId ?? payload.agent,
          error: payload.error ?? "unknown_error"
        },
        null,
        2
      )
    );
  }

  if (job.pending.size === 0) {
    const status: OpsJobStatus = job.failed.size > 0
      ? "failed"
      : job.cancelled.size > 0
        ? "cancelled"
        : "succeeded";
    await settleTerminalJob(job, status);
  }

  return reply.code(200).send({ ok: true });
});

const watchdog = setInterval(() => {
  void handleTimedOutJobs();
}, 15_000);

watchdog.unref();

app.listen({ host: config.host, port: config.port })
  .then(() => {
    logger.info({ host: config.host, port: config.port }, "MeowHook started");
    if (raftBot) {
      const poll = () => void raftBot.tick().catch(err => logger.error({ err }, "Raft worker failed"));
      poll();
      setInterval(poll, 5_000).unref();
    }
    startGithubMentionPolling(config, logger);
  })
  .catch((err) => {
    logger.error({ err }, "failed to start");
    process.exit(1);
  });

function isSupportedGithubEvent(eventType: string): boolean {
  return eventType === "issue_comment.created"
    || eventType === "pull_request_review_comment.created"
    || eventType === "workflow_run.completed";
}

function isSupportedLinearEvent(eventType: string): boolean {
  return eventType === "comment.create"
    || eventType === "issue.create"
    || eventType === "issue.update";
}

function requireOpsAuth(authorization: string | undefined, reply: FastifyReply): boolean {
  const expectedPassword = config.opsDashboardPassword;
  if (!expectedPassword) {
    reply.code(404).send({ ok: false, reason: "ops_dashboard_not_configured" });
    return false;
  }

  const encoded = authorization?.startsWith("Basic ") ? authorization.slice(6) : undefined;
  let password: string | undefined;
  try {
    const decoded = encoded ? Buffer.from(encoded, "base64").toString("utf8") : "";
    const separator = decoded.indexOf(":");
    password = separator >= 0 ? decoded.slice(separator + 1) : undefined;
  } catch {
    password = undefined;
  }

  const provided = Buffer.from(password ?? "", "utf8");
  const expected = Buffer.from(expectedPassword, "utf8");
  const allowed = provided.length === expected.length && timingSafeEqual(provided, expected);
  if (allowed) return true;

  reply.header("WWW-Authenticate", 'Basic realm="MeowHook Ops", charset="UTF-8"');
  reply.code(401).send({ ok: false, reason: "ops_auth_required" });
  return false;
}

// A lost callback used to surface only as a watchdog timeout an hour later; make it loud immediately.
const openClawDispatchOptions: OpenClawDispatchOptions = {
  onCallbackDeliveryFailed: ({ traceId, logicalAgentId, detail }) => {
    logger.error({ traceId, agent: logicalAgentId, detail }, "agent callback delivery failed; watchdog will settle the job");
    void notifyEscalation(
      config,
      "MeowHook: agent callback delivery failed",
      JSON.stringify({ traceId, agent: logicalAgentId, detail }, null, 2)
    ).catch((error) => {
      logger.warn({ traceId, ...formatLogError(error) }, "escalation for callback delivery failure failed");
    });
  }
};

async function dispatchEvent(event: CanonicalEvent) {
  if (!raftRunner) return dispatchToOpenClaw(config, event, openClawDispatchOptions);
  return raftRunner.dispatch(event, async (agent, result) => {
    // The receipt can arrive before provider reaction/status calls finish creating the job.
    while (!getJob(event.traceId) && Date.now() < Date.parse(event.receivedAt) + config.openclawHookTimeoutSeconds * 1000) {
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    const response = await app.inject({
      method: "POST", url: "/callbacks/agent-status",
      headers: { "x-meowhook-callback-token": config.agentCallbackToken },
      payload: { traceId: event.traceId, agent, ok: result.ok, summary: result.output, error: result.ok ? undefined : result.output }
    });
    if (response.statusCode !== 200) throw new Error("Raft completion callback failed: " + response.statusCode);
  });
}

function resolveReactionActor(event: { routing: { targetAgents: string[]; mentionedAgents: string[] } }): string | null {
  const firstTarget = event.routing.targetAgents[0];
  if (!firstTarget) return null;
  return agentToGithubLogin(firstTarget);
}

async function settleTerminalJob(
  job: JobState,
  status: Exclude<OpsJobStatus, "running" | "cancelling">
): Promise<void> {
  const isGithub = job.event.source.platform === "github";
  const isLinear = job.event.source.platform === "linear";

  if (isGithub && typeof job.workingReactionId === "number") {
    await safeReaction(
      () => githubAction.clearReaction(job.event, job.workingReactionId as number, job.workingReactionActor ?? undefined),
      logger,
      job.traceId,
      "clear-working"
    );
  }

  if (isLinear && typeof job.workingReactionId === "string") {
    const workingReactionId = job.workingReactionId;
    await safeLinearReaction(
      () => linearAction.clearReaction(job.event, workingReactionId),
      logger,
      job.traceId,
      "clear-working"
    );
  }

  if (status !== "cancelled" && isGithub && hasCommentTarget(job.event.reply.targetRef)) {
    await safeReaction(
      () => status === "succeeded"
        ? githubAction.markDone(job.event, job.workingReactionActor ?? undefined)
        : githubAction.markFailed(job.event, job.workingReactionActor ?? undefined),
      logger,
      job.traceId,
      status === "succeeded" ? "done" : "failed"
    );
  }

  if (status !== "cancelled" && isLinear) {
    await safeLinearReaction(
      () => status === "succeeded" ? linearAction.markDone(job.event) : linearAction.markFailed(job.event),
      logger,
      job.traceId,
      status === "succeeded" ? "done" : "failed"
    );
  }

  const ciStatus = status === "succeeded" ? "succeeded" : status === "timed_out" ? "timed_out" : "failed";
  const ciSummary = status === "cancelled" ? "Cancelled from Ops dashboard" : summarizeCiAutofixJob(job);
  await safeUpdateCiAutofixComments(job, ciStatus, ciSummary);

  const doneAgents = [...job.done];
  const summaries = new Map(job.summaries);
  const createdAt = job.createdAt;
  const event = job.event;
  opsStore.finishJob(job.traceId, status);
  releaseCiAutofixLock(job.traceId);
  finalizeJob(job.traceId);

  if (status !== "cancelled" && doneAgents.length > 0) {
    setTimeout(() => {
      verifyWritebacks({
        traceId: job.traceId,
        event,
        doneAgents,
        summaries,
        createdAt,
        githubAction,
        logger
      }).catch((err) => {
        logger.error({ traceId: job.traceId, err }, "writeback verification failed");
      });
    }, WRITEBACK_CHECK_DELAY_MS);
  }
}

async function handleTimedOutJobs(): Promise<void> {
  const timedOut = getTimedOutJobs();
  for (const job of timedOut) {
    logger.error(
      {
        traceId: job.traceId,
        pending: [...job.pending],
        done: [...job.done],
        failed: [...job.failed],
        deadlineAt: new Date(job.deadlineAt).toISOString()
      },
      "job timed out waiting for agent callbacks"
    );

    await notifyEscalation(
      config,
      "MeowHook: callback timeout watchdog",
      JSON.stringify(
        {
          traceId: job.traceId,
          pendingAgents: [...job.pending],
          doneAgents: [...job.done],
          failedAgents: [...job.failed],
          deadlineAt: new Date(job.deadlineAt).toISOString()
        },
        null,
        2
      )
    );

    for (const agent of job.pending) {
      opsStore.markAgent(job.traceId, agent, "timed_out", "Callback timed out");
    }
    await settleTerminalJob(job, "timed_out");
  }
}

function buildSemanticEventKey(event: {
  source: { platform: string; eventType: string };
  actor: { login: string };
  routing: { userPrompt: string };
  reply: { targetRef: string };
}): string | null {
  try {
    const target = JSON.parse(event.reply.targetRef) as {
      owner?: string;
      repo?: string;
      commentId?: number | string;
      workflowRunId?: number;
      ciAutofix?: boolean;
      platform?: string;
      issueId?: string;
      issueIdentifier?: string;
      commentIdStr?: string;
      commentIdText?: string;
      comment_id?: string;
      comment?: { id?: string };
    };

    if (target.platform === "linear") {
      const issueRef = target.issueIdentifier ?? target.issueId;
      if (!issueRef) return null;
      const linearCommentId =
        (typeof target.commentId === "string" ? target.commentId : undefined)
        ?? target.commentIdStr
        ?? target.commentIdText
        ?? target.comment_id
        ?? target.comment?.id;

      return [
        event.source.platform,
        event.source.eventType,
        issueRef,
        String(linearCommentId ?? "no-comment"),
        event.actor.login.toLowerCase(),
        event.routing.userPrompt.trim().toLowerCase(),
      ].join(":");
    }

    if (!target.owner || !target.repo) return null;

    if (target.ciAutofix && typeof target.workflowRunId === "number") {
      return [
        event.source.platform,
        event.source.eventType,
        target.owner,
        target.repo,
        `run-${target.workflowRunId}`
      ].join(":");
    }

    if (typeof target.commentId !== "number") return null;
    return [
      event.source.platform,
      event.source.eventType,
      target.owner,
      target.repo,
      String(target.commentId),
      event.actor.login.toLowerCase(),
      event.routing.userPrompt.trim().toLowerCase()
    ].join(":");
  } catch {
    return null;
  }
}

function hasCommentTarget(targetRef: string): boolean {
  try {
    const parsed = JSON.parse(targetRef) as { commentId?: number };
    return typeof parsed.commentId === "number" && parsed.commentId > 0;
  } catch {
    return false;
  }
}

function parseCiAutofixTarget(targetRef: string): (CiAutofixLifecycleTarget & {
  ciAutofix: true;
  maxRounds: number;
}) | null {
  try {
    const parsed = JSON.parse(targetRef) as {
      owner?: string;
      repo?: string;
      workflowRunId?: number;
      workflowUrl?: string;
      headBranch?: string;
      headSha?: string;
      pullRequestNumbers?: number[];
      maxRounds?: number;
      ciAutofix?: boolean;
    };
    if (!parsed.ciAutofix) return null;
    if (!parsed.owner || !parsed.repo || typeof parsed.workflowRunId !== "number") return null;
    return {
      owner: parsed.owner,
      repo: parsed.repo,
      workflowRunId: parsed.workflowRunId,
      workflowUrl: parsed.workflowUrl ?? "",
      headBranch: parsed.headBranch ?? "",
      headSha: parsed.headSha ?? "",
      pullRequestNumbers: Array.isArray(parsed.pullRequestNumbers)
        ? parsed.pullRequestNumbers.filter((n): n is number => typeof n === "number")
        : [],
      maxRounds: typeof parsed.maxRounds === "number" && parsed.maxRounds > 0 ? parsed.maxRounds : 3,
      ciAutofix: true
    };
  } catch {
    return null;
  }
}

function buildCiAutofixKey(
  target: { owner: string; repo: string; workflowRunId: number; headBranch: string },
  agentId: string
): string {
  return `${target.owner}/${target.repo}:${target.headBranch}:${agentId}`;
}

function releaseCiAutofixLock(traceId: string): void {
  const key = traceToCiAutofixKey.get(traceId);
  if (!key) return;
  activeCiAutofixKeys.delete(key);
  traceToCiAutofixKey.delete(traceId);
}

async function safeReaction(
  run: () => Promise<void>,
  logger: Logger,
  traceId: string,
  phase: "working" | "done" | "failed" | "invalid" | "denied" | "clear-working"
): Promise<void> {
  try {
    await run();
  } catch (error) {
    logger.warn({ traceId, phase, error }, "reaction update failed; continuing");
  }
}

async function safeWorkingReaction(
  run: () => Promise<number | null>,
  logger: Logger,
  traceId: string
): Promise<number | null> {
  try {
    return await run();
  } catch (error) {
    logger.warn({ traceId, phase: "working", error }, "reaction update failed; continuing");
    return null;
  }
}

async function safeLinearReaction(
  run: () => Promise<void>,
  logger: Logger,
  traceId: string,
  phase: "working" | "done" | "failed" | "clear-working",
): Promise<void> {
  try {
    await run();
  } catch (error) {
    logger.warn({ traceId, phase, error }, "linear reaction update failed; continuing");
  }
}

async function safeLinearWorkingReaction(
  run: () => Promise<string | null>,
  logger: Logger,
  traceId: string,
): Promise<string | null> {
  try {
    return await run();
  } catch (error) {
    logger.warn({ traceId, phase: "working", error }, "linear reaction update failed; continuing");
    return null;
  }
}

async function safeCreateCiAutofixComments(
  event: CanonicalEvent,
  target: CiAutofixLifecycleTarget
): Promise<CiAutofixCommentRef[]> {
  if (target.pullRequestNumbers.length === 0) return [];

  const actor = resolveReactionActor({ routing: { targetAgents: event.routing.targetAgents, mentionedAgents: [] } });
  const agent = event.routing.targetAgents[0] ?? event.actor.login;
  const body = buildCiAutofixLifecycleComment({
    traceId: event.traceId,
    agent,
    target,
    status: "started"
  });

  const refs: CiAutofixCommentRef[] = [];
  for (const issueNumber of [...new Set(target.pullRequestNumbers)]) {
    try {
      const commentId = await githubAction.createIssueComment(
        target.owner,
        target.repo,
        issueNumber,
        body,
        actor ?? undefined
      );
      if (!commentId) continue;
      refs.push({
        owner: target.owner,
        repo: target.repo,
        issueNumber,
        commentId,
        actor: actor ?? agentToGithubLogin(agent)
      });
    } catch (error) {
      logger.warn(
        { traceId: event.traceId, issueNumber, error },
        "ci autofix lifecycle comment create failed; continuing"
      );
    }
  }

  return refs;
}

async function safeUpdateCiAutofixComments(
  job: JobState,
  status: "succeeded" | "failed" | "timed_out",
  summary?: string
): Promise<void> {
  if (job.ciAutofixComments.length === 0) return;

  const target = parseCiAutofixTarget(job.event.reply.targetRef);
  if (!target) return;

  const agent = job.event.routing.targetAgents[0] ?? job.event.actor.login;
  const body = buildCiAutofixLifecycleComment({
    traceId: job.traceId,
    agent,
    target,
    status,
    summary
  });

  for (const ref of job.ciAutofixComments) {
    try {
      await githubAction.updateIssueComment(
        ref.owner,
        ref.repo,
        ref.commentId,
        body,
        ref.actor
      );
    } catch (error) {
      logger.warn(
        { traceId: job.traceId, issueNumber: ref.issueNumber, commentId: ref.commentId, error },
        "ci autofix lifecycle comment update failed; continuing"
      );
    }
  }
}

function summarizeCiAutofixJob(job: JobState): string | undefined {
  if (job.summaries.size > 0) {
    const parts = [...job.summaries.entries()].map(([agent, summary]) => {
      const compact = summary.replace(/\s+/g, " ").trim();
      if (job.summaries.size === 1) return compact;
      return `${agentToGithubLogin(agent)}: ${compact}`;
    });
    return parts.join(" | ");
  }

  if (job.pending.size > 0) {
    return `Timed out waiting for callback from: ${[...job.pending].map(agentToGithubLogin).join(", ")}`;
  }

  if (job.failed.size > 0) {
    return `Agent reported failure: ${[...job.failed].map(agentToGithubLogin).join(", ")}`;
  }

  if (job.done.size > 0) {
    return `Task completed and callback received from: ${[...job.done].map(agentToGithubLogin).join(", ")}`;
  }

  return undefined;
}
