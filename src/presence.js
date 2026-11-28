// Finds when a coding agent was working in each repo, from logs on this machine: every typed prompt and every
// session start that every harness recorded with its folder.
// A PR opened shortly after you prompted an agent in that repo had an agent in the loop,
// even when the agent left no signature on the commits.
import { existsSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, dirname, resolve, relative, isAbsolute } from "node:path";
import { safeFolder } from "./publishers.js";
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

const cache = new Map();
const memo = (kind, home, p, fn) => {
  const key = `${kind}\0${home}\0${p}`;
  if (!cache.has(key)) cache.set(key, fn());
  return cache.get(key);
};
// realpathSync.native gives the on-disk spelling git prints, so a symlinked or differently-cased logged path compares
// equal to a top-level folder from git.
const realOrNull = (p) => { try { return realpathSync.native(p); } catch { return null; } };
const homeOf = (home) => memo("home", home, "", () => realOrNull(home) ?? resolve(home));

// A folder maps to its own GitHub repo. Deleted worktrees fall back to the nearest folder that still exists.
export function reposForFolder(folder, home = homedir()) {
  if (typeof folder !== "string") return [];
  return memo("repos", home, folder, () => {
    // A plain folder under a home dotfiles repo has home as its git top level, and home is never credited.
    const own = parentOf(folder, home) && remote(home, resolved(folder, home));
    return own ? [own] : [];
  });
}

// The nearest existing folder of a logged path, resolved, or null when it leaves home or enters a guarded folder.
// The logged spelling may be under either spelling of a symlinked home, because harnesses record the real path; the
// resolved one is checked against the resolved home. Every folder walked through keeps the answer, so a log of many
// nested paths walks each shared folder once.
function resolved(p, home) {
  if (typeof p !== "string") return null;
  const key = (q) => `resolved\0${home}\0${q}`, safe = (q) => safeFolder(q, home) || safeFolder(q, homeOf(home));
  const walked = [];
  let answer;
  for (;;) {
    if (cache.has(key(p))) { answer = cache.get(key(p)); break; }
    walked.push(p);
    if (!safe(p)) { answer = null; break; }
    if (existsSync(p)) { const real = realOrNull(p); answer = real && safeFolder(real, homeOf(home)) ? real : null; break; }
    p = dirname(p);
  }
  for (const q of walked) cache.set(key(q), answer);
  return answer;
}

// The git top level of the repo a folder is in, or null. Home is never a parent, even when it is a dotfiles repo.
export function parentOf(folder, home = homedir()) {
  return memo("parent", home, folder, () => {
    const p = resolved(folder, home), top = p && memo("top", home, p, () => topLevel(p));
    return top && safeFolder(resolve(top), homeOf(home)) ? resolve(top) : null;
  });
}

const strictlyInside = (p, parent) => { const rel = relative(parent, p); return !!rel && !rel.startsWith("..") && !isAbsolute(rel); };
const remote = (home, p) => memo("remote", home, p, () => remoteOf(p));

// The nearest folder from d up to, but not including, parent that holds a .git, or null. Like resolved, every folder
// walked through keeps the answer.
function innerRepo(d, parent, home, realHome) {
  const key = (q) => `inner\0${home}\0${parent}\0${q}`, walked = [];
  let answer = null, p = d;
  for (; p !== parent && safeFolder(p, realHome); p = dirname(p)) {
    if (cache.has(key(p))) { answer = cache.get(key(p)); break; }
    walked.push(p);
    if (existsSync(join(p, ".git"))) { answer = p; break; }
  }
  for (const q of walked) cache.set(key(q), answer);
  return answer;
}

// touched: [{ cwd, dir }] from the adapters. Maps a parent repo's top level to the GitHub repos inside it that a
// session started in the parent opened, edited or ran a command in.
export function learnedRepos(touched, home = homedir()) {
  const out = new Map(), realHome = homeOf(home);
  for (const { cwd, dir } of touched) {
    const parent = parentOf(cwd, home), d = parent && resolved(dir, home);
    if (!d || !strictlyInside(d, parent)) continue;
    const inner = innerRepo(d, parent, home, realHome), r = inner && remote(home, inner);
    if (!r || r === remote(home, parent)) continue;
    (out.get(parent) ?? out.set(parent, new Set()).get(parent)).add(r);
  }
  return out;
}

// events: [{ folder, t }] from agentEvents() in agents.js; touched: readAgents().touched.
export function presenceFrom(events, year, home = homedir(), touched = []) {
  const from = Date.UTC(year - 1, 11, 31), to = Date.UTC(year + 1, 0, 2);
  const learned = learnedRepos(touched, home);
  // A Map, because remote names come from git config and "constructor" or "__proto__" is a valid one.
  const byRepo = new Map();
  let since = Infinity;
  for (const e of events) {
    if (e.t < from || e.t > to) continue;
    since = Math.min(since, e.t);
    const inner = learned.size ? learned.get(parentOf(e.folder, home)) ?? [] : [];
    for (const r of [...reposForFolder(e.folder, home), ...inner]) (byRepo.get(r) ?? byRepo.set(r, []).get(r)).push(e.t);
  }
  for (const times of byRepo.values()) times.sort((a, b) => a - b);
  return { byRepo: Object.fromEntries(byRepo), since: Number.isFinite(since) ? since : null };
}

// Pure: was any agent event logged for this PR's repo in the window before it was opened?
export function agentInLoop(pr, presence, windowMs = PRESENCE_WINDOW_MS) {
  // A PR's repo is always owner/name, and no Object.prototype key holds a slash, so a plain lookup is safe.
  const times = presence?.byRepo?.[pr.repository.nameWithOwner.toLowerCase()];
  if (!times) return false;
  const t = Date.parse(pr.createdAt);
  return times.some((x) => x >= t - windowMs && x <= t + 5 * 60 * 1000);
}
