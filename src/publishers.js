// Works out who published each agent skill, so the story can credit them.
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, dirname, relative, isAbsolute } from "node:path";
import { GUARDED, safeDir } from "./harness/common.js";
import { program } from "./program.js";

// Popular skill packs. A pack is only credited when one of its marker skills sits in the same
// skills folder, because generic names like "handoff" or "research" exist in many packs.
export const PACKS = [
  { id: "mattpocock/skills", owner: "mattpocock", markers: ["ask-matt", "setup-matt-pocock-skills", "grill-me", "grill-with-docs", "to-spec", "to-tickets", "wayfinder"],
    members: ["ask-matt", "setup-matt-pocock-skills", "grill-me", "grill-with-docs", "grilling", "to-spec", "to-tickets", "to-prd", "to-issues", "to-questionnaire", "wayfinder", "implement", "tdd", "triage", "teach", "prototype", "research", "retro", "handoff", "wait-what", "codebase-design", "diagnosing-bugs", "domain-modeling", "improve-codebase-architecture", "resolving-merge-conflicts", "writing-for-agents", "writing-great-skills", "design-an-interface", "zoom-out"] },
  { id: "obra/superpowers", owner: "obra", markers: ["using-superpowers", "brainstorming", "writing-plans", "executing-plans"],
    members: ["using-superpowers", "brainstorming", "writing-plans", "executing-plans", "systematic-debugging", "test-driven-development", "verification-before-completion", "requesting-code-review", "receiving-code-review", "using-git-worktrees", "subagent-driven-development", "dispatching-parallel-agents", "finishing-a-development-branch", "writing-skills"] },
  { id: "anthropics/skills", owner: "anthropics", markers: ["skill-creator", "docx", "pptx", "xlsx"],
    members: ["skill-creator", "docx", "pdf", "pptx", "xlsx", "frontend-design", "canvas-design", "algorithmic-art", "mcp-builder", "webapp-testing", "brand-guidelines", "theme-factory"] },
];
const PLUGINS = { superpowers: PACKS[1], "frontend-design": PACKS[2], "document-skills": PACKS[2], "example-skills": PACKS[2], "anthropic-skills": PACKS[2] };
// An own-property lookup, because a plugin name from a log can be "constructor" or "__proto__".
const packOf = (plugin) => (Object.hasOwn(PLUGINS, plugin) ? PLUGINS[plugin] : null);

// plugin:name, or plugin:folder:name for a command in a subfolder. The plugin is the part before the first colon
// (null without one) and the bare name the part after the last.
const splitName = (name) => ({ plugin: name.includes(":") ? name.slice(0, name.indexOf(":")) : null, bare: name.slice(name.lastIndexOf(":") + 1) });

// The name a board row shows. Unknown plugins may come from a private marketplace, so only the bare name is shown for
// them; it can be empty, and such a name is left off the board.
export function shownName(name) {
  const { plugin, bare } = splitName(name);
  return plugin !== null && !packOf(plugin) ? bare : name;
}

// True for folders inside home that are not ones macOS guards with privacy prompts.
export function safeFolder(p, home = homedir()) {
  if (typeof p !== "string" || !isAbsolute(p)) return false;
  const rel = relative(home, p);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return false;
  return !rel.split(/[\\/]/).some((part) => GUARDED.has(part.toLowerCase()));
}

