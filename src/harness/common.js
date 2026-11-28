// Shared helpers for harness adapters. Every adapter returns the shape built by newResult().
import { createReadStream, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import * as nodePath from "node:path";
import { join, isAbsolute, dirname, resolve } from "node:path";

export function newResult(harness, name) {
  return {
    harness, name,
    coverage: { promptsSince: null, promptsUntil: null, toolsSince: null, toolsUntil: null },
    sessions: [], prompts: [], toolCalls: [], skills: [], commands: [], subagents: [], tokens: [], touched: [],
    phrases: Object.fromEntries(Object.keys(PHRASES).map((k) => [k, 0])),
    notes: [],
  };
}

// kind is "prompts" (things the human typed) or "tools" (anything the agent did).
export function cover(r, kind, t) {
  const c = r.coverage;
  if (c[kind + "Since"] === null || t < c[kind + "Since"]) c[kind + "Since"] = t;
  if (c[kind + "Until"] === null || t > c[kind + "Until"]) c[kind + "Until"] = t;
}

const byTime = (a, b) => a.t - b.t || String(a.name ?? a.sessionId ?? "").localeCompare(String(b.name ?? b.sessionId ?? ""));

const unreadable = new WeakMap(), skippedNames = new WeakMap(), touchedKeys = new WeakMap();
const bump = (map, r) => map.set(r, (map.get(r) || 0) + 1);

// Node's file system errors carry a code such as ENOENT or EACCES; internal ones are ERR_*, and bugs carry none.
// A file over 2 GiB or a line over 512 MB fails with one of the two ERR_ codes, which is the file, not a bug.
const FS_ERROR = /^(E[A-Z0-9]+|ERR_FS_FILE_TOO_LARGE|ERR_STRING_TOO_LONG)$/;

// Runs fn on each file. A file that vanished or cannot be read is skipped, so one bad file never empties a
// harness; finish() reports how many, without paths or error text. Any other error is a bug and propagates.
export async function eachFile(r, files, fn) {
  for (const f of files) {
    try { await fn(f); } catch (e) {
      if (!FS_ERROR.test(e?.code ?? "")) throw e;
      bump(unreadable, r);
    }
  }
}

// Skill, command and subagent names come from logs: they can name private servers, and a repo can steer a model
// into writing markup as a skill name. Real names are short identifiers, sometimes namespaced (plugin:skill).
const NAME = /^[\w.:-]{1,64}$/;
export const safeName = (s) => (typeof s === "string" && NAME.test(s) && !s.startsWith(".") && !s.includes("..") ? s : null);

// safeName, counting each refused name on r so finish() can say how many were left out.
export function nameOf(r, s) {
  if (s === null || s === undefined) return null;
  const n = safeName(s);
  if (n === null) bump(skippedNames, r);
  return n;
}

// Sorted so results do not depend on directory listing order.
export function finish(r) {
  const n = unreadable.get(r), k = skippedNames.get(r);
  if (n) r.notes.push(`${n} ${n === 1 ? "file" : "files"} could not be read.`);
  if (k) r.notes.push(`${k} ${k === 1 ? "name was" : "names were"} skipped because ${k === 1 ? "it does" : "they do"} not look like a plain skill, command or agent name.`);
  for (const k of ["prompts", "toolCalls", "skills", "commands", "subagents", "tokens"]) r[k].sort(byTime);
  r.sessions.sort((a, b) => a.start - b.start || String(a.id).localeCompare(String(b.id)));
  r.touched.sort((a, b) => (`${a.cwd}\0${a.dir}` < `${b.cwd}\0${b.dir}` ? -1 : 1));
  return r;
}

// Records the folders one tool call named as { cwd, dir } pairs on r, deduped. cwd is the folder the session started
// in; base is the folder the call itself ran in, when the harness records one, and relative paths resolve against it
// (else against cwd). files are file paths, dirs folders, command a shell command and patch an apply_patch body.
// Real folders and commands are far inside these limits; they keep one hostile command or log from stalling the
// presence walk or filling memory.
export const TOUCH_LIMITS = { maxChars: 4096, maxTargets: 16, maxDirChars: 1024, maxDepth: 40, maxPairs: 20000 };

export function touch(r, home, cwd, base, { files = [], dirs = [], command = null, patch = null }) {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) return;
  const here = typeof base === "string" && isAbsolute(base) ? base : cwd;
  const keys = touchedKeys.get(r) ?? touchedKeys.set(r, new Set()).get(r);
  const { maxDirChars, maxDepth, maxPairs } = TOUCH_LIMITS;
  const add = (dir) => {
    if (dir.length > maxDirChars || dir.split(/[\\/]/).filter(Boolean).length > maxDepth) return;
    const k = `${cwd}\0${dir}`;
    if (keys.has(k)) return;
    if (keys.size >= maxPairs) {
      const note = `${r.name} tool calls named more than ${maxPairs.toLocaleString("en-US")} folders, so only the first ${maxPairs.toLocaleString("en-US")} were used to find repos inside a parent folder.`;
      if (!r.notes.includes(note)) r.notes.push(note);
      return;
    }
    keys.add(k);
    r.touched.push({ cwd, dir });
  };
  const at = (p) => (typeof p === "string" && p ? resolve(here, p) : null);
  for (const f of [...files, ...patchFiles(patch)]) { const p = at(f); if (p) add(dirname(p)); }
  for (const d of dirs) { const p = at(d); if (p) add(p); }
  if (typeof command === "string") for (const d of shellDirs(command, here, home)) add(d);
}

