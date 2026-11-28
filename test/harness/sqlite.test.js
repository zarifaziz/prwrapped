import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openSqlite, openWithNode, openWithCli, sqliteNote } from "../../src/harness/sqlite.js";
import * as codex from "../../src/harness/codex.js";
import * as opencode from "../../src/harness/opencode.js";
import { tmpHome, makeDb, insert, writeFile, CANT_LOCK, NO_SYMLINKS } from "./fixtures/helpers.js";
import { makeCodexHome } from "./fixtures/codex.js";
import { makeOpenCodeHome } from "./fixtures/opencode.js";

const READERS = { "node:sqlite": openWithNode, sqlite3: openWithCli };

// Every reader this machine has, so each test runs on both paths where it can.
async function readers(t) {
  const out = [];
  for (const [via, open] of Object.entries(READERS)) {
    const dir = mkdtempSync(join(tmpHome(t), "probe-"));
    writeFileSync(join(dir, "x"), "");
    const db = await Promise.resolve().then(() => open(join(dir, "x"), dir)).catch(() => null);
    db?.close();
    if (db) out.push([via, open]);
    else t.diagnostic(`${via} not available here`);
  }
  return out;
}

// A WAL-mode database closed cleanly: no -wal or -shm file next to it, which the sqlite3 tool cannot open read-only.
async function walDb(t) {
  const path = join(tmpHome(t), "data", "w.db");
  const ok = await makeDb(path, `PRAGMA journal_mode = WAL; CREATE TABLE t (id INTEGER, name TEXT); ${insert("t", [{ id: 1, name: "a" }, { id: 2, name: "line\nbreak" }])}`);
  return ok ? path : null;
}

// Name, size and mtime of everything under dir, so any file created, changed or touched shows up.
function snapshot(dir) {
  const out = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = join(d, e.name), s = statSync(p);
    out.push([p.slice(dir.length), s.size, s.mtimeMs]);
    if (e.isDirectory()) walk(p);
  } };
  walk(dir);
  return out;
}

test("sqlite: node:sqlite and the sqlite3 tool return the same rows from a cleanly closed WAL database", async (t) => {
  const path = await walDb(t), found = await readers(t);
  if (!path || found.length < 2) return t.skip("needs both node:sqlite and sqlite3");
  const rows = [];
  for (const [, open] of found) {
    const { db } = await openSqlite(path, [open]);
    rows.push(db.all("SELECT id, name FROM t ORDER BY id"));
    db.close();
  }
  assert.deepEqual(rows, [[{ id: 1, name: "a" }, { id: 2, name: "line\nbreak" }], [{ id: 1, name: "a" }, { id: 2, name: "line\nbreak" }]]);
});

test("sqlite: rows still in the -wal file are read from the copy", async (t) => {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import("node:sqlite")); } catch { return t.skip("needs node:sqlite to hold a WAL open"); }
  const path = join(mkdtempSync(join(tmpHome(t), "live-")), "live.db");
  const live = new DatabaseSync(path);
  live.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE t (id INTEGER); INSERT INTO t VALUES (1), (2), (3);");
  t.after(() => live.close());
  const out = [];
  for (const [via, open] of await readers(t)) {
    const { db } = await openSqlite(path, [open]);
    out.push([via, db.all("SELECT count(*) AS n FROM t")]);
    db.close();
  }
  assert.deepEqual(out, (await readers(t)).map(([via]) => [via, [{ n: 3 }]]));
});

test("sqlite: reading creates, changes or touches nothing in the user's data folders, on either reader", async (t) => {
  const found = await readers(t);
  if (!found.length) return t.skip("no SQLite reader");
  const home = tmpHome(t);
  if (!(await makeCodexHome(home)) || !(await makeOpenCodeHome(home))) return t.skip("could not build fixtures");
  const before = snapshot(home);
  // mtimes have coarse resolution on some file systems; wait so a touch would show.
  await new Promise((done) => setTimeout(done, 20));
  for (const [, open] of found) {
    for (const path of [`${home}/.codex/state_10.sqlite`, `${home}/.codex/thread_history_1.sqlite`, `${home}/.local/share/opencode/opencode.db`]) {
      const { db } = await openSqlite(path, [open]);
      db.all("SELECT name FROM sqlite_master");
      db.close();
    }
  }
  await codex.read({ home });
  await opencode.read({ home });
  assert.deepEqual(snapshot(home), before);
});

