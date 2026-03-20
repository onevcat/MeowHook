import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Octokit } from "@octokit/rest";
import type { Logger } from "pino";
import type { AppConfig } from "../config.js";
import { expandHome } from "./secrets.js";
import {
  markPollAttempt,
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

const seenNotificationUpdates = new Set<string>();

export function startGithubMentionPolling(config: AppConfig, logger: Logger): void {
  if (!config.githubMentionPollingEnabled) {
    markPollingStarted(false, config.githubMentionAccounts);
    logger.info("github mention polling disabled");
    return;
  }

  markPollingStarted(true, config.githubMentionAccounts);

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

  const octokit = new Octokit({ auth: token });
  const notifications = await octokit.activity.listNotificationsForAuthenticatedUser({
    all: false,
    participating: false,
    per_page: 50
  });

  for (const n of notifications.data as NotificationItem[]) {
    if (n.reason !== "mention") continue;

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

    const decision = await resolveMentionEvent(octokit, n, account, config.allowedGithubUsers);
    if (!decision.ok) {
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

    const resolved = decision.value;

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
      await octokit.activity.markThreadAsRead({ thread_id: Number(n.id) });
      seenNotificationUpdates.add(notificationKey);
      if (seenNotificationUpdates.size > 2000) {
        const first = seenNotificationUpdates.values().next().value;
        if (first) seenNotificationUpdates.delete(first);
      }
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
}

async function resolveMentionEvent(
  octokit: Octokit,
  notification: NotificationItem,
  account: string,
  allowedUsers: readonly string[]
): Promise<
  | { ok: true; value: { event: "issue_comment" | "pull_request_review_comment"; payload: any } }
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

  const issueComments = await octokit.issues.listComments({ owner, repo, issue_number: issueNumber, per_page: 100 });
  const issueCommentsRev = [...issueComments.data].reverse();
  const latestIssueMentionAny = issueCommentsRev.find((c: any) => mentionRegex.test(String(c.body ?? "")));
  const latestIssueMentionAllowed = issueCommentsRev.find((c: any) => {
    const body = String(c.body ?? "");
    const login = String(c.user?.login ?? "").toLowerCase();
    return mentionRegex.test(body) && allowedSet.has(login);
  });

  if (latestIssueMentionAllowed) {
    return {
      ok: true,
      value: {
        event: "issue_comment",
        payload: {
          action: "created",
          sender: normalizeUser(latestIssueMentionAllowed.user),
          repository: { full_name: repoFullName, owner: { login: owner }, name: repo },
          issue: {
            number: issueNumber,
            pull_request: issue.pull_request ? {} : undefined
          },
          comment: {
            id: latestIssueMentionAllowed.id,
            body: latestIssueMentionAllowed.body ?? ""
          }
        }
      }
    };
  }

  if (latestIssueMentionAny) {
    return {
      ok: false,
      reason: "sender_not_allowed",
      detail: String(latestIssueMentionAny.user?.login ?? "unknown")
    };
  }

  const isPullRequest = Boolean(issue.pull_request);
  if (isPullRequest) {
    const reviewComments = await octokit.pulls.listReviewComments({
      owner,
      repo,
      pull_number: issueNumber,
      per_page: 100
    });

    const reviewCommentsRev = [...reviewComments.data].reverse();
    const latestReviewMentionAny = reviewCommentsRev.find((c: any) => mentionRegex.test(String(c.body ?? "")));
    const latestReviewMentionAllowed = reviewCommentsRev.find((c: any) => {
      const body = String(c.body ?? "");
      const login = String(c.user?.login ?? "").toLowerCase();
      return mentionRegex.test(body) && allowedSet.has(login);
    });

    if (latestReviewMentionAllowed) {
      return {
        ok: true,
        value: {
          event: "pull_request_review_comment",
          payload: {
            action: "created",
            sender: normalizeUser(latestReviewMentionAllowed.user),
            repository: { full_name: repoFullName, owner: { login: owner }, name: repo },
            pull_request: { number: issueNumber },
            comment: {
              id: latestReviewMentionAllowed.id,
              body: latestReviewMentionAllowed.body ?? ""
            }
          }
        }
      };
    }

    if (latestReviewMentionAny) {
      return {
        ok: false,
        reason: "sender_not_allowed",
        detail: String(latestReviewMentionAny.user?.login ?? "unknown")
      };
    }
  }

  return { ok: false, reason: "no_comment_with_agent_mention" };
}

function normalizeUser(user: any): { login: string; id?: number; type?: string } {
  return {
    login: String(user?.login ?? ""),
    id: typeof user?.id === "number" ? user.id : undefined,
    type: typeof user?.type === "string" ? user.type : undefined
  };
}

function signWebhook(body: string, secret: string): string {
  return `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
