// The reviewers slide: who reviewed the user's PRs, the one rule for telling a person from an app, the slide itself,
// and the avatars fetched for it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { buildStory } from "../src/stats.js";
import { makePage } from "../src/page.js";

const TEMPLATE = readFileSync(new URL("../src/story.html", import.meta.url), "utf8");
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
function slides(D, { roast = false } = {}) {
  const start = TEMPLATE.indexOf("<script>\nconst D = ") + "<script>".length;
  const src = TEMPLATE.slice(start, TEMPLATE.indexOf("// ---------- player ----------")).replace("/*__DATA__*/null", () => JSON.stringify(D));
  return runInNewContext(`${src}\nroast = ${roast}; ({ S, ORDER })`, {});
}

// ---------- helpers ----------

let num = 0;
const pr = (over = {}) => ({
  title: "feat: add thing", body: "", url: `https://github.com/me/app/pull/${++num}`, createdAt: "2026-03-02T10:00:00Z", mergedAt: "2026-03-02T12:00:00Z", closedAt: null,
  state: "MERGED", additions: 10, deletions: 2, changedFiles: 1, headRefName: "feat/thing", repository: { nameWithOwner: "me/app", isPrivate: false },
  commits: { nodes: [] }, comments: { totalCount: 0, nodes: [] }, reviews: { totalCount: 0, nodes: [] }, ...over,
});
const U = (login) => ({ __typename: "User", login }), B = (login) => ({ __typename: "Bot", login });
const M = (login) => ({ __typename: "Mannequin", login }), E = (login) => ({ __typename: "EnterpriseUserAccount", login });
// Old data: an author as fetched before authors carried a type.
const O = (login) => ({ login });
const reviews = (...authors) => ({ totalCount: authors.length, nodes: authors.map((author) => ({ author, state: "APPROVED" })) });
const comments = (...authors) => ({ totalCount: authors.length, nodes: authors.map((author) => ({ author })) });
const story = (prs, { reviewedAuthors, local = null, presence = null, year = 2026 } = {}) =>
  buildStory({ viewer: { login: "me", name: "Me" }, prs, reviewedAuthors, local, presence, year, timeZone: "UTC", now: new Date("2026-11-27T00:00:00Z") });
// top: [login, n, back] rows.
const collab = ({ people, prs, agentPrs = 0, backKnown = true, unnamed = false, top = [] }) => ({ people, prs, agentPrs, backKnown, unnamed, top: top.map(([login, n, back = 0]) => ({ login, n, back })) });

// ---------- the collab block ----------

test("collab counts named human reviewers once per PR, leaves apps, the user and bad logins out, and reads back counts", () => {
  const s = story([
    pr({ headRefName: "codex/x", reviews: reviews(U("alice"), U("alice"), U("bob"), B("coderabbitai[bot]"), B("acme-gate"), U("renovate")) }),
    pr({ reviews: reviews(U("me"), null) }),
    pr({ reviews: reviews(U("alice"), U("constructor"), U("emu_user"), U("bad login!")) }),
    pr({ reviews: reviews(U("constructor")) }),
    pr({ reviews: reviews(B("acme-gate")) }),
    pr(),
  ], { reviewedAuthors: { alice: 5, bob: 3, emu_user: 2 } });
  assert.deepEqual(s.collab, collab({ people: 4, prs: 4, agentPrs: 1, unnamed: true, top: [["alice", 2, 5], ["constructor", 2, 0], ["bob", 1, 3]] }));
});

test("collab breaks ties by login, keeps three, and with no reviewed-authors list knows no back counts", () => {
  const s = story([pr({ reviews: reviews(U("dave"), U("carol")) }), pr({ reviews: reviews(U("bob"), U("alice")) })], { reviewedAuthors: null });
  const old = story([pr({ reviews: reviews(U("dave")) })]);
  assert.deepEqual([s.collab, old.collab], [
    collab({ people: 4, prs: 2, backKnown: false, top: [["alice", 1], ["bob", 1], ["carol", 1]] }),
    collab({ people: 1, prs: 1, backKnown: false, top: [["dave", 1]] }),
  ]);
});

