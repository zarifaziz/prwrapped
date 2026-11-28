import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, renameSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { SQLITE_LIMITS } from "../../src/harness/sqlite.js";
import * as opencode from "../../src/harness/opencode.js";
import { FILE_LIMITS } from "../../src/harness/common.js";
import { T, tmpHome, result, session, prompt, tool, skill, command, subagent, tokens, coverage, writeJson, makeDb, insert, CANT_LOCK, NO_SYMLINKS, touched, META, SEARCH, SHELL_DIRS } from "./fixtures/helpers.js";
import { makeOpenCodeHome, makeHostileOpenCodeHome, makeOpenCodeTouchHome, APP, WEB, OLD } from "./fixtures/opencode.js";

const YEAR = { since: T("2026-01-01T00:00:00Z"), until: T("2026-12-31T23:59:59Z") };
const NOTES = [
  "OpenCode does not record git branches.",
  "Slash commands are only recoverable when they ran as a subtask; a command that expands into a prompt counts as a typed prompt.",
];
const minute = (t) => ({ start: T(t), end: T(t) + 60000 });
const DATA = "/.local/share/opencode";

const EXPECTED = result("opencode", "OpenCode", {
  coverage: coverage("2026-02-01T08:00:10Z", "2026-08-01T10:00:12Z", "2026-02-01T08:00:21Z", "2026-08-01T10:00:32Z"),
  sessions: [
    session("ses_json", { cwd: OLD, start: T("2026-02-01T08:00:00Z"), end: T("2026-02-01T08:05:00Z"), model: "claude-3-7" }),
    session("ses_app", { cwd: APP, ...minute("2026-06-01T09:00:00Z"), model: "claude-sonnet-5" }),
    session("ses_app_child", { cwd: APP, ...minute("2026-06-01T09:03:00Z"), parentId: "ses_app", model: "claude-sonnet-5" }),
    session("ses_new", { cwd: WEB, ...minute("2026-08-01T10:00:00Z"), model: "claude-sonnet-5" }),
    session("ses_new_child", { cwd: WEB, ...minute("2026-08-01T10:02:00Z"), parentId: "ses_new", model: "claude-sonnet-5" }),
  ],
  // Left out: synthetic and ignored text parts, the compaction summary, briefs sent to child sessions,
  // 2.x synthetic messages, and the 1.x and JSON copies of sessions already read.
  prompts: [
    prompt("2026-02-01T08:00:10Z", "ses_json", OLD, "port it to typescript"),
    prompt("2026-06-01T09:00:10Z", "ses_app", APP, "migrate the db", 1),
    prompt("2026-08-01T10:00:10Z", "ses_new", WEB, "add dark mode", 1),
  ],
  toolCalls: [
    tool("2026-02-01T08:00:21Z", "ses_json", "read"),
    tool("2026-06-01T09:00:31Z", "ses_app", "shell"),
    tool("2026-06-01T09:00:32Z", "ses_app", "patch"),
    tool("2026-06-01T09:00:33Z", "ses_app", "subagent"),
    tool("2026-06-01T09:00:34Z", "ses_app", "skill"),
    tool("2026-06-01T09:03:21Z", "ses_app_child", "read"),
    tool("2026-08-01T10:00:21Z", "ses_new", "shell"),
    tool("2026-08-01T10:00:31Z", "ses_new", "subagent"),
    tool("2026-08-01T10:00:32Z", "ses_new", "skill"),
  ],
  skills: [
    skill("2026-06-01T09:00:34Z", "tdd", "agent"),
    skill("2026-08-01T10:00:10Z", "frontend-design", "user"),
    skill("2026-08-01T10:00:12Z", "review", "user"),
    skill("2026-08-01T10:00:32Z", "docs", "agent"),
  ],
  commands: [command("2026-06-01T09:00:33Z", "review-pr")],
  subagents: [subagent("2026-06-01T09:00:33Z", "ses_app", "general"), subagent("2026-08-01T10:00:31Z", "ses_new", "explore")],
  // One row per session from each era, reasoning counted as output. Left out: tokens on a user message and the
  // 1.x copy of ses_new's reply.
  tokens: [
    tokens("2026-02-01T08:00:20Z", "ses_json", { input: 20, output: 6 + 1, cacheRead: 50, cacheWrite: 5 }),
    tokens("2026-06-01T09:00:30Z", "ses_app", { input: 100, output: 50 + 5, cacheRead: 1000 }),
    tokens("2026-06-01T09:03:20Z", "ses_app_child", { input: 7, output: 3 }),
    tokens("2026-08-01T10:00:20Z", "ses_new", { input: 10 + 1, output: 4 + 2 + 1, cacheRead: 300, cacheWrite: 20 }),
  ],
  phrases: { absolutelyRight: 1, youreRight: 1, greatQuestion: 1, goodCatch: 1 },
  // The shell calls' folders, and the folder of the child session's read of /a.
  touched: [...touched(APP, ["/", APP]), ...touched(WEB, [WEB])],
  notes: NOTES,
});

