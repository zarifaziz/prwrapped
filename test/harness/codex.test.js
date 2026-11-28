import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, readdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { SQLITE_LIMITS } from "../../src/harness/sqlite.js";
import * as codex from "../../src/harness/codex.js";
import { T, ISO, tmpHome, result, session, prompt, tool, skill, subagent, tokens, coverage, writeJsonl, makeDb, insert, CANT_LOCK, touched, META, READ, SEARCH, SHELL_DIRS } from "./fixtures/helpers.js";
import { makeCodexHome, makeHostileCodexHome, makeCodexTouchHome, APP, ROLLOUT } from "./fixtures/codex.js";

const YEAR = { since: T("2026-01-01T00:00:00Z"), until: T("2026-12-31T23:59:59Z") };
const NOTES = [
  "Prompts sent by `codex exec` and by parent agents to subagents are not counted as typed prompts.",
  "Threads Codex imported from Claude Code are skipped, so they are not counted twice.",
  "Codex does not record slash commands or custom prompt names.",
  "Compressed archived sessions (.jsonl.zst) are not read.",
  "A thread in Codex's SQLite store has one token total with no split, counted whole on the day the thread started.",
];
const ten = (t) => ({ start: T(t), end: T(t) + 600000 });
const SESSIONS = "/.codex/sessions/2026/04/01";

const expected = ({ notes = [] } = {}) => result("codex", "Codex", {
  coverage: coverage("2026-02-01T08:00:00Z", "2026-05-01T09:00:30Z", "2026-04-01T09:00:04Z", "2026-05-01T09:30:20Z"),
  sessions: [
    session("cli-old", { cwd: APP, branch: "old-branch", start: T("2026-04-01T09:00:00Z"), end: T("2026-04-01T09:00:06Z"), model: "gpt-5" }),
    session("tui-new", { cwd: APP, start: T("2026-04-01T10:00:00Z"), end: T("2026-04-01T10:00:01Z") }),
    session("tui-sub", { cwd: APP, branch: "old-branch", start: T("2026-04-01T10:05:00Z"), end: T("2026-04-01T10:05:02Z"), parentId: "tui-new" }),
    session("exec-run", { cwd: APP, branch: "old-branch", start: T("2026-04-01T12:00:00Z"), end: T("2026-04-01T12:00:02Z") }),
    session("desk", { cwd: APP, branch: "main", ...ten("2026-05-01T09:00:00Z"), model: "gpt-5.5" }),
    session("helper", { cwd: APP, ...ten("2026-05-01T09:05:00Z"), parentId: "desk", model: "gpt-5.5" }),
    session("script", { cwd: APP, branch: "main", ...ten("2026-05-01T09:30:00Z"), model: "gpt-5.5" }),
  ],
  // Left out: injected AGENTS.md, environment and delegation text, the exec run's and the SQLite exec thread's
  // input, subagent briefs, the imported Claude Code thread, and copies already read from another store.
  prompts: [
    prompt("2026-02-01T08:00:00Z", "gone", null, "a prompt whose session file is gone"),
    prompt("2026-04-01T09:00:03Z", "cli-old", APP, "rename the config flag"),
    prompt("2026-04-01T09:00:03.500Z", "cli-old", APP, "<div> is misaligned"),
    prompt("2026-04-01T10:00:01Z", "tui-new", APP, "add a retry", 1),
    prompt("2026-05-01T09:00:10Z", "desk", APP, "fix the flaky test", 1),
    prompt("2026-05-01T09:00:30Z", "desk", APP, "use tdd here"),
  ],
  toolCalls: [
    tool("2026-04-01T09:00:04Z", "cli-old", "shell"),
    tool("2026-04-01T09:00:05Z", "cli-old", "patch"),
    tool("2026-04-01T10:05:02Z", "tui-sub", "shell"),
    tool("2026-04-01T12:00:02Z", "exec-run", "shell"),
    tool("2026-05-01T09:00:40Z", "desk", "shell"),
    tool("2026-05-01T09:00:50Z", "desk", "mcp"),
    tool("2026-05-01T09:00:55Z", "desk", "subagent"),
    tool("2026-05-01T09:05:10Z", "helper", "patch"),
    tool("2026-05-01T09:30:20Z", "script", "shell"),
  ],
  skills: [
    skill("2026-05-01T09:00:30Z", "tdd", "user", "/home/dev/.codex/skills/tdd/SKILL.md"),
    skill("2026-05-01T09:00:40Z", "review", "agent", "/home/dev/.codex/skills/review/SKILL.md"),
  ],
  subagents: [subagent("2026-04-01T10:05:00Z", "tui-new", "worker"), subagent("2026-05-01T09:05:00Z", "desk", "explorer")],
  // Rollouts give the growth of each running total: cli-old is 250 in (200 of it cached) and 30 out, plus 20 and 5
  // after its counter restarted; tui-sub leaves out the total copied from its parent. SQLite threads give one total
  // each. Left out: the imported thread, cli-old's SQLite total, and the rollout of a thread SQLite already covers.
  tokens: [
    tokens("2026-04-01T09:00:04Z", "cli-old", { input: 50 + 20, output: 30 + 5, cacheRead: 200 }),
    tokens("2026-04-01T10:00:01Z", "tui-new", { unsplit: 500 }),
    tokens("2026-04-01T10:05:02Z", "tui-sub", { input: 40, output: 2 }),
    tokens("2026-04-01T12:00:02Z", "exec-run", { input: 7, output: 3 }),
    tokens("2026-05-01T09:00:00Z", "desk", { unsplit: 5000 }),
    tokens("2026-05-01T09:05:00Z", "helper", { unsplit: 700 }),
    tokens("2026-05-01T09:30:00Z", "script", { unsplit: 300 }),
  ],
  phrases: { youreRight: 2, goodCatch: 1, greatQuestion: 1 },
  // Each shell call's own folder, and the SKILL.md path the desk thread read, taken as a folder as it stands.
  touched: touched(APP, [APP, "/home/dev/.codex/skills/review/SKILL.md"]),
  notes: [...NOTES, ...notes],
});

