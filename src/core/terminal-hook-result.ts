export type ParsedTerminalHookResult = {
  status: "ok" | "failed";
  summary: string;
  error?: string;
};

const HOOK_RESULT_OPEN_TAG = "<openclaw_hook_result>";
const HOOK_RESULT_CLOSE_TAG = "</openclaw_hook_result>";

export function extractTerminalHookResult(text?: string): ParsedTerminalHookResult | null {
  if (typeof text !== "string" || !text.trim()) {
    return null;
  }

  const openIndex = text.lastIndexOf(HOOK_RESULT_OPEN_TAG);
  if (openIndex < 0) {
    return null;
  }
  const closeIndex = text.indexOf(HOOK_RESULT_CLOSE_TAG, openIndex + HOOK_RESULT_OPEN_TAG.length);
  if (closeIndex < 0) {
    return null;
  }

  const jsonText = text.slice(openIndex + HOOK_RESULT_OPEN_TAG.length, closeIndex).trim();
  if (!jsonText) {
    return null;
  }

  try {
    const parsed = JSON.parse(jsonText) as {
      status?: unknown;
      summary?: unknown;
      error?: unknown;
    };
    if (parsed.status !== "ok" && parsed.status !== "failed") {
      return null;
    }
    if (typeof parsed.summary !== "string" || !parsed.summary.trim()) {
      return null;
    }
    if (parsed.error !== undefined && (typeof parsed.error !== "string" || !parsed.error.trim())) {
      return null;
    }

    return {
      status: parsed.status,
      summary: parsed.summary.trim(),
      ...(typeof parsed.error === "string" && parsed.error.trim()
        ? { error: parsed.error.trim() }
        : {})
    };
  } catch {
    return null;
  }
}

export function applyTerminalHookVerdict<T extends {
  ok: boolean;
  error?: string;
  summary?: string;
  outputText?: string;
}>(payload: T): T {
  const terminalResult = extractTerminalHookResult(payload.outputText ?? payload.summary);
  if (!terminalResult) {
    return payload;
  }

  if (terminalResult.status === "ok") {
    return {
      ...payload,
      ok: true,
      summary: terminalResult.summary,
      error: undefined
    };
  }

  return {
    ...payload,
    ok: false,
    summary: terminalResult.summary,
    error: terminalResult.error ?? payload.error ?? terminalResult.summary
  };
}
