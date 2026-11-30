// Roast mode: the line table, how a line is picked, where each slide shows it, the closing slide, the toggle, and
// proof that with the toggle off a year of 20 or more PRs renders exactly as its recorded snapshot.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import vm, { runInNewContext } from "node:vm";
import { buildStory, redactPrivate } from "../src/stats.js";
import { SCENARIOS } from "../scripts/gallery/scenarios.mjs";
import { renderScenario } from "../scripts/gallery/render.mjs";
import { slideRows } from "../scripts/gallery/present.mjs";
import { readAgents } from "../src/agents.js";
import { tmpHome } from "./harness/fixtures/helpers.js";
import { makeClaudeHome } from "./harness/fixtures/claude.js";
import { makeCodexHome } from "./harness/fixtures/codex.js";
import { makeOpenCodeHome } from "./harness/fixtures/opencode.js";
import { makePiHome } from "./harness/fixtures/pi.js";
import { makeAmpHome } from "./harness/fixtures/amp.js";

const TEMPLATE = readFileSync(new URL("../src/story.html", import.meta.url), "utf8");
const PAGE_SCRIPT = TEMPLATE.split("<script>").find((s) => s.includes("/*__DATA__*/null")).split("</script>")[0];
// A hash of every slide with Roast off. To record it again, delete the file and run with ROAST_GOLDEN=write.
const FIXTURE = new URL("./fixtures/roast-off.json", import.meta.url);
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

// ---------- loaders ----------

// The script up to the player marker, as test/wiring.test.js does. Returns the page's own objects. ROAST_SLIDE is
// never in S here: the toggle lives in the player part.
function slides(D, { roast = false, hidePrivate = true } = {}) {
  const start = TEMPLATE.indexOf("<script>\nconst D = ") + "<script>".length;
  const src = TEMPLATE.slice(start, TEMPLATE.indexOf("// ---------- player ----------")).replace("/*__DATA__*/null", () => JSON.stringify(D));
  return runInNewContext(`${src}\nhidePrivate = ${hidePrivate}; typeof ROAST === "undefined" ? { S } : (roast = ${roast}, { S, ROAST, ROAST_SLIDE, pick, line, roastAt, roastRows })`, {});
}

// A do-nothing DOM that remembers what is set on it and which listeners are added (test/player.test.js).
function node() {
  const props = {}, byArg = new Map(), on = {};
  return new Proxy(function () {}, {
    get: (_, k) => {
      if (k === Symbol.toPrimitive) return () => "";
      if (k === "addEventListener") return (type, f) => (on[type] ||= []).push(f);
      if (k === "on") return on;
      if (k === "setAttribute") return (a, v) => (props["@" + a] = v);
      return k in props ? props[k] : (props[k] = node());
    },
    set: (_, k, v) => ((props[k] = v), true),
    apply: (_, __, [arg]) => { const key = String(arg); if (!byArg.has(key)) byArg.set(key, node()); return byArg.get(key); },
  });
}

// The whole page script on the fake DOM, not yet started. now is the page's clock, which only wait() moves.
function page(D, globals = {}) {
  const code = PAGE_SCRIPT.replace("/*__DATA__*/null", () => JSON.stringify(D)).replace("/*__ASSETS__*/{}", "{}") + ";globalThis.__eval = (s) => eval(s);";
  let now = 0;
  const win = node(), document = node();
  const ctx = {
    document, navigator: node(), addEventListener: win.addEventListener, requestAnimationFrame: () => {}, setTimeout: () => {}, open: () => {}, devicePixelRatio: 1,
    window: {}, htmlToImage: { toPng: () => new Promise(() => {}) }, performance: { now: () => now }, matchMedia: () => ({ matches: false }), ...globals,
  };
  vm.runInNewContext(code, ctx);
  const ev = ctx.__eval, el = (id) => document.getElementById(id);
  // The fake DOM hands back one node per tag, so the re-rendered slide is the one already in place.
  ev(`slidesEl.firstElementChild = document.createElement("section")`);
  const frame = () => ev("tick")(now);
  const on = (target, type, e) => (target.on[type] || []).forEach((f) => f({ target: node(), stopPropagation() {}, preventDefault() {}, clientX: 0, clientY: 0, ...e }));
  return {
    ev,
    start: () => ev("go")(0, "50%", "50%"),
    press: () => el("roast").onclick(),
    label: () => el("roast").textContent,
    shown: () => text(document.createElement("section").innerHTML),
    fire: (type, e) => on(el("player"), type, e),
    enter: (id, slideEl) => ev("S").find((s) => s.id === id).enter(slideEl),
    now: () => now,
    arrow: (key) => { on(win, "keydown", { key }); frame(); },
    // The second frame paints the slide an auto-advance moved to.
    wait: (ms) => { now += ms; frame(); frame(); },
  };
}

// A slide element whose querySelector hands back one fake node per selector, sized from sizes (test/audit-bc.test.js).
function fakeSlide(sizes, missing = []) {
  const nodes = {};
  const node = (sel) => {
    const [width, height] = sizes[sel] || [100, 100], calls = [], state = { fillStyle: "" };
    const g = new Proxy(state, { get: (o, k) => (k in o ? o[k] : (...args) => { calls.push([k, o.fillStyle, ...args]); }), set: (o, k, v) => ((o[k] = v), true) });
    return { calls, style: {}, innerHTML: "", textContent: "", clientWidth: width, clientHeight: height, getContext: () => g, getBoundingClientRect: () => ({ left: 0, top: 0, right: width, bottom: height, width, height }) };
  };
  return { querySelector: (sel) => (missing.includes(sel) ? null : (nodes[sel] ||= node(sel))), node: (sel) => nodes[sel] };
}

// ---------- helpers ----------

const pr = (over = {}) => ({
  title: "feat: add thing", body: "", url: "https://github.com/me/app/pull/1", createdAt: "2026-03-02T10:00:00Z", mergedAt: "2026-03-02T12:00:00Z", closedAt: null,
  state: "MERGED", additions: 10, deletions: 2, changedFiles: 1, headRefName: "feat/thing", repository: { nameWithOwner: "me/app", isPrivate: false },
  commits: { nodes: [] }, comments: { totalCount: 0, nodes: [] }, reviews: { totalCount: 0, nodes: [] }, ...over,
});
const story = (prs, { local = null, presence = null, year = 2026 } = {}) =>
  buildStory({ viewer: { login: "me", name: "Me" }, prs, local, presence, year, timeZone: "UTC", now: new Date("2026-11-27T00:00:00Z") });
const base = () => story([pr()]);
// Each key is a dotted path into the page data. The value replaces whatever is at that path. Nothing is merged.
const set = (o, path, v) => { const ks = path.split("."); let x = o; for (const k of ks.slice(0, -1)) x = x[k]; x[ks.at(-1)] = v; };
const withFields = (fields) => { const D = base(); for (const [k, v] of Object.entries(fields)) set(D, k, v); return D; };
const fired = (D, bucket) => { const { ROAST } = slides(D, { roast: true }); return Object.fromEntries(ROAST.filter((x) => x.bucket === bucket).map((x) => [x, x.when()]).filter(([, v]) => v).map(([x, v]) => [x.id, x.text(v)])); };
const hoursAt = (o) => { const h = Array(24).fill(0); for (const [k, v] of Object.entries(o)) h[k] = v; return h; };
const NO = { bro: 0, wtf: 0, please: 0, thanks: 0, swears: 0, continue: 0 };
// Agent logs with every block empty. Each helper below fills one block and dates it, or the page ignores it.
const L0 = { main: "Codex", used: ["Codex"], sessions: 1, prompts: null, phrase: null, subagents: null, skills: null, tokens: null };
const P = (words, topRepeats = []) => ({ ...L0, prompts: { total: 99, images: 0, words: { ...NO, ...words }, topRepeats, by: ["Codex"], since: "this year" } });
const PH = (text, n) => ({ ...L0, phrase: { text, n, by: "Codex", since: "this year" } });
const SUB = (n) => ({ ...L0, subagents: { n, by: ["Codex"], since: "this year" } });
const TK = (o) => ({ ...L0, tokens: { total: 100000, input: 0, output: 5000, cacheRead: 0, cacheWrite: 0, unsplit: 0, by: ["Codex"], since: "this year", starts: [], line: "x", tail: "y", ...o } });
const SK = (uses) => ({ ...L0, skills: { top: uses.map((u, i) => ({ name: `s${i}`, uses: u, publisher: { id: "you", owner: "me", mine: true } })), publishers: [], by: ["Codex"], since: "this year" } });
// Speed fields always travel together: the median is the fastest merge's hours.
const sp = (merged, fast, slow) => ({ "totals.merged": merged, "speed.medianHours": fast && fast.hours, "speed.fastestSeconds": fast && fast.seconds,
  "speed.fastest": fast && { hours: fast.hours, reviewedBy: fast.by }, "speed.slowest": slow && { hours: slow.hours, reviewedBy: slow.by } });
const big = (additions, deletions, reviewedBy) => ({ title: "x", additions, deletions, deletionShare: 0, files: 3, filtered: false, reviewedBy, repo: { name: "me/app", private: false }, url: null });
// The graveyard reads two fields for "closed unmerged", so both are always set.
const grave = (opened, merged, open, closed, reverts) => ({ "totals.opened": opened, "totals.merged": merged, "totals.open": open, "totals.closedUnmerged": closed, "graveyard.closed": closed, "graveyard.reverts": reverts });
const quiet = { "totals.opened": 30, "totals.repos": 2, "totals.unreviewedMerged": 1, "clock.hours": hoursAt({ 3: 1, 14: 1 }), "clock.weekend": 1, "slop.descWords": 0,
  "bots.comments": 0, "bots.humanComments": 0, "bots.top": [], biggest: big(500, 5, "person"), ...grave(30, 30, 0, 1, 0), ...sp(30, { hours: 2, seconds: 7200, by: "person" }, { hours: 3, by: "person" }) };

// ---------- the nine roast-off stories, all of 20 or more PRs ----------

const day = (i) => `2026-0${1 + (i % 9)}-${String(2 + (i % 26)).padStart(2, "0")}`;
const at = (i, h = 10, addH = 2) => { const c = `${day(i)}T${String(h).padStart(2, "0")}:00:00Z`; return { createdAt: c, mergedAt: new Date(Date.parse(c) + addH * 3600000).toISOString() }; };
const many = (k, f = () => ({})) => Array.from({ length: k }, (_, i) => pr(f(i)));
const by = (...logins) => ({ totalCount: logins.length, nodes: logins.map((login) => ({ author: { login }, state: "APPROVED" })) });
const open = { mergedAt: null, state: "OPEN" }, closed = { mergedAt: null, state: "CLOSED" }, secret = { nameWithOwner: "acme/secret", isPrivate: true };
const slop = (i) => `Change ${i} is comprehensive \u2014 it adds the thing \u2705 and a follow-up. ${Array(120).fill("word").join(" ")}`;
const you = { id: "you", owner: "me", mine: true }, matt = { id: "mattpocock/skills", owner: "mattpocock", mine: false };
const fullLocal = { main: "Claude Code", used: ["Claude Code"], sessions: 40,
  prompts: { total: 300, images: 4, words: { bro: 3, wtf: 1, please: 12, thanks: 0, swears: 2, continue: 5 }, topRepeats: [{ text: "yes", count: 40 }], by: ["Claude Code"], since: "this year" },
  phrase: { text: "You're absolutely right!", n: 9, by: "Claude Code", since: "since 4 Oct" },
  subagents: { n: 12, by: ["Claude Code"], since: "since 4 Oct" },
  skills: { top: [{ name: "ship-it", uses: 9, publisher: you }, { name: "tdd", uses: 4, publisher: matt }], publishers: [{ ...you, skills: 1, uses: 9 }, { ...matt, skills: 1, uses: 4 }], by: ["Claude Code"], since: "since 4 Oct" },
  tokens: { total: 5000000, input: 100000, output: 40000, cacheRead: 4700000, cacheWrite: 160000, unsplit: 0, by: ["Claude Code"], since: "since 4 Oct", starts: [{ name: "Claude Code", since: "since 4 Oct" }], line: "Read out at one token a second, that takes 57 full days.", tail: "No sleeping." } };