test("a review from a deleted account beside two named reviewers marks the count as a floor", () => {
  const s = story([pr({ reviews: reviews(U("alice"), null) }), pr({ reviews: reviews(U("bob")) })], { reviewedAuthors: {} });
  assert.deepEqual(s.collab, collab({ people: 2, prs: 2, unnamed: true, top: [["alice", 1], ["bob", 1]] }));
});

test("a user login that is malformed or missing names nobody and marks the count as a floor", () => {
  assert.deepEqual([
    story([pr({ reviews: reviews(U("alice"), U("bad login!")) })], { reviewedAuthors: {} }).collab,
    story([pr({ reviews: reviews(U("alice"), U(null), { __typename: "User" }) })], { reviewedAuthors: {} }).collab,
  ], [
    collab({ people: 1, prs: 1, unnamed: true, top: [["alice", 1]] }),
    collab({ people: 1, prs: 1, unnamed: true, top: [["alice", 1]] }),
  ]);
});

// ---------- one author rule for every slide ----------

// Ten merges: eight reviewed only by an app with no [bot] suffix (one of them the fastest, one with its comment), one by
// a Mannequin (the biggest) and one by an enterprise account. as(login) types each author, or leaves the type off.
// One PR a week, so the rarity traits clear their floors.
const week = (i, h) => new Date(Date.UTC(2026, 1, 2 + i * 7, h)).toISOString();
const ruleStory = (app, person) => story([
  ...Array.from({ length: 8 }, (_, i) => pr({ createdAt: week(i, 10), mergedAt: week(i, i ? 14 : 11), reviews: reviews(app("acme-gate")), ...(i === 1 && { comments: comments(app("acme-gate")) }) })),
  pr({ createdAt: week(8, 10), mergedAt: week(8, 14), additions: 900, reviews: reviews(person.m("old-dev")) }),
  pr({ createdAt: week(9, 10), mergedAt: week(9, 14), reviews: reviews(person.e("ent-dev")) }),
]);
const slice = (s) => ({
  unreviewedMerged: s.totals.unreviewedMerged, fastest: s.speed.fastest.reviewedBy, biggest: s.biggest.reviewedBy,
  solo: s.rarity.traits.filter((x) => x.id === "soloAct" || x.id === "peerReviewed"), bots: s.bots, collab: s.collab,
});
const soloAct = { id: "soloAct", name: "Solo Act", points: 2, line: "80% of merges, no human review." };
const peerReviewed = { id: "peerReviewed", name: "Peer Reviewed", points: 1, line: "100% of merges had human review." };
const bots = (comments, humanComments, top) => ({ comments, humanComments, share: { label: `${Math.round((comments / (comments + humanComments)) * 100)}%`, cells: Math.round((comments / (comments + humanComments)) * 100) }, top });

test("an app with no [bot] suffix is not a human reviewer anywhere, and Mannequins and enterprise accounts are people nobody names", () => {
  assert.deepEqual(slice(ruleStory(B, { m: M, e: E })), {
    unreviewedMerged: 8, fastest: "bot", biggest: "person", solo: [soloAct],
    bots: bots(9, 2, [{ login: "a custom bot", n: 9 }]), collab: collab({ people: 0, prs: 2, backKnown: false, unnamed: true }),
  });
});

test("old data without author types keeps today's values on every slide, and names nobody, so the slide stays hidden", () => {
  assert.deepEqual(slice(ruleStory(O, { m: O, e: O })), {
    unreviewedMerged: 0, fastest: "person", biggest: "person", solo: [peerReviewed],
    bots: { comments: 0, humanComments: 11, share: { label: "0%", cells: 0 }, top: [] }, collab: collab({ people: 0, prs: 10, backKnown: false, unnamed: true }),
  });
});

test("a User account that isBot knows is tallied as that bot, by name, as today", () => {
  const s = story([pr({ reviews: reviews(U("renovate")), comments: comments(U("alice")) })]);
  assert.deepEqual([s.bots.top, s.totals.unreviewedMerged, s.collab], [[{ login: "renovate", n: 1 }], 1, collab({ people: 0, prs: 0, backKnown: false })]);
});