test("codex: merges the SQLite store, rollouts and history without double counting", async (t) => {
  const home = tmpHome(t);
  if (!(await makeCodexHome(home))) return t.skip("no SQLite available to build the fixture (needs node:sqlite or sqlite3)");
  assert.equal(codex.detect({ home }), true);
  assert.deepEqual(await codex.read({ home, ...YEAR }), expected());
});

test("codex: touched pairs each thread's start folder with the folders its calls named, in both stores, inside the read window", async (t) => {
  const home = tmpHome(t);
  if (!(await makeCodexTouchHome(home))) return t.skip("no SQLite available to build the fixture (needs node:sqlite or sqlite3)");
  assert.deepEqual((await codex.read({ home, ...YEAR })).touched, [
    ...touched(META, [READ, SEARCH, ...SHELL_DIRS(home), `${META}/w`, `${META}/w/sub`, `${META}/repo-b/lib`]),
    ...touched(ROLLOUT, [...SHELL_DIRS(home, ROLLOUT), `${ROLLOUT}/w`, `${ROLLOUT}/w/sub`, `${ROLLOUT}/repo-b/lib`, `${ROLLOUT}/new`]),
  ]);
});

test("codex: rollouts alone still work when there is no SQLite store", async (t) => {
  const home = tmpHome(t);
  if (!(await makeCodexHome(home))) return t.skip("no SQLite available to build the fixture");
  for (const n of [10, 9, 1]) rmSync(`${home}/.codex/state_${n}.sqlite`);
  const r = await codex.read({ home, ...YEAR });
  // The two rollouts that were skipped above now count, except the imported Claude Code one.
  assert.deepEqual(r.sessions.map((s) => s.id), ["cli-old", "tui-new", "tui-sub", "exec-run", "desk"]);
});