// What the 1.1 JSON files alone give: ses_app's JSON copy counts once the database is not read.
const jsonOnly = (note) => result("opencode", "OpenCode", {
  coverage: coverage("2026-02-01T08:00:10Z", "2026-06-01T09:00:10Z", "2026-02-01T08:00:21Z", "2026-02-01T08:00:21Z"),
  sessions: [
    session("ses_json", { cwd: OLD, start: T("2026-02-01T08:00:00Z"), end: T("2026-02-01T08:05:00Z"), model: "claude-3-7" }),
    session("ses_app", { cwd: APP, start: T("2026-06-01T09:00:00Z"), end: T("2026-06-01T09:01:00Z") }),
  ],
  prompts: [prompt("2026-02-01T08:00:10Z", "ses_json", OLD, "port it to typescript"), prompt("2026-06-01T09:00:10Z", "ses_app", APP, "dup")],
  toolCalls: [tool("2026-02-01T08:00:21Z", "ses_json", "read")],
  tokens: [tokens("2026-02-01T08:00:20Z", "ses_json", { input: 20, output: 7, cacheRead: 50, cacheWrite: 5 })],
  phrases: { youreRight: 1 },
  notes: [note, ...NOTES],
});

test("opencode: touched pairs the session's folder with the folders its tool calls named, in each storage era, inside the read window", async (t) => {
  const eras = {};
  for (const era of ["v2", "v1", "json"]) {
    const home = tmpHome(t);
    if (!(await makeOpenCodeTouchHome(home, era))) return t.skip("no SQLite available to build the fixture (needs node:sqlite or sqlite3)");
    eras[era] = [(await opencode.read({ home, ...YEAR })).touched, home];
  }
  const want = (home) => touched(META, [`${META}/repo-a/src`, `${META}/repo-b/lib`, SEARCH, ...SHELL_DIRS(home), `${META}/w`, `${META}/w/sub`, `${META}/repo-d`]);
  assert.deepEqual(Object.fromEntries(Object.entries(eras).map(([k, [got]]) => [k, got])), Object.fromEntries(Object.entries(eras).map(([k, [, home]]) => [k, want(home)])));
});

async function fixture(t) {
  const home = tmpHome(t);
  if (!(await makeOpenCodeHome(home))) { t.skip("no SQLite available to build the fixture (needs node:sqlite or sqlite3)"); return null; }
  return home;
}

test("opencode: reads 2.x tables, then 1.x tables, then JSON files, each session once", async (t) => {
  const home = await fixture(t);
  if (!home) return;
  assert.equal(opencode.detect({ home }), true);
  assert.deepEqual(await opencode.read({ home, ...YEAR }), EXPECTED);
});

test("opencode: tokensSince starts the token count later than the rest of the read, in every storage era", async (t) => {
  const home = await fixture(t);
  if (!home) return;
  const from = async (iso) => { const r = await opencode.read({ home, ...YEAR, tokensSince: T(iso) }); return [r.tokens.map((x) => x.sessionId), r.sessions.length]; };
  assert.deepEqual([await from("2026-02-01T08:00:21Z"), await from("2026-06-01T09:03:00Z"), await from("2026-08-01T10:00:25Z"), (await opencode.read({ home, ...YEAR, tokensSince: T("2026-08-01T10:00:25Z") })).tokens], [
    [["ses_app", "ses_app_child", "ses_new"], 5], [["ses_app_child", "ses_new"], 5], [["ses_new"], 5],
    [tokens("2026-08-01T10:00:30Z", "ses_new", { input: 1, output: 1 })],
  ]);
});

