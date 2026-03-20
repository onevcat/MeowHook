import crypto from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { AppConfig } from "../config.js";
import type { CanonicalEvent } from "../types.js";
import { buildPrompt, parseMentions } from "../core/mentions.js";

interface GitHubSender {
  login: string;
  id?: number;
  type?: string;
}

interface GitHubPayload {
  action?: string;
  sender: GitHubSender;
  repository?: { full_name?: string; owner?: { login?: string }; name?: string };
  issue?: { number?: number };
  pull_request?: { number?: number };
  comment?: { id?: number; body?: string };
}

export class GitHubSourceAdapter {
  constructor(private readonly config: AppConfig) {}

  canHandle(request: FastifyRequest): boolean {
    return Boolean(request.headers["x-github-event"]);
  }

  verify(bodyRaw: string, signatureHeader?: string): boolean {
    if (!signatureHeader) return false;

    const expected = `sha256=${crypto
      .createHmac("sha256", this.config.githubWebhookSecret)
      .update(bodyRaw)
      .digest("hex")}`;

    try {
      return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signatureHeader));
    } catch {
      return false;
    }
  }

  parse(request: FastifyRequest, bodyRaw: string): CanonicalEvent {
    const payload = request.body as GitHubPayload;
    const event = String(request.headers["x-github-event"] ?? "unknown");
    const action = payload.action ?? "unknown";
    const sourceEvent = `${event}.${action}`;

    const deliveryId = String(request.headers["x-github-delivery"] ?? "");

    const body = payload.comment?.body ?? "";
    const mentionedAgents = parseMentions(body);
    const targetAgents = [...new Set(
      mentionedAgents
        .filter((x) => this.config.targetAgentLogins.map((s) => s.toLowerCase()).includes(x.toLowerCase()))
        .map((x) => resolveAgentId(x))
    )];
    const userPrompt = buildPrompt(body, mentionedAgents);

    const owner = payload.repository?.owner?.login ?? payload.repository?.full_name?.split("/")[0] ?? "";
    const repo = payload.repository?.name ?? payload.repository?.full_name?.split("/")[1] ?? "";
    const commentId = payload.comment?.id ?? 0;

    return {
      traceId: `mh_${Date.now()}_${deliveryId.slice(0, 8)}`,
      receivedAt: new Date().toISOString(),
      source: {
        platform: "github",
        eventType: sourceEvent,
        deliveryId,
        signatureValid: true
      },
      actor: {
        login: payload.sender.login,
        id: payload.sender.id ? String(payload.sender.id) : undefined,
        type: payload.sender.type
      },
      routing: {
        mentionedAgents,
        targetAgents,
        dispatch: this.config.defaultDispatch,
        userPrompt
      },
      reply: {
        platform: "github",
        targetRef: JSON.stringify({ owner, repo, commentId })
      },
      raw: {
        headers: normalizeHeaders(request.headers),
        payload
      }
    };
  }
}

function normalizeHeaders(headers: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (Array.isArray(v)) out[k] = v.join(",");
    else if (typeof v === "string") out[k] = v;
    else if (typeof v === "number") out[k] = String(v);
  }
  return out;
}

function resolveAgentId(mentionedAgent: string): string {
  const id = mentionedAgent.toLowerCase();
  if (id === "onevclaw") return "main";
  return id;
}
