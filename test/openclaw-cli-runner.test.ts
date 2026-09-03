import { afterEach, describe, expect, test, vi } from "vitest";
import { interpretOpenClawCliResult, postCallback } from "../src/core/openclaw-cli-runner.js";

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

describe("postCallback", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function params() {
    return {
      cliPath: "openclaw",
      agentId: "main",
      sessionKey: "hook:meowhook:main",
      message: "do it",
      timeoutSeconds: 60,
      callbackUrl: "http://127.0.0.1:4310/callbacks/agent-status",
      callbackToken: "callback-token",
      callbackBody: { traceId: "trace-1", agent: "main" },
    };
  }

  test("sends the token in the header MeowHook validates", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    await expect(postCallback(params(), { ok: true, summary: "done" })).resolves.toEqual({ delivered: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:4310/callbacks/agent-status");
    expect(init.headers).toMatchObject({ "x-meowhook-callback-token": "callback-token" });
    expect(init.headers).not.toHaveProperty("authorization");
    expect(JSON.parse(String(init.body))).toMatchObject({
      traceId: "trace-1",
      agent: "main",
      ok: true,
      summary: "done",
    });
  });

  test("retries a bounded number of times when the callback is rejected", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 401 });
    vi.stubGlobal("fetch", fetchMock);

    const pending = postCallback(params(), { ok: false, error: "boom" });
    await vi.runAllTimersAsync();
    const delivery = await pending;
    vi.useRealTimers();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(delivery).toEqual({ delivered: false, detail: "callback_rejected_http_401" });
  });

  test("reports the last network error when the callback never connects", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));

    const pending = postCallback(params(), { ok: true });
    await vi.runAllTimersAsync();
    const delivery = await pending;
    vi.useRealTimers();

    expect(delivery).toEqual({ delivered: false, detail: "callback_request_failed: ECONNREFUSED" });
  });
});
