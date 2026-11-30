import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { buildStory, redactPrivate, rarity, TRAITS, TIERS } from "../src/stats.js";

// The minimal story-shaped input rarity() reads. Defaults are the spec's fixture defaults: c 0, 2 repos,
// nothing from 2 to 5am and the rest spread over 9am to 5pm, no weekend PRs, no reverts, no reviews given,
// every merge reviewed by a person, min(3, n) PRs signed by one agent, the top type 30% of PRs, 100 words per
// description with em dashes, a 1-day streak, more lines added than deleted, a 20 h median, a 1 hour fastest
// merge, and PRs in 30 of 48 weeks. Where a default cannot hold (1 PR in 2 repos or 30 weeks, em dashes in no
// words), the nearest possible value is used.
function storyWith(o = {}) {
  const n = o.n ?? 0, m = o.m ?? n, night = o.night ?? 0, descWords = o.descWords ?? 100 * n;
  const hours = o.hours ?? Array.from({ length: 24 }, (_, h) => (h === 3 ? night : 0));
  if (!o.hours) for (let i = 0; i < n - night; i++) hours[9 + (i % 8)]++;
  const topN = o.topN ?? Math.round((n * (o.topPct ?? 30)) / 100);
  const types = [{ type: o.topType ?? "fix", n: topN }, { type: "other", n: n - topN }].filter((t) => t.n).sort((a, b) => b.n - a.n);
  const by = (o.by ?? (n ? [Math.min(3, n)] : [])).map((k, i) => ({ agent: `Agent ${i + 1}`, n: k }));
  const ts = o.types ?? types;
  return {
    persona: { type: ts.find((x) => x.type !== "other")?.type ?? "other" },
    totals: {
      opened: n, merged: m, closedUnmerged: o.c ?? 0, repos: o.repos ?? Math.min(2, n), reviewed: o.reviewed ?? 0,
      mergedAdditions: o.mAdd ?? 10 * m, mergedDeletions: o.mDel ?? 2 * m, netNegativeMerged: o.netNeg ?? 0, unreviewedMerged: o.unrev ?? 0,
    },
    clock: { hours, weekend: o.wk ?? 0 },
    graveyard: { reverts: o.rv ?? 0 },
    speed: { fastestSeconds: m ? (o.fastest ?? 3600) : null, medianHoursRaw: m ? (o.median ?? 20) : null },
    calendar: { activeWeeks: o.aw ?? Math.min(30, n), weeksSoFar: o.wsf ?? 48, streak: o.streak ?? 1 },
    agents: { signed: o.signed ?? by.reduce((s, a) => s + a.n, 0), by },
    types: ts,
    slop: { descWords, emDashes: o.emDashes ?? (descWords ? 1 : 0) },
  };
}
const t = (id, name, points, line) => ({ id, name, points, line });
const card = (tier, name, score, traits) => ({ tier, name, score, traits });

const PEER_100 = t("peerReviewed", "Peer Reviewed", 1, "100% of merges had human review.");
const STEADY = t("steady", "Steady Hands", 1, "No extremes. Respect.");
const small = (n) => t("smallBatch", "Small Batch", 1, `${n} ${n === 1 ? "PR" : "PRs"}. Presumably artisanal.`);

// ---------- worked examples ----------

test("example 1: a busy engineer with one fast merge, many repos and a steady rhythm is Uncommon", () => {
  const s = storyWith({ n: 806, m: 760, c: 26, repos: 32, wk: 59, fastest: 2, median: 22, rv: 1, reviewed: 300, unrev: 234, by: [200, 152], topPct: 29, streak: 12, aw: 36 });
  assert.deepEqual(rarity(s), card(2, "Uncommon", 6, [
    t("blinkMerge", "Blink Merge", 2, "A PR merged within 2 seconds."),
    t("nomad", "Nomad", 2, "PRs in 32 repos."),
    t("metronome", "Metronome", 2, "PRs opened in 36 of 48 weeks."),
  ]));
});

test("example 2: seven traits earned, the best three shown by points then table order", () => {
  const s = storyWith({ n: 20, m: 19, repos: 1, wk: 10, aw: 9, fastest: 25, median: 0.3, unrev: 19, by: [], topPct: 45, descWords: 0 });
  assert.deepEqual(rarity(s), card(2, "Uncommon", 6, [
    t("expressLane", "Express Lane", 2, "Typical PR merged inside an hour."),
    t("weekender", "Weekender", 2, "50% of PRs opened on weekends."),
    t("homebody", "Homebody", 2, "One repo all year. It knows you well."),
  ]));
});

test("example 3: two 5-point traits and Flawless make a Secret Rare", () => {
  const s = storyWith({ n: 60, aw: 20, wk: 60, night: 18, repos: 1, fastest: 8, median: 0.1, unrev: 60 });
  assert.deepEqual(rarity(s), card(5, "Secret Rare", 13, [
    t("nightShift", "Night Shift", 5, "30% of PRs opened 2 to 5am."),
    t("weekendsOnly", "Weekends Only", 5, "Every PR opened on a weekend."),
    t("flawless", "Flawless", 3, "Everything you opened got merged."),
  ]));
});

test("example 4: a reviewer who writes clean prose and never ships on weekends stays Uncommon", () => {
  const s = storyWith({ n: 150, m: 140, c: 8, repos: 3, median: 26, rv: 2, reviewed: 210, unrev: 5, by: [105], topPct: 40, descWords: 52500, emDashes: 0, aw: 45 });
  assert.deepEqual(rarity(s), card(2, "Uncommon", 6, [
    t("offSwitch", "Off Switch", 2, "Not one weekend PR all year."),
    t("secondPair", "Second Pair", 2, "Reviewed more than you opened."),
    t("cleanProse", "Clean Prose", 2, "No em dashes in your own writing."),
  ]));
});