test("codex: a thread that runs past the window's edge counts only what its running total grew inside it", async (t) => {
  const home = tmpHome(t);
  const at = (iso, type, payload) => ({ timestamp: ISO(iso), type, payload });
  const spent = (iso, input_tokens, cached_input_tokens, output_tokens) => at(iso, "event_msg", { type: "token_count", info: { total_token_usage: { input_tokens, cached_input_tokens, output_tokens, total_tokens: input_tokens + output_tokens } } });
  writeJsonl(`${home}/.codex/sessions/2025/12/31/rollout-nye.jsonl`, [
    at("2025-12-31T23:00:00Z", "session_meta", { id: "nye", cwd: APP, source: "cli" }),
    spent("2025-12-31T23:30:00Z", 1000, 800, 100),
    spent("2026-01-01T00:30:00Z", 1500, 1100, 160),
    spent("2026-01-01T00:40:00Z", 1500, 1100, 160),
  ]);
  const jan = [tokens("2026-01-01T00:30:00Z", "nye", { input: 200, output: 60, cacheRead: 300 })];
  // A read that starts before the year for other reasons still starts the token count at tokensSince.
  const lead = await codex.read({ home, since: T("2025-12-31T16:00:00Z"), until: YEAR.until, tokensSince: YEAR.since });
  assert.deepEqual([(await codex.read({ home, ...YEAR })).tokens, lead.tokens, lead.sessions.length], [jan, jan, 1]);
});

