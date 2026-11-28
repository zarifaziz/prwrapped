// Finds when a coding agent was working in each repo, from logs on this machine: every typed prompt and every
// session start that every harness recorded with its folder.
// A PR opened shortly after you prompted an agent in that repo had an agent in the loop,
// even when the agent left no signature on the commits.
import { existsSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { safeFolder } from "./publishers.js";
import { GUARDED } from "./harness/common.js";
import { program } from "./program.js";

export const PRESENCE_WINDOW_MS = 8 * 3600 * 1000;

function remoteOf(path) {
  try {
    const url = execFileSync(program("git"), ["-C", path, "remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim();
    const m = url.match(/github\.com[:/](.+?)(\.git)?$/);
    return m ? m[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

function topLevel(path) {
  try { return execFileSync(program("git"), ["-C", path, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim(); } catch { return null; }
}

// Folders that macOS guards with privacy prompts, or that are never code. Compared lowercase.
const SKIP = new Set(["node_modules", ...GUARDED]);
function nestedRepos(dir, depth) {
  const out = [];
  if (depth < 0) return out;
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(".") || SKIP.has(e.name.toLowerCase())) continue;
    const p = join(dir, e.name);
    if (existsSync(join(p, ".git"))) { const r = remoteOf(p); if (r) out.push(r); }
    else out.push(...nestedRepos(p, depth - 1));
  }
  return out;
}

const cache = new Map();
// A folder maps to its own GitHub repo. Deleted worktrees fall back to the nearest folder that still exists.
// A repo that holds other repos (a metarepo) also counts for every repo inside it.
export function reposForFolder(folder, home = homedir()) {
  const key = `${home}\0${folder}`;
  if (cache.has(key)) return cache.get(key);
  if (typeof folder !== "string") return [];
  let p = folder;
  while (safeFolder(p, home) && !existsSync(p)) p = dirname(p);
  // Never treat the home folder (or anything above it) as a repo of repos, even if it is a dotfiles repo.
  const own = safeFolder(p, home) ? remoteOf(p) : null;
  const repos = own ? [own, ...(topLevel(p) === p ? nestedRepos(p, 2) : [])] : [];
  const result = [...new Set(repos)];
  cache.set(key, result);
  return result;
}

// events: [{ folder, t }] from agentEvents() in agents.js.
export function presenceFrom(events, year, home = homedir()) {
  const from = Date.UTC(year - 1, 11, 31), to = Date.UTC(year + 1, 0, 2);
  // A Map, because remote names come from git config and "constructor" or "__proto__" is a valid one.
  const byRepo = new Map();
  let since = Infinity;
  for (const e of events) {
    if (e.t < from || e.t > to) continue;
    since = Math.min(since, e.t);
    for (const r of reposForFolder(e.folder, home)) (byRepo.get(r) ?? byRepo.set(r, []).get(r)).push(e.t);
  }
  for (const times of byRepo.values()) times.sort((a, b) => a - b);
  return { byRepo: Object.fromEntries(byRepo), since: Number.isFinite(since) ? since : null };
}

// Pure: was any agent event logged for this PR's repo in the window before it was opened?
export function agentInLoop(pr, presence, windowMs = PRESENCE_WINDOW_MS) {
  const byRepo = presence?.byRepo, key = pr.repository.nameWithOwner.toLowerCase();
  const times = byRepo && Object.hasOwn(byRepo, key) ? byRepo[key] : null;
  if (!times) return false;
  const t = Date.parse(pr.createdAt);
  return times.some((x) => x >= t - windowMs && x <= t + 5 * 60 * 1000);
}
