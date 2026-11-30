// Turns raw GitHub PRs and local agent stats into the data each story slide needs.
// Pure: no I/O, so tests can pin the exact output.
import { agentInLoop, PRESENCE_WINDOW_MS } from "./presence.js";
import { SIGNATURES } from "./harness/index.js";

// Public bots and apps worth naming. Any other [bot] login still counts, but shows as "a custom bot",
// since custom bots on private repos often carry the company's name.
const KNOWN_BOTS = /^(coderabbitai|copilot|copilot-pull-request-reviewer|github-actions|sonarcloud|codecov|vercel|netlify|graphite-app|cursor|claude|devin-ai-integration|sourcery-ai|greptile-apps|ellipsis-dev|qodo-merge-pro|renovate|dependabot|chatgpt-codex-connector|gemini-code-assist|linear)(\[bot\])?$/i;
// GraphQL returns some app logins without the [bot] suffix, so the known list counts on its own.
export const isBot = (login) => /\[bot\]$/i.test(login) || KNOWN_BOTS.test(login);
// A review or comment author is a person or an app. No author is a deleted account. A Mannequin (a real person in a
// repo imported from another host) and an enterprise account are people who are never named. A User can still be a
// machine account, which isBot catches by name. Data fetched without __typename falls back to isBot alone.
const NAMELESS = new Set(["Mannequin", "EnterpriseUserAccount"]);
const isPerson = (a) => !a || (a.__typename ? (a.__typename === "User" ? !isBot(a.login) : NAMELESS.has(a.__typename)) : !isBot(a.login));
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/;

// Under half a percent rounds to 0 (or to 100 at the top end), which would hide whoever did show up.
export function botShare(bots, humans) {
  const pct = (bots / Math.max(1, bots + humans)) * 100;
  if (bots && pct < 0.5) return { label: "<1%", cells: 1 };
  if (humans && pct >= 99.5) return { label: ">99%", cells: 99 };
  return { label: `${Math.round(pct)}%`, cells: Math.round(pct) };
}

// Tells per 1,000 words of PR description. The verdict flips at these rates; the meter runs 0 to SLOP_SCALE.
// Set from labelled human and agent PRs (test/fixtures/slop-sample.json), which the tests hold them to.
export const SLOP_THRESHOLDS = { suspicious: 3, clanker: 6 };
export const SLOP_SCALE = 25;
// Below this many words a few tells swing the rate too far to call.
export const SLOP_MIN_WORDS = 2000;

export function slopMeter(tells, descWords) {
  const total = tells.reduce((s, x) => s + x.n, 0), per1k = (total / Math.max(1, descWords)) * 1000;
  const at = (v) => Math.min(100, (v / SLOP_SCALE) * 100);
  const edges = [0, at(SLOP_THRESHOLDS.suspicious), at(SLOP_THRESHOLDS.clanker), 100];
  const zones = ["human", "suspicious", "clanker"].map((label, i) => ({ label, from: edges[i], to: edges[i + 1] }));
  const verdict = descWords < SLOP_MIN_WORDS ? null : per1k < SLOP_THRESHOLDS.suspicious ? "Human" : per1k < SLOP_THRESHOLDS.clanker ? "Suspicious" : "Clanker";
  return { per1k, verdict, fill: Math.max(6, at(per1k)), zones };
}

// "this year" when the source covers 1 Jan, the day it starts when that falls inside the year,
// and null when it starts after the year, so the day can't be read as one in the story's year.
export function sincePhrase(iso, year) {
  if (!iso || iso <= `${year}-01-01`) return "this year";
  if (iso > `${year}-12-31`) return null;
  return `since ${sinceDay(iso)}`;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const sinceDay = (iso) => { const [, m, d] = iso.split("-").map(Number); return `${d} ${MONTHS[m - 1]}`; };

// Every date the story prints or filters on is a calendar day in the user's time zone, so a count and its
// "since" phrase never disagree about which year or day a moment belongs to.
export const localDate = (t, timeZone) => localParts(new Date(t).toISOString(), timeZone).date;
// Epoch ms of midnight starting 1 Jan in timeZone.
export function yearStart(year, timeZone) {
  const guess = Date.UTC(year, 0, 1);
  const offset = (t) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t;
  };
  return guess - offset(guess - offset(guess));
}