test("example 5: Never Sleeps beats Witching Hour by table order, and volume alone does not make it Holo", () => {
  const s = storyWith({ n: 3000, m: 2950, c: 50, repos: 40, hours: Array(24).fill(125), wk: 840, median: 0.4, fastest: 70, topPct: 96, streak: 330, by: [], unrev: 2950, aw: 48 });
  assert.deepEqual(rarity(s), card(3, "Rare", 9, [
    t("neverSleeps", "Never Sleeps", 3, "PRs opened in all 24 hours."),
    t("specialist", "Specialist", 3, "96% of your PRs were fixes."),
    t("ironStreak", "Iron Streak", 3, "330 days in a row with a merge."),
  ]));
});

test("example 6: ten PRs in one night fail every floor and earn only Small Batch", () => {
  const s = storyWith({ n: 10, night: 10, wk: 10, mAdd: 10, mDel: 500, netNeg: 10, fastest: 5, unrev: 10, aw: 1 });
  assert.deepEqual(rarity(s), card(1, "Standard Issue", 1, [small(10)]));
});

test("example 7: one unmerged PR says 1 PR", () => {
  assert.deepEqual(rarity(storyWith({ n: 1, m: 0, repos: 1, aw: 1 })), card(1, "Standard Issue", 1, [t("smallBatch", "Small Batch", 1, "1 PR. Presumably artisanal.")]));
});

test("example 8: a typical team engineer gets Peer Reviewed and Steady Hands", () => {
  const s = storyWith({ n: 120, m: 110, c: 6, repos: 4, wk: 5, reviewed: 60, topPct: 35 });
  assert.deepEqual(rarity(s), card(1, "Standard Issue", 2, [PEER_100, STEADY]));
});

test("example 9: ten open PRs earn neither Cutting Room nor Blink Merge", () => {
  assert.deepEqual(rarity(storyWith({ n: 10, m: 0, aw: 5 })), card(1, "Standard Issue", 1, [small(10)]));
});

test("example 10: 99 and 100 PRs give the same Rare card", () => {
  const at = (n, topN) => rarity(storyWith({ n, wk: 5, topN }));
  const expected = (pct) => card(3, "Rare", 7, [
    t("flawless", "Flawless", 3, "Everything you opened got merged."),
    t("specialist", "Specialist", 3, `${pct}% of your PRs were fixes.`),
    PEER_100,
  ]);
  assert.deepEqual([at(99, 91), at(100, 92)], [expected(91), expected(92)]);
});

// ---------- thresholds, just under and exactly at ----------

const traitsOf = (o) => rarity(storyWith(o)).traits;

test("landed: Perfect Run needs 80% of weeks, Cutting Room needs more closed than merged", () => {
  assert.deepEqual([traitsOf({ n: 50, wk: 5, aw: 39, wsf: 50 }), traitsOf({ n: 50, wk: 5, aw: 40, wsf: 50 }), traitsOf({ n: 20, m: 10, c: 10 }), traitsOf({ n: 21, m: 10, c: 11 })], [
    [t("flawless", "Flawless", 3, "Everything you opened got merged."), t("metronome", "Metronome", 2, "PRs opened in 39 of 50 weeks."), PEER_100],
    [t("perfectRun", "Perfect Run", 5, "All merged. Opened most weeks."), t("metronome", "Metronome", 2, "PRs opened in 40 of 50 weeks."), PEER_100],
    [PEER_100, small(20)],
    [t("cuttingRoom", "Cutting Room", 2, "More PRs closed than merged."), PEER_100, small(21)],
  ]);
});

test("pace: Blink Merge under 10 seconds, Express Lane under an hour, Slow Cooker from 72 hours", () => {
  assert.deepEqual([
    traitsOf({ n: 10, fastest: 10 }), traitsOf({ n: 10, fastest: 9.99 }),
    traitsOf({ n: 10, median: 1 }), traitsOf({ n: 10, median: 0.999 }),
    traitsOf({ n: 10, median: 71.99 }), traitsOf({ n: 10, median: 72 }),
  ], [
    [PEER_100, small(10)], [t("blinkMerge", "Blink Merge", 2, "A PR merged within 10 seconds."), PEER_100, small(10)],
    [PEER_100, small(10)], [t("expressLane", "Express Lane", 2, "Typical PR merged inside an hour."), PEER_100, small(10)],
    [PEER_100, small(10)], [t("slowCooker", "Slow Cooker", 2, "Typical PR took at least 3 days."), PEER_100, small(10)],
  ]);
});