// The tables of an OpenCode 1.18 database: sessions in session, and each session's messages either in message and
// part (sessions run the 1.x way) or in session_message, keyed to session (sessions run the 2.x way).
const V118 = `
  CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER);
  CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
  CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
  CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);`;
const v118Session = (id, t) => ({ id, project_id: "p1", parent_id: null, directory: APP, title: "t", time_created: T(t), time_updated: T(t) + 60000 });
async function v118(t, rows) {
  const home = tmpHome(t);
  if (!(await makeDb(`${home}${DATA}/opencode.db`, V118 + rows))) { t.skip("no SQLite available to build the fixture (needs node:sqlite or sqlite3)"); return null; }
  return home;
}

test("opencode: a 1.18 database reads session_message for the sessions that have rows there, and message and part for the rest", async (t) => {
  const at = (x) => T(x);
  const home = await v118(t, `
    ${insert("session", [v118Session("ses_old", "2026-06-01T09:00:00Z"), v118Session("ses_new", "2026-07-01T09:00:00Z")])}
    ${insert("message", [{ id: "m1", session_id: "ses_old", time_created: at("2026-06-01T09:00:10Z"), time_updated: at("2026-06-01T09:00:10Z"), data: { role: "user", time: { created: at("2026-06-01T09:00:10Z") } } }])}
    ${insert("part", [{ id: "p1", message_id: "m1", session_id: "ses_old", time_created: at("2026-06-01T09:00:10Z"), time_updated: at("2026-06-01T09:00:10Z"), data: { type: "text", text: "the 1.x way" } }])}
    ${insert("session_message", [{ id: "sm1", session_id: "ses_new", type: "user", seq: 1, time_created: at("2026-07-01T09:00:10Z"), time_updated: at("2026-07-01T09:00:10Z"), data: { text: "the 2.x way", time: { created: at("2026-07-01T09:00:10Z") } } }])}`);
  if (!home) return;
  assert.deepEqual(await opencode.read({ home, ...YEAR }), result("opencode", "OpenCode", {
    coverage: coverage("2026-06-01T09:00:10Z", "2026-07-01T09:00:10Z", null, null),
    sessions: [session("ses_old", { cwd: APP, ...minute("2026-06-01T09:00:00Z") }), session("ses_new", { cwd: APP, ...minute("2026-07-01T09:00:00Z") })],
    prompts: [prompt("2026-06-01T09:00:10Z", "ses_old", APP, "the 1.x way"), prompt("2026-07-01T09:00:10Z", "ses_new", APP, "the 2.x way")],
    notes: NOTES,
  }));
});

test("opencode: sessions read with no messages found anywhere get a note instead of silently counting no prompts", async (t) => {
  const home = await v118(t, insert("session", [v118Session("ses_a", "2026-06-01T09:00:00Z")]));
  if (!home) return;
  assert.deepEqual(await opencode.read({ home, ...YEAR }), result("opencode", "OpenCode", {
    sessions: [session("ses_a", { cwd: APP, ...minute("2026-06-01T09:00:00Z") })],
    notes: ["OpenCode's database has sessions in this period but none of their messages could be read, so its prompts and tool calls are not counted.", ...NOTES],
  }));
});

test("opencode: sessions whose message rows exist but none can be read, in either table, get the same note", async (t) => {
  const at = T("2026-06-01T09:00:10Z");
  const home = await v118(t, `
    ${insert("session", [v118Session("ses_a", "2026-06-01T09:00:00Z"), v118Session("ses_b", "2026-06-01T09:00:00Z")])}
    ${insert("message", [{ id: "m1", session_id: "ses_a", time_created: at, time_updated: at, data: "not json" }, { id: "m2", session_id: "ses_a", time_created: at, time_updated: at, data: { kind: "user" } }])}
    ${insert("session_message", [{ id: "sm1", session_id: "ses_b", type: "turn", seq: 1, time_created: at, time_updated: at, data: { text: "a newer shape" } }])}`);
  if (!home) return;
  assert.deepEqual(await opencode.read({ home, ...YEAR }), result("opencode", "OpenCode", {
    sessions: [session("ses_a", { cwd: APP, ...minute("2026-06-01T09:00:00Z") }), session("ses_b", { cwd: APP, ...minute("2026-06-01T09:00:00Z") })],
    notes: ["OpenCode's database has sessions in this period but none of their messages could be read, so its prompts and tool calls are not counted.", ...NOTES],
  }));
});

