#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { getToken, fetchGitHub } from "../src/github.js";
import { scanAgents, summariseSkills } from "../src/agents.js";
import { PACKS } from "../src/publishers.js";
import { readAgentEvents } from "../src/presence.js";
import { buildStory, redactPrivate } from "../src/stats.js";

const HELP = `shipyear: your year in pull requests, as a story you can share.

Usage: npx shipyear [--year 2026] [--no-agents] [--include-private] [--out dir] [--no-open] [--from-json file]

Reads your PRs from GitHub with your gh CLI login (or GITHUB_TOKEN), and your
Claude Code and Codex logs from this machine. Nothing is uploaded anywhere.`;

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
if (flag("-h") || flag("--help")) { console.log(HELP); process.exit(0); }

const year = Number(opt("--year", new Date().getFullYear()));
// Outside any repo by default, so the raw data can never be committed by accident.
const outDir = resolve(opt("--out", join(homedir(), ".shipyear", String(year))));
const here = dirname(fileURLToPath(import.meta.url));
const say = (s) => process.stderr.write(s);

// Inlined so the share card canvas can draw it without cross-origin taint. Only GitHub image hosts, only images.
async function avatarDataUri(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || !["avatars.githubusercontent.com", "github.com"].includes(u.hostname)) return null;
    u.searchParams.set("s", "360");
    const res = await fetch(u, { signal: AbortSignal.timeout(15000) });
    const type = (res.headers.get("content-type") || "").split(";")[0].trim();
    if (!res.ok || !/^image\/(png|jpeg|gif|webp)$/.test(type)) return null;
    return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
  } catch {
    return null;
  }
}

const publicCache = new Map();
async function isPublicRepo(token, id) {
  if (!publicCache.has(id)) {
    const res = await fetch(`https://api.github.com/repos/${id}`, { headers: { Authorization: `bearer ${token}`, "User-Agent": "shipyear" }, signal: AbortSignal.timeout(15000) }).catch(() => null);
    publicCache.set(id, Boolean(res && res.ok && (await res.json()).private === false));
  }
  return publicCache.get(id);
}

async function main() {
  let raw;
  const fromJson = opt("--from-json");
  if (fromJson) {
    raw = JSON.parse(readFileSync(fromJson, "utf8"));
  } else {
    const token = getToken();
    if (!token) {
      console.error("No GitHub login found. Run `gh auth login`, or set GITHUB_TOKEN to a token with repo read access.");
      process.exit(1);
    }
    say(`Reading your ${year} pull requests from GitHub...`);
    const gh = await fetchGitHub(token, year, (n) => say(`\rReading your ${year} pull requests from GitHub... ${n}`));
    say(` done.\n`);
    let agents = {};
    if (!flag("--no-agents")) {
      say("Reading your coding-agent logs on this machine...");
      agents = await scanAgents(year, (i, n) => say(`\rReading your coding-agent logs on this machine... ${i}/${n}`), { login: gh.viewer.login });
      say(" done.\n");
    }
    // Only public repos are credited by name. A skill from a private repo (often a company's) shows as yours,
    // so no private org or repo name ever reaches a share card.
    for (const s of agents.claude?.skillUses || []) {
      const p = s.publisher;
      if (p.mine || PACKS.some((k) => k.id === p.id) || !p.id.includes("/")) continue;
      if (!(await isPublicRepo(token, p.id))) s.publisher = { id: "you", owner: gh.viewer.login, mine: true };
    }
    raw = { ...gh, agents };
  }
  if (raw.agents?.claude?.skillUses) raw.agents.claude.skillBoard = summariseSkills(raw.agents.claude.skillUses);
  // Recomputed on every run (it only reads local files), so re-renders from --from-json pick it up too.
  if (!flag("--no-agents") && !raw.presence) raw.presence = readAgentEvents(year);
  const built = buildStory({ ...raw, year, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const story = flag("--include-private") ? built : { ...redactPrivate(built), redacted: true };
  // Keep only what the slides show. Tool names (MCP servers), custom commands and raw skill lists stay out of the page.
  const cl = story.agents.local?.claude, cx = story.agents.local?.codex;
  story.agents.local = {
    claude: cl && { subagentRuns: cl.subagentRuns, absolutelyRight: cl.absolutelyRight, skillBoard: cl.skillBoard,
      prompts: { total: cl.prompts.total, images: cl.prompts.images, words: cl.prompts.words, topRepeat: cl.prompts.topRepeat } },
    codex: cx && { sessions: cx.sessions, subagents: cx.subagents },
  };
  story.viewer.avatar = await avatarDataUri(raw.viewer.avatarUrl);
  for (const p of story.agents.local?.claude?.skillBoard?.publishers || []) {
    if (!p.mine && p.owner) p.avatar = await avatarDataUri(`https://github.com/${p.owner}.png`);
  }
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(outDir, ".gitignore"), "*\n");
  // Raw data stays next to the story so a re-render does not need to hit GitHub again. Owner-only permissions.
  writeFileSync(join(outDir, "raw.local.json"), JSON.stringify(raw), { mode: 0o600 });
  chmodSync(join(outDir, "raw.local.json"), 0o600);
  const template = readFileSync(join(here, "..", "src", "story.html"), "utf8");
  const vendor = readFileSync(join(here, "..", "src", "vendor", "html-to-image.js"), "utf8");
  const json = JSON.stringify(story).replace(/</g, "\\u003c");
  // Function replacements, so "$&" or "$'" inside a PR title can't expand into the page.
  // Retro backdrops (generated once with an image model, shipped in the package) inlined as data URIs.
  const assets = {};
  for (const name of ["intro-bg", "clock-bg", "grave-bg", "agents-bg", "bots-bg", "speed-bg", "skills-bg"]) assets[name] = `data:image/jpeg;base64,${readFileSync(join(here, "..", "src", "assets", `${name}.jpg`)).toString("base64")}`;
  const html = template.replace("/*__VENDOR__*/", () => vendor).replace("/*__ASSETS__*/{}", () => JSON.stringify(assets)).replace("/*__DATA__*/null", () => json);
  const file = join(outDir, "index.html");
  writeFileSync(file, html);
  console.log(`\n${story.totals.merged} PRs merged in ${year}. Your story: ${file}`);
  if (!flag("--no-open")) {
    const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
    spawn(cmd, [file], { detached: true, stdio: "ignore" }).unref();
  }
}

main().catch((e) => { console.error(`\nshipyear failed: ${e.message}`); process.exit(1); });