test("sqlite: the copy lives in a private 0700 folder that is gone after close, and after a failed open", async (t) => {
  const path = await walDb(t), found = await readers(t);
  if (!path || !found.length) return t.skip("no SQLite reader");
  const tmp = tmpHome(t), saved = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  t.after(() => { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; });
  const { db } = await openSqlite(path, [found[0][1]]);
  const [dir] = readdirSync(tmp);
  const during = [dir.startsWith("prwrapped-sqlite-"), (statSync(join(tmp, dir)).mode & 0o777).toString(8), readdirSync(join(tmp, dir)).includes("db.sqlite")];
  db.close();
  const afterClose = readdirSync(tmp);
  const failed = await openSqlite(path, [async () => { throw new Error("boom"); }]);
  assert.deepEqual([during, afterClose, failed, readdirSync(tmp)], [[true, "700", true], [], { problem: "no-reader" }, []]);
});

test("sqlite: the sqlite3 tool ignores the user's sqliterc, which could otherwise corrupt the JSON", async (t) => {
  const path = await walDb(t);
  if (!path || !(await readers(t)).some(([via]) => via === "sqlite3")) return t.skip("needs sqlite3");
  // Newer sqlite3 builds read $XDG_CONFIG_HOME/sqlite3/sqliterc, older ones ~/.sqliterc.
  const fakeHome = tmpHome(t), saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  for (const rc of [join(fakeHome, ".sqliterc"), join(fakeHome, ".config", "sqlite3", "sqliterc")]) writeFile(rc, ".print not json\n.headers on\n");
  Object.assign(process.env, { HOME: fakeHome, XDG_CONFIG_HOME: join(fakeHome, ".config") });
  t.after(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  const { db } = await openSqlite(path, [openWithCli]);
  const rows = db.all("SELECT id FROM t ORDER BY id");
  db.close();
  assert.deepEqual(rows, [{ id: 1 }, { id: 2 }]);
});

test("sqlite: errors carry a code, never SQLite's message, and a missing table reads as an unknown layout", async (t) => {
  const path = await walDb(t), found = await readers(t);
  if (!path || !found.length) return t.skip("no SQLite reader");
  const out = [];
  for (const [via, open] of found) {
    const { db } = await openSqlite(path, [open]);
    for (const sql of ["SELECT secret_column FROM t", "SELECT * FROM missing", "DELETE FROM t"]) {
      try { db.all(sql); out.push([via, "no error"]); } catch (e) { out.push([via, e.code, e.message]); }
    }
    db.close();
  }
  assert.deepEqual(out, found.flatMap(([via]) => [
    [via, "layout", "SQLite read failed (layout)"],
    [via, "layout", "SQLite read failed (layout)"],
    [via, "read", "SQLite read failed (read)"],
  ]));
});

test("sqlite: loading node:sqlite prints no experimental warning, and other warnings still print", async (t) => {
  const db = join(tmpHome(t), "w.db");
  if (!(await makeDb(db, "CREATE TABLE x (a INTEGER);"))) return t.skip("no SQLite available");
  const code = `const { openWithNode } = await import(${JSON.stringify(new URL("../../src/harness/sqlite.js", import.meta.url).href)});
    const h = await openWithNode(${JSON.stringify(db)}); if (h) h.close(); process.emitWarning("kept", "ExperimentalWarning");`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 30000 });
  assert.deepEqual(r.stderr.replace(/\(node:\d+\)/g, "(node)").trim().split("\n"), ["(node) ExperimentalWarning: kept", "(Use `node --trace-warnings ...` to show where the warning was created)"]);
});

test("sqlite: a database that does not exist is a copy failure, not a throw", async (t) => {
  assert.deepEqual(await openSqlite(join(tmpHome(t), "missing.db")), { problem: "copy-failed" });
});