test("clock: Night Shift at a quarter of PRs, Witching Hour at a tenth, Never Sleeps from 100 PRs with 2% in every hour", () => {
  // low PRs at midnight, the rest dealt round the other 23 hours.
  const spread = (n, low) => { const h = Array(24).fill(0); h[0] = low; for (let i = 0; i < n - low; i++) h[1 + (i % 23)]++; return h; };
  assert.deepEqual([
    traitsOf({ n: 40, night: 9 }), traitsOf({ n: 40, night: 10 }), traitsOf({ n: 40, night: 3 }), traitsOf({ n: 40, night: 4 }),
    traitsOf({ n: 100, wk: 5, hours: spread(100, 1) }), traitsOf({ n: 100, wk: 5, hours: spread(100, 2) }), traitsOf({ n: 99, wk: 5, hours: spread(99, 4) }),
  ], [
    [t("flawless", "Flawless", 3, "Everything you opened got merged."), t("witchingHour", "Witching Hour", 3, "22% of PRs opened 2 to 5am."), PEER_100],
    [t("nightShift", "Night Shift", 5, "25% of PRs opened 2 to 5am."), t("flawless", "Flawless", 3, "Everything you opened got merged."), PEER_100],
    [t("flawless", "Flawless", 3, "Everything you opened got merged."), PEER_100],
    [t("flawless", "Flawless", 3, "Everything you opened got merged."), t("witchingHour", "Witching Hour", 3, "10% of PRs opened 2 to 5am."), PEER_100],
    [t("flawless", "Flawless", 3, "Everything you opened got merged."), t("witchingHour", "Witching Hour", 3, "15% of PRs opened 2 to 5am."), PEER_100],
    [t("flawless", "Flawless", 3, "Everything you opened got merged."), t("neverSleeps", "Never Sleeps", 3, "PRs opened in all 24 hours."), PEER_100],
    [t("flawless", "Flawless", 3, "Everything you opened got merged."), t("witchingHour", "Witching Hour", 3, "14% of PRs opened 2 to 5am."), PEER_100],
  ]);
});

test("week: Weekender at 40%, Weekends Only at every PR, Off Switch from 50 PRs with none", () => {
  assert.deepEqual([traitsOf({ n: 50, wk: 19 }), traitsOf({ n: 50, wk: 20 }), traitsOf({ n: 49, m: 0, wk: 0 }), traitsOf({ n: 50, m: 0, wk: 0 })], [
    [t("flawless", "Flawless", 3, "Everything you opened got merged."), PEER_100],
    [t("flawless", "Flawless", 3, "Everything you opened got merged."), t("weekender", "Weekender", 2, "40% of PRs opened on weekends."), PEER_100],
    [STEADY],
    [t("offSwitch", "Off Switch", 2, "Not one weekend PR all year.")],
  ]);
});

test("repos: Tourist at one repo per two PRs, Nomad from 25 repos, Homebody from 20 PRs in one repo", () => {
  assert.deepEqual([traitsOf({ n: 20, m: 0, repos: 9 }), traitsOf({ n: 20, m: 0, repos: 10 }), traitsOf({ n: 60, m: 0, wk: 5, repos: 24 }), traitsOf({ n: 60, m: 0, wk: 5, repos: 25 }), traitsOf({ n: 19, m: 0, repos: 1 }), traitsOf({ n: 20, m: 0, repos: 1 })], [
    [small(20)],
    [t("tourist", "Tourist", 3, "10 repos for 20 PRs."), small(20)],
    [STEADY],
    [t("nomad", "Nomad", 2, "PRs in 25 repos.")],
    [small(19)],
    [t("homebody", "Homebody", 2, "One repo all year. It knows you well."), small(20)],
  ]);
});

test("net: Net Deleter needs half the merges net negative, Demolisher twice the deletions over 40 merges", () => {
  assert.deepEqual([
    traitsOf({ n: 20, mAdd: 100, mDel: 101, netNeg: 9 }), traitsOf({ n: 20, mAdd: 100, mDel: 101, netNeg: 10 }), traitsOf({ n: 20, mAdd: 100, mDel: 100, netNeg: 10 }),
    traitsOf({ n: 40, mAdd: 100, mDel: 199, netNeg: 20 }), traitsOf({ n: 40, mAdd: 100, mDel: 200, netNeg: 20 }),
  ], [
    [t("flawless", "Flawless", 3, "Everything you opened got merged."), PEER_100, small(20)],
    [t("flawless", "Flawless", 3, "Everything you opened got merged."), t("netDeleter", "Net Deleter", 3, "Net deletions across merged PRs."), PEER_100],
    [t("flawless", "Flawless", 3, "Everything you opened got merged."), PEER_100, small(20)],
    [t("flawless", "Flawless", 3, "Everything you opened got merged."), t("netDeleter", "Net Deleter", 3, "Net deletions across merged PRs."), PEER_100],
    [t("demolisher", "Demolisher", 5, "Merges deleted 2x+ their additions."), t("flawless", "Flawless", 3, "Everything you opened got merged."), PEER_100],
  ]);
});

test("undo: Ctrl+Z needs 3 reverts and one PR in 20", () => {
  assert.deepEqual([traitsOf({ n: 61, m: 0, wk: 5, rv: 3 }), traitsOf({ n: 60, m: 0, wk: 5, rv: 3 }), traitsOf({ n: 20, m: 0, rv: 2 })], [
    [STEADY], [t("ctrlZ", "Ctrl+Z", 2, "Opened 3 revert PRs.")], [small(20)],
  ]);
});

test("review: Second Pair over the PRs you opened, Code Critic at twice", () => {
  assert.deepEqual([traitsOf({ n: 20, m: 0, reviewed: 20 }), traitsOf({ n: 20, m: 0, reviewed: 21 }), traitsOf({ n: 20, m: 0, reviewed: 39 }), traitsOf({ n: 20, m: 0, reviewed: 40 })], [
    [small(20)],
    [t("secondPair", "Second Pair", 2, "Reviewed more than you opened."), small(20)],
    [t("secondPair", "Second Pair", 2, "Reviewed more than you opened."), small(20)],
    [t("codeCritic", "Code Critic", 3, "Reviewed 2x+ what you opened."), small(20)],
  ]);
});

