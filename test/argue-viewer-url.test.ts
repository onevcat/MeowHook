import { describe, expect, test } from "vitest";
import { extractViewerUrlFromArgueOutput } from "../src/core/argue/workflow.js";

describe("extractViewerUrlFromArgueOutput", () => {
  test("extracts full URL from no-open output", () => {
    const out = "https://argue.onev.cat/#v=1&d=abc123\n";
    expect(extractViewerUrlFromArgueOutput(out)).toBe("https://argue.onev.cat/#v=1&d=abc123");
  });

  test("returns last URL-looking line when extra logs exist", () => {
    const out = [
      "[debug] start",
      "https://example.com/ignore",
      "https://argue.onev.cat/#v=1&d=xyz",
      "",
    ].join("\n");

    expect(extractViewerUrlFromArgueOutput(out)).toBe("https://argue.onev.cat/#v=1&d=xyz");
  });

  test("returns null when output has no URL", () => {
    expect(extractViewerUrlFromArgueOutput("viewer failed")).toBeNull();
  });
});
