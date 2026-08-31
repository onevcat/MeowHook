import type { CanonicalEvent } from "../types.js";

type ConversationKind = "issue" | "pr";

type ConversationContext = {
  owner: string;
  repo: string;
  kind: ConversationKind;
  number: number;
  logicalAgentId: string;
};

type ConversationEntry = {
  sessionKey: string;
  createdAt: number;
  updatedAt: number;
  hits: number;
};

type InMemoryConversationStore = {
  epoch: string;
  conversations: Record<string, ConversationEntry>;
};

const store: InMemoryConversationStore = {
  epoch: resolveEpochToken(new Date()),
  conversations: {}
};

const MAX_TIMER_DELAY_MS = 2_147_000_000;
let monthlyResetTimer: NodeJS.Timeout | null = null;

export function resolveConversationSessionKey(params: {
  event: CanonicalEvent;
  logicalAgentId: string;
  baseSessionKey: string;
}): string | undefined {
  const context = resolveConversationContext(params.event, params.logicalAgentId);
  if (!context) return undefined;

  const conversationKey = buildConversationKey(context);
  const now = Date.now();
  const existing = store.conversations[conversationKey];
  if (existing) {
    existing.updatedAt = now;
    existing.hits += 1;
    return existing.sessionKey;
  }

  const sessionKey = buildConversationSessionKey({
    baseSessionKey: params.baseSessionKey,
    context,
    epoch: store.epoch
  });

  store.conversations[conversationKey] = {
    sessionKey,
    createdAt: now,
    updatedAt: now,
    hits: 1
  };

  return sessionKey;
}

function resolveConversationContext(event: CanonicalEvent, logicalAgentId: string): ConversationContext | null {
  if (event.source.platform !== "github") return null;

  const payload = event.raw.payload as {
    repository?: { owner?: { login?: string }; name?: string; full_name?: string };
    issue?: { number?: number; pull_request?: unknown };
    pull_request?: { number?: number };
  };

  const owner = payload.repository?.owner?.login
    ?? payload.repository?.full_name?.split("/")[0]
    ?? "";
  const repo = payload.repository?.name
    ?? payload.repository?.full_name?.split("/")[1]
    ?? "";

  if (!owner || !repo) return null;

  if (event.source.eventType === "issue_comment.created") {
    const number = payload.issue?.number;
    if (!isPositiveInt(number)) return null;
    const kind: ConversationKind = payload.issue?.pull_request ? "pr" : "issue";
    return {
      owner,
      repo,
      kind,
      number,
      logicalAgentId
    };
  }

  if (event.source.eventType === "pull_request_review_comment.created") {
    const number = payload.pull_request?.number;
    if (!isPositiveInt(number)) return null;
    return {
      owner,
      repo,
      kind: "pr",
      number,
      logicalAgentId
    };
  }

  return null;
}

function buildConversationKey(context: ConversationContext): string {
  return [
    "gh",
    normalizeToken(context.owner),
    normalizeToken(context.repo),
    context.kind,
    String(context.number),
    normalizeToken(context.logicalAgentId)
  ].join(":");
}

function buildConversationSessionKey(params: {
  baseSessionKey: string;
  context: ConversationContext;
  epoch: string;
}): string {
  const base = trimTrailingColon(params.baseSessionKey);
  const owner = normalizeToken(params.context.owner);
  const repo = normalizeToken(params.context.repo);
  const kind = normalizeToken(params.context.kind);
  const logicalAgent = normalizeToken(params.context.logicalAgentId);

  return [
    base,
    "ctx",
    "gh",
    owner,
    repo,
    kind,
    String(params.context.number),
    logicalAgent,
    `m${params.epoch}`
  ].join(":");
}

function normalizeToken(input: string): string {
  const normalized = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return normalized || "unknown";
}

function trimTrailingColon(input: string): string {
  return input.replace(/:+$/, "").trim();
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function resolveEpochToken(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  return `${y}${m}`;
}

function resolveNextMonthlyReset(from: Date): Date {
  const year = from.getFullYear();
  const month = from.getMonth();
  const nextMonth = new Date(year, month + 1, 1, 3, 0, 0, 0);
  return nextMonth;
}

export function resolveMonthlyResetDelayMs(from: Date): number {
  const untilReset = resolveNextMonthlyReset(from).getTime() - from.getTime();
  return Math.min(MAX_TIMER_DELAY_MS, Math.max(1_000, untilReset));
}

function clearConversationStore(_reason: string): void {
  store.epoch = resolveEpochToken(new Date());
  store.conversations = {};
}

function scheduleMonthlyReset(): void {
  if (process.env.NODE_ENV === "test") return;
  if (monthlyResetTimer) return;

  const loop = () => {
    const now = new Date();
    const next = resolveNextMonthlyReset(now);
    const delayMs = resolveMonthlyResetDelayMs(now);

    monthlyResetTimer = setTimeout(() => {
      if (Date.now() >= next.getTime()) {
        clearConversationStore("monthly-rotation");
      }
      monthlyResetTimer = null;
      loop();
    }, delayMs);

    monthlyResetTimer.unref();
  };

  loop();
}

scheduleMonthlyReset();

export function __resetConversationStoreForTests(now: Date = new Date()): void {
  store.epoch = resolveEpochToken(now);
  store.conversations = {};
}

export function __getConversationStoreSnapshotForTests(): InMemoryConversationStore {
  return {
    epoch: store.epoch,
    conversations: { ...store.conversations }
  };
}
