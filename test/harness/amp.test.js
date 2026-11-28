import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import * as amp from "../../src/harness/amp.js";
import { FILE_LIMITS } from "../../src/harness/common.js";
import { T, tmpHome, result, session, prompt, tool, coverage, writeJson, writeJsonl, CANT_LOCK, NO_SYMLINKS } from "./fixtures/helpers.js";
import { makeAmpHome, makeHostileAmpHome, APP } from "./fixtures/amp.js";

const YEAR = { since: T("2026-01-01T00:00:00Z"), until: T("2026-12-31T23:59:59Z") };
const HISTORY = {
  missing: "Amp has no local prompt history on this machine.",
  unreadable: "Amp's local prompt history could not be read, so its undated prompts are not counted.",
  refused: "Amp's local prompt history is in your home folder itself or a protected folder, so it was not read.",
};
const notes = (undated) => [
  typeof undated === "number" ? `Amp's local history holds ${undated} prompts, all time and undated, so they are not in the dated stats.` : undated,
  "Amp threads live on Amp's servers since March 2026; sessions come from local client logs and only show when a thread was open.",
  "Threads saved by older Amp builds are read for id, times, prompts and tool names only; that format is not documented.",
  "Amp keeps token usage on its servers, so no tokens are counted for it.",
];

// Only T-<id> files are threads: the secrets.json decoys and not-a-thread.log would add sessions if read.
const expected = (extraNotes = []) => result("amp", "Amp", {
  coverage: coverage("2026-01-10T08:00:05Z", "2026-01-10T08:00:05Z", "2026-01-10T08:00:00Z", "2026-01-10T08:00:00Z"),
  sessions: [
    session("T-legacy-1", { start: T("2026-01-10T08:00:00Z"), end: T("2026-01-10T08:00:05Z") }),
    session("T-0001", { cwd: APP, start: T("2026-04-01T10:00:00Z"), end: T("2026-04-01T10:20:00Z") }),
  ],
  prompts: [prompt("2026-01-10T08:00:05Z", "T-legacy-1", null, "set up ci")],
  // The assistant message has no sentAt, so it takes the thread's created time.
  toolCalls: [tool("2026-01-10T08:00:00Z", "T-legacy-1", "shell")],
  notes: [...notes(2), ...extraNotes],
});

test("amp: undated history is a count in notes; legacy threads and client logs give sessions", async (t) => {
  const home = tmpHome(t);
  makeAmpHome(home);
  assert.equal(amp.detect({ home }), true);
  assert.deepEqual(await amp.read({ home, ...YEAR }), expected());
});

test("amp: commit trailers are exported for PR attribution", () => {
  const body = "Fix ci\n\nAmp-Thread-ID: https://ampcode.com/threads/T-0b1e2c3d-aaaa-bbbb-cccc-1234567890ab\nCo-authored-by: Amp <amp@ampcode.com>";
  assert.deepEqual(amp.signatures.map((s) => [s.where, s.re.test(body), s.re.test("Co-authored-by: Claude <noreply@anthropic.com>")]), [["text", true, false], ["text", true, false]]);
});

test("amp: an unreadable thread log is skipped and counted, and the rest is still read", { skip: CANT_LOCK }, async (t) => {
  const home = tmpHome(t);
  makeAmpHome(home);
  const locked = `${home}/.cache/amp/logs/threads/T-locked.log`;
  writeJsonl(locked, []);
  chmodSync(locked, 0o000);
  assert.deepEqual(await amp.read({ home, ...YEAR }), expected(["1 file could not be read."]));
});

test("amp: an unreadable history or legacy thread is skipped and counted", { skip: CANT_LOCK }, async (t) => {
  const home = tmpHome(t);
  makeAmpHome(home);
  chmodSync(`${home}/.local/share/amp/history.jsonl`, 0o000);
  chmodSync(`${home}/.local/share/amp/threads/T-legacy-1.json`, 0o000);
  assert.deepEqual(await amp.read({ home, ...YEAR }), result("amp", "Amp", {
    sessions: [session("T-0001", { cwd: APP, start: T("2026-04-01T10:00:00Z"), end: T("2026-04-01T10:20:00Z") })],
    notes: [...notes(HISTORY.unreadable), "2 files could not be read."],
  }));
});

