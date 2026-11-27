import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStory, classify, slopScore, workdaysSoFar } from "../src/stats.js";
import { summarisePrompts } from "../src/agents.js";

const repo = (name, isPrivate = false) => ({ nameWithOwner: name, isPrivate });
const pr = (over) => ({
  title: "feat: add thing", body: "", url: `https://github.com/x/${Math.random()}`, createdAt: "2026-03-02T10:00:00Z",
  mergedAt: "2026-03-02T12:00:00Z", closedAt: null, state: "MERGED", additions: 10, deletions: 2, changedFiles: 1,
  headRefName: "feat/thing", repository: repo("me/app"), commits: { nodes: [] }, comments: { totalCount: 0, nodes: [] },
  reviews: { totalCount: 0, nodes: [] }, ...over,
});

test("classify reads conventional prefixes first, then keywords", () => {
  assert.deepEqual(
    ["fix(api): x", "Add login page", "Revert \"feat: y\"", "Bump lodash", "Rename folder", "wip"].map(classify),
    ["fix", "feat", "revert", "chore", "refactor", "other"],
  );
});

test("slopScore weights AI tells and floors short bodies at 120 words", () => {
  assert.deepEqual(slopScore("This PR introduces a comprehensive, robust and seamless fix — truly."), {
    score: 9, hits: ["—", "comprehensive", "robust", "seamless", "this pr introduces"],
  });
  assert.deepEqual(slopScore("Fixes the null check."), { score: 0, hits: [] });
});

test("buildStory summarises a tiny year exactly", () => {
  const prs = [
    pr({ title: "fix: crash on save", body: "🤖 Generated with [Claude Code](https://claude.com/claude-code)", createdAt: "2026-03-02T23:30:00Z", mergedAt: "2026-03-03T00:00:00Z", comments: { totalCount: 2, nodes: [{ author: { login: "coderabbitai[bot]" }, body: "nit" }, { author: { login: "alice" }, body: "lgtm" }] } }),
    pr({ title: "feat: dark mode", headRefName: "codex/dark-mode", createdAt: "2026-03-03T09:00:00Z", mergedAt: "2026-03-05T09:00:00Z", additions: 900, deletions: 100, changedFiles: 12, repository: repo("work/secret", true) }),
    pr({ number: 7, title: "Revert \"feat: dark mode\"", createdAt: "2026-03-07T10:00:00Z", mergedAt: null, state: "CLOSED" }),
  ];
  const s = buildStory({ viewer: { login: "me", name: "Me" }, prs, reviewedCount: 4, year: 2026, timeZone: "UTC", now: new Date("2026-01-09T12:00:00Z") });
  assert.deepEqual(s.totals, { opened: 3, merged: 2, closedUnmerged: 1, open: 0, mergeRate: 67, additions: 920, deletions: 104, reviewed: 4, repos: 2, workdays: 7, perWorkday: 0.4 });
  assert.deepEqual({ best: s.calendar.best, streak: s.calendar.streak, activeDays: s.calendar.activeDays }, { best: { date: "2026-03-03", n: 1 }, streak: 1, activeDays: 2 });
  assert.deepEqual(s.types, [{ type: "fix", n: 1, pct: 33 }, { type: "feat", n: 1, pct: 33 }, { type: "revert", n: 1, pct: 33 }]);
  assert.equal(s.persona.name, "The Fixer");
  assert.deepEqual({ name: s.clock.name, weekend: s.clock.weekend, weekdays: s.clock.weekdays }, { name: "Night Owl", weekend: 1, weekdays: [1, 1, 0, 0, 0, 1, 0] });
  assert.deepEqual(s.speed, {
    medianHours: 24.3, under1h: 1,
    fastest: { title: "fix: crash on save", hours: 0.5, repo: { name: "me/app", private: false }, url: prs[0].url },
    slowest: { title: "feat: dark mode", hours: 48, repo: { name: "work/secret", private: true }, url: prs[1].url },
  });
  assert.deepEqual(s.agents.by, [{ agent: "Claude Code", n: 1 }, { agent: "Codex", n: 1 }]);
  assert.equal(s.agents.pct, 67);
  assert.deepEqual(s.bots, { comments: 1, humanComments: 1, top: [{ login: "coderabbitai", n: 1 }] });
  assert.deepEqual(s.graveyard, { closed: 1, numbers: [7], reverts: 1, revertTitles: [{ title: "Revert \"feat: dark mode\"", repo: { name: "me/app", private: false } }] });
});

test("summarisePrompts counts words, skips slash commands and other years", () => {
  const at = (s) => new Date(s).getTime();
  const out = summarisePrompts([
    { display: "bro why is this broken", timestamp: at("2026-02-01T10:00:00") },
    { display: "continue", timestamp: at("2026-02-01T10:05:00") },
    { display: "Continue.", timestamp: at("2026-02-01T11:00:00") },
    { display: "/clear", timestamp: at("2026-02-01T11:01:00") },
    { display: "/keep-shipping", timestamp: at("2026-02-01T11:02:00") },
    { display: "please fix [Image #1]", timestamp: at("2026-02-01T23:00:00") },
    { display: "bro", timestamp: at("2025-12-31T10:00:00") },
  ], 2026);
  assert.deepEqual({ ...out, hours: undefined }, {
    total: 4, images: 1, longest: 22, hours: undefined,
    words: { bro: 1, wtf: 0, please: 1, thanks: 0, swears: 0, continue: 2 },
    topRepeat: { text: "continue", count: 2 },
    commands: [["keep-shipping", 1]],
  });
});

test("workdaysSoFar counts Mon to Fri up to today, or the whole of a past year", () => {
  assert.deepEqual(
    [workdaysSoFar(2026, new Date("2026-03-31T09:00:00Z")), workdaysSoFar(2026, new Date("2026-11-27T09:00:00Z")), workdaysSoFar(2025, new Date("2026-11-27T09:00:00Z"))],
    [64, 237, 261],
  );
});
