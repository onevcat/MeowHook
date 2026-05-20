import { describe, expect, test } from "vitest";
import { applyTerminalHookVerdict, extractTerminalHookResult } from "../src/core/terminal-hook-result.js";

describe("extractTerminalHookResult", () => {
  test("parses the last terminal hook result block", () => {
    const parsed = extractTerminalHookResult([
      "<openclaw_hook_result>",
      "{\"status\":\"failed\",\"summary\":\"old\"}",
      "</openclaw_hook_result>",
      "Recovered.",
      "<openclaw_hook_result>",
      "{\"status\":\"ok\",\"summary\":\"Posted the PR comment.\"}",
      "</openclaw_hook_result>"
    ].join("\n"));

    expect(parsed).toEqual({
      status: "ok",
      summary: "Posted the PR comment."
    });
  });

  test("ignores missing or malformed terminal blocks", () => {
    expect(extractTerminalHookResult("plain text")).toBeNull();
    expect(extractTerminalHookResult("<openclaw_hook_result>{}</openclaw_hook_result>")).toBeNull();
  });
});

describe("applyTerminalHookVerdict", () => {
  test("lets the final terminal ok verdict override a conservative OpenClaw callback failure", () => {
    const normalized = applyTerminalHookVerdict({
      traceId: "trace-1",
      agent: "onevclaw",
      ok: false,
      error: "push_failed",
      summary: "runtime reported error",
      outputText: [
        "Recovered after a failed command.",
        "<openclaw_hook_result>",
        "{\"status\":\"ok\",\"summary\":\"Opened PR #324 and posted the follow-up.\"}",
        "</openclaw_hook_result>"
      ].join("\n")
    });

    expect(normalized).toMatchObject({
      ok: true,
      summary: "Opened PR #324 and posted the follow-up."
    });
    expect(normalized.error).toBeUndefined();
  });

  test("keeps terminal failed verdicts failed", () => {
    const normalized = applyTerminalHookVerdict({
      ok: true,
      summary: "runtime ok",
      outputText: [
        "<openclaw_hook_result>",
        "{\"status\":\"failed\",\"summary\":\"Could not push the branch.\",\"error\":\"push_failed\"}",
        "</openclaw_hook_result>"
      ].join("\n")
    });

    expect(normalized).toMatchObject({
      ok: false,
      summary: "Could not push the branch.",
      error: "push_failed"
    });
  });
});