// The full story's PRs, with review and comment authors made by by().
const fullPrs = (by) => [
  ...many(6, (i) => ({ ...at(i), headRefName: "codex/x", body: slop(i), comments: by("coderabbitai[bot]", "alice"), reviews: by("alice") })),
  ...many(8, (i) => ({ ...at(i + 6, 15, 30), body: slop(i + 6), comments: by("coderabbitai[bot]", "coderabbitai[bot]") })),
  ...many(5, (i) => ({ ...at(i + 14, 22, 1), repository: secret, body: slop(i + 14), reviews: by("alice") })),
  pr({ ...at(20), repository: secret, title: "feat: the big one", reviews: by("alice"), filesComplete: true, additions: 500, deletions: 10, changedFiles: 2,
    files: [{ path: "src/a.ts", additions: 400, deletions: 10 }, { path: "pnpm-lock.yaml", additions: 100, deletions: 0 }] }),
  pr({ ...at(21), ...closed, title: "Revert \"feat: add thing\"" }), pr({ ...at(22), ...closed }), pr({ ...at(23), ...open }), pr({ ...at(24), ...open }),
];
// Authors as a fresh fetch types them: a [bot] login is a Bot, any other a User.
const typedBy = (...logins) => ({ totalCount: logins.length, nodes: logins.map((login) => ({ author: { __typename: /\[bot\]$/.test(login) ? "Bot" : "User", login }, state: "APPROVED" })) });
const STORIES = {
  // every slide; agents under 100%; a Clanker verdict; bots and people; a private repo holding the biggest PR, which leaves a lockfile out; a revert
  full: () => story(fullPrs(by), { local: fullLocal }),
  // every PR signed, so no agents pill; no logs; no tells; no bots; one public repo; biggest unreviewed with 200 files; nothing closed
  allAgent: () => story(many(20, (i) => ({ ...at(i), headRefName: "codex/x", additions: 10 + i, changedFiles: i === 19 ? 200 : 1 }))),
  // no agent; a tell but too few words for a verdict; only bots comment; biggest read by a bot only; 10 repos; 3 closed, no revert
  byHand: () => story([
    ...many(17, (i) => ({ ...at(i, 9, 5), repository: { nameWithOwner: `me/r${i % 9}`, isPrivate: false }, body: i ? "" : "one \u2014 dash", comments: by("vercel[bot]") })),
    pr({ ...at(17), additions: 900, reviews: by("coderabbitai[bot]") }), ...many(3, (i) => ({ ...at(18 + i), ...closed })),
  ]),
  // one merge, slow, reviewed by a person: the speed slide has no pill
  oneMergeSlow: () => story([pr({ createdAt: "2026-02-01T10:00:00Z", mergedAt: "2026-04-01T10:00:00Z", reviews: by("alice") }), ...many(19, (i) => ({ ...at(i), ...open }))]),
  // one merge in 30 minutes, reviewed by a person: the speed pill reads "LGTM speedrun."
  oneMergeFast: () => story([pr({ createdAt: "2026-02-01T10:00:00Z", mergedAt: "2026-02-01T10:30:00Z", reviews: by("alice") }), ...many(19, (i) => ({ ...at(i), ...closed }))]),
  // nothing merged: no speed, no biggest, no skyline
  noMerge: () => story([...many(12, (i) => ({ ...at(i), ...open })), ...many(8, (i) => ({ ...at(i + 12), ...closed }))]),
  // one private repo only: the repos sub line holds just the hidden-names note
  privateOnly: () => story(many(20, (i) => ({ ...at(i), repository: secret, reviews: i % 2 ? by("alice") : by() }))),
  // a past year
  pastYear: () => story(many(20, (i) => ({ createdAt: at(i).createdAt.replace("2026", "2025"), mergedAt: at(i).mergedAt.replace("2026", "2025") })), { year: 2025 }),
  // logs start mid-year; the chat slide is the agent's line alone; one subagent; tokens with no split from two agents with different start days
  agentOnly: () => story(many(20, (i) => ({ ...at(i) })), { presence: { byRepo: { "me/app": [Date.parse("2026-05-20T08:00:00Z")] }, since: Date.parse("2026-05-20T08:00:00Z") }, local: {
    main: "Codex", used: ["Codex", "Pi"], sessions: 9, skills: null,
    prompts: { total: 50, images: 0, words: { bro: 0, wtf: 0, please: 0, thanks: 0, swears: 0, continue: 0 }, topRepeats: [], by: ["Codex", "Pi"], since: "since 20 May" },
    phrase: { text: "You're right.", n: 4, by: "Codex", since: "since 20 May" }, subagents: { n: 1, by: ["Codex"], since: "since 20 May" },
    tokens: { total: 9000, input: 1000, output: 500, cacheRead: 2000, cacheWrite: 500, unsplit: 5000, by: ["Codex", "Pi"], since: "since 20 May",
      starts: [{ name: "Codex", since: "since 20 May" }, { name: "Pi", since: "since 1 Jul" }], line: "At one token a metre, that is 22 laps of a running track.", tail: "A light jog." } } }),
};
// Each mode is the page data and whether Private starts hidden.
const MODES = {
  redacted: (s) => [{ ...redactPrivate(s), redacted: true }, true],
  hidden: (s) => [s, true],
  shown: (s) => [s, false],
};
const modeData = (name, mode) => { const [D, hidePrivate] = MODES[mode](STORIES[name]()); D.viewer.avatar = null; return [D, hidePrivate]; };
const hashes = (S) => Object.fromEntries(S.map((s) => [s.id, [sha(s.html()), sha(s.x())]]));
const onLoad = () => Object.fromEntries(Object.keys(STORIES).map((name) => [name, Object.fromEntries(Object.keys(MODES).map((mode) => {
  const [D, hidePrivate] = modeData(name, mode);
  return [mode, hashes(slides(D, { hidePrivate }).S)];
}))]));

// ---------- 7: roast off is byte-identical ----------

test("roast off: every slide of nine 20-PR stories renders as recorded, in all three privacy modes", () => {
  const got = onLoad();
  if (process.env.ROAST_GOLDEN === "write") {
    assert.deepEqual(existsSync(FIXTURE), false);
    writeFileSync(FIXTURE, JSON.stringify(got, null, 1) + "\n");
  }
  assert.deepEqual(got, JSON.parse(readFileSync(FIXTURE, "utf8")));
});

test("the full story with typed review authors gains the reviewers slide after bots, with the same text in every privacy mode", () => {
  const typed = story(fullPrs(typedBy), { local: fullLocal });
  const look = ([D, hidePrivate]) => { const S = slides(D, { hidePrivate }).S, i = S.findIndex((x) => x.id === "collab"); return [S[i - 1]?.id, i >= 0 && text(S[i].html()), i >= 0 && S[i].x()]; };
  const want = ["bots", "Who reviewed you · 1 person The people who reviewed your PRs. alice 12 of your PRs 12 of your PRs got a human review, 6 of them with an AI agent in the loop. @me · PR Wrapped 2026 npx prwrapped",
    "My top reviewer this year: alice (12 PRs). Thank you."];
  assert.deepEqual(Object.values(MODES).map((m) => look(m(structuredClone(typed)))), [want, want, want]);
});

// ---------- the line table ----------

// Values from the page's own realm, made plain so deepEqual compares them by value.
const plain = (v) => JSON.parse(JSON.stringify(v));
// [id, slot, bucket, closing row (0 for none), small-year line, keeps its pill's fact]. r2 is row 2, or 0 when the
// agent logs start mid-year.
const TABLE = (r2) => [
  ["intro.short", "intro.sub", "intro", 0, true, false],
  ["volume.rate", "opened.rate", "volume", 1, true, false],
  ["volume.bar", "opened.os", "volume", 0, true, false],
  ["volume.one", "opened.pill", "volume", 1, false, false],
  ["volume.leak", "opened.pill", "volume", 1, false, false],
  ["volume.unmerged", "opened.pill", "volume", 1, false, false],
  ["share.sample", "agents.pill", "share", 0, true, false],
  ["share.all", "agents.pill", "share", 2, false, false],
  ["share.loop", "agents.pill", "share", r2, false, false],
  ["share.none", "agents.pill", "share", 0, false, false],
  ["share.rumour", "agents.pill", "share", r2, false, false],
  ["signed.more", "agents.pill", "signed", 2, false, false],
  ["signed.none", "agents.pill", "signed", r2, false, false],
  ["signed.all", "agents.pill", "signed", 2, false, false],
  ["manners.please", "prompts.head", "manners", 2, false, false],
  ["manners.swears", "prompts.head", "manners", 2, false, false],
  ["manners.bro", "prompts.head", "manners", 2, false, false],
  ["manners.go", "prompts.head", "manners", 2, false, false],
  ["repeat.reflex", "prompts.head", "repeat", 2, false, false],
  ["repeat.hotkey", "prompts.head", "repeat", 2, false, false],
  ["phrase.right", "prompts.head", "phrase", 2, false, false],
  ["phrase.great", "prompts.head", "phrase", 2, false, false],
  ["phrase.catch", "prompts.head", "phrase", 2, false, false],
  ["subagents.chart", "agents.pill", "subagents", 2, false, false],
  ["subagents.many", "agents.pill", "subagents", 2, false, false],
  ["subagents.one", "agents.pill", "subagents", 2, false, false],
  ["tokens.reread", "tokens.pill", "tokens", 0, false, false],
  ["tokens.listener", "tokens.pill", "tokens", 0, false, false],
  ["tokens.tiny", "tokens.pill", "tokens", 2, false, false],
  ["skills.one-of", "skills.pill", "skills", 2, false, false],
  ["skills.piano", "skills.pill", "skills", 2, false, false],
  ["slop.clanker", "slop.pill", "slop", 0, false, false],
  ["slop.suspicious", "slop.pill", "slop", 0, false, false],
  ["slop.human", "slop.pill", "slop", 0, false, true],
  ["slop.brief", "slop.pill", "slop", 4, false, false],
  ["bots.only", "bots.pill", "bots", 4, false, false],
  ["bots.more", "bots.pill", "bots", 0, false, false],
  ["bots.one", "bots.pill", "bots", 0, false, false],
  ["collab.loop", "collab.sub", "collab", 0, false, false],
  ["speed.sweep", "speed.sub", "speed", 3, true, false],
  ["speed.range", "speed.pill", "speed", 3, false, false],
  ["speed.slow", "speed.pill", "speed", 3, false, false],
  ["speed.reflex", "speed.pill", "speed", 3, false, true],
  ["reviews.all", "biggest.pill", "reviews", 4, false, true],
  ["reviews.none", "speed.pill", "reviews", 4, false, false],
  ["reviews.some", "speed.pill", "reviews", 4, false, false],
  ["reviews.bot", "speed.pill", "reviews", 0, false, false],
  ["biggest.only", "biggest.kicker", "biggest", 3, true, false],
  ["biggest.scroll", null, "biggest", 3, false, false],
  ["biggest.bold", "biggest.pill", "biggest", 3, false, true],
  ["biggest.small", "biggest.kicker", "biggest", 0, false, false],
  ["clock.ray", "clock.pill", "clock", 3, true, false],
  ["clock.night", "clock.pill", "clock", 3, false, false],
  ["clock.late", "clock.pill", "clock", 3, false, false],
  ["clock.day", "clock.pill", "clock", 3, false, false],
  ["clock.evening", "clock.pill", "clock", 3, false, false],
  ["clock.early", "clock.pill", "clock", 3, false, false],
  ["week.none", "clock.pill", "week", 3, false, false],
  ["week.some", "clock.pill", "week", 3, false, false],
  ["repos.tour", "repos.sub", "repos", 4, false, false],
  ["repos.one", "repos.sub", "repos", 4, true, false],
  ["repos.many", "repos.sub", "repos", 4, false, false],
  ["grave.suspense", "graveyard.pill", "grave", 3, true, false],
  ["grave.open", "graveyard.pill", "grave", 3, false, false],
  ["grave.hiring", null, "grave", 3, false, false],
  ["grave.reverts", "graveyard.pill", "grave", 3, false, false],
  ["grave.closed", "graveyard.pill", "grave", 3, false, false],
  ["summary.bar", "summary.sky", "summary", 0, true, false],
  ["persona.fix", "persona.rline", "persona", 0, false, false],
  ["persona.feat", "persona.rline", "persona", 0, false, false],
  ["persona.refactor", "persona.rline", "persona", 0, false, false],
  ["persona.test", "persona.rline", "persona", 0, false, false],
  ["persona.docs", "persona.rline", "persona", 0, false, false],
  ["persona.chore", "persona.rline", "persona", 0, false, false],
  ["persona.revert", "persona.rline", "persona", 0, false, false],
  ["persona.other", "persona.rline", "persona", 0, false, false],
  ["persona.balanced", "persona.rline", "persona", 0, false, false],
  ["rarity.5", "persona.rline", "rarity", 0, false, false],
  ["rarity.1", "persona.rline", "rarity", 0, false, false],
  ["rarity.3", "persona.rline", "rarity", 0, false, false],
  ["rarity.4", "persona.rline", "rarity", 0, false, false],
  ["rarity.2", "persona.rline", "rarity", 0, false, false],
];