test("sqlite: results of several MB are parsed across read chunks on either reader", async (t) => {
  const path = join(tmpHome(t), "big.db"), text = "é".repeat(700);
  const rows = Array.from({ length: 3000 }, (_, id) => ({ id, text }));
  if (!(await makeDb(path, `CREATE TABLE t (id INTEGER, text TEXT); ${insert("t", rows)}`))) return t.skip("no SQLite");
  const out = [];
  for (const [via, open] of await readers(t)) {
    const { db } = await openSqlite(path, [open]);
    out.push([via, db.all("SELECT id, text FROM t ORDER BY id")]);
    db.close();
  }
  assert.deepEqual(out, (await readers(t)).map(([via]) => [via, rows]));
});

// Points TMPDIR at a fresh folder for one test, so what openSqlite leaves behind can be listed.
function privateTmp(t) {
  const tmp = tmpHome(t), saved = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  t.after(() => { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; });
  return tmp;
}

// Puts a shell script named sqlite3 first on PATH for one test.
function fakeSqlite3(t, script) {
  const dir = tmpHome(t), saved = process.env.PATH;
  writeFile(join(dir, "sqlite3"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(dir, "sqlite3"), 0o755);
  process.env.PATH = `${dir}:${saved}`;
  t.after(() => { process.env.PATH = saved; });
  return dir;
}
const POSIX_ONLY = process.platform === "win32" && "uses a shell script as a fake sqlite3";

async function liveDb(t, DatabaseSync) {
  const path = join(mkdtempSync(join(tmpHome(t), "live-")), "live.db");
  const live = new DatabaseSync(path);
  live.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE t (id INTEGER); INSERT INTO t VALUES (1);");
  t.after(() => live.close());
  return { path, live };
}

test("sqlite: a database checkpointed and written between the database and -wal copies is copied again, or reported busy", async (t) => {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import("node:sqlite")); } catch { return t.skip("needs node:sqlite to hold a WAL open"); }
  const once = await liveDb(t, DatabaseSync), always = await liveDb(t, DatabaseSync), tmp = privateTmp(t);
  let copies = 0, next = 2;
  // Runs after the database file is copied and before its -wal is.
  const between = (live, times) => (from, to) => {
    copyFileSync(from, to);
    if (from.endsWith("-wal")) return;
    if (copies++ < times) { live.exec(`PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO t VALUES (${next++}), (${next++});`); }
  };
  const { db } = await openSqlite(once.path, [openWithNode], between(once.live, 1));
  const rows = db.all("SELECT count(*) AS n FROM t");
  db.close();
  const onceCopies = copies;
  copies = 0;
  const busy = await openSqlite(always.path, [openWithNode], between(always.live, Infinity));
  assert.deepEqual([rows, onceCopies, busy, copies, readdirSync(tmp)], [[{ n: 3 }], 2, { problem: "busy" }, 3, []]);
  assert.equal(sqliteNote("OpenCode's database", "busy"), "OpenCode's database was being written while it was copied and could not be read consistently.");
});

const CHILD = `
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { openSqlite } from ${JSON.stringify(new URL("../../src/harness/sqlite.js", import.meta.url).href)};
const [path, mode] = process.argv.slice(2);
if (mode === "listener") process.on("SIGINT", () => { process.stdout.write("handled\\n"); setTimeout(() => process.exit(3), 50); });
const { db } = await openSqlite(path);
if (!db) { process.stdout.write("no db\\n"); process.exit(9); }
// The copy's folder count, written by the child because with "exit" it is gone before the parent could look.
process.stdout.write(\`open \${readdirSync(tmpdir()).length}\\n\`);
if (mode === "exit") process.exit(0);
setInterval(() => {}, 1000);
`;

