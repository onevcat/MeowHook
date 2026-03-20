import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function readSecretValue(value?: string, filePath?: string): string | undefined {
  if (value && value.trim().length > 0) return value.trim();
  if (!filePath) return undefined;
  const resolved = expandHome(filePath.trim());
  const raw = fs.readFileSync(resolved, "utf8").trim();
  return raw.length > 0 ? raw : undefined;
}

export function expandHome(input: string): string {
  if (input === "~") return os.homedir();
  if (input.startsWith("~/")) return path.join(os.homedir(), input.slice(2));
  return input;
}
