// Builders for fake home folders. Content is made up; field names match the real log formats.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";

export const T = (iso) => Date.parse(iso);

// Skip reasons for tests that need chmod to lock a file, or need symlinks, which these platforms do not give.
export const CANT_LOCK = process.platform === "win32" ? "chmod cannot make a file unreadable on Windows" : process.getuid?.() === 0 && "root can read any file";
export const NO_SYMLINKS = process.platform === "win32" && "creating symlinks needs extra rights on Windows";
export const ISO = (iso) => new Date(T(iso)).toISOString();

export function tmpHome(t) {
  const home = mkdtempSync(join(tmpdir(), "shipyear-harness-"));
  t?.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

export function writeFile(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export const writeJson = (path, obj) => writeFile(path, JSON.stringify(obj));
export const writeJsonl = (path, rows) => writeFile(path, rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n");

export const noPhrases = () => ({ absolutelyRight: 0, youreRight: 0, greatQuestion: 0, goodCatch: 0 });

// The complete object an adapter returns, with everything not given left empty.
export function result(harness, name, fields = {}) {
  return {
    harness, name,
    coverage: { promptsSince: null, promptsUntil: null, toolsSince: null, toolsUntil: null, ...fields.coverage },
    sessions: [], prompts: [], toolCalls: [], skills: [], commands: [], subagents: [], tokens: [],
    ...fields,
    phrases: { ...noPhrases(), ...fields.phrases },
    notes: fields.notes ?? [],
  };
}

export const session = (id, fields = {}) => ({ id, cwd: null, branch: null, start: null, end: null, parentId: null, model: null, ...fields });
export const prompt = (t, sessionId, cwd, text, images = 0) => ({ t: T(t), sessionId, cwd, text, images });
export const tool = (t, sessionId, name) => ({ t: T(t), sessionId, name });
export const skill = (t, name, by, path = null) => ({ t: T(t), name, by, path });
export const command = (t, name) => ({ t: T(t), name });
export const subagent = (t, sessionId, type = null) => ({ t: T(t), sessionId, type });
export const tokens = (t, sessionId, counts = {}) => ({ t: T(t), sessionId, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, unsplit: 0, ...counts });
export const coverage = (promptsSince, promptsUntil, toolsSince, toolsUntil) => ({
  promptsSince: promptsSince && T(promptsSince), promptsUntil: promptsUntil && T(promptsUntil),
  toolsSince: toolsSince && T(toolsSince), toolsUntil: toolsUntil && T(toolsUntil),
});

// Builds a fixture database with whichever SQLite is available. Returns false when there is none.
export async function makeDb(path, sql) {
  mkdirSync(dirname(path), { recursive: true });
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(path);
    db.exec(sql);
    db.close();
    return true;
  } catch {}
  try {
    execFileSync("sqlite3", [path], { input: sql, stdio: ["pipe", "ignore", "ignore"], timeout: 10000 });
    return true;
  } catch { return false; }
}

// SQL string literal for a JS value (objects become JSON text).
export const q = (v) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${(typeof v === "string" ? v : JSON.stringify(v)).replace(/'/g, "''")}'`);
export const insert = (table, rows) => rows.map((r) => `INSERT INTO ${table} (${Object.keys(r).join(", ")}) VALUES (${Object.values(r).map(q).join(", ")});`).join("\n");
