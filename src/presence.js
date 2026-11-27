// Finds when a coding agent was working in each repo, from logs on this machine:
// every Claude Code prompt (~/.claude/history.jsonl keeps the folder and time) and every Codex session.
// A PR opened shortly after you prompted an agent in that repo had an agent in the loop,
// even when the agent left no signature on the commits.
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { listJsonl, firstLine } from "./agents.js";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, dirname } from "node:path";

export const PRESENCE_WINDOW_MS = 8 * 3600 * 1000;

function remoteOf(path) {
  try {
    const url = execFileSync("git", ["-C", path, "remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const m = url.match(/github\.com[:/](.+?)(\.git)?$/);
    return m ? m[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

function topLevel(path) {
  try { return execFileSync("git", ["-C", path, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; }
}

// Folders that macOS guards with privacy prompts, or that are never code.
const SKIP = new Set(["node_modules", "Library", "Documents", "Desktop", "Downloads", "Pictures", "Movies", "Music", "Applications"]);
function nestedRepos(dir, depth) {
  const out = [];
  if (depth < 0) return out;
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(".") || SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (existsSync(join(p, ".git"))) { const r = remoteOf(p); if (r) out.push(r); }
    else out.push(...nestedRepos(p, depth - 1));
  }
  return out;
}

const cache = new Map();
// A folder maps to its own GitHub repo. Deleted worktrees fall back to the nearest folder that still exists.
// A repo that holds other repos (a metarepo) also counts for every repo inside it.
export function reposForFolder(folder) {
  if (cache.has(folder)) return cache.get(folder);
  const home = homedir();
  let p = folder;
  while (p && p !== "/" && !existsSync(p)) p = dirname(p);
  // Never treat the home folder (or anything above it) as a repo of repos, even if it is a dotfiles repo.
  const usable = p && p.startsWith(home + "/") && !p.split("/").slice(3).some((part) => SKIP.has(part));
  const own = usable ? remoteOf(p) : null;
  const repos = own ? [own, ...(topLevel(p) === p ? nestedRepos(p, 2) : [])] : [];
  const result = [...new Set(repos)];
  cache.set(folder, result);
  return result;
}

export function readAgentEvents(year) {
  const home = homedir(), events = [];
  const hist = join(home, ".claude", "history.jsonl");
  if (existsSync(hist)) {
    for (const line of readFileSync(hist, "utf8").split("\n")) {
      try { const e = JSON.parse(line); if (e.project && e.timestamp) events.push({ folder: e.project, t: e.timestamp }); } catch {}
    }
  }
  for (const y of [year - 1, year]) {
    for (const f of listJsonl(join(home, ".codex", "sessions", String(y)), 0)) {
      try { const m = JSON.parse(firstLine(f)).payload || {}; if (m.cwd && m.timestamp) events.push({ folder: m.cwd, t: Date.parse(m.timestamp) }); } catch {}
    }
  }
  const from = Date.UTC(year - 1, 11, 31), to = Date.UTC(year + 1, 0, 2);
  const byRepo = {};
  let since = Infinity;
  for (const e of events) {
    if (e.t < from || e.t > to) continue;
    since = Math.min(since, e.t);
    for (const r of reposForFolder(e.folder)) (byRepo[r] ||= []).push(e.t);
  }
  for (const k in byRepo) byRepo[k].sort((a, b) => a - b);
  return { byRepo, since: Number.isFinite(since) ? since : null };
}

// Pure: was any agent event logged for this PR's repo in the window before it was opened?
export function agentInLoop(pr, presence, windowMs = PRESENCE_WINDOW_MS) {
  const times = presence?.byRepo?.[pr.repository.nameWithOwner.toLowerCase()];
  if (!times) return false;
  const t = Date.parse(pr.createdAt);
  return times.some((x) => x >= t - windowMs && x <= t + 5 * 60 * 1000);
}
