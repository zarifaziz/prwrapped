// Read-only SQLite with zero dependencies: Node's built-in node:sqlite (unflagged from Node 22.13 and 23.4),
// else the sqlite3 command-line tool. Both read a private temporary copy, because opening the user's database
// in place, even read-only, can create or touch its -wal and -shm files, and the sqlite3 tool cannot open a
// cleanly closed WAL database read-only at all.
import { execFileSync } from "node:child_process";
import { closeSync, constants, copyFileSync, existsSync, lstatSync, mkdtempSync, openSync, readdirSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { constants as os, tmpdir } from "node:os";
import { join } from "node:path";
import { program } from "../program.js";

// The largest real stores seen are a few hundred MB; past this, copying and scanning would take minutes.
// An object so tests can lower the limit instead of writing a gigabyte.
export const SQLITE_LIMITS = { maxBytes: 1024 ** 3 };

// Errors carry only a code, never SQLite's message, which can quote the SQL or the data.
const fail = (code) => Object.assign(new Error(`SQLite read failed (${code})`), { code });
const classify = (text) => (/no such (table|column)|no such function/i.test(String(text)) ? "layout" : "read");

export async function openWithNode(copy) {
  let DatabaseSync;
  // Node 22.13 to 22.x warns that node:sqlite is experimental when it loads, in the middle of the progress line.
  // Only that one warning is dropped, and only while the module loads.
  const emit = process.emitWarning;
  process.emitWarning = function (warning, ...rest) {
    const type = typeof rest[0] === "string" ? rest[0] : rest[0]?.type;
    if (type === "ExperimentalWarning" && /^SQLite is an experimental feature/.test(String(warning?.message ?? warning))) return;
    return emit.call(this, warning, ...rest);
  };
  try { ({ DatabaseSync } = await import("node:sqlite")); } catch { return null; } finally { process.emitWarning = emit; }
  const db = new DatabaseSync(copy);
  try { db.exec("PRAGMA query_only = ON"); } catch (e) { try { db.close(); } catch {} throw e; }
  return {
    via: "node:sqlite",
    all(sql) {
      // Rows come back with a null prototype; spread them so callers get plain objects.
      try { return db.prepare(sql).all().map((row) => ({ ...row })); } catch (e) { throw fail(classify(e?.message)); }
    },
    close: () => db.close(),
  };
}

// -json arrived in sqlite3 3.33.0; an older tool would fail every query. Matched on any line, because the
// user's sqliterc runs for -version too and can print first.
const hasJson = (version) => {
  const m = /^(\d+)\.(\d+)\.\d/m.exec(String(version));
  return !!m && (Number(m[1]) > 3 || (Number(m[1]) === 3 && Number(m[2]) >= 33));
};

export function openWithCli(copy, dir) {
  // Windows runs a program found in the current folder before one on PATH, so a cloned repo could plant
  // sqlite3.exe. There, only node:sqlite reads.
  if (process.platform === "win32") return null;
  const bin = program("sqlite3");
  if (!bin) return null;
  let version;
  try { version = execFileSync(bin, ["-version"], { stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }); } catch { return null; }
  if (!hasJson(version)) return null;
  // An empty init file keeps the user's ~/.sqliterc (which could add output) out of the JSON.
  const init = join(dir, "init");
  writeFileSync(init, "");
  const out = join(dir, "out.json");
  return {
    via: "sqlite3",
    all(sql) {
      // Output goes to a file in the private folder and is parsed one row per line, so no result has to fit
      // in a single string or a pipe buffer. No -bail: combined with -cmd it silently drops the query's output.
      const fd = openSync(out, "w", 0o600);
      try {
        execFileSync(bin, ["-init", init, "-json", "-cmd", "PRAGMA query_only = ON", copy, sql], { timeout: 120000, stdio: ["ignore", fd, "pipe"], maxBuffer: 1024 * 1024 });
      } catch (e) {
        throw fail(e?.code === "ETIMEDOUT" || e?.signal ? "timeout" : classify(e?.stderr));
      } finally { closeSync(fd); }
      return jsonRows(out);
    },
    close() {},
  };
}

// sqlite3 -json prints `[{...},` then `{...},` ... `{...}]`, one row per line (newlines in values are escaped).
function jsonRows(file) {
  const rows = [], fd = openSync(file, "r"), chunk = Buffer.alloc(1 << 20);
  let rest = Buffer.alloc(0);
  const row = (buf) => {
    let s = buf.toString("utf8");
    if (s.startsWith("[")) s = s.slice(1);
    if (s.endsWith(",") || s.endsWith("]")) s = s.slice(0, -1);
    if (!s) return;
    // JSON.parse's message quotes the text around the error, which here is row data.
    try { rows.push(JSON.parse(s)); } catch { throw fail("read"); }
  };
  try {
    for (let n; (n = readSync(fd, chunk, 0, chunk.length, null)) > 0;) {
      let buf = Buffer.concat([rest, chunk.subarray(0, n)]), i;
      while ((i = buf.indexOf(10)) >= 0) { row(buf.subarray(0, i)); buf = buf.subarray(i + 1); }
      rest = Buffer.from(buf);
    }
    if (rest.length) row(rest);
  } finally { closeSync(fd); }
  return rows;
}

// Every temporary folder still open. Removed on exit and on Ctrl+C or a kill, so the private copy of an agent's
// database does not outlive the process; the listeners exist only while a folder does.
const live = new Set();
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
const removeDir = (dir) => { try { rmSync(dir, { recursive: true, force: true }); } catch {} };
const removeAll = () => { for (const d of live) removeDir(d); live.clear(); };
function onSignal(sig) {
  removeAll();
  unhook();
  // Node skips its default exit while any listener is attached. With ours gone and none left, raising the signal
  // again ends the process from it, as it would have without us; any other listener already ran and decides.
  if (process.listenerCount(sig) > 0) return;
  try { process.kill(process.pid, sig); } catch { process.exit(128 + (os.signals[sig] ?? 0)); }
}
function hook() { process.on("exit", removeAll); for (const s of SIGNALS) process.on(s, onSignal); }
function unhook() { process.off("exit", removeAll); for (const s of SIGNALS) process.off(s, onSignal); }
function track(dir) { if (!live.size) hook(); live.add(dir); }
// Never throws: a folder that cannot be removed now (EBUSY on Windows) is left for the next run's sweep.
function release(dir) { removeDir(dir); live.delete(dir); if (!live.size) unhook(); }

// mkdtemp appends six letters or digits.
const OURS = /^shipyear-sqlite-[A-Za-z0-9]{6}$/;
const STALE_MS = 60 * 60 * 1000;

// Removes folders a killed run left behind. Only this user's own real folders (lstat, so a symlink is never
// followed), and only old ones, so another Shipyear run's open copy is not pulled from under it.
function sweep() {
  try {
    const base = tmpdir(), now = Date.now(), uid = process.getuid?.();
    for (const name of readdirSync(base)) {
      const p = join(base, name);
      if (!OURS.test(name) || live.has(p)) continue;
      try {
        const st = lstatSync(p);
        if (st.isDirectory() && (uid === undefined || st.uid === uid) && now - st.mtimeMs > STALE_MS) rmSync(p, { recursive: true, force: true });
      } catch {}
    }
  } catch {}
}

// What another process changes when it checkpoints or starts the WAL over: the database's size and mtime, and
// the salt in the WAL header (bytes 16 to 23), which SQLite rewrites each time the WAL restarts.
function fingerprint(path) {
  const st = statSync(path);
  let salt = "no wal", fd;
  try { fd = openSync(`${path}-wal`, "r"); } catch (e) { if (e?.code !== "ENOENT") throw e; }
  if (fd !== undefined) {
    try { const b = Buffer.alloc(8); salt = b.subarray(0, readSync(fd, b, 0, 8, 16)).toString("hex"); } finally { closeSync(fd); }
  }
  return `${st.size}:${st.mtimeMs}:${salt}`;
}

const cloneFile = (from, to) => copyFileSync(from, to, constants.COPYFILE_FICLONE);

// The database and its -wal are copied one after the other, so a checkpoint in between would pair an old
// database with a newer WAL and silently lose rows. A copy counts only if nothing changed while it was taken.
// The -shm index is left behind on purpose: SQLite rebuilds it from the -wal.
function copyConsistent(path, copy, copyFile) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = fingerprint(path);
    copyFile(path, copy);
    rmSync(`${copy}-wal`, { force: true });
    if (existsSync(`${path}-wal`)) copyFile(`${path}-wal`, `${copy}-wal`);
    if (fingerprint(path) === before) return true;
  }
  return false;
}