test("review: Second Pair needs 20 or more reviews, so 19 does not earn it even when that is more than you opened", () => {
  assert.deepEqual([traitsOf({ n: 15, m: 0, reviewed: 19 }), traitsOf({ n: 15, m: 0, reviewed: 20 })], [
    [small(15)],
    [t("secondPair", "Second Pair", 2, "Reviewed more than you opened."), small(15)],
  ]);
});

test("solo: Solo Act at 80% of merges unreviewed, Peer Reviewed at 80% reviewed", () => {
  assert.deepEqual([traitsOf({ n: 10, unrev: 7 }), traitsOf({ n: 10, unrev: 8 }), traitsOf({ n: 10, unrev: 2 }), traitsOf({ n: 10, unrev: 3 })], [
    [small(10)],
    [t("soloAct", "Solo Act", 2, "80% of merges, no human review."), small(10)],
    [t("peerReviewed", "Peer Reviewed", 1, "80% of merges had human review."), small(10)],
    [small(10)],
  ]);
});

test("Solo Act's percentage is of merges, not of PRs", () => {
  assert.deepEqual(traitsOf({ n: 100, m: 10, unrev: 10, wk: 5 }), [t("soloAct", "Solo Act", 2, "100% of merges, no human review.")]);
});

test("merge-count floors: 10 merges for the pace and solo traits, 20 for Net Deleter, 40 for Demolisher", () => {
  const pair = (o) => [9, 10].map((m) => traitsOf({ n: 11, m, ...o(m) }));
  assert.deepEqual({
    expressLane: pair(() => ({ median: 0.5 })),
    slowCooker: pair(() => ({ median: 72 })),
    soloAct: pair((m) => ({ unrev: m })),
    peerReviewed: pair(() => ({})),
  }, {
    expressLane: [[small(11)], [t("expressLane", "Express Lane", 2, "Typical PR merged inside an hour."), PEER_100, small(11)]],
    slowCooker: [[small(11)], [t("slowCooker", "Slow Cooker", 2, "Typical PR took at least 3 days."), PEER_100, small(11)]],
    soloAct: [[small(11)], [t("soloAct", "Solo Act", 2, "100% of merges, no human review."), small(11)]],
    peerReviewed: [[small(11)], [PEER_100, small(11)]],
  });
  const net = (m) => traitsOf({ n: 40, m, mAdd: 100, mDel: 101, netNeg: m });
  const demo = (m) => traitsOf({ n: 60, m, wk: 5, mAdd: 100, mDel: 200, netNeg: m });
  assert.deepEqual([net(19), net(20), demo(39), demo(40)], [
    [PEER_100, STEADY],
    [t("netDeleter", "Net Deleter", 3, "Net deletions across merged PRs."), PEER_100],
    [t("netDeleter", "Net Deleter", 3, "Net deletions across merged PRs."), PEER_100],
    [t("demolisher", "Demolisher", 5, "Merges deleted 2x+ their additions."), PEER_100],
  ]);
});

test("Metronome needs 25 PRs", () => {
  assert.deepEqual([traitsOf({ n: 24, m: 0, aw: 24, wsf: 30 }), traitsOf({ n: 25, m: 0, aw: 25, wsf: 30 })], [
    [small(24)],
    [t("metronome", "Metronome", 2, "PRs opened in 25 of 30 weeks.")],
  ]);
});

test("signed: Collector needs three agents with 3 signed PRs each, Ghostwritten every PR, Unsigned none", () => {
  assert.deepEqual([
    traitsOf({ n: 20, m: 0, by: [3, 3, 2] }), traitsOf({ n: 20, m: 0, by: [3, 3, 3] }), traitsOf({ n: 20, m: 0, by: [19] }),
    traitsOf({ n: 20, m: 0, by: [20] }), traitsOf({ n: 9, m: 0, by: [] }), traitsOf({ n: 10, m: 0, by: [] }),
  ], [
    [small(20)],
    [t("collector", "Collector", 3, "PRs signed by 3 different agents."), small(20)],
    [small(20)],
    [t("ghostwritten", "Ghostwritten", 3, "Every PR has an agent signature."), small(20)],
    [small(9)],
    [t("unsigned", "Unsigned", 1, "No agent signatures found."), small(10)],
  ]);
});

test("type: House Style at 60%, Specialist at 90%, named by the type's plural", () => {
  assert.deepEqual([traitsOf({ n: 20, m: 0, topN: 11, topType: "docs" }), traitsOf({ n: 20, m: 0, topN: 12, topType: "docs" }), traitsOf({ n: 20, m: 0, topN: 17 }), traitsOf({ n: 20, m: 0, topN: 18 })], [
    [small(20)],
    [t("houseStyle", "House Style", 2, "60% of your PRs were docs."), small(20)],
    [t("houseStyle", "House Style", 2, "85% of your PRs were fixes."), small(20)],
    [t("specialist", "Specialist", 3, "90% of your PRs were fixes."), small(20)],
  ]);
});

test("words: Blank Page under 5 words a PR, Clean Prose from 2,000 words with no em dash", () => {
  assert.deepEqual([traitsOf({ n: 20, m: 0, descWords: 100 }), traitsOf({ n: 20, m: 0, descWords: 99 }), traitsOf({ n: 20, m: 0, descWords: 1999, emDashes: 0 }), traitsOf({ n: 20, m: 0, descWords: 2000, emDashes: 0 })], [
    [small(20)],
    [t("blankPage", "Blank Page", 2, "Under 5 words of your own per PR."), small(20)],
    [small(20)],
    [t("cleanProse", "Clean Prose", 2, "No em dashes in your own writing."), small(20)],
  ]);
});

