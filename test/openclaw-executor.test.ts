import { afterEach, describe, expect, test, vi } from "vitest";
import { dispatchToOpenClaw, resolveOpenClawDispatchTarget } from "../src/core/openclaw-executor.js";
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
      payload: {}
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
  test("sends logical onevtail through claude ACP execution target", async () => {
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
    expect(body.sessionKey).toBe("hook:meowhook:onevtail-acp");
    expect(body.name).toBe("MeowHook-GitHub-onevtail");
    expect(body.message).toContain("You are onevtail.");
    expect(body.callback.body).toEqual({
      traceId: "trace_1",
      logicalAgentId: "onevtail",
      executionAgentId: "claude"
    });
  });
});
