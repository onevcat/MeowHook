import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractTerminalHookResult } from "./terminal-hook-result.js";

const MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const KILL_GRACE_MS = 60_000;
const CALLBACK_RETRY_DELAYS_MS = [0, 1_000, 2_000] as const;

type OpenClawCliEnvelope = {
  ok?: boolean;
  status?: string;
  final?: string;
  payloads?: Array<{ text?: string }>;
  result?: {
    payloads?: Array<{ text?: string }>;
    meta?: { finalAssistantVisibleText?: string };
  };
  error?: string | { message?: string; type?: string; kind?: string };
};

export type OpenClawCliProcessResult = {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
};

export type OpenClawCliOutcome = {
  ok: boolean;
  summary?: string;
  error?: string;
  outputText?: string;
};

export type OpenClawCliRunParams = {
  cliPath: string;
  agentId: string;
  sessionKey: string;
  message: string;
  timeoutSeconds: number;
  callbackUrl: string;
  callbackToken: string;
  callbackBody: Record<string, unknown>;
  requireTerminalResult?: boolean;
  /** Invoked once when every callback delivery attempt failed; the watchdog remains the final fallback. */
  onCallbackDeliveryFailed?: (detail: string) => void;
};

export type OpenClawCliRunHandle = {
  started: Promise<void>;
  completion: Promise<void>;
  cancel: () => void;
};

function finalText(envelope: OpenClawCliEnvelope): string {
  if (typeof envelope.final === "string") return envelope.final;
  const payloadText = (envelope.payloads ?? envelope.result?.payloads ?? [])
    .map((payload) => payload.text)
    .filter((text): text is string => typeof text === "string")
    .join("\n");
  return payloadText || envelope.result?.meta?.finalAssistantVisibleText || "";
}

function hardFailure(input: OpenClawCliProcessResult, envelope: OpenClawCliEnvelope): string | null {
  const status = envelope.status?.trim().toLowerCase();
  if (status === "timeout" || input.exitCode === 2) return "openclaw_cli_timeout";
  if (status === "cancelled" || status === "aborted") return `openclaw_cli_${status}`;
  if (status === "in_flight") return "openclaw_cli_in_flight";
  if (input.signal) return `openclaw_cli_signal_${input.signal.toLowerCase()}`;
  if (input.exitCode === null) return "openclaw_cli_missing_exit_status";
  return null;
}

export function interpretOpenClawCliResult(
  input: OpenClawCliProcessResult,
  options: { requireTerminalResult?: boolean } = {},
): OpenClawCliOutcome {
  if (!input.stdout.trim()) {
    return { ok: false, error: "openclaw_cli_empty_output" };
  }

  let envelope: OpenClawCliEnvelope;
  try {
    const parsed = JSON.parse(input.stdout) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: "openclaw_cli_invalid_json" };
    }
    envelope = parsed as OpenClawCliEnvelope;
  } catch {
    return { ok: false, error: "openclaw_cli_invalid_json" };
  }

  const outputText = finalText(envelope);
  const hardError = hardFailure(input, envelope);
  if (hardError) {
    return { ok: false, error: hardError, ...(outputText ? { outputText } : {}) };
  }

  if (options.requireTerminalResult === false) {
    const status = envelope.status?.trim().toLowerCase();
    const ok = envelope.ok !== false && status !== "error" && input.exitCode === 0;
    return {
      ok,
      ...(outputText ? { summary: outputText.slice(0, 2_000), outputText } : {}),
      ...(!ok ? { error: "openclaw_cli_error" } : {}),
    };
  }

  const terminal = extractTerminalHookResult(outputText);
  if (!terminal) {
    return {
      ok: false,
      error: "missing_terminal_hook_result",
      ...(outputText ? { outputText } : {}),
    };
  }

  return terminal.status === "ok"
    ? { ok: true, summary: terminal.summary, outputText }
    : {
        ok: false,
        summary: terminal.summary,
        error: terminal.error ?? terminal.summary,
        outputText,
      };
}

