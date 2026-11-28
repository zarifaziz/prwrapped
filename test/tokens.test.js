// The token slide: the comparison ladder is true for every count, the page gets counts only, and the bar, its
// legend and the headline are one set of numbers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { analogy, multiple, LADDER, LAP, MARATHON, DAY, EARTH, MOON_RETURN, BIG_BANG } from "../src/tokens.js";
import { summariseAgents, readWindow } from "../src/agents.js";
import { buildStory } from "../src/stats.js";
import { T, result, session, tokens as row } from "./harness/fixtures/helpers.js";

// ---------- the ladder ----------

const say = (n) => { const a = analogy(n); return `${a.line} ${a.tail}`; };

test("the constants are the published figures", () => {
  assert.deepEqual({ LAP, MARATHON, DAY, EARTH, MOON_RETURN, BIG_BANG }, {
    LAP: 400n, MARATHON: 42195n, DAY: 86400n, EARTH: 40075017n, MOON_RETURN: 2n * 384400n * 1000n, BIG_BANG: 14000000000n,
  });
});

test("one line per size of count, switching exactly where the next comparison first reaches 1", () => {
  assert.deepEqual([1, 399, 400, 1486, 42194, 42195, 657501, 999999, 1000000, 9027602, 40075016, 40075017, 265467005, 768799999, 768800000, 1500000000, 7432118904, 13999999999, 14000000000, 27999999999, 28000000000, 987654321098].map(say), [
    "At one token a metre, that is less than one lap of a running track. Barely warmed up.",
    "At one token a metre, that is less than one lap of a running track. Barely warmed up.",
    "At one token a metre, that is 1 lap of a running track. A light jog.",
    "At one token a metre, that is 3.7 laps of a running track. A light jog.",
    "At one token a metre, that is 105 laps of a running track. A light jog.",
    "At one token a metre, that is 1 marathon. No medal, though.",
    "At one token a metre, that is 15 marathons. No medal, though.",
    "At one token a metre, that is 23 marathons. No medal, though.",
    "Read out at one token a second, that takes 11 full days. No sleeping.",
    "Read out at one token a second, that takes 104 full days. No sleeping.",
    "Read out at one token a second, that takes 463 full days. No sleeping.",
    "At one token a metre, that is 1 lap of the Earth. The long way round.",
    "At one token a metre, that is 6.6 laps of the Earth. The long way round.",
    "At one token a metre, that is 19 laps of the Earth. The long way round.",
    "At one token a metre, that is to the Moon and back once. No flag was planted.",
    "At one token a metre, that is to the Moon and back 1.9 times. No flag was planted.",
    "At one token a metre, that is to the Moon and back 9.6 times. No flag was planted.",
    "At one token a metre, that is to the Moon and back 18 times. No flag was planted.",
    "That is more tokens than there have been years since the Big Bang. The universe got more done.",
    "That is more tokens than there have been years since the Big Bang. The universe got more done.",
    "That is 2 tokens for every year since the Big Bang. The universe got more done.",
    "That is 70 tokens for every year since the Big Bang. The universe got more done.",
  ]);
});

test("a multiple is never rounded up: one decimal under 10, whole from 10", () => {
  assert.deepEqual([[399, 400n], [400, 400n], [799, 400n], [3999, 400n], [4000, 400n], [4399, 400n], [1234567, 400n], [9007199254740991, 7n]].map(([n, unit]) => multiple(n, unit)),
    ["0.9", "1", "1.9", "9.9", "10", "10", "3,086", "1,286,742,750,677,284"]);
});

// What each line claims, read back out of its text and checked against the count with whole-number maths.
const CLAIMS = [
  [/^At one token a metre, that is less than one lap of a running track\.$/, (n) => n < LAP],
  [/^At one token a metre, that is ([\d,.]+) laps? of a running track\.$/, (n, x) => holds(n, x, LAP)],
  [/^At one token a metre, that is ([\d,.]+) marathons?\.$/, (n, x) => holds(n, x, MARATHON)],
  [/^Read out at one token a second, that takes ([\d,.]+) full days\.$/, (n, x) => holds(n, x, DAY)],
  [/^At one token a metre, that is ([\d,.]+) laps? of the Earth\.$/, (n, x) => holds(n, x, EARTH)],
  [/^At one token a metre, that is to the Moon and back (once|[\d,.]+ times)\.$/, (n, x) => holds(n, x === "once" ? "1" : x.replace(" times", ""), MOON_RETURN)],
  [/^That is more tokens than there have been years since the Big Bang\.$/, (n) => n > BIG_BANG - 1n],
  [/^That is ([\d,.]+) tokens for every year since the Big Bang\.$/, (n, x) => holds(n, x, BIG_BANG)],
];
// "9.6" of a unit holds when 9.6 units fit in n; the printed figure must be at least 1.
function holds(n, x, unit) {
  const [whole, tenth = "0"] = x.replace(/,/g, "").split("."), tenths = BigInt(whole) * 10n + BigInt(tenth);
  return tenths >= 10n && tenths * unit <= n * 10n;
}