test("1: the line table, with three agent lines off the closing slide when the logs start mid-year", () => {
  const cols = (D) => plain(slides(D, { roast: true }).ROAST.map((x) => [x.id, x.at ?? null, x.bucket, x.row ?? 0, !!x.c, !!x.keeps]));
  assert.deepEqual([cols(base()), cols(withFields({ "agents.logsFrom": "20 May" }))], [TABLE(2), TABLE(0)]);
});

// The largest values each line can be handed, and the exact copy it prints for them.
const EXTREME = {
  "intro.short": {},
  "volume.rate": {k: 52},
  "volume.bar": {},
  "volume.one": {},
  "volume.leak": {n: 383.1},
  "volume.unmerged": {n: 99999},
  "share.sample": {pct: 100, n: 5},
  "share.all": {},
  "share.loop": {pct: 99},
  "share.none": {},
  "share.rumour": {pct: 24},
  "signed.more": {s: 99999, l: 99999},
  "signed.none": {l: 99999, w: 24},
  "signed.all": {n: 99999},
  "manners.please": {n: 999999},
  "manners.swears": {s: 999999, p: 999998},
  "manners.bro": {n: 999999},
  "manners.go": {n: 99999},
  "repeat.reflex": {text: "yes yes yeah", n: 999999},
  "repeat.hotkey": {n: 999999},
  "phrase.right": {n: 99999, by: "Claude Code"},
  "phrase.great": {n: 99999},
  "phrase.catch": {n: 999999},
  "subagents.chart": {n: 9999999},
  "subagents.many": {n: 49},
  "subagents.one": {},
  "tokens.reread": {pct: 100},
  "tokens.listener": {},
  "tokens.tiny": {n: 42194},
  "skills.one-of": {pct: 99},
  "skills.piano": {n: 999999},
  "slop.clanker": {},
  "slop.suspicious": {},
  "slop.human": {rate: "2.9"},
  "slop.brief": {k: 19},
  "bots.only": {b: 999999},
  "bots.more": {b: 999999, h: 999998},
  "bots.one": {n: 9999999},
  "collab.loop": {},
  "speed.sweep": {d: "365 days"},
  "speed.range": {f: "<1 min", s: "365 days"},
  "speed.slow": {d: "365 days"},
  "speed.reflex": {s: 59},
  "reviews.all": {n: 99999},
  "reviews.none": {n: 99999},
  "reviews.some": {u: 99998},
  "reviews.bot": {d: "365 days"},
  "biggest.only": {},
  "biggest.scroll": {n: 9999999},
  "biggest.bold": {n: 9999999},
  "biggest.small": {n: 49},
  "clock.ray": {},
  "clock.night": {n: 99999},
  "clock.late": {label: "11pm"},
  "clock.day": {label: "12pm"},
  "clock.evening": {label: "9pm"},
  "clock.early": {n: 99999},
  "week.none": {},
  "week.some": {n: 99998},
  "repos.tour": {r: 9999, n: 19998},
  "repos.one": {},
  "repos.many": {r: 99999},
  "grave.suspense": {c: 18, o: 18},
  "grave.open": {n: 99999},
  "grave.hiring": {},
  "grave.reverts": {n: 99999},
  "grave.closed": {n: 99999},
  "summary.bar": {},
  "persona.fix": { p: 100 },
  "persona.feat": { p: 100 },
  "persona.refactor": { p: 100 },
  "persona.test": { p: 100 },
  "persona.docs": { p: 100 },
  "persona.chore": { p: 100 },
  "persona.revert": { p: 100 },
  "persona.other": {},
  "persona.balanced": {},
  "rarity.5": {},
  "rarity.1": {},
  "rarity.3": {},
  "rarity.4": {},
  "rarity.2": {},
};
const AT_EXTREME = {
  "intro.short": "This will not take long.",
  "volume.rate": "About one PR every 52 weeks. No rush.",
  "volume.bar": "PR opened. The chart below has one bar.",
  "volume.one": "1 PR. The rest of the year is off the record.",
  "volume.leak": "383.1 PRs a working day. Not a pace, a leak.",
  "volume.unmerged": "Opened 99,999, merged 0. Main was never in danger.",
  "share.sample": "100% of 5. A small sample, loudly reported.",
  "share.all": "100%. Not one PR left the house unaccompanied.",
  "share.loop": "99% agent in the loop. You were the loop.",
  "share.none": "No agent detected. Either by hand or very tidy.",
  "share.rumour": "24% agent in the loop. Mostly a rumour.",
  "signed.more": "99,999 PRs signed. An agent sat in on 99,999 more.",
  "signed.none": "99,999 PRs within 24 hours of a prompt, none signed. Hm.",
  "signed.all": "Signed by an agent, all 99,999. You are the co-author now.",
  "manners.please": "999,999 pleases, 0 thank yous. Transactional.",
  "manners.swears": "More swears than pleases, 999,999 to 999,998. Noted.",
  "manners.bro": "999,999 bros. To software.",
  "manners.go": "99,999 prompts only said keep going. Management, basically.",
  "repeat.reflex": "\"yes yes yeah\" x999,999. Less a prompt, more a reflex.",
  "repeat.hotkey": "Same message, 999,999 times. A hotkey was an option.",
  "phrase.right": "Right 99,999 times, says Claude Code. Not a neutral source.",
  "phrase.great": "99,999 great questions, according to the thing you asked.",
  "phrase.catch": "Good catch x999,999. Someone had dropped something.",
  "subagents.chart": "9,999,999 subagents spawned. No org chart was found.",
  "subagents.many": "49 subagents spawned. Delegation, delegated.",
  "subagents.one": "1 subagent. A brief experiment in management.",
  "tokens.reread": "100% was the model re-reading the conversation. Again.",
  "tokens.listener": "Under 1% of it was written by the model. A listener.",
  "tokens.tiny": "42,194 tokens. A rounding error with its own slide.",
  "skills.one-of": "99% of skill uses went to one skill. The rest are decor.",
  "skills.piano": "One skill, used 999,999 times. A one-key piano.",
  "slop.clanker": "Verdict: Clanker. Blink twice if you wrote these.",
  "slop.suspicious": "Verdict: Suspicious. The jury asked for a writing sample.",
  "slop.human": "2.9 tells per 1,000 words. Disappointingly human.",
  "slop.brief": "About 19 words per PR. Brevity, weaponised.",
  "bots.only": "999,999 comments and reviews, all from bots. A quiet office.",
  "bots.more": "Comments: bots 999,999, people 999,998. They are organised.",
  "bots.one": "One bot left 9,999,999 comments. It has more to say.",
  "collab.loop": "Agents were in the loop on most. A human still looked.",
  "speed.sweep": "Median, fastest and slowest: 365 days. A clean sweep.",
  "speed.range": "Fastest <1 min. Slowest 365 days. Same account, apparently.",
  "speed.slow": "Slowest merge: 365 days. Carbon dating was considered.",
  "speed.reflex": "Fastest merge: 59s. That is a reflex, not a review.",
  "reviews.all": "A human reviewed all 99,999 merges. They know what you did.",
  "reviews.none": "99,999 merges without a human review. Self-certified.",
  "reviews.some": "99,998 merges had no human review. The honour system.",
  "reviews.bot": "Slowest PR: 365 days, and only a bot reviewed it.",
  "biggest.only": "Your biggest PR is also your smallest.",
  "biggest.scroll": "+9,999,999 lines in one PR. Scroll at your own risk.",
  "biggest.bold": "+9,999,999 lines, no review. Bold is one word for it.",
  "biggest.small": "Biggest PR: +49 lines. \"Biggest\" is doing some work.",
  "clock.ray": "One PR, one ray. The clock is mostly decorative.",
  "clock.night": "99,999 PRs opened between midnight and 5am. We did not ask.",
  "clock.late": "Busiest at 11pm. Tomorrow's problem, opened today.",
  "clock.day": "Peak hour: 12pm. Suspiciously well adjusted.",
  "clock.evening": "Busiest at 9pm. The working day ended. You did not.",
  "clock.early": "PRs before 9am: 99,999. Morning people are a known issue.",
  "week.none": "0 weekend PRs. Boundaries, or no wifi.",
  "week.some": "99,998 PRs opened on weekends. Rest was scheduled for later.",
  "repos.tour": "9,999 repos, 19,998 PRs. You did not unpack.",
  "repos.one": "1 repo. The treemap is a rectangle. We are sorry.",
  "repos.many": "99,999 repos. Commitment is a spectrum.",
  "grave.suspense": "18 closed, 18 open. The suspense continues.",
  "grave.open": "99,999 PRs are still open. They can hear you.",
  "grave.hiring": "0 PRs closed unmerged. The graveyard is hiring.",
  "grave.reverts": "You opened 99,999 reverts. Regret, version controlled.",
  "grave.closed": "99,999 PRs closed unmerged. No flowers were sent.",
  "summary.bar": "One bar. It is a very good bar.",
  "persona.fix": "100% fixes. The bugs keep finding you.",
  "persona.feat": "100% features, 0% docs. Good luck, everyone.",
  "persona.refactor": "100% refactors. Same behaviour, new furniture.",
  "persona.test": "100% tests. You trust nothing. Fair.",
  "persona.docs": "100% docs. Somebody read them. Probably.",
  "persona.chore": "100% chores. Somebody has to, and it was you.",
  "persona.revert": "100% reverts. Undo is a workflow now.",
  "persona.other": "None of your titles fit a category. The regex resigned.",
  "persona.balanced": "A little of everything. Commitment issues, in code form.",
  "rarity.5": "Secret Rare. Earned by habits nobody should copy.",
  "rarity.1": "Standard Issue. The card stock is nice, though.",
  "rarity.3": "Rare. A one-star card, in the good sense.",
  "rarity.4": "Holo. Do not leave it in direct sunlight.",
  "rarity.2": "Uncommon. Which is the polite word for it.",
};

test("2: every line at an extreme value is the approved copy, and none is over 60 characters", () => {
  const { ROAST } = slides(base());
  const got = Object.fromEntries(ROAST.map((x) => [x.id, x.text(EXTREME[x.id])]));
  assert.deepEqual([got, Object.keys(got).filter((id) => got[id].length > 60)], [AT_EXTREME, []]);
});

