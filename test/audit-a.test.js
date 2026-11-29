import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { runInNewContext } from "node:vm";
import { buildStory, isBot, botShare, slopMeter, sincePhrase, SLOP_THRESHOLDS } from "../src/stats.js";
import { buildSkillBoard, summariseSkills } from "../src/agents.js";

const TEMPLATE = readFileSync(new URL("../src/story.html", import.meta.url), "utf8");

// Runs the slide definitions from the template (everything before the player) and returns them by id.
function slides(story) {
  const start = TEMPLATE.indexOf("<script>\nconst D = ") + "<script>".length;
  const src = TEMPLATE.slice(start, TEMPLATE.indexOf("// ---------- player ----------")).replace("/*__DATA__*/null", () => JSON.stringify(story));
  return Object.fromEntries(runInNewContext(`${src}\nS`, {}).map((s) => [s.id, s]));
}
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const text = (html) => decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const all = (html, re) => [...html.matchAll(re)].map((m) => m.slice(1));
const paras = (html) => all(html, /<p class="p[^"]*"[^>]*>([\s\S]*?)<\/p>/g).map(([h]) => text(h));
const punches = (html) => all(html, /<span class="punch[^"]*"[^>]*>([\s\S]*?)<\/span>/g).map(([h]) => text(h));

const repo = (name, isPrivate = false) => ({ nameWithOwner: name, isPrivate });
const pr = (over) => ({
  title: "feat: add thing", body: "", url: "https://github.com/me/app/pull/1", createdAt: "2026-03-02T10:00:00Z",
  mergedAt: "2026-03-02T12:00:00Z", closedAt: null, state: "MERGED", additions: 10, deletions: 2, changedFiles: 1,
  headRefName: "feat/thing", repository: repo("me/app"), commits: { nodes: [] }, comments: { totalCount: 0, nodes: [] },
  reviews: { totalCount: 0, nodes: [] }, ...over,
});
const by = (...logins) => ({ totalCount: logins.length, nodes: logins.map((login) => ({ author: { login } })) });
const words = (n) => Array(n).fill("word").join(" ");
const you = { id: "you", owner: "me", mine: true };
const NO_WORDS = { bro: 0, wtf: 0, please: 0, thanks: 0, swears: 0, continue: 0 };
// The page's agent data as src/agents.js summariseAgents() builds it, for a Claude Code user.
const local = (over = {}) => ({
  main: "Claude Code", used: ["Claude Code"], sessions: 12,
  prompts: { total: 900, images: 12, words: { bro: 5, wtf: 2, please: 532, thanks: 7, swears: 0, continue: 1 }, topRepeat: { text: "yes", count: 141 }, by: ["Claude Code"], since: "since 20 May" },
  phrase: { text: "You're absolutely right!", n: 3, by: "Claude Code", since: "since 4 Oct" },
  subagents: { n: 40, by: ["Claude Code"], since: "since 4 Oct" },
  skills: { top: [{ name: "zz-ship", uses: 10, publisher: you }], publishers: [{ ...you, skills: 1, uses: 10 }], by: ["Claude Code"], since: "since 4 Oct" },
  ...over,
});
const story = ({ prs = [pr()], cl = local(), presence = null, year = 2026 } = {}) =>
  buildStory({ viewer: { login: "me", name: "Me" }, prs, local: cl, presence, year, timeZone: "UTC", now: new Date("2026-11-27T00:00:00Z") });

// ---------- bots ----------

test("isBot counts known app logins with or without [bot], and any other [bot] login", () => {
  const logins = ["linear", "chatgpt-codex-connector", "gemini-code-assist", "coderabbitai[bot]", "acme-ci[bot]", "alice", "linearly"];
  assert.deepEqual(logins.map((l) => [l, isBot(l)]), [
    ["linear", true], ["chatgpt-codex-connector", true], ["gemini-code-assist", true], ["coderabbitai[bot]", true],
    ["acme-ci[bot]", true], ["alice", false], ["linearly", false],
  ]);
});

