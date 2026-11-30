import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStory, classify, slopScore, workdaysSoFar, redactPrivate } from "../src/stats.js";
import { classifySkill } from "../src/publishers.js";
import { TITLES, NOUNS } from "../scripts/gallery/build.mjs";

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

test("classify reads area prefixes and plain verbs only for a title the prefix and keyword rules leave untyped", () => {
  const titles = {
    "[ty] Skip wrapper overloads": "fix", "agentHost: feat: expose commands": "feat", "[ty] editor: show the caret": "feat",
    "Don't fail the release": "fix", "Don’t fail the release": "fix", "Make sure x is not null": "fix", "Do not panic on empty input": "fix",
    "Optimize webpack output": "refactor", "Store MIR statements in ThinVec": "refactor", "Rollup of 8 pull requests": "chore",
    "Release v1.2.0": "chore", "miri subtree update": "chore", "Allow spaces in mixins": "feat",
    "balanced: tune weights": "other", "Release loader callbacks": "other", "Release 2026 roadmap": "other",
    "Use-after-free in parser": "other", "Share button for posts": "other", "PEE-123 billing tweaks": "other",
    "[ty] revert: bad change": "other", "Do not merge: testing": "other", "Don't merge yet": "other",
    "other: fix crash": "fix", "[ty] Build bound method overloads": "other",
  };
  assert.deepEqual(Object.fromEntries(Object.keys(titles).map((t) => [t, classify(t)])), titles);
});

test("every gallery title made for the other type classifies as other, whatever noun fills it", () => {
  const titles = TITLES.other.flatMap((t) => NOUNS.map((x) => t.replace("{x}", x)));
  assert.deepEqual(titles.filter((t) => classify(t) !== "other"), []);
});

// A story from titles alone, in order. Only the persona block is read.
const personaOf = (titles) => buildStory({ viewer: { login: "me" }, prs: titles.map((title) => pr({ title })), year: 2026, timeZone: "UTC", now: new Date("2026-04-05T00:00:00Z") }).persona;
const many = (t, n) => Array(n).fill(t);
const persona = (type, name, pct, floorPct, kinds) => ({ type, name, line: PERSONAS_LINE[type], pct, floorPct, kinds });
const PERSONAS_LINE = { fix: "Something broke. You were already on it.", balanced: "No type reached 20%.", other: "Your titles defy classification." };

test("a persona needs 20% of PRs; otherwise The All-Rounder, and The Wildcard only when no title has a type", () => {
  assert.deepEqual([
    personaOf([...many("fix: a", 2), ...many("feat: b", 2), ...many("docs: c", 2), ...many("chore: d", 2), "refactor: e", "wip"]),
    personaOf(["fix: a", "feat: b", "docs: c", "chore: d", "refactor: e", ...many("wip", 5)]),
    personaOf(many("wip", 3)),
    personaOf([...many("fix: a", 4), ...many("feat: b", 4), ...many("docs: c", 4), ...many("chore: d", 4), ...many("test: e", 4), "wip"]),
    personaOf([...many("fix: a", 5), ...many("feat: b", 5), ...many("docs: c", 5), ...many("chore: d", 5), ...many("test: e", 5)]),
    personaOf(["Handle null", "Show the caret", "wip", "wip"]),
  ], [
    persona("fix", "The Fixer", 20, 20, "fixes"),
    persona("balanced", "The All-Rounder", 10, 10, "fixes"),
    persona("other", "The Wildcard", 100, 100, "unclassifiable"),
    persona("balanced", "The All-Rounder", 19, 19, "fixes"),
    persona("fix", "The Fixer", 20, 20, "fixes"),
    persona("fix", "The Fixer", 25, 25, "fixes"),
  ]);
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
  assert.deepEqual(s.totals, { opened: 3, merged: 2, closedUnmerged: 1, open: 0, mergeRate: 67, additions: 920, deletions: 104, reviewed: 4, repos: 2, mergedAdditions: 910, mergedDeletions: 102, netNegativeMerged: 0, unreviewedMerged: 2, workdays: 7, perWorkday: 0.4 });
  assert.deepEqual({ best: s.calendar.best, streak: s.calendar.streak, activeDays: s.calendar.activeDays }, { best: { date: "2026-03-03", n: 1 }, streak: 1, activeDays: 2 });
  assert.deepEqual(s.types, [{ type: "fix", n: 1, pct: 33 }, { type: "feat", n: 1, pct: 33 }, { type: "revert", n: 1, pct: 33 }]);
  assert.equal(s.persona.name, "The Fixer");
  assert.deepEqual({ name: s.clock.name, weekend: s.clock.weekend, weekdays: s.clock.weekdays }, { name: "Night Owl", weekend: 1, weekdays: [1, 1, 0, 0, 0, 1, 0] });
  assert.deepEqual(s.speed, {
    medianHours: 24.3, medianHoursRaw: 24.25, fastestSeconds: 1800, under1h: 1,
    fastest: { title: "fix: crash on save", hours: 0.5, reviewedBy: null, repo: { name: "me/app", private: false }, url: prs[0].url },
    slowest: { title: "feat: dark mode", hours: 48, reviewedBy: null, repo: { name: "work/secret", private: true }, url: prs[1].url },
  });
  assert.deepEqual(s.agents.by, [{ agent: "Claude Code", n: 1 }, { agent: "Codex", n: 1 }]);
  assert.deepEqual({ prs: s.agents.prs, pct: s.agents.pct, signed: s.agents.signed, inLoopOnly: s.agents.inLoopOnly }, { prs: 2, pct: 67, signed: 2, inLoopOnly: 0 });
  assert.deepEqual(s.bots, { comments: 1, humanComments: 1, share: { label: "50%", cells: 50 }, top: [{ login: "coderabbitai", n: 1 }] });
  assert.deepEqual(s.graveyard, { closed: 1, reverts: 1, revertTitles: [{ title: "Revert \"feat: dark mode\"", repo: { name: "me/app", private: false } }] });
});