test("3: no condition throws on thin data, with no logs, empty logs or prompts only", () => {
  const thin = (local) => { const { ROAST, roastRows } = slides(story([pr()], { local }), { roast: true }); return plain([ROAST.filter((x) => x.when()).map((x) => x.id), roastRows()]); };
  const want = [["intro.short", "volume.bar", "volume.one", "share.none", "speed.sweep", "biggest.only", "biggest.small", "clock.ray", "repos.one", "summary.bar", "persona.feat", "rarity.1"],
    ["1 PR. The rest of the year is off the record.", "Median, fastest and slowest: 2 h. A clean sweep.", "1 repo. The treemap is a rectangle. We are sorry."]];
  assert.deepEqual([thin(null), thin(L0), thin(P({ please: 3 }))], [want, want, want]);
});

// [bucket, fields set on the one-PR base story, every line of that bucket that holds and what it prints]
const CASES = [
  ["intro", { "totals.opened": 19 }, { "intro.short": "This will not take long." }],
  ["intro", { "totals.opened": 20 }, {}],
  ["volume", { "totals.opened": 15, "totals.merged": 15, "totals.workdays": 5, "totals.perWorkday": 3, "calendar.weeksSoFar": 1 }, { "volume.leak": "3 PRs a working day. Not a pace, a leak." }],
  ["volume", { "totals.opened": 14, "totals.merged": 14, "totals.workdays": 5, "totals.perWorkday": 2.8, "calendar.weeksSoFar": 1 }, {}],
  ["volume", { "totals.opened": 25, "totals.merged": 25, "totals.workdays": 0, "totals.perWorkday": 0, "calendar.weeksSoFar": 1 }, {}],
  ["volume", {}, { "volume.bar": "PR opened. The chart below has one bar.", "volume.one": "1 PR. The rest of the year is off the record." }],
  ["volume", { "totals.opened": 6, "totals.merged": 0, "calendar.weeksSoFar": 47 }, { "volume.rate": "About one PR every 7 weeks. No rush.", "volume.unmerged": "Opened 6, merged 0. Main was never in danger." }],
  ["volume", { "totals.opened": 6, "totals.merged": 3, "calendar.weeksSoFar": 12 }, { "volume.rate": "About one PR every 2 weeks. No rush." }],
  ["volume", { "totals.opened": 6, "totals.merged": 3, "calendar.weeksSoFar": 11 }, {}],
  ["volume", { "totals.opened": 20, "totals.merged": 0, "calendar.weeksSoFar": 47 }, { "volume.unmerged": "Opened 20, merged 0. Main was never in danger." }],
  ["share", { "totals.opened": 4, "agents.prs": 4, "agents.pct": 100 }, { "share.sample": "100% of 4. A small sample, loudly reported.", "share.all": "100%. Not one PR left the house unaccompanied." }],
  ["share", { "totals.opened": 200, "agents.prs": 199, "agents.pct": 100 }, {}],
  ["share", { "totals.opened": 30, "agents.prs": 15, "agents.pct": 50 }, { "share.loop": "50% agent in the loop. You were the loop." }],
  ["share", { "totals.opened": 30, "agents.prs": 14, "agents.pct": 49 }, {}],
  ["share", { "totals.opened": 30, "agents.prs": 7, "agents.pct": 24 }, { "share.rumour": "24% agent in the loop. Mostly a rumour." }],
  ["share", { "totals.opened": 30, "agents.prs": 7, "agents.pct": 25 }, {}],
  ["share", { "totals.opened": 30, "agents.prs": 0, "agents.pct": 0 }, { "share.none": "No agent detected. Either by hand or very tidy." }],
  ["share", { "totals.opened": 3, "agents.prs": 1, "agents.pct": 33 }, { "share.sample": "33% of 3. A small sample, loudly reported." }],
  ["share", { "totals.opened": 3, "agents.prs": 0, "agents.pct": 0 }, { "share.none": "No agent detected. Either by hand or very tidy." }],
  ["share", { "totals.opened": 6, "agents.prs": 3, "agents.pct": 50 }, { "share.loop": "50% agent in the loop. You were the loop." }],
  ["share", { "totals.opened": 30, "agents.prs": 0, "agents.pct": 0, "agents.local": L0 }, { "share.none": "No agent detected. Either by hand or very tidy." }],
  ["share", { "totals.opened": 30, "agents.prs": 0, "agents.pct": 0, "agents.local": SUB(5) }, {}],
  ["share", { "totals.opened": 30, "agents.prs": 0, "agents.pct": 0, "agents.logsFrom": "20 May" }, {}],
  ["signed", { "totals.opened": 30, "agents.signed": 2, "agents.inLoopOnly": 1 }, { "signed.more": "2 PRs signed. An agent sat in on 1 more." }],
  ["signed", { "totals.opened": 30, "agents.signed": 1, "agents.inLoopOnly": 1 }, {}],
  ["signed", { "totals.opened": 30, "agents.signed": 0, "agents.inLoopOnly": 2 }, { "signed.none": "2 PRs within 2 hours of a prompt, none signed. Hm." }],
  ["signed", { "totals.opened": 30, "agents.signed": 0, "agents.inLoopOnly": 1 }, {}],
  ["signed", { "totals.opened": 30, "agents.signed": 30, "agents.inLoopOnly": 0 }, { "signed.all": "Signed by an agent, all 30. You are the co-author now." }],
  ["signed", { "totals.opened": 30, "agents.signed": 0, "agents.inLoopOnly": 2, "agents.windowHours": 3 }, { "signed.none": "2 PRs within 3 hours of a prompt, none signed. Hm." }],
  ["signed", { "totals.opened": 30, "agents.signed": 0, "agents.inLoopOnly": 2, "agents.windowHours": 1 }, { "signed.none": "2 PRs within 1 hour of a prompt, none signed. Hm." }],
  ["manners", { "agents.local": P({ please: 10, swears: 11, bro: 2, continue: 2 }) }, { "manners.please": "10 pleases, 0 thank yous. Transactional.", "manners.swears": "More swears than pleases, 11 to 10. Noted.", "manners.bro": "2 bros. To software.", "manners.go": "2 prompts only said keep going. Management, basically." }],
  ["manners", { "agents.local": P({ please: 9, swears: 9, bro: 1, continue: 1 }) }, {}],
  ["manners", { "agents.local": P({ please: 10, thanks: 1, swears: 10 }) }, {}],
  ["manners", { "agents.local": L0 }, {}],
  ["repeat", { "agents.local": P({}, [{ text: "ok", count: 233 }]) }, { "repeat.reflex": "\"ok\" x233. Less a prompt, more a reflex.", "repeat.hotkey": "Same message, 233 times. A hotkey was an option." }],
  ["repeat", { "agents.local": P({}, [{ text: "yes yes yeah", count: 2 }]) }, { "repeat.reflex": "\"yes yes yeah\" x2. Less a prompt, more a reflex." }],
  ["repeat", { "agents.local": P({}, [{ text: "do it again ok", count: 20 }]) }, { "repeat.hotkey": "Same message, 20 times. A hotkey was an option." }],
  ["repeat", { "agents.local": P({}, [{ text: "do it again ok", count: 19 }]) }, {}],
  ["repeat", { "agents.local": P({}, [{ text: "do it again ok", count: 19 }, { text: "ok", count: 10 }]) }, {}],
  ["repeat", { "agents.local": P({}) }, {}],
  ["phrase", { "agents.local": PH("You're absolutely right!", 2) }, { "phrase.right": "Right 2 times, says Codex. Not a neutral source." }],
  ["phrase", { "agents.local": PH("You're right.", 2) }, { "phrase.right": "Right 2 times, says Codex. Not a neutral source." }],
  ["phrase", { "agents.local": PH("Great question!", 2) }, { "phrase.great": "2 great questions, according to the thing you asked." }],
  ["phrase", { "agents.local": PH("Good catch!", 2) }, { "phrase.catch": "Good catch x2. Someone had dropped something." }],
  ["phrase", { "agents.local": PH("You're right.", 1) }, {}],
  ["phrase", { "agents.local": PH("Great question!", 1) }, {}],
  ["phrase", { "agents.local": PH("Good catch!", 1) }, {}],
  ["phrase", { "agents.local": L0 }, {}],
  ["subagents", { "agents.local": SUB(1) }, { "subagents.one": "1 subagent. A brief experiment in management." }],
  ["subagents", { "agents.local": SUB(9) }, {}],
  ["subagents", { "agents.local": SUB(10) }, { "subagents.many": "10 subagents spawned. Delegation, delegated." }],
  ["subagents", { "agents.local": SUB(49) }, { "subagents.many": "49 subagents spawned. Delegation, delegated." }],
  ["subagents", { "agents.local": SUB(50) }, { "subagents.chart": "50 subagents spawned. No org chart was found.", "subagents.many": "50 subagents spawned. Delegation, delegated." }],
  ["subagents", { "agents.local": L0 }, {}],
  ["tokens", { "agents.local": TK({ cacheRead: 80000 }) }, { "tokens.reread": "80% was the model re-reading the conversation. Again." }],
  ["tokens", { "agents.local": TK({ cacheRead: 80000, unsplit: 1 }) }, {}],
  ["tokens", { "agents.local": TK({ cacheRead: 79999 }) }, {}],
  ["tokens", { "agents.local": TK({ output: 999 }) }, { "tokens.listener": "Under 1% of it was written by the model. A listener." }],
  ["tokens", { "agents.local": TK({ output: 1000 }) }, {}],
  ["tokens", { "agents.local": TK({ output: 999, unsplit: 1 }) }, {}],
  ["tokens", { "agents.local": TK({ total: 42194 }) }, { "tokens.tiny": "42,194 tokens. A rounding error with its own slide." }],
  ["tokens", { "agents.local": TK({ total: 42195 }) }, {}],
  ["tokens", { "agents.local": TK({ total: 2, output: 1 }) }, { "tokens.tiny": "2 tokens. A rounding error with its own slide." }],
  ["tokens", { "agents.local": TK({ total: 1, output: 1 }) }, {}],
  ["tokens", { "agents.local": L0 }, {}],
  ["skills", { "agents.local": SK([5, 5]) }, { "skills.one-of": "50% of skill uses went to one skill. The rest are decor." }],
  ["skills", { "agents.local": SK([4, 3, 3]) }, {}],
  ["skills", { "agents.local": SK([10, 2, 2, 2, 2, 2]) }, { "skills.one-of": "50% of skill uses went to one skill. The rest are decor." }],
  ["skills", { "agents.local": SK([50, 1, 1, 1, 1, 1, 1]) }, {}],
  ["skills", { "agents.local": SK([2]) }, { "skills.piano": "One skill, used 2 times. A one-key piano." }],
  ["skills", { "agents.local": SK([1]) }, {}],
  ["skills", { "agents.local": L0 }, {}],
  ["slop", { "slop.meter.verdict": "Clanker", "slop.meter.per1k": 12.3 }, { "slop.clanker": "Verdict: Clanker. Blink twice if you wrote these." }],
  ["slop", { "slop.meter.verdict": "Suspicious", "slop.meter.per1k": 4.7 }, { "slop.suspicious": "Verdict: Suspicious. The jury asked for a writing sample." }],
  ["slop", { "slop.meter.verdict": "Human", "slop.meter.per1k": 2.95 }, { "slop.human": "2.9 tells per 1,000 words. Disappointingly human." }],
  ["slop", { "slop.meter.verdict": "Human", "slop.meter.per1k": 1.05 }, {}],
  ["slop", { "slop.meter.verdict": "Human", "slop.meter.per1k": 0.04 }, {}],
  ["slop", { "slop.meter.verdict": null, "totals.opened": 10, "slop.descWords": 199 }, { "slop.brief": "About 19 words per PR. Brevity, weaponised." }],
  ["slop", { "slop.meter.verdict": null, "totals.opened": 10, "slop.descWords": 200 }, {}],
  ["slop", { "slop.meter.verdict": null, "totals.opened": 10, "slop.descWords": 20 }, { "slop.brief": "About 2 words per PR. Brevity, weaponised." }],
  ["slop", { "slop.meter.verdict": null, "totals.opened": 10, "slop.descWords": 19 }, {}],
  ["bots", { "bots.comments": 5, "bots.humanComments": 0, "bots.top": [{ login: "a custom bot", n: 5 }] }, { "bots.only": "5 comments and reviews, all from bots. A quiet office.", "bots.more": "Comments: bots 5, people 0. They are organised." }],
  ["bots", { "bots.comments": 5, "bots.humanComments": 4, "bots.top": [{ login: "a custom bot", n: 5 }] }, { "bots.more": "Comments: bots 5, people 4. They are organised." }],
  ["bots", { "bots.comments": 1, "bots.humanComments": 0, "bots.top": [{ login: "vercel", n: 1 }] }, { "bots.more": "Comments: bots 1, people 0. They are organised." }],
  ["bots", { "bots.comments": 25, "bots.humanComments": 30, "bots.top": [{ login: "coderabbitai", n: 20 }] }, { "bots.one": "One bot left 20 comments. It has more to say." }],
  ["bots", { "bots.comments": 25, "bots.humanComments": 30, "bots.top": [{ login: "coderabbitai", n: 19 }] }, {}],
  ["bots", { "bots.comments": 25, "bots.humanComments": 30, "bots.top": [{ login: "a custom bot", n: 20 }] }, {}],
  ["bots", { "bots.comments": 4, "bots.humanComments": 5, "bots.top": [{ login: "vercel", n: 4 }] }, {}],
  ["collab", { "collab.prs": 5, "collab.agentPrs": 3 }, { "collab.loop": "Agents were in the loop on most. A human still looked." }],
  ["collab", { "collab.prs": 4, "collab.agentPrs": 2 }, {}],
  ["collab", { "collab.prs": 5, "collab.agentPrs": 2 }, {}],
  ["collab", { collab: undefined }, {}],
  ["speed", sp(2, { hours: 0.17, seconds: 612, by: "person" }, { hours: 24, by: "person" }), { "speed.range": "Fastest 10 min. Slowest 24 h. Same account, apparently." }],
  ["speed", sp(2, { hours: 0.25, seconds: 900, by: "person" }, { hours: 24, by: "person" }), {}],
  ["speed", sp(2, { hours: 0.1, seconds: 360, by: "person" }, { hours: 23, by: "person" }), {}],
  ["speed", sp(1, { hours: 2, seconds: 7200, by: "person" }, { hours: 2, by: "person" }), { "speed.sweep": "Median, fastest and slowest: 2 h. A clean sweep." }],
  ["speed", sp(3, { hours: 8, seconds: 28800, by: "person" }, { hours: 720, by: "person" }), { "speed.slow": "Slowest merge: 30 days. Carbon dating was considered." }],
  ["speed", sp(3, { hours: 8, seconds: 28800, by: "person" }, { hours: 719, by: "person" }), {}],
  ["speed", sp(3, { hours: 0.02, seconds: 59, by: null }, { hours: 1, by: "person" }), { "speed.reflex": "Fastest merge: 59s. That is a reflex, not a review." }],
  ["speed", sp(3, { hours: 0.02, seconds: 60, by: null }, { hours: 1, by: "person" }), {}],
  ["speed", sp(3, { hours: 0.02, seconds: 59, by: "person" }, { hours: 1, by: "person" }), {}],
  ["speed", sp(1, { hours: 800, seconds: 2880000, by: null }, { hours: 800, by: null }), { "speed.sweep": "Median, fastest and slowest: 33 days. A clean sweep." }],
  ["speed", sp(0, null, null), {}],
  ["speed", sp(2, null, null), {}],
  ["reviews", { "totals.merged": 3, "totals.unreviewedMerged": 0, "speed.slowest": { hours: 48, reviewedBy: "person" } }, { "reviews.all": "A human reviewed all 3 merges. They know what you did." }],
  ["reviews", { "totals.merged": 3, "totals.unreviewedMerged": 3, "speed.slowest": { hours: 48, reviewedBy: "person" } }, { "reviews.none": "3 merges without a human review. Self-certified." }],
  ["reviews", { "totals.merged": 3, "totals.unreviewedMerged": 2, "speed.slowest": { hours: 48, reviewedBy: "person" } }, { "reviews.some": "2 merges had no human review. The honour system." }],
  ["reviews", { "totals.merged": 3, "totals.unreviewedMerged": 1, "speed.slowest": { hours: 48, reviewedBy: "person" } }, {}],
  ["reviews", { "totals.merged": 1, "totals.unreviewedMerged": 0, "speed.slowest": { hours: 48, reviewedBy: "person" } }, {}],
  ["reviews", { "totals.merged": 1, "totals.unreviewedMerged": 1, "speed.slowest": { hours: 48, reviewedBy: "person" } }, {}],
  ["reviews", { "totals.merged": 2, "totals.unreviewedMerged": 1, "speed.slowest": { hours: 48, reviewedBy: "bot" } }, { "reviews.bot": "Slowest PR: 2 days, and only a bot reviewed it." }],
  ["reviews", { "totals.merged": 2, "totals.unreviewedMerged": 1, "speed.slowest": { hours: 47, reviewedBy: "bot" } }, {}],
  ["reviews", { "totals.merged": 2, "totals.unreviewedMerged": 1, "speed.slowest": { hours: 48, reviewedBy: null } }, {}],
  ["reviews", { "totals.merged": 1, "totals.unreviewedMerged": 1, "speed.slowest": { hours: 48, reviewedBy: "bot" } }, {}],
  ["reviews", { "totals.merged": 2, "totals.unreviewedMerged": 1, "speed.slowest": null }, {}],
  ["biggest", { "totals.opened": 30, "totals.merged": 30, biggest: big(10000, 5, "person") }, { "biggest.scroll": "+10,000 lines in one PR. Scroll at your own risk." }],
  ["biggest", { "totals.opened": 30, "totals.merged": 30, biggest: big(9999, 5, "person") }, {}],
  ["biggest", { "totals.opened": 30, "totals.merged": 30, biggest: big(1000, 5, null) }, { "biggest.bold": "+1,000 lines, no review. Bold is one word for it." }],
  ["biggest", { "totals.opened": 30, "totals.merged": 30, biggest: big(999, 5, null) }, {}],
  ["biggest", { "totals.opened": 30, "totals.merged": 30, biggest: big(1000, 5, "bot") }, {}],
  ["biggest", { "totals.opened": 30, "totals.merged": 30, biggest: big(49, 49, "person") }, { "biggest.small": "Biggest PR: +49 lines. \"Biggest\" is doing some work." }],
  ["biggest", { "totals.opened": 30, "totals.merged": 30, biggest: big(50, 49, "person") }, {}],
  ["biggest", { "totals.opened": 30, "totals.merged": 30, biggest: big(49, 50, "person") }, {}],
  ["biggest", { "totals.opened": 30, "totals.merged": 30, biggest: big(1, 0, "person") }, {}],
  ["biggest", { biggest: big(300, 5, "person") }, { "biggest.only": "Your biggest PR is also your smallest." }],
  ["biggest", { biggest: null }, {}],
  ["clock", { "totals.opened": 2, "clock.hours": hoursAt({ 4: 2 }) }, { "clock.night": "2 PRs opened between midnight and 5am. We did not ask." }],
  ["clock", { "totals.opened": 2, "clock.hours": hoursAt({ 5: 2 }) }, { "clock.early": "PRs before 9am: 2. Morning people are a known issue." }],
  ["clock", { "totals.opened": 2, "clock.hours": hoursAt({ 8: 2 }) }, { "clock.early": "PRs before 9am: 2. Morning people are a known issue." }],
  ["clock", { "totals.opened": 2, "clock.hours": hoursAt({ 9: 2 }) }, { "clock.day": "Peak hour: 9am. Suspiciously well adjusted." }],
  ["clock", { "totals.opened": 2, "clock.hours": hoursAt({ 16: 2 }) }, { "clock.day": "Peak hour: 4pm. Suspiciously well adjusted." }],
  ["clock", { "totals.opened": 2, "clock.hours": hoursAt({ 17: 2 }) }, { "clock.evening": "Busiest at 5pm. The working day ended. You did not." }],
  ["clock", { "totals.opened": 2, "clock.hours": hoursAt({ 21: 2 }) }, { "clock.evening": "Busiest at 9pm. The working day ended. You did not." }],
  ["clock", { "totals.opened": 2, "clock.hours": hoursAt({ 22: 2 }) }, { "clock.late": "Busiest at 10pm. Tomorrow's problem, opened today." }],
  ["clock", { "totals.opened": 2, "clock.hours": hoursAt({ 3: 1, 14: 1 }) }, {}],
  ["clock", { "totals.opened": 8, "clock.hours": hoursAt({ 2: 3, 7: 5 }) }, { "clock.early": "PRs before 9am: 8. Morning people are a known issue." }],
  ["clock", { "totals.opened": 1, "clock.hours": hoursAt({ 15: 1 }) }, { "clock.ray": "One PR, one ray. The clock is mostly decorative." }],
  ["week", { "totals.opened": 20, "clock.weekend": 0 }, { "week.none": "0 weekend PRs. Boundaries, or no wifi." }],
  ["week", { "totals.opened": 19, "clock.weekend": 0 }, {}],
  ["week", { "totals.opened": 30, "clock.weekend": 5 }, { "week.some": "5 PRs opened on weekends. Rest was scheduled for later." }],
  ["week", { "totals.opened": 30, "clock.weekend": 4 }, {}],
  ["week", { "totals.opened": 30, "clock.weekend": 30 }, {}],
  ["repos", { "totals.opened": 4, "totals.repos": 2 }, { "repos.tour": "2 repos, 4 PRs. You did not unpack." }],
  ["repos", { "totals.opened": 5, "totals.repos": 2 }, {}],
  ["repos", { "totals.opened": 30, "totals.repos": 1 }, { "repos.one": "1 repo. The treemap is a rectangle. We are sorry." }],
  ["repos", { "totals.opened": 30, "totals.repos": 10 }, { "repos.many": "10 repos. Commitment is a spectrum." }],
  ["repos", { "totals.opened": 30, "totals.repos": 9 }, {}],
  ["repos", { "totals.opened": 20, "totals.repos": 10 }, { "repos.tour": "10 repos, 20 PRs. You did not unpack.", "repos.many": "10 repos. Commitment is a spectrum." }],
  ["grave", grave(30, 20, 2, 1, 0), { "grave.open": "2 PRs are still open. They can hear you." }],
  ["grave", grave(30, 20, 1, 1, 0), {}],
  ["grave", grave(10, 10, 0, 0, 0), { "grave.hiring": "0 PRs closed unmerged. The graveyard is hiring." }],
  ["grave", grave(9, 9, 0, 0, 0), {}],
  ["grave", grave(30, 20, 0, 2, 2), { "grave.reverts": "You opened 2 reverts. Regret, version controlled.", "grave.closed": "2 PRs closed unmerged. No flowers were sent." }],
  ["grave", grave(30, 20, 0, 1, 1), {}],
  ["grave", grave(2, 0, 1, 1, 0), { "grave.suspense": "1 closed, 1 open. The suspense continues." }],
  ["grave", grave(20, 0, 1, 1, 0), {}],
  ["summary", { "totals.opened": 5, "calendar.activeDays": 1 }, { "summary.bar": "One bar. It is a very good bar." }],
  ["summary", { "totals.opened": 5, "calendar.activeDays": 2 }, {}],
  ["summary", { "totals.opened": 20, "calendar.activeDays": 1 }, {}],
  ["persona", { "persona.type": "fix", "persona.floorPct": 62 }, { "persona.fix": "62% fixes. The bugs keep finding you." }],
  ["persona", { "persona.type": "refactor", "persona.floorPct": 62 }, { "persona.refactor": "62% refactors. Same behaviour, new furniture." }],
  ["persona", { "persona.type": "test", "persona.floorPct": 62 }, { "persona.test": "62% tests. You trust nothing. Fair." }],
  ["persona", { "persona.type": "docs", "persona.floorPct": 62 }, { "persona.docs": "62% docs. Somebody read them. Probably." }],
  ["persona", { "persona.type": "chore", "persona.floorPct": 62 }, { "persona.chore": "62% chores. Somebody has to, and it was you." }],
  ["persona", { "persona.type": "revert", "persona.floorPct": 62 }, { "persona.revert": "62% reverts. Undo is a workflow now." }],
  ["persona", { "persona.type": "fix", "persona.floorPct": 0 }, {}],
  ["persona", { "persona.type": "balanced", "persona.floorPct": 10, "totals.opened": 10, types: [{ type: "other", n: 4 }, { type: "fix", n: 2 }, { type: "feat", n: 2 }, { type: "docs", n: 2 }] }, { "persona.balanced": "A little of everything. Commitment issues, in code form." }],
  ["persona", { "persona.type": "balanced", "persona.floorPct": 10, "totals.opened": 10, types: [{ type: "other", n: 5 }, { type: "fix", n: 2 }, { type: "feat", n: 2 }, { type: "docs", n: 1 }] }, {}],
  ["persona", { "persona.type": "balanced", "persona.floorPct": 10, "totals.opened": 10, types: [{ type: "other", n: 2 }, { type: "fix", n: 4 }, { type: "feat", n: 4 }] }, {}],
  ["persona", { "persona.type": "balanced", "persona.floorPct": 10, "totals.opened": 10, types: [{ type: "other", n: 9 }, { type: "fix", n: 1 }] }, {}],
  ["persona", { "persona.type": "fix", "persona.floorPct": 20, "totals.opened": 10, types: [{ type: "other", n: 4 }, { type: "fix", n: 2 }, { type: "feat", n: 2 }, { type: "docs", n: 2 }] }, { "persona.fix": "20% fixes. The bugs keep finding you." }],
  ["persona", { "persona.type": "feat", "persona.floorPct": 93, types: [{ type: "feat", n: 14, pct: 93 }, { type: "fix", n: 1, pct: 7 }] }, { "persona.feat": "93% features, 0% docs. Good luck, everyone." }],
  ["persona", { "persona.type": "feat", "persona.floorPct": 93, types: [{ type: "feat", n: 14, pct: 93 }, { type: "docs", n: 1, pct: 7 }] }, {}],
  ["persona", { "persona.type": "other", "persona.floorPct": 100 }, { "persona.other": "None of your titles fit a category. The regex resigned." }],
  ["rarity", { "rarity.tier": 1 }, { "rarity.1": "Standard Issue. The card stock is nice, though." }],
  ["rarity", { "rarity.tier": 2 }, { "rarity.2": "Uncommon. Which is the polite word for it." }],
  ["rarity", { "rarity.tier": 3 }, { "rarity.3": "Rare. A one-star card, in the good sense." }],
  ["rarity", { "rarity.tier": 4 }, { "rarity.4": "Holo. Do not leave it in direct sunlight." }],
  ["rarity", { "rarity.tier": 5 }, { "rarity.5": "Secret Rare. Earned by habits nobody should copy." }],
  ["rarity", { rarity: null }, {}],
];