test("every line is true for its count, from 1 token to a quadrillion", () => {
  // Each band's edges, then 40 counts per power of ten.
  const counts = LADDER.flatMap((b) => [b.from - 1n, b.from, b.from + 1n]).filter((n) => n > 0n);
  for (let e = 0; e < 15; e++) for (let k = 0; k < 40; k++) counts.push(BigInt(Math.floor(10 ** (e + k / 40))) + BigInt(k * 7));
  const untrue = [];
  for (const n of counts) {
    const { line, tail } = analogy(Number(n)), claim = CLAIMS.map(([re, ok]) => [line.match(re), ok]).find(([m]) => m);
    if (!claim || !claim[1](n, claim[0][1]) || !tail) untrue.push(`${n}: ${line}`);
  }
  assert.deepEqual([counts.length > 600, untrue], [true, []]);
});

test("the lines follow the copy rules: no em dash, no banned word, no number that reads as zero", () => {
  const all = [1, 400, 42195, 1000000, 40075017, 768800000, 14000000000, 28000000000].map(say).join(" ");
  assert.deepEqual([/\u2014|\bseam\b|\bnits\b|heads-up|\bshout/i.test(all), /\b0(\.0)?\b/.test(all)], [false, false]);
});

// ---------- what reaches the page ----------

const coverage = { promptsSince: null, promptsUntil: null, toolsSince: null, toolsUntil: null };
// A harness with one session on 1 Mar and one more for each token row, starting when the row does.
const harness = (id, name, rows) => result(id, name, { coverage, sessions: [session("s", { start: T("2026-03-01T00:00:00Z"), end: T("2026-03-01T00:00:00Z") }), ...rows.map((x) => session(x.sessionId, { start: x.t, end: x.t }))], tokens: rows });
const summarise = (results, year = 2026, timeZone = "UTC") => summariseAgents(results, { year, timeZone, login: "me" });

test("page data: counts that add up to the total, the agents that recorded them, the start day and the set line", async () => {
  const local = await summarise([
    harness("claude", "Claude Code", [row("2026-10-28T09:00:00Z", "a", { input: 3, output: 40, cacheRead: 5000, cacheWrite: 200 }), row("2026-11-02T09:00:00Z", "b", { output: 7 })]),
    harness("codex", "Codex", [row("2026-11-01T09:00:00Z", "c", { unsplit: 900 })]),
    harness("amp", "Amp", []),
  ]);
  assert.deepEqual(local.tokens, {
    total: 6150, input: 3, output: 47, cacheRead: 5000, cacheWrite: 200, unsplit: 900, by: ["Claude Code", "Codex"], since: "since 28 Oct",
    starts: [{ name: "Claude Code", since: "since 28 Oct" }, { name: "Codex", since: "since 1 Nov" }],
    line: "At one token a metre, that is 15 laps of a running track.", tail: "A light jog.",
  });
});

test("page data: rows outside the story year are not counted, and the start day is the user's calendar day", async () => {
  const rows = [row("2025-12-31T20:00:00Z", "old", { output: 1000 }), row("2026-01-01T03:00:00Z", "edge", { output: 50 }), row("2026-06-01T00:00:00Z", "mid", { output: 5 })];
  const get = async (year, timeZone) => { const t = (await summarise([harness("pi", "Pi", rows)], year, timeZone))?.tokens; return t && [t.total, t.since]; };
  // 03:00 UTC on 1 Jan is still 31 Dec in New York, so that session belongs to 2025 there.
  assert.deepEqual([await get(2026, "UTC"), await get(2026, "America/New_York"), await get(2025, "America/New_York")], [[55, "this year"], [5, "since 31 May"], [1050, "since 31 Dec"]]);
});

test("the logs are read from 8 hours before the year, but tokens are counted from its first moment", () => {
  const iso = (w) => Object.fromEntries(Object.entries(w).map(([k, v]) => [k, new Date(v).toISOString()]));
  assert.deepEqual(iso(readWindow(2026, "UTC")), { since: "2025-12-31T16:00:00.000Z", until: "2026-12-31T23:59:59.999Z", tokensSince: "2026-01-01T00:00:00.000Z" });
});

test("page data: no usage in any log means no token data at all", async () => {
  assert.deepEqual((await summarise([harness("amp", "Amp", []), harness("codex", "Codex", [row("2026-03-01T00:00:00Z", "z")])])).tokens, null);
});

