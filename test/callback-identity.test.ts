import { describe, expect, test } from "vitest";
import { resolveLogicalAgentIdFromCallback } from "../src/core/callback-identity.js";

describe("resolveLogicalAgentIdFromCallback", () => {
  test("prefers logicalAgentId when callback came from remapped execution backend", () => {
    expect(resolveLogicalAgentIdFromCallback({
      agent: "claude",
      logicalAgentId: "onevtail"
    })).toBe("onevtail");
  });

  test("falls back to callback agent when logicalAgentId is absent", () => {
    expect(resolveLogicalAgentIdFromCallback({
      agent: "onevpaw"
    })).toBe("onevpaw");
  });

  test("ignores blank logicalAgentId", () => {
    expect(resolveLogicalAgentIdFromCallback({
      agent: "claude",
      logicalAgentId: "   "
    })).toBe("claude");
  });
});