test("only PRs opened in the story year on the user's clock count, the same set on every slide, east and west of UTC", () => {
  const at = (createdAt, mergedAt = createdAt) => pr({ createdAt, mergedAt });
  const prs = [
    at("2025-12-31T20:00:00Z"), // 1 Jan 2026 07:00 in Sydney, 31 Dec 2025 12:00 in Los Angeles
    at("2026-01-01T05:00:00Z"), // 1 Jan 2026 16:00 in Sydney, 31 Dec 2025 21:00 in Los Angeles
    at("2026-06-01T00:00:00Z"),
    at("2026-12-31T20:00:00Z"), // 1 Jan 2027 07:00 in Sydney, 31 Dec 2026 12:00 in Los Angeles
    at("2027-01-01T05:00:00Z"), // 1 Jan 2027 16:00 in Sydney, 31 Dec 2026 21:00 in Los Angeles
  ];
  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  const counts = (timeZone) => {
    const s = buildStory({ viewer: { login: "me" }, prs, year: 2026, timeZone, now: new Date("2027-02-01T00:00:00Z") });
    const days = s.calendar.openedDaily;
    return [s.totals.opened, s.totals.merged, sum(days), sum(s.calendar.daily), sum(s.clock.hours), s.repos[0].n, days.findIndex(Boolean), days.findLastIndex(Boolean)];
  };
  // Days are counted from 1 Jan: 150 is 31 May, 151 is 1 Jun and 364 is 31 Dec.
  assert.deepEqual([counts("Australia/Sydney"), counts("America/Los_Angeles"), counts("UTC")], [[3, 3, 3, 3, 3, 3, 0, 151], [3, 3, 3, 3, 3, 3, 150, 364], [3, 3, 3, 3, 3, 3, 0, 364]]);
});

test("workdaysSoFar counts Mon to Fri up to today, or the whole of a past year", () => {
  assert.deepEqual(
    [workdaysSoFar(2026, new Date("2026-03-31T09:00:00Z")), workdaysSoFar(2026, new Date("2026-11-27T09:00:00Z")), workdaysSoFar(2025, new Date("2026-11-27T09:00:00Z"))],
    [64, 237, 261],
  );
});

test("an agent prompt in the PR's repo within 2 hours before it opened counts as agent in the loop, and one a minute earlier does not", () => {
  const prs = [
    pr({ title: "fix: a", body: "", headRefName: "fix/a", createdAt: "2026-04-01T10:00:00Z", repository: repo("Me/App") }),
    pr({ title: "fix: b", body: "", headRefName: "fix/b", createdAt: "2026-04-03T10:00:00Z", repository: repo("me/app") }),
    pr({ title: "fix: c", body: "", headRefName: "fix/c", createdAt: "2026-04-01T10:00:00Z", repository: repo("me/other") }),
  ];
  const presence = { byRepo: { "me/app": [Date.parse("2026-04-01T08:00:00Z"), Date.parse("2026-04-03T07:59:00Z")] }, since: Date.parse("2026-01-01T00:00:00Z") };
  const s = buildStory({ viewer: { login: "me" }, prs, presence, year: 2026, now: new Date("2026-04-05T00:00:00Z") });
  assert.deepEqual(
    { prs: s.agents.prs, pct: s.agents.pct, signed: s.agents.signed, inLoopOnly: s.agents.inLoopOnly, windowHours: s.agents.windowHours, logsFrom: s.agents.logsFrom },
    { prs: 1, pct: 33, signed: 0, inLoopOnly: 1, windowHours: 2, logsFrom: null },
  );
});

test("classifySkill credits plugins, packs (only next to a marker skill), then the skill's own repo", () => {
  assert.deepEqual(
    [
      classifySkill("superpowers:brainstorming", { login: "me" }),
      classifySkill("acme-internal:deploy", { login: "me" }),
      classifySkill("handoff", { siblings: ["ask-matt"], login: "me" }),
      classifySkill("handoff", { siblings: [], repo: "me/agent-scripts", login: "me" }),
      classifySkill("lint-fix", { repo: "acme/tools", login: "me" }),
    ],
    [
      { id: "obra/superpowers", owner: "obra", mine: false },
      { id: "you", owner: "me", mine: true },
      { id: "mattpocock/skills", owner: "mattpocock", mine: false },
      { id: "you", owner: "me", mine: true },
      { id: "acme/tools", owner: "acme", mine: false },
    ],
  );
});

