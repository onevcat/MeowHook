import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { resolveKnownOpenClawSessionId } from "../src/core/openclaw-session-store.js";

const AGENT = "onevpaw";
const SESSION_KEY = "hook:meowhook:onevpaw:ctx:gh:onevcat:prowl:issue:755:onevpaw:m202609";
const SESSION_ID = "a5459acd-183e-4487-9ea2-eaf088d4faa3";

let root: string;

function writeSqliteStore(rows: Array<{ sessionKey: string; sessionId: string }>): void {
  const dir = join(root, AGENT, "agent");
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "openclaw-agent.sqlite"));
  db.exec(
    "CREATE TABLE session_nodes (session_key TEXT NOT NULL PRIMARY KEY, current_session_id TEXT NOT NULL, entry_json TEXT NOT NULL, updated_at INTEGER NOT NULL)"
  );
  const insert = db.prepare("INSERT INTO session_nodes VALUES (?, ?, '{}', 0)");
  for (const row of rows) insert.run(row.sessionKey, row.sessionId);
  db.close();
}

function writeLegacyJsonStore(entries: Record<string, { sessionId: string }>): void {
  const dir = join(root, AGENT, "sessions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sessions.json"), JSON.stringify(entries));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "meowhook-session-store-"));
  process.env.OPENCLAW_AGENT_SESSIONS_ROOT = root;
});

afterEach(() => {
  delete process.env.OPENCLAW_AGENT_SESSIONS_ROOT;
  rmSync(root, { recursive: true, force: true });
});

describe("resolveKnownOpenClawSessionId", () => {
  test("reads the session uuid from the OpenClaw 2026.8.1 sqlite store", () => {
    writeSqliteStore([{ sessionKey: `agent:${AGENT}:${SESSION_KEY}`, sessionId: SESSION_ID }]);

    expect(resolveKnownOpenClawSessionId(AGENT, SESSION_KEY)).toBe(SESSION_ID);
  });

  test("accepts a bare session key row in the sqlite store", () => {
    writeSqliteStore([{ sessionKey: SESSION_KEY, sessionId: SESSION_ID }]);

    expect(resolveKnownOpenClawSessionId(AGENT, SESSION_KEY)).toBe(SESSION_ID);
  });

  test("prefers the sqlite store over the legacy json store", () => {
    writeSqliteStore([{ sessionKey: `agent:${AGENT}:${SESSION_KEY}`, sessionId: SESSION_ID }]);
    writeLegacyJsonStore({ [`agent:${AGENT}:${SESSION_KEY}`]: { sessionId: "legacy-id" } });

    expect(resolveKnownOpenClawSessionId(AGENT, SESSION_KEY)).toBe(SESSION_ID);
  });

  test("falls back to the legacy json store when sqlite is absent", () => {
    writeLegacyJsonStore({ [`agent:${AGENT}:${SESSION_KEY}`]: { sessionId: "legacy-id" } });

    expect(resolveKnownOpenClawSessionId(AGENT, SESSION_KEY)).toBe("legacy-id");
  });

  test("returns undefined when the session does not exist yet", () => {
    writeSqliteStore([{ sessionKey: `agent:${AGENT}:other`, sessionId: "other-id" }]);

    expect(resolveKnownOpenClawSessionId(AGENT, SESSION_KEY)).toBeUndefined();
  });

  test("returns undefined when no store exists", () => {
    expect(resolveKnownOpenClawSessionId(AGENT, SESSION_KEY)).toBeUndefined();
    expect(resolveKnownOpenClawSessionId(AGENT, "   ")).toBeUndefined();
  });
});
