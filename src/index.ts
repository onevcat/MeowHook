import Fastify from "fastify";
import sensible from "@fastify/sensible";
import pino from "pino";
import { loadConfig } from "./config.js";
import { GitHubSourceAdapter } from "./adapters/github-source.js";
import { GitHubActionAdapter } from "./adapters/github-action.js";
import { isDuplicate } from "./core/idempotency.js";
import { checkWhitelist } from "./core/auth.js";
import { dispatchToOpenClaw } from "./core/openclaw-executor.js";
import { notifyEscalation } from "./core/notifier.js";

const config = loadConfig();
const logger = pino({ level: "info" });

const app = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024 });
await app.register(sensible);

const githubSource = new GitHubSourceAdapter(config);
const githubAction = new GitHubActionAdapter(config);

app.get("/healthz", async () => ({ ok: true }));

app.post("/webhooks/github", async (request, reply) => {
  const rawBody = typeof request.body === "string" ? request.body : JSON.stringify(request.body ?? {});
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
  const idemKey = `${event.source.platform}:${event.source.deliveryId}:${event.source.eventType}`;
  if (isDuplicate(idemKey)) {
    logger.info({ traceId: event.traceId, idemKey }, "duplicate delivery ignored");
    return reply.code(200).send({ ok: true, duplicate: true });
  }

  const auth = checkWhitelist(event.actor.login, config.allowedGithubUsers);
  if (!auth.allowed) {
    if (config.denyMode === "reaction") {
      await githubAction.markDenied(event);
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

  if (!event.routing.targetAgents.length || !event.routing.userPrompt) {
    await githubAction.markInvalid(event);
    logger.info({ traceId: event.traceId, actor: event.actor.login }, "invalid request: no target agent or empty prompt");
    return reply.code(200).send({ ok: true, ignored: true });
  }

  await githubAction.markWorking(event);

  const result = await dispatchToOpenClaw(config, event);
  if (!result.accepted) {
    await githubAction.markFailed(event);

    await notifyEscalation(
      config,
      "MeowHook: OpenClaw dispatch failed",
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

  await githubAction.markDone(event);

  logger.info({
    traceId: event.traceId,
    actor: event.actor.login,
    targets: event.routing.targetAgents,
    prompt: event.routing.userPrompt.slice(0, 200)
  }, "request accepted and dispatched");

  return reply.code(200).send({ ok: true, traceId: event.traceId });
});

app.listen({ host: config.host, port: config.port })
  .then(() => logger.info({ host: config.host, port: config.port }, "MeowHook started"))
  .catch((err) => {
    logger.error({ err }, "failed to start");
    process.exit(1);
  });
