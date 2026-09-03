import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

type SessionNodeRow = { current_session_id?: unknown };
type SqliteDatabase = {
  prepare: (sql: string) => { get: (...params: string[]) => SessionNodeRow | undefined };
  close: () => void;
};
type SqliteModule = {
  DatabaseSync: new (path: string, options: { readOnly: boolean }) => SqliteDatabase;
};

// node:sqlite is only unflagged on Node >= 22.13; load lazily so older runtimes
// still fall back to the legacy JSON store instead of failing at import time.
let sqliteModule: SqliteModule | null | undefined;
function loadSqlite(): SqliteModule | null {
  if (sqliteModule !== undefined) return sqliteModule;
  try {
    sqliteModule = createRequire(import.meta.url)("node:sqlite") as SqliteModule;
  } catch {
    sqliteModule = null;
  }
  return sqliteModule;
}

export function resolveOpenClawAgentsRoot(): string {
  return process.env.OPENCLAW_AGENT_SESSIONS_ROOT?.trim() || join(homedir(), ".openclaw", "agents");
}

/**
 * Looks up the OpenClaw session UUID currently bound to a session key so the
 * diagnostics footer can show it before the run starts. Only sessions that
 * already exist can be resolved; a brand-new session is created by the run itself.
 */
export function resolveKnownOpenClawSessionId(executionAgentId: string, sessionKey?: string): string | undefined {
  const normalizedSessionKey = sessionKey?.trim();
  if (!normalizedSessionKey) return undefined;

  const normalizedAgentId = executionAgentId.trim();
  if (!normalizedAgentId) return undefined;

  const agentRoot = join(resolveOpenClawAgentsRoot(), normalizedAgentId);
  const candidateKeys = [`agent:${normalizedAgentId}:${normalizedSessionKey}`, normalizedSessionKey];

  return (
    readSessionIdFromSqlite(join(agentRoot, "agent", "openclaw-agent.sqlite"), candidateKeys)
    ?? readSessionIdFromLegacyJson(join(agentRoot, "sessions", "sessions.json"), candidateKeys)
  );
}

// OpenClaw >= 2026.8.1 keeps session state in per-agent SQLite (session_nodes).
function readSessionIdFromSqlite(storePath: string, candidateKeys: string[]): string | undefined {
  const sqlite = loadSqlite();
  if (!sqlite) return undefined;

  let db: SqliteDatabase | undefined;
  try {
    db = new sqlite.DatabaseSync(storePath, { readOnly: true });
    const statement = db.prepare("SELECT current_session_id FROM session_nodes WHERE session_key = ?");
    for (const key of candidateKeys) {
      const sessionId = normalizeSessionId(statement.get(key)?.current_session_id);
      if (sessionId) return sessionId;
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close failures on a read-only handle.
    }
  }
}

// OpenClaw < 2026.8.1 stored sessions in a JSON map keyed by session key.
function readSessionIdFromLegacyJson(storePath: string, candidateKeys: string[]): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(storePath, "utf8")) as Record<string, { sessionId?: unknown }>;
    for (const key of candidateKeys) {
      const sessionId = normalizeSessionId(parsed[key]?.sessionId);
      if (sessionId) return sessionId;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function normalizeSessionId(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