// Runs CHILD with its own temp folder, sends signal once the copy is open, and reports what it left behind.
async function runChild(t, mode, signal) {
  const path = await walDb(t), tmp = tmpHome(t), script = join(tmpHome(t), "child.mjs");
  writeFileSync(script, CHILD);
  const child = spawn(process.execPath, [script, path, mode], { env: { ...process.env, TMPDIR: tmp }, stdio: ["ignore", "pipe", "ignore"] });
  // A child that ignores the signal would hang the test; kill it so the result shows it.
  const stuck = setTimeout(() => child.kill("SIGKILL"), 5000);
  let out = "", sent = false;
  child.stdout.on("data", (b) => {
    out += b;
    if (!sent && out.includes("\n") && signal) { sent = true; child.kill(signal); }
  });
  const [code, sig] = await new Promise((done) => child.on("exit", (c, s) => done([c, s])));
  clearTimeout(stuck);
  return { out, code, signal: sig, left: readdirSync(tmp) };
}

test("sqlite: Ctrl+C while a copy is open removes it, and the process still dies from the signal", { skip: process.platform === "win32" && "POSIX signals" }, async (t) => {
  assert.deepEqual(await runChild(t, "wait", "SIGINT"), { out: "open 1\n", code: null, signal: "SIGINT", left: [] });
});

test("sqlite: SIGTERM removes the copy too, and another SIGINT listener still runs and decides the exit", { skip: process.platform === "win32" && "POSIX signals" }, async (t) => {
  assert.deepEqual([await runChild(t, "wait", "SIGTERM"), await runChild(t, "listener", "SIGINT")], [
    { out: "open 1\n", code: null, signal: "SIGTERM", left: [] },
    { out: "open 1\nhandled\n", code: 3, signal: null, left: [] },
  ]);
});

test("sqlite: exiting without close removes the copy", async (t) => {
  assert.deepEqual(await runChild(t, "exit", null), { out: "open 1\n", code: 0, signal: null, left: [] });
});

test("sqlite: exit and signal listeners are attached only while a copy is open", async (t) => {
  const path = await walDb(t);
  if (!path) return t.skip("no SQLite");
  const counts = () => ["exit", "SIGINT", "SIGTERM", "SIGHUP"].map((s) => process.listenerCount(s));
  const before = counts();
  const a = await openSqlite(path), b = await openSqlite(path);
  const both = counts();
  a.db.close();
  const one = counts();
  b.db.close();
  const added = (c) => c.map((n, i) => n - before[i]);
  assert.deepEqual([added(both), added(one), added(counts())], [[1, 1, 1, 1], [1, 1, 1, 1], [0, 0, 0, 0]]);
});

test("sqlite: opening sweeps this user's own prwrapped-sqlite folders older than an hour, and nothing else", { skip: NO_SYMLINKS }, async (t) => {
  const path = await walDb(t), outside = tmpHome(t);
  if (!path) return t.skip("no SQLite");
  writeFile(join(outside, "keep.txt"), "not ours to delete");
  const tmp = privateTmp(t), old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const d of ["prwrapped-sqlite-old001", "prwrapped-sqlite-new001", "prwrapped-sqlite-toolong", "other-old"]) writeFile(join(tmp, d, "db.sqlite"), "");
  writeFile(join(tmp, "prwrapped-sqlite-fil001"), "");
  symlinkSync(outside, join(tmp, "prwrapped-sqlite-lnk001"));
  for (const d of ["prwrapped-sqlite-old001", "prwrapped-sqlite-toolong", "other-old", "prwrapped-sqlite-fil001"]) utimesSync(join(tmp, d), old, old);
  // The link and its target are both old, so only lstat keeps the sweep from treating it as a stale folder.
  lutimesSync(join(tmp, "prwrapped-sqlite-lnk001"), old, old);
  utimesSync(outside, old, old);
  const { db } = await openSqlite(path);
  db.close();
  assert.deepEqual([readdirSync(tmp).sort(), readdirSync(outside)], [
    ["other-old", "prwrapped-sqlite-fil001", "prwrapped-sqlite-lnk001", "prwrapped-sqlite-new001", "prwrapped-sqlite-toolong"],
    ["keep.txt"],
  ]);
});