// Agents that sign PRs but leave no logs PR Wrapped reads. Same shape as the harness SIGNATURES.
const OTHER_SIGNATURES = [
  { name: "Copilot", where: "text", re: /co-authored-by: copilot|copilot-swe-agent/i }, { name: "Copilot", where: "branch", re: /^copilot\//i },
  { name: "Cursor", where: "text", re: /cursor agent|cursor\.com|co-authored-by: cursor/i }, { name: "Cursor", where: "branch", re: /^cursor\//i },
  { name: "Devin", where: "text", re: /devin\.ai|devin-ai/i }, { name: "Devin", where: "branch", re: /^devin\//i },
];
const ALL_SIGNATURES = [...SIGNATURES, ...OTHER_SIGNATURES];

// Phrases that make a PR description read like a model wrote it. Weight = how damning.
export const SLOP = [
  ["—", 1], ["comprehensive", 2], ["robust", 2], ["seamless", 3], ["leverag", 2], ["delve", 4],
  ["streamlin", 2], ["enhance", 1], ["utiliz", 2], ["this pr introduces", 3], ["key changes", 2],
  ["in summary", 3], ["it's worth noting", 4], ["ensures that", 2], ["elevat", 3], ["holistic", 4],
  ["game-changer", 5], ["✅", 1], ["🚀", 2], ["✨", 2], ["🎯", 2], ["you're absolutely right", 6],
];

const TYPES = [
  ["revert", /^revert\b/i],
  ["fix", /^(fix|bugfix|hotfix)\b|\b(fix(es|ed)?|bug|broken|crash|error)\b/i],
  ["feat", /^feat\b|\b(add(s|ed)?|implement|support|introduce|new|enable)\b/i],
  ["refactor", /^(refactor|perf)\b|\b(refactor|clean ?up|rename|move|simplify|extract|remove|delete)\b/i],
  ["test", /^test\b|\btests?\b/i],
  ["docs", /^docs?\b|\b(docs?|readme|adr|comment)\b/i],
  ["chore", /^(chore|build|ci|deps?)\b|\b(bump|upgrade|deps|dependenc|ci|lint|config)\b/i],
];

// Typographic tells of model-written text, shown as a periodic table. n counts occurrences in the text
// userText leaves, so code is already gone and a typed -> is prose, not an operator.
export const TELLS = [
  { sym: "Em", glyph: "—", name: "em dash", count: (b) => b.split("—").length - 1 },
  { sym: "Ar", glyph: "→", name: "arrow", count: (b) => (b.match(/→|->/g) || []).length },
  { sym: "Rb", glyph: "🤖", name: "robot emoji", count: (b) => b.split("🤖").length - 1 },
  { sym: "Ck", glyph: "✅", name: "check emoji", count: (b) => b.split("✅").length - 1 },
  { sym: "Fu", glyph: "↻", name: '"follow-up"', count: (b) => (b.match(/\bfollow-ups?\b/gi) || []).length },
  { sym: "Sm", glyph: "##", name: "## Summary heading", count: (b) => (b.match(/^#{1,3}\s*summary/gim) || []).length },
];

export const PERSONAS = {
  fix: { name: "The Fixer", line: "Something broke. You were already on it." },
  feat: { name: "The Builder", line: "You shipped new things, mostly." },
  refactor: { name: "The Gardener", line: "You pulled weeds nobody else saw." },
  test: { name: "The Skeptic", line: "Trust, but write a test." },
  docs: { name: "The Librarian", line: "Future you says thanks." },
  chore: { name: "The Janitor", line: "Bumps, configs, CI. The quiet work." },
  revert: { name: "The Undertaker", line: "You buried more than you built." },
  other: { name: "The Wildcard", line: "Your titles defy classification." },
  balanced: { name: "The All-Rounder", line: "No type reached 20%." },
};
export const PLURAL = { fix: "fixes", feat: "features", refactor: "refactors", test: "tests", docs: "docs", chore: "chores", revert: "reverts", other: "unclassifiable" };

// Card rarity. Rules read only data that covers the same window for every user, and compare exact counts, so a
// line is true whenever its rule is. Percentages floor from integers: Math.floor(0.58 * 100) is 57.
const pct = (count, total) => Math.floor((count * 100) / total);
const fmt = (n) => n.toLocaleString("en-US");
export const TIERS = [
  { tier: 1, name: "Standard Issue", max: 3 },
  { tier: 2, name: "Uncommon", max: 6 },
  { tier: 3, name: "Rare", max: 9 },
  { tier: 4, name: "Holo", max: 12 },
  { tier: 5, name: "Secret Rare", max: 15 },
];
// A trait worth more needs more PRs spread over more weeks, so one busy afternoon cannot earn it.
const FLOORS = { 1: () => true, 2: (s) => s.n >= 10 && s.aw >= 4, 3: (s) => s.n >= 20 && s.aw >= 6, 5: (s) => s.n >= 40 && s.aw >= 12 };
// Table order breaks ties, within a family and on the card. `rule` is the plain-words version printed in the README.
export const TRAITS = [
  { id: "perfectRun", family: "landed", name: "Perfect Run", points: 5, rule: "every PR merged, and PRs opened in at least 80% of weeks", when: (s) => s.m === s.n && s.aw * 5 >= s.wsf * 4, line: () => "All merged. Opened most weeks." },
  { id: "flawless", family: "landed", name: "Flawless", points: 3, rule: "every PR merged", when: (s) => s.m === s.n, line: () => "Everything you opened got merged." },
  { id: "cuttingRoom", family: "landed", name: "Cutting Room", points: 2, rule: "more PRs closed unmerged than merged", when: (s) => s.c > s.m, line: () => "More PRs closed than merged." },
  { id: "blinkMerge", family: "pace", name: "Blink Merge", points: 2, rule: "a PR merged under 10 seconds after it was opened", when: (s) => s.m >= 1 && s.fastest < 10, line: (s) => { const k = Math.max(1, Math.ceil(s.fastest)); return `A PR merged within ${k} second${k === 1 ? "" : "s"}.`; } },
  { id: "expressLane", family: "pace", name: "Express Lane", points: 2, rule: "10 or more merges, with a median time to merge under 1 hour", when: (s) => s.m >= 10 && s.median < 1, line: () => "Typical PR merged inside an hour." },
  { id: "slowCooker", family: "pace", name: "Slow Cooker", points: 2, rule: "10 or more merges, with a median time to merge of 72 hours or more", when: (s) => s.m >= 10 && s.median >= 72, line: (s) => `Typical PR took at least ${Math.floor(s.median / 24)} days.` },
  { id: "nightShift", family: "clock", name: "Night Shift", points: 5, rule: "at least 25% of PRs opened from 2 to 5am", when: (s) => s.night * 4 >= s.n, line: (s) => `${pct(s.night, s.n)}% of PRs opened 2 to 5am.` },
  { id: "neverSleeps", family: "clock", name: "Never Sleeps", points: 3, rule: "100 or more PRs, with at least 2% of them opened in every hour of the day", when: (s) => s.n >= 100 && s.H.every((h) => h * 50 >= s.n), line: () => "PRs opened in all 24 hours." },
  { id: "witchingHour", family: "clock", name: "Witching Hour", points: 3, rule: "at least 10% of PRs opened from 2 to 5am", when: (s) => s.night * 10 >= s.n, line: (s) => `${pct(s.night, s.n)}% of PRs opened 2 to 5am.` },
  { id: "weekendsOnly", family: "week", name: "Weekends Only", points: 5, rule: "every PR opened on a Saturday or Sunday", when: (s) => s.wk === s.n, line: () => "Every PR opened on a weekend." },
  { id: "weekender", family: "week", name: "Weekender", points: 2, rule: "at least 40% of PRs opened on a Saturday or Sunday", when: (s) => s.wk * 10 >= s.n * 4, line: (s) => `${pct(s.wk, s.n)}% of PRs opened on weekends.` },
  { id: "offSwitch", family: "week", name: "Off Switch", points: 2, rule: "50 or more PRs, none opened on a weekend", when: (s) => s.n >= 50 && s.wk === 0, line: () => "Not one weekend PR all year." },
  { id: "tourist", family: "repos", name: "Tourist", points: 3, rule: "at least one repo for every two PRs", when: (s) => s.repos * 2 >= s.n, line: (s) => `${fmt(s.repos)} repos for ${fmt(s.n)} PRs.` },
  { id: "homebody", family: "repos", name: "Homebody", points: 2, rule: "20 or more PRs, all in one repo", when: (s) => s.n >= 20 && s.repos === 1, line: () => "One repo all year. It knows you well." },
  { id: "nomad", family: "repos", name: "Nomad", points: 2, rule: "PRs in 25 or more repos", when: (s) => s.repos >= 25, line: (s) => `PRs in ${fmt(s.repos)} repos.` },
  { id: "demolisher", family: "net", name: "Demolisher", points: 5, rule: "40 or more merges that deleted at least twice the lines they added, with half or more of them deleting more than they added", when: (s) => s.m >= 40 && s.mDel > 0 && s.mDel >= 2 * s.mAdd && s.netNeg * 2 >= s.m, line: () => "Merges deleted 2x+ their additions." },
  { id: "netDeleter", family: "net", name: "Net Deleter", points: 3, rule: "20 or more merges that deleted more lines than they added, with half or more of them deleting more than they added", when: (s) => s.m >= 20 && s.mDel > s.mAdd && s.netNeg * 2 >= s.m, line: () => "Net deletions across merged PRs." },
  { id: "ctrlZ", family: "undo", name: "Ctrl+Z", points: 2, rule: "3 or more revert PRs, and at least one PR in 20 a revert", when: (s) => s.rv >= 3 && s.rv * 20 >= s.n, line: (s) => `Opened ${fmt(s.rv)} revert PRs.` },
  { id: "codeCritic", family: "review", name: "Code Critic", points: 3, rule: "reviewed 20 or more PRs, at least twice as many as you opened", when: (s) => s.reviewed >= 20 && s.reviewed >= 2 * s.n, line: () => "Reviewed 2x+ what you opened." },
  { id: "secondPair", family: "review", name: "Second Pair", points: 2, rule: "reviewed 20 or more PRs, more than you opened", when: (s) => s.reviewed >= 20 && s.reviewed > s.n, line: () => "Reviewed more than you opened." },
  { id: "soloAct", family: "solo", name: "Solo Act", points: 2, rule: "10 or more merges, at least 80% with no review from another person", when: (s) => s.m >= 10 && s.unrev * 5 >= s.m * 4, line: (s) => `${pct(s.unrev, s.m)}% of merges, no human review.` },
  { id: "peerReviewed", family: "solo", name: "Peer Reviewed", points: 1, rule: "10 or more merges, at least 80% reviewed by another person", when: (s) => s.m >= 10 && (s.m - s.unrev) * 5 >= s.m * 4, line: (s) => `${pct(s.m - s.unrev, s.m)}% of merges had human review.` },
  { id: "ghostwritten", family: "signed", name: "Ghostwritten", points: 3, rule: "every PR carries an agent signature", when: (s) => s.signed === s.n, line: () => "Every PR has an agent signature." },
  { id: "collector", family: "signed", name: "Collector", points: 3, rule: "3 or more different agents each signed 3 or more PRs", when: (s) => s.k >= 3, line: (s) => `PRs signed by ${s.k} different agents.` },
  { id: "unsigned", family: "signed", name: "Unsigned", points: 1, rule: "10 or more PRs, none with an agent signature", when: (s) => s.n >= 10 && s.signed === 0, line: () => "No agent signatures found." },
  { id: "specialist", family: "type", name: "Specialist", points: 3, rule: "at least 90% of PRs share your persona's type (The Wildcard and The All-Rounder never count)", when: (s) => s.top && s.top.n * 10 >= s.n * 9, line: (s) => `${pct(s.top.n, s.n)}% of your PRs were ${PLURAL[s.top.type]}.` },
  { id: "houseStyle", family: "type", name: "House Style", points: 2, rule: "at least 60% of PRs share your persona's type (The Wildcard and The All-Rounder never count)", when: (s) => s.top && s.top.n * 10 >= s.n * 6, line: (s) => `${pct(s.top.n, s.n)}% of your PRs were ${PLURAL[s.top.type]}.` },
  { id: "blankPage", family: "words", name: "Blank Page", points: 2, rule: "20 or more PRs, under 5 description words per PR", when: (s) => s.n >= 20 && s.descWords < 5 * s.n, line: () => "Under 5 words of your own per PR." },
  { id: "cleanProse", family: "words", name: "Clean Prose", points: 2, rule: "2,000 or more description words, with no em dash", when: (s) => s.descWords >= 2000 && s.emDashes === 0, line: () => "No em dashes in your own writing." },
  { id: "ironStreak", family: "rhythm", name: "Iron Streak", points: 3, rule: "a merge every day for 30 or more days in a row", when: (s) => s.streak >= 30, line: (s) => `${fmt(s.streak)} days in a row with a merge.` },
  { id: "metronome", family: "rhythm", name: "Metronome", points: 2, rule: "25 or more PRs, opened in at least 70% of weeks", when: (s) => s.n >= 25 && s.aw * 10 >= s.wsf * 7, line: (s) => `PRs opened in ${s.aw} of ${s.wsf} weeks.` },
  { id: "smallBatch", family: "fallback", name: "Small Batch", points: 1, rule: "1 to 24 PRs", when: (s) => s.n >= 1 && s.n < 25, line: (s) => `${fmt(s.n)} PR${s.n === 1 ? "" : "s"}. Presumably artisanal.` },
  { id: "steady", family: "fallback", name: "Steady Hands", points: 1, rule: "25 or more PRs, and no trait worth 2 or more points", when: (s) => s.n >= 25 && !s.extreme, line: () => "No extremes. Respect." },
];

export function rarity(story) {
  const t = story.totals, H = story.clock.hours, type = story.persona.type;
  const s = {
    n: t.opened, m: t.merged, c: t.closedUnmerged, repos: t.repos, reviewed: t.reviewed,
    mAdd: t.mergedAdditions, mDel: t.mergedDeletions, netNeg: t.netNegativeMerged, unrev: t.unreviewedMerged,
    H, night: H[2] + H[3] + H[4], wk: story.clock.weekend, rv: story.graveyard.reverts,
    fastest: story.speed.fastestSeconds, median: story.speed.medianHoursRaw,
    aw: story.calendar.activeWeeks, wsf: story.calendar.weeksSoFar, streak: story.calendar.streak,
    signed: story.agents.signed, k: story.agents.by.filter((a) => a.n >= 3).length,
    top: type !== "other" && story.types.find((x) => x.type === type),
    descWords: story.slop.descWords, emDashes: story.slop.emDashes,
  };
  if (!s.n) return null;
  const earns = (x) => x.when(s) && FLOORS[x.points](s);
  s.extreme = TRAITS.some((x) => x.points >= 2 && earns(x));
  const best = new Map();
  for (const x of TRAITS) if (earns(x) && !(best.get(x.family)?.points >= x.points)) best.set(x.family, x);
  const shown = [...best.values()].sort((a, b) => b.points - a.points || TRAITS.indexOf(a) - TRAITS.indexOf(b)).slice(0, 3);
  const score = shown.reduce((n, x) => n + x.points, 0), { tier, name } = TIERS.find((x) => score <= x.max);
  return { tier, name, score, traits: shown.map((x) => ({ id: x.id, name: x.name, points: x.points, line: x.line(s) })) };
}

const REAL = new Set(TYPES.map(([k]) => k));
// A revert found only after a tag is stripped would not be in the graveyard's own /^revert/ count.
const AFTER_STRIP = new Set([...REAL].filter((k) => k !== "revert"));
const ALIASES = { feature: "feat", bug: "fix", hotfix: "fix", perf: "refactor", build: "chore", ci: "chore", deps: "chore", doc: "docs", tests: "test" };
function conventional(title, allowed) {
  const m = title.match(/^(\w+)(\([^)]*\))?!?:/);
  if (!m) return null;
  const k = ALIASES[m[1].toLowerCase()] || m[1].toLowerCase();
  return allowed.has(k) ? k : null;
}
// "[ty] " or "editor: ": a tag naming the part of the code, in front of the real title.
const AREA = /^(?:\[[^\]]*\]\s*|[\w./@-]+:\s+(?=\S))/;
// A verb ends where the word ends, so "Use-after-free" and "Keep-alive" are not the verbs "use" and "keep".
const END = "(?![\\w'’-])";
const VERBS = [
  ["fix", new RegExp(`^(?!(don['’]?t|do not)\\s+merge\\b)(make sure|avoid|prevent|skip|correct|restore|preserve|handle|don['’]?t|do not|ensure|guard|resolve|repair|respect|keep)${END}`, "i")],
  ["refactor", new RegExp(`^(optimi[sz]e|cache|reuse|speed|defer|improve|reduce|consolidate|use|replace|store|make)${END}`, "i")],
  ["feat", new RegExp(`^(allow|expose|show|infer|render|list|warn|display|accept|create)${END}`, "i")],
  ["chore", new RegExp(`^(update|bump|rollup|sync|migrate)${END}|^release\\s+v?\\d+\\.\\d|\\bsubtree update\\b`, "i")],
];

// Conventional prefix, then keywords anywhere. Only a title those miss gets its area tags stripped (after which
// only a conventional prefix counts: the start-only keywords would read the word after a tag) and a leading verb.
export function classify(title) {
  const k = conventional(title, REAL);
  if (k) return k;
  for (const [t, re] of TYPES) if (re.test(title)) return t;
  let rest = title;
  for (let i = 0; i < 2; i++) {
    const r = rest.replace(AREA, "");
    if (r === rest) break;
    rest = r;
    const c = conventional(rest, AFTER_STRIP);
    if (c) return c;
  }
  return VERBS.find(([, re]) => re.test(rest))?.[0] || "other";
}

// A filled-in template keeps its headings and boxes, so lines compare with tick state and spacing ignored.
const normLine = (s) => s.trim().replace(/\s+/g, " ").replace(/^([-*+]) \[[ xX]\]/, "$1 [ ]");
// HTML comments never render, and fenced code is code, so neither is prose the user wrote.
const proseLines = (text) => text.replace(/\r/g, "").replace(/<!--[\s\S]*?(-->|$)/g, "").replace(/^ {0,3}(```|~~~)[\s\S]*?(^ {0,3}\1|(?![\s\S]))/gm, "").split("\n");
export const templateLines = (templates = []) => new Set(templates.flatMap(proseLines).map(normLine).filter(Boolean));

// With fewer bodies, 30% is one or two PRs, so a line the user happened to write twice would vanish.
export const REPEAT_MIN_PRS = 10;
export const REPEAT_SHARE = 0.3;

// The prose of each body the user wrote: their repo's template lines, lines repeated across their own PRs and code removed.
export function userText(bodies, templatesFor = () => new Set()) {
  const kept = bodies.map((b, i) => proseLines(b || "").filter((l) => !templatesFor(i).has(normLine(l))));
  const filled = kept.filter((ls) => ls.some((l) => l.trim()));
  const seen = new Map();
  for (const ls of filled) for (const l of new Set(ls.map(normLine).filter(Boolean))) seen.set(l, (seen.get(l) || 0) + 1);
  const repeated = filled.length < REPEAT_MIN_PRS ? new Set() : new Set([...seen].filter(([, n]) => n >= REPEAT_SHARE * filled.length).map(([l]) => l));
  return kept.map((ls) => ls.filter((l) => !repeated.has(normLine(l))).join("\n").replace(/(`+)[^\n]*?\1/g, " "));
}
export const wordCount = (t) => t.split(/\s+/).filter(Boolean).length;

export function slopScore(body) {
  if (!body) return { score: 0, hits: [] };
  const lower = body.toLowerCase();
  const words = Math.max(1, body.split(/\s+/).length);
  const hits = [];
  let raw = 0;
  for (const [phrase, w] of SLOP) {
    const n = lower.split(phrase).length - 1;
    if (n) { hits.push(phrase); raw += n * w; }
  }
  const headers = (body.match(/^#{2,3} /gm) || []).length;
  raw += Math.max(0, headers - 2);
  // Per 100 words, with a floor so a two-line body with one em dash does not win.
  return { score: Math.round((raw * 100) / Math.max(words, 120)), hits };
}

// The first signature in table order that matches names the agent: every signature of the first harness (Claude Code)
// before any of the next, then Copilot, Cursor and Devin. A weak signature counts only when no other one matches.
// Text is the PR body and commit messages; a committer signature is checked against the commit authors' and
// committers' logins.
function agentOf(pr) {
  const commits = (pr.commits?.nodes || []).map((n) => n.commit);
  const text = [pr.body || "", ...commits.map((c) => c.message)].join("\n");
  const logins = commits.flatMap((c) => [c.author?.user?.login, c.committer?.user?.login]).filter((l) => typeof l === "string");
  const hit = (s) => (s.where === "text" ? s.re.test(text) : s.where === "branch" ? s.re.test(pr.headRefName || "") : logins.some((l) => s.re.test(l)));
  return (ALL_SIGNATURES.find((s) => !s.weak && hit(s)) ?? ALL_SIGNATURES.find((s) => s.weak && hit(s)))?.name ?? null;
}

function localParts(isoString, timeZone) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(new Date(isoString)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), weekday: p.weekday };
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function repoLabel(pr) {
  return { name: pr.repository.nameWithOwner, private: pr.repository.isPrivate };
}

// Mon to Fri from 1 Jan up to today (or 31 Dec for a past year). Public holidays are not excluded.
export function workdaysSoFar(year, now) {
  const end = Math.min(Date.UTC(year, 11, 31), Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  let n = 0;
  for (let d = Date.UTC(year, 0, 1); d <= end; d += 86400000) { const w = new Date(d).getUTCDay(); if (w > 0 && w < 6) n++; }
  return n;
}

// The user's year is cut on their own clock, because GitHub is searched by UTC day with a day either side.
export const inYear = (p, year, timeZone) => { const t = Date.parse(p.createdAt); return t >= yearStart(year, timeZone) && t < yearStart(year + 1, timeZone); };

// Lines a person wrote. Folder rules match directory segments only, so a file named `dist` still counts.
const LOCKFILES = new Set(["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "go.sum", "go.work.sum", "packages.lock.json", "gradle.lockfile", "package.resolved", "cartfile.resolved", ".pnp.cjs"]);
const SKIP_DIRS = new Set(["node_modules", "bower_components", "vendor", "third_party", "pods", ".venv", "venv", "site-packages", "dist", "compiled", ".next", "coverage", "htmlcov", ".yarn", "__snapshots__", "__generated__", "generated", "__fixtures__", "testdata", "cassettes"]);
const NOT_WRITTEN = /(\.lockb?|\.snap|\.min\.js|\.min\.css|\.map|\.bundle\.js|\.chunk\.js|\.pb\.(go|cc|h|ts)|_pb\.js|_pb\.d\.ts|_pb2\.py|_pb2_grpc\.py|\.g\.dart|\.freezed\.dart|\.designer\.cs|\.pbxproj|\.xib|\.storyboard|\.jsonl?|\.ndjson|\.geojson|\.csv|\.tsv|\.svg|\.ipynb|\.log)$|\.lock\.(ya?ml|hcl)$|\.generated\.|\.gen\.|^zz_generated\./;
export function isWritten(path) {
  const dirs = path.toLowerCase().split("/"), name = dirs.pop();
  if (LOCKFILES.has(name) || NOT_WRITTEN.test(name) || dirs.some((d) => SKIP_DIRS.has(d))) return false;
  return !name.endsWith(".txt") || name === "cmakelists.txt";
}
const total = (files, k) => files.reduce((n, f) => n + f[k], 0);
export function counted(p) {
  const all = p.files || [], kept = all.filter((f) => isWritten(f.path));
  return { additions: total(kept, "additions"), deletions: total(kept, "deletions"), files: kept.length, dropped: all.length - kept.length };
}
// The most counted additions p could have, given the lines its list has not shown yet.
export const upper = (p) => (p.files ? counted(p).additions + Math.max(0, p.additions - total(p.files, "additions")) : p.additions);
// GitHub ends a file list at 3,000 files with hasNextPage false, so a list that says it is complete can still miss lines.
const fullyRead = (p) => p.filesComplete === true && Array.isArray(p.files) && total(p.files, "additions") === p.additions && total(p.files, "deletions") === p.deletions;
// Most added lines, then most deleted, then the first listed.
const largest = (xs, size) => xs.reduce((best, x) => { if (!best) return x; const [a, d] = size(x), [ba, bd] = size(best); return a > ba || (a === ba && d > bd) ? x : best; }, undefined);

// The PR with the most counted additions, only when no PR whose list is not fully read could still beat it.
export function biggestOf(merged) {
  const leader = largest(merged.filter((p) => fullyRead(p) && counted(p).additions > 0), (p) => { const c = counted(p); return [c.additions, c.deletions]; });
  // At least the leader's count, because an exact tie could still win on deleted lines.
  const blocks = leader ? (u) => u >= counted(leader).additions : (u) => u > 0;
  const blockers = merged.filter((p) => !fullyRead(p) && blocks(upper(p))).sort((a, b) => upper(b) - upper(a));
  return { pr: blockers.length ? null : leader ?? null, blockers };
}

// Strips everything identifying about private repos before the story is written to disk,
// so index.html is safe to share even though the browser can't un-hide anything.
export function redactPrivate(story) {
  const s = structuredClone(story);
  const hide = (o) => { if (o && o.repo?.private) { o.title = null; o.url = null; o.quote = null; o.repo = { name: "private", private: true }; } return o; };
  hide(s.speed.fastest); hide(s.speed.slowest); hide(s.biggest); hide(s.mostDiscussed);
  s.graveyard.revertTitles = s.graveyard.revertTitles.map(hide);
  s.repos = s.repos.map((r) => (r.private ? { name: "private", private: true, n: r.n } : r));
  return s;
}

export function buildStory({ viewer, prs: fetched, reviewedCount = 0, reviewedAuthors = null, local = null, presence = null, templates = {}, year, timeZone = "UTC", now = new Date() }) {
  const prs = fetched.filter((p) => inYear(p, year, timeZone));
  const workdays = workdaysSoFar(year, now);
  const merged = prs.filter((p) => p.mergedAt);
  const closed = prs.filter((p) => !p.mergedAt && p.state === "CLOSED");

  // Daily merges across the whole year, for the skyline.
  const start = Date.UTC(year, 0, 1);
  const days = Math.round((Date.UTC(year + 1, 0, 1) - start) / 86400000);
  const daily = Array(days).fill(0);
  for (const p of merged) {
    const d = localParts(p.mergedAt, timeZone).date;
    const i = Math.round((Date.parse(d + "T00:00:00Z") - start) / 86400000);
    if (i >= 0 && i < days) daily[i]++;
  }
  const openedDaily = Array(days).fill(0), closedDaily = Array(days).fill(0);
  for (const p of prs) {
    const i = Math.round((Date.parse(localParts(p.createdAt, timeZone).date + "T00:00:00Z") - start) / 86400000);
    if (i < 0 || i >= days) continue;
    openedDaily[i]++;
    if (!p.mergedAt && p.state === "CLOSED") closedDaily[i]++;
  }
  // Weekly buckets from 1 Jan up to today; the last one can be short, so it carries its day count.
  const today = localParts(now.toISOString(), timeZone).date;
  const todayIdx = Math.min(days - 1, Math.round((Date.parse(today + "T00:00:00Z") - start) / 86400000));
  const weeks = Array.from({ length: Math.floor(todayIdx / 7) + 1 }, (_, w) => {
    const from = w * 7, to = Math.min(todayIdx + 1, from + 7), sum = (xs) => xs.slice(from, to).reduce((a, b) => a + b, 0);
    return { opened: sum(openedDaily), closed: sum(closedDaily), days: to - from };
  });
  const activeWeeks = weeks.filter((w) => w.opened > 0).length;
  const weeksSoFar = weeks.filter((w, i) => w.days === 7 || (i === weeks.length - 1 && w.opened > 0)).length;
  const bestIdx = daily.indexOf(Math.max(...daily));
  let streak = 0, run = 0;
  for (const n of daily) { run = n ? run + 1 : 0; streak = Math.max(streak, run); }
  const activeDays = daily.filter(Boolean).length;

  // When PRs get opened.
  const hours = Array(24).fill(0);
  const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const weekdays = Array(7).fill(0);
  let weekend = 0;
  for (const p of prs) {
    const lp = localParts(p.createdAt, timeZone);
    hours[lp.hour]++;
    weekdays[WEEK.indexOf(lp.weekday)]++;
    if (lp.weekday === "Sat" || lp.weekday === "Sun") weekend++;
  }
  const share = (from, to) => hours.slice(from, to).reduce((a, b) => a + b, 0) / Math.max(1, prs.length);
  const night = share(22, 24) + share(0, 5);
  const early = share(5, 9);
  const peakHour = hours.indexOf(Math.max(...hours));
  const clock = night >= 0.2 ? { name: "Night Owl", line: `${Math.round(night * 100)}% of your PRs were opened between 10pm and 5am.` }
    : early >= 0.2 ? { name: "Early Bird", line: `${Math.round(early * 100)}% of your PRs were opened before 9am.` }
    : { name: peakHour < 12 ? "Morning Shipper" : peakHour < 17 ? "Afternoon Shipper" : "Evening Shipper", line: `Your busiest hour was ${peakHour}:00.` };

  // PR types and the persona that falls out of them.
  const typeCounts = {};
  for (const p of prs) { const t = classify(p.title); typeCounts[t] = (typeCounts[t] || 0) + 1; }
  const types = Object.entries(typeCounts).sort((a, b) => b[1] - a[1]).map(([type, n]) => ({ type, n, pct: Math.round((n / Math.max(1, prs.length)) * 100) }));
  // A persona needs 20% of PRs. The Wildcard is for a year where no title has a type at all.
  const top = types.find((t) => t.type !== "other");
  const topType = !top ? "other" : top.n * 5 >= prs.length ? top.type : "balanced";
  const topReal = top ? top.type : "other";

  // Speed.
  const mergeHours = merged.map((p) => (Date.parse(p.mergedAt) - Date.parse(p.createdAt)) / 3600000);
  const byMergeTime = merged.map((p, i) => ({ p, h: mergeHours[i] })).sort((a, b) => a.h - b.h);
  const fastestSeconds = merged.length ? Math.min(...merged.map((p) => (Date.parse(p.mergedAt) - Date.parse(p.createdAt)) / 1000)) : null;
  // Any review node counts, whatever its state. One with no author (a deleted account) counts as a person's.
  const humanReview = (r) => !r.author || (r.author.login !== viewer.login && isPerson(r.author));
  const humanReviewed = (p) => (p.reviews?.nodes || []).some(humanReview);
  const reviewedBy = (p) => (humanReviewed(p) ? "person" : (p.reviews?.nodes || []).some((r) => r.author.login !== viewer.login) ? "bot" : null);
  const pick = (x) => x && { title: x.p.title, hours: Math.round(x.h * 100) / 100, reviewedBy: reviewedBy(x.p), repo: repoLabel(x.p), url: x.p.url };

  // Biggest PR: counted lines when the file lists prove it is the biggest, otherwise the raw biggest with raw numbers.
  const { pr: proven } = biggestOf(merged), rawBiggest = largest(merged, (p) => [p.additions, p.deletions]), c = proven && counted(proven);
  const biggest = proven ? { p: proven, additions: c.additions, deletions: c.deletions, files: c.files, filtered: c.dropped > 0 || proven !== rawBiggest }
    : rawBiggest && { p: rawBiggest, additions: rawBiggest.additions, deletions: rawBiggest.deletions, files: rawBiggest.changedFiles, filtered: false };

  // Repos.
  const repoCounts = new Map();
  for (const p of prs) {
    const k = p.repository.nameWithOwner;
    const r = repoCounts.get(k) || { ...repoLabel(p), n: 0 };
    r.n++;
    repoCounts.set(k, r);
  }
  const repos = [...repoCounts.values()].sort((a, b) => b.n - a.n);

  // Agents in the PRs.
  const agentCounts = {};
  let agentPrs = 0, signedPrs = 0, inLoopOnly = 0;
  const withAgent = new Set();
  for (const p of prs) {
    const a = agentOf(p);
    if (a) { signedPrs++; agentCounts[a] = (agentCounts[a] || 0) + 1; }
    const loop = !a && agentInLoop(p, presence);
    if (loop) inLoopOnly++;
    if (a || loop) { agentPrs++; withAgent.add(p); }
  }
  const signers = Object.entries(agentCounts).sort((a, b) => b[1] - a[1]).map(([agent, n]) => ({ agent, n }));
  // The slide labels every segment, so signers past the top three share one.
  const shown = signers.length > 3 ? [...signers.slice(0, 3), { agent: "other agents", n: signers.slice(3).reduce((t, x) => t + x.n, 0) }] : signers;
  const ring = [
    ...shown.map(({ agent, n }) => ({ kind: "signed", agent, n })),
    { kind: "prompted", n: inLoopOnly },
    { kind: "none", n: prs.length - agentPrs },
  ].filter((x) => x.n > 0);

  // Slop.
  const repoTemplates = new Map(Object.entries(templates).map(([k, ts]) => [k, templateLines(ts)]));
  const written = userText(prs.map((p) => p.body), (i) => repoTemplates.get(prs[i].repository.nameWithOwner) || new Set());
  const allTells = TELLS.map((t) => ({ sym: t.sym, glyph: t.glyph, name: t.name, n: written.reduce((s, b) => s + t.count(b), 0) }));
  const emDashes = allTells.find((t) => t.sym === "Em").n;
  const tells = allTells.filter((t) => t.n > 0);
  const descWords = written.reduce((n, b) => n + wordCount(b), 0);

  // Bots and arguments.
  const botCounts = Object.create(null);
  let botComments = 0, humanComments = 0;
  for (const p of prs) {
    for (const c of [...(p.comments?.nodes || []), ...(p.reviews?.nodes || [])]) {
      const login = c.author?.login || "ghost";
      if (login === viewer.login) continue;
      if (!isPerson(c.author)) { botComments++; const k = KNOWN_BOTS.test(login) ? login.replace(/\[bot\]$/, "") : "a custom bot"; botCounts[k] = (botCounts[k] || 0) + 1; }
      else humanComments++;
    }
  }

  // Who reviewed the user's PRs. Only a typed User is named, so old data cannot name an app isBot misses.
  const reviewers = Object.create(null);
  let collabPrs = 0, collabAgentPrs = 0, unnamed = false;
  for (const p of prs) {
    if (!humanReviewed(p)) continue;
    collabPrs++;
    if (withAgent.has(p)) collabAgentPrs++;
    const named = new Set();
    for (const r of p.reviews.nodes) {
      if (!humanReview(r)) continue;
      if (r.author?.__typename === "User" && typeof r.author.login === "string" && LOGIN.test(r.author.login)) named.add(r.author.login);
      else unnamed = true;
    }
    for (const login of named) reviewers[login] = (reviewers[login] || 0) + 1;
  }
  const backOf = (login) => (reviewedAuthors && Object.hasOwn(reviewedAuthors, login) ? reviewedAuthors[login] : 0);
  const topReviewers = Object.entries(reviewers).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 3).map(([login, n]) => ({ login, n, back: backOf(login) }));

  const mostDiscussed = [...prs].sort((a, b) => (b.comments?.totalCount || 0) + (b.reviews?.totalCount || 0) - ((a.comments?.totalCount || 0) + (a.reviews?.totalCount || 0)))[0];

  const reverts = prs.filter((p) => /^revert\b/i.test(p.title));
  const logsSince = presence?.since ? localDate(presence.since, timeZone) : null;

  const story = {
    year,
    viewer: { login: viewer.login, name: viewer.name || viewer.login, avatarUrl: viewer.avatarUrl },
    totals: {
      opened: prs.length, merged: merged.length, closedUnmerged: closed.length, open: prs.filter((p) => p.state === "OPEN").length,
      mergeRate: prs.length ? Math.round((merged.length / prs.length) * 100) : 0,
      additions: prs.reduce((n, p) => n + p.additions, 0), deletions: prs.reduce((n, p) => n + p.deletions, 0),
      reviewed: reviewedCount, repos: repos.length,
      mergedAdditions: merged.reduce((n, p) => n + p.additions, 0), mergedDeletions: merged.reduce((n, p) => n + p.deletions, 0),
      netNegativeMerged: merged.filter((p) => p.deletions > p.additions).length, unreviewedMerged: merged.filter((p) => !humanReviewed(p)).length,
      workdays, perWorkday: workdays ? Math.round((prs.length / workdays) * 10) / 10 : 0,
    },
    calendar: { daily, openedDaily, closedDaily, today, weeks, best: { date: new Date(start + bestIdx * 86400000).toISOString().slice(0, 10), n: daily[bestIdx] }, streak, activeDays, activeWeeks, weeksSoFar },
    clock: { hours, weekdays, weekend, ...clock },
    types, persona: { type: topType, ...PERSONAS[topType], pct: types.find((x) => x.type === topReal)?.pct ?? 0, floorPct: prs.length ? pct(typeCounts[topReal] || 0, prs.length) : 0, kinds: PLURAL[topReal] },
    speed: {
      medianHours: mergeHours.length ? Math.round(median(mergeHours) * 10) / 10 : null,
      medianHoursRaw: median(mergeHours), fastestSeconds,
      under1h: mergeHours.filter((h) => h < 1).length,
      fastest: pick(byMergeTime[0]),
      slowest: pick(byMergeTime[byMergeTime.length - 1]),
    },
    biggest: biggest && { title: biggest.p.title, additions: biggest.additions, deletions: biggest.deletions, deletionShare: biggest.additions + biggest.deletions ? Math.round((biggest.deletions / (biggest.additions + biggest.deletions)) * 1000) / 1000 : 0, files: biggest.files, filtered: biggest.filtered, reviewedBy: reviewedBy(biggest.p), repo: repoLabel(biggest.p), url: biggest.p.url },
    repos: repos.slice(0, 8),
    otherRepoPrs: repos.slice(8).reduce((n, r) => n + r.n, 0),
    agents: {
      prs: agentPrs, pct: prs.length ? Math.round((agentPrs / prs.length) * 100) : 0,
      signed: signedPrs, signedPct: prs.length ? Math.round((signedPrs / prs.length) * 100) : 0, inLoopOnly, windowHours: PRESENCE_WINDOW_MS / 3600000,
      // Before the first log line only signed PRs can count as agent PRs, so the slide says when logs start.
      logsFrom: logsSince && logsSince > `${year}-01-01` && logsSince <= `${year}-12-31` ? sinceDay(logsSince) : null,
      by: signers,
      ring,
      local,
    },
    slop: { emDashes, descWords, tells, meter: slopMeter(tells, descWords) },
    bots: { comments: botComments, humanComments, share: botShare(botComments, humanComments), top: Object.entries(botCounts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([login, n]) => ({ login, n })) },
    collab: { people: Object.keys(reviewers).length, prs: collabPrs, agentPrs: collabAgentPrs, backKnown: reviewedAuthors != null, unnamed, top: topReviewers },
    mostDiscussed: mostDiscussed && { title: mostDiscussed.title, comments: (mostDiscussed.comments?.totalCount || 0) + (mostDiscussed.reviews?.totalCount || 0), repo: repoLabel(mostDiscussed), url: mostDiscussed.url },
    graveyard: { closed: closed.length, reverts: reverts.length, revertTitles: reverts.slice(0, 3).map((p) => ({ title: p.title, repo: repoLabel(p) })) },
  };
  story.rarity = rarity(story);
  return story;
}
