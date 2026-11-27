#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { getToken, fetchGitHub } from "../src/github.js";
import { scanAgents } from "../src/agents.js";
import { buildStory } from "../src/stats.js";

const HELP = `shipyear: your year in pull requests, as a story you can share.

Usage: npx shipyear [--year 2026] [--no-agents] [--out dir] [--no-open] [--from-json file]

Reads your PRs from GitHub with your gh CLI login (or GITHUB_TOKEN), and your
Claude Code and Codex logs from this machine. Nothing is uploaded anywhere.`;

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
if (flag("-h") || flag("--help")) { console.log(HELP); process.exit(0); }

const year = Number(opt("--year", new Date().getFullYear()));
const outDir = resolve(opt("--out", "shipyear-out"));
const here = dirname(fileURLToPath(import.meta.url));
const say = (s) => process.stderr.write(s);

// Inlined so the share card canvas can draw it without cross-origin taint.
async function avatarDataUri(url) {
  if (!url) return null;
  try {
    const res = await fetch(url + (url.includes("?") ? "&" : "?") + "s=360");
    const type = res.headers.get("content-type") || "image/png";
    return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
  } catch {
    return null;
  }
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
      agents = await scanAgents(year, (i, n) => say(`\rReading your coding-agent logs on this machine... ${i}/${n}`));
      say(" done.\n");
    }
    raw = { ...gh, agents };
  }
  const story = buildStory({ ...raw, year, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  story.viewer.avatar = await avatarDataUri(raw.viewer.avatarUrl);
  mkdirSync(outDir, { recursive: true });
  // Raw data stays next to the story so a re-render does not need to hit GitHub again.
  writeFileSync(join(outDir, "raw.local.json"), JSON.stringify(raw));
  const template = readFileSync(join(here, "..", "src", "story.html"), "utf8");
  const html = template.replace("/*__DATA__*/null", JSON.stringify(story).replace(/</g, "\\u003c"));
  const file = join(outDir, "index.html");
  writeFileSync(file, html);
  console.log(`\n${story.totals.merged} PRs merged in ${year}. Your story: ${file}`);
  if (!flag("--no-open")) {
    const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
    spawn(cmd, [file], { detached: true, stdio: "ignore" }).unref();
  }
}

main().catch((e) => { console.error(`\nshipyear failed: ${e.message}`); process.exit(1); });