test("opencode: a session that reaches into the period with all its messages before it gets no note", async (t) => {
  const at = (x) => T(x), dec30 = "2025-12-30T09:00:10Z";
  const home = await v118(t, `
    ${insert("session", [{ ...v118Session("ses_span", "2025-12-30T09:00:00Z"), time_updated: at("2026-01-02T09:00:00Z") }])}
    ${insert("message", [{ id: "m1", session_id: "ses_span", time_created: at(dec30), time_updated: at(dec30), data: { role: "user", time: { created: at(dec30) } } }])}
    ${insert("part", [{ id: "p1", message_id: "m1", session_id: "ses_span", time_created: at(dec30), time_updated: at(dec30), data: { type: "text", text: "last year" } }])}`);
  if (!home) return;
  assert.deepEqual(await opencode.read({ home, ...YEAR }), result("opencode", "OpenCode", {
    sessions: [session("ses_span", { cwd: APP, start: at("2025-12-30T09:00:00Z"), end: at("2026-01-02T09:00:00Z") })],
    notes: NOTES,
  }));
});

test("opencode: OPENCODE_DB points at a database elsewhere", async (t) => {
  const home = tmpHome(t), other = await fixture(t);
  if (!other) return;
  const r = await opencode.read({ home, env: { OPENCODE_DB: `${other}${DATA}/opencode.db` }, ...YEAR });
  assert.deepEqual(r.sessions.map((s) => s.id), ["ses_app", "ses_app_child", "ses_new", "ses_new_child"]);
});

test("opencode: a damaged database gets a note and the JSON-era sessions are still read", async (t) => {
  const home = await fixture(t);
  if (!home) return;
  writeFileSync(`${home}${DATA}/opencode.db`, "not a database");
  assert.deepEqual(await opencode.read({ home, ...YEAR }), jsonOnly("OpenCode's database could not be read."));
});

test("opencode: a database over the size limit is skipped without being copied", async (t) => {
  const home = await fixture(t);
  if (!home) return;
  // A lowered limit, so the test never writes a gigabyte.
  const saved = SQLITE_LIMITS.maxBytes;
  SQLITE_LIMITS.maxBytes = 1024 ** 2;
  t.after(() => { SQLITE_LIMITS.maxBytes = saved; });
  truncateSync(`${home}${DATA}/opencode.db`, 1024 ** 2 + 1);
  assert.deepEqual(await opencode.read({ home, ...YEAR }), jsonOnly("OpenCode's database is larger than 1 MB and was skipped."));
});

test("opencode: OPENCODE_DB must be an absolute path outside home's top level and protected folders", async (t) => {
  const home = await fixture(t);
  if (!home) return;
  const note = "OpenCode's database path is not one PR Wrapped reads (it must be an absolute path to a file, not in your home folder itself or a protected folder), so the database was not read.";
  mkdirSync(`${home}/Documents`);
  renameSync(`${home}${DATA}/opencode.db`, `${home}/Documents/opencode.db`);
  const out = [];
  for (const db of ["-cmd", "opencode.db", `${home}/Documents/opencode.db`]) out.push(await opencode.read({ home, env: { OPENCODE_DB: db }, ...YEAR }));
  assert.deepEqual(out, [jsonOnly(note), jsonOnly(note), jsonOnly(note)]);
});

test("opencode: a data folder inside a protected folder is not read at all", async (t) => {
  const home = await fixture(t);
  if (!home) return;
  renameSync(`${home}/.local/share`, `${home}/Documents`);
  assert.deepEqual(await opencode.read({ home, env: { XDG_DATA_HOME: `${home}/Documents` }, ...YEAR }), result("opencode", "OpenCode", {
    notes: ["OpenCode's database path is not one PR Wrapped reads (it must be an absolute path to a file, not in your home folder itself or a protected folder), so the database was not read.", ...NOTES],
  }));
});

