import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cancelOpenClawRun, dispatchToOpenClaw, resolveOpenClawDispatchTarget } from "../src/core/openclaw-executor.js";
import { __resetConversationStoreForTests } from "../src/core/conversation-session-store.js";
import type { AppConfig } from "../src/config.js";
import type { CanonicalEvent } from "../src/types.js";

const launchOpenClawAgentRun = vi.hoisted(() => vi.fn());
vi.mock("../src/core/openclaw-cli-runner.js", () => ({ launchOpenClawAgentRun }));

function makeEvent(): CanonicalEvent {
  return {
    traceId: "trace_1",
    receivedAt: new Date().toISOString(),
    source: {
      platform: "github",
      eventType: "issue_comment.created",
      signatureValid: true,
      deliveryId: "d1"
    },
    actor: { login: "onevcat" },
    routing: {
      mentionedAgents: ["onevtail"],
      targetAgents: ["onevtail"],
      dispatch: "sequential",
      userPrompt: "帮我看看这个问题"
    },
    reply: {
      platform: "github",
      targetRef: JSON.stringify({ owner: "onevcat", repo: "MeowHook", commentId: 123 })
    },
    raw: {
      headers: {},
      payload: {
        repository: { owner: { login: "onevcat" }, name: "MeowHook" },
        issue: { number: 9 }
      }
    }
  };
}

function makeConfig(overrides?: Partial<AppConfig>): AppConfig {
  return {
    port: 4310,
    host: "127.0.0.1",
    githubWebhookSecret: "secret",
    githubToken: undefined,
    githubAppId: undefined,
    githubInstallationId: undefined,
    githubPrivateKey: undefined,
    allowedGithubUsers: ["onevcat"],
    denyMode: "silent",
    reactionsEnabled: true,
    targetAgentLogins: ["onevtail", "onevclaw", "onevpaw"],
    defaultDispatch: "parallel",
    githubMentionPollingEnabled: false,
    githubMentionPollIntervalSeconds: 30,
    githubMentionTokenDir: "~/.openclaw/secrets/meowhook",
    githubMentionStateDir: "~/.openclaw/data/meowhook/poll-state",
    githubMentionCursorLookbackSeconds: 120,
    githubMentionMatchWindowSeconds: 600,
    githubMentionAccounts: ["onevtail", "onevpaw", "onevclaw"],
    ciAutofixEnabled: true,
    ciAutofixRepoAllowlist: [],
    ciAutofixBranchAllowRegex: undefined,
    ciAutofixMaxRounds: 3,
    openclawHookTimeoutSeconds: 3600,
    openclawAgentExecutionTargets: {},
    openclawAgentSessionKeys: {},
    openclawCliPath: "/Users/onevcat/Projects/openclaw/openclaw.mjs",
    agentCallbackUrl: "http://127.0.0.1:4310/callbacks/agent-status",
    agentCallbackToken: "callback-token",
    barkUrl: undefined,
    alertEmailWebhookUrl: undefined,
    ...overrides
  };
}

