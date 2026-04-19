import crypto from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { AppConfig } from "../config.js";
import type { CanonicalEvent } from "../types.js";
import { buildPrompt, parseMentions } from "../core/mentions.js";

interface LinearActor {
  id?: string;
  name?: string;
  email?: string;
  type?: string;
}

interface LinearIssueData {
  id?: string;
  identifier?: string;
  title?: string;
  url?: string;
  teamId?: string;
  assigneeId?: string;
  assignee?: {
    id?: string;
    name?: string;
    displayName?: string;
    email?: string;
  };
}

interface LinearCommentData {
  id?: string;
  body?: string;
  issueId?: string;
  issueIdentifier?: string;
  issue?: {
    id?: string;
    identifier?: string;
    title?: string;
    url?: string;
  };
}

interface LinearWebhookPayload {
  action?: string;
  type?: string;
  actor?: LinearActor;
  data?: Record<string, unknown>;
  updatedFrom?: Record<string, unknown>;
  url?: string;
  webhookTimestamp?: number;
}

interface LinearIssueTarget {
  platform: "linear";
  issueId: string;
  issueIdentifier?: string;
  issueTitle?: string;
  issueUrl?: string;
  commentId?: string;
}

export class LinearSourceAdapter {
  constructor(private readonly config: AppConfig) {}

  canHandle(request: FastifyRequest): boolean {
    return Boolean(request.headers["linear-signature"]);
  }

