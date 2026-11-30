// The harness adapters feeding the story: what the page gets for each kind of user, the copy that names their
// agents, PR signatures for every harness, one clock for dates, and nothing private reaching the HTML.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, mkdirSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { readAgents, summariseAgents, topRepeats } from "../src/agents.js";
import { buildStory, localDate, yearStart } from "../src/stats.js";
import { presenceFrom } from "../src/presence.js";
import { makePage } from "../src/page.js";
import * as claudeAdapter from "../src/harness/claude.js";
import { tmpHome, writeJsonl, ISO, T, result, prompt, session, makeDb, insert } from "./harness/fixtures/helpers.js";
import { makeClaudeHome } from "./harness/fixtures/claude.js";
import { makeCodexHome } from "./harness/fixtures/codex.js";
import { makeOpenCodeHome } from "./harness/fixtures/opencode.js";
import { makePiHome } from "./harness/fixtures/pi.js";
import { makeAmpHome } from "./harness/fixtures/amp.js";
import { SCENARIOS, CANARY } from "../scripts/gallery/scenarios.mjs";
import { renderScenario } from "../scripts/gallery/render.mjs";

const TEMPLATE = readFileSync(new URL("../src/story.html", import.meta.url), "utf8");
function slides(story) {
  const start = TEMPLATE.indexOf("<script>\nconst D = ") + "<script>".length;
  const src = TEMPLATE.slice(start, TEMPLATE.indexOf("// ---------- player ----------")).replace("/*__DATA__*/null", () => JSON.stringify(story));
  return Object.fromEntries(runInNewContext(`${src}\nS`, {}).map((s) => [s.id, s]));
}
// Every slide's share text and markup, the closing roast slide included when roast is on.
function rendered(story, { roast = false, hidePrivate = true } = {}) {
  const start = TEMPLATE.indexOf("<script>\nconst D = ") + "<script>".length;
  const src = TEMPLATE.slice(start, TEMPLATE.indexOf("// ---------- player ----------")).replace("/*__DATA__*/null", () => JSON.stringify(story));
  return runInNewContext(`${src}\nhidePrivate = ${hidePrivate}; roast = ${roast}; roast ? [...S, ROAST_SLIDE] : S`, {}).flatMap((s) => [s.x(), s.html()]).join("\n");
}
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

const MAKERS = { claude: makeClaudeHome, codex: makeCodexHome, opencode: makeOpenCodeHome, pi: makePiHome, amp: makeAmpHome };
// A fake home holding the fixture logs of the given harnesses. Amp here is a current build: no legacy threads.
async function home(t, ...harnesses) {
  const h = tmpHome(t);
  for (const k of harnesses) await MAKERS[k](h);
  if (harnesses.includes("amp") && harnesses.length === 1) rmSync(join(h, ".local", "share", "amp", "threads"), { recursive: true });
  return h;
}
const agents = async (h, year = 2026, timeZone = "UTC") => (await readAgents({ home: h, env: {}, year, timeZone, login: "me" })).local;

const you = { id: "you", owner: "me", mine: true };
const NO_WORDS = { bro: 0, wtf: 0, please: 0, thanks: 0, swears: 0, continue: 0 };
const skill = (name, uses) => ({ name, uses, publisher: you });
const prompts = (total, images, by, since) => ({ total, images, words: NO_WORDS, topRepeats: [], by, since });
// counts: [input, output, cacheRead, cacheWrite, unsplit], which add up to the total. starts: each agent's own
// first day, in the order of by.
const tokens = ([input, output, cacheRead, cacheWrite, unsplit], by, since, laps, starts = [since]) => ({
  total: input + output + cacheRead + cacheWrite + unsplit, input, output, cacheRead, cacheWrite, unsplit, by, since,
  starts: by.map((name, i) => ({ name, since: starts[i] })),
  line: `At one token a metre, that is ${laps} of a running track.`, tail: "A light jog.",
});

// ---------- what the page gets ----------

test("Claude Code only: prompts from history, the phrase and subagents from transcripts, a typed and an agent skill", async (t) => {
  assert.deepEqual(await agents(await home(t, "claude")), {
    main: "Claude Code", used: ["Claude Code"], sessions: 1,
    prompts: prompts(2, 2, ["Claude Code"], "since 1 Mar"),
    phrase: { text: "You're absolutely right!", n: 1, by: "Claude Code", since: "since 1 Mar" },
    subagents: { n: 2, by: ["Claude Code"], since: "since 1 Mar" },
    skills: { top: [skill("tdd", 1)], publishers: [{ ...you, skills: 1, uses: 1 }], by: ["Claude Code"], since: "since 1 Mar" },
    tokens: tokens([8, 66, 4500, 253, 0], ["Claude Code"], "since 1 Mar", "12 laps"),
  });
});