test("opencode: ids from JSON files never become paths outside storage", async (t) => {
  const home = await fixture(t);
  if (!home) return;
  const data = `${home}${DATA}`, st = `${data}/storage`, at = T("2026-03-01T10:00:00Z");
  // A session id of "../.." would list message files in the data folder, where auth.json lives.
  writeJson(`${st}/session/p0/evil.json`, { id: "../..", directory: OLD, time: { created: at, updated: at } });
  writeJson(`${data}/auth.json`, { id: "auth", role: "user", time: { created: at } });
  writeJson(`${st}/part/auth/p.json`, { type: "text", text: "token from auth.json" });
  // A message id of "../../.." would list part files two folders above storage.
  writeJson(`${st}/message/ses_json/evil.json`, { id: "../../..", role: "user", time: { created: at } });
  writeJson(`${home}/.local/share/decoy.json`, { type: "text", text: "text from outside storage" });
  assert.deepEqual(await opencode.read({ home, ...YEAR }), EXPECTED);
});

test("opencode: fields with the wrong type and JSON that does not parse skip that row or file, and the rest is still read", async (t) => {
  const home = tmpHome(t);
  if (!(await makeHostileOpenCodeHome(home))) return t.skip("no SQLite available to build the fixture");
  assert.deepEqual(await opencode.read({ home, ...YEAR }), result("opencode", "OpenCode", {
    coverage: coverage("2026-02-02T08:00:10Z", "2026-08-02T10:00:06Z", "2026-08-02T10:00:06Z", "2026-08-02T10:00:06Z"),
    // jb's start time is a string, so it is not a session, but its typed prompt still counts.
    sessions: [session("h1", { cwd: APP, ...minute("2026-06-02T09:00:00Z") }), session("h2", { cwd: APP, ...minute("2026-08-02T10:00:00Z") })],
    prompts: [
      prompt("2026-02-02T08:00:10Z", "jb", null, "json era"),
      prompt("2026-06-02T09:00:02Z", "h1", APP, "kept"),
      prompt("2026-08-02T10:00:03Z", "h2", APP, "typed", 1),
    ],
    // A tool part with no name, or a name that is not a string, is not a tool call.
    toolCalls: [tool("2026-08-02T10:00:06Z", "h2", "subagent"), tool("2026-08-02T10:00:06Z", "h2", "subagent")],
    skills: [skill("2026-08-02T10:00:03Z", "ok-skill", "user")],
    // "/review" loses its slash. The subagent type "<b>", the command written as a sentence, the skill "<x>" and the
    // object skill name are dropped.
    commands: [command("2026-08-02T10:00:06Z", "review")],
    subagents: [subagent("2026-08-02T10:00:06Z", "h2"), subagent("2026-08-02T10:00:06Z", "h2", "general")],
    phrases: { goodCatch: 1 },
    notes: [...NOTES, "4 names were skipped because they do not look like a plain skill, command or agent name."],
  }));
});

test("opencode: JSON-era files are listed without following symlinks, and an unreadable one is counted", { skip: CANT_LOCK || NO_SYMLINKS }, async (t) => {
  const home = await fixture(t);
  if (!home) return;
  const st = `${home}${DATA}/storage`, outside = tmpHome(t);
  writeJson(`${outside}/linked.json`, { id: "mj9", role: "user", time: { created: T("2026-02-01T08:00:30Z") } });
  writeJson(`${outside}/part.json`, { type: "text", text: "text from outside storage" });
  symlinkSync(`${outside}/linked.json`, `${st}/message/ses_json/linked.json`);
  writeJson(`${st}/part/mj9/x.json`, { type: "text", text: "reached through a symlink" });
  symlinkSync(`${outside}/part.json`, `${st}/part/mj1/linked.json`);
  writeJson(`${st}/part/mj1/locked.json`, { type: "text", text: "locked" });
  chmodSync(`${st}/part/mj1/locked.json`, 0o000);
  assert.deepEqual(await opencode.read({ home, ...YEAR }), { ...EXPECTED, notes: [...NOTES, "1 file could not be read."] });
});

test("opencode: a JSON-era file over the size limit is skipped and counted, not read into memory", async (t) => {
  const home = await fixture(t);
  if (!home) return;
  const limit = FILE_LIMITS.maxBytes;
  t.after(() => { FILE_LIMITS.maxBytes = limit; });
  FILE_LIMITS.maxBytes = 4096;
  writeJson(`${home}${DATA}/storage/session/proj/ses_big.json`, { id: "ses_big", directory: "/big", time: { created: T("2026-03-01T08:00:00Z"), updated: T("2026-03-01T08:01:00Z") }, pad: "x".repeat(5000) });
  assert.deepEqual(await opencode.read({ home, ...YEAR }), { ...EXPECTED, notes: [...NOTES, "1 file could not be read."] });
});
