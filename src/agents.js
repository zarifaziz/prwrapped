import { createReadStream, existsSync, readdirSync, statSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import { join } from "node:path";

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

function listJsonl(dir, sinceMs) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) out.push(...listJsonl(p, sinceMs));
    else if (name.endsWith(".jsonl") && s.mtimeMs >= sinceMs) out.push(p);
  }
  return out;
}

export async function scanAgents(year, onProgress = () => {}) {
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
    const acc = { absolutelyRight: 0, toolCalls: 0, tools: {}, skills: {} };
    let done = 0;
    for (const f of files) {
      await scanTranscript(f, acc);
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
    };
  }

  const codexDir = join(home, ".codex", "sessions", String(year));
  if (existsSync(codexDir)) {
    const files = listJsonl(codexDir, 0);
    const nicknames = {};
    let subagents = 0;
    for (const f of files) {
      const first = readFileSync(f, "utf8").split("\n", 1)[0];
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
