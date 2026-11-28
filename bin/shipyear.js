#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { getToken, fetchGitHub } from "../src/github.js";
import { makePage } from "../src/page.js";

const HELP = `shipyear: your year in pull requests, as a story you can share.

Usage: npx shipyear [--year 2026] [--no-agents] [--include-private] [--out dir] [--no-open] [--from-json file]

Reads your PRs from GitHub with your gh CLI login (or GITHUB_TOKEN), and your
Claude Code, Codex, OpenCode, Pi and Amp logs from this machine. Nothing is uploaded anywhere.`;

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
if (flag("-h") || flag("--help")) { console.log(HELP); process.exit(0); }

const year = Number(opt("--year", new Date().getFullYear()));
// Outside any repo by default, so the raw data can never be committed by accident.
const outDir = resolve(opt("--out", join(homedir(), ".shipyear", String(year))));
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
  if (!token) return false;
  if (!publicCache.has(id)) {
    const res = await fetch(`https://api.github.com/repos/${id}`, { headers: { Authorization: `bearer ${token}`, "User-Agent": "shipyear" }, signal: AbortSignal.timeout(15000) }).catch(() => null);
    publicCache.set(id, Boolean(res && res.ok && (await res.json()).private === false));
  }
  return publicCache.get(id);
}

async function main() {
  let raw, token = null;
  const fromJson = opt("--from-json");
  if (fromJson) {
    raw = JSON.parse(readFileSync(fromJson, "utf8"));
    token = getToken();
  } else {
    token = getToken();
    if (!token) {
      console.error("No GitHub login found. Run `gh auth login`, or set GITHUB_TOKEN to a token with repo read access.");
      process.exit(1);
    }
    say(`Reading your ${year} pull requests from GitHub...`);
    const gh = await fetchGitHub(token, year, (n) => say(`\rReading your ${year} pull requests from GitHub... ${n}`));
    say(` done.\n`);
    raw = gh;
  }
  // Agent logs are read on every run, also from --from-json, so raw.local.json only ever holds GitHub data.
  const readLogs = !flag("--no-agents");
  if (readLogs) say("Reading your coding-agent logs on this machine...");
  const { story, html } = await makePage({
    raw: { viewer: raw.viewer, prs: raw.prs, reviewedCount: raw.reviewedCount, templates: raw.templates }, year,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, home: homedir(), env: process.env, readLogs,
    includePrivate: flag("--include-private"), isPublic: (id) => isPublicRepo(token, id), avatar: avatarDataUri,
  });
  if (readLogs) say(" done.\n");
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(outDir, ".gitignore"), "*\n");
  // Raw data stays next to the story so a re-render does not need to hit GitHub again. Owner-only permissions.
  writeFileSync(join(outDir, "raw.local.json"), JSON.stringify({ viewer: raw.viewer, prs: raw.prs, reviewedCount: raw.reviewedCount, templates: raw.templates }), { mode: 0o600 });
  chmodSync(join(outDir, "raw.local.json"), 0o600);
  const file = join(outDir, "index.html");
  writeFileSync(file, html);
  console.log(`\n${story.totals.merged} PRs merged in ${year}. Your story: ${file}`);
  if (!flag("--no-open")) {
    const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
    spawn(cmd, [file], { detached: true, stdio: "ignore" }).unref();
  }
}

main().catch((e) => { console.error(`\nshipyear failed: ${e.message}`); process.exit(1); });