function collectProcessResult(
  child: ReturnType<typeof spawn>,
  timeoutSeconds: number,
): Promise<OpenClawCliProcessResult> {
  return new Promise((resolve) => {
    let stdout: Buffer = Buffer.alloc(0);
    let stderr: Buffer = Buffer.alloc(0);
    let finished = false;
    let killTimer: NodeJS.Timeout | undefined;
    const timeoutTimer = setTimeout(
      () => {
        child.kill("SIGTERM");
        killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
        killTimer.unref();
      },
      (timeoutSeconds + 30) * 1_000,
    );
    timeoutTimer.unref();

    const append = (current: Buffer, chunk: Buffer | string, maxBytes: number): Buffer => {
      const next = Buffer.concat([current, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
      if (next.length <= maxBytes) return next;
      child.kill("SIGTERM");
      return next.subarray(0, maxBytes);
    };
    child.stdout?.on("data", (chunk) => {
      stdout = append(stdout, chunk, MAX_STDOUT_BYTES);
    });
    child.stderr?.on("data", (chunk) => {
      stderr = append(stderr, chunk, MAX_STDERR_BYTES);
    });
    child.once("close", (exitCode, signal) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      resolve({
        stdout: stdout.toString("utf8"),
        stderr: stderr.toString("utf8"),
        exitCode,
        signal,
      });
    });
    child.once("error", () => {
      if (finished) return;
      finished = true;
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      resolve({
        stdout: stdout.toString("utf8"),
        stderr: stderr.toString("utf8"),
        exitCode: null,
        signal: null,
      });
    });
  });
}

export async function postCallback(
  params: OpenClawCliRunParams,
  outcome: OpenClawCliOutcome,
): Promise<{ delivered: true } | { delivered: false; detail: string }> {
  const body = {
    ...params.callbackBody,
    ok: outcome.ok,
    ...(outcome.summary ? { summary: outcome.summary } : {}),
    ...(outcome.error ? { error: outcome.error } : {}),
    ...(outcome.outputText ? { outputText: outcome.outputText } : {}),
  };
  let detail = "callback_not_attempted";
  for (const delayMs of CALLBACK_RETRY_DELAYS_MS) {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    try {
      const response = await fetch(params.callbackUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-meowhook-callback-token": params.callbackToken,
        },
        body: JSON.stringify(body),
      });
      if (response.ok) return { delivered: true };
      detail = `callback_rejected_http_${response.status}`;
    } catch (error) {
      // Retry boundedly; the existing MeowHook watchdog remains the final fallback.
      detail = `callback_request_failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return { delivered: false, detail };
}

export function launchOpenClawAgentRun(params: OpenClawCliRunParams): OpenClawCliRunHandle {
  const promptDir = mkdtempSync(join(tmpdir(), "meowhook-openclaw-"));
  const promptPath = join(promptDir, "prompt.txt");
  writeFileSync(promptPath, params.message, { encoding: "utf8", mode: 0o600 });
  const child = spawn(
    params.cliPath,
    [
      "agent",
      "--agent",
      params.agentId,
      "--session-key",
      params.sessionKey,
      "--message-file",
      promptPath,
      "--timeout",
      String(params.timeoutSeconds),
      "--json",
    ],
    { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  );
  const processResult = collectProcessResult(child, params.timeoutSeconds);
  const started = new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", (error) => reject(error));
  });
  const completion = started
    .then(async () => {
      const outcome = interpretOpenClawCliResult(await processResult, {
        requireTerminalResult: params.requireTerminalResult,
      });
      const delivery = await postCallback(params, outcome);
      if (!delivery.delivered) params.onCallbackDeliveryFailed?.(delivery.detail);
    })
    .catch(() => undefined)
    .finally(() => rmSync(promptDir, { recursive: true, force: true }));
  return { started, completion, cancel: () => child.kill("SIGTERM") };
}
