import { describe, expect, test, beforeEach } from "vitest";
import { parseMentions, buildPrompt } from "../src/core/mentions.js";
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
