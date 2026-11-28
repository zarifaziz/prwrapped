// OpenCode has stored sessions three ways. Newest first, each read only for session ids the earlier ones did not have:
//   2.x  SQLite session_v2 / session_message / session_part (1.18 builds: session / session_message)
//   1.2+ SQLite session / message / part (kept after the 2.x migration)
//   1.1  JSON files under storage/{session,message,part}
import { existsSync } from "node:fs";
import { join } from "node:path";
import { newResult, finish, cover, window, within, overlaps, toMs, parse, countPhrases, phraseSql, addPhrases, toolName, safeDir, safeFile, listFiles, eachFile, nameOf, str, num, tok, tokenRow, spent, readSmall, touch } from "./common.js";
import { openSqlite, json as J, tableNames, columnNames, sqlNum, sqliteNote, wholeSql } from "./sqlite.js";

export const id = "opencode";
export const name = "OpenCode";

// OpenCode's GitHub Action commits as this bot and names branches opencode/issue<N>-... or opencode/pr<N>-...
export const signatures = [
  { where: "committer", re: /^opencode-agent\[bot\]$/i },
  { where: "branch", re: /^opencode\/(issue|pr)\d+-/i },
];

const dataOf = ({ home, env = {} }) => (env.XDG_DATA_HOME ? join(env.XDG_DATA_HOME, "opencode") : join(home, ".local", "share", "opencode"));
const dbOf = (opts) => opts.env?.OPENCODE_DB || join(dataOf(opts), "opencode.db");

export function detect(opts) {
  return existsSync(dbOf(opts)) || existsSync(join(dataOf(opts), "storage", "session"));
}

export async function read(opts) {
  const w = window(opts), r = newResult(id, name), seen = new Set();
  const path = dbOf(opts);
  if (existsSync(path) || opts.env?.OPENCODE_DB) {
    if (!safeFile(path, opts.home)) r.notes.push("OpenCode's database path is not one PR Wrapped reads (it must be an absolute path to a file, not in your home folder itself or a protected folder), so the database was not read.");
    else await readDb(path, w, r, seen, opts.home);
  }
  const storage = join(dataOf(opts), "storage");
  if (safeDir(storage, opts.home)) await readJson(storage, w, r, seen, opts.home);
  r.notes.push(
    "OpenCode does not record git branches.",
    "Slash commands are only recoverable when they ran as a subtask; a command that expands into a prompt counts as a typed prompt.",
  );
  return finish(r);
}

// Any failure here leaves the JSON-era files below still to be read.
async function readDb(path, w, r, seen, home) {
  const label = "OpenCode's database";
  const { db, problem } = await openSqlite(path);
  if (!db) { r.notes.push(sqliteNote(label, problem)); return; }
  try {
    const tables = tableNames(db), before = r.sessions.length;
    // 2.x keeps sessions in session_v2. 1.18 builds already write some sessions' messages to session_message, keyed
    // to session, and the rest to message and part.
    const sessionTable = tables.has("session_v2") ? "session_v2" : tables.has("session") ? "session" : null;
    if (sessionTable && tables.has("session_message")) readV2(db, tables, sessionTable, w, r, seen, home);
    if (tables.has("session") && tables.has("message") && tables.has("part")) readV1(db, w, r, seen, home);
    // Decided over the whole store, not the period: a session that reaches into it may have all its messages before it.
    // A message counts when it has a shape the reads above take, so a newer format is noticed, not counted as zero.
    const readable = [
      tables.has("message") && `SELECT 1 FROM message WHERE json_extract(${J("data")}, '$.role') IN ('user', 'assistant')`,
      tables.has("session_message") && `SELECT 1 FROM session_message WHERE json_valid(data) AND type IN ('user', 'skill', 'assistant')`,
    ].filter(Boolean);
    const none = !readable.length || !db.all(`SELECT 1 AS x FROM (${readable.join(" UNION ALL ")}) LIMIT 1`).length;
    if (r.sessions.length > before && none) {
      r.notes.push("OpenCode's database has sessions in this period but none of their messages could be read, so its prompts and tool calls are not counted.");
    }
  } catch (e) {
    r.notes.push(sqliteNote(label, e?.code));
  } finally { db.close(); }
}

function addSession(r, w, s) {
  if (!overlaps(s, w)) return;
  r.sessions.push(s);
}