const PATCH_FILE = /^\*\*\* (?:Update|Add) File: (.+)$/gm;
const patchFiles = (patch) => (typeof patch === "string" ? [...patch.matchAll(PATCH_FILE)].map((m) => m[1].trim()) : []);

// A shell word: quoted runs and plain characters, so "my dir" is one word.
const WORD = /(?:"[^"]*"|'[^']*'|[^\s"'])+/g;
// One level of quotes off, ~ expanded; null for anything that needs the shell to expand it.
function shellPath(word, home) {
  let w = word ?? "";
  if (w.length >= 2 && (w[0] === '"' || w[0] === "'") && w.at(-1) === w[0]) w = w.slice(1, -1);
  if (!w || /[$`(]/.test(w)) return null;
  if ((w === "~" || w.startsWith("~/")) && typeof home === "string") w = join(home, w.slice(1));
  return w;
}

// The parts of a command between ;, &&, || and newlines outside quotes. A heredoc body is text, so reading stops at
// the first << outside quotes, and a # that starts a word outside quotes comments out the rest of its line.
function segments(command) {
  const out = [];
  let cur = "", quote = null, comment = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (comment) { if (c === "\n") { out.push(cur); cur = ""; comment = false; } continue; }
    if (c === "\\" && quote !== "'" && i + 1 < command.length) { cur += c + command[++i]; continue; }
    if (quote) { if (c === quote) quote = null; cur += c; continue; }
    if (c === "\n" || c === ";") { out.push(cur); cur = ""; continue; }
    if ((c === "&" || c === "|") && command[i + 1] === c) { out.push(cur); cur = ""; i++; continue; }
    if (c === "<" && command[i + 1] === "<") break;
    if (c === "#" && (!cur || /\s/.test(cur.at(-1)))) { comment = true; continue; }
    if (c === '"' || c === "'") quote = c;
    cur += c;
  }
  out.push(cur);
  return out;
}

// The folder the command ran in, every `cd` and `git -C` target (each cd applied in turn, so `cd a && cd b` is a/b),
// and every argument that is an absolute path. Nothing else is parsed.
function shellDirs(command, base, home) {
  const out = [base];
  let here = base, targets = 0;
  const follow = () => targets++ < TOUCH_LIMITS.maxTargets;
  const cut = command.length > TOUCH_LIMITS.maxChars, parts = segments(cut ? command.slice(0, TOUCH_LIMITS.maxChars) : command);
  // The cut can fall inside a word, and half a folder name can be another folder's whole name.
  if (cut) parts.pop();
  for (const part of parts) {
    const words = part.match(WORD) ?? [];
    const to = words[0] === "cd" && words[1] !== "-" ? shellPath(words[1], home) : null;
    if (to && follow()) out.push((here = resolve(here, to)));
    for (let i = 0; i < words.length; i++) {
      const git = words[i] === "git" && words[i + 1] === "-C" ? shellPath(words[i + 2], home) : null;
      if (git && follow()) out.push(resolve(here, git));
      const p = shellPath(words[i], home);
      if (p && isAbsolute(p)) out.push(resolve(p));
    }
  }
  return out;
}

// tokensSince starts the token count later than the rest of the read. A session's tokens are one row dated by its
// first counted reply, so a caller that reads from before its period would otherwise get rows dated before it.
export const window = ({ since, until, tokensSince } = {}) => ({ since: since ?? 0, until: until ?? Infinity, tokensSince: Math.max(since ?? 0, tokensSince ?? 0) });
export const spent = (t, w) => within(t, w) && t >= w.tokensSince;
export const within = (t, w) => t !== null && t >= w.since && t <= w.until;
// A session counts when any part of it falls inside the window.
export const overlaps = (s, w) => s.start !== null && s.start <= w.until && (s.end ?? s.start) >= w.since;

// A Date holds at most 8.64e15 ms either side of 1970; past that, formatting the time throws and stops the story.
export function toMs(x) {
  const t = typeof x === "number" ? x : typeof x === "string" ? Date.parse(x) : NaN;
  return Math.abs(t) <= 8.64e15 ? t : null;
}

export const str = (x) => (typeof x === "string" && x ? x : null);
export const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);

// Token counts come from logs, so anything but a positive whole number counts as 0.
export const tok = (x) => (Number.isSafeInteger(x) && x > 0 ? x : 0);
export const TOKEN_FIELDS = ["input", "output", "cacheRead", "cacheWrite", "unsplit"];
export const tokenRow = (t, sessionId) => ({ t, sessionId, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, unsplit: 0 });

export function parse(line) {
  try { return JSON.parse(line); } catch { return null; }
}

// Whole-file reads are for small JSON records. A bigger file is skipped and counted like an unreadable one, so a
// planted huge file never takes memory. An object so tests can lower the limit.
export const FILE_LIMITS = { maxBytes: 64 * 1024 ** 2 };
export function readSmall(file) {
  if (statSync(file).size > FILE_LIMITS.maxBytes) throw Object.assign(new Error("file over the size limit"), { code: "EFBIG" });
  return readFileSync(file, "utf8");
}

export async function* lines(file) {
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) if (line) yield line;
}

// Home folders macOS guards with privacy prompts, lowercase: compare against lowercased path parts.
export const GUARDED = new Set(["library", "documents", "desktop", "downloads", "pictures", "movies", "music", "applications"]);
const realOrNull = (p) => { try { return realpathSync(p); } catch { return null; } };

// The decision behind safeDir, on resolved lowercase paths; p is node:path, or path.win32 in tests.
export function allowedDir(d, h, p = nodePath) {
  const up = p.relative(d, h);
  // On Windows a folder on another drive has no relative path to home, so it is outside home.
  if (p.isAbsolute(up)) return true;
  const outside = (rel) => rel === ".." || rel.startsWith(".." + p.sep);
  if (up === "" || !outside(up)) return false;
  const rel = p.relative(h, d);
  return outside(rel) || !rel.split(/[\\/]/).some((x) => GUARDED.has(x));
}

// A log folder may come from an env var, so never walk home itself, anything above it, or a folder macOS guards.
// Checked on the resolved path, so a symlink cannot point a log folder at home, and case-insensitively, because
// macOS file systems usually are.
export function safeDir(dir, home) {
  if (typeof dir !== "string" || !isAbsolute(dir) || typeof home !== "string") return false;
  const real = realOrNull(dir);
  if (!real) return false;
  return allowedDir(real.toLowerCase(), (realOrNull(home) ?? resolve(home)).toLowerCase());
}

// Why a folder named by an env var was not read: "missing", "refused", or null when safeDir allows it.
export function dirProblem(dir, home) {
  if (typeof dir !== "string" || !isAbsolute(dir)) return "refused";
  if (!realOrNull(dir)) return "missing";
  return safeDir(dir, home) ? null : "refused";
}

// A database path from an env var gets the same checks as a log folder, applied to its folder.
export function safeFile(file, home) {
  if (typeof file !== "string" || !isAbsolute(file)) return false;
  const real = realOrNull(file);
  try { return !!real && statSync(real).isFile() && safeDir(dirname(real), home); } catch { return false; }
}

// Real folders are a few levels deep with a few thousand files (about 2,200 Claude Code transcripts on a heavy
// user's machine), so these only stop a misconfigured or hostile folder.
export const LIST_LIMITS = { maxDepth: 10, maxEntries: 100000 };

// Files with this extension under dir, changed at or after sinceMs, as sorted resolved paths (sorted so that
// "first copy wins" dedupes do not depend on listing order). Symlinks inside dir are not followed. A note on r
// says when a limit cut the listing short.
export function listFiles(dir, ext, sinceMs, home, r, { maxDepth, maxEntries } = LIST_LIMITS) {
  const root = safeDir(dir, home) && realOrNull(dir);
  if (!root) return [];
  const out = [];
  let entries = 0, cut = false;
  const walk = (d, depth) => {
    let list = [];
    try { list = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (++entries > maxEntries) { cut = true; return; }
      const p = join(d, e.name);
      if (e.isDirectory()) { if (depth < maxDepth) walk(p, depth + 1); else cut = true; }
      else if (e.isFile() && e.name.endsWith(ext)) { try { if (statSync(p).mtimeMs >= sinceMs) out.push(p); } catch {} }
      if (entries > maxEntries) return;
    }
  };
  walk(root, 0);
  out.sort();
  const note = `Some ${r?.name} log folders were too deep or held too many files (over ${maxDepth} levels or ${maxEntries.toLocaleString("en-US")} entries), so only part of them was read.`;
  if (cut && r && !r.notes.includes(note)) r.notes.push(note);
  return out;
}

// Assistant tics, counted as plain case-insensitive substrings so SQL readers can count them the same way.
export const PHRASES = {
  absolutelyRight: "you're absolutely right",
  youreRight: "you're right",
  greatQuestion: "great question",
  goodCatch: "good catch",
};

export function countPhrases(text, phrases) {
  if (typeof text !== "string" || !text) return;
  const s = text.toLowerCase().replaceAll("’", "'");
  for (const [k, p] of Object.entries(PHRASES)) phrases[k] += s.split(p).length - 1;
}

// SQLite expression that counts the same substrings in a text column, so assistant text never leaves the DB.
export function phraseSql(col) {
  const x = `replace(lower(${col}), '’', '''')`;
  return Object.entries(PHRASES)
    .map(([k, p]) => `coalesce(sum((length(${x}) - length(replace(${x}, '${p.replace(/'/g, "''")}', ''))) / ${p.length}), 0) AS ${k}`)
    .join(", ");
}

export function addPhrases(phrases, row) {
  for (const k of Object.keys(PHRASES)) phrases[k] += Number(row[k]) || 0;
}

// One name per tool across harnesses. Every MCP tool (mcp__<server>__<tool>) becomes "mcp", so a private server
// name never leaves the adapter. Other unknown names (plugins) pass through unchanged.
const TOOL_NAMES = {
  bash: "shell", shell: "shell", exec: "shell", exec_command: "shell", local_shell: "shell",
  task: "subagent", agent: "subagent", subagent: "subagent", spawn_agent: "subagent",
  apply_patch: "patch", patch: "patch",
  read: "read", edit: "edit", multiedit: "edit", write: "write", grep: "grep", glob: "glob", find: "glob", ls: "ls",
  webfetch: "webfetch", websearch: "websearch", web_search: "websearch",
  skill: "skill", todowrite: "todo", update_plan: "todo",
};
export const toolName = (n) => {
  const k = String(n).toLowerCase();
  if (k.includes("__")) return "mcp";
  return Object.hasOwn(TOOL_NAMES, k) ? TOOL_NAMES[k] : String(n);
};
