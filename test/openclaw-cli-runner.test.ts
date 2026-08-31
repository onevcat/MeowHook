import { describe, expect, test } from "vitest";
import { interpretOpenClawCliResult } from "../src/core/openclaw-cli-runner.js";

function result(overrides: Partial<Parameters<typeof interpretOpenClawCliResult>[0]> = {}) {
  return interpretOpenClawCliResult({
    stdout: JSON.stringify({
      ok: true,
      status: "ok",
      final: '<openclaw_hook_result>{"status":"ok","summary":"done"}</openclaw_hook_result>',
    }),
    stderr: "",
    exitCode: 0,
    signal: null,
    ...overrides,
  });
}

describe("interpretOpenClawCliResult", () => {
  test("trusts a terminal marker over a soft CLI failure", () => {
    const outcome = result({ exitCode: 1 });
    expect(outcome).toMatchObject({ ok: true, summary: "done" });
    expect(outcome).not.toHaveProperty("error");
  });

  test("reads the Gateway-backed nested result envelope", () => {
    expect(result({
      stdout: JSON.stringify({
        runId: "run-1",
        status: "ok",
        result: {
          payloads: [
            {
              text: '<openclaw_hook_result>{"status":"ok","summary":"gateway done"}</openclaw_hook_result>',
            },
          ],
        },
      }),
    })).toMatchObject({ ok: true, summary: "gateway done" });
  });

  test("keeps hard timeout precedence over a terminal marker", () => {
    expect(result({
      exitCode: 2,
      stdout: JSON.stringify({
        ok: false,
        status: "timeout",
        final: '<openclaw_hook_result>{"status":"ok","summary":"late"}</openclaw_hook_result>',
      }),
    })).toMatchObject({
      ok: false,
      error: "openclaw_cli_timeout",
    });
  });

  test("fails closed when final output has no terminal marker", () => {
    expect(result({ stdout: JSON.stringify({ ok: true, status: "ok", final: "ordinary final" }) }))
      .toMatchObject({ ok: false, error: "missing_terminal_hook_result" });
  });

  test("returns raw final output for structured argue tasks", () => {
    const output = '{"kind":"round","output":{"summary":"done"}}';
    expect(interpretOpenClawCliResult({
      stdout: JSON.stringify({ ok: true, status: "ok", final: output }),
      stderr: "",
      exitCode: 0,
      signal: null,
    }, { requireTerminalResult: false })).toMatchObject({
      ok: true,
      outputText: output,
    });
  });

  test("does not guess after invalid JSON or transport loss", () => {
    expect(result({ stdout: "not-json", exitCode: 1 })).toMatchObject({
      ok: false,
      error: "openclaw_cli_invalid_json",
    });
    expect(result({ stdout: "", stderr: "gateway connection closed", exitCode: 1 })).toMatchObject({
      ok: false,
      error: "openclaw_cli_empty_output",
    });
  });
});
