import { createReadStream, existsSync, readdirSync, readFileSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { join } from "node:path";
import { publisherOf } from "./publishers.js";

// Counted in the user's own prompts. Display text is what the story shows.
export const PROMPT_WORDS = [
  { key: "bro", re: /\bbro\b/gi },
  { key: "wtf", re: /\bwtf\b/gi },
  { key: "please", re: /\b(please|pls|plz)\b/gi },
  { key: "thanks", re: /\b(thanks|thank you|thx|ty)\b/gi },
  { key: "swears", re: /\b(fuck\w*|shit\w*|damn)\b/gi },
  { key: "continue", re: /^\s*(continue|keep going|go on|go)\s*[.!]*\s*$/gi },
];

function count(text, re) {
  re.lastIndex = 0;
  return (text.match(re) || []).length;
}

// Claude Code's own commands, left out so the list shows the user's custom skills and commands.
const BUILTIN = new Set("add-dir agents artifacts btw bug clear compact config context cost doctor effort exit export fast feedback help hooks ide init keybindings login logout loop mcp memory model output-style permissions plugin plugins privacy-settings rate-limit-options release-notes reload-plugins resume review rewind schedule security-review status statusline tasks terminal-setup theme todos upgrade usage vim workflows".split(" "));

export function summarisePrompts(entries, year) {
  const commands = new Map();
  const words = Object.fromEntries(PROMPT_WORDS.map((w) => [w.key, 0]));
  const repeats = new Map();
  const hours = Array(24).fill(0);
  let total = 0, images = 0, longest = 0;
  for (const e of entries) {
    const t = new Date(e.timestamp);
    if (t.getFullYear() !== year || typeof e.display !== "string") continue;
    const text = e.display;
    const cmd = text.match(/^\/([a-z][\w:.-]*)(\s|$)/);
    if (cmd && !BUILTIN.has(cmd[1])) commands.set(cmd[1], (commands.get(cmd[1]) || 0) + 1);
    if (text.startsWith("/")) continue;
    total++;
    hours[t.getHours()]++;
    images += count(text, /\[Image #\d+\]/g);
    longest = Math.max(longest, text.length);
    for (const w of PROMPT_WORDS) words[w.key] += count(text, w.re);
    const norm = text.trim().toLowerCase().replace(/[.!?]+$/, "");
    if (norm.length > 0 && norm.length <= 30 && !norm.includes("[image")) repeats.set(norm, (repeats.get(norm) || 0) + 1);
  }
  const topRepeat = [...repeats.entries()].sort((a, b) => b[1] - a[1])[0] || null;
  return {
    total, images, longest, words, hours,
    topRepeat: topRepeat && { text: topRepeat[0], count: topRepeat[1] },
    commands: [...commands.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6),
    commandsAll: Object.fromEntries(commands),
  };
}

const ABSOLUTELY = /You(?:'|’)re absolutely right/g;

async function scanTranscript(file, acc) {
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.includes('"type":"assistant"')) continue;
    acc.absolutelyRight += count(line, ABSOLUTELY);
    for (const m of line.matchAll(/"name":"Skill","input":\{"skill":"([^"]+)"/g)) acc.skills[m[1]] = (acc.skills[m[1]] || 0) + 1;
    for (const m of line.matchAll(/"type":"tool_use","id":"[^"]+","name":"([^"]+)"/g)) {
      acc.toolCalls++;
      acc.tools[m[1]] = (acc.tools[m[1]] || 0) + 1;
    }
  }
}

// Symlinked folders are not followed, so a link loop can't recurse forever.
export function listJsonl(dir, sinceMs) {
  const out = [];
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listJsonl(p, sinceMs));
    else if (e.isFile() && e.name.endsWith(".jsonl")) { try { if (statSync(p).mtimeMs >= sinceMs) out.push(p); } catch {} }
  }
  return out;
}

// Reads up to the first newline (capped at 8 MB) without loading the whole file.
export function firstLine(file) {
  const fd = openSync(file, "r"), chunks = [], buf = Buffer.alloc(65536);
  try {
    for (let pos = 0; pos < 8 * 1024 * 1024; ) {
      const n = readSync(fd, buf, 0, buf.length, pos);
      if (!n) break;
      const nl = buf.subarray(0, n).indexOf(10);
      chunks.push(Buffer.from(buf.subarray(0, nl === -1 ? n : nl)));
      if (nl !== -1) break;
      pos += n;
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally { closeSync(fd); }
}

export async function scanAgents(year, onProgress = () => {}, { login = "" } = {}) {
  const home = homedir();
  const since = new Date(year, 0, 1).getTime();
  const result = { claude: null, codex: null };

  const historyPath = join(home, ".claude", "history.jsonl");
  if (existsSync(historyPath)) {
    const entries = readFileSync(historyPath, "utf8").split("\n").filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
    const firstSeen = entries.reduce((m, e) => Math.min(m, e.timestamp || Infinity), Infinity);
    const files = listJsonl(join(home, ".claude", "projects"), since);
    const acc = { absolutelyRight: 0, toolCalls: 0, tools: Object.create(null), skills: Object.create(null) };
    let done = 0;
    for (const f of files) {
      try { await scanTranscript(f, acc); } catch {}
      onProgress(++done, files.length);
    }
    const topTools = Object.entries(acc.tools).sort((a, b) => b[1] - a[1]).slice(0, 5);
    result.claude = {
      prompts: summarisePrompts(entries, year),
      historySince: Number.isFinite(firstSeen) ? new Date(firstSeen).toISOString().slice(0, 10) : null,
      sessions: files.filter((f) => !f.includes("/subagents/")).length,
      subagentRuns: files.filter((f) => f.includes("/subagents/")).length,
      absolutelyRight: acc.absolutelyRight,
      toolCalls: acc.toolCalls,
      topTools,
      skills: Object.entries(acc.skills).sort((a, b) => b[1] - a[1]).slice(0, 6),
      skillUses: buildSkillBoard(acc.skills, summarisePrompts(entries, year).commandsAll, { login, folders: [...new Set(entries.map((e) => e.project).filter(Boolean))] }),
    };
  }

  const codexDir = join(home, ".codex", "sessions", String(year));
  if (existsSync(codexDir)) {
    const files = listJsonl(codexDir, 0);
    const nicknames = Object.create(null);
    let subagents = 0;
    for (const f of files) {
      let first = "";
      try { first = firstLine(f); } catch {}
      try {
        const meta = JSON.parse(first).payload || {};
        if (meta.agent_nickname) {
          subagents++;
          nicknames[meta.agent_nickname] = (nicknames[meta.agent_nickname] || 0) + 1;
        }
      } catch {}
    }
    result.codex = {
      sessions: files.length - subagents,
      subagents,
      nicknames: Object.entries(nicknames).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([n]) => n),
    };
  }
  return result;
}

// Skill uses = times Claude invoked the skill (last 30 days of transcripts) plus times you typed it as /name.
export function buildSkillBoard(skillCalls, typed, { login, folders }) {
  const uses = {};
  for (const [k, n] of Object.entries(skillCalls)) uses[k] = (uses[k] || 0) + n;
  for (const [k, n] of Object.entries(typed || {})) if (uses[k] || n >= 3) uses[k] = (uses[k] || 0) + n;
  return Object.entries(uses).sort((a, b) => b[1] - a[1]).slice(0, 24)
    .map(([name, n]) => ({ name, uses: n, publisher: publisherOf(name, { login, folders }) }));
}

export function summariseSkills(all) {
  const pubs = Object.create(null);
  for (const s of all) { const p = (pubs[s.publisher.id] ||= { ...s.publisher, skills: 0, uses: 0 }); p.skills++; p.uses += s.uses; }
  return { top: all.slice(0, 7), publishers: Object.values(pubs).sort((a, b) => b.uses - a.uses).slice(0, 4) };
}
