// A fake ~/.codex with all three stores: the SQLite thread store, rollout files, and history.jsonl.
import { join } from "node:path";
import { T, ISO, writeJson, writeJsonl, makeDb, insert, META, READ, SEARCH, SHELL } from "./helpers.js";

export const APP = "/home/dev/app";

const thread = (id, source, t, extra = {}) => ({ id, cwd: APP, git_branch: "main", model: "gpt-5.5", source, agent_role: null, created_at: Math.floor(T(t) / 1000), updated_at: Math.floor(T(t) / 1000) + 600, created_at_ms: T(t), updated_at_ms: T(t) + 600000, ...extra });
const item = (thread_id, item_type, t, json) => ({ thread_id, item_type, created_at_ms: T(t), item_json: { type: item_type, id: `i-${T(t)}`, ...json } });
const userItem = (tid, t, ...content) => item(tid, "userMessage", t, { content });

const spawnSource = (parent, role) => JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: parent, depth: 1, agent_nickname: "Curie", agent_role: role } } });

export async function makeCodexHome(home) {
  const dir = join(home, ".codex");
  // Older stores are left behind when Codex bumps the number; only the highest is current. The decoys sort
  // before 10 in a directory listing (1) and above it as strings (9).
  const threadsTable = "CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, git_branch TEXT, model TEXT, source TEXT, agent_role TEXT, created_at INTEGER, updated_at INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER, first_user_message TEXT);";
  for (const n of [9, 1]) await makeDb(join(dir, `state_${n}.sqlite`), `${threadsTable} ${insert("threads", [thread(`stale-${n}`, "cli", "2026-05-01T09:00:00Z")])}`);
  // Real Codex stores are WAL-mode databases, closed cleanly here so no -wal file is left.
  const ok = await makeDb(join(dir, "state_10.sqlite"), `
    PRAGMA journal_mode = WAL;
    ${threadsTable.replace("first_user_message TEXT", "first_user_message TEXT, tokens_used INTEGER NOT NULL DEFAULT 0")}
    ${insert("threads", [
      thread("desk", "vscode", "2026-05-01T09:00:00Z", { tokens_used: 5000 }),
      thread("script", "exec", "2026-05-01T09:30:00Z", { tokens_used: 300 }),
      thread("helper", spawnSource("desk", "explorer"), "2026-05-01T09:05:00Z", { git_branch: null, tokens_used: 700 }),
      thread("from-claude", "vscode", "2026-05-01T08:00:00Z", { tokens_used: 9999 }),
      // Listed but never migrated: its rollout file is read instead.
      thread("cli-old", "cli", "2026-04-01T09:00:00Z", { tokens_used: 111 }),
    ])}`);
  const okItems = await makeDb(join(dir, "thread_history_1.sqlite"), `
    PRAGMA journal_mode = WAL;
    CREATE TABLE thread_items (thread_id TEXT, turn_id TEXT, item_id TEXT, rollout_ordinal INTEGER, created_at_ms INTEGER, item_json TEXT, item_type TEXT);
    ${insert("thread_items", [
      userItem("desk", "2026-05-01T09:00:10Z", { type: "text", text: "fix the flaky test" }, { type: "localImage", path: "/tmp/a.png" }),
      userItem("desk", "2026-05-01T09:00:20Z", { type: "text", text: "<realtime_delegation>voice handoff</realtime_delegation>" }),
      userItem("desk", "2026-05-01T09:00:30Z", { type: "skill", name: "tdd", path: "/home/dev/.codex/skills/tdd/SKILL.md" }, { type: "text", text: "use tdd here" }),
      item("desk", "commandExecution", "2026-05-01T09:00:40Z", { command: "sed -n 1,80p /home/dev/.codex/skills/review/SKILL.md", aggregatedOutput: "..." }),
      item("desk", "mcpToolCall", "2026-05-01T09:00:50Z", { server: "linear", tool: "get_issue" }),
      item("desk", "collabAgentToolCall", "2026-05-01T09:00:55Z", { tool: "spawn_agent" }),
      item("desk", "agentMessage", "2026-05-01T09:01:00Z", { text: "You’re right, and good catch. You're right again." }),
      item("desk", "reasoning", "2026-05-01T09:01:05Z", { text: "you're absolutely right" }),
      userItem("script", "2026-05-01T09:30:10Z", { type: "text", text: "review this diff" }),
      item("script", "commandExecution", "2026-05-01T09:30:20Z", { command: "git diff" }),
      // The parent's brief to its subagent is a user message in the child thread, not a typed prompt.
      userItem("helper", "2026-05-01T09:05:05Z", { type: "text", text: "brief from desk: map the auth module" }),
      item("helper", "fileChange", "2026-05-01T09:05:10Z", {}),
      userItem("from-claude", "2026-05-01T08:00:10Z", { type: "text", text: "imported prompt" }),
      item("from-claude", "agentMessage", "2026-05-01T08:00:20Z", { text: "You're absolutely right" }),
    ].map((x) => ({ ...x, item_id: x.item_json.id })))}`);
  if (!ok || !okItems) return false;
  writeJson(join(dir, "external_agent_session_imports.json"), { records: [{ imported_thread_id: "from-claude", source_path: "/home/dev/.claude/projects/x/y.jsonl" }] });

  const meta = (id, t, extra = {}) => ({ timestamp: ISO(t), type: "session_meta", payload: { id, timestamp: ISO(t), cwd: APP, originator: "codex-tui", source: "cli", git: { branch: "old-branch" }, ...extra } });
  const at = (t, type, payload) => ({ timestamp: ISO(t), type, payload });
  // The thread's running totals so far, as Codex logs them after each model call.
  const spent = (t, input_tokens, cached_input_tokens, output_tokens, total_tokens = input_tokens + output_tokens) => at(t, "event_msg", { type: "token_count",
    info: { total_token_usage: { input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens: 1, total_tokens }, last_token_usage: { input_tokens: 77, cached_input_tokens: 0, output_tokens: 77, total_tokens: 154 } } });
  const userItemLine = (t, ...texts) => at(t, "response_item", { type: "message", role: "user", content: texts.map((text) => ({ type: "input_text", text })) });
  const sessions = join(dir, "sessions", "2026", "04", "01");
  // Older build: no user_message events, so the user-role items are the prompts, minus injected ones.
  writeJsonl(join(sessions, "rollout-2026-04-01T09-00-00-cli-old.jsonl"), [
    meta("cli-old", "2026-04-01T09:00:00Z"),
    at("2026-04-01T09:00:00Z", "turn_context", { model: "gpt-5" }),
    userItemLine("2026-04-01T09:00:01Z", "# AGENTS.md instructions for /home/dev/app\n\nbe nice"),
    userItemLine("2026-04-01T09:00:02Z", "<environment_context>\n  <cwd>/home/dev/app</cwd>\n</environment_context>"),
    userItemLine("2026-04-01T09:00:03Z", "rename the config flag"),
    // Typed text that happens to open with a tag is still a prompt.
    userItemLine("2026-04-01T09:00:03.500Z", "<div> is misaligned"),
    at("2026-04-01T09:00:04Z", "response_item", { type: "function_call", name: "exec_command", arguments: '{"cmd":"rg flag"}' }),
    // Running totals: the second event replaces the first. The third is lower, so the counter restarted and it adds.
    spent("2026-04-01T09:00:04Z", 100, 60, 10),
    at("2026-04-01T09:00:04Z", "event_msg", { type: "token_count", info: null }),
    spent("2026-04-01T09:00:05Z", 250, 200, 30),
    spent("2026-04-01T09:00:05Z", 20, 0, 5),
    at("2026-04-01T09:00:05Z", "response_item", { type: "custom_tool_call", name: "apply_patch", input: "*** Begin Patch" }),
    at("2026-04-01T09:00:06Z", "response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "Great question!" }] }),
    at("2026-04-01T09:00:06Z", "event_msg", { type: "agent_message", message: "Great question!" }),
  ]);
  // Newer build: the user_message event is the typed prompt; the matching user-role item is not counted again.
  writeJsonl(join(sessions, "rollout-2026-04-01T10-00-00-tui-new.jsonl"), [
    meta("tui-new", "2026-04-01T10:00:00Z", { git: null }),
    at("2026-04-01T10:00:01Z", "event_msg", { type: "user_message", message: "add a retry", local_images: ["/tmp/b.png"], text_elements: [] }),
    userItemLine("2026-04-01T10:00:01Z", "add a retry"),
    // A total with nothing to split it by.
    at("2026-04-01T10:00:01Z", "event_msg", { type: "token_count", info: { total_token_usage: { total_tokens: 500 } } }),
  ]);
  // A subagent file opens with a copy of its parent's history; only lines from subagent_history_start_ordinal are its own.
  writeJsonl(join(sessions, "rollout-2026-04-01T10-05-00-sub.jsonl"), [
    meta("tui-sub", "2026-04-01T10:05:00Z", { agent_nickname: "Noether", subagent_history_start_ordinal: 4, forked_from_id: "tui-new", source: { subagent: { thread_spawn: { parent_thread_id: "tui-new", agent_role: "worker" } } } }),
    at("2026-04-01T10:00:02Z", "response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "good catch (copied)" }] }),
    at("2026-04-01T10:00:03Z", "response_item", { type: "function_call", name: "exec_command", arguments: "{}" }),
    // The parent's running total, copied with its history. The subagent's own counter starts from zero.
    spent("2026-04-01T10:00:03Z", 9000, 8000, 900),
    at("2026-04-01T10:05:01Z", "response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "parent's instructions to the subagent" }] }),
    at("2026-04-01T10:05:02Z", "response_item", { type: "function_call", name: "exec_command", arguments: "{}" }),
    spent("2026-04-01T10:05:02Z", 40, 0, 2),
  ]);
  // `codex exec` runs are sessions, but what the script sent is not a typed prompt.
  writeJsonl(join(sessions, "rollout-2026-04-01T12-00-00-exec.jsonl"), [
    meta("exec-run", "2026-04-01T12:00:00Z", { source: "exec", originator: "codex_exec" }),
    userItemLine("2026-04-01T12:00:01Z", "summarize the diff"),
    at("2026-04-01T12:00:02Z", "response_item", { type: "function_call", name: "exec_command", arguments: '{"cmd":"git diff"}' }),
    spent("2026-04-01T12:00:02Z", 7, 0, 3),
  ]);
  // Already in the SQLite store, and an imported Claude Code session: both skipped.
  writeJsonl(join(sessions, "rollout-2026-04-01T11-00-00-desk.jsonl"), [meta("desk", "2026-05-01T09:00:00Z"), userItemLine("2026-05-01T09:00:10Z", "dup"), spent("2026-05-01T09:00:10Z", 123456, 0, 0)]);
  writeJsonl(join(sessions, "rollout-2026-04-01T11-30-00-imp.jsonl"), [meta("from-claude", "2026-05-01T08:00:00Z"), userItemLine("2026-05-01T08:00:10Z", "dup"), spent("2026-05-01T08:00:10Z", 123456, 0, 0)]);
  writeJsonl(join(dir, "history.jsonl"), [
    { session_id: "gone", ts: Math.floor(T("2026-02-01T08:00:00Z") / 1000), text: "a prompt whose session file is gone" },
    { session_id: "cli-old", ts: Math.floor(T("2026-04-01T09:00:03Z") / 1000), text: "rename the config flag" },
    { session_id: "from-claude", ts: Math.floor(T("2026-05-01T08:00:10Z") / 1000), text: "imported prompt" },
  ]);
  return true;
}

// Every main field with the wrong type, in each of the three stores. Nothing here may stop the read.
export async function makeHostileCodexHome(home) {
  const dir = join(home, ".codex");
  const ok = await makeDb(join(dir, "state_1.sqlite"), `
    CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, git_branch TEXT, model TEXT, source TEXT, agent_role TEXT, created_at INTEGER, updated_at INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER);
    ${insert("threads", [
      thread("h", "cli", "2026-05-02T09:00:00Z", { cwd: 5, model: 7, git_branch: null }),
      thread("h-child", JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: "h", agent_role: "<b>x</b>" } } }), "2026-05-02T09:10:00Z", { git_branch: 4 }),
      thread("h-orphan", JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: 9 } } }), "2026-05-02T09:20:00Z"),
    ])}`);
  const okItems = await makeDb(join(dir, "thread_history_1.sqlite"), `
    CREATE TABLE thread_items (thread_id TEXT, created_at_ms INTEGER, item_json TEXT, item_type TEXT);
    ${insert("thread_items", [
      item("h", "userMessage", "2026-05-02T09:00:01Z", { content: { type: "text", text: "object, not a list" } }),
      item("h", "userMessage", "2026-05-02T09:00:02Z", { content: 5 }),
      item("h", "userMessage", "2026-05-02T09:00:03Z", { content: "text, not a list" }),
      userItem("h", "2026-05-02T09:00:04Z", null, 5, { type: "text", text: "typed" }, { type: "skill", name: "<img src=x>" }, { type: "skill", name: 5, path: 6 }),
      item("h", "mcpToolCall", "2026-05-02T09:00:05Z", { server: { private: true }, tool: 5 }),
      item("h-child", "fileChange", "2026-05-02T09:10:01Z", {}),
      item("h-orphan", "fileChange", "2026-05-02T09:20:01Z", {}),
    ])}`);
  if (!ok || !okItems) return false;
  writeJson(join(dir, "external_agent_session_imports.json"), { records: [null, 5, { imported_thread_id: 7 }] });
  const at = (t, type, payload) => ({ timestamp: ISO(t), type, payload });
  const sessions = join(dir, "sessions", "2026", "04", "02");
  writeJsonl(join(sessions, "rollout-a.jsonl"), [{ timestamp: ISO("2026-04-02T09:00:00Z"), type: "session_meta", payload: { id: 42, cwd: APP } }]);
  writeJsonl(join(sessions, "rollout-b.jsonl"), [
    at("2026-04-02T10:00:00Z", "session_meta", { id: "b", cwd: 5, git: "main", source: 7 }),
    "null", "5", at("2026-04-02T10:00:00.500Z", "event_msg", null),
    at("2026-04-02T10:00:01Z", "turn_context", { model: { id: "x" } }),
    at("2026-04-02T10:00:02Z", "event_msg", { type: "user_message", message: "typed in b", images: "abc", local_images: 5 }),
    at("2026-04-02T10:00:03Z", "response_item", { type: "function_call", name: 7, arguments: 5 }),
    at("2026-04-02T10:00:03Z", "event_msg", { type: "token_count", info: "x" }),
    at("2026-04-02T10:00:03Z", "event_msg", { type: "token_count", info: { total_token_usage: 5 } }),
    at("2026-04-02T10:00:03Z", "event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: "900", cached_input_tokens: -4, output_tokens: 1.5, total_tokens: null } } }),
    at("2026-04-02T10:00:04Z", "response_item", { type: "message", role: "assistant", content: "great question" }),
  ]);
  writeJsonl(join(dir, "history.jsonl"), [{ session_id: { x: 1 }, ts: Math.floor(T("2026-04-03T08:00:00Z") / 1000), text: "from history" }, { ts: "soon", text: "x" }, "5"]);
  return true;
}

// A thread in the SQLite store started in META and a rollout started in ROLLOUT, whose tool calls name folders. Real
// commandExecution items carry their own cwd and fileChange items list changes[].path; the last call of each is from
// before the read window.
export const ROLLOUT = "/home/dev/meta2";
export async function makeCodexTouchHome(home) {
  const dir = join(home, ".codex");
  const t = (sec) => `2026-05-01T09:00:${String(sec).padStart(2, "0")}Z`;
  const run = (sec, command, cwd = META) => item("touch", "commandExecution", t(sec), { command, cwd, commandActions: [], aggregatedOutput: "", status: "completed" });
  const ok = await makeDb(join(dir, "state_1.sqlite"), `
    CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, git_branch TEXT, model TEXT, source TEXT, agent_role TEXT, created_at INTEGER, updated_at INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER);
    ${insert("threads", [{ ...thread("touch", "cli", t(0)), cwd: META }])}`)
    && await makeDb(join(dir, "thread_history_1.sqlite"), `
    CREATE TABLE thread_items (thread_id TEXT, created_at_ms INTEGER, item_json TEXT, item_type TEXT);
    ${insert("thread_items", [
      run(1, `sed -n 1,20p ${READ}`),
      run(2, `rg token ${SEARCH}`),
      ...SHELL.map((c, i) => run(10 + i, c)),
      run(30, "cd sub", `${META}/w`),
      item("touch", "commandExecution", t(31), { command: ["cd", "not-a-string"], cwd: META }),
      item("touch", "fileChange", t(32), { changes: [{ path: `${META}/repo-b/lib/util.ts`, kind: { type: "update" }, diff: "" }, { path: 5 }, "x"], status: "completed" }),
      item("touch", "fileChange", t(33), { changes: "not a list" }),
      { ...run(34, "cd late-only"), created_at_ms: T("2025-12-20T10:00:00Z") },
    ])}`);
  if (!ok) return false;
  const at = (sec, type, payload) => ({ timestamp: ISO(t(sec)), type, payload });
  const fn = (sec, args) => at(sec, "response_item", { type: "function_call", name: "exec_command", arguments: JSON.stringify(args), call_id: `c${sec}` });
  writeJsonl(join(dir, "sessions", "2026", "05", "01", "rollout-2026-05-01T09-00-00-roll.jsonl"), [
    at(0, "session_meta", { id: "roll", timestamp: ISO(t(0)), cwd: ROLLOUT, source: "cli" }),
    ...SHELL.map((cmd, i) => fn(10 + i, { cmd })),
    fn(30, { cmd: "cd sub", workdir: `${ROLLOUT}/w` }),
    fn(31, { cmd: ["cd", "not-a-string"] }),
    at(32, "response_item", { type: "custom_tool_call", name: "apply_patch", input: "*** Begin Patch\n*** Update File: repo-b/lib/util.ts\n@@\n-a\n+b\n*** Add File: /home/dev/meta2/new/x.ts\n+x\n*** End Patch" }),
    { ...fn(33, { cmd: "cd late-only" }), timestamp: ISO("2025-12-20T10:00:00Z") },
  ]);
  return true;
}