beforeEach(() => {
  launchOpenClawAgentRun.mockReturnValue({
    started: Promise.resolve(),
    completion: Promise.resolve()
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  launchOpenClawAgentRun.mockReset();
  __resetConversationStoreForTests(new Date("2026-04-01T03:00:00+09:00"));
});

describe("resolveOpenClawDispatchTarget", () => {
  test("keeps default execution target when no override is configured", () => {
    expect(resolveOpenClawDispatchTarget(makeConfig(), "onevtail")).toEqual({
      logicalAgentId: "onevtail",
      executionAgentId: "onevtail",
      sessionKey: undefined
    });
  });

  test("uses dedicated ACP execution target and session when configured", () => {
    const config = makeConfig({ openclawAgentExecutionTargets: { onevtail: "claude" } });
    expect(resolveOpenClawDispatchTarget(config, "onevtail")).toEqual({
      logicalAgentId: "onevtail",
      executionAgentId: "claude",
      sessionKey: "hook:meowhook:onevtail"
    });
  });

  test("prefers explicit session key override when provided", () => {
    const config = makeConfig({
      openclawAgentExecutionTargets: { onevtail: "claude" },
      openclawAgentSessionKeys: { onevtail: "hook:meowhook:onevtail-acp" }
    });
    expect(resolveOpenClawDispatchTarget(config, "onevtail")).toEqual({
      logicalAgentId: "onevtail",
      executionAgentId: "claude",
      sessionKey: "hook:meowhook:onevtail-acp"
    });
  });
});

describe("dispatchToOpenClaw", () => {
  test("starts a Gateway-backed CLI run for the mapped agent and conversation session", async () => {
    const config = makeConfig({
      openclawAgentExecutionTargets: { onevtail: "claude" },
      openclawAgentSessionKeys: { onevtail: "hook:meowhook:onevtail-acp" }
    });

    const result = await dispatchToOpenClaw(config, makeEvent());

    expect(result).toEqual({
      accepted: true,
      succeededAgents: ["onevtail"],
      succeededTargets: [
        expect.objectContaining({
          logicalAgentId: "onevtail",
          executionAgentId: "claude",
          sessionMode: "sticky"
        })
      ],
      errors: []
    });
    expect(launchOpenClawAgentRun).toHaveBeenCalledTimes(1);
    const request = launchOpenClawAgentRun.mock.calls[0][0];
    expect(request.cliPath).toBe("/Users/onevcat/Projects/openclaw/openclaw.mjs");
    expect(request.agentId).toBe("claude");
    expect(request.sessionKey).toContain("hook:meowhook:onevtail-acp:ctx:gh:onevcat:meowhook:issue:9:onevtail:m");
    expect(request.message).toContain("You are onevtail.");
    expect(request.message).toContain("human-facing public conversation");
    expect(request.message).toContain("Do not paste raw tool/bash output");
    expect(request.message).toContain("> 🧵 trace_1 · 🐾 onevtail → claude");
    expect(request.message).toContain("> 🪝 gh:onevcat:meowhook:issue:9:onevtail:m");
    expect(request.callbackBody).toEqual({
      traceId: "trace_1",
      agent: "onevtail",
      logicalAgentId: "onevtail",
      executionAgentId: "claude"
    });
  });

  test("keeps PR-1 and PR-2 separate and resumes PR-1 when returning", async () => {
    const config = makeConfig({
      openclawAgentExecutionTargets: { onevtail: "claude" },
      openclawAgentSessionKeys: { onevtail: "hook:meowhook:onevtail-acp" }
    });
    const eventPr1 = makeEvent();
    eventPr1.raw.payload = {
      repository: { owner: { login: "onevcat" }, name: "Prowl" },
      issue: { number: 140, pull_request: {} }
    };
    const eventPr2 = makeEvent();
    eventPr2.raw.payload = {
      repository: { owner: { login: "onevcat" }, name: "Prowl" },
      issue: { number: 141, pull_request: {} }
    };
    const eventPr1Again = structuredClone(eventPr1);

    await dispatchToOpenClaw(config, eventPr1);
    await dispatchToOpenClaw(config, eventPr2);
    await dispatchToOpenClaw(config, eventPr1Again);

    const [first, second, third] = launchOpenClawAgentRun.mock.calls.map((call) => call[0]);
    expect(first.sessionKey).toBe(third.sessionKey);
    expect(first.sessionKey).not.toBe(second.sessionKey);
  });

  test("shows the known OpenClaw session uuid in the footer for an existing sticky session", async () => {
    const sessionsRoot = mkdtempSync(join(tmpdir(), "meowhook-executor-sessions-"));
    process.env.OPENCLAW_AGENT_SESSIONS_ROOT = sessionsRoot;
    try {
      const config = makeConfig();
      const target = resolveOpenClawDispatchTarget(config, "onevtail", makeEvent());
      const storeDir = join(sessionsRoot, "onevtail", "agent");
      mkdirSync(storeDir, { recursive: true });
      const db = new DatabaseSync(join(storeDir, "openclaw-agent.sqlite"));
      db.exec("CREATE TABLE session_nodes (session_key TEXT PRIMARY KEY, current_session_id TEXT NOT NULL)");
      db.prepare("INSERT INTO session_nodes VALUES (?, ?)").run(
        `agent:onevtail:${target.sessionKey}`,
        "123e4567-e89b-12d3-a456-426614174000"
      );
      db.close();

      await dispatchToOpenClaw(config, makeEvent());

      const request = launchOpenClawAgentRun.mock.calls[0][0];
      expect(request.sessionKey).toBe(target.sessionKey);
      expect(request.message).toContain("> 🆔 123e4567-e89b-12d3-a456-426614174000");
      expect(request.message).not.toContain("OPENCLAW_SESSION_ID:-pending");
    } finally {
      delete process.env.OPENCLAW_AGENT_SESSIONS_ROOT;
      rmSync(sessionsRoot, { recursive: true, force: true });
    }
  });

  test("reports admission failure when the CLI process cannot start", async () => {
    launchOpenClawAgentRun.mockReturnValue({
      started: Promise.reject(new Error("ENOENT")),
      completion: Promise.resolve()
    });

    await expect(dispatchToOpenClaw(makeConfig(), makeEvent())).resolves.toEqual({
      accepted: false,
      succeededAgents: [],
      succeededTargets: [],
      errors: [{ agent: "onevtail", error: "openclaw_cli_spawn_failed: ENOENT" }]
    });
  });
});

describe("dispatchToOpenClaw run lifecycle", () => {
  test("reports the isolated session key the run was actually started with", async () => {
    const event = makeEvent();
    event.raw.payload = {
      repository: { owner: { login: "onevcat" }, name: "MeowHook" },
      issue: { number: 9, pull_request: {} }
    };
    const config = makeConfig();
    __resetConversationStoreForTests(new Date("2026-04-01T03:00:00+09:00"));
    const resolved = resolveOpenClawDispatchTarget(config, "onevtail", event);
    expect(resolved.sessionMode).toBe("sticky");

    const result = await dispatchToOpenClaw(config, event);
    const request = launchOpenClawAgentRun.mock.calls[0][0];
    expect(result.succeededTargets[0].sessionKey).toBe(request.sessionKey);
  });

  test("suffixes isolated runs per trace and reports that key", async () => {
    const config = makeConfig({ openclawAgentSessionKeys: { onevtail: "hook:meowhook:onevtail-acp" } });
    const event = makeEvent();
    event.raw.payload = { repository: { owner: { login: "onevcat" }, name: "MeowHook" }, issue: { number: 9 } };
    vi.spyOn(await import("../src/core/conversation-session-store.js"), "resolveConversationSessionKey")
      .mockReturnValue(undefined);

    const result = await dispatchToOpenClaw(config, event);

    const request = launchOpenClawAgentRun.mock.calls[0][0];
    expect(request.sessionKey).toBe("hook:meowhook:onevtail-acp:isolated:trace_1");
    expect(result.succeededTargets[0].sessionKey).toBe(request.sessionKey);
  });

  test("cancels a live run through its CLI handle and forgets it once it completes", async () => {
    let finish!: () => void;
    const cancel = vi.fn();
    launchOpenClawAgentRun.mockReturnValue({
      started: Promise.resolve(),
      completion: new Promise<void>((resolve) => { finish = resolve; }),
      cancel
    });
    const event = makeEvent();
    event.traceId = "trace_cancel";

    await dispatchToOpenClaw(makeConfig(), event);

    expect(cancelOpenClawRun("trace_cancel", "onevtail")).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancelOpenClawRun("trace_cancel", "someone-else")).toBe(false);

    finish();
    await new Promise((resolve) => setImmediate(resolve));
    expect(cancelOpenClawRun("trace_cancel", "onevtail")).toBe(false);
  });

  test("forwards callback delivery failures with trace and agent context", async () => {
    const onCallbackDeliveryFailed = vi.fn();
    await dispatchToOpenClaw(makeConfig(), makeEvent(), { onCallbackDeliveryFailed });

    const request = launchOpenClawAgentRun.mock.calls[0][0];
    request.onCallbackDeliveryFailed("callback_rejected_http_401");

    expect(onCallbackDeliveryFailed).toHaveBeenCalledWith({
      traceId: "trace_1",
      logicalAgentId: "onevtail",
      detail: "callback_rejected_http_401"
    });
  });
});