test("amp: an XDG folder inside a protected folder is not listed", async (t) => {
  const home = tmpHome(t);
  makeAmpHome(home);
  renameSync(`${home}/.local/share`, `${home}/Documents`);
  mkdirSync(`${home}/Library`);
  renameSync(`${home}/.cache`, `${home}/Library/Caches`);
  const r = await amp.read({ home, env: { XDG_DATA_HOME: `${home}/Documents`, XDG_CACHE_HOME: `${home}/Library/Caches` }, ...YEAR });
  assert.deepEqual(r, result("amp", "Amp", { notes: notes(HISTORY.refused) }));
});

test("amp: with no history file, the note says so instead of counting zero prompts", async (t) => {
  const home = tmpHome(t);
  makeAmpHome(home);
  rmSync(`${home}/.local/share/amp/history.jsonl`);
  assert.deepEqual(await amp.read({ home, ...YEAR }), { ...expected(), notes: notes(HISTORY.missing) });
});

test("amp: fields with the wrong type skip that message or line, and the rest is still read", async (t) => {
  const home = tmpHome(t);
  makeHostileAmpHome(home);
  assert.deepEqual(await amp.read({ home, ...YEAR }), result("amp", "Amp", {
    coverage: coverage("2026-01-12T08:00:01Z", "2026-01-12T08:00:01Z", "2026-01-12T08:00:02Z", "2026-01-12T08:00:02Z"),
    // T-h1's id and created time are not usable, so the file name and the message times stand in. T-h4's
    // messages are not objects. A numeric @timestamp in T-h3 is not read as a 1970 time.
    sessions: [
      session("T-h1", { start: T("2026-01-12T08:00:00Z"), end: T("2026-01-12T08:00:02Z") }),
      session("T-h4", { start: T("2026-01-13T08:00:00Z"), end: T("2026-01-13T08:00:00Z") }),
      session("T-h3", { start: T("2026-04-03T10:00:05Z"), end: T("2026-04-03T10:00:05Z") }),
    ],
    prompts: [prompt("2026-01-12T08:00:01Z", "T-h1", null, "typed")],
    toolCalls: [tool("2026-01-12T08:00:02Z", "T-h1", "mcp")],
    notes: notes(1),
  }));
});

test("amp: thread files reached through a symlink are not read", { skip: NO_SYMLINKS }, async (t) => {
  const home = tmpHome(t), outside = tmpHome(t);
  makeAmpHome(home);
  writeJson(`${outside}/T-linked.json`, { id: "T-linked", created: T("2026-01-11T08:00:00Z"), messages: [{ role: "user", content: [{ type: "text", text: "outside" }] }] });
  writeJsonl(`${outside}/T-linked.log`, [{ "@timestamp": "2026-04-05T10:00:00.000Z", threadId: "T-linked" }]);
  symlinkSync(`${outside}/T-linked.json`, `${home}/.local/share/amp/threads/T-linked.json`);
  symlinkSync(`${outside}/T-linked.log`, `${home}/.cache/amp/logs/threads/T-linked.log`);
  assert.deepEqual(await amp.read({ home, ...YEAR }), expected());
});

test("amp: a legacy thread file over the size limit is skipped and counted, not read into memory", async (t) => {
  const home = tmpHome(t), limit = FILE_LIMITS.maxBytes;
  t.after(() => { FILE_LIMITS.maxBytes = limit; });
  FILE_LIMITS.maxBytes = 4096;
  makeAmpHome(home);
  writeJson(`${home}/.local/share/amp/threads/T-big.json`, { id: "T-big", created: "2026-02-01T08:00:00Z", messages: [], pad: "x".repeat(5000) });
  assert.deepEqual(await amp.read({ home, ...YEAR }), expected(["1 file could not be read."]));
});