test("codex: a cached count above the input count is held to the input, so no token count goes below zero", async (t) => {
  const home = tmpHome(t);
  const at = (iso, type, payload) => ({ timestamp: ISO(iso), type, payload });
  writeJsonl(`${home}/.codex/sessions/2026/03/01/rollout-cache.jsonl`, [
    at("2026-03-01T10:00:00Z", "session_meta", { id: "cache", cwd: APP, source: "cli" }),
    at("2026-03-01T10:00:05Z", "event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 150, output_tokens: 10, total_tokens: 110 } } }),
  ]);
  assert.deepEqual((await codex.read({ home, ...YEAR })).tokens, [tokens("2026-03-01T10:00:05Z", "cache", { input: 0, output: 10, cacheRead: 100 })]);
});

test("codex: a state database from before agent_role, model, created_at_ms and tokens_used were added still gives its threads", async (t) => {
  const home = tmpHome(t), dir = `${home}/.codex`, s = (iso) => Math.floor(T(iso) / 1000);
  const ok = await makeDb(`${dir}/state_1.sqlite`, `CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, git_branch TEXT, source TEXT, created_at INTEGER, updated_at INTEGER);
    ${insert("threads", [{ id: "old", cwd: APP, git_branch: "main", source: "cli", created_at: s("2026-03-01T10:00:00Z"), updated_at: s("2026-03-01T10:10:00Z") }])}`);
  const okItems = await makeDb(`${dir}/thread_history_1.sqlite`, `CREATE TABLE thread_items (thread_id TEXT, created_at_ms INTEGER, item_json TEXT, item_type TEXT);
    ${insert("thread_items", [{ thread_id: "old", created_at_ms: T("2026-03-01T10:00:10Z"), item_json: { type: "userMessage", content: [{ type: "text", text: "tidy the readme" }] }, item_type: "userMessage" }])}`);
  if (!ok || !okItems) return t.skip("no SQLite available to build the fixture");
  assert.deepEqual(await codex.read({ home, ...YEAR }), result("codex", "Codex", {
    coverage: coverage("2026-03-01T10:00:10Z", "2026-03-01T10:00:10Z", null, null),
    sessions: [session("old", { cwd: APP, branch: "main", start: T("2026-03-01T10:00:00Z"), end: T("2026-03-01T10:10:00Z") })],
    prompts: [prompt("2026-03-01T10:00:10Z", "old", APP, "tidy the readme")],
    notes: NOTES,
  }));
});

test("codex: a SQLite thread's one total counts whole when the thread started inside the window, and not at all before it", async (t) => {
  const home = tmpHome(t), dir = `${home}/.codex`;
  const thread = (id, iso, tokens_used) => ({ id, cwd: APP, source: "cli", created_at_ms: T(iso), updated_at_ms: T(iso) + 600000, tokens_used });
  const ok = await makeDb(`${dir}/state_1.sqlite`, `CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, git_branch TEXT, model TEXT, source TEXT, agent_role TEXT, created_at INTEGER, updated_at INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER, tokens_used INTEGER);
    ${insert("threads", [thread("before", "2025-12-31T23:55:00Z", 777), thread("inside", "2026-01-01T00:01:00Z", 420), thread("empty", "2026-01-02T00:00:00Z", 0), thread("huge", "2026-01-03T00:00:00Z", "9223372036854775807")]).replace("'9223372036854775807'", "9223372036854775807")}`);
  const okItems = await makeDb(`${dir}/thread_history_1.sqlite`, `CREATE TABLE thread_items (thread_id TEXT, created_at_ms INTEGER, item_json TEXT, item_type TEXT);
    ${insert("thread_items", ["before", "inside", "empty", "huge"].map((thread_id) => ({ thread_id, created_at_ms: T("2026-01-02T00:00:00Z"), item_json: {}, item_type: "fileChange" })))}`);
  if (!ok || !okItems) return t.skip("no SQLite available to build the fixture");
  const r = await codex.read({ home, ...YEAR });
  // A total too large to be a real count is left out, and the store is still read.
  assert.deepEqual([r.sessions.map((s) => s.id), r.tokens, r.notes.length], [["before", "inside", "empty", "huge"], [tokens("2026-01-01T00:01:00Z", "inside", { unsplit: 420 })], 5]);
  const late = await codex.read({ home, ...YEAR, tokensSince: T("2026-01-01T00:02:00Z") });
  assert.deepEqual([late.sessions.length, late.tokens], [4, []]);
});

test("codex: an unreadable rollout is skipped and counted, and the rest is still read", { skip: CANT_LOCK }, async (t) => {
  const home = tmpHome(t);
  if (!(await makeCodexHome(home))) return t.skip("no SQLite available to build the fixture");
  const locked = `${home}${SESSIONS}/rollout-2026-04-01T13-00-00-locked.jsonl`;
  writeJsonl(locked, []);
  chmodSync(locked, 0o000);
  assert.deepEqual(await codex.read({ home, ...YEAR }), expected({ notes: ["1 file could not be read."] }));
});

test("codex: a damaged SQLite store gets an accurate note and the rollouts are still read", async (t) => {
  const home = tmpHome(t);
  if (!(await makeCodexHome(home))) return t.skip("no SQLite available to build the fixture");
  writeFileSync(`${home}/.codex/thread_history_1.sqlite`, "not a database");
  const r = await codex.read({ home, ...YEAR });
  assert.deepEqual([r.sessions.map((s) => s.id), r.notes], [
    ["cli-old", "tui-new", "tui-sub", "exec-run", "desk"],
    ["Codex's SQLite thread store could not be read, so only rollout files were read.", ...NOTES],
  ]);
});

// A quadratic scan of this argument takes minutes, so 5 s still catches one while leaving room for slow machines.
test("codex: a 500 KB tool argument with no whitespace is scanned in seconds, not minutes", async (t) => {
  const home = tmpHome(t);
  if (!(await makeCodexHome(home))) return t.skip("no SQLite available to build the fixture");
  const blob = "x".repeat(500000);
  writeJsonl(`${home}${SESSIONS}/rollout-2026-04-01T13-00-00-blob.jsonl`, [
    { timestamp: ISO("2026-04-01T13:00:00Z"), type: "session_meta", payload: { id: "blob", cwd: APP, source: "cli" } },
    { timestamp: ISO("2026-04-01T13:00:01Z"), type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: blob } },
    { timestamp: ISO("2026-04-01T13:00:02Z"), type: "response_item", payload: { type: "function_call", name: "exec_command", arguments: `${blob}/skills/huge/SKILL.md` } },
  ]);
  const start = performance.now();
  const r = await codex.read({ home, ...YEAR });
  assert.ok(performance.now() - start < 5000, `took ${Math.round(performance.now() - start)} ms`);
  // The path is cut to the last 1,024 characters before SKILL.md; the name is still found.
  assert.deepEqual(r.skills, [
    skill("2026-04-01T13:00:02Z", "huge", "agent", `${"x".repeat(1024 - "/skills/huge".length)}/skills/huge/SKILL.md`),
    ...expected().skills,
  ]);
});

