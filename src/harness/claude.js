// Claude Code: typed prompts from history.jsonl, everything else from the per-session transcripts.
import { existsSync, readFileSync } from "node:fs";
import { join, basename, dirname } from "node:path";
import { newResult, finish, cover, window, within, overlaps, toMs, parse, lines, listFiles, countPhrases, toolName, eachFile, safeDir, nameOf, str, tok, tokenRow, spent, touch } from "./common.js";

export const id = "claude";
export const name = "Claude Code";

export const signatures = [
  { where: "text", re: /generated with \[?claude code|co-authored-by: claude|claude\.ai\/code|anthropic\.com/i },
  { where: "branch", re: /^claude\//i },
];

// Claude Code's own commands, left out so the list shows the user's custom skills and commands.
const BUILTIN = new Set("add-dir agents artifacts btw bug clear compact config context cost doctor effort exit export fast feedback help hooks ide init keybindings login logout loop mcp memory model output-style permissions plugin plugins privacy-settings rate-limit-options release-notes reload-plugins resume review rewind schedule security-review status statusline tasks terminal-setup theme todos upgrade usage vim workflows".split(" "));
const COMMAND = /^\/([a-z][\w:.-]*)(\s|$)/;
const IMAGE = /\[Image #\d+\]/g;

const dirOf = ({ home, env = {} }) => env.CLAUDE_CONFIG_DIR || join(home, ".claude");

export function detect(opts) {
  const dir = dirOf(opts);
  return existsSync(join(dir, "history.jsonl")) || existsSync(join(dir, "projects"));
}

export async function read(opts) {
  const dir = dirOf(opts), w = window(opts), r = newResult(id, name);
  if (!safeDir(dir, opts.home)) {
    r.notes.push("Claude Code's config folder is your home folder, above it, or a protected folder, so it was not read.");
    return finish(r);
  }
  const history = join(dir, "history.jsonl");
  if (existsSync(history)) await eachFile(r, [history], (f) => readHistory(f, w, r));
  // Resumed and forked sessions copy earlier lines into a new transcript, so an assistant line counts once per
  // uuid, and a tool call once per tool_use id (for lines without a uuid).
  const ids = new Set(), usage = { rows: new Map(), seen: new Map() };
  await eachFile(r, listFiles(join(dir, "projects"), ".jsonl", w.since, opts.home, r), (f) => readTranscript(f, w, r, ids, usage, opts.home));
  r.tokens.push(...usage.rows.values());
  r.notes.push(
    "Claude Code deletes transcripts after a retention period (30 days unless cleanupPeriodDays is set), so sessions, tool calls, skills and subagents start at coverage.toolsSince.",
    "Typed /commands are listed as commands; a /name that runs a skill is not told apart from a custom command.",
    "Token counts come from the same transcripts, so they start at coverage.toolsSince too. A subagent's tokens are in its parent session's row.",
  );
  return finish(r);
}

async function readHistory(file, w, r) {
  for await (const line of lines(file)) {
    const e = parse(line), t = toMs(e?.timestamp);
    if (!within(t, w) || typeof e.display !== "string") continue;
    const text = e.display;
    cover(r, "prompts", t);
    // Bash-mode (!) and memory-mode (#) input is a shell command or a saved note, not a prompt, and can hold tokens.
    if (text.startsWith("!") || text.startsWith("#")) continue;
    const cmd = text.match(COMMAND);
    if (cmd) {
      const n = BUILTIN.has(cmd[1]) ? null : nameOf(r, cmd[1]);
      if (n) r.commands.push({ t, name: n });
      continue;
    }
    r.prompts.push({ t, sessionId: str(e.sessionId), cwd: str(e.project), text, images: (text.match(IMAGE) || []).length });
  }
}

// Subagent transcripts live at projects/<project>/<sessionId>/subagents/agent-<id>.jsonl, next to agent-<id>.meta.json.
async function readTranscript(file, w, r, ids, usage, home) {
  const sub = basename(dirname(file)) === "subagents";
  const sessionId = sub ? basename(dirname(dirname(file))) : basename(file, ".jsonl");
  const s = { id: sub ? basename(file, ".jsonl").replace(/^agent-/, "") : sessionId, cwd: null, branch: null, start: null, end: null, parentId: sub ? sessionId : null, model: null };
  let firstIn = null;
  for await (const line of lines(file)) {
    if (!line.includes('"type":"assistant"') && !line.includes('"type":"user"')) continue;
    const d = parse(line);
    if (d?.type !== "assistant" && d?.type !== "user") continue;
    const t = toMs(d.timestamp);
    if (t === null) continue;
    if (s.start === null || t < s.start) s.start = t;
    if (s.end === null || t > s.end) s.end = t;
    s.cwd ||= str(d.cwd);
    s.branch ||= str(d.gitBranch);
    if (!within(t, w)) continue;
    cover(r, "tools", t);
    firstIn ??= t;
    if (d.type !== "assistant") continue;
    if (str(d.message?.model) && d.message.model !== "<synthetic>") s.model ||= d.message.model;
    if (spent(t, w)) addUsage(usage, d, t, sessionId);
    if (typeof d.uuid === "string") { if (ids.has(`line:${d.uuid}`)) continue; ids.add(`line:${d.uuid}`); }
    for (const b of Array.isArray(d.message?.content) ? d.message.content : []) {
      countPhrases(b?.text, r.phrases);
      if (b?.type !== "tool_use" || typeof b.name !== "string") continue;
      if (typeof b.id === "string") { if (ids.has(b.id)) continue; ids.add(b.id); }
      r.toolCalls.push({ t, sessionId, name: toolName(b.name) });
      // Claude Code writes the current folder on every line, so a line's cwd follows `cd`; the pair keeps the start folder.
      const input = typeof b.input === "object" && b.input ? b.input : {};
      touch(r, home, s.cwd, str(d.cwd), { files: [input.file_path, input.notebook_path], dirs: [input.path], command: b.name === "Bash" ? input.command : null });
      const skill = b.name === "Skill" ? nameOf(r, b.input?.skill) : null;
      if (skill) r.skills.push({ t, name: skill, by: "agent", path: null });
    }
  }
  if (!overlaps(s, w)) return;
  r.sessions.push(s);
  if (!sub || firstIn === null) return;
  const meta = agentMeta(file), key = typeof meta?.toolUseId === "string" ? `agent:${meta.toolUseId}` : null;
  if (key && ids.has(key)) return;
  if (key) ids.add(key);
  r.subagents.push({ t: firstIn, sessionId, type: nameOf(r, meta?.agentType) });
}

const USAGE = [["input", "input_tokens"], ["output", "output_tokens"], ["cacheRead", "cache_read_input_tokens"], ["cacheWrite", "cache_creation_input_tokens"]];

// One API response is written on several lines (one per content block), and again in resumed, forked and subagent
// transcripts, each time with its usage, and an early copy can carry a partial output count. So a response is keyed
// by its message id (its request id when it has none) and counts once, at the largest value seen for each field.
function addUsage(usage, d, t, sessionId) {
  const u = d.message?.usage;
  if (typeof u !== "object" || u === null) return;
  const key = str(d.message.id) ?? str(d.requestId);
  let e = key === null ? undefined : usage.seen.get(key);
  if (!e) {
    if (!USAGE.some(([, k]) => tok(u[k]))) return;
    const row = usage.rows.get(sessionId) ?? usage.rows.set(sessionId, tokenRow(t, sessionId)).get(sessionId);
    if (t < row.t) row.t = t;
    e = { row, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    if (key !== null) usage.seen.set(key, e);
  }
  for (const [f, k] of USAGE) {
    const n = tok(u[k]);
    if (n > e[f]) { e.row[f] += n - e[f]; e[f] = n; }
  }
}

function agentMeta(file) {
  try { return JSON.parse(readFileSync(file.replace(/\.jsonl$/, ".meta.json"), "utf8")); } catch { return null; }
}
