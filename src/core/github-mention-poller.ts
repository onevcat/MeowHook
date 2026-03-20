import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Octokit } from "@octokit/rest";
import type { Logger } from "pino";
import type { AppConfig } from "../config.js";
import { expandHome } from "./secrets.js";
import {
  markPollAttempt,
  markPollCursor,
  markPollDispatch,
  markPollError,
  markPollingStarted,
  markPollSuccess
} from "./polling-status.js";

type NotificationItem = {
  id: string;
  reason?: string;
  updated_at?: string;
  repository?: { full_name?: string };
  subject?: { type?: string; url?: string; title?: string };
};

type CursorState = { lastProcessedAt?: string };

type ResolvedMention = {
  event: "issue_comment" | "pull_request_review_comment";
  payload: any;
};

let seenNotificationUpdates = new Set<string>();
const cursorByAccount = new Map<string, CursorState>();

export function startGithubMentionPolling(config: AppConfig, logger: Logger): void {
  if (!config.githubMentionPollingEnabled) {
    markPollingStarted(false, config.githubMentionAccounts);
    logger.info("github mention polling disabled");
    return;
  }

  markPollingStarted(true, config.githubMentionAccounts);
  seenNotificationUpdates = loadSeenNotifications(config, logger);

  const intervalMs = Math.max(15, config.githubMentionPollIntervalSeconds) * 1000;
  const running = new Set<string>();

  for (const account of config.githubMentionAccounts) {
    const run = async () => {
      if (running.has(account)) return;
      running.add(account);
      markPollAttempt(account);
      try {
        await pollAccount(config, logger, account);
        markPollSuccess(account);
      } catch (error) {
        markPollError(account, error);
        logger.warn({ account, error }, "github mention polling failed");
      } finally {
        running.delete(account);
      }
    };

    run().catch(() => undefined);
    setInterval(run, intervalMs);
  }

  logger.info({ accounts: config.githubMentionAccounts, intervalMs }, "github mention polling started");
}

async function pollAccount(config: AppConfig, logger: Logger, account: string): Promise<void> {
  const tokenFile = path.join(expandHome(config.githubMentionTokenDir), `${account}.pat`);
  if (!fs.existsSync(tokenFile)) {
    logger.warn({ account, tokenFile }, "polling token file missing");
    return;
  }

  const token = fs.readFileSync(tokenFile, "utf8").trim();
  if (!token) {
    logger.warn({ account, tokenFile }, "polling token is empty");
    return;
  }

  const cursor = getOrLoadCursor(config, account, logger);
  const since = buildSinceWithLookback(cursor.lastProcessedAt, config.githubMentionCursorLookbackSeconds);

  const octokit = new Octokit({ auth: token });
  const notifications = await octokit.activity.listNotificationsForAuthenticatedUser({
    all: false,
    participating: false,
    per_page: 50,
    ...(since ? { since } : {})
  });

  let maxProcessedAtMs = cursor.lastProcessedAt ? Date.parse(cursor.lastProcessedAt) : 0;
  let seenSetDirty = false;

  for (const n of notifications.data as NotificationItem[]) {
    if (n.reason !== "mention") continue;

    const updatedAt = n.updated_at;
    const updatedAtMs = updatedAt ? Date.parse(updatedAt) : Number.NaN;

    if (Number.isFinite(updatedAtMs) && maxProcessedAtMs > 0 && updatedAtMs <= maxProcessedAtMs) {
      logger.info({
        account,
        threadId: n.id,
        updatedAt,
        skipReason: "older_than_or_equal_cursor"
      }, "mention notification skipped");
      continue;
    }

    const notificationKey = `${account}:${n.id}:${n.updated_at ?? ""}`;
    if (seenNotificationUpdates.has(notificationKey)) {
      logger.info({
        account,
        threadId: n.id,
        updatedAt: n.updated_at,
        repo: n.repository?.full_name,
        subjectType: n.subject?.type,
        subjectTitle: n.subject?.title,
        skipReason: "duplicate_notification_update"
      }, "mention notification skipped");
      continue;
    }

    const decision = await resolveMentionEvent(
      octokit,
      n,
      account,
      config.allowedGithubUsers,
      config.githubMentionMatchWindowSeconds
    );
    if (!decision.ok) {
      // Decision complete at webhook layer boundary: mark read and advance cursor.
      await octokit.activity.markThreadAsRead({ thread_id: Number(n.id) });
      seenNotificationUpdates.add(notificationKey);
      shrinkSeenSet();
      seenSetDirty = true;

      if (Number.isFinite(updatedAtMs) && updatedAtMs > maxProcessedAtMs) {
        maxProcessedAtMs = updatedAtMs;
      }

      logger.info({
        account,
        threadId: n.id,
        updatedAt: n.updated_at,
        repo: n.repository?.full_name,
        subjectType: n.subject?.type,
        subjectTitle: n.subject?.title,
        skipReason: decision.reason,
        detail: decision.detail
      }, "mention notification skipped");
      continue;
    }

    let anyDispatchOk = false;
    for (const resolved of decision.values) {
      const body = JSON.stringify(resolved.payload);
      const signature = signWebhook(body, config.githubWebhookSecret);
      const deliveryId = `poll-${account}-${n.id}-${resolved.payload.comment?.id ?? Date.now()}`;

      const response = await fetch(`http://127.0.0.1:${config.port}/webhooks/github`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-github-event": resolved.event,
          "x-github-delivery": deliveryId,
          "x-hub-signature-256": signature
        },
        body
      });

      if (response.ok) {
        anyDispatchOk = true;
        markPollDispatch(account);

        logger.info({
          account,
          threadId: n.id,
          updatedAt: n.updated_at,
          repo: n.repository?.full_name,
          subjectType: n.subject?.type,
          subjectTitle: n.subject?.title,
          deliveryId,
          event: resolved.event,
          matchedCommentId: resolved.payload.comment?.id,
          matchedSender: resolved.payload.sender?.login
        }, "mention notification dispatched");
      } else {
        const text = await response.text();
        logger.warn({ account, deliveryId, status: response.status, text }, "mention dispatch failed");
      }
    }

    if (anyDispatchOk) {
      await octokit.activity.markThreadAsRead({ thread_id: Number(n.id) });
      seenNotificationUpdates.add(notificationKey);
      shrinkSeenSet();
      seenSetDirty = true;

      if (Number.isFinite(updatedAtMs) && updatedAtMs > maxProcessedAtMs) {
        maxProcessedAtMs = updatedAtMs;
      }
    }
  }

  if (seenSetDirty) {
    saveSeenNotifications(config, logger);
  }

  if (maxProcessedAtMs > 0) {
    const nextCursor = new Date(maxProcessedAtMs).toISOString();
    if (nextCursor !== cursor.lastProcessedAt) {
      cursor.lastProcessedAt = nextCursor;
      saveCursor(config, account, cursor, logger);
      markPollCursor(account, nextCursor);
    }
  }
}