test("Codex only: Codex is the main agent and its own phrase is the one counted", async (t) => {
  assert.deepEqual(await agents(await home(t, "codex")), {
    main: "Codex", used: ["Codex"], sessions: 5,
    prompts: prompts(6, 2, ["Codex"], "since 1 Feb"),
    phrase: { text: "You're right.", n: 2, by: "Codex", since: "since 1 Apr" },
    subagents: { n: 2, by: ["Codex"], since: "since 1 Apr" },
    skills: { top: [skill("review", 1), skill("tdd", 1)], publishers: [{ ...you, skills: 2, uses: 2 }], by: ["Codex"], since: "since 1 Apr" },
    // 6,500 of Codex's tokens come from its SQLite store, which keeps one total per thread.
    tokens: tokens([117, 40, 200, 0, 6500], ["Codex"], "since 1 Apr", "17 laps"),
  });
});

test("OpenCode plus Codex: sums name both, Codex first as the main agent, the phrase stays Codex's", async (t) => {
  assert.deepEqual(await agents(await home(t, "opencode", "codex")), {
    main: "Codex", used: ["Codex", "OpenCode"], sessions: 8,
    prompts: prompts(9, 4, ["Codex", "OpenCode"], "since 1 Feb"),
    phrase: { text: "You're right.", n: 2, by: "Codex", since: "since 1 Apr" },
    subagents: { n: 4, by: ["Codex", "OpenCode"], since: "since 1 Feb" },
    skills: { top: [skill("review", 2), skill("tdd", 2), skill("docs", 1), skill("frontend-design", 1)], publishers: [{ ...you, skills: 4, uses: 6 }], by: ["Codex", "OpenCode"], since: "since 1 Feb" },
    tokens: tokens([117 + 138, 40 + 72, 200 + 1350, 25, 6500], ["Codex", "OpenCode"], "since 1 Feb", "21 laps", ["since 1 Apr", "since 1 Feb"]),
  });
});

test("Pi only: no subagents, skills from /skill: blocks and SKILL.md reads", async (t) => {
  assert.deepEqual(await agents(await home(t, "pi")), {
    main: "Pi", used: ["Pi"], sessions: 1,
    prompts: prompts(5, 1, ["Pi"], "since 1 Jul"),
    phrase: { text: "You're absolutely right!", n: 1, by: "Pi", since: "since 1 Jul" },
    subagents: null,
    skills: { top: [skill("lint", 1), skill("review", 1), skill("tdd", 1)], publishers: [{ ...you, skills: 3, uses: 3 }], by: ["Pi"], since: "since 1 Jul" },
    tokens: tokens([35, 14, 400, 40, 0], ["Pi"], "since 1 Jul", "1.2 laps"),
  });
});

test("Amp only: a session from the thread log and nothing else, so no prompts, phrase or skills", async (t) => {
  assert.deepEqual(await agents(await home(t, "amp")), { main: "Amp", used: ["Amp"], sessions: 1, prompts: null, phrase: null, subagents: null, skills: null, tokens: null });
});

test("no agent logs at all: no agent data", async (t) => {
  assert.equal(await agents(await home(t)), null);
});

test("every harness at once: Codex has the most typed prompts, three spawned subagents", async (t) => {
  const all = ["Codex", "Pi", "OpenCode", "Claude Code", "Amp"];
  assert.deepEqual(await agents(await home(t, "claude", "codex", "opencode", "pi", "amp")), {
    main: "Codex", used: all, sessions: 12,
    prompts: prompts(17, 7, all, "since 10 Jan"),
    phrase: { text: "You're right.", n: 2, by: "Codex", since: "since 1 Apr" },
    subagents: { n: 6, by: ["Codex", "OpenCode", "Claude Code"], since: "since 1 Feb" },
    skills: {
      top: [skill("tdd", 4), skill("review", 3), skill("docs", 1), skill("frontend-design", 1), skill("lint", 1)],
      publishers: [{ ...you, skills: 5, uses: 10 }], by: ["Codex", "Pi", "OpenCode", "Claude Code"], since: "since 1 Feb",
    },
    // Amp records no usage, so it is not one of the agents the total is named after.
    tokens: tokens([117 + 35 + 138 + 8, 40 + 14 + 72 + 66, 200 + 400 + 1350 + 4500, 40 + 25 + 253, 6500], ["Codex", "Pi", "OpenCode", "Claude Code"], "since 1 Feb", "34 laps", ["since 1 Apr", "since 1 Jul", "since 1 Feb", "since 1 Mar"]),
  });
});

// ---------- copy that names the agents ----------

const pr = (over = {}) => ({
  title: "feat: add thing", body: "", url: "https://github.com/me/app/pull/1", createdAt: "2026-03-02T10:00:00Z", mergedAt: "2026-03-02T12:00:00Z", closedAt: null,
  state: "MERGED", additions: 10, deletions: 2, changedFiles: 1, headRefName: "feat/thing", repository: { nameWithOwner: "me/app", isPrivate: false },
  commits: { nodes: [] }, comments: { totalCount: 0, nodes: [] }, reviews: { totalCount: 0, nodes: [] }, ...over,
});
const story = (local, prs = [pr()]) => buildStory({ viewer: { login: "me", name: "Me" }, prs, local, year: 2026, timeZone: "UTC", now: new Date("2026-11-27T00:00:00Z") });
// Every share text and every slide's visible text.
const words = (sl) => Object.values(sl).flatMap((s) => [s.x(), text(s.html())]).join("\n");

