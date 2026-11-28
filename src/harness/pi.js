// Pi: one JSONL file per session, a header line then tree entries linked by id/parentId.
import { existsSync } from "node:fs";
import { join, basename } from "node:path";
import { newResult, finish, cover, window, within, overlaps, toMs, parse, lines, listFiles, countPhrases, toolName, eachFile, dirProblem, nameOf, str, tok, tokenRow, spent, touch } from "./common.js";

export const id = "pi";
export const name = "Pi";
export const signatures = [];

// Written by Pi when you type /skill:name; whatever you typed after it follows the closing tag.
const SKILL_BLOCK = /^<skill name="([^"]+)" location="([^"]+)">\n[\s\S]*?\n<\/skill>(?:\n\n([\s\S]+))?$/;
const FILE_BLOCK = /^\s*<file name="[^"]*">[\s\S]*?<\/file>\s*/;

const dirsOf = ({ home, env = {} }) => [join(env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent"), "sessions"), env.PI_CODING_AGENT_SESSION_DIR].filter(Boolean);

const ENV_NOTES = {
  refused: (v) => `${v} is your home folder, above it, or a protected folder, so it was not read.`,
  missing: (v) => `${v} is set to a folder that does not exist, so nothing was read from it.`,
};

export function detect(opts) {
  return dirsOf(opts).some((d) => existsSync(d));
}

export async function read(opts) {
  const w = window(opts), r = newResult(id, name), seen = new Set();
  const env = opts.env ?? {}, dirs = [];
  // A folder named by an env var gets a note when it is not read; a missing default folder is normal.
  const named = (v, dir) => {
    const problem = dirProblem(env[v], opts.home);
    if (problem) r.notes.push(ENV_NOTES[problem](v));
    else dirs.push(dir);
  };
  if (env.PI_CODING_AGENT_DIR) named("PI_CODING_AGENT_DIR", join(env.PI_CODING_AGENT_DIR, "sessions"));
  else dirs.push(join(opts.home, ".pi", "agent", "sessions"));
  if (env.PI_CODING_AGENT_SESSION_DIR) named("PI_CODING_AGENT_SESSION_DIR", env.PI_CODING_AGENT_SESSION_DIR);
  // listFiles returns resolved paths, so a session folder named twice (or via a symlink) is read once.
  const files = [...new Set(dirs.flatMap((d) => listFiles(d, ".jsonl", w.since, opts.home, r)))];
  await eachFile(r, files, (f) => readSession(f, w, r, seen, opts.home));
  r.notes.push(
    "Pi does not record git branches, subagents or commit signatures, and never deletes sessions.",
    "Prompt templates and built-in slash commands expand before they are saved, so commands are not recoverable.",
  );
  return finish(r);
}

// The id in <timestamp>_<id>.jsonl, which is how a fork's header points at its parent.
const fileId = (p) => basename(p, ".jsonl").replace(/^[^_]*_/, "");

async function readSession(file, w, r, seen, home) {
  let s = null, usage = null;
  for await (const line of lines(file)) {
    const e = parse(line);
    if (!s) {
      if (e?.type !== "session") return;
      s = { id: str(e.id) ?? fileId(file), cwd: str(e.cwd), branch: null, start: toMs(e.timestamp), end: toMs(e.timestamp), parentId: str(e.parentSession) && fileId(e.parentSession), model: null };
      continue;
    }
    if (e?.type !== "message" || !e.message) continue;
    const m = e.message, t = toMs(m.timestamp) ?? toMs(e.timestamp);
    if (t === null) continue;
    // Not t < start: entries a fork copied from its parent are older than the fork itself.
    s.start ??= t;
    if (s.end === null || t > s.end) s.end = t;
    if (m.role === "assistant") s.model ||= str(m.model);
    // A fork copies its parent's entries, ids and all, into the new file. An entry with no id cannot be matched.
    const key = str(e.id) && `${e.id}@${e.timestamp}`;
    if (!within(t, w) || (key && seen.has(key))) continue;
    if (key) seen.add(key);
    if (m.role === "user") userMessage(r, t, s, m.content);
    if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
    cover(r, "tools", t);
    if (typeof m.usage === "object" && m.usage && spent(t, w)) {
      usage ??= tokenRow(t, s.id);
      for (const f of ["input", "output", "cacheRead", "cacheWrite"]) usage[f] += tok(m.usage[f]);
    }
    for (const b of m.content) {
      countPhrases(b?.text, r.phrases);
      if (b?.type !== "toolCall" || typeof b.name !== "string") continue;
      r.toolCalls.push({ t, sessionId: s.id, name: toolName(b.name) });
      const path = b.arguments?.path, file = ["read", "edit", "write"].includes(b.name);
      touch(r, home, s.cwd, null, { files: file ? [path] : [], dirs: file ? [] : [path], command: b.name === "bash" ? b.arguments?.command : null });
      // Split on both separators so a Windows path reads the same anywhere. A folder name never holds ":", so a
      // drive such as "C:" is not a skill.
      const parts = b.name === "read" && typeof path === "string" ? path.split(/[\\/]/) : [];
      const folder = parts.length > 1 && parts.at(-1) === "SKILL.md" && !parts.at(-2).includes(":") ? parts.at(-2) : null;
      const skill = nameOf(r, folder);
      if (skill) r.skills.push({ t, name: skill, by: "agent", path });
    }
  }
  if (s && overlaps(s, w)) r.sessions.push(s);
  if (usage && usage.input + usage.output + usage.cacheRead + usage.cacheWrite) r.tokens.push(usage);
}

function userMessage(r, t, s, content) {
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
  let text = blocks.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
  const images = blocks.filter((b) => b?.type === "image").length;
  const skill = text.match(SKILL_BLOCK);
  if (skill) {
    const n = nameOf(r, skill[1]);
    if (n) r.skills.push({ t, name: n, by: "user", path: skill[2] });
    text = skill[3] ?? "";
  }
  while (FILE_BLOCK.test(text)) text = text.replace(FILE_BLOCK, "");
  cover(r, "prompts", t);
  if (text.trim()) r.prompts.push({ t, sessionId: s.id, cwd: s.cwd, text, images });
}