async function resolveMentionEvent(
  octokit: Octokit,
  notification: NotificationItem,
  account: string,
  allowedUsers: readonly string[],
  matchWindowSeconds: number
): Promise<
  | { ok: true; values: ResolvedMention[] }
  | { ok: false; reason: string; detail?: string }
> {
  const subjectUrl = notification.subject?.url;
  const repoFullName = notification.repository?.full_name;
  if (!subjectUrl || !repoFullName) return { ok: false, reason: "missing_subject_or_repo" };

  const [owner, repo] = repoFullName.split("/");
  if (!owner || !repo) return { ok: false, reason: "invalid_repo_name" };

  const issueResp = await octokit.request(`GET ${subjectUrl}`);
  const issue = issueResp.data as any;
  const issueNumber = Number(issue.number);
  if (!issueNumber) return { ok: false, reason: "missing_issue_number" };

  const allowedSet = new Set(allowedUsers.map((x) => x.toLowerCase()));
  const mentionRegex = new RegExp(`@${escapeRegExp(account)}\\b`, "i");

  const notificationTs = notification.updated_at ? Date.parse(notification.updated_at) : Number.NaN;
  const hasNotificationTs = Number.isFinite(notificationTs);
  const minMatchTs = hasNotificationTs ? notificationTs - matchWindowSeconds * 1000 : Number.NEGATIVE_INFINITY;

  const resolved: ResolvedMention[] = [];
  let hasAnyMention = false;
  let firstDeniedSender: string | undefined;

  // Scan issue comments
  const issueComments = await octokit.issues.listComments({ owner, repo, issue_number: issueNumber, per_page: 100 });
  for (const c of issueComments.data) {
    const body = String((c as any).body ?? "");
    if (!mentionRegex.test(body)) continue;
    if (!isFreshMention((c as any).updated_at, minMatchTs)) continue;

    hasAnyMention = true;
    const login = String((c as any).user?.login ?? "").toLowerCase();
    if (!allowedSet.has(login)) {
      firstDeniedSender ??= login;
      continue;
    }

    resolved.push({
      event: "issue_comment",
      payload: {
        action: "created",
        sender: normalizeUser((c as any).user),
        repository: { full_name: repoFullName, owner: { login: owner }, name: repo },
        issue: {
          number: issueNumber,
          pull_request: issue.pull_request ? {} : undefined
        },
        comment: {
          id: (c as any).id,
          body: (c as any).body ?? ""
        }
      }
    });
  }

  // Scan PR review comments if applicable
  const isPullRequest = Boolean(issue.pull_request);
  if (isPullRequest) {
    const reviewComments = await octokit.pulls.listReviewComments({
      owner,
      repo,
      pull_number: issueNumber,
      per_page: 100
    });

    for (const c of reviewComments.data) {
      const body = String((c as any).body ?? "");
      if (!mentionRegex.test(body)) continue;
      if (!isFreshMention((c as any).updated_at, minMatchTs)) continue;

      hasAnyMention = true;
      const login = String((c as any).user?.login ?? "").toLowerCase();
      if (!allowedSet.has(login)) {
        firstDeniedSender ??= login;
        continue;
      }

      resolved.push({
        event: "pull_request_review_comment",
        payload: {
          action: "created",
          sender: normalizeUser((c as any).user),
          repository: { full_name: repoFullName, owner: { login: owner }, name: repo },
          pull_request: { number: issueNumber },
          comment: {
            id: (c as any).id,
            body: (c as any).body ?? ""
          }
        }
      });
    }
  }

  if (resolved.length > 0) {
    return { ok: true, values: resolved };
  }

  if (hasAnyMention) {
    return { ok: false, reason: "sender_not_allowed", detail: firstDeniedSender ?? "unknown" };
  }

  return { ok: false, reason: "no_fresh_comment_with_agent_mention", detail: `${matchWindowSeconds}s_window` };
}

