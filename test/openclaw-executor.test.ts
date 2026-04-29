import { afterEach, describe, expect, test, vi } from "vitest";
import { dispatchToOpenClaw, resolveOpenClawDispatchTarget } from "../src/core/openclaw-executor.js";
import { __resetConversationStoreForTests } from "../src/core/conversation-session-store.js";
import type { CanonicalEvent } from "../src/types.js";
import type { AppConfig } from "../src/config.js";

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
    openclawHookUrl: "http://127.0.0.1:18789/hooks/agent",
    openclawHookToken: "hook-token",
    openclawHookTimeoutSeconds: 3600,
    openclawAgentExecutionTargets: {},
    openclawAgentSessionKeys: {},
    agentCallbackUrl: "http://127.0.0.1:4310/callbacks/agent-status",
    agentCallbackToken: "callback-token",
    barkUrl: undefined,
    alertEmailWebhookUrl: undefined,
    ...overrides
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  __resetConversationStoreForTests(new Date("2026-04-01T03:00:00+09:00"));
});

describe("resolveOpenClawDispatchTarget", () => {
  test("keeps default execution target when no override is configured", () => {
    const config = makeConfig();
    expect(resolveOpenClawDispatchTarget(config, "onevtail")).toEqual({
      logicalAgentId: "onevtail",
      executionAgentId: "onevtail",
      sessionKey: undefined
    });
  });

  test("uses dedicated ACP execution target and hook session when configured", () => {
    const config = makeConfig({
      openclawAgentExecutionTargets: { onevtail: "claude" }
    });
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
  test("sends logical onevtail through claude ACP execution target with per-thread session key", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ accepted: true })
    });
    vi.stubGlobal("fetch", fetchMock);

    const config = makeConfig({
      openclawAgentExecutionTargets: { onevtail: "claude" },
      openclawAgentSessionKeys: { onevtail: "hook:meowhook:onevtail-acp" }
    });

    const result = await dispatchToOpenClaw(config, makeEvent());

    expect(result).toEqual({
      accepted: true,
      succeededAgents: ["onevtail"],
      errors: []
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:18789/hooks/agent");
    const body = JSON.parse(String(init.body));
    expect(body.agentId).toBe("claude");
    expect(body.sessionMode).toBe("sticky");
    expect(body.sessionKey).toContain("hook:meowhook:onevtail-acp:ctx:gh:onevcat:meowhook:issue:9:onevtail:m");
    expect(body.name).toBe("MeowHook-GitHub-onevtail");
    expect(body.message).toContain("You are onevtail.");
    expect(body.message).toContain("human-facing public conversation");
    expect(body.message).toContain("Do not paste raw tool/bash output");
    expect(body.message).toContain("never include local absolute paths");
    expect(body.message).toContain("Write reply to /tmp/mh-reply.md, append the compact diagnostics footer block");
    expect(body.message).toContain("> 🧵 trace_1 · 🐾 onevtail → claude");
    expect(body.message).toContain("> 🪝 gh:onevcat:meowhook:issue:9:onevtail:m");
    const sessionIdLine = String(body.message)
      .split("\n")
      .find((line) => line.trim().startsWith("> 🆔 "));
    expect(sessionIdLine).toBeTruthy();
    expect(sessionIdLine?.trim()).toMatch(/^> 🆔 (?:\$\{OPENCLAW_SESSION_ID:-pending\}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
    expect(body.callback.body).toEqual({
      traceId: "trace_1",
      logicalAgentId: "onevtail",
      executionAgentId: "claude",
      requireTerminalHookResult: true
    });
  });

  test("keeps PR-1 and PR-2 in different sessions and resumes PR-1 when returning", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ accepted: true })
    });
    vi.stubGlobal("fetch", fetchMock);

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

    const eventPr1Again = makeEvent();
    eventPr1Again.raw.payload = {
      repository: { owner: { login: "onevcat" }, name: "Prowl" },
      issue: { number: 140, pull_request: {} }
    };

    await dispatchToOpenClaw(config, eventPr1);
    await dispatchToOpenClaw(config, eventPr2);
    await dispatchToOpenClaw(config, eventPr1Again);

    const first = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
    const second = JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body));
    const third = JSON.parse(String((fetchMock.mock.calls[2] as [string, RequestInit])[1].body));

    expect(first.sessionKey).toBe(third.sessionKey);
    expect(first.sessionKey).not.toBe(second.sessionKey);
  });
});
