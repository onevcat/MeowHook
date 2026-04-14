import { describe, expect, test } from "vitest";
import type { ArgueResult } from "@onevcat/argue";
import type { CanonicalEvent } from "../src/types.js";
import { renderArgueSummary, renderOpenReportLink } from "../src/core/argue/workflow.js";

function makeEvent(): CanonicalEvent {
  return {
    traceId: "trace-summary-1",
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
      userPrompt: "task",
      argue: {
        task: "task",
        participants: ["onevtail", "onevpaw"],
      },
    },
    reply: {
      platform: "github",
      targetRef: JSON.stringify({ owner: "onevcat", repo: "MeowHook", commentId: 1 }),
    },
    raw: { headers: {}, payload: {} },
  };
}

function makeResult(): ArgueResult {
  return {
    requestId: "r1",
    sessionId: "s1",
    status: "consensus",
    finalClaims: [
      {
        claimId: "c1",
        title: "默认选热食",
        statement: "默认选均衡热食",
        proposedBy: ["onevtail"],
        status: "active",
      },
      {
        claimId: "c2",
        title: "便利店等效",
        statement: "时间不够时用便利店组合",
        proposedBy: ["onevpaw"],
        status: "active",
      },
    ],
    claimResolutions: [
      {
        claimId: "c1",
        status: "resolved",
        acceptCount: 2,
        rejectCount: 0,
        totalVoters: 2,
        votes: [
          { participantId: "onevtail", claimId: "c1", vote: "accept" },
          { participantId: "onevpaw", claimId: "c1", vote: "accept" },
        ],
      },
      {
        claimId: "c2",
        status: "resolved",
        acceptCount: 2,
        rejectCount: 0,
        totalVoters: 2,
        votes: [
          { participantId: "onevtail", claimId: "c2", vote: "accept" },
          { participantId: "onevpaw", claimId: "c2", vote: "accept" },
        ],
      },
    ],
    representative: {
      participantId: "onevtail",
      reason: "top-score",
      score: 88,
      speech: "代表发言",
    },
    scoreboard: [
      { participantId: "onevtail", total: 88, byRound: [{ round: 0, score: 88 }] },
      { participantId: "onevpaw", total: 81, byRound: [{ round: 0, score: 81 }] },
    ],
    eliminations: [],
    report: {
      mode: "representative",
      traceIncluded: false,
      traceLevel: "compact",
      finalSummary: "这是完整 summary 文本，不应被 MeowHook 截断。",
      representativeSpeech: "代表发言",
    },
    rounds: [
      {
        round: 0,
        outputs: [
          {
            participantId: "onevtail",
            phase: "initial",
            round: 0,
            fullResponse: "full",
            extractedClaims: [
              {
                claimId: "c1",
                title: "默认选热食",
                statement: "默认选均衡热食",
              },
            ],
            judgements: [],
            summary: "sum",
          },
        ],
      },
    ],
    metrics: {
      elapsedMs: 1,
      totalRounds: 3,
      totalTurns: 6,
      retries: 0,
      waitTimeouts: 0,
      earlyStopTriggered: false,
      globalDeadlineHit: false,
    },
  };
}

describe("renderArgueSummary", () => {
  test("hides fixed policy lines and lists all claim details", () => {
    const body = renderArgueSummary({
      event: makeEvent(),
      result: makeResult(),
      requiredResolvedRatio: 0.8,
    });

    expect(body).toContain("- Participants: @onevtail, @onevpaw");
    expect(body).toContain("### All claims");
    expect(body).toContain("Claim ID: `c1`");
    expect(body).toContain("Statement: 默认选均衡热食");
    expect(body).toContain("Claim ID: `c2`");
    expect(body).toContain("Statement: 时间不够时用便利店组合");

    expect(body).not.toContain("Claim threshold");
    expect(body).not.toContain("Resolved gate");
  });

  test("keeps full report summary text and renders standard footer style", () => {
    const body = renderArgueSummary({
      event: makeEvent(),
      result: makeResult(),
      requiredResolvedRatio: 0.8,
    });

    expect(body).toContain("这是完整 summary 文本，不应被 MeowHook 截断。");
    expect(body).toContain("> 🧵 trace-summary-1");
    expect(body).toContain("> 🐾 MeowHook Argue");
    expect(body).toContain("> ⚙️ Powered by [onevcat/argue engine](https://github.com/onevcat/argue)");
  });

  test("maps main participant to @onevclaw for github issue output", () => {
    const result = makeResult();
    result.scoreboard = [
      { participantId: "onevtail", total: 88, byRound: [{ round: 0, score: 88 }] },
      { participantId: "main", total: 81, byRound: [{ round: 0, score: 81 }] },
    ];

    const body = renderArgueSummary({
      event: makeEvent(),
      result,
      requiredResolvedRatio: 0.8,
    });

    expect(body).toContain("- Participants: @onevtail, @onevclaw");
    expect(body).not.toContain("`main`");
  });


  test("renders Open Report link label instead of exposing naked URL line", () => {
    const reportUrl = "https://argue.onev.cat/#v=1&d=abc123";
    const body = renderArgueSummary({
      event: makeEvent(),
      result: makeResult(),
      requiredResolvedRatio: 0.8,
      reportUrl,
    });

    expect(body).toContain("### Report");
    expect(body).toContain(`- 🔎 ${renderOpenReportLink(reportUrl)}`);
    expect(body).not.toContain(`- ${reportUrl}`);
  });

  test("renders action prompt as code block and prints fullResponse instead of raw json", () => {
    const result = makeResult();
    result.action = {
      actorId: "onevtail",
      status: "completed",
      summary: JSON.stringify({
        kind: "action",
        output: {
          fullResponse: "已在当前 repo 创建新 issue：#8，并贴出讨论结果。",
          summary: "已创建 issue #8",
        },
      }),
    };

    const body = renderArgueSummary({
      event: makeEvent(),
      result,
      requiredResolvedRatio: 0.8,
      actionPrompt: "在当前repo里新开一个issue，把讨论结果post到那边",
    });

    expect(body).toContain("#### Prompt");
    expect(body).toContain("```text");
    expect(body).toContain("在当前repo里新开一个issue，把讨论结果post到那边");
    expect(body).toContain("#### Result");
    expect(body).toContain("✅ 已在当前 repo 创建新 issue：#8，并贴出讨论结果。");
    expect(body).not.toContain('{"kind":"action"');
  });
});