  verify(bodyRaw: string, signatureHeader?: string): boolean {
    const secret = this.config.linearWebhookSecret;
    if (!secret) return false;
    if (!signatureHeader) return false;

    const expected = crypto
      .createHmac("sha256", secret)
      .update(bodyRaw)
      .digest("hex");

    try {
      return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signatureHeader));
    } catch {
      return false;
    }
  }

  parse(request: FastifyRequest, bodyRaw: string): CanonicalEvent {
    const payload = request.body as LinearWebhookPayload;
    const type = String(payload.type ?? "unknown");
    const action = String(payload.action ?? "unknown");
    const sourceEvent = `${type.toLowerCase()}.${action}`;
    const deliveryId = String(request.headers["linear-delivery"] ?? "");

    const routing = this.parseRouting(payload);
    const target = this.parseIssueTarget(payload);

    return {
      traceId: `mh_${Date.now()}_${deliveryId.slice(0, 8)}`,
      receivedAt: new Date().toISOString(),
      source: {
        platform: "linear",
        eventType: sourceEvent,
        deliveryId,
        signatureValid: true,
      },
      actor: {
        login: resolveLinearActorLogin(payload.actor),
        id: payload.actor?.id,
        type: payload.actor?.type,
      },
      routing,
      reply: {
        platform: "linear",
        targetRef: JSON.stringify(target),
      },
      raw: {
        headers: normalizeHeaders(request.headers),
        payload: payload as unknown,
      },
    };
  }

  private parseRouting(payload: LinearWebhookPayload): CanonicalEvent["routing"] {
    const type = String(payload.type ?? "").toLowerCase();
    const action = String(payload.action ?? "").toLowerCase();

    if (type === "comment" && action === "create") {
      const comment = payload.data as LinearCommentData | undefined;
      const body = String(comment?.body ?? "");
      const mentionedAgents = parseMentions(body);
      const targetAgents = resolveTargetAgents(mentionedAgents, this.config.targetAgentLogins);

      return {
        mentionedAgents,
        targetAgents,
        dispatch: this.config.defaultDispatch,
        userPrompt: buildPrompt(body, mentionedAgents),
        mode: "default",
      };
    }

    if (type === "issue" && (action === "create" || action === "update")) {
      const issue = payload.data as LinearIssueData | undefined;
      const assigneeAgent = resolveAssigneeAgent(issue, this.config.targetAgentLogins);
      const changed = action === "create" || didAssigneeChange(payload.updatedFrom);

      if (!assigneeAgent || !changed) {
        return {
          mentionedAgents: [],
          targetAgents: [],
          dispatch: this.config.defaultDispatch,
          userPrompt: "",
          mode: "default",
        };
      }

      const issueRef = issue?.identifier ?? issue?.id ?? extractIssueIdentifierFromUrl(payload.url) ?? "(unknown issue)";
      const title = issue?.title ?? "(no title)";
      const issueUrl = issue?.url ?? payload.url ?? "";

      return {
        mentionedAgents: [assigneeAgent],
        targetAgents: [resolveAgentId(assigneeAgent)],
        dispatch: "sequential",
        userPrompt: [
          `你被指派了 Linear issue ${issueRef}。`,
          `请调查并推进到可交付状态（必要时修复并开 PR）。`,
          `Issue: ${title}`,
          issueUrl ? `URL: ${issueUrl}` : "",
        ].filter(Boolean).join("\n"),
        mode: "default",
      };
    }

    return {
      mentionedAgents: [],
      targetAgents: [],
      dispatch: this.config.defaultDispatch,
      userPrompt: "",
      mode: "default",
    };
  }

  private parseIssueTarget(payload: LinearWebhookPayload): LinearIssueTarget {
    const type = String(payload.type ?? "").toLowerCase();
    const data = (payload.data ?? {}) as Record<string, unknown>;

    if (type === "comment") {
      const comment = data as unknown as LinearCommentData;
      const issueId = String(comment.issue?.id ?? comment.issueId ?? "");
      const issueIdentifier = String(comment.issue?.identifier ?? comment.issueIdentifier ?? extractIssueIdentifierFromUrl(payload.url) ?? "");
      const issueTitle = comment.issue?.title;
      const issueUrl = comment.issue?.url ?? payload.url;

      return {
        platform: "linear",
        issueId: issueId || issueIdentifier,
        issueIdentifier: issueIdentifier || undefined,
        issueTitle,
        issueUrl,
        commentId: comment.id,
      };
    }

    const issue = data as unknown as LinearIssueData;
    const issueId = String(issue.id ?? "");
    const issueIdentifier = String(issue.identifier ?? extractIssueIdentifierFromUrl(payload.url) ?? "");

    return {
      platform: "linear",
      issueId: issueId || issueIdentifier,
      issueIdentifier: issueIdentifier || undefined,
      issueTitle: issue.title,
      issueUrl: issue.url ?? payload.url,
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

function resolveLinearActorLogin(actor?: LinearActor): string {
  if (!actor) return "unknown";
  const email = actor.email?.trim().toLowerCase();
  if (email && email.includes("@")) return email.split("@")[0] ?? "unknown";
  const name = actor.name?.trim().toLowerCase();
  if (name) return name.replace(/\s+/g, "-");
  return "unknown";
}

function resolveTargetAgents(mentions: string[], targetAgentLogins: string[]): string[] {
  const known = new Set(targetAgentLogins.map((x) => x.toLowerCase()));
  const targetAgents = mentions
    .filter((x) => known.has(x.toLowerCase()))
    .map((x) => resolveAgentId(x));

  return [...new Set(targetAgents)];
}

function resolveAssigneeAgent(issue: LinearIssueData | undefined, targetAgentLogins: string[]): string | null {
  if (!issue) return null;
  const known = targetAgentLogins.map((x) => x.toLowerCase());

  const candidates = [
    issue.assignee?.email,
    issue.assignee?.name,
    issue.assignee?.displayName,
    issue.assigneeId,
  ]
    .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    .map((x) => x.trim().toLowerCase());

  for (const candidate of candidates) {
    for (const agent of known) {
      if (candidate.includes(agent)) return agent;
    }
  }

  return null;
}

function resolveAgentId(value: string): string {
  const id = value.toLowerCase();
  if (id === "onevclaw") return "main";
  return id;
}

function extractIssueIdentifierFromUrl(url?: string): string | null {
  if (!url) return null;
  const match = url.match(/\/issue\/([A-Z]+-\d+)/);
  return match?.[1] ?? null;
}

function didAssigneeChange(updatedFrom?: Record<string, unknown>): boolean {
  if (!updatedFrom || typeof updatedFrom !== "object") return false;

  return Object.prototype.hasOwnProperty.call(updatedFrom, "assigneeId")
    || Object.prototype.hasOwnProperty.call(updatedFrom, "assignee");
}
