import { describe, expect, test } from "vitest";
import {
  agentToGithubLogin,
  buildCiAutofixLifecycleComment
} from "../src/core/ci-autofix-lifecycle.js";

describe("ci autofix lifecycle comment", () => {
  const target = {
    owner: "onevcat",
    repo: "MeowHook",
    workflowRunId: 9527,
    workflowUrl: "https://github.com/onevcat/MeowHook/actions/runs/9527",
    headBranch: "feature/auto-fix",
    headSha: "abcdef0123456789",
    pullRequestNumbers: [12]
  };

  test("maps main to onevclaw for GitHub-facing identity", () => {
    expect(agentToGithubLogin("main")).toBe("onevclaw");
    expect(agentToGithubLogin("onevpaw")).toBe("onevpaw");
  });

  test("builds started lifecycle comment", () => {
    const body = buildCiAutofixLifecycleComment({
      traceId: "trace_1",
      agent: "main",
      target,
      status: "started"
    });

    expect(body).toContain("🤖 **onevclaw** is investigating this CI failure.");
    expect(body).toContain("[#9527](https://github.com/onevcat/MeowHook/actions/runs/9527)");
    expect(body).toContain("`feature/auto-fix` @ `abcdef012345`");
    expect(body).toContain("- Status: in progress");
    expect(body).toContain("trace_1");
  });

  test("builds final lifecycle comment with local path redaction", () => {
    const body = buildCiAutofixLifecycleComment({
      traceId: "trace_2",
      agent: "onevpaw",
      target,
      status: "succeeded",
      summary: "Fixed swiftlint issue at /Users/onevcat/Projects/Prowl/File.swift\nKept multiline discussion."
    });

    expect(body).toContain("✅ **onevpaw** completed this CI auto-fix task.");
    expect(body).toContain("- Status: completed");
    expect(body).toContain("- Summary: Fixed swiftlint issue at [local path]");
    expect(body).toContain("Kept multiline discussion.");
    expect(body).not.toContain("/Users/onevcat");
    expect(body).toContain("trace_2");
  });
});