test("bots split counts suffix-less known bots as bots, not people", () => {
  const s = story({ prs: [pr({ comments: by("linear", "linear", "alice"), reviews: by("chatgpt-codex-connector", "gemini-code-assist", "bob") })] });
  assert.deepEqual(s.bots, {
    comments: 4, humanComments: 2, share: { label: "67%", cells: 67 },
    top: [{ login: "linear", n: 2 }, { login: "chatgpt-codex-connector", n: 1 }, { login: "gemini-code-assist", n: 1 }],
  });
});

test("botShare shows <1% and one robot when bots are under half a percent but present", () => {
  assert.deepEqual([botShare(1, 300), botShare(0, 5), botShare(1, 199), botShare(3, 1)], [
    { label: "<1%", cells: 1 }, { label: "0%", cells: 0 }, { label: "1%", cells: 1 }, { label: "75%", cells: 75 },
  ]);
});

test("botShare shows >99% and one person when humans are under half a percent but present", () => {
  assert.deepEqual([botShare(199, 1), botShare(300, 1), botShare(5, 0), botShare(99, 1)], [
    { label: ">99%", cells: 99 }, { label: ">99%", cells: 99 }, { label: "100%", cells: 100 }, { label: "99%", cells: 99 },
  ]);
});

test("bots slide keeps a single person in the grid when bots wrote almost everything", () => {
  const bots = Array.from({ length: 199 }, () => "linear");
  const html = slides(story({ prs: [pr({ comments: by(...bots, "alice") })] })).bots.html();
  const waffle = html.match(/<div class="waffle" style="[^"]*">([\s\S]*?)<\/div>/)[1];
  assert.deepEqual({ big: text(html.match(/<p class="h mega[^>]*>(.*?)<\/p>/)[1]), robots: waffle.split('fill="#FFD84D"/><rect x="7"').length - 1 }, { big: ">99%", robots: 99 });
});

test("bots slide says comments and reviews, names the noisiest bot, and draws a 10 by 10 grid", () => {
  const s = story({ prs: [pr({ comments: by("github-actions", "github-actions", "alice"), reviews: by("bob") })] });
  const slide = slides(s).bots, html = slide.html();
  const waffle = html.match(/<div class="waffle" style="([^"]*)">([\s\S]*?)<\/div>/);
  assert.deepEqual({
    share: slide.x(),
    top: text(html.match(/<div class="copy t">([\s\S]*?)<\/div>/)[1]),
    punch: punches(html),
    waffle: { style: waffle[1], robots: waffle[2].split('fill="#FFD84D"/><rect x="7"').length - 1, cells: waffle[2].split("<svg").length - 1 },
  }, {
    share: "50% of the comments and reviews on my PRs this year came from bots. My most engaged colleague is github-actions.",
    top: "Your PR reviewers 50% of the comments and reviews on your PRs came from bots. 2 from bots. 2 from people with a pulse.",
    punch: ["Noisiest bot: github-actions ×2"],
    waffle: { style: "grid-template-columns:repeat(10,1fr)", robots: 50, cells: 100 },
  });
});

test("bots slide shows <1% and a single robot for a sliver of bot comments", () => {
  const humans = Array.from({ length: 300 }, (_, i) => `person${i}`);
  const html = slides(story({ prs: [pr({ comments: by("linear", ...humans) })] })).bots.html();
  const waffle = html.match(/<div class="waffle" style="[^"]*">([\s\S]*?)<\/div>/)[1];
  assert.deepEqual({ big: text(html.match(/<p class="h mega[^>]*>(.*?)<\/p>/)[1]), robots: waffle.split('fill="#FFD84D"/><rect x="7"').length - 1 }, { big: "<1%", robots: 1 });
});

// ---------- agent copy and windows ----------

test("sincePhrase says this year when the source covers 1 Jan, and null when it starts after the year", () => {
  assert.deepEqual([sincePhrase("2026-05-20", 2026), sincePhrase("2026-01-01", 2026), sincePhrase("2025-11-02", 2026), sincePhrase(null, 2026), sincePhrase("2026-02-01", 2025), sincePhrase("2025-12-31", 2025)],
    ["since 20 May", "this year", "this year", "this year", null, "since 31 Dec"]);
});

test("agents slide prints the subagent window and when prompt logs begin", () => {
  const prs = [pr({ headRefName: "codex/a" }), pr({ body: "", createdAt: "2026-06-01T10:00:00Z" })];
  const presence = { byRepo: { "me/app": [Date.parse("2026-06-01T08:00:00Z")] }, since: Date.parse("2026-05-20T04:11:48Z") };
  const slide = slides(story({ prs, presence })).agents;
  assert.deepEqual({ share: slide.x(), body: paras(slide.html()) }, {
    share: "100% of my PRs in 2026 had an AI agent in the loop. Claude Code spawned 40 subagents since 4 Oct alone.",
    body: [
      "50% were signed by the agent. Another 50% were opened within 2 hours of you prompting one in the same repo. Logs start 20 May, so earlier PRs only count if signed.",
      "Claude Code spawned 40 subagents since 4 Oct. Each dot is one.",
    ],
  });
});

test("agents slide names every harness that spawned subagents, says subagent for one, and leaves the line out for none", () => {
  const lines = (sub) => { const sl = slides(story({ cl: local({ subagents: sub }) })).agents; return [sl.x(), ...paras(sl.html())]; };
  assert.deepEqual([
    lines({ n: 1, by: ["Codex"], since: "this year" }),
    lines({ n: 700, by: ["Codex", "Claude Code"], since: "since 4 Oct" }),
    lines({ n: 9, by: ["Codex", "OpenCode", "Claude Code"], since: "this year" }),
    lines(null),
  ], [
    ["0% of my PRs in 2026 had an AI agent in the loop. Codex spawned 1 subagent this year alone.", "None were signed by the agent.", "Codex spawned 1 subagent this year. Each dot is one."],
    ["0% of my PRs in 2026 had an AI agent in the loop. Codex and Claude Code spawned 700 subagents since 4 Oct alone.", "None were signed by the agent.", "Codex and Claude Code spawned 700 subagents since 4 Oct. Each dot is one."],
    ["0% of my PRs in 2026 had an AI agent in the loop. Your agents spawned 9 subagents this year alone.", "None were signed by the agent.", "Your agents spawned 9 subagents this year. Each dot is one."],
    ["0% of my PRs in 2026 had an AI agent in the loop.", "None were signed by the agent."],
  ]);
});

test("agents slide says each dot stands for a round number of subagents once there are more than 1,500", () => {
  const dots = (n) => paras(slides(story({ cl: local({ subagents: { n, by: ["Codex"], since: "this year" } }) })).agents.html())[1];
  assert.deepEqual([1500, 1501, 5000, 1000000].map(dots), [
    "Codex spawned 1,500 subagents this year. Each dot is one.",
    "Codex spawned 1,501 subagents this year. Each dot is 2.",
    "Codex spawned 5,000 subagents this year. Each dot is 5.",
    "Codex spawned 1,000,000 subagents this year. Each dot is 1,000.",
  ]);
});

test("agents slide's signed sentence is true with none, some and all signed, and with PRs no agent touched", () => {
  const presence = { byRepo: { "me/app": [Date.parse("2026-06-01T08:00:00Z")] }, since: Date.parse("2026-01-01T00:00:00Z") };
  const signed = pr({ headRefName: "codex/a" }), prompted = pr({ createdAt: "2026-06-01T10:00:00Z" }), plain = pr({ createdAt: "2026-02-01T10:00:00Z" });
  const line = (prs) => paras(slides(story({ prs, presence, cl: local({ subagents: null }) })).agents.html())[0];
  assert.deepEqual([[plain], [prompted, plain], [signed, plain], [signed, signed], [signed, prompted], [signed, prompted, plain]].map(line), [
    "None were signed by the agent.",
    "None were signed by the agent. 50% were opened within 2 hours of you prompting one in the same repo.",
    "50% were signed by the agent.",
    "All were signed by the agent.",
    "50% were signed by the agent. Another 50% were opened within 2 hours of you prompting one in the same repo.",
    "33% were signed by the agent. Another 33% were opened within 2 hours of you prompting one in the same repo.",
  ]);
});

test("agents slide prints a share of 99.5% or more as >99% unless it is every PR", () => {
  const line = (signed, inLoopOnly) => {
    const s = story({ cl: local({ subagents: null }) });
    s.totals.opened = 1000;
    Object.assign(s.agents, { prs: signed + inLoopOnly, signed, inLoopOnly, logsFrom: null });
    return paras(slides(s).agents.html())[0];
  };
  assert.deepEqual([line(994, 0), line(995, 0), line(999, 0), line(1000, 0), line(0, 999), line(5, 995), line(0, 1000)], [
    "99% were signed by the agent.",
    ">99% were signed by the agent.",
    ">99% were signed by the agent.",
    "All were signed by the agent.",
    "None were signed by the agent. >99% were opened within 2 hours of you prompting one in the same repo.",
    "1% were signed by the agent. Another >99% were opened within 2 hours of you prompting one in the same repo.",
    "None were signed by the agent. 100% were opened within 2 hours of you prompting one in the same repo.",
  ]);
});

test("agents slide states the presence window the page data carries", () => {
  const line = (windowHours) => {
    const s = story({ cl: local({ subagents: null }) });
    Object.assign(s.agents, { prs: 1, signed: 0, inLoopOnly: 1, windowHours, logsFrom: null });
    s.totals.opened = 2;
    return paras(slides(s).agents.html())[0];
  };
  assert.deepEqual([line(1), line(8)], [
    "None were signed by the agent. 50% were opened within 1 hour of you prompting one in the same repo.",
    "None were signed by the agent. 50% were opened within 8 hours of you prompting one in the same repo.",
  ]);
});

test("agents slide writes the < and > of a rounded share as HTML entities", () => {
  const shares = (signed, inLoopOnly) => {
    const s = story({ cl: local({ subagents: null }) });
    s.totals.opened = 1000;
    Object.assign(s.agents, { prs: signed + inLoopOnly, signed, inLoopOnly, logsFrom: null });
    return [...slides(s).agents.html().matchAll(/<b>([^<]*%)<\/b>/g)].map((m) => m[1]);
  };
  assert.deepEqual([shares(1, 999), shares(999, 1)], [["&lt;1%", "&gt;99%"], ["&gt;99%", "&lt;1%"]]);
});

// ---------- prompts ----------

const bubbles = (html) => all(html, /<div class="bub (me|ai)"[^>]*><span class="x">([\s\S]*?)<\/span>([\s\S]*?)<small>([\s\S]*?)<\/small><\/div>/g)
  .map(([who, n, t, note]) => [who, decode(t), decode(note), n]);
const promptCopy = (sl) => ({ share: sl.x(), kicker: text(sl.html().match(/<p class="k in">([\s\S]*?)<\/p>/)[1]), head: text(sl.html().match(/<p class="h lg[^>]*>([\s\S]*?)<\/p>/)[1]),
  body: paras(sl.html()), chat: text(sl.html().match(/<div class="chathead">([\s\S]*?)<\/div>/)[1]), input: text(sl.html().match(/<div class="chatin">([\s\S]*?)<\/div>/)[1]) });

test("prompts slide dates the history, and tells word counts apart from whole messages", () => {
  const slide = slides(story()).prompts, html = slide.html();
  assert.deepEqual({ ...promptCopy(slide), bubbles: bubbles(html) }, {
    share: 'Things I said to Claude Code since 20 May: "please" ×532, "yes" ×141, "thanks" ×7.',
    kicker: "You vs Claude Code", head: "Your favourite things to say to Claude Code.",
    body: ["900 prompts and 12 screenshots since 20 May."],
    chat: "✳ Claude Code A limited vocabulary.", input: "Reply to Claude Code... ↑",
    bubbles: [
      ["me", "please", "said 532 times", "×532"],
      ["me", "yes", "your most-sent message", "×141"],
      ["me", "thanks", "said 7 times", "×7"],
      ["me", "bro", "said 5 times", "×5"],
      ["me", "wtf", "said 2 times", "×2"],
      ["ai", "You're absolutely right!", "Claude Code, since 4 Oct", "×3"],
    ],
  });
});

test("prompts slide talks to the harnesses the prompts came from, and the phrase names the one it was counted in", () => {
  const prompts = (by) => ({ ...local().prompts, by, total: 1, images: 0, words: { ...NO_WORDS, please: 1 }, topRepeat: null, since: "this year" });
  const two = slides(story({ cl: local({ prompts: prompts(["Codex", "OpenCode"]), phrase: { text: "You're right.", n: 4, by: "Codex", since: "this year" } }) })).prompts;
  const many = slides(story({ cl: local({ prompts: prompts(["Codex", "OpenCode", "Pi"]), phrase: null }) })).prompts;
  assert.deepEqual([{ ...promptCopy(two), bubbles: bubbles(two.html()) }, { ...promptCopy(many), bubbles: bubbles(many.html()) }], [{
    share: 'Things I said to Codex and OpenCode this year: "please" ×1.',
    kicker: "You vs Codex and OpenCode", head: "Your favourite things to say to Codex and OpenCode.",
    body: ["1 prompt this year."], chat: ">_ Codex and OpenCode A limited vocabulary.", input: "Reply to Codex and OpenCode... ↑",
    bubbles: [["me", "please", "said once", "×1"], ["ai", "You're right.", "Codex, this year", "×4"]],
  }, {
    share: 'Things I said to your agents this year: "please" ×1.',
    kicker: "You vs your agents", head: "Your favourite things to say to your agents.",
    body: ["1 prompt this year."], chat: ">_ Your agents A limited vocabulary.", input: "Reply to your agents... ↑",
    bubbles: [["me", "please", "said once", "×1"]],
  }]);
});

test("summary please tile and share text carry the history start, and fall back to merge time without a please", () => {
  const tile = (html) => text(html.match(/<div class="tl pop" style="--d:7[^>]*>([\s\S]*?)<\/div>/)[1]);
  const please = (x) => x.match(/I said please[^.]*\./)?.[0] ?? null;
  const summary = (cl) => { const sl = slides(story({ cl })).summary; return [tile(sl.html()), please(sl.x())]; };
  const p = local().prompts;
  assert.deepEqual([
    summary(local()),
    summary(local({ prompts: { ...p, since: "this year", by: ["Codex"] } })),
    summary(local({ prompts: { ...p, words: { ...p.words, please: 1 }, since: "this year" } })),
    summary(local({ prompts: { ...p, words: { ...p.words, please: 0 } } })),
    summary(null),
  ], [
    ['×532 said "please" since 20 May', "I said please to Claude Code 532 times since 20 May."],
    ['×532 said "please" this year', "I said please to Codex 532 times."],
    ['×1 said "please" this year', "I said please to Claude Code once."],
    ["2 h median to merge", null],
    ["2 h median to merge", null],
  ]);
});

// ---------- skills ----------

test("buildSkillBoard keeps every skill, and summariseSkills counts publishers over all of them", () => {
  const calls = new Map(Array.from({ length: 30 }, (_, i) => [`zz-s${String(i).padStart(2, "0")}`, 30 - i]));
  calls.set("superpowers:brainstorming", 1);
  const board = buildSkillBoard(calls, new Map(), { login: "me", folders: [], home: "/nowhere" });
  const sum = summariseSkills(board);
  assert.deepEqual({ count: board.length, top: sum.top.map((s) => s.name), publishers: sum.publishers }, {
    count: 31,
    top: ["zz-s00", "zz-s01", "zz-s02", "zz-s03", "zz-s04", "zz-s05", "zz-s06"],
    publishers: [{ id: "you", owner: "me", mine: true, skills: 30, uses: 465 }, { id: "obra/superpowers", owner: "obra", mine: false, skills: 1, uses: 1 }],
  });
});

test("skills slide states the window, names the harnesses, pluralises chips and gives each chip its bar colour", () => {
  const obra = { id: "obra/superpowers", owner: "obra", mine: false };
  const skills = {
    top: [{ name: "zz-ship", uses: 12, publisher: you }, { name: "superpowers:brainstorming", uses: 1, publisher: obra }],
    publishers: [{ ...you, skills: 14, uses: 475 }, { ...obra, skills: 1, uses: 1 }], by: ["Claude Code"], since: "since 4 Oct",
  };
  const slide = slides(story({ cl: local({ skills }) })).skills, html = slide.html();
  const pi = slides(story({ cl: local({ skills: { ...skills, by: ["Pi", "Codex"], since: "this year" } }) })).skills;
  assert.deepEqual({
    share: slide.x(),
    caption: paras(html),
    piCaption: paras(pi.html()),
    bars: all(html, /<span class="sname">([^<]*)<\/span>[\s\S]*?<div class="crate" style="[^"]*background:([^;]+);/g),
    chips: all(html, /<span class="pub pop"[^>]*>(?:<img[^>]*>)?<i class="sw" style="background:([^"]+)"><\/i>([^<]*)<small>([^<]*)<\/small>/g),
  }, {
    share: "The skills that did my work since 4 Oct: zz-ship, superpowers:brainstorming (obra/superpowers).",
    caption: ["Ranked by uses since 4 Oct: Claude Code reaching for them, plus you asking for them by name."],
    piCaption: ["Ranked by uses this year: Pi and Codex reaching for them, plus you asking for them by name."],
    bars: [["zz-ship", "#11142A"], ["superpowers:brainstorming", "#2747FF"]],
    chips: [["#11142A", "yours", "14 skills · 475 uses"], ["#2747FF", "obra/superpowers", "1 skill · 1 use"]],
  });
});

// ---------- slop ----------

const cssRule = (sel) => TEMPLATE.match(new RegExp(`\\n${sel.replace(/[.*]/g, "\\$&")}\\{([^}]*)\\}`))[1];

test("slop meter paints the ramp across the track and reveals the fill with clip-path", () => {
  assert.deepEqual([cssRule(".meter i"), cssRule(".on .meter i")], [
    "display:block;height:100%;width:100%;background:linear-gradient(90deg,var(--mint),var(--butter),var(--orange),var(--red));clip-path:inset(0 100% 0 0);transition:clip-path 2s cubic-bezier(.2,.9,.2,1) .8s",
    "clip-path:inset(0 calc(100% - var(--w)) 0 0)",
  ]);
});

test("slopMeter derives zones from the thresholds and rates every tell", () => {
  const tells = [5, 4, 3, 2, 2, 2, 2].map((n, i) => ({ sym: `T${i}`, n }));
  assert.deepEqual(slopMeter(tells, 4000), {
    per1k: 5, verdict: "Suspicious", fill: 20,
    zones: [{ label: "human", from: 0, to: 12 }, { label: "suspicious", from: 12, to: 24 }, { label: "clanker", from: 24, to: 100 }],
  });
  const saved = { ...SLOP_THRESHOLDS };
  try {
    Object.assign(SLOP_THRESHOLDS, { suspicious: 5, clanker: 20 });
    assert.deepEqual(slopMeter(tells, 4000).zones, [{ label: "human", from: 0, to: 20 }, { label: "suspicious", from: 20, to: 80 }, { label: "clanker", from: 80, to: 100 }]);
  } finally { Object.assign(SLOP_THRESHOLDS, saved); }
});

test("slopMeter gives no verdict under 2,000 words", () => {
  assert.deepEqual([slopMeter([{ n: 1 }], 1999).verdict, slopMeter([{ n: 1 }], 2000).verdict], [null, "Human"]);
});

// Every tell once in one description, so the table shows all six and the rate counts each.
const tellBody = (pad) => `## Summary\n→ — 🤖 ✅ follow-up ${words(pad)}`;

test("slop slide marks zone edges at the thresholds and rates all tells, not just the six tiles", () => {
  const html = slides(story({ prs: [pr({ body: tellBody(2791) })] })).slop.html();
  assert.deepEqual({
    tiles: all(html, /<b>([^<]*)<\/b><span class="nm">/g).map(([s]) => s),
    ticks: all(html, /<b style="left:([^"]+)"><\/b>/g).map(([l]) => l),
    labels: all(html, /<span style="left:([^"]+)">([^<]*)<\/span>/g),
    punch: punches(html),
  }, {
    tiles: ["Em", "Ar", "Rb", "Ck", "Fu", "Sm"],
    ticks: ["12%", "24%"],
    labels: [["6%", "human"], ["18%", "suspicious"], ["62%", "clanker"]],
    punch: ["Verdict: Human. 2.1 tells per 1,000 words."],
  });
});

test("slop verdict prints the rate rounded down to one decimal, and the meter fills to the exact rate", () => {
  const verdict = (rate) => {
    const s = story({ prs: [pr({ body: tellBody(2791) })] });
    s.slop.meter = slopMeter([{ n: rate * 2 }], 2000);
    const html = slides(s).slop.html();
    return [punches(html)[0], all(html, /<i style="--w:([^"]*)">/g)[0][0]];
  };
  assert.deepEqual([1, 2.77, 2.99, 3, 5.99, 6, 12.34].map(verdict), [
    ["Verdict: Human. 1 tell per 1,000 words.", "6%"],
    ["Verdict: Human. 2.7 tells per 1,000 words.", "11.08%"],
    ["Verdict: Human. 2.9 tells per 1,000 words.", "11.96%"],
    ["Verdict: Suspicious. 3 tells per 1,000 words.", "12%"],
    ["Verdict: Suspicious. 5.9 tells per 1,000 words.", "23.96%"],
    ["Verdict: Clanker. 6 tells per 1,000 words.", "24%"],
    ["Verdict: Clanker. 12.3 tells per 1,000 words.", "49.36%"],
  ]);
});

test("the printed slop rate is on the same side of each cut-off as the verdict, one float step below it", () => {
  const below = (x) => { const f = new Float64Array([x]); new BigInt64Array(f.buffer)[0] -= 1n; return f[0]; };
  const verdict = (rate) => {
    const s = story({ prs: [pr({ body: tellBody(2791) })] });
    s.slop.meter = slopMeter([{ n: rate * 2 }], 2000);
    return [s.slop.meter.per1k === rate, punches(slides(s).slop.html())[0]];
  };
  assert.deepEqual([below(3), 3, below(6), 6].map(verdict), [
    [true, "Verdict: Human. 2.9 tells per 1,000 words."],
    [true, "Verdict: Suspicious. 3 tells per 1,000 words."],
    [true, "Verdict: Suspicious. 5.9 tells per 1,000 words."],
    [true, "Verdict: Clanker. 6 tells per 1,000 words."],
  ]);
});

test("slop slide shows tiles but no verdict when there is too little text", () => {
  const html = slides(story({ prs: [pr({ body: tellBody(100) })] })).slop.html();
  assert.deepEqual({ tiles: all(html, /<b>([^<]*)<\/b><span class="nm">/g).length, meter: html.includes('class="meter"'), punch: punches(html) },
    { tiles: 6, meter: false, punch: ["Too few words for a verdict. Suspiciously concise."] });
});