test("redactPrivate removes titles, urls and names of private repos and keeps public ones", () => {
  const prs = [
    pr({ title: "secret feature", body: "", repository: repo("acme/secret", true), additions: 999 }),
    pr({ title: "public fix", body: "", repository: repo("me/app"), additions: 1 }),
  ];
  const s = redactPrivate(buildStory({ viewer: { login: "me" }, prs, year: 2026, now: new Date("2026-04-05T00:00:00Z") }));
  assert.deepEqual(s.biggest, { title: null, additions: 999, deletions: 2, deletionShare: 0.002, files: 1, filtered: false, reviewedBy: null, repo: { name: "private", private: true }, url: null, quote: null });
  assert.deepEqual(s.repos, [{ name: "private", private: true, n: 1 }, { name: "me/app", private: false, n: 1 }]);
  assert.equal(JSON.stringify(s).includes("acme") || JSON.stringify(s).includes("secret"), false);
});

test("bots are named only when well known; custom bots stay anonymous", () => {
  const prs = [pr({ comments: { totalCount: 3, nodes: [{ author: { login: "coderabbitai[bot]" } }, { author: { login: "acme-review[bot]" } }, { author: { login: "acme-review[bot]" } }] } })];
  const s = buildStory({ viewer: { login: "me" }, prs, year: 2026, now: new Date("2026-04-05T00:00:00Z") });
  assert.deepEqual(s.bots.top, [{ login: "a custom bot", n: 2 }, { login: "coderabbitai", n: 1 }]);
});

test("slop tells count each typographic tell across PR descriptions", () => {
  const prs = [
    pr({ body: "This PR adds **two** things — fast → safe.\n- [x] tested\n- [ ] docs" }),
    pr({ body: "## Summary\nMore — and more. 🤖 Generated" }),
  ];
  const s = buildStory({ viewer: { login: "me" }, prs, year: 2026, now: new Date("2026-04-05T00:00:00Z") });
  assert.deepEqual(s.slop.tells.map((x) => [x.sym, x.n]), [["Em", 2], ["Ar", 1], ["Rb", 1], ["Sm", 1]]);
});

test("agents.ring splits every PR into one segment per signer, then prompted-only, then no agent", () => {
  const claude = { body: "🤖 Generated with [Claude Code](https://claude.com/claude-code)" };
  const prs = [pr(claude), pr(claude), pr(claude), pr({ headRefName: "codex/dark-mode" }), pr({ headRefName: "me/by-hand" })];
  const s = buildStory({ viewer: { login: "me", name: "Me" }, prs, year: 2026, timeZone: "UTC", now: new Date("2026-03-09T12:00:00Z") });
  assert.deepEqual(s.agents.ring, [
    { kind: "signed", agent: "Claude Code", n: 3 },
    { kind: "signed", agent: "Codex", n: 1 },
    { kind: "none", n: 1 },
  ]);
});

test("agents.ring puts PRs opened after a prompt between the signers and the no-agent remainder", () => {
  const prs = [
    pr({ headRefName: "codex/a", createdAt: "2026-04-01T10:00:00Z", repository: repo("me/app") }),
    pr({ body: "", headRefName: "fix/b", createdAt: "2026-04-01T10:00:00Z", repository: repo("me/app") }),
    pr({ body: "", headRefName: "fix/c", createdAt: "2026-04-01T10:00:00Z", repository: repo("me/other") }),
  ];
  const presence = { byRepo: { "me/app": [Date.parse("2026-04-01T09:00:00Z")] }, since: Date.parse("2026-01-01T00:00:00Z") };
  const s = buildStory({ viewer: { login: "me" }, prs, presence, year: 2026, now: new Date("2026-04-05T00:00:00Z") });
  assert.deepEqual(s.agents.ring, [
    { kind: "signed", agent: "Codex", n: 1 },
    { kind: "prompted", n: 1 },
    { kind: "none", n: 1 },
  ]);
});

test("agents.ring keeps the top three signers and folds the rest into other agents", () => {
  const branches = ["claude/a", "claude/b", "claude/c", "codex/a", "codex/b", "copilot/a", "cursor/a", "devin/a"];
  const prs = branches.map((headRefName) => pr({ body: "", headRefName }));
  const s = buildStory({ viewer: { login: "me" }, prs, year: 2026, now: new Date("2026-04-05T00:00:00Z") });
  const signed = (agent, n) => ({ kind: "signed", agent, n });
  assert.deepEqual(s.agents.ring, [signed("Claude Code", 3), signed("Codex", 2), signed("Copilot", 1), signed("other agents", 2)]);
});