test("sqlite: the sweep leaves another user's old prwrapped-sqlite folders alone", { skip: POSIX_ONLY }, async (t) => {
  const path = await walDb(t);
  if (!path) return t.skip("no SQLite");
  const tmp = privateTmp(t), old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  writeFile(join(tmp, "prwrapped-sqlite-oth001", "db.sqlite"), "");
  utimesSync(join(tmp, "prwrapped-sqlite-oth001"), old, old);
  // Only root can make a folder another user owns, so this run plays another user instead.
  const real = process.getuid;
  process.getuid = () => real.call(process) + 1;
  t.after(() => { process.getuid = real; });
  const { db } = await openSqlite(path);
  db.close();
  assert.deepEqual(readdirSync(tmp), ["prwrapped-sqlite-oth001"]);
});

test("sqlite: on Windows the sqlite3 tool is never run, and the note says Node 22.13 is needed", { skip: POSIX_ONLY }, async (t) => {
  const path = await walDb(t);
  if (!path) return t.skip("no SQLite");
  const ran = join(fakeSqlite3(t, `touch "$(dirname "$0")/ran"; echo 3.45.0`), "ran");
  const saved = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...saved, value: "win32" });
  t.after(() => Object.defineProperty(process, "platform", saved));
  const out = [await openSqlite(path, [openWithCli]), existsSync(ran), sqliteNote("Codex's SQLite thread store", "no-reader")];
  assert.deepEqual(out, [{ problem: "no-reader" }, false, "Codex's SQLite thread store was found but no SQLite reader is available (on Windows, reading it needs Node 22.13 or later)."]);
});

test("sqlite: a sqlite3 in a node_modules folder on PATH is never run", { skip: POSIX_ONLY }, (t) => {
  const home = tmpHome(t), bin = join(home, "node_modules", ".bin"), ran = join(home, "ran"), saved = process.env.PATH;
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "sqlite3"), `#!/bin/sh\ntouch "${ran}"\necho "3.45.0 2024-01-15"\n`);
  chmodSync(join(bin, "sqlite3"), 0o755);
  process.env.PATH = bin;
  t.after(() => { process.env.PATH = saved; });
  const dir = mkdtempSync(join(home, "probe-"));
  assert.deepEqual([openWithCli(join(dir, "x"), dir), existsSync(ran)], [null, false]);
});

test("sqlite: a sqlite3 tool older than 3.33, which has no -json, is not a reader", { skip: POSIX_ONLY }, async (t) => {
  const out = [];
  for (const v of ["3.31.1 2020-01-27 19:55:54", "3.9.2 2015-11-02", "3.33.0 2020-08-14", "4.0.0"]) {
    const dir = mkdtempSync(join(tmpHome(t), "probe-"));
    fakeSqlite3(t, `echo "${v}"`);
    out.push(openWithCli(join(dir, "x"), dir)?.via ?? null);
  }
  assert.deepEqual(out, [null, null, "sqlite3", "sqlite3"]);
});

test("sqlite: output the sqlite3 tool garbles fails with a code, and no row text reaches the error", { skip: POSIX_ONLY }, async (t) => {
  const dir = mkdtempSync(join(tmpHome(t), "probe-"));
  fakeSqlite3(t, `if [ "$1" = "-version" ]; then echo 3.45.0; else printf '[{"secret":"row text that must not leak"\\n'; fi`);
  const db = openWithCli(join(dir, "x"), dir);
  let err = null;
  try { db.all("SELECT 1"); } catch (e) { err = { name: e.name, code: e.code, message: e.message }; }
  assert.deepEqual(err, { name: "Error", code: "read", message: "SQLite read failed (read)" });
});

test("sqlite: close never throws, even when the reader's close does or the folder cannot be removed yet", { skip: CANT_LOCK }, async (t) => {
  const path = await walDb(t);
  if (!path) return t.skip("no SQLite");
  const tmp = privateTmp(t);
  const throwing = async () => ({ via: "x", all: () => [], close() { throw Object.assign(new Error("busy"), { code: "EBUSY" }); } });
  const a = await openSqlite(path, [throwing]);
  const first = [a.db.close(), readdirSync(tmp)];
  const b = await openSqlite(path, [throwing]);
  // A folder that cannot be removed stays for the next run's sweep.
  chmodSync(tmp, 0o500);
  let second;
  try { second = b.db.close(); } finally { chmodSync(tmp, 0o700); }
  assert.deepEqual([first, second, readdirSync(tmp).length], [[undefined, []], undefined, 1]);
});