// Returns { db } reading a private copy of the database at path, or { problem } saying why there is none:
// "too-large", "copy-failed", "busy" or "no-reader". db.close() deletes the copy and never throws.
// copyFile is for tests that change the database between the two copies.
export async function openSqlite(path, readers = [openWithNode, openWithCli], copyFile = cloneFile) {
  sweep();
  let size = 0;
  try { for (const p of [path, `${path}-wal`]) if (existsSync(p)) size += statSync(p).size; } catch { return { problem: "copy-failed" }; }
  if (size > SQLITE_LIMITS.maxBytes) return { problem: "too-large" };
  let dir = null;
  const cleanup = () => { if (dir) release(dir); };
  try {
    dir = mkdtempSync(join(tmpdir(), "shipyear-sqlite-"));
    track(dir);
    const copy = join(dir, "db.sqlite");
    if (!copyConsistent(path, copy, copyFile)) { cleanup(); return { problem: "busy" }; }
    for (const open of readers) {
      let db = null;
      try { db = await open(copy, dir); } catch {}
      if (db) return { db: { ...db, close() { try { db.close(); } catch {} cleanup(); } } };
    }
    cleanup();
    return { problem: "no-reader" };
  } catch {
    cleanup();
    return { problem: "copy-failed" };
  }
}