test("share texts name each user's own agents", async (t) => {
  const shares = async (...hs) => { const sl = slides(story(await agents(await home(t, ...hs)))); return Object.fromEntries(["agents", "prompts", "skills"].map((id) => [id, sl[id]?.x() ?? null])); };
  assert.deepEqual({
    claude: await shares("claude"), codex: await shares("codex"), both: await shares("opencode", "codex"), pi: await shares("pi"), amp: await shares("amp"),
    all: await shares("claude", "codex", "opencode", "pi", "amp"), none: await shares(),
  }, {
    claude: { agents: "0% of my PRs in 2026 had an AI agent in the loop. Claude Code spawned 2 subagents since 1 Mar alone.", prompts: "2 prompts to Claude Code since 1 Mar.", skills: "The skills that did my work since 1 Mar: tdd." },
    codex: { agents: "0% of my PRs in 2026 had an AI agent in the loop. Codex spawned 2 subagents since 1 Apr alone.", prompts: "6 prompts to Codex since 1 Feb.", skills: "The skills that did my work since 1 Apr: review, tdd." },
    both: { agents: "0% of my PRs in 2026 had an AI agent in the loop. Codex and OpenCode spawned 4 subagents since 1 Feb alone.", prompts: "9 prompts to Codex and OpenCode since 1 Feb.", skills: "The skills that did my work since 1 Feb: review, tdd, docs." },
    pi: { agents: "0% of my PRs in 2026 had an AI agent in the loop.", prompts: "5 prompts to Pi since 1 Jul.", skills: "The skills that did my work since 1 Jul: lint, review, tdd." },
    amp: { agents: "0% of my PRs in 2026 had an AI agent in the loop.", prompts: null, skills: null },
    all: { agents: "0% of my PRs in 2026 had an AI agent in the loop. Your agents spawned 6 subagents since 1 Feb alone.", prompts: "17 prompts to your agents since 10 Jan.", skills: "The skills that did my work since 1 Feb: tdd, review, docs." },
    none: { agents: null, prompts: null, skills: null },
  });
});

test("the prompts slide's headings, chat window and phrase note for a Codex and OpenCode user", async (t) => {
  const html = slides(story(await agents(await home(t, "opencode", "codex")))).prompts.html();
  const grab = (re) => text(html.match(re)[1]);
  assert.deepEqual([grab(/<p class="k in">([\s\S]*?)<\/p>/), grab(/<p class="h lg[^>]*>([\s\S]*?)<\/p>/), grab(/<div class="chathead">([\s\S]*?)<\/div>/), grab(/<div class="chatin">([\s\S]*?)<\/div>/), grab(/<div class="bub ai"[^>]*>([\s\S]*?)<\/div>/)], [
    "Codex vs you", "Codex's favourite thing to say to you.", ">_ Codex and OpenCode A limited vocabulary.", "Reply to Codex and OpenCode... ↑", "×2 You're right. Codex, since 1 Apr",
  ]);
});

test("no slide names an agent the user did not use", async (t) => {
  const names = { claude: /claude/i, codex: /codex/i, opencode: /opencode/i, pi: /\bPi\b/, amp: /\bAmp\b/ };
  const found = {};
  for (const h of Object.keys(names)) {
    const all = words(slides(story(await agents(await home(t, h)))));
    found[h] = Object.keys(names).filter((other) => names[other].test(all));
  }
  assert.deepEqual(found, { claude: ["claude"], codex: ["codex"], opencode: ["opencode"], pi: ["pi"], amp: [] });
});

test("no slide prints null, undefined or NaN, for any harness mix or a story with nothing in it", async (t) => {
  const mixes = [["claude"], ["codex"], ["opencode", "codex"], ["pi"], ["amp"], [], ["claude", "codex", "opencode", "pi", "amp"]];
  const bad = [];
  for (const m of mixes) for (const prs of [[pr()], []]) {
    const all = words(slides(story(await agents(await home(t, ...m)), prs)));
    if (/\b(null|undefined|NaN)\b/.test(all)) bad.push(m.join("+") || "none");
  }
  assert.deepEqual(bad, []);
});

test("a period that cannot be dated leaves the prompts slide out rather than printing null", () => {
  const local = { main: "Codex", used: ["Codex"], sessions: 1, phrase: null, subagents: null, skills: null, prompts: { ...prompts(3, 0, ["Codex"], null), words: { ...NO_WORDS, please: 3 } } };
  const sl = slides(story(local));
  assert.deepEqual([Boolean(sl.prompts), /\bnull\b/.test(words(sl))], [false, false]);
});

// ---------- presence ----------

test("presence comes from every harness: a Pi session in a repo folder puts an agent in that repo's loop", async (t) => {
  const h = tmpHome(t), dir = join(h, "code", "app");
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "remote", "add", "origin", "https://github.com/me/app.git"]);
  writeJsonl(join(h, ".pi", "agent", "sessions", "--app--", "2026-06-01T08-00-00-000Z_p1.jsonl"), [
    { type: "session", version: 3, id: "p1", timestamp: ISO("2026-06-01T08:00:00Z"), cwd: dir },
    { type: "message", id: "e1", parentId: null, timestamp: ISO("2026-06-01T08:00:05Z"), message: { role: "user", content: "fix it", timestamp: T("2026-06-01T08:00:05Z") } },
  ]);
  const { events } = await readAgents({ home: h, env: {}, year: 2026, timeZone: "UTC", login: "me" });
  const presence = presenceFrom(events, 2026, h);
  assert.deepEqual(presence, { byRepo: { "me/app": [T("2026-06-01T08:00:00Z"), T("2026-06-01T08:00:05Z")] }, since: T("2026-06-01T08:00:00Z") });
  const s = buildStory({ viewer: { login: "me" }, prs: [pr({ createdAt: "2026-06-01T09:00:00Z", mergedAt: "2026-06-01T13:00:00Z" })], presence, year: 2026, timeZone: "UTC", now: new Date("2026-11-27T00:00:00Z") });
  assert.deepEqual([s.agents.inLoopOnly, s.agents.logsFrom], [1, "1 Jun"]);
});

