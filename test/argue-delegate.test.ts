import { afterEach, describe, expect, test, vi } from "vitest";
import type { AgentTaskInput } from "@onevcat/argue";
import type { AppConfig } from "../src/config.js";
import type { CanonicalEvent } from "../src/types.js";
import { OpenClawArgueDelegate, settleArgueTaskFromCallback } from "../src/core/argue/delegate.js";

const launchOpenClawAgentRun = vi.hoisted(() => vi.fn());
vi.mock("../src/core/openclaw-cli-runner.js", () => ({ launchOpenClawAgentRun }));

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
    ...overrides,
  };
}

function makeEvent(): CanonicalEvent {
  return {
    traceId: "trace-argue-1",
    receivedAt: new Date().toISOString(),
    source: {
      platform: "github",
      eventType: "issue_comment.created",
      signatureValid: true,
      deliveryId: "d1",
    },
    actor: { login: "onevcat" },
    routing: {
      mentionedAgents: ["onevtail", "onevpaw"],
      targetAgents: ["onevtail", "onevpaw"],
      dispatch: "parallel",
      mode: "argue",
      userPrompt: "比较两种方案",
      argue: {
        task: "比较两种方案",
        participants: ["onevtail", "onevpaw"],
      },
    },
    reply: {
      platform: "github",
      targetRef: JSON.stringify({ owner: "onevcat", repo: "MeowHook", commentId: 123 }),
    },
    raw: {
      headers: {},
      payload: {
        repository: { owner: { login: "onevcat" }, name: "MeowHook" },
        issue: { number: 9 },
      },
    },
  };
}

function makeRoundTask(): AgentTaskInput {
  return {
    kind: "round",
    sessionId: "session-1",
    requestId: "request-1",
    participantId: "onevtail",
    phase: "initial",
    round: 0,
    prompt: "输出初始观点",
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  launchOpenClawAgentRun.mockReset();
});

describe("OpenClawArgueDelegate", () => {
  test("dispatches through the Gateway-backed CLI and resolves callback outputText", async () => {
    launchOpenClawAgentRun.mockReturnValue({
      started: Promise.resolve(),
      completion: Promise.resolve(),
      cancel: vi.fn(),
    });

    const delegate = new OpenClawArgueDelegate(makeConfig(), makeEvent());
    const task = makeRoundTask();

    const dispatchResult = await delegate.dispatch(task);
    expect(dispatchResult.kind).toBe("round");
    expect(dispatchResult.participantId).toBe("onevtail");

    const request = launchOpenClawAgentRun.mock.calls[0][0];
    expect(request.agentId).toBe("onevtail");
    expect(request.sessionKey).toBe("hook:meowhook:argue:trace-argue-1:onevtail");
    expect(request.requireTerminalResult).toBe(false);
    expect(request.callbackBody.argueTaskId).toBe(dispatchResult.taskId);
    expect(request.callbackBody.taskKind).toBe("round");

    const settled = settleArgueTaskFromCallback({
      ok: true,
      argueTaskId: dispatchResult.taskId,
      outputText: JSON.stringify({
        fullResponse: "我建议先补 callback outputText，再做 parsedResult。",
        summary: "先补 outputText",
        extractedClaims: [
          {
            claimId: "c1",
            title: "先补 outputText",
            statement: "优先扩展 callback.outputText",
          },
        ],
        judgements: [],
      }),
    });

    expect(settled).toBe(true);

    const waited = await delegate.awaitResult(dispatchResult.taskId, 1000);
    expect(waited.ok).toBe(true);
    if (!waited.ok) {
      throw new Error("expected ok=true");
    }

    expect(waited.output).toMatchObject({
      kind: "round",
      output: {
        participantId: "onevtail",
        phase: "initial",
        round: 0,
        summary: "先补 outputText",
      },
    });
  });

  test("returns callback parse errors for invalid JSON", async () => {
    launchOpenClawAgentRun.mockReturnValue({
      started: Promise.resolve(),
      completion: Promise.resolve(),
      cancel: vi.fn(),
    });

    const delegate = new OpenClawArgueDelegate(makeConfig(), makeEvent());
    const dispatchResult = await delegate.dispatch(makeRoundTask());

    settleArgueTaskFromCallback({
      ok: true,
      argueTaskId: dispatchResult.taskId,
      outputText: "not json",
    });

    const waited = await delegate.awaitResult(dispatchResult.taskId, 1000);
    expect(waited.ok).toBe(false);
    expect(waited.error).toContain("No JSON object found");
  });
});
