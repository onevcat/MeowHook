import { describe, expect, test, beforeEach } from "vitest";
import { parseMentions, buildPrompt, parseArgueCommand, stripMentions } from "../src/core/mentions.js";
import { checkWhitelist } from "../src/core/auth.js";
import { isDuplicate, __resetIdempotencyForTests } from "../src/core/idempotency.js";

describe("mentions", () => {
  test("parse mentions with dedupe", () => {
    const mentions = parseMentions("@onevtail hi @onevclaw and @onevtail again");
    expect(mentions).toEqual(["onevtail", "onevclaw"]);
  });

  test("build prompt removes mentioned agents", () => {
    const prompt = buildPrompt("@onevtail 帮我看看 @onevclaw 这个 PR", ["onevtail", "onevclaw"]);
    expect(prompt).toBe("帮我看看 这个 PR");
  });

  test("stripMentions keeps line breaks for command parsing", () => {
    const prompt = stripMentions("@onevtail /argue\ntask: 给出方案\naction: 执行", ["onevtail"]);
    expect(prompt).toBe(" /argue\ntask: 给出方案\naction: 执行");
  });

  test("parse /argue command with task/action/threshold", () => {
    const parsed = parseArgueCommand("/argue\ntask: 比较两种 CI 修复方案\naction: 输出最终执行步骤\nthreshold: 0.75");
    expect(parsed).toEqual({
      task: "比较两种 CI 修复方案",
      action: "输出最终执行步骤",
      threshold: 0.75
    });
  });

  test("parse /argue inline text as task", () => {
    const parsed = parseArgueCommand("/argue 请先辩论是否需要回滚");
    expect(parsed).toEqual({ task: "请先辩论是否需要回滚" });
  });

  test("does not parse /argue inside path text", () => {
    const parsed = parseArgueCommand("README 和 skills/argue/SKILL.md 都要更新");
    expect(parsed).toBeNull();
  });

  test("requires whitespace after /argue token", () => {
    const parsed = parseArgueCommand("/argue看一下这个问题");
    expect(parsed).toBeNull();
  });

  test("parse action block with multiline content", () => {
    const parsed = parseArgueCommand(["/argue", "task: 先判断是否需要回滚", "action: 输出 patch list", "并给出验证步骤"].join("\n"));
    expect(parsed).toEqual({
      task: "先判断是否需要回滚",
      action: "输出 patch list\n并给出验证步骤"
    });
  });
});

describe("auth", () => {
  test("whitelist allows configured user", () => {
    expect(checkWhitelist("onevcat", ["onevcat"]).allowed).toBe(true);
  });

  test("whitelist denies non configured user", () => {
    const result = checkWhitelist("someone", ["onevcat"]);
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe("not_in_whitelist");
  });
});

describe("idempotency", () => {
  beforeEach(() => {
    __resetIdempotencyForTests();
  });

  test("same key is duplicate on second call", () => {
    expect(isDuplicate("k1")).toBe(false);
    expect(isDuplicate("k1")).toBe(true);
  });

  test("different keys are not duplicates", () => {
    expect(isDuplicate("a")).toBe(false);
    expect(isDuplicate("b")).toBe(false);
  });
});