function gitRemote(dir, home) {
  let p = dir;
  // Stop at home: never climb into a home-level dotfiles repo or above it.
  while (safeFolder(p, home) && !existsSync(join(p, ".git"))) p = dirname(p);
  if (!safeFolder(p, home)) return null;
  try {
    const url = execFileSync(program("git"), ["-C", p, "remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim();
    const m = url.match(/github\.com[:/](.+?)(\.git)?$/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// Pure part, so tests can pin it: given where a skill lives and what sits next to it, who published it?
export function classifySkill(name, { siblings = [], repo = null, login = "" } = {}) {
  const { plugin, bare } = splitName(name);
  if (plugin !== null) {
    const pack = packOf(plugin);
    // Unknown plugins may come from a private marketplace, so their name is never shown.
    return pack ? { id: pack.id, owner: pack.owner, mine: false } : { id: "you", owner: login, mine: true };
  }
  for (const pack of PACKS) {
    if (pack.members.includes(bare) && pack.markers.some((m) => m === bare || siblings.includes(m))) return { id: pack.id, owner: pack.owner, mine: false };
  }
  if (repo) {
    const owner = repo.split("/")[0];
    return owner.toLowerCase() === login.toLowerCase() ? { id: "you", owner, mine: true } : { id: repo, owner, mine: false };
  }
  return { id: "you", owner: login, mine: true };
}

// Each harness's own skills folder, in home and in a project.
const SKILL_DIRS = [[".claude", "skills"], [".agents", "skills"], [".codex", "skills"], [".pi", "agent", "skills"], [".pi", "skills"],
  [".opencode", "skill"], [".opencode", "skills"], [".config", "opencode", "skill"], [".config", "opencode", "skills"]];
// Custom command folders of the harnesses that log typed commands (Claude Code and OpenCode), in home and in a
// project: one <name>.md per command, and Claude Code also reads one level of subfolders.
const COMMAND_DIRS = [[".claude", "commands"], [".opencode", "command"], [".opencode", "commands"], [".config", "opencode", "command"], [".config", "opencode", "commands"]];
const PLAIN = /^[\w.-]+$/;
const plain = (s) => typeof s === "string" && PLAIN.test(s) && !s.startsWith(".");
const roots = (home, folders) => [home, ...folders.filter((f) => safeFolder(f, home))];
// The harness folders under each root, kept only when the resolved folder is safe (safeDir), so a folder that is a
// symlink into Documents or out of home is never looked inside.
const harnessDirs = (home, folders, dirs) => roots(home, folders).flatMap((r) => dirs.map((d) => join(r, ...d))).filter((d) => safeDir(d, home));
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const subdirs = (p) => { try { return readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(p, e.name)); } catch { return []; } };

// True when something on disk stands behind a typed /name: a skill folder or a custom command file. plugin:name is
// looked up in Claude Code's plugin cache, plugins/cache/<marketplace>/<plugin>/<version>/{skills,commands}.
export function onDisk(name, { folders = [], home = homedir() }) {
  const parts = name.split(":");
  if (parts.length > 2 || !parts.every(plain)) return false;
  const bare = parts.at(-1);
  if (parts.length === 2) {
    const cache = join(home, ".claude", "plugins", "cache");
    const plugins = safeDir(cache, home) ? subdirs(cache).map((m) => join(m, parts[0])).filter((p) => safeDir(p, home)) : [];
    return plugins.flatMap(subdirs).some((v) => isDir(join(v, "skills", bare)) || existsSync(join(v, "commands", `${bare}.md`)));
  }
  return harnessDirs(home, folders, SKILL_DIRS).some((d) => isDir(join(d, bare)))
    || harnessDirs(home, folders, COMMAND_DIRS).some((d) => [d, ...subdirs(d)].some((c) => existsSync(join(c, `${bare}.md`))));
}

export function publisherOf(name, { login, folders = [], home = homedir() }) {
  const { bare } = splitName(name);
  if (!/^[\w.-]+$/.test(bare) || bare.includes("..")) return classifySkill(name, { login });
  for (const root of harnessDirs(home, folders, SKILL_DIRS)) {
    const dir = join(root, bare);
    if (!existsSync(dir)) continue;
    const siblings = PACKS.flatMap((p) => p.markers).filter((m) => existsSync(join(root, m)));
    let real = dir;
    try { real = realpathSync(dir); } catch {}
    return classifySkill(name, { siblings, repo: gitRemote(real, home), login });
  }
  return classifySkill(name, { login });
}