test("4: each line fires exactly when its condition holds", () => {
  assert.deepEqual(CASES.map(([bucket, fields]) => fired(withFields(fields), bucket)), CASES.map(([, , want]) => want));
});

const BANNED = ["Most people call that a Tuesday", "The other PRs are how they got there", "You came for the merge button", "A one-way street", "Main did not miss anything"];

test("5: on the 13 gallery stories no firing line is over 60 characters, no cut line shows, and lines do fire", async () => {
  const over = [], banned = [];
  let any = false;
  for (const spec of SCENARIOS) {
    const { story: D } = await renderScenario(spec);
    const { S, ROAST, ROAST_SLIDE } = slides(D, { roast: true });
    for (const x of ROAST) { const v = x.when(); if (v) { any = true; if (x.text(v).length > 60) over.push(`${spec.id} ${x.id}`); } }
    const all = [...S, ROAST_SLIDE].map((s) => text(s.html())).join("\n");
    banned.push(...BANNED.filter((b) => all.includes(b)).map((b) => `${spec.id} ${b}`));
  }
  assert.deepEqual([over, banned, any], [[], [], true]);
});

// ---------- picking ----------

const T = [
  { id: "a1", bucket: "a", when: () => false, text: () => "a1" },
  { id: "a2", bucket: "a", when: () => ({}), text: () => "a2" },   // first holding line of bucket a
  { id: "a3", bucket: "a", when: () => ({}), text: () => "a3" },   // never reached
  { id: "b1", bucket: "b", when: () => ({}), text: () => "x".repeat(61) },   // too long, falls through
  { id: "b2", bucket: "b", when: () => ({}), text: () => "b2" },
  { id: "c1", bucket: "c", c: 1, when: () => ({}), text: () => "c1" },       // the small-year line
];
const SALTS = ["row1", "row2", "row3", "row4", "agents.pill", "clock.pill"];
const picks = (D, roast) => { const { pick } = slides(D, { roast }); return Object.fromEntries(SALTS.map((s) => [s, pick(T, s)?.x.id ?? null])); };
const every = (id) => Object.fromEntries(SALTS.map((s) => [s, id]));