// ---------- the slide ----------

const TEMPLATE = readFileSync(new URL("../src/story.html", import.meta.url), "utf8");
function slides(tokens, year = 2026, more = {}) {
  const story = buildStory({ viewer: { login: "me", name: "Me" }, prs: [], year, timeZone: "UTC", now: new Date("2026-11-27T00:00:00Z"),
    local: { main: "Claude Code", used: ["Claude Code"], sessions: 1, prompts: null, phrase: null, subagents: null, skills: null, tokens, ...more } });
  const start = TEMPLATE.indexOf("<script>\nconst D = ") + "<script>".length;
  const src = TEMPLATE.slice(start, TEMPLATE.indexOf("// ---------- player ----------")).replace("/*__DATA__*/null", () => JSON.stringify(story));
  return [...runInNewContext(`${src}\nS`, {})];
}
const slide = (tokens, year) => slides(tokens, year).find((s) => s.id === "tokens");
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
// starts: each agent's own first day, in the order of by. Left out, every agent starts on the headline's day.
const data = (counts, by = ["Claude Code"], since = "since 28 Oct", starts = by.map(() => since)) => {
  const c = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, unsplit: 0, ...counts }, total = c.input + c.output + c.cacheRead + c.cacheWrite + c.unsplit;
  return { total, ...c, by, since, starts: by.map((name, i) => ({ name, since: starts[i] })), ...(total ? analogy(total) : { line: "", tail: "" }) };
};
const note = (html) => { const m = html.match(/<p class="tnote">(.*?)<\/p>/s); return m ? text(m[1]) : null; };
// The bar's segments as [colour, width in %] and the legend's rows as [colour, label, count], in document order.
const bar = (html) => [...html.match(/<div class="tbar">(.*?)<\/div>/s)[1].matchAll(/<i style="width:([\d.e-]+)%;background:([^"]+)"><\/i>/g)].map((m) => [m[2], Number(m[1])]);
const legend = (html) => [...html.matchAll(/<div class="trw"><i style="background:([^"]+)"><\/i><span>([^<]+)<\/span><b>([^<]+)<\/b><\/div>/g)].map((m) => [m[1], m[2], Number(m[3].replace(/,/g, ""))]);
const headline = (html) => Number(text(html.match(/<p class="h mega[^>]*>(.*?)<\/p>/s)[1]).replace(/,/g, ""));

test("the slide's words: the count, what was counted, who by, since when, and the comparison", () => {
  const s = slide(data({ input: 95686, output: 28608181, cacheRead: 5630449380, cacheWrite: 209336439, unsplit: 1550615122 }, ["Claude Code", "Codex"], "since 7 Oct"));
  assert.deepEqual([text(s.html()), s.x()], [
    "Token spend 7,419,104,808 tokens read and written by Claude Code and Codex since 7 Oct. Re-read from cache 5,630,449,380 New input 209,432,125 Written by the model 28,608,181 No split in the logs 1,550,615,122 At one token a metre, that is to the Moon and back 9.6 times. No flag was planted. @me · PR Wrapped 2026 npx prwrapped",
    "I put 7,419,104,808 tokens through Claude Code and Codex since 7 Oct. At one token a metre, that is to the Moon and back 9.6 times.",
  ]);
});

test("the share text gives each agent its own start day when they differ, so it claims no more than the slide", () => {
  const share = (by, since, days) => slide(data({ output: 5000 }, by, since, days)).x().split(". ")[0];
  assert.deepEqual([share(["Claude Code", "Codex"], "this year", ["since 7 Oct", "this year"]), share(["Codex", "Pi", "OpenCode"], "since 25 May", ["since 10 Sep", "since 25 May", "since 25 May"])], [
    "I put 5,000 tokens through Claude Code since 7 Oct, Codex this year",
    "I put 5,000 tokens through Codex since 10 Sep, Pi since 25 May, OpenCode since 25 May",
  ]);
});

test("the bar is the legend: same order, same colours, each width its share, and the rows add up to the headline", () => {
  const html = slide(data({ input: 100, output: 250, cacheRead: 6000, cacheWrite: 400, unsplit: 3250 })).html();
  assert.deepEqual([headline(html), legend(html), bar(html)], [10000,
    [["var(--ink)", "Re-read from cache", 6000], ["var(--cobalt)", "New input", 500], ["var(--orange)", "Written by the model", 250], ["var(--pink)", "No split in the logs", 3250]],
    [["var(--ink)", 60], ["var(--cobalt)", 5], ["var(--orange)", 2.5], ["var(--pink)", 32.5]],
  ]);
});

test("at every size of count the legend adds up to the headline and the bar's widths to 100%", () => {
  const cases = [data({ output: 1 }), data({ input: 1000, output: 200, cacheRead: 2800 }), data({ input: 2, output: 28608181, cacheRead: 5630449380, cacheWrite: 209336439 }), data({ output: 9, unsplit: 98765432101 }), data({ cacheRead: 4999999999999, output: 1 })];
  assert.deepEqual(cases.map((d) => { const html = slide(d).html(), rows = legend(html), widths = bar(html);
    return [headline(html) === d.total, rows.reduce((n, r) => n + r[2], 0) === d.total, Math.abs(widths.reduce((n, w) => n + w[1], 0) - 100) < 1e-9, widths.map((w, i) => Math.abs(w[1] - (rows[i][2] / d.total) * 100) < 1e-9 && w[0] === rows[i][0])]; }),
  [[true, true, true, [true]], [true, true, true, [true, true, true]], [true, true, true, [true, true, true]], [true, true, true, [true, true]], [true, true, true, [true, true]]]);
});

test("a kind of token with a count of 0 gets no segment and no row", () => {
  const html = slide(data({ output: 30, unsplit: 70 })).html();
  assert.deepEqual([legend(html), bar(html)], [[["var(--orange)", "Written by the model", 30], ["var(--pink)", "No split in the logs", 70]], [["var(--orange)", 30], ["var(--pink)", 70]]]);
});

test("the slide sits between the prompts and skills slides, and is left out without a count or a start day", () => {
  const you = { id: "you", owner: "me", mine: true }, by = ["Claude Code"], since = "since 28 Oct";
  const more = {
    prompts: { total: 5, images: 0, words: { bro: 0, wtf: 0, please: 2, thanks: 0, swears: 0, continue: 0 }, topRepeat: null, by, since },
    skills: { top: [{ name: "tdd", uses: 1, publisher: you }], publishers: [{ ...you, skills: 1, uses: 1 }], by, since },
  };
  const ids = (tokens) => slides(tokens, 2026, more).map((s) => s.id);
  assert.deepEqual([ids(data({ output: 5 })), ids(null), ids(data({})), ids(data({ output: 5 }, ["Pi"], null))], [
    ["intro", "agents", "prompts", "tokens", "skills", "opened", "summary"], ["intro", "agents", "prompts", "skills", "opened", "summary"],
    ["intro", "agents", "prompts", "skills", "opened", "summary"], ["intro", "agents", "prompts", "skills", "opened", "summary"],
  ]);
});

test("the label names one or two agents, calls three or more your agents, says token for 1, and never calls a past year this year", () => {
  const label = (d, year) => { const s = slide(d, year); return [text(s.html().match(/<p class="h md in"[^>]*>(.*?)<\/p>/s)[1]), s.x().split(". ")[0]]; };
  assert.deepEqual([
    label(data({ output: 1 }, ["Pi"], "this year")),
    label(data({ output: 5000 }, ["Codex", "OpenCode"], "since 2 Feb")),
    label(data({ output: 5000 }, ["Codex", "Pi", "Claude Code"], "this year"), 2025),
  ], [
    ["token read and written by Pi this year.", "I put 1 token through Pi this year"],
    ["tokens read and written by Codex and OpenCode since 2 Feb.", "I put 5,000 tokens through Codex and OpenCode since 2 Feb"],
    ["tokens read and written by your agents in 2025.", "I put 5,000 tokens through my agents in 2025"],
  ]);
});

test("agents whose logs start on different days are each listed with their own day, and agents that share a day are not", () => {
  const starts = (by, since, days, year) => note(slide(data({ output: 5000 }, by, since, days), year).html());
  assert.deepEqual([
    starts(["Claude Code", "Codex", "OpenCode"], "since 25 May", ["since 7 Oct", "since 10 Sep", "since 25 May"]),
    starts(["Codex", "Claude Code"], "this year", ["this year", "since 7 Oct"], 2025),
    starts(["Codex", "OpenCode"], "since 2 Feb", ["since 2 Feb", "since 2 Feb"]),
    starts(["Pi"], "since 1 Jul"),
  ], ["Claude Code since 7 Oct · Codex since 10 Sep · OpenCode since 25 May", "Codex in 2025 · Claude Code since 7 Oct", null, null]);
});

test("text from page data is escaped, and a count that is not a number draws nothing", () => {
  const evil = '<img src=x onerror=alert(1)>';
  const html = slide({ ...data({ output: 10, cacheRead: 90 }), since: evil, line: evil, tail: evil, cacheRead: evil, by: [evil], starts: [{ name: evil, since: evil }, { name: evil, since: "this year" }] }).html();
  assert.deepEqual([html.includes("<img"), legend(html), bar(html)], [false, [["var(--orange)", "Written by the model", 10]], [["var(--orange)", 10]]]);
});