// One tool part, in either storage era, from a session started in cwd. Subagent runs are counted from task/subagent
// calls, not child sessions. MCP tools are saved as <server>_<tool>, which cannot be told apart from a built-in such
// as apply_patch, so they pass through toolName unchanged.
function addTool(r, t, sessionId, x, cwd, home) {
  const raw = str(x.tool);
  if (raw === null) return;
  const n = toolName(raw);
  cover(r, "tools", t);
  r.toolCalls.push({ t, sessionId, name: n });
  touch(r, home, cwd, str(x.workdir), { files: [x.filePath], dirs: [x.path], command: n === "shell" ? x.command : null, patch: x.patchText });
  const skill = n === "skill" ? nameOf(r, x.skill || x.skillId) : null;
  if (skill) r.skills.push({ t, name: skill, by: "agent", path: null });
  if (n !== "subagent") return;
  r.subagents.push({ t, sessionId, type: nameOf(r, x.agent) });
  const command = nameOf(r, typeof x.command === "string" ? x.command.replace(/^\//, "") : null);
  if (command) { cover(r, "prompts", t); r.commands.push({ t, name: command }); }
}

function addPrompt(r, t, sessionId, cwd, text, images) {
  if (!text.trim()) return;
  cover(r, "prompts", t);
  r.prompts.push({ t, sessionId, cwd, text, images });
}

// An assistant message's tokens: { input, output, reasoning, cache: { read, write } }. Reasoning is output the model
// wrote, kept apart from the reply.
const TOKEN_PATHS = { input: ["$.tokens.input"], output: ["$.tokens.output", "$.tokens.reasoning"], cacheRead: ["$.tokens.cache.read"], cacheWrite: ["$.tokens.cache.write"] };
// total(), not sum(): it adds as floating point, so a run of huge counts cannot raise an integer overflow.
const tokenSql = (col) => Object.entries(TOKEN_PATHS).map(([f, paths]) => `total(${paths.map((p) => wholeSql(`json_extract(${J(col)}, '${p}')`)).join(" + ")}) AS ${f}`).join(", ");

// rows: one per session, from tokenSql grouped by session.
function addTokens(r, sessions, rows) {
  for (const x of rows) {
    const row = { ...tokenRow(x.t, x.sid), input: tok(x.input), output: tok(x.output), cacheRead: tok(x.cacheRead), cacheWrite: tok(x.cacheWrite) };
    if (sessions.has(x.sid) && row.input + row.output + row.cacheRead + row.cacheWrite) r.tokens.push(row);
  }
}

// The tool input fields that name a path, as OpenCode keeps them in a tool part's state.input.
const inputPaths = (v) => ["filePath", "path", "workdir", "patchText"].map((k) => `json_extract(${v}, '$.state.input.${k}') AS ${k}`).join(", ");

const modelId = (m) => str(typeof m === "string" ? parse(m)?.id : m?.id);

// Only sessions with rows in session_message are taken here, so a session kept the 1.x way is left to readV1.
function readV2(db, tables, sessionTable, w, r, seen, home) {
  const win = (col) => `${col} BETWEEN ${sqlNum(w.since)} AND ${sqlNum(w.until)}`;
  const model = columnNames(db, sessionTable).has("model") ? "model" : "NULL AS model";
  const sessions = new Map();
  for (const x of db.all(`SELECT id, parent_id, directory, time_created, time_updated, ${model} FROM ${sessionTable} WHERE id IN (SELECT session_id FROM session_message)`)) {
    seen.add(x.id);
    const s = { id: x.id, cwd: str(x.directory), branch: null, start: toMs(num(x.time_created)), end: toMs(num(x.time_updated)), parentId: str(x.parent_id), model: modelId(x.model) };
    sessions.set(x.id, s);
    addSession(r, w, s);
  }
  for (const x of db.all(`SELECT m.session_id, m.type, m.time_created AS t,
      json_extract(${J("m.data")}, '$.text') AS text,
      CASE WHEN m.type = 'skill' THEN json_extract(${J("m.data")}, '$.name') END AS skill,
      (SELECT json_group_array(json_extract(${J("s.value")}, '$.name')) FROM json_each(${J("m.data")}, '$.skills') s) AS skills,
      (SELECT count(*) FROM json_each(${J("m.data")}, '$.files') f WHERE json_extract(${J("f.value")}, '$.mime') LIKE 'image/%') AS images
    FROM session_message m WHERE m.type IN ('user', 'skill') AND ${win("m.time_created")}`)) {
    const s = sessions.get(x.session_id);
    if (!s) continue;
    const skill = nameOf(r, x.skill);
    if (skill) { cover(r, "prompts", x.t); r.skills.push({ t: x.t, name: skill, by: "user", path: null }); }
    const skills = parse(x.skills);
    for (const n of Array.isArray(skills) ? skills.map((k) => nameOf(r, k)) : []) if (n) r.skills.push({ t: x.t, name: n, by: "user", path: null });
    if (x.type === "user" && !s.parentId && typeof x.text === "string") addPrompt(r, x.t, s.id, s.cwd, x.text, x.images);
  }
  const fields = (col) => { const v = J(col); return `json_extract(${v}, '$.name') AS tool, json_extract(${v}, '$.state.input.name') AS skill, json_extract(${v}, '$.state.input.id') AS skillId,
    coalesce(json_extract(${v}, '$.state.input.agent'), json_extract(${v}, '$.state.input.subagent_type')) AS agent, json_extract(${v}, '$.state.input.command') AS command,
    ${inputPaths(v)}` };
  const tools = [`SELECT m.session_id, coalesce(json_extract(${J("c.value")}, '$.time.created'), m.time_created) AS t, ${fields("c.value")}
    FROM session_message m, json_each(${J("m.data")}, '$.content') c WHERE m.type = 'assistant' AND json_extract(${J("c.value")}, '$.type') = 'tool' AND ${win("m.time_created")}`];
  const texts = [`SELECT m.session_id, json_extract(${J("c.value")}, '$.text') AS text FROM session_message m, json_each(${J("m.data")}, '$.content') c
    WHERE m.type = 'assistant' AND json_extract(${J("c.value")}, '$.type') = 'text' AND ${win("m.time_created")}`];
  // Newer 2.x builds move assistant content out of the message row into session_part, one row per item.
  if (tables.has("session_part")) {
    tools.push(`SELECT p.session_id, coalesce(json_extract(${J("p.data")}, '$.time.created'), p.time_created) AS t, ${fields("p.data")} FROM session_part p WHERE p.type = 'tool' AND ${win("p.time_created")}`);
    texts.push(`SELECT p.session_id, json_extract(${J("p.data")}, '$.text') AS text FROM session_part p WHERE p.type = 'text' AND ${win("p.time_created")}`);
  }
  for (const x of db.all(tools.join(" UNION ALL "))) if (sessions.has(x.session_id)) addTool(r, x.t, x.session_id, x, sessions.get(x.session_id).cwd, home);
  addTokens(r, sessions, db.all(`SELECT m.session_id AS sid, min(m.time_created) AS t, ${tokenSql("m.data")} FROM session_message m WHERE m.type = 'assistant' AND ${win("m.time_created")} AND m.time_created >= ${sqlNum(w.tokensSince)} GROUP BY m.session_id`));
  for (const x of db.all(`SELECT session_id, ${phraseSql("text")} FROM (${texts.join(" UNION ALL ")}) GROUP BY session_id`)) {
    if (sessions.has(x.session_id)) addPhrases(r.phrases, x);
  }
}

function readV1(db, w, r, seen, home) {
  const hasModel = columnNames(db, "session").has("model");
  const sessions = new Map();
  for (const x of db.all(`SELECT id, parent_id, directory, time_created, time_updated${hasModel ? ", model" : ""} FROM session`)) {
    if (seen.has(x.id)) continue;
    seen.add(x.id);
    const s = { id: x.id, cwd: str(x.directory), branch: null, start: toMs(num(x.time_created)), end: toMs(num(x.time_updated)), parentId: str(x.parent_id), model: modelId(x.model) };
    sessions.set(x.id, s);
  }
  const rows = db.all(`SELECT p.session_id AS sid, p.message_id AS mid, json_extract(${J("m.data")}, '$.role') AS role, m.time_created AS mt,
      json_extract(${J("m.data")}, '$.modelID') AS modelID,
      json_extract(${J("p.data")}, '$.type') AS type,
      CASE WHEN json_extract(${J("m.data")}, '$.role') = 'user' AND json_extract(${J("p.data")}, '$.type') = 'text' THEN json_extract(${J("p.data")}, '$.text') END AS text,
      json_extract(${J("p.data")}, '$.synthetic') AS synthetic, json_extract(${J("p.data")}, '$.ignored') AS ignored, json_extract(${J("p.data")}, '$.mime') AS mime,
      json_extract(${J("p.data")}, '$.tool') AS tool, json_extract(${J("p.data")}, '$.state.input.name') AS skill,
      json_extract(${J("p.data")}, '$.state.input.subagent_type') AS agent, json_extract(${J("p.data")}, '$.state.input.command') AS command, ${inputPaths(J("p.data"))},
      coalesce(json_extract(${J("p.data")}, '$.state.time.start'), p.time_created) AS pt
    FROM part p JOIN message m ON m.id = p.message_id
    WHERE json_extract(${J("p.data")}, '$.type') IN ('text', 'tool', 'file', 'compaction', 'subtask')
      AND m.time_created BETWEEN ${sqlNum(w.since)} AND ${sqlNum(w.until)}
    ORDER BY m.time_created, p.id`);
  addV1Parts(r, w, sessions, rows, home);
  addTokens(r, sessions, db.all(`SELECT m.session_id AS sid, min(m.time_created) AS t, ${tokenSql("m.data")} FROM message m
      WHERE json_extract(${J("m.data")}, '$.role') = 'assistant' AND m.time_created BETWEEN ${sqlNum(w.tokensSince)} AND ${sqlNum(w.until)} GROUP BY m.session_id`));
  for (const x of db.all(`SELECT p.session_id, ${phraseSql(`json_extract(${J("p.data")}, '$.text')`)} FROM part p JOIN message m ON m.id = p.message_id
      WHERE json_extract(${J("m.data")}, '$.role') = 'assistant' AND json_extract(${J("p.data")}, '$.type') = 'text'
        AND m.time_created BETWEEN ${sqlNum(w.since)} AND ${sqlNum(w.until)} GROUP BY p.session_id`)) {
    if (sessions.has(x.session_id)) addPhrases(r.phrases, x);
  }
}

// rows: one per part, ordered by message. Typed prompts are user messages in root sessions, made of text parts
// that OpenCode did not add itself (synthetic) or hide (ignored); messages carrying a compaction are summaries.
function addV1Parts(r, w, sessions, rows, home) {
  const users = new Map();
  for (const x of rows) {
    const s = sessions.get(x.sid);
    if (!s) continue;
    if (x.role === "assistant") {
      s.model ??= str(x.modelID);
      if (x.type === "tool" && within(x.pt, w)) addTool(r, x.pt, x.sid, x, s.cwd, home);
      continue;
    }
    if (x.role !== "user" || s.parentId) continue;
    const u = users.get(x.mid) ?? users.set(x.mid, { t: x.mt, s, texts: [], images: 0, compaction: false }).get(x.mid);
    if (x.type === "compaction") u.compaction = true;
    if (x.type === "file" && typeof x.mime === "string" && x.mime.startsWith("image/")) u.images++;
    if (x.type === "text" && !x.synthetic && !x.ignored && typeof x.text === "string") u.texts.push(x.text);
  }
  for (const u of users.values()) if (!u.compaction) addPrompt(r, u.t, u.s.id, u.s.cwd, u.texts.join("\n"), u.images);
  for (const s of sessions.values()) addSession(r, w, s);
}

// Ids from file content are joined into paths, so anything but a plain id (say "../..") is refused.
const ID = /^[\w-]+$/;
const isId = (x) => typeof x === "string" && ID.test(x);

// Layout: session/<projectID>/<sessionID>.json, message/<sessionID>/<messageID>.json, part/<messageID>/<partID>.json.
async function readJson(storage, w, r, seen, home) {
  const json = (dir) => listFiles(dir, ".json", 0, home, r);
  const sessions = new Map();
  await eachFile(r, json(join(storage, "session")), (f) => {
    const x = parse(readSmall(f));
    if (!isId(x?.id) || seen.has(x.id)) return;
    seen.add(x.id);
    sessions.set(x.id, { id: x.id, cwd: str(x.directory), branch: null, start: toMs(num(x.time?.created)), end: toMs(num(x.time?.updated)), parentId: str(x.parentID), model: null });
  });
  const rows = [], used = new Map();
  for (const sid of sessions.keys()) {
    await eachFile(r, json(join(storage, "message", sid)), async (mf) => {
      const m = parse(readSmall(mf)), mt = num(m?.time?.created);
      if (!isId(m?.id) || !within(mt, w)) return;
      if (m.role === "assistant" && typeof m.tokens === "object" && m.tokens && spent(mt, w)) {
        const u = used.get(sid) ?? used.set(sid, { sid, t: mt, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }).get(sid), k = m.tokens;
        u.t = Math.min(u.t, mt);
        u.input += tok(k.input); u.output += tok(k.output) + tok(k.reasoning); u.cacheRead += tok(k.cache?.read); u.cacheWrite += tok(k.cache?.write);
      }
      await eachFile(r, json(join(storage, "part", m.id)), (pf) => {
        const p = parse(readSmall(pf));
        if (typeof p?.type !== "string") return;
        if (m.role === "assistant" && p.type === "text") countPhrases(p.text, r.phrases);
        rows.push({
          sid, mid: m.id, role: m.role, mt, modelID: m.modelID, type: p.type, text: m.role === "user" ? p.text : undefined,
          synthetic: p.synthetic, ignored: p.ignored, mime: p.mime, tool: p.tool, skill: p.state?.input?.name,
          agent: p.state?.input?.subagent_type, command: p.state?.input?.command, pt: num(p.state?.time?.start) ?? mt,
          filePath: p.state?.input?.filePath, path: p.state?.input?.path, workdir: p.state?.input?.workdir, patchText: p.state?.input?.patchText,
        });
      });
    });
  }
  addV1Parts(r, w, sessions, rows, home);
  addTokens(r, sessions, used.values());
}