function normalizeUser(user: any): { login: string; id?: number; type?: string } {
  return {
    login: String(user?.login ?? ""),
    id: typeof user?.id === "number" ? user.id : undefined,
    type: typeof user?.type === "string" ? user.type : undefined
  };
}

function isFreshMention(updatedAt: string | undefined, minMatchTs: number): boolean {
  if (!updatedAt) return false;
  const ts = Date.parse(updatedAt);
  if (!Number.isFinite(ts)) return false;
  return ts >= minMatchTs;
}

function signWebhook(body: string, secret: string): string {
  return `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;
}

function getOrLoadCursor(config: AppConfig, account: string, logger: Logger): CursorState {
  const cached = cursorByAccount.get(account);
  if (cached) return cached;

  const loaded = loadCursor(config, account, logger);
  cursorByAccount.set(account, loaded);
  return loaded;
}

function loadCursor(config: AppConfig, account: string, logger: Logger): CursorState {
  const filePath = cursorFilePath(config, account);
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as CursorState;
    if (parsed.lastProcessedAt) {
      logger.info({ account, lastProcessedAt: parsed.lastProcessedAt }, "loaded poll cursor");
    }
    return parsed;
  } catch (error) {
    logger.warn({ account, filePath, error }, "failed to load poll cursor; start from fresh");
    return {};
  }
}

function saveCursor(config: AppConfig, account: string, cursor: CursorState, logger: Logger): void {
  const filePath = cursorFilePath(config, account);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cursor, null, 2));
  fs.renameSync(tmp, filePath);

  logger.info({ account, lastProcessedAt: cursor.lastProcessedAt, filePath }, "saved poll cursor");
}

function cursorFilePath(config: AppConfig, account: string): string {
  return path.join(expandHome(config.githubMentionStateDir), `${account}.json`);
}

function buildSinceWithLookback(lastProcessedAt: string | undefined, lookbackSeconds: number): string | undefined {
  if (!lastProcessedAt) return undefined;
  const t = Date.parse(lastProcessedAt);
  if (!Number.isFinite(t)) return undefined;
  const since = new Date(t - lookbackSeconds * 1000);
  return since.toISOString();
}

function shrinkSeenSet(): void {
  if (seenNotificationUpdates.size <= 2000) return;
  const first = seenNotificationUpdates.values().next().value;
  if (first) seenNotificationUpdates.delete(first);
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// --- Seen notifications persistence (P2) ---

function seenNotificationsFilePath(config: AppConfig): string {
  return path.join(expandHome(config.githubMentionStateDir), "seen-notifications.json");
}

function loadSeenNotifications(config: AppConfig, logger: Logger): Set<string> {
  const filePath = seenNotificationsFilePath(config);
  try {
    if (!fs.existsSync(filePath)) return new Set();
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (Array.isArray(data)) {
      const set = new Set<string>(data);
      logger.info({ count: set.size, filePath }, "loaded seen notifications");
      return set;
    }
    return new Set();
  } catch (error) {
    logger.warn({ filePath, error }, "failed to load seen notifications; starting fresh");
    return new Set();
  }
}

function saveSeenNotifications(config: AppConfig, logger: Logger): void {
  const filePath = seenNotificationsFilePath(config);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  const entries = [...seenNotificationUpdates];
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(entries));
  fs.renameSync(tmp, filePath);
}

// --- Test helpers ---

export {
  resolveMentionEvent as __resolveMentionEventForTests,
  loadSeenNotifications as __loadSeenNotificationsForTests,
  saveSeenNotifications as __saveSeenNotificationsForTests
};

export function __resetSeenNotificationsForTests(): void {
  seenNotificationUpdates.clear();
}

export function __getSeenNotificationsForTests(): Set<string> {
  return seenNotificationUpdates;
}