test("6: pick takes each bucket's first line that holds and fits, then a hash of login, year and slot, and a small-year line first", () => {
  const big = withFields({ "totals.opened": 30 }), small = withFields({ "totals.opened": 5 }), zed = withFields({ "totals.opened": 30, "viewer.login": "zed" });
  assert.deepEqual([picks(big, false), picks(big, true), picks(small, false), picks(small, true), picks(zed, true)], [
    every(null),
    { row1: "a2", row2: "b2", row3: "c1", row4: "a2", "agents.pill": "c1", "clock.pill": "b2" },
    every("c1"), every("c1"),
    { row1: "c1", row2: "c1", row3: "b2", row4: "c1", "agents.pill": "a2", "clock.pill": "b2" },
  ]);
});

// ---------- the closing slide ----------

const closing = (D) => {
  const { roastRows, ROAST_SLIDE } = slides(D, { roast: true }), html = ROAST_SLIDE.html();
  return { rows: plain(roastRows()), headline: text(html.match(/<p class="h lg in"[^>]*>(.*?)<\/p>/)[1]), closer: text(html.match(/<span class="punch[^>]*>(.*?)<\/span>/)[1]), all: text(html) };
};

// The closing slide's card for n made-up rows.
const card = (n) => {
  const { ROAST, ROAST_SLIDE } = slides(STORIES.full(), { roast: true });
  for (const x of ROAST) x.row = 0;
  for (let i = 0; i < n; i++) ROAST.push({ id: `r${i}`, bucket: `r${i}`, row: i + 1, when: () => ({}), text: () => `Row ${i + 1} & co.` });
  return ROAST_SLIDE.html().match(/<div class="mid panel skills"[\s\S]*?<\/div>/)[0];
};

test("12b: the closing slide's rows share the card's height, in larger type the fewer there are", () => {
  const row = (i, size, rule) => `<p class="h in" style="--d:${i + 2};flex:1;display:flex;align-items:center;font-size:${size}cqw${rule ? ";border-top:2px solid rgba(17,20,42,.15)" : ""}">Row ${i + 1} &amp; co.</p>`;
  assert.deepEqual([2, 3, 4].map(card), [[7, 2], [6.2, 3], [5.4, 4]].map(([size, n]) => `<div class="mid panel skills" style="gap:0">${Array.from({ length: n }, (_, i) => row(i, size, i > 0)).join("")}</div>`));
});

test("12: the closing slide is the same on every load, and the login and year choose its lines", () => {
  const me = closing(STORIES.full()), again = closing(STORIES.full()), D = STORIES.full();
  D.viewer.login = "zed";
  const zed = closing(D);
  const rows = ["\"yes\" x40. Less a prompt, more a reflex.", "2 PRs are still open. They can hear you.", "8 merges had no human review. The honour system."];
  assert.deepEqual([me.rows, again.rows, me.headline, me.closer], [rows, rows, "Your year, read back to you.", "That is the whole file."]);
  assert.deepEqual([zed.rows, zed.headline], [["\"yes\" x40. Less a prompt, more a reflex.", "8 PRs opened on weekends. Rest was scheduled for later.", "8 merges had no human review. The honour system."], "For the record."]);
  assert.deepEqual(me.all, "The roast Your year, read back to you. \"yes\" x40. Less a prompt, more a reflex. 2 PRs are still open. They can hear you. 8 merges had no human review. The honour system. That is the whole file. @me · PR Wrapped 2026 npx prwrapped");
});

test("13: row 2 needs agent logs, three agent lines leave it when the logs start mid-year, and each row holds one line", () => {
  const rows = (fields) => plain(slides(withFields(fields), { roast: true }).roastRows());
  const repo = "1 repo. The treemap is a rectangle. We are sorry.";
  const loop = { ...quiet, "totals.repos": 1, "agents.local": L0, "agents.prs": 15, "agents.pct": 50, "agents.signed": 1, "agents.inLoopOnly": 14 };
  const unsigned = { ...loop, "agents.prs": 7, "agents.pct": 23, "agents.signed": 0, "agents.inLoopOnly": 7 };
  assert.deepEqual([
    rows(quiet), rows({ ...quiet, "totals.repos": 1 }),
    rows(loop), rows({ ...loop, "agents.logsFrom": "20 May" }), rows({ ...loop, "agents.local": null }),
    rows(unsigned), rows({ ...unsigned, "agents.logsFrom": "20 May" }),
    rows({ ...quiet, "totals.repos": 1, "agents.local": SUB(60) }),
  ], [
    [], [repo],
    ["50% agent in the loop. You were the loop.", repo], [repo], [repo],
    ["7 PRs within 2 hours of a prompt, none signed. Hm.", repo], [repo],
    ["60 subagents spawned. No org chart was found.", repo],
  ]);
});

test("20: none of the five lines cut as over the line is in the page", () => {
  assert.deepEqual(BANNED.filter((s) => TEMPLATE.includes(s)), []);
});

// ---------- the toggle ----------

test("7: roast off is also byte-identical after the toggle goes on and off again, and each press changes the slides", () => {
  const want = JSON.parse(readFileSync(FIXTURE, "utf8")), got = {}, presses = {}, expected = {};
  for (const name of Object.keys(STORIES)) for (const mode of Object.keys(MODES)) {
    const [D, hidePrivate] = modeData(name, mode), p = page(D), n = Object.keys(want[name][mode]).length, seen = () => [p.label(), p.ev("S.length")];
    if (!hidePrivate) p.ev("hidePrivate = false");
    p.start();
    const steps = [seen()];
    p.press(); steps.push(seen());
    p.press(); steps.push(seen());
    (got[name] ||= {})[mode] = hashes(p.ev("S"));
    presses[`${name} ${mode}`] = steps;
    expected[`${name} ${mode}`] = [["Roast: off", n], ["Roast: on", n + 1], ["Roast: off", n]];
  }
  assert.deepEqual([got, presses], [want, expected]);
});

// The 1-PR story test/player.test.js plays: 8 slides and 3 closing rows, no logs.
const playerStory = () => {
  const built = buildStory({ viewer: { login: "me", name: "Me" }, prs: [{ number: 1, title: "feat: x", body: "", url: null, createdAt: "2026-03-02T10:00:00Z", mergedAt: "2026-03-02T12:00:00Z", closedAt: null, state: "MERGED", additions: 1, deletions: 0, changedFiles: 1, headRefName: "x", repository: { nameWithOwner: "me/app", isPrivate: false }, commits: { nodes: [] }, comments: { totalCount: 0, nodes: [] }, reviews: { totalCount: 0, nodes: [] } }], year: 2026, timeZone: "UTC", now: new Date("2026-04-05T00:00:00Z") });
  const D = { ...redactPrivate(built), redacted: true };
  D.agents.local = null;
  D.viewer.avatar = null;
  return D;
};

test("14: the toggle adds the closing slide before the summary and takes it out, and repaints what is on screen", () => {
  const p = page(playerStory()), PILL = "1 PR. The rest of the year is off the record.", pill = [];
  let token = 0;
  // [slide, cur, slides, progress bars, button, renders in the step, the first 9 characters on screen]
  const state = () => {
    const renders = p.ev("token") - token;
    token = p.ev("token");
    return [p.ev("S[cur].id"), p.ev("cur"), p.ev("S.length"), p.ev("barsEl.innerHTML").split("<i>").length - 1, p.label(), renders, p.shown().slice(0, 9)];
  };
  const steps = [
    () => p.start(), () => p.arrow("ArrowRight"), () => { p.press(); pill.push(p.shown().includes(PILL)); }, () => { p.press(); pill.push(p.shown().includes(PILL)); }, () => { for (let i = 0; i < 6; i++) p.arrow("ArrowRight"); },
    () => p.press(), () => p.wait(6000), () => p.press(), () => p.press(), () => p.press(),
  ];
  assert.deepEqual(steps.map((f) => (f(), state())), [
    ["intro", 0, 8, 8, "Roast: off", 1, "PR Wrappe"],
    ["opened", 1, 8, 8, "Roast: off", 1, "Your year"],
    ["opened", 1, 9, 9, "Roast: on", 1, "Your year"],
    ["opened", 1, 8, 8, "Roast: off", 1, "Your year"],
    ["summary", 7, 8, 8, "Roast: off", 6, "PR Wrappe"],
    ["roast", 7, 9, 9, "Roast: on", 1, "The roast"],
    ["summary", 8, 9, 9, "Roast: on", 1, "PR Wrappe"],
    ["summary", 7, 8, 8, "Roast: off", 1, "PR Wrappe"],
    ["roast", 7, 9, 9, "Roast: on", 1, "The roast"],
    ["summary", 7, 8, 8, "Roast: off", 1, "PR Wrappe"],
  ]);
  // The opened slide's own pill appears with the first press on it and goes with the second.
  assert.deepEqual(pill, [true, false]);
  // A press repaints the bars: watched slides full, the rest empty.
  const bars = page(playerStory());
  bars.start(); bars.arrow("ArrowRight");
  bars.ev("barsEl.children = Array.from({ length: 9 }, () => ({ firstChild: { style: {} } }))");
  bars.press();
  assert.deepEqual(bars.ev('barsEl.children.map((b) => b.firstChild.style.width).join(" ")'), "100% 0 0 0 0 0 0 0 0");
  const one = page(withFields({ ...quiet, "totals.repos": 1 }));
  one.start();
  const before = one.ev("token");
  one.press();
  assert.deepEqual([one.label(), plain(one.ev("S.map((s) => s.id)")).includes("roast"), one.ev("S.length"), one.ev("token") - before], ["Roast: on", false, 9, 1]);
});

test("15: a press before the first slide has rendered does nothing", () => {
  const p = page(playerStory());
  p.press();
  assert.deepEqual([p.ev("cur"), p.ev("S.length"), p.ev("roast"), p.label()], [-1, 8, false, "Roast: off"]);
});

test("18: with roast on the closing slide's share text joins the list in its place, and no other share text changes", () => {
  const p = page(STORIES.full());
  p.start();
  const ids = plain(p.ev("S.map((s) => s.id)")), xs = plain(p.ev("S.map((s) => s.x())")), at = ids.indexOf("summary");
  p.press();
  assert.deepEqual([plain(p.ev("S.map((s) => s.id)")), plain(p.ev("S.map((s) => s.x())"))], [ids.toSpliced(at, 0, "roast"), xs.toSpliced(at, 0, "My 2026, read back to me.")]);
});

test("22: the Roast button sits between Private and Share, and small screens get the tighter controls row", () => {
  assert.deepEqual([
    TEMPLATE.split("\n").filter((l) => l.startsWith("@media (max-width:560px),")),
    TEMPLATE.includes('<button id="priv" type="button"></button><button id="roast" type="button"></button><button id="share"'),
  ], [["@media (max-width:560px),(max-height:560px){.ctrl{gap:4px}.ctrl button{padding:6px 7px;letter-spacing:.04em}}"], true]);
});

// ---------- slots on the slides ----------

const grab = (html, re) => text(html.match(re)[1]);
const PUNCH = /<span class="punch[^>]*>([\s\S]*?)<\/span>/, KICKER = /<p class="k in">([\s\S]*?)<\/p>/, P_LINE = /<p class="p in"[^>]*>([\s\S]*?)<\/p>/, COPY_B = /<div class="copy b"[^>]*>([\s\S]*?)<\/div>/;
const edit = (D, fields) => { for (const [k, v] of Object.entries(fields)) set(D, k, v); return D; };
const byId = (D, opts) => { const l = slides(D, opts); return { ...l, s: Object.fromEntries(l.S.map((s) => [s.id, s.html()])) }; };
// Every slot that has a line, with what it shows.
const slotMap = (D, roast = false) => { const { ROAST, line } = slides(D, { roast }); return Object.fromEntries([...new Set(ROAST.map((x) => x.at).filter(Boolean))].map((at) => [at, line(at)]).filter(([, v]) => v)); };
// The opened slide's sub line as update() writes it once a picked range is reset, and the pill as update() leaves it.
const openedUpdate = (D, roast = false, hasPill = true) => {
  const p = page(D), el = fakeSlide({ "#c": [300, 150] }, hasPill ? [] : [".punch"]);
  p.start();
  if (roast) p.ev("roast = true");
  p.ev("oRange = [3, 5]");
  p.enter("opened", el);
  const pill = el.querySelector(".punch"), inRange = pill?.style.visibility;
  p.fire("dblclick", { clientX: 0, clientY: 0 });
  return { os: el.node("#os").textContent, visibility: pill && [inRange, pill.style.visibility], hiddenSet: !!pill && "hidden" in pill };
};
const one = () => story([pr({ headRefName: "codex/x" })]);
const six = () => story([...many(5, (i) => ({ createdAt: `2026-03-0${i + 2}T10:00:00Z`, mergedAt: null, state: "CLOSED", repository: { nameWithOwner: i ? "me/app" : "me/web", isPrivate: false } })), pr({ mergedAt: null, state: "OPEN" })]);

test("8: with roast off a small year shows its small-year lines in every slot they belong to", () => {
  const { s } = byId(one());
  assert.deepEqual(slotMap(one()), { "intro.sub": "This will not take long.", "agents.pill": "100% of 1. A small sample, loudly reported.", "opened.os": "PR opened. The chart below has one bar.", "biggest.kicker": "Your biggest PR is also your smallest.", "speed.sub": "Median, fastest and slowest: 2 h. A clean sweep.", "clock.pill": "One PR, one ray. The clock is mostly decorative.", "repos.sub": "1 repo. The treemap is a rectangle. We are sorry.", "summary.sky": "One bar. It is a very good bar." });
  assert.deepEqual([grab(s.intro, /<p class="h md in"[^>]*>([\s\S]*?)<\/p>/), grab(s.agents, PUNCH), grab(s.opened, /id="os">([\s\S]*?)<\/p>/), openedUpdate(one()).os, grab(s.biggest, KICKER), grab(s.speed, P_LINE), grab(s.clock, PUNCH), grab(s.repos, P_LINE), grab(s.summary, /<p class="k in" style="--d:4">([\s\S]*?)<\/p>/)], [
    "This will not take long.", "100% of 1. A small sample, loudly reported.", "PR opened. The chart below has one bar. 1 merged.", "PR opened. The chart below has one bar. 1 merged.", "Your biggest PR is also your smallest.",
    "Median, fastest and slowest: 2 h. A clean sweep.", "One PR, one ray. The clock is mostly decorative.", "1 repo. The treemap is a rectangle. We are sorry.", "PRs merged per day, 1 Jan to 27 Nov. One bar. It is a very good bar.",
  ]);
  const small = byId(six()).s;
  assert.deepEqual([slotMap(six()), grab(small.opened, /id="os">([\s\S]*?)<\/p>/), openedUpdate(six()).os, grab(small.graveyard, PUNCH)], [
    { "intro.sub": "This will not take long.", "opened.rate": "About one PR every 7 weeks. No rush.", "graveyard.pill": "5 closed, 1 open. The suspense continues." },
    "PRs opened. About one PR every 7 weeks. No rush. 0 merged.", "PRs opened. About one PR every 7 weeks. No rush. 0 merged.", "5 closed, 1 open. The suspense continues.",
  ]);
  assert.deepEqual(slotMap(STORIES.allAgent()), {});
});

test("9: a small-year line beats a roast line, a roast line beats today's copy, and with none today's copy stays", () => {
  const agents = (D) => grab(byId(D, { roast: true }).s.agents, PUNCH);
  assert.deepEqual([agents(one()), agents(STORIES.allAgent()), agents(edit(STORIES.allAgent(), { "agents.prs": 6, "agents.pct": 30, "agents.signed": 1, "agents.inLoopOnly": 0 }))], [
    "100% of 1. A small sample, loudly reported.", "100%. Not one PR left the house unaccompanied.", "The other 70% were artisanal.",
  ]);
});

test("10: a pill's fact stays on the slide beside the roast line, the slop rate moves to the kicker, and the chat header takes a line", () => {
  const { s } = byId(STORIES.full(), { roast: true });
  const k = (html) => (html.match(/class="k in"/g) || []).length;
  assert.deepEqual([grab(s.slop, KICKER), grab(s.slop, PUNCH)], ["The slop-o-meter · 22.5 per 1,000 words", "Verdict: Clanker. Blink twice if you wrote these."]);
  assert.deepEqual([grab(s.bots, P_LINE), grab(s.bots, COPY_B), k(s.bots), grab(s.speed, COPY_B), grab(s.tokens, PUNCH), k(s.tokens)], [
    "22 from bots. 18 from people with a pulse. Noisiest bot: coderabbitai ×22.", "Comments: bots 22, people 18. They are organised.", 1,
    "Fastest merge: 1 h. LGTM speedrun. 8 merges had no human review. The honour system.", "94% was the model re-reading the conversation. Again.", 1,
  ]);
  assert.deepEqual(s.prompts.match(/<small([^>]*)>([\s\S]*?)<\/small>/).slice(1), [' style="font-size:clamp(9px,2cqw,15px);white-space:normal;opacity:1"', "12 pleases, 0 thank yous. Transactional."]);
  const reflex = byId(edit(STORIES.full(), { ...sp(20, { hours: 0, seconds: 7, by: null }, { hours: 5, by: "person" }), "totals.unreviewedMerged": 1 }), { roast: true }).s;
  const human = byId(edit(STORIES.full(), { "slop.meter.verdict": "Human", "slop.meter.per1k": 2.95 }), { roast: true }).s;
  const brief = byId(edit(STORIES.byHand(), { "slop.descWords": 147 }), { roast: true }).s;
  assert.deepEqual([grab(reflex.speed, COPY_B), [grab(human.slop, KICKER), grab(human.slop, PUNCH)], [grab(brief.slop, KICKER), grab(brief.slop, PUNCH)]], [
    "Fastest merge: 7s. That is a reflex, not a review.", ["The slop-o-meter", "2.9 tells per 1,000 words. Disappointingly human."], ["The slop-o-meter", "About 7 words per PR. Brevity, weaponised."],
  ]);
});

test("11: the biggest slide takes a kicker line and only pill lines that need no fact line above them", () => {
  const big = (D) => { const html = byId(D, { roast: true }).s.biggest; return [grab(html, KICKER), grab(html, PUNCH), (html.match(/class="k in"/g) || []).length]; };
  const html = byId(STORIES.allAgent(), { roast: true }).s.biggest;
  assert.deepEqual([big(STORIES.allAgent()), html.match(/<p class="k in">[\s\S]*?<\/p>/)[0]], [
    ["Biggest PR: +29 lines. \"Biggest\" is doing some work.", "Merged with zero reviews.", 1], '<p class="k in">Biggest PR: +29 lines. &quot;Biggest&quot; is doing some work.</p>',
  ]);
  assert.deepEqual([big(edit(STORIES.full(), { "biggest.additions": 1200, "biggest.reviewedBy": null })), big(edit(STORIES.full(), { "totals.unreviewedMerged": 0 }))], [
    ["Your biggest PR", "+1,200 lines, no review. Bold is one word for it.", 1], ["Your biggest PR", "A human reviewed all 20 merges. They know what you did.", 1],
  ]);
  assert.deepEqual(plain(slides(base()).ROAST.filter((x) => x.at === "biggest.pill").map((x) => [x.id, !!x.keeps])), [["reviews.all", true], ["biggest.bold", true]]);
  // A pill's roast line is escaped too.
  const clock = byId(withFields({ "totals.opened": 30, "clock.hours": hoursAt({ 22: 2 }), "clock.weekend": 1 }), { roast: true }).s.clock;
  assert.deepEqual(clock.match(/<span class="punch[\s\S]*?<\/span>/)[0], '<span class="punch in" style="--d:6">Busiest at 10pm. Tomorrow&#39;s problem, opened today.</span>');
});

test("23: the unsigned-agents line prints the page's own presence window", () => {
  const { s } = byId(withFields({ "totals.opened": 30, "agents.prs": 9, "agents.pct": 30, "agents.signed": 0, "agents.inLoopOnly": 9, "agents.windowHours": 3 }), { roast: true });
  assert.deepEqual([grab(s.agents, /<p class="p in" style="--d:4;max-width:none">([\s\S]*?)<\/p>/), grab(s.agents, PUNCH)], [
    "None were signed by the agent. 30% were opened within 3 hours of you prompting one in the same repo.", "9 PRs within 3 hours of a prompt, none signed. Hm.",
  ]);
});

// ---------- slots that add an element ----------

test("16: the opened slide's pill shows with roast on, and turns invisible while a date range is picked without leaving the layout", () => {
  assert.deepEqual([grab(byId(one(), { roast: true }).s.opened, PUNCH), openedUpdate(one(), true)], [
    "1 PR. The rest of the year is off the record.", { os: "PR opened. The chart below has one bar. 1 merged.", visibility: ["hidden", ""], hiddenSet: false },
  ]);
  // With roast off a year of 20 or more PRs has no pill, and picking a range still updates the slide.
  assert.deepEqual(openedUpdate(STORIES.full(), false, false), { os: "PRs opened, about 0.1 per working day. 20 merged.", visibility: null, hiddenSet: false });
});

test("25: the agents slide's roast pill is fitted to one line, and wraps at 11px rather than going smaller", () => {
  const pill = (roast) => byId(STORIES.full(), { roast }).s.agents.match(/<span class="punch[\s\S]*?<\/span>/)[0];
  assert.deepEqual([pill(true), pill(false)], ['<span class="punch in fit" style="--d:6">12 subagents spawned. Delegation, delegated.</span>', '<span class="punch in" style="--d:6">The other 75% were artisanal.</span>']);
  // 100px of room, W px of text at a computed 20px; after is the text's width before the refit. seen is the pill's
  // size each time the ring labels were looked up, so the labels settle around the pill as fitted.
  const fit = (W, after = W) => {
    const n = { style: { fontSize: "" }, clientWidth: 100, scrollWidth: W }, slide = fakeSlide({ "#c": [300, 375] }), seen = [];
    const p = page(STORIES.full(), { getComputedStyle: () => ({ fontSize: "20px", transform: "none" }) });
    p.ev("roast = true");
    const refit = p.enter("agents", { ...slide, querySelector: (sel) => (sel === ".punch.fit" ? n : slide.querySelector(sel)), querySelectorAll: (sel) => (sel === ".rl" && seen.push(n.style.fontSize), []), getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 300, height: 375 }) });
    const first = [n.style.fontSize, n.style.whiteSpace];
    n.scrollWidth = after;
    refit();
    return [first, [n.style.fontSize, n.style.whiteSpace], [...new Set(seen)]];
  };
  assert.deepEqual([fit(150), fit(250), fit(250, 150)], [
    [["13.333333333333334px", ""], ["13.333333333333334px", ""], ["13.333333333333334px"]],
    [["11px", "normal"], ["11px", "normal"], ["11px"]],
    [["11px", "normal"], ["13.333333333333334px", ""], ["11px", "13.333333333333334px"]],
  ]);
});

test("24: the skills slide gets a pill only with roast on", () => {
  const skills = (roast) => byId(STORIES.full(), { roast }).s.skills.match(PUNCH)?.[1] ?? null;
  assert.deepEqual([skills(true), skills(false)], ["69% of skill uses went to one skill. The rest are decor.", null]);
});

test("17: the persona line is fitted to one line twice, and wraps at 11px rather than going smaller", () => {
  const rline = (roast) => byId(STORIES.allAgent(), { roast }).s.persona.match(/<p class="h md in rline[\s\S]*?<\/p>/)[0];
  const off = rline(false), mark = off.match(/<svg class="mk"[\s\S]*?<\/svg>/)[0];
  assert.deepEqual([rline(true), off.match(/^<p class="([^"]*)"/)[1]], [`<p class="h md in rline fit" style="--d:2">${mark}Rare. A one-star card, in the good sense.</p>`, "h md in rline"]);
  // rl is the fitted line: 100px of room, W px of text at a computed 20px. reads counts the computed-style reads.
  const fit = (W, after = W, style = {}) => {
    let reads = 0;
    const rl = { style, clientWidth: 100, scrollWidth: W, get cs() { reads++; return { fontSize: "20px" }; } };
    const p = page(STORIES.allAgent(), { getComputedStyle: (n) => n.cs }), slide = fakeSlide({});
    const refit = p.enter("persona", { querySelector: (sel) => (sel === ".rline.fit" ? rl : slide.querySelector(sel)) });
    const first = [rl.style.fontSize, rl.style.whiteSpace, reads];
    rl.scrollWidth = after;
    refit();
    return [first, [rl.style.fontSize, rl.style.whiteSpace, reads]];
  };
  assert.deepEqual([fit(150), fit(250), fit(250, 150, { fontSize: "" })], [
    [["13.333333333333334px", "", 2], ["13.333333333333334px", "", 4]],
    [["11px", "normal", 2], ["11px", "normal", 4]],
    [["11px", "normal", 2], ["13.333333333333334px", "", 4]],
  ]);
  const p = page(STORIES.allAgent(), { getComputedStyle: () => { throw new Error("nothing to fit"); } }), slide = fakeSlide({});
  const refit = p.enter("persona", { querySelector: (sel) => (sel === ".rline.fit" ? null : slide.querySelector(sel)) });
  assert.deepEqual([typeof refit, refit()], ["function", undefined]);
});

// ---------- no stray values with roast on ----------

const MAKERS = { claude: makeClaudeHome, codex: makeCodexHome, opencode: makeOpenCodeHome, pi: makePiHome, amp: makeAmpHome };
// A fake home holding the fixture logs of the given harnesses.
async function logsOf(t, ...harnesses) {
  const h = tmpHome(t);
  for (const k of harnesses) await MAKERS[k](h);
  if (harnesses.includes("amp") && harnesses.length === 1) rmSync(join(h, ".local", "share", "amp", "threads"), { recursive: true });
  return (await readAgents({ home: h, env: {}, year: 2026, timeZone: "UTC", login: "me" })).local;
}

test("21: with roast on no slide and not the closing slide prints null, undefined or NaN, for any harness mix, a thin story or no PRs", async (t) => {
  const bad = [];
  const check = (name, D) => {
    const { S, ROAST_SLIDE } = slides(D, { roast: true });
    const all = [...S, ROAST_SLIDE].flatMap((s) => [s.x(), text(s.html())]).join("\n");
    if (/\b(null|undefined|NaN)\b/.test(all)) bad.push(name);
  };
  const mixes = [["claude"], ["codex"], ["opencode", "codex"], ["pi"], ["amp"], [], ["claude", "codex", "opencode", "pi", "amp"]];
  for (const m of mixes) for (const prs of [[pr()], []]) check(`${m.join("+") || "none"} ${prs.length}`, story(prs, { local: await logsOf(t, ...m) }));
  check("full", STORIES.full());
  for (const [name, local] of [["no logs", null], ["empty logs", L0], ["prompts only", P({ please: 3 })]]) check(name, story([pr()], { local }));
  assert.deepEqual(bad, []);
});

// ---------- the gallery sheet ----------

test("the gallery sheet lists the roast slide as present only when the roast pass shot it, and its roast rows only what that pass shot", () => {
  const shots = (...ids) => Object.fromEntries(ids.map((id) => [id, {}]));
  const story = { agents: { local: null } }, slides = shots("intro", "agents", "opened", "summary");
  const absent = [["prompts", "no agent logs"], ["tokens", "no agent logs"], ["skills", "no agent logs"], ["slop", "no typographic tells in the descriptions"], ["bots", "no bot comments or reviews"],
    ["collab", "no named person reviewed two or more PRs"], ["persona", "left out by the page"], ["biggest", "nothing merged"], ["speed", "nothing merged, so no time to merge"], ["clock", "no PRs opened"], ["repos", "left out by the page"], ["graveyard", "no PR closed without merging"]];
  assert.deepEqual([
    slideRows({ desk: slides, phone: slides, deskRoast: shots("agents", "opened", "roast"), phoneRoast: shots("agents", "roast") }, story),
    slideRows({ desk: slides, phone: slides, deskRoast: shots("opened"), phoneRoast: shots("opened") }, story),
  ], [{
    present: ["intro", "agents", "opened", "roast", "summary"],
    absent,
    rows: [["Desktop player", "desk", ["intro", "agents", "opened", "summary"]], ["Phone, 360 wide", "phone", ["intro", "agents", "opened", "summary"]],
      ["Desktop, roast on", "deskRoast", ["agents", "opened", "roast"]], ["Phone, roast on", "phoneRoast", ["agents", "roast"]]],
  }, {
    present: ["intro", "agents", "opened", "summary"],
    absent: [...absent, ["roast", "fewer than 2 closing rows hold"]],
    rows: [["Desktop player", "desk", ["intro", "agents", "opened", "summary"]], ["Phone, 360 wide", "phone", ["intro", "agents", "opened", "summary"]],
      ["Desktop, roast on", "deskRoast", ["opened"]], ["Phone, roast on", "phoneRoast", ["opened"]]],
  }]);
});

test("the reviewers slide takes its roast line under the body, and a story with no reviewers renders with roast on", () => {
  const D = story([pr({ headRefName: "codex/x", reviews: typedBy("alice") }), pr({ url: "https://github.com/me/app/pull/2", headRefName: "codex/x", reviews: typedBy("alice") })], { local: L0 });
  const body = (roast) => grab(byId(D, { roast }).s.collab, COPY_B);
  const none = base(); delete none.collab;
  const all = (S) => S.map((x) => [x.html(), x.x()]).length;
  assert.deepEqual([slotMap(D, true)["collab.sub"], slotMap(D)["collab.sub"] ?? null, body(true), body(false), all(slides(none, { roast: true }).S) > 0, fired(none, "collab")], [
    "Agents were in the loop on most. A human still looked.", null,
    "2 of your PRs got a human review, 2 of them with an AI agent in the loop. Agents were in the loop on most. A human still looked.",
    "2 of your PRs got a human review, 2 of them with an AI agent in the loop.", true, {},
  ]);
});