test("rhythm: Iron Streak from 30 days, Metronome at 70% of weeks", () => {
  assert.deepEqual([traitsOf({ n: 25, m: 0, streak: 29 }), traitsOf({ n: 25, m: 0, streak: 30 }), traitsOf({ n: 25, m: 0, aw: 34, wsf: 50 }), traitsOf({ n: 25, m: 0, aw: 35, wsf: 50 })], [
    [STEADY],
    [t("ironStreak", "Iron Streak", 3, "30 days in a row with a merge.")],
    [STEADY],
    [t("metronome", "Metronome", 2, "PRs opened in 35 of 50 weeks.")],
  ]);
});

test("fallback: Small Batch up to 24 PRs, Steady Hands from 25 only when nothing worth 2 or more was earned", () => {
  assert.deepEqual([traitsOf({ n: 24, m: 0 }), traitsOf({ n: 25, m: 0 }), traitsOf({ n: 25, m: 0, repos: 13 })], [
    [small(24)], [STEADY], [t("tourist", "Tourist", 3, "13 repos for 25 PRs.")],
  ]);
});

// ---------- model ----------

test("a rule that holds but misses its points floor earns nothing", () => {
  assert.deepEqual([
    traitsOf({ n: 39, night: 39, aw: 12 }), traitsOf({ n: 40, night: 40, aw: 11 }),
    traitsOf({ n: 19, m: 0, repos: 19 }), traitsOf({ n: 20, m: 0, repos: 20, aw: 5 }),
    traitsOf({ n: 9, fastest: 1, aw: 9 }), traitsOf({ n: 10, fastest: 1, aw: 3 }),
  ], [
    [t("flawless", "Flawless", 3, "Everything you opened got merged."), t("witchingHour", "Witching Hour", 3, "100% of PRs opened 2 to 5am."), PEER_100],
    [t("flawless", "Flawless", 3, "Everything you opened got merged."), t("witchingHour", "Witching Hour", 3, "100% of PRs opened 2 to 5am."), PEER_100],
    [small(19)],
    [small(20)],
    [small(9)],
    [PEER_100, small(10)],
  ]);
});

test("a family keeps only its best trait, ties by table order", () => {
  // Witching Hour (3) loses to Night Shift in its family, though it would beat Blink Merge on points.
  // Blink Merge and Express Lane tie at 2 in the pace family, so the earlier row wins.
  assert.deepEqual(traitsOf({ n: 40, night: 40, aw: 12, fastest: 3, median: 0.5 }), [
    t("nightShift", "Night Shift", 5, "100% of PRs opened 2 to 5am."),
    t("flawless", "Flawless", 3, "Everything you opened got merged."),
    t("blinkMerge", "Blink Merge", 2, "A PR merged within 3 seconds."),
  ]);
});

test("the card shows the three best traits, points first, then table order", () => {
  const s = storyWith({ n: 60, aw: 20, wk: 60, repos: 1, fastest: 8, unrev: 60, by: [], descWords: 0 });
  assert.deepEqual(rarity(s), card(4, "Holo", 10, [
    t("weekendsOnly", "Weekends Only", 5, "Every PR opened on a weekend."),
    t("flawless", "Flawless", 3, "Everything you opened got merged."),
    t("blinkMerge", "Blink Merge", 2, "A PR merged within 8 seconds."),
  ]));
});

test("Perfect Run with no weeks so far earns nothing and never divides", () => {
  assert.deepEqual(traitsOf({ n: 40, aw: 0, wsf: 0 }), [PEER_100, STEADY]);
});

test("score maps to tier at every edge", () => {
  const scored = [
    { n: 10, m: 0 }, { n: 10, by: [] }, { n: 20, m: 0, repos: 10 },
    { n: 806, m: 760, c: 26, repos: 32, wk: 59, fastest: 2, median: 22, rv: 1, reviewed: 300, unrev: 234, by: [200, 152], topPct: 29, streak: 12, aw: 36 },
    { n: 99, wk: 5, topN: 91 },
    { n: 3000, m: 2950, c: 50, repos: 40, hours: Array(24).fill(125), wk: 840, median: 0.4, fastest: 70, topPct: 96, streak: 330, by: [], unrev: 2950, aw: 48 },
    { n: 60, aw: 20, wk: 60, repos: 1, fastest: 8, unrev: 60, by: [], descWords: 0 },
    { n: 60, m: 0, night: 60, wk: 60, repos: 1 },
    { n: 60, aw: 20, wk: 60, night: 18, repos: 1, fastest: 8, median: 0.1, unrev: 60 },
    { n: 60, night: 60, wk: 60, aw: 48, wsf: 48 },
  ].map((o) => { const r = rarity(storyWith(o)); return [r.score, r.tier, r.name]; });
  assert.deepEqual(scored, [
    [1, 1, "Standard Issue"], [3, 1, "Standard Issue"], [4, 2, "Uncommon"], [6, 2, "Uncommon"], [7, 3, "Rare"],
    [9, 3, "Rare"], [10, 4, "Holo"], [12, 4, "Holo"], [13, 5, "Secret Rare"], [15, 5, "Secret Rare"],
  ]);
});

test("no PRs gives no card", () => {
  assert.deepEqual(rarity(storyWith({ n: 0 })), null);
});