// ---------- the slide ----------

const D = (c, { local = null, logsFrom = null, year = 2026, today = "2026-11-27" } = {}) => {
  const s = story([pr()], { local });
  s.collab = c; s.agents.logsFrom = logsFrom; s.year = year; s.calendar.today = today; s.viewer.avatar = null;
  return s;
};
const L0 = { main: "Codex", used: ["Codex"], sessions: 1, prompts: null, phrase: null, subagents: null, skills: null, tokens: null };
const slide = (data, opts) => { const { S, ORDER } = slides(data, opts), s = S.find((x) => x.id === "collab"); return s ? { text: text(s.html()), x: s.x(), after: ORDER[ORDER.indexOf("collab") - 1] } : null; };
const SIG = "@me · PR Wrapped 2026 npx prwrapped";
const three = collab({ people: 12, prs: 480, agentPrs: 412, top: [["alice", 223, 31], ["bob", 166, 48], ["carol", 103, 0]] });

test("the slide lists up to three reviewers, with a back line only when known and above zero, after the bots slide", () => {
  assert.deepEqual(slide(D(three, { local: L0 })), {
    text: `Who reviewed you · 12 people The people who reviewed your PRs. alice 223 of your PRs · you reviewed 31 of theirs bob 166 of your PRs · you reviewed 48 of theirs carol 103 of your PRs 480 of your PRs got a human review, 412 of them with an AI agent in the loop. ${SIG}`,
    x: "My top reviewers this year: alice (223 PRs), bob (166) and carol (103). Thank you.",
    after: "bots",
  });
});

test("the slide hides back counts it does not know, says 1 person, a floor with + or at least, and a past year", () => {
  const unknown = collab({ people: 2, prs: 9, agentPrs: 0, backKnown: false, top: [["alice", 5, 4], ["bob", 2, 1]] });
  const one = collab({ people: 1, prs: 3, agentPrs: 2, top: [["alice", 3, 7]] });
  const floor = collab({ people: 1, prs: 3, agentPrs: 2, unnamed: true, top: [["alice", 3]] });
  assert.deepEqual([slide(D(unknown, { local: L0 })), slide(D(one, { local: L0 })), slide(D(one)), slide(D(floor, { local: L0, logsFrom: "20 May" })), slide(D(one, { local: L0, year: 2025 }))], [
    { text: `Who reviewed you · 2 people The people who reviewed your PRs. alice 5 of your PRs bob 2 of your PRs 9 of your PRs got a human review. ${SIG}`,
      x: "My top reviewers this year: alice (5 PRs) and bob (2). Thank you.", after: "bots" },
    { text: `Who reviewed you · 1 person The people who reviewed your PRs. alice 3 of your PRs · you reviewed 7 of theirs 3 of your PRs got a human review, 2 of them with an AI agent in the loop. ${SIG}`,
      x: "My top reviewer this year: alice (3 PRs). Thank you.", after: "bots" },
    { text: `Who reviewed you · 1 person The people who reviewed your PRs. alice 3 of your PRs · you reviewed 7 of theirs 3 of your PRs got a human review, at least 2 of them with an AI agent in the loop. ${SIG}`,
      x: "My top reviewer this year: alice (3 PRs). Thank you.", after: "bots" },
    { text: `Who reviewed you · 1+ people The people who reviewed your PRs. alice 3 of your PRs 3 of your PRs got a human review, at least 2 of them with an AI agent in the loop. ${SIG}`,
      x: "My top reviewer this year: alice (3 PRs). Thank you.", after: "bots" },
    { text: `Who reviewed you · 1 person The people who reviewed your PRs. alice 3 of your PRs · you reviewed 7 of theirs 3 of your PRs got a human review, 2 of them with an AI agent in the loop. @me · PR Wrapped 2025 npx prwrapped`,
      x: "My top reviewer in 2025: alice (3 PRs). Thank you.", after: "bots" },
  ]);
});