const fmtBytes = (n) => (n >= 1024 ** 3 ? `${n / 1024 ** 3} GB` : `${n / 1024 ** 2} MB`);

// One note for a store that could not be read. what: "OpenCode's database"; then: what was done instead.
export function sqliteNote(what, problem, then = "") {
  const why = {
    "too-large": `is larger than ${fmtBytes(SQLITE_LIMITS.maxBytes)} and was skipped`,
    "copy-failed": "could not be copied to a private temporary folder for reading",
    busy: "was being written while it was copied and could not be read consistently",
    "no-reader": process.platform === "win32"
      ? "was found but no SQLite reader is available (on Windows, reading it needs Node 22.13 or later)"
      : "was found but no SQLite reader is available (needs Node 22.13+ or sqlite3 3.33+)",
    layout: "has a layout this reader does not know",
    timeout: "took too long to read",
  };
  return `${what} ${Object.hasOwn(why, problem) ? why[problem] : "could not be read"}${then}.`;
}

export function tableNames(db) {
  return new Set(db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name));
}

export function columnNames(db, table) {
  return new Set(db.all(`PRAGMA table_info(${table})`).map((r) => r.name));
}

// A JSON column or json_each value, or NULL when it is not valid JSON. json_extract and json_each raise an error on
// invalid JSON, which would fail the whole query; on NULL they give NULL or no rows, so one bad row is skipped.
export const json = (col) => `(CASE WHEN json_valid(${col}) THEN ${col} END)`;

// A count column or expression, or 0 unless it is a positive whole number JavaScript can hold exactly. A larger
// integer makes node:sqlite refuse the whole query, and makes sum() overflow.
export const wholeSql = (x) => `(CASE WHEN typeof(${x}) = 'integer' AND ${x} BETWEEN 1 AND 9007199254740991 THEN ${x} ELSE 0 END)`;

// Numbers are inlined into SQL because the CLI path cannot bind parameters.
export const sqlNum = (n) => (Number.isFinite(n) ? String(Math.trunc(n)) : n > 0 ? "9007199254740991" : "0");