test("no merged PRs never throws or prints null", () => {
  const r = rarity(storyWith({ n: 30, m: 0, c: 30, aw: 10 }));
  assert.deepEqual([r, JSON.stringify(r).includes("null")], [card(1, "Standard Issue", 2, [t("cuttingRoom", "Cutting Room", 2, "More PRs closed than merged.")]), false]);
});

test("every PR typed other earns nothing from the type family", () => {
  assert.deepEqual(traitsOf({ n: 20, m: 0, types: [{ type: "other", n: 20 }] }), [small(20)]);
});

test("percentages floor from integers, so 58 of 100 prints 58", () => {
  assert.deepEqual(traitsOf({ n: 100, m: 0, wk: 58 }), [t("weekender", "Weekender", 2, "58% of PRs opened on weekends.")]);
});

test("counts pluralise and use thousands separators", () => {
  assert.deepEqual([traitsOf({ n: 10, fastest: 0.4 })[0], traitsOf({ n: 10, fastest: 1 })[0], traitsOf({ n: 10, fastest: 1.9 })[0], traitsOf({ n: 10, fastest: 9.5 })[0], traitsOf({ n: 2400, m: 0, repos: 1200 })[0]], [
    t("blinkMerge", "Blink Merge", 2, "A PR merged within 1 second."),
    t("blinkMerge", "Blink Merge", 2, "A PR merged within 1 second."),
    t("blinkMerge", "Blink Merge", 2, "A PR merged within 2 seconds."),
    t("blinkMerge", "Blink Merge", 2, "A PR merged within 10 seconds."),
    t("tourist", "Tourist", 3, "1,200 repos for 2,400 PRs."),
  ]);
});

test("trait names fit the card at 13 characters, and ids are unique", () => {
  assert.deepEqual({ long: TRAITS.filter((x) => x.name.length > 13).map((x) => x.name), ids: new Set(TRAITS.map((x) => x.id)).size }, { long: [], ids: TRAITS.length });
});

// ---------- story ----------

const repo = (name, isPrivate = false) => ({ nameWithOwner: name, isPrivate });
let seq = 0;
const pr = (over) => ({
  number: ++seq, title: "fix: a thing", body: "", url: `https://github.com/x/${seq}`, createdAt: "2026-03-02T10:00:00Z",
  mergedAt: "2026-03-02T12:00:00Z", closedAt: null, state: "MERGED", additions: 10, deletions: 2, changedFiles: 1,
  headRefName: "fix/thing", repository: repo("me/app"), commits: { nodes: [] }, comments: { totalCount: 0, nodes: [] },
  reviews: { totalCount: 0, nodes: [] }, ...over,
});
const reviewBy = (...logins) => ({ totalCount: logins.length, nodes: logins.map((login) => ({ author: login ? { login } : null, state: "APPROVED" })) });
const build = (prs, now = "2026-04-05T00:00:00Z") => buildStory({ viewer: { login: "me", name: "Me" }, prs, year: 2026, timeZone: "UTC", now: new Date(now) });

// "Handle null" is a fix only through the verb rules, which makes fixes 60% and earns House Style. An All-Rounder
// never earns a type trait.
test("rarity reads the persona type from buildStory, so newly classified titles count and The All-Rounder earns no type trait", () => {
  // One PR a week from 5 Jan, so the 2-point floor (10 PRs over 4 or more weeks) is met.
  const titled = (ts) => build(ts.map((title, i) => { const at = new Date(Date.UTC(2026, 0, 5 + 7 * i, 10)); return pr({ title, createdAt: at.toISOString(), mergedAt: new Date(+at + 7200000).toISOString() }); }));
  const house = titled([...Array(5).fill("fix: x"), "Handle null", ...Array(4).fill("wip")]);
  const allRounder = titled(["fix: a", "feat: b", "docs: c", "chore: d", "refactor: e", "test: f", "wip", "wip", "wip", "wip", "wip"]);
  assert.deepEqual([rarity(house), rarity(allRounder)], [
    { tier: 2, name: "Uncommon", score: 5, traits: [
      { id: "soloAct", name: "Solo Act", points: 2, line: "100% of merges, no human review." },
      { id: "houseStyle", name: "House Style", points: 2, line: "60% of your PRs were fixes." },
      { id: "unsigned", name: "Unsigned", points: 1, line: "No agent signatures found." },
    ] },
    { tier: 2, name: "Uncommon", score: 4, traits: [
      { id: "soloAct", name: "Solo Act", points: 2, line: "100% of merges, no human review." },
      { id: "unsigned", name: "Unsigned", points: 1, line: "No agent signatures found." },
      { id: "smallBatch", name: "Small Batch", points: 1, line: "11 PRs. Presumably artisanal." },
    ] },
  ]);
});