test("the slide shows only when someone reviewed two or more PRs, and is absent with no collab block", () => {
  const { collab: _, ...noBlock } = D(three);
  assert.deepEqual([slide(D(collab({ people: 3, prs: 3, top: [["a", 1], ["b", 1], ["c", 1]] }))), slide(D(collab({ people: 0, prs: 0 }))), slide(noBlock)], [null, null, null]);
});

test("logins and counts on the slide are escaped, and an avatar shows only as a data image", () => {
  const c = collab({ people: 2, prs: 3, top: [["<b>x</b>", 2], ["bob", 2]] });
  c.top[0].avatar = "data:image/png;base64,AAAA"; c.top[1].avatar = "javascript:alert(1)";
  const { S } = slides(D(c)), html = S.find((x) => x.id === "collab").html();
  const rows = html.match(/<div class="mid panel skills"[^>]*>(.*?)<\/div>\s*<div class="copy b"/s)[1].trim().replace(/>\s+</g, "><");
  const row = (i, face, login) => `<div class="srow in" style="--d:${i + 2}"><div class="slab"><span class="who">${face}<span class="sname">${login}</span></span><b>2</b></div><p class="hint">of your PRs</p></div>`;
  assert.deepEqual(rows, row(0, `<img class="rface" src="data:image/png;base64,AAAA" alt="">`, "&lt;b&gt;x&lt;/b&gt;") + row(1, `<i class="rface"></i>`, "bob"));
});

// ---------- privacy and avatars ----------

const raw = (prs) => ({ viewer: { login: "me", name: "Me", avatarUrl: "https://avatars.example/me" }, prs, reviewedCount: 0, templates: {}, reviewedAuthors: { alice: 2 } });
const page = (r, avatar, includePrivate = false) => makePage({ raw: r, year: 2026, timeZone: "UTC", home: "/nonexistent", env: {}, readLogs: false, includePrivate, isPublic: async () => false, avatar, now: new Date("2026-11-27T00:00:00Z") });
const secret = { nameWithOwner: "acme/secret-plans", isPrivate: true };

test("a redacted private-repo story shows reviewer handles and counts on the slide, and no repo name or title", async () => {
  const prs = [pr({ repository: secret, title: "feat: secret launch", reviews: reviews(U("alice"), U("bob")) }), pr({ repository: secret, title: "fix: secret thing", reviews: reviews(U("alice")) })];
  const { story: s } = await page(raw(prs), async () => null);
  const t = text(slides(s).S.find((x) => x.id === "collab").html());
  assert.deepEqual([t, /secret/.test(t)], [`Who reviewed you · 2 people The people who reviewed your PRs. alice 2 of your PRs · you reviewed 2 of theirs bob 1 of your PRs 2 of your PRs got a human review. ${SIG}`, false]);
});

test("makePage fetches the top three reviewers' avatars together, and none when the slide will not show", async () => {
  const fetchAll = async (prs) => {
    const asked = [];
    let open = 0, most = 0;
    const avatar = async (url) => { asked.push(url); most = Math.max(most, ++open); await new Promise((r) => setTimeout(r, 5)); open--; return url.includes("me") ? null : `data:image/png;base64,${Buffer.from(url).toString("base64")}`; };
    const { story: s } = await page(raw(prs), avatar);
    return { asked, most, avatars: s.collab.top.map((x) => x.avatar ?? "none") };
  };
  const four = [pr({ reviews: reviews(U("alice"), U("bob"), U("carol"), U("dave")) }), pr({ reviews: reviews(U("alice")) })];
  const gh = (l) => `https://github.com/${l}.png`, png = (l) => `data:image/png;base64,${Buffer.from(gh(l)).toString("base64")}`;
  assert.deepEqual([await fetchAll(four), await fetchAll([pr({ reviews: reviews(U("alice"), U("bob")) })])], [
    { asked: ["https://avatars.example/me", gh("alice"), gh("bob"), gh("carol")], most: 3, avatars: [png("alice"), png("bob"), png("carol")] },
    { asked: ["https://avatars.example/me"], most: 1, avatars: ["none", "none"] },
  ]);
});
