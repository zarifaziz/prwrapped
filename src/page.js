// Builds the story page from GitHub data and this machine's agent logs. Network access comes in as functions, so
// the CLI passes real fetches and the tests and the scenario gallery pass made-up ones.
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readAgents } from "./agents.js";
import { presenceFrom } from "./presence.js";
import { buildStory, redactPrivate } from "./stats.js";
import { storyLinks } from "./links.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS = ["intro-bg", "clock-bg", "grave-bg", "agents-bg", "bots-bg", "speed-bg", "skills-bg"];

// raw: { viewer, prs, reviewedCount, templates, reviewedAuthors } as fetchGitHub returns it. isPublic(repoId) and avatar(url) are
// async and never throw; avatar returns a data URI or null. logsError is the name of the error that stopped the
// agent logs being read, or null.
export async function makePage({ raw, year, timeZone, home, env, readLogs = true, includePrivate = false, isPublic, avatar, now = new Date() }) {
  let local = null, presence = null, logsError = null;
  // Logs come from formats this code has never seen, so a failure there drops the agent half, not the story. Only the
  // error's name is kept: its message could quote a log line.
  if (readLogs) {
    try {
      const read = await readAgents({ home, env, year, timeZone, login: raw.viewer.login, isPublic });
      local = read.local;
      presence = presenceFrom(read.events, year, home, read.touched);
    } catch (e) {
      local = presence = null;
      logsError = e?.name || "Error";
    }
  }
  const built = buildStory({ ...raw, local, presence, year, timeZone, now });
  const story = includePrivate ? built : { ...redactPrivate(built), redacted: true };
  story.links = storyLinks(JSON.parse(readFileSync(join(root, "package.json"), "utf8")));
  story.viewer.avatar = await avatar(raw.viewer.avatarUrl);
  for (const p of story.agents.local?.skills?.publishers || []) {
    if (!p.mine && p.owner) p.avatar = await avatar(`https://github.com/${p.owner}.png`);
  }
  // Only reviewers the page will name are looked up, all at once so an offline run waits one timeout.
  const reviewers = story.collab.top;
  if (reviewers[0]?.n >= 2) await Promise.all(reviewers.map(async (r) => { r.avatar = await avatar(`https://github.com/${r.login}.png`); }));
  return { story, html: inline(story), logsError };
}

export function inline(story) {
  const template = readFileSync(join(root, "src", "story.html"), "utf8");
  const vendor = readFileSync(join(root, "src", "vendor", "html-to-image.js"), "utf8");
  const json = JSON.stringify(story).replace(/</g, "\\u003c");
  // Retro backdrops (generated once with an image model, shipped in the package) inlined as data URIs.
  const assets = Object.fromEntries(ASSETS.map((name) => [name, `data:image/jpeg;base64,${readFileSync(join(root, "src", "assets", `${name}.jpg`)).toString("base64")}`]));
  // Function replacements, so "$&" or "$'" inside a PR title can't expand into the page.
  return template.replace("/*__VENDOR__*/", () => vendor).replace("/*__ASSETS__*/{}", () => JSON.stringify(assets)).replace("/*__DATA__*/null", () => json);
}
