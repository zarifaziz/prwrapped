// Codex keeps threads in three places, read in this order, each only for threads the earlier ones did not cover:
//   1. state_<n>.sqlite (threads) + thread_history_<n>.sqlite (items), written by current Codex builds,
//      which migrate old rollouts in and delete the files;
//   2. sessions/YYYY/MM/DD/rollout-*.jsonl (and plain archived_sessions/*.jsonl);
//   3. history.jsonl, typed prompts only, with no folder.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { newResult, finish, cover, window, within, overlaps, toMs, parse, lines, listFiles, countPhrases, phraseSql, addPhrases, toolName, eachFile, safeDir, nameOf, str, num, tok, tokenRow, TOKEN_FIELDS, spent, touch } from "./common.js";
import { openSqlite, json as J, columnNames, sqlNum, sqliteNote, wholeSql } from "./sqlite.js";

export const id = "codex";
export const name = "Codex";

export const signatures = [
  { where: "text", re: /chatgpt\.com\/codex/i },
  { where: "branch", re: /^codex\//i },
  // The bare word also turns up in PRs that only mention Codex, so every other signature outranks it.
  { where: "text", re: /\bcodex\b/i, weak: true },
];

// Codex puts AGENTS.md, environment and notification text into user-role messages, each opening with one of these
// wrappers. Threads imported from Claude Code bring Claude Code's own. Other text that starts with a tag was typed.
const INJECTED_TAGS = [
  "environment_context", "user_instructions", "user_shell_command", "turn_aborted", "subagent_notification", "skill",
  "realtime_delegation", "task-notification", "send_user_message_question_reply",
  "command-name", "command-message", "command-args", "bash-input", "bash-stdout", "bash-stderr",
  "local-command-stdout", "local-command-stderr", "local-command-caveat", "system-reminder",
];
const INJECTED = new RegExp(`^\\s*(<(${INJECTED_TAGS.join("|")})[\\s>]|# AGENTS\\.md instructions)`, "i");

const dirOf = ({ home, env = {} }) => env.CODEX_HOME || join(home, ".codex");

export function detect(opts) {
  const dir = dirOf(opts);
  return existsSync(join(dir, "sessions")) || !!latest(dir, "state") || existsSync(join(dir, "history.jsonl"));
}

export async function read(opts) {
  const dir = dirOf(opts), w = window(opts), r = newResult(id, name);
  if (!safeDir(dir, opts.home)) {
    r.notes.push("Codex's folder is your home folder, above it, or a protected folder, so it was not read.");
    return finish(r);
  }
  const skip = imported(dir), done = new Set();
  await readSqlite(dir, w, r, skip, done, opts.home);
  const files = [...listFiles(join(dir, "sessions"), ".jsonl", w.since, opts.home, r), ...listFiles(join(dir, "archived_sessions"), ".jsonl", w.since, opts.home, r)];
  await eachFile(r, files, (f) => readRollout(f, w, r, skip, done, opts.home));
  const history = join(dir, "history.jsonl");
  if (existsSync(history)) await eachFile(r, [history], (f) => readHistory(f, w, r, skip, done));
  r.notes.push(
    "Prompts sent by `codex exec` and by parent agents to subagents are not counted as typed prompts.",
    "Threads Codex imported from Claude Code are skipped, so they are not counted twice.",
    "Codex does not record slash commands or custom prompt names.",
    "Compressed archived sessions (.jsonl.zst) are not read.",
    "A thread in Codex's SQLite store has one token total with no split, counted whole on the day the thread started.",
  );
  return finish(r);
}

function latest(dir, prefix) {
  let names = [];
  try { names = readdirSync(dir); } catch { return null; }
  const hits = names.map((n) => n.match(new RegExp(`^${prefix}_(\\d+)\\.sqlite$`))).filter(Boolean).sort((a, b) => b[1] - a[1]);
  return hits.length ? join(dir, hits[0][0]) : null;
}

function imported(dir) {
  try {
    const records = JSON.parse(readFileSync(join(dir, "external_agent_session_imports.json"), "utf8"))?.records;
    return new Set((Array.isArray(records) ? records : []).map((x) => str(x?.imported_thread_id)).filter(Boolean));
  } catch { return new Set(); }
}

function prompt(r, t, sessionId, cwd, texts, images) {
  const text = texts.filter((x) => typeof x === "string" && !INJECTED.test(x)).join("\n");
  if (!text.trim()) return;
  cover(r, "prompts", t);
  r.prompts.push({ t, sessionId, cwd, text, images });
}

// The whitespace-free run ending in skills/<name>/SKILL.md, at most 1,024 characters back. A scan, not a regex
// like \S*skills\/..., because tool arguments are untrusted and that form backtracks quadratically on long runs.
function agentSkill(r, t, command) {
  if (typeof command !== "string") return;
  let i = command.indexOf("/SKILL.md");
  for (let tries = 0; i >= 0 && tries < 20; tries++, i = command.indexOf("/SKILL.md", i + 1)) {
    let s = i;
    while (s > 0 && i - s < 1024 && !/\s/.test(command[s - 1])) s--;
    const m = /skills\/([\w.-]+)$/.exec(command.slice(s, i)), n = m && nameOf(r, m[1]);
    if (n) { r.skills.push({ t, name: n, by: "agent", path: command.slice(s, i + 9) }); return; }
  }
}

function spawnOf(source) {
  if (typeof source === "string" && source.startsWith("{")) source = parse(source);
  return source?.subagent?.thread_spawn ?? null;
}

const ITEM_TOOL = new Map([["commandExecution", "shell"], ["fileChange", "patch"], ["webSearch", "websearch"], ["imageView", "view_image"]]);

async function readSqlite(dir, w, r, skip, done, home) {
  const statePath = latest(dir, "state"), historyPath = latest(dir, "thread_history");
  if (!statePath || !historyPath) return;
  const label = "Codex's SQLite thread store", then = ", so only rollout files were read";
  const state = await openSqlite(statePath);
  if (!state.db) { r.notes.push(sqliteNote(label, state.problem, then)); return; }
  const win = `created_at_ms BETWEEN ${sqlNum(w.since)} AND ${sqlNum(w.until)}`;
  const tools = `'commandExecution', 'fileChange', 'webSearch', 'imageView', 'mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall'`;
  let rows, hist = null;
  try {
    hist = await openSqlite(historyPath);
    if (!hist.db) { r.notes.push(sqliteNote(label, hist.problem, then)); return; }
    // Later Codex builds added these columns, so an older store lacks them.
    const cols = columnNames(state.db, "threads"), or = (c) => (cols.has(c) ? c : "NULL");
    rows = {
      threads: state.db.all(`SELECT id, cwd, git_branch, ${or("model")} AS model, source, ${or("agent_role")} AS agent_role, coalesce(${or("created_at_ms")}, created_at * 1000) AS start, coalesce(${or("updated_at_ms")}, updated_at * 1000) AS end, ${cols.has("tokens_used") ? wholeSql("tokens_used") : "0"} AS tokens_used FROM threads`),
      withItems: hist.db.all("SELECT DISTINCT thread_id FROM thread_items"),
      users: hist.db.all(`SELECT thread_id, created_at_ms AS t, json_extract(${J("item_json")}, '$.content') AS content FROM thread_items WHERE item_type = 'userMessage' AND ${win}`),
      tools: hist.db.all(`SELECT thread_id, item_type, created_at_ms AS t, json_extract(${J("item_json")}, '$.server') AS server, json_extract(${J("item_json")}, '$.tool') AS tool, CASE WHEN item_type = 'commandExecution' THEN json_extract(${J("item_json")}, '$.command') END AS command,
        CASE WHEN item_type = 'commandExecution' THEN json_extract(${J("item_json")}, '$.cwd') END AS workdir,
        CASE WHEN item_type = 'fileChange' THEN (SELECT json_group_array(json_extract(c.value, '$.path')) FROM json_each(${J("item_json")}, '$.changes') c WHERE c.type = 'object') END AS files
        FROM thread_items WHERE item_type IN (${tools}) AND ${win}`),
      phrases: hist.db.all(`SELECT thread_id, ${phraseSql(`json_extract(${J("item_json")}, '$.text')`)} FROM thread_items WHERE item_type = 'agentMessage' AND ${win} GROUP BY thread_id`),
    };
  } catch (e) {
    r.notes.push(sqliteNote(label, e?.code, then));
    return;
  } finally { state.db.close(); hist?.db?.close(); }
  const threads = new Map();
  for (const x of rows.threads) if (!skip.has(x.id)) threads.set(x.id, x);
  for (const x of rows.withItems) if (threads.has(x.thread_id)) done.add(x.thread_id);
  for (const x of threads.values()) {
    if (!done.has(x.id)) continue;
    const spawn = spawnOf(x.source);
    const s = { id: x.id, cwd: str(x.cwd), branch: str(x.git_branch), start: toMs(num(x.start)), end: toMs(num(x.end)), parentId: str(spawn?.parent_thread_id), model: str(x.model) };
    if (!overlaps(s, w)) continue;
    r.sessions.push(s);
    if (spent(s.start, w) && tok(x.tokens_used)) r.tokens.push({ ...tokenRow(s.start, s.id), unsplit: tok(x.tokens_used) });
    if (s.parentId && within(s.start, w)) { cover(r, "tools", s.start); r.subagents.push({ t: s.start, sessionId: s.parentId, type: nameOf(r, spawn.agent_role ?? x.agent_role) }); }
  }
  const typed = (tid) => { const x = threads.get(tid); return x && x.source !== "exec" && !spawnOf(x.source); };
  for (const x of rows.users) {
    if (!typed(x.thread_id)) continue;
    const parsed = parse(x.content), content = Array.isArray(parsed) ? parsed : [];
    for (const c of content) {
      const n = c?.type === "skill" ? nameOf(r, c.name) : null;
      if (n) r.skills.push({ t: x.t, name: n, by: "user", path: str(c.path) });
    }
    prompt(r, x.t, x.thread_id, threads.get(x.thread_id).cwd || null, content.filter((c) => c?.type === "text").map((c) => c.text), content.filter((c) => c?.type === "localImage").length);
  }
  for (const x of rows.tools) {
    if (!threads.has(x.thread_id)) continue;
    const n = ITEM_TOOL.get(x.item_type) ?? (x.item_type === "mcpToolCall" ? "mcp" : toolName(x.tool));
    cover(r, "tools", x.t);
    r.toolCalls.push({ t: x.t, sessionId: x.thread_id, name: n });
    agentSkill(r, x.t, x.command);
    const files = parse(x.files);
    touch(r, home, threads.get(x.thread_id).cwd, str(x.workdir), { files: Array.isArray(files) ? files : [], command: x.command });
  }
  for (const x of rows.phrases) if (threads.has(x.thread_id)) addPhrases(r.phrases, x);
}

async function readRollout(file, w, r, skip, done, home) {
  let meta = null, start = 0, model = null, i = -1;
  const s = { id: null, cwd: null, branch: null, start: null, end: null, parentId: null, model: null };
  const events = [], fallback = [];
  let usage = null, last = null;
  for await (const line of lines(file)) {
    i++;
    const d = parse(line), p = d?.payload ?? {};
    if (!meta) {
      if (d?.type !== "session_meta" || !str(p.id) || skip.has(p.id) || done.has(p.id)) return;
      meta = p;
      // A subagent file starts with a copy of its parent's history; its own work begins at this line.
      start = Number.isInteger(p.subagent_history_start_ordinal) ? p.subagent_history_start_ordinal : 0;
      Object.assign(s, { id: p.id, cwd: str(p.cwd), branch: str(p.git?.branch), parentId: str(spawnOf(p.source)?.parent_thread_id) });
    }
    if (i < start && i > 0) continue;
    const t = toMs(d?.timestamp ?? p.timestamp);
    if (t === null) continue;
    if (s.start === null || t < s.start) s.start = t;
    if (s.end === null || t > s.end) s.end = t;
    if (d.type === "turn_context") model ??= str(p.model);
    if (d.type === "event_msg" && p.type === "token_count" && typeof p.info?.total_token_usage === "object" && p.info.total_token_usage) {
      const now = running(p.info.total_token_usage), restarted = last && TOKEN_FIELDS.some((f) => now[f] < last[f]);
      if (spent(t, w)) {
        usage ??= tokenRow(t, s.id);
        for (const f of TOKEN_FIELDS) usage[f] += now[f] - (last && !restarted ? last[f] : 0);
      }
      last = now;
    }
    if (!within(t, w)) continue;
    if (d.type === "event_msg" && p.type === "user_message") events.push({ t, texts: [p.message], images: (Array.isArray(p.images) ? p.images.length : 0) + (Array.isArray(p.local_images) ? p.local_images.length : 0) });
    if (d.type !== "response_item") continue;
    if (p.type === "message" && p.role === "user") {
      const c = Array.isArray(p.content) ? p.content : [];
      fallback.push({ t, texts: c.filter((x) => x?.type === "input_text").map((x) => x.text), images: c.filter((x) => x?.type === "input_image").length });
    }
    if (p.type === "message" && p.role === "assistant") {
      cover(r, "tools", t);
      for (const x of Array.isArray(p.content) ? p.content : []) countPhrases(x?.text, r.phrases);
    }
    if ((p.type === "function_call" || p.type === "custom_tool_call") && str(p.name)) {
      cover(r, "tools", t);
      r.toolCalls.push({ t, sessionId: s.id, name: toolName(p.name) });
      agentSkill(r, t, p.arguments ?? p.input);
      const args = p.type === "function_call" && typeof p.arguments === "string" ? parse(p.arguments) : null;
      touch(r, home, s.cwd, str(args?.workdir), { command: args?.cmd, patch: p.type === "custom_tool_call" && p.name === "apply_patch" ? p.input : null });
    }
  }
  if (!meta) return;
  done.add(s.id);
  s.model = model;
  if (usage && TOKEN_FIELDS.some((f) => usage[f])) r.tokens.push(usage);
  if (!overlaps(s, w)) return;
  r.sessions.push(s);
  const spawn = spawnOf(meta.source);
  if (s.parentId && within(s.start, w)) { cover(r, "tools", s.start); r.subagents.push({ t: s.start, sessionId: s.parentId, type: nameOf(r, spawn?.agent_role) }); }
  if (s.parentId || meta.source === "exec") return;
  // Newer builds log each typed message as a user_message event; older ones only have the user-role items.
  for (const m of events.length ? events : fallback) prompt(r, m.t, s.id, s.cwd, m.texts, m.images);
}

// A token_count event carries the thread's running totals, so a thread's usage is the growth between events, never
// their sum. A total that drops means the counter restarted, and the new value counts from zero. input_tokens
// includes the cached ones and output_tokens the reasoning ones; a total above input plus output has no split.
function running(u) {
  const input = tok(u.input_tokens), cacheRead = Math.min(tok(u.cached_input_tokens), input), output = tok(u.output_tokens);
  return { input: input - cacheRead, output, cacheRead, cacheWrite: 0, unsplit: Math.max(0, tok(u.total_tokens) - input - output) };
}

async function readHistory(file, w, r, skip, done) {
  for await (const line of lines(file)) {
    const e = parse(line);
    const t = typeof e?.ts === "number" ? e.ts * 1000 : null;
    if (!within(t, w) || skip.has(e.session_id) || done.has(e.session_id)) continue;
    prompt(r, t, str(e.session_id), null, [e.text], 0);
  }
}