test("codex: an unreadable history.jsonl loses only the prompts found nowhere else", { skip: CANT_LOCK }, async (t) => {
  const home = tmpHome(t);
  if (!(await makeCodexHome(home))) return t.skip("no SQLite available to build the fixture");
  chmodSync(`${home}/.codex/history.jsonl`, 0o000);
  const all = expected({ notes: ["1 file could not be read."] });
  assert.deepEqual(await codex.read({ home, ...YEAR }), { ...all, prompts: all.prompts.slice(1), coverage: { ...all.coverage, promptsSince: T("2026-04-01T09:00:03Z") } });
});

test("codex: CODEX_HOME set to home is refused, so ~/sessions is never walked", async (t) => {
  const home = tmpHome(t);
  writeJsonl(`${home}/sessions/rollout-x.jsonl`, [{ timestamp: ISO("2026-04-01T09:00:00Z"), type: "session_meta", payload: { id: "private", cwd: APP } }]);
  assert.deepEqual(await codex.read({ home, env: { CODEX_HOME: home }, ...YEAR }), result("codex", "Codex", {
    notes: ["Codex's folder is your home folder, above it, or a protected folder, so it was not read."],
  }));
});

test("codex: when the second database cannot be opened, the first one's copy is still removed", async (t) => {
  const home = tmpHome(t), tmp = tmpHome(t), saved = process.env.TMPDIR;
  if (!(await makeCodexHome(home))) return t.skip("no SQLite available to build the fixture");
  const savedLimit = SQLITE_LIMITS.maxBytes;
  SQLITE_LIMITS.maxBytes = 1024 ** 2;
  t.after(() => { SQLITE_LIMITS.maxBytes = savedLimit; });
  truncateSync(`${home}/.codex/thread_history_1.sqlite`, 1024 ** 2 + 1);
  process.env.TMPDIR = tmp;
  t.after(() => { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; });
  const r = await codex.read({ home, ...YEAR });
  assert.deepEqual([readdirSync(tmp), r.notes[0]], [[], "Codex's SQLite thread store is larger than 1 MB and was skipped, so only rollout files were read."]);
});

test("codex: fields with the wrong type skip that record in every store, and the rest is still read", async (t) => {
  const home = tmpHome(t);
  if (!(await makeHostileCodexHome(home))) return t.skip("no SQLite available to build the fixture");
  const thread = (id, t0, fields) => session(id, { cwd: APP, branch: "main", ...ten(t0), model: "gpt-5.5", ...fields });
  assert.deepEqual(await codex.read({ home, ...YEAR }), result("codex", "Codex", {
    coverage: coverage("2026-04-02T10:00:02Z", "2026-05-02T09:00:04Z", "2026-04-02T10:00:04Z", "2026-05-02T09:20:01Z"),
    // rollout-a's id is a number, so that file is skipped. SQLite keeps numbers put in TEXT columns as text.
    sessions: [
      session("b", { start: T("2026-04-02T10:00:00Z"), end: T("2026-04-02T10:00:04Z") }),
      thread("h", "2026-05-02T09:00:00Z", { cwd: "5", branch: null, model: "7" }),
      thread("h-child", "2026-05-02T09:10:00Z", { branch: "4", parentId: "h" }),
      thread("h-orphan", "2026-05-02T09:20:00Z"),
    ],
    // The three contents that are not lists and the session id that is an object are skipped, and an images
    // field that is a string counts no images.
    prompts: [
      prompt("2026-04-02T10:00:02Z", "b", null, "typed in b"),
      prompt("2026-04-03T08:00:00Z", null, null, "from history"),
      prompt("2026-05-02T09:00:04Z", "h", "5", "typed"),
    ],
    // The server name never leaves the adapter, and a tool name that is a number is not a tool call.
    toolCalls: [tool("2026-05-02T09:00:05Z", "h", "mcp"), tool("2026-05-02T09:10:01Z", "h-child", "patch"), tool("2026-05-02T09:20:01Z", "h-orphan", "patch")],
    subagents: [subagent("2026-05-02T09:10:00Z", "h")],
    notes: [...NOTES, "3 names were skipped because they do not look like a plain skill, command or agent name."],
  }));
});