test("buildStory computes the rarity inputs and the card end to end", () => {
  // One PR every Monday from 5 Jan, two repos, mixed titles, each merge deleting more than it adds, one closed.
  const titles = ["fix: a", "feat: b", "docs: c"];
  const reviews = [reviewBy("me", "coderabbitai[bot]"), reviewBy("alice"), reviewBy(null), reviewBy("alice")];
  const prs = Array.from({ length: 21 }, (_, i) => {
    const at = Date.UTC(2026, 0, 5 + 7 * i, 10), merged = i === 20 ? null : at + (i === 0 ? 4500 : i === 1 ? 86400000 : 7200000);
    return pr({
      title: titles[i % 3], createdAt: new Date(at).toISOString(), mergedAt: merged && new Date(merged).toISOString(), state: merged ? "MERGED" : "CLOSED",
      additions: 2, deletions: 10, repository: repo(i % 2 ? "me/web" : "me/app"), reviews: reviews[i] ?? reviewBy(),
    });
  });
  const s = build(prs, "2026-06-01T00:00:00Z");
  assert.deepEqual({
    speed: [s.speed.fastestSeconds, s.speed.medianHoursRaw],
    totals: [s.totals.mergedAdditions, s.totals.mergedDeletions, s.totals.netNegativeMerged, s.totals.unreviewedMerged],
    weeks: [s.calendar.activeWeeks, s.calendar.weeksSoFar],
    persona: s.persona,
    rarity: s.rarity,
  }, {
    speed: [4.5, 2],
    totals: [40, 200, 20, 17],
    weeks: [21, 21],
    persona: { type: "fix", name: "The Fixer", line: "Something broke. You were already on it.", pct: 33, floorPct: 33, kinds: "fixes" },
    rarity: card(3, "Rare", 7, [
      t("netDeleter", "Net Deleter", 3, "Net deletions across merged PRs."),
      t("blinkMerge", "Blink Merge", 2, "A PR merged within 5 seconds."),
      t("soloAct", "Solo Act", 2, "85% of merges, no human review."),
    ]),
  });
});

test("weeksSoFar counts full weeks, and the short final week only when a PR was opened in it", () => {
  const weeks = (prs, now) => { const c = build(prs, now).calendar; return [c.activeWeeks, c.weeksSoFar]; };
  assert.deepEqual([
    weeks([pr({ createdAt: "2026-01-02T10:00:00Z" })], "2026-01-09T12:00:00Z"),
    weeks([pr({ createdAt: "2026-01-09T10:00:00Z" })], "2026-01-09T12:00:00Z"),
  ], [[1, 1], [1, 2]]);
});

test("rarity holds only fixed names and numbers, so redaction leaves it unchanged and leaks nothing", () => {
  const prs = Array.from({ length: 12 }, (_, i) => pr({ title: `fix: secret-title-${i}`, body: "hush-body", repository: repo(`acme/hidden-repo-${i % 7}`, true), headRefName: "claude/x", createdAt: `2026-0${1 + (i % 6)}-0${1 + (i % 5)}T03:00:00Z`, mergedAt: `2026-0${1 + (i % 6)}-0${1 + (i % 5)}T03:00:05Z` }));
  const s = build(prs, "2026-07-01T00:00:00Z"), json = JSON.stringify(s.rarity);
  assert.deepEqual({
    same: redactPrivate(s).rarity, leaks: ["acme", "hidden-repo", "secret-title", "hush"].filter((w) => json.includes(w)),
  }, { same: s.rarity, leaks: [] });
});

// ---------- persona slide ----------

const TEMPLATE = readFileSync(new URL("../src/story.html", import.meta.url), "utf8");
const PAGE_SCRIPT = TEMPLATE.split("<script>").find((x) => x.includes("/*__DATA__*/null")).split("</script>")[0];
const stub = () => new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => "" : stub()), apply: () => stub(), set: () => true });
function persona(built) {
  const D = { ...redactPrivate(built), redacted: true };
  D.agents.local = null;
  D.viewer.avatar = null;
  const code = PAGE_SCRIPT.replace("/*__DATA__*/null", () => JSON.stringify(D)).replace("/*__ASSETS__*/{}", "{}") + ";globalThis.__S = S;";
  const ctx = { document: stub(), navigator: stub(), matchMedia: stub(), addEventListener: stub(), requestAnimationFrame: () => {}, performance: { now: () => 0 }, open: stub(), setTimeout: stub(), devicePixelRatio: 1 };
  vm.runInNewContext(code, ctx);
  return ctx.__S.find((x) => x.id === "persona");
}
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
const one = (html, re) => (html.match(re) ? text(html.match(re)[1]) : null);
function slideParts(built) {
  const slide = persona(built), html = slide.html();
  return {
    share: slide.x(),
    eyebrow: one(html, /<p class="k in">([\s\S]*?)<\/p>/),
    sub: one(html, /<p class="h md in rline"[^>]*>([\s\S]*?)<\/p>/),
    tier: (html.match(/<div class="cardwrap (r\d)"/) || [])[1] ?? null,
    seal: html.includes('class="seal"'),
    rows: [...html.matchAll(/<div class="trow"><b>([^<]*)<\/b><span>([^<]*)<\/span><\/div>/g)].map((m) => [m[1], m[2]]),
    footer: one(html, /<div class="crare">([\s\S]*?)<\/div>/),
    sig: one(html, /<div class="sig"[^>]*>([\s\S]*?)<\/div>/),
  };
}
const fixes = (k) => Array.from({ length: k }, () => pr({}));
const forced = (r) => { const s = build([...fixes(3), pr({ title: "feat: b" })]); s.rarity = r; return s; };

test("persona slide with a one-trait card", () => {
  assert.deepEqual(slideParts(build([...fixes(3), pr({ title: "wip" })])), {
    share: "The Fixer, Standard Issue: Small Batch.",
    eyebrow: "Your PR personality · 75% fixes",
    sub: "Standard Issue. Small Batch.",
    tier: "r1", seal: false,
    rows: [["Small Batch", "4 PRs. Presumably artisanal."]],
    footer: "Standard Issue · 1 of 5",
    sig: "@me · PR Wrapped 2026 npx prwrapped",
  });
});