test("a repo inside a parent repo is in the loop when a session started in the parent edited a file in it", async (t) => {
  const h = realpathSync(tmpHome(t)), meta = join(h, "code", "meta"), inner = join(meta, "inner");
  for (const [dir, remote] of [[meta, "me/meta"], [inner, "me/inner"]]) {
    mkdirSync(dir, { recursive: true });
    execFileSync("git", ["init", "-q", dir]);
    execFileSync("git", ["-C", dir, "remote", "add", "origin", `https://github.com/${remote}.git`]);
  }
  writeJsonl(join(h, ".claude", "projects", "-meta", "s1.jsonl"), [
    { type: "user", timestamp: ISO("2026-06-01T08:00:00Z"), cwd: meta, sessionId: "s1", message: { role: "user", content: "fix it" } },
    { type: "assistant", timestamp: ISO("2026-06-01T08:00:05Z"), cwd: meta, sessionId: "s1", uuid: "u1", message: { content: [{ type: "tool_use", id: "t1", name: "Edit", input: { file_path: join(inner, "src", "a.js") } }] } },
  ]);
  const { story } = await makePage({
    raw: { viewer: { login: "me", name: "Me", avatarUrl: "x" }, prs: [pr({ createdAt: "2026-06-01T09:00:00Z", mergedAt: "2026-06-01T13:00:00Z", repository: { nameWithOwner: "me/inner", isPrivate: false } })], reviewedCount: 0, templates: {} },
    year: 2026, timeZone: "UTC", home: h, env: {}, isPublic: async () => false, avatar: async () => null, now: new Date("2026-11-27T00:00:00Z"),
  });
  assert.deepEqual([story.agents.inLoopOnly, story.agents.signed], [1, 0]);
});

// ---------- small and past years ----------

test("intro and summary say opened when nothing merged, say 1 PR, leave agents out without any, and name a past year", () => {
  const closed = pr({ mergedAt: null, state: "CLOSED" });
  const page = (prs, local, year = 2026) => {
    const sl = slides(buildStory({ viewer: { login: "me" }, prs, local, year, timeZone: "UTC", now: new Date("2026-11-27T00:00:00Z") }));
    const big = (html) => text(html.match(/<p class="h mega[^>]*>([\s\S]*?)<\/p><p class="h md[^>]*>([\s\S]*?)<\/p>/).slice(1).join(" "));
    return { intro: [sl.intro.x(), ...[...sl.intro.html().matchAll(/<p class="h (?:lg|md) in"[^>]*>([\s\S]*?)<\/p>/g)].map((m) => text(m[1]))], summary: [sl.summary.x().split(",")[0], big(sl.summary.html()), /id="sky"/.test(sl.summary.html())] };
  };
  const one = { main: "Codex", used: ["Codex"], sessions: 1, prompts: null, phrase: null, subagents: null, skills: null };
  assert.deepEqual([page([closed], null), page([pr()], one), page([pr({ createdAt: "2025-03-02T10:00:00Z", mergedAt: "2025-03-02T12:00:00Z" })], null, 2025)], [
    { intro: ["I opened 1 PR in 2026.", "You opened 1 PR this year.", "This will not take long."], summary: ["My 2026: 1 PR opened", "1 PR opened", false] },
    { intro: ["I shipped 1 PR in 2026. My agents kept the receipts.", "You shipped 1 PR this year.", "This will not take long."], summary: ["My 2026: 1 PR shipped", "1 PR shipped", true] },
    { intro: ["I shipped 1 PR in 2025.", "You shipped 1 PR in 2025.", "This will not take long."], summary: ["My 2025: 1 PR shipped", "1 PR shipped", true] },
  ]);
});

test("a one-PR year says PR, never 1 PRs, and leaves out a rate that rounds to 0", () => {
  const sl = slides(story(null, [pr({ createdAt: "2026-03-02T15:10:00Z", mergedAt: "2026-03-02T16:00:00Z" })]));
  const os = text(sl.opened.html().match(/id="os">([\s\S]*?)<\/p>/)[1]), clock = text(sl.clock.html().match(/<p class="h xl in"[^>]*>([\s\S]*?)<\/p>/)[1]);
  const panel = text(sl.clock.html().match(/<p class="k" style="margin-top:\.6cqh;line-height:1\.35">([\s\S]*?)<\/p>/)[1]);
  assert.deepEqual([sl.opened.x(), os, sl.clock.x(), clock, panel], [
    "I opened 1 PR in 2026. 1 made it to main.", "PR opened. The chart below has one bar. 1 merged.", "I opened my only PR at 3pm in 2026. Post-lunch lock-in.", "You opened your only PR at 3pm.", "PR opened between 3pm and 4pm",
  ]);
});

