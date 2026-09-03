import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AppConfig } from "../config.js";

const execFileAsync = promisify(execFile);

export async function cancelOpenClawTask(config: AppConfig, sessionKey: string): Promise<void> {
  if (!sessionKey.trim()) throw new Error("missing_openclaw_session_key");
  try {
    await execFileAsync(config.openclawCliPath, ["tasks", "cancel", sessionKey], {
      timeout: 15_000,
      maxBuffer: 64 * 1024,
      windowsHide: true
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`openclaw_cancel_failed: ${detail}`);
  }
}