test("persona slide with a three-trait card", () => {
  const r = card(2, "Uncommon", 6, [t("blinkMerge", "Blink Merge", 2, "A PR merged within 2 seconds."), t("nomad", "Nomad", 2, "PRs in 32 repos."), t("metronome", "Metronome", 2, "PRs opened in 36 of 48 weeks.")]);
  assert.deepEqual(slideParts(forced(r)), {
    share: "The Fixer, Uncommon: Blink Merge, Nomad, Metronome.",
    eyebrow: "Your PR personality · 75% fixes",
    sub: "Uncommon. Blink Merge.",
    tier: "r2", seal: false,
    rows: [["Blink Merge", "A PR merged within 2 seconds."], ["Nomad", "PRs in 32 repos."], ["Metronome", "PRs opened in 36 of 48 weeks."]],
    footer: "Uncommon · 2 of 5",
    sig: "@me · PR Wrapped 2026 npx prwrapped",
  });
});

test("each tier gets its own card class, mark and seal", () => {
  const markOf = (svg) => (svg.includes("<circle") ? "disc" : svg.includes('d="M6 .4') ? "diamond" : `${svg.split("<path").length - 1} star`);
  const tiers = TIERS.map(({ tier, name }) => {
    const html = persona(forced(card(tier, name, tier * 3, [t("flawless", "Flawless", 3, "Everything you opened got merged.")]))).html();
    const p = slideParts(forced(card(tier, name, tier * 3, [t("flawless", "Flawless", 3, "Everything you opened got merged.")])));
    return [p.tier, p.seal, p.footer, markOf(html.match(/<p class="h md in rline"[^>]*>(<svg[\s\S]*?<\/svg>)/)[1])];
  });
  assert.deepEqual(tiers, [
    ["r1", false, "Standard Issue · 1 of 5", "disc"],
    ["r2", false, "Uncommon · 2 of 5", "diamond"],
    ["r3", true, "Rare · 3 of 5", "1 star"],
    ["r4", true, "Holo · 4 of 5", "2 star"],
    ["r5", true, "Secret Rare · 5 of 5", "3 star"],
  ]);
});

test("persona slide escapes the login and survives a missing card", () => {
  const s = forced(null);
  s.viewer.login = "<b>x</b>";
  assert.deepEqual(slideParts(s), {
    share: "The Fixer.",
    eyebrow: "Your PR personality · 75% fixes",
    sub: null, tier: "r1", seal: false, rows: [], footer: null,
    sig: "@&lt;b&gt;x&lt;/b&gt; · PR Wrapped 2026 npx prwrapped",
  });
});

test("the eyebrow and a type trait print the same floored percentage", () => {
  const spread = (fixes, total) => Array.from({ length: total }, (_, i) => {
    const at = Date.UTC(2026, 0, 1 + (i % 90), 10);
    return pr({ title: i < fixes ? "fix: a" : "wip", createdAt: new Date(at).toISOString(), mergedAt: null, state: "OPEN" });
  });
  const look = (prs) => { const s = build(prs), p = slideParts(s); return [p.eyebrow, s.rarity.traits.find((x) => x.id === "houseStyle")?.line ?? null, p.rows.find(([name]) => name === "House Style")?.[1] ?? null]; };
  assert.deepEqual([look(spread(29, 100)), look(spread(725, 1000))], [
    ["Your PR personality · 29% fixes", null, null],
    ["Your PR personality · 72% fixes", "72% of your PRs were fixes.", "72% of your PRs were fixes."],
  ]);
});

// ---------- README ----------

test("README trait table matches the TRAITS data", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const rows = TRAITS.map((x) => `| ${x.name} | ${x.family} | ${x.points} | ${x.rule} |`).join("\n");
  assert.deepEqual(readme.includes(`| Trait | Family | Points | Earned when |\n| --- | --- | --- | --- |\n${rows}\n`), true);
});

test("README tier table and tier sentence follow TIERS and the trait points", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const marks = ["disc", "diamond", "one star", "two stars", "three stars"];
  const rows = TIERS.map((x, i) => `| ${x.name} | ${marks[i]} | ${i ? TIERS[i - 1].max + 1 : 1} to ${x.max} |`).join("\n");
  // Every card of up to three traits, checked against what the sentence claims each tier needs.
  const values = [...new Set(TRAITS.map((x) => x.points))];
  const cards = values.flatMap((a) => [[a], ...values.flatMap((b) => [[a, b], ...values.map((c) => [a, b, c])])]);
  const tierOf = (pts) => TIERS.find((x) => pts.reduce((s, p) => s + p, 0) <= x.max).tier;
  const claims = {
    rare: (pts) => pts.some((p) => p >= 3),
    holo: (pts) => pts.includes(5),
    secret: (pts) => pts.filter((p) => p === 5).length >= 2 && pts.length === 3 && pts.every((p) => p >= 3),
  };
  const holds = (claim, min) => cards.filter((c) => tierOf(c) >= min).every(claim);
  const tight = (min, weaker) => cards.some((c) => tierOf(c) >= min && weaker(c));
  assert.deepEqual({
    table: readme.includes(`| Tier | Mark | Score |\n| --- | --- | --- |\n${rows}\n`),
    sentence: readme.includes("A Rare card needs at least one trait worth 3 or more, a Holo needs a 5-point trait, and a Secret Rare needs two 5-point traits and a third worth 3 or more."),
    holds: [holds(claims.rare, 3), holds(claims.holo, 4), holds(claims.secret, 5)],
    tight: [tight(3, (c) => !c.includes(5)), tight(5, (c) => c.includes(3))],
  }, { table: true, sentence: true, holds: [true, true, true], tight: [true, true] });
});