test("the speed slide leaves out the under-an-hour count when it is 0", () => {
  const body = (prs) => text(slides(story(null, prs)).speed.html().match(/<p class="p in"[^>]*>([\s\S]*?)<\/p>/)[1]);
  assert.deepEqual([body([pr(), pr()]), body([pr(), pr({ mergedAt: "2026-03-02T10:30:00Z" })])], ["That's the median. The slowest took 2 h .", "That's the median. 1 merged in under an hour. The slowest took 2 h ."]);
});

test("the graveyard is left out when nothing was closed without merging", () => {
  assert.deepEqual([Boolean(slides(story(null, [pr()])).graveyard), Boolean(slides(story(null, [pr({ mergedAt: null, state: "CLOSED" })])).graveyard)], [false, true]);
});

test("the summary's third tile falls back to median time, then to repos, never n/a", () => {
  const tile = (prs) => text(slides(story(null, prs)).summary.html().match(/<div class="tl pop" style="--d:7[^>]*>([\s\S]*?)<\/div>/)[1]);
  assert.deepEqual([tile([pr()]), tile([pr({ mergedAt: null, state: "OPEN" })])], ["2 h median to merge", "1 repo"]);
});

// ---------- layout ----------

test("meter zone labels: spaced labels keep their place, touching ones move apart, and the last stays inside", () => {
  const start = TEMPLATE.indexOf("<script>\nconst D = ") + "<script>".length;
  const src = TEMPLATE.slice(start, TEMPLATE.indexOf("// ---------- player ----------")).replace("/*__DATA__*/null", () => JSON.stringify(story(null)));
  const settleRow = runInNewContext(`${src}\nsettleRow`, {});
  assert.deepEqual([
    settleRow([10, 120, 300], [30, 60, 50], 0, 400, 8),
    settleRow([10, 40, 300], [30, 60, 50], 0, 400, 8),
    settleRow([-5, 40, 380], [30, 60, 50], 0, 400, 8),
  ], [[10, 120, 300], [10, 48, 300], [0, 40, 350]]);
});

// ---------- signatures ----------

test("signed by: every harness's PR signature, plus Copilot, Cursor and Devin", () => {
  // The fields src/github.js asks for. user is null when the email belongs to no GitHub account.
  const commit = (message, { author = "me", committer = "me" } = {}) => ({ nodes: [{ commit: { message, author: { user: author && { login: author } }, committer: { user: committer && { login: committer } } } }] });
  const prs = [
    pr({ body: "🤖 Generated with [Claude Code](https://claude.com/claude-code)" }),
    pr({ headRefName: "codex/fix-it" }),
    pr({ commits: commit("fix: x\n\nAmp-Thread-ID: https://ampcode.com/threads/T-0f3a2c1e-7b9d-4e21-a6f0-3c5d8e9b1a42\nCo-authored-by: Amp <amp@ampcode.com>") }),
    pr({ commits: commit("fix: y\n\nCo-authored-by: Amp <amp@ampcode.com>") }),
    // OpenCode's GitHub Action commits in the runner as opencode-agent[bot], so the bot is the author; a commit GitHub
    // makes for it has the bot as committer, here under an author with no GitHub account.
    pr({ commits: commit("fix: z\n\nCo-authored-by: me <me@users.noreply.github.com>", { author: "opencode-agent[bot]" }) }),
    pr({ commits: commit("fix: w", { author: null, committer: "opencode-agent[bot]" }) }),
    pr({ headRefName: "opencode/issue42-fix-login" }),
    pr({ headRefName: "copilot/a" }),
    pr({ body: "made by a person who mentions amp in passing" }),
  ];
  assert.deepEqual(story(null, prs).agents.by, [{ agent: "OpenCode", n: 3 }, { agent: "Amp", n: 2 }, { agent: "Claude Code", n: 1 }, { agent: "Codex", n: 1 }, { agent: "Copilot", n: 1 }]);
});

test("signed by: the bare word codex never outranks another agent's marker, branch or bot commit", () => {
  const commit = (message, author = "me") => ({ nodes: [{ commit: { message, author: { user: { login: author } }, committer: { user: { login: "me" } } } }] });
  const prs = [
    pr({ body: "also works with codex", headRefName: "opencode/issue7-login" }),
    pr({ body: "tested against codex", commits: commit("fix: x\n\nCo-authored-by: Amp <amp@ampcode.com>") }),
    pr({ body: "compared with codex", commits: commit("fix: y", "opencode-agent[bot]") }),
    pr({ body: "https://chatgpt.com/codex/tasks/1", headRefName: "opencode/issue8-logout" }),
    pr({ body: "codex wrote this" }),
  ];
  assert.deepEqual(story(null, prs).agents.by, [{ agent: "OpenCode", n: 2 }, { agent: "Codex", n: 2 }, { agent: "Amp", n: 1 }]);
});

// ---------- one clock ----------

test("dates and the year filter use the user's time zone: a prompt late on 31 Dec belongs to that year", async () => {
  const r = result("claude", "Claude Code", {
    coverage: { promptsSince: T("2026-01-01T03:00:00Z"), promptsUntil: T("2026-01-01T03:00:00Z"), toolsSince: null, toolsUntil: null },
    sessions: [session("s", { start: T("2026-01-01T03:00:00Z"), end: T("2026-01-01T03:00:00Z") })],
    prompts: [prompt("2026-01-01T03:00:00Z", "s", null, "please ship it")],
  });
  // 03:00 UTC on 1 Jan 2026 is 22:00 on 31 Dec 2025 in New York.
  const ny = await summariseAgents([r], { year: 2025, timeZone: "America/New_York", login: "me" });
  const utc = await summariseAgents([r], { year: 2025, timeZone: "UTC", login: "me" });
  assert.deepEqual([ny?.prompts.since, ny?.prompts.total, utc], ["since 31 Dec", 1, null]);
  const sl = slides(buildStory({ viewer: { login: "me" }, prs: [], local: ny, year: 2025, timeZone: "America/New_York", now: new Date("2026-01-01T03:00:00Z") }));
  assert.deepEqual(sl.prompts.x(), 'Things I said to Claude Code since 31 Dec: "please" ×1.');
});

test("a start date is the user's calendar day, east and west of UTC", () => {
  const t = T("2026-05-20T22:30:00Z");
  assert.deepEqual([localDate(t, "UTC"), localDate(t, "Australia/Sydney"), localDate(t, "America/Los_Angeles")], ["2026-05-20", "2026-05-21", "2026-05-20"]);
  assert.deepEqual([yearStart(2026, "UTC"), yearStart(2026, "Australia/Sydney"), yearStart(2026, "America/New_York")].map((x) => new Date(x).toISOString()),
    ["2026-01-01T00:00:00.000Z", "2025-12-31T13:00:00.000Z", "2026-01-01T05:00:00.000Z"]);
});

test("a timestamp key inside a tool input never stands in for the line's own time", async (t) => {
  const h = tmpHome(t);
  // The tool input's timestamp comes first in the raw line, so a regex over the text would find it first.
  writeJsonl(join(h, ".claude", "projects", "-x", "s9.jsonl"), [
    `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"tu1","name":"Bash","input":{"timestamp":"2020-01-01T00:00:00Z"}}]},"timestamp":"${ISO("2026-06-01T10:00:00Z")}","sessionId":"s9"}`,
  ]);
  const r = await claudeAdapter.read({ home: h, since: T("2026-01-01T00:00:00Z"), until: T("2026-12-31T23:59:59Z") });
  assert.deepEqual([r.sessions.map((s) => [s.start, s.end]), r.toolCalls.map((x) => x.t)], [[[T("2026-06-01T10:00:00Z"), T("2026-06-01T10:00:00Z")]], [T("2026-06-01T10:00:00Z")]]);
});

test("a log time too far out for a date is not a time, so one bad Pi line cannot stop the story", async (t) => {
  const h = tmpHome(t);
  writeJsonl(join(h, ".pi", "agent", "sessions", "--w--", "2025-12-01T10-00-00-000Z_s1.jsonl"), [
    { type: "session", version: 3, id: "s1", timestamp: ISO("2025-12-01T10:00:00Z"), cwd: "/w" },
    { type: "message", id: "e1", parentId: null, timestamp: ISO("2025-12-01T10:00:10Z"), message: { role: "user", content: "start it", timestamp: 1e20 } },
    { type: "message", id: "e2", parentId: "e1", timestamp: ISO("2026-03-01T10:00:00Z"), message: { role: "user", content: "ship it", timestamp: T("2026-03-01T10:00:00Z") } },
  ]);
  assert.deepEqual(await agents(h, 2026), { main: "Pi", used: ["Pi"], sessions: 1, prompts: prompts(1, 0, ["Pi"], "since 1 Mar"), phrase: null, subagents: null, skills: null, tokens: null });
});

test("a SQLite session or thread whose end is too far out for a date cannot stop the story, and its prompts still count", async (t) => {
  const h = tmpHome(t), at = (iso) => T(iso);
  const made = await makeDb(join(h, ".local", "share", "opencode", "opencode.db"), `
    CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
    ${insert("session", [{ id: "o1", parent_id: null, directory: "/w", time_created: at("2025-12-01T10:00:00Z"), time_updated: 1e20 }])}
    ${insert("message", [{ id: "m1", session_id: "o1", time_created: at("2026-03-01T10:00:00Z"), data: { role: "user" } }])}
    ${insert("part", [{ id: "p1", message_id: "m1", session_id: "o1", time_created: at("2026-03-01T10:00:00Z"), data: { type: "text", text: "ship it" } }])}`)
    && await makeDb(join(h, ".codex", "state_1.sqlite"), `
    CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, git_branch TEXT, model TEXT, source TEXT, agent_role TEXT, created_at INTEGER, updated_at INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER);
    ${insert("threads", [{ id: "c1", cwd: "/w", git_branch: null, model: null, source: "cli", agent_role: null, created_at: null, updated_at: null, created_at_ms: at("2025-12-01T10:00:00Z"), updated_at_ms: 1e20 }])}`)
    && await makeDb(join(h, ".codex", "thread_history_1.sqlite"), `
    CREATE TABLE thread_items (thread_id TEXT, created_at_ms INTEGER, item_json TEXT, item_type TEXT);
    ${insert("thread_items", [{ thread_id: "c1", created_at_ms: at("2026-03-01T10:00:00Z"), item_json: { type: "userMessage", content: [{ type: "text", text: "test it" }] }, item_type: "userMessage" }])}`);
  if (!made) return t.skip("no SQLite available");
  // With no usable end, a session that started before the year cannot be shown to reach into it, so only prompts count.
  assert.deepEqual(await agents(h, 2026), { main: "Codex", used: ["Codex", "OpenCode"], sessions: 0, prompts: prompts(2, 0, ["Codex", "OpenCode"], "since 1 Mar"), phrase: null, subagents: null, skills: null, tokens: null });
});

test("an unexpected error while reading agent logs leaves the GitHub half of the story and names the error", async (t) => {
  // Resolved, because skill folders are resolved before their repo is looked up and the temp folder can be a symlink.
  const h = realpathSync(tmpHome(t)), tools = join(h, "code", "tools");
  mkdirSync(join(tools, ".claude", "skills", "lint-fix"), { recursive: true });
  execFileSync("git", ["init", "-q", tools]);
  execFileSync("git", ["-C", tools, "remote", "add", "origin", "https://github.com/acme/tools.git"]);
  writeJsonl(join(h, ".claude", "projects", "p", "s1.jsonl"), [
    { type: "assistant", timestamp: ISO("2026-06-01T10:00:00Z"), cwd: tools, uuid: "u1", message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Skill", input: { skill: "lint-fix" } }] } },
  ]);
  const page = (readLogs, isPublic) => makePage({
    raw: { viewer: { login: "me", name: "Me", avatarUrl: "x" }, prs: [pr()], reviewedCount: 0, templates: {} }, year: 2026, timeZone: "UTC",
    home: h, env: {}, readLogs, isPublic, avatar: async () => null, now: new Date("2026-11-27T00:00:00Z"),
  });
  const broken = await page(true, async () => { throw new TypeError("a log line"); });
  assert.deepEqual(broken, { ...(await page(false, async () => false)), logsError: "TypeError" });
});

// ---------- the printed messages ----------

test("the most-repeated messages leave out shell and memory input, anything that could be private, and what the slide already counts", () => {
  const many = (s, n) => Array(n).fill(s);
  const m = (text, count) => ({ text, count });
  assert.deepEqual([
    topRepeats([...many("Yes.", 3), ...many("yes", 2), "no"]),
    topRepeats([...many("!git push", 9), ...many("# use pnpm", 9), ...many("ok", 2)]),
    topRepeats([...many("ghp_abcdefghij1234567890", 5), ...many("mail me at a@b.co", 5), ...many("see https://x.dev", 5), ...many("open src/app.ts", 5), ...many("call 04123456789", 5), ...many("a".repeat(41), 5), ...many("look at [Image #1]", 5)]),
    topRepeats(["only once"]),
    topRepeats([...many("a", 9), ...many("b", 5), ...many("c", 4)]),
    topRepeats([...many("a", 4), ...many("b", 4)]),
    topRepeats([...many("d", 5), ...many("c", 5), ...many("b", 5), ...many("a", 9)]),
    topRepeats([...many("thanks", 9), ...many("Thank you!", 8), ...many("Thanks,", 8), ...many("pls", 7), ...many("wtf", 6), ...many("bro", 6), ...many("fuck this", 9),
      ...many("well shit", 9), ...many("thanks bro", 6), ...many("yes please", 5), ...many("continue", 5)]),
    topRepeats([...many("ok,", 3), ...many("ok", 2)]),
    topRepeats(many("thanks ,", 9)),
    topRepeats([...many("ok .", 3), ...many("ok ,", 2)]),
    topRepeats([...many("thank  you", 5), ...many("yes  please", 3), ...many("yes please", 2)]),
  ], [
    [m("yes", 5)],
    [m("ok", 2)],
    [],
    [],
    [m("a", 9), m("b", 5)],
    [m("a", 4)],
    [m("a", 9), m("b", 5), m("c", 5)],
    [m("thanks bro", 6), m("continue", 5), m("yes please", 5)],
    [m("ok", 5)],
    [],
    [m("ok", 5)],
    [m("yes please", 5)],
  ]);
});

// ---------- nothing private reaches the page ----------

test("the all-five scenario's page holds none of its logs' private strings, and roast mode adds none", async () => {
  const spec = SCENARIOS.find((s) => s.id === "all-five");
  const { html, story: st, home: h, prs } = await renderScenario(spec, { keepHome: true });
  const { story: shown } = await renderScenario(spec, { includePrivate: true });
  // The folder canary must reach the adapters' touched pairs, or its absence from the page proves nothing.
  let planted;
  try {
    const { touched } = await readAgents({ home: h, env: {}, year: spec.year ?? 2026, timeZone: spec.timeZone, login: spec.viewer.login, isPublic: async () => false });
    planted = touched.some((x) => x.dir.includes(CANARY.touched));
  } finally { rmSync(h, { recursive: true, force: true }); }
  const canaries = [CANARY.prompt, "zebracanary", CANARY.mcp, CANARY.token, CANARY.privateRepo, "canaryfolder", h, "/code/", "SKILL.md", "gpt-5.5", "claude-opus-5",
    CANARY.message, CANARY.command, CANARY.plugin, CANARY.branch, CANARY.bot, CANARY.touched, CANARY.app];
  // The app reviewer must be in the PRs, typed as GitHub types it, or its absence from the page proves nothing.
  const app = prs.flatMap((p) => [...p.reviews.nodes, ...p.comments.nodes]).filter((x) => x.author.login === CANARY.app).map((x) => x.author.__typename);
  const found = (s) => canaries.filter((c) => s.includes(c));
  const leaks = found(html), roastLeaks = found(rendered(st, { roast: true }));
  // A page with private names in its data prints none of them while Private is hidden, with or without roast.
  const privateHidden = found(rendered(shown, { hidePrivate: true })), roastLeaksPrivateHidden = found(rendered(shown, { roast: true, hidePrivate: true }));
  // The agent half must be on the page, or a page with no agent data at all would pass.
  assert.deepEqual([planted, [...new Set(app)], app.length > 0, st.collab.top.length > 0, st.agents.local?.used, st.agents.local?.prompts?.total, leaks, roastLeaks, privateHidden, roastLeaksPrivateHidden],
    [true, ["Bot"], true, true, ["Claude Code", "Codex", "OpenCode", "Pi", "Amp"], 987, [], [], [], []]);
});

test("the gallery's fake home is a resolved path, as a real home is, so skill folders map to their repos", async () => {
  const { home: h } = await renderScenario(SCENARIOS.find((s) => s.id === "all-five"), { keepHome: true });
  try { assert.deepEqual(realpathSync(h), h); } finally { rmSync(h, { recursive: true, force: true }); }
});

test("a file path from a PR's file list reaches no page, redacted or not, and a saved raw.local.json gives the same biggest PR", async () => {
  const files = [{ path: "src/canarypathzq/a.ts", additions: 40, deletions: 1 }, { path: "canarypathzq.lock", additions: 9, deletions: 0 }];
  const raw = { viewer: { login: "me", name: "Me", avatarUrl: "x" }, reviewedCount: 0, templates: {},
    prs: [pr({ additions: 49, deletions: 1, changedFiles: 2, files, filesComplete: true, repository: { nameWithOwner: "acme/secret", isPrivate: true } }), pr({ url: "https://github.com/me/app/pull/2", additions: 5 })] };
  const render = (r, includePrivate) => makePage({ raw: r, year: 2026, timeZone: "UTC", home: "/nonexistent", env: {}, readLogs: false, includePrivate, isPublic: async () => false, avatar: async () => null, now: new Date("2026-11-27T00:00:00Z") });
  const [hidden, shown, reread] = [await render(raw, false), await render(raw, true), await render(JSON.parse(JSON.stringify(raw)), true)];
  assert.deepEqual([hidden.html.includes("canarypathzq"), shown.html.includes("canarypathzq"), shown.story.biggest, reread.story.biggest], [false, false,
    { title: "feat: add thing", additions: 40, deletions: 1, deletionShare: 0.024, files: 1, filtered: true, reviewedBy: null, repo: { name: "acme/secret", private: true }, url: "https://github.com/me/app/pull/1" },
    { title: "feat: add thing", additions: 40, deletions: 1, deletionShare: 0.024, files: 1, filtered: true, reviewedBy: null, repo: { name: "acme/secret", private: true }, url: "https://github.com/me/app/pull/1" }]);
});

test("the page data carries no PR description quotes", () => {
  assert.deepEqual(Object.keys(story(null, [pr({ body: "This PR introduces a comprehensive and robust change. ".repeat(10) })]).slop), ["emDashes", "descWords", "tells", "meter"]);
});

// Two slides once both defined `.face` at the top level and broke each other's layout.
test("no class in story.html has two top-level CSS rules", () => {
  const css = TEMPLATE.slice(TEMPLATE.indexOf("<style>") + "<style>".length, TEMPLATE.indexOf("</style>")).replace(/\/\*[\s\S]*?\*\//g, "");
  const tops = [];
  let depth = 0, sel = "";
  for (const ch of css) {
    if (ch === "{") { if (depth === 0) tops.push(sel.trim()); sel = ""; depth++; }
    else if (ch === "}") { depth--; sel = ""; }
    else if (depth === 0) sel += ch;
  }
  const classes = tops.filter((s) => /^\.[a-zA-Z][\w-]*$/.test(s));
  assert.deepEqual(classes.filter((c, i) => classes.indexOf(c) !== i), []);
});
