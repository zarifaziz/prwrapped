// Works out who published each Claude Code skill, so the story can credit them.
import { existsSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, dirname } from "node:path";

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

function gitRemote(dir) {
  let p = dir;
  while (p && p !== "/" && !existsSync(join(p, ".git"))) p = dirname(p);
  if (!p || p === "/") return null;
  try {
    const url = execFileSync("git", ["-C", p, "remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const m = url.match(/github\.com[:/](.+?)(\.git)?$/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// Pure part, so tests can pin it: given where a skill lives and what sits next to it, who published it?
export function classifySkill(name, { siblings = [], repo = null, login = "" } = {}) {
  const [plugin, bare] = name.includes(":") ? name.split(":") : [null, name];
  if (plugin) {
    const pack = PLUGINS[plugin];
    return pack ? { id: pack.id, owner: pack.owner, mine: false } : { id: plugin, owner: null, mine: false };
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

export function publisherOf(name, { login, folders = [] }) {
  const bare = name.split(":").pop();
  const roots = [join(homedir(), ".claude", "skills"), join(homedir(), ".agents", "skills"), ...folders.flatMap((f) => [join(f, ".claude", "skills"), join(f, ".agents", "skills")])];
  for (const root of roots) {
    const dir = join(root, bare);
    if (!existsSync(dir)) continue;
    const siblings = PACKS.flatMap((p) => p.markers).filter((m) => existsSync(join(root, m)));
    let real = dir;
    try { real = realpathSync(dir); } catch {}
    return classifySkill(name, { siblings, repo: gitRemote(real), login });
  }
  return classifySkill(name, { login });
}
