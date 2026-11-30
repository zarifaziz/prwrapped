import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { buildStory, userText, templateLines, wordCount, slopMeter, TELLS, SLOP_THRESHOLDS, SLOP_MIN_WORDS, REPEAT_MIN_PRS } from "../src/stats.js";
import { fetchTemplates, fetchGitHub, reviewedAuthors } from "../src/github.js";

const lines = (...ls) => ls.join("\n");
const repo = (name) => ({ nameWithOwner: name, isPrivate: false });
const pr = (body, name = "team/app") => ({
  title: "feat: add thing", body, url: `https://github.com/${name}/pull/${Math.random()}`, createdAt: "2026-03-02T10:00:00Z",
  mergedAt: "2026-03-02T12:00:00Z", closedAt: null, state: "MERGED", additions: 10, deletions: 2, changedFiles: 1,
  headRefName: "feat/thing", repository: repo(name), commits: { nodes: [] }, comments: { totalCount: 0, nodes: [] },
  reviews: { totalCount: 0, nodes: [] },
});
const story = (prs, templates) => buildStory({ viewer: { login: "me" }, prs, templates, year: 2026, now: new Date("2026-11-27T00:00:00Z") });
const tellCounts = (s) => s.slop.tells.map((t) => [t.sym, t.n]);
const one = (body, template) => userText([body], () => templateLines(template ? [template] : []))[0];

const TEMPLATE = lines(
  "<!-- Describe your change. Link the issue. -->",
  "## Summary",
  "",
  "## Checklist",
  "- [ ] Tests added",
  "- [ ] Docs updated",
  "**Breaking change?** No",
);

test("template lines go, whatever the tick state, spacing or comments; the user's own lines stay", () => {
  const body = lines(
    "<!-- Describe your change.",
    "Link the issue. -->",
    "##   Summary",
    "Caches the parsed config so reloads skip the disk.",
    "## Checklist",
    "- [x] Tests added",
    "  - [ ]   Docs updated  ",
    "- [x] Benchmarked on the big fixture",
    "**Breaking change?** No",
  );
  assert.equal(one(body, TEMPLATE), lines("", "Caches the parsed config so reloads skip the disk.", "- [x] Benchmarked on the big fixture"));
});

test("a line edited from the template is the user's and stays", () => {
  assert.equal(one(lines("## Summary", "**Breaking change?** Yes, the flag is renamed"), TEMPLATE), "**Breaking change?** Yes, the flag is renamed");
});

test("with no template only HTML comments and code go", () => {
  assert.equal(one(lines("<!-- hidden -->Visible", "```js", "a -> b", "```", "Uses `x -> y` here")), lines("Visible", "", "Uses   here"));
});

// Ten PRs with bodies; `footer` lines carry "Shipped by the release train." and every body has its own first line.
const repeated = (n, footer) => Array.from({ length: n }, (_, i) => lines(`Change number ${i}.`, ...(i < footer ? ["Shipped by the release train."] : [])));

test("a line in 30% of a user's PR bodies is stripped from all of them", () => {
  assert.deepEqual(userText(repeated(10, 3)).slice(0, 4), ["Change number 0.", "Change number 1.", "Change number 2.", "Change number 3."]);
});

test("a line in just under 30% of a user's PR bodies stays", () => {
  assert.deepEqual(userText(repeated(10, 2)).slice(0, 3), [
    lines("Change number 0.", "Shipped by the release train."), lines("Change number 1.", "Shipped by the release train."), "Change number 2.",
  ]);
});

test(`below ${REPEAT_MIN_PRS} PR bodies nothing counts as repeated, even a line in all of them`, () => {
  assert.deepEqual(userText(repeated(REPEAT_MIN_PRS - 1, REPEAT_MIN_PRS - 1)).slice(0, 2), [
    lines("Change number 0.", "Shipped by the release train."), lines("Change number 1.", "Shipped by the release train."),
  ]);
});

// The bodies `repeated(n, footer)` gives back once the footer counts as repeated, or with it kept as the user's text.
const footerStripped = (n) => Array.from({ length: n }, (_, i) => `Change number ${i}.`);
const footerKept = (n, footer) => repeated(n, footer);

test("with 17 PR bodies a line in 5 of them (29.4%) stays and a line in 6 of them (35.3%) is stripped", () => {
  assert.deepEqual([userText(repeated(17, 5)), userText(repeated(17, 6))], [footerKept(17, 5), footerStripped(17)]);
});

test("repeated lines are stripped from 10 PR bodies but not from 9", () => {
  assert.deepEqual([userText(repeated(9, 9)), userText(repeated(10, 10))], [footerKept(9, 9), footerStripped(10)]);
});

test("empty bodies do not count toward the 30%", () => {
  const bodies = [...repeated(10, 3), ...Array(10).fill("")];
  assert.deepEqual(userText(bodies).slice(0, 2), ["Change number 0.", "Change number 1."]);
});

test("a typed -> counts as an arrow in prose, but not in fenced or inline code", () => {
  const s = story([pr(lines("Parse -> validate → save.", "```rust", "fn f() -> u8 { 1 }", "~~~", "```", "Calls `a->b` and ``c -> d``."))]);
  assert.deepEqual(tellCounts(s), [["Ar", 2]]);
});

test("bold phrases, ticked boxes and \"this PR\" are not tells", () => {
  assert.deepEqual(TELLS.map((t) => t.sym), ["Em", "Ar", "Rb", "Ck", "Fu", "Sm"]);
  assert.deepEqual(tellCounts(story([pr(lines("**Bold** and **more bold**.", "- [x] done", "* [X] also done", "This PR fixes what this pr broke."))])), []);
});

test("words per PR are counted on the same stripped text as the tells", () => {
  const s = story([pr(lines("## Checklist", "- [x] Tests added", "One two three — four.", "```", "code — words here", "```"))], { "team/app": [TEMPLATE] });
  assert.deepEqual({ descWords: s.slop.descWords, emDashes: s.slop.emDashes, tells: tellCounts(s) }, { descWords: 5, emDashes: 1, tells: [["Em", 1]] });
});

// A team template full of tells (a "## Summary" heading, ✅ boxes and an arrow), filled in by hand.
const TEAM_TEMPLATE = lines("## Summary", "<!-- What does this PR change? -->", "", "## Checks", "- [ ] ✅ Tests pass", "- [ ] ✅ Lint passes", "- [ ] → Linked the ticket");
const handWritten = (i) => lines("## Summary", `Fixes the retry loop in worker ${i} so a timeout no longer drops the job.`, `We saw it ${i} times in staging last week and the logs showed the same stack.`,
  `The change keeps job ${i} on the queue and backs off for a few seconds before trying again, which matches the other workers.`,
  "## Checks", "- [x] ✅ Tests pass", "- [x] ✅ Lint passes", "- [ ] → Linked the ticket");

test("a team with a tell-heavy PR template that writes by hand scores Human", () => {
  const prs = Array.from({ length: 50 }, (_, i) => pr(handWritten(i)));
  const s = story(prs, { "team/app": [TEAM_TEMPLATE] });
  assert.deepEqual({ tells: tellCounts(s), descWords: s.slop.descWords, verdict: s.slop.meter.verdict }, { tells: [], descWords: 2700, verdict: "Human" });
  assert.equal(story(prs).slop.meter.verdict, "Human", "the 30% repeat rule alone also catches the template");
});

// What slopMeter returns for a rate of `per1k`; the zones follow from SLOP_THRESHOLDS on a 0 to 25 scale.
const meter = (per1k, verdict) => ({
  per1k, verdict, fill: Math.max(6, (per1k / 25) * 100),
  zones: [{ label: "human", from: 0, to: 12 }, { label: "suspicious", from: 12, to: 24 }, { label: "clanker", from: 24, to: 100 }],
});
const tells = (n) => [{ n }];

test("under 3 tells per 1,000 words is Human and exactly 3 is Suspicious", () => {
  assert.deepEqual([slopMeter(tells(6), 2001), slopMeter(tells(6), 2000)], [meter((6 / 2001) * 1000, "Human"), meter(3, "Suspicious")]);
});

test("under 6 tells per 1,000 words is Suspicious and exactly 6 is Clanker", () => {
  assert.deepEqual([slopMeter(tells(12), 2001), slopMeter(tells(12), 2000)], [meter((12 / 2001) * 1000, "Suspicious"), meter(6, "Clanker")]);
});

// ---------- the labelled sample ----------

const SAMPLE = JSON.parse(readFileSync(new URL("./fixtures/slop-sample.json", import.meta.url), "utf8"));
// What the verdict sees: a user whose PRs are drawn from one group, read until they pass SLOP_MIN_WORDS. Seeded, so exact.
function pseudoUsers(group, n = 5000) {
  const xs = SAMPLE.prs.filter((p) => p.group === group);
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  return Array.from({ length: n }, () => {
    let words = 0, tells = 0;
    while (words < SLOP_MIN_WORDS) { const x = xs[Math.floor(rnd() * xs.length)]; words += x.words; tells += Object.values(x.tells).reduce((a, b) => a + b, 0); }
    return (tells / words) * 1000;
  });
}
const share = (xs, f) => xs.filter(f).length / xs.length;
// The accepted false-positive rate: at most 1 in 100 human-written users called Clanker.
const HUMAN_CLANKER_MAX = 0.01;
// Measured with the cut-offs as set: 26 of 5,000 human-written users reach Suspicious,
// and 96 of 5,000 agent-written users fall below it.
const HUMAN_SUSPICIOUS_MAX = 26 / 5000;
const AGENT_HUMAN_MAX = 96 / 5000;

test("the sample was counted with the tells as they are now", () => {
  const hash = createHash("sha256").update(TELLS.map((t) => `${t.sym}:${t.count}`).join("\n")).digest("hex").slice(0, 16);
  assert.deepEqual({ hash, syms: Object.keys(SAMPLE.prs[0].tells), groups: [SAMPLE.prs.filter((p) => p.group === "human").length, SAMPLE.prs.filter((p) => p.group === "agent").length] },
    { hash: SAMPLE.tellsHash, syms: TELLS.map((t) => t.sym), groups: [50, 48] });
});

test("cut-offs keep human writers out of Clanker and agent writers out of Human", () => {
  const human = pseudoUsers("human"), agent = pseudoUsers("agent");
  assert.ok(share(human, (r) => r >= SLOP_THRESHOLDS.clanker) <= HUMAN_CLANKER_MAX, `human at Clanker: ${share(human, (r) => r >= SLOP_THRESHOLDS.clanker)}`);
  assert.ok(share(human, (r) => r >= SLOP_THRESHOLDS.suspicious) <= HUMAN_SUSPICIOUS_MAX, `human at Suspicious or worse: ${share(human, (r) => r >= SLOP_THRESHOLDS.suspicious)}`);
  assert.ok(share(agent, (r) => r < SLOP_THRESHOLDS.suspicious) <= AGENT_HUMAN_MAX, `agent at Human: ${share(agent, (r) => r < SLOP_THRESHOLDS.suspicious)}`);
});

// ---------- template fetch ----------

// Stubs GitHub's GraphQL endpoint: `reply` gets each query and its variables and returns { status, json }.
async function withGitHub(reply, fn) {
  const real = globalThis.fetch, calls = [];
  globalThis.fetch = async (_url, init) => {
    const { query, variables } = JSON.parse(init.body);
    calls.push(variables);
    const { status = 200, json } = reply(query, variables);
    return new Response(JSON.stringify(json), { status });
  };
  try { return { out: await fn(), calls: calls.length }; } finally { globalThis.fetch = real; }
}
const tree = (...entries) => ({ entries: entries.map(([name, type, object]) => ({ name, type, ...(object && { object }) })) });

test("fetchGitHub searches PRs a day either side of the UTC year and counts reviews over the user's own year", async () => {
  const queries = [];
  await withGitHub((q, v) => {
    if (!v.q) return { json: { data: { viewer: { login: "me", name: "Me", avatarUrl: "x" } } } };
    queries.push(v.q);
    return { json: { data: { search: { issueCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } };
  }, () => fetchGitHub("t", 2026, () => {}, "Australia/Sydney"));
  const month = (a, b) => `author:me is:pr created:${a}..${b}`;
  assert.deepEqual(queries, [
    month("2025-12-31", "2026-01-31"), month("2026-02-01", "2026-02-28"), month("2026-03-01", "2026-03-31"),
    month("2026-04-01", "2026-04-30"), month("2026-05-01", "2026-05-31"), month("2026-06-01", "2026-06-30"),
    month("2026-07-01", "2026-07-31"), month("2026-08-01", "2026-08-31"), month("2026-09-01", "2026-09-30"),
    month("2026-10-01", "2026-10-31"), month("2026-11-01", "2026-11-30"), month("2026-12-01", "2027-01-01"),
    "reviewed-by:me -author:me is:pr created:2025-12-31T13:00:00Z..2026-12-31T12:59:59Z",
    "reviewed-by:me -author:me is:pr created:2025-12-31T13:00:00Z..2026-12-31T12:59:59Z",
  ]);
});

// ---------- authors of the PRs the user reviewed ----------

const RANGE = "2025-12-31T13:00:00Z..2026-12-31T12:59:59Z";
// One page of the paging search. An author is a User login, null for a null node, or an author object as given.
const authorsPage = (authors, total, next = null) => ({ json: { data: { search: { issueCount: total, pageInfo: { hasNextPage: !!next, endCursor: next },
  nodes: authors.map((a) => (a === null ? null : { author: typeof a === "string" ? { __typename: "User", login: a } : a })) } } } });
const broken = { status: 502, json: {} };
// Serves pages in turn, keyed by the cursor asked for; a page given as [n, page] fails n times first.
const pager = (pages) => {
  const failed = {}, asked = [];
  return { asked, reply: (q, v) => {
    asked.push(v.after);
    const got = pages[v.after ?? "first"];
    if (Array.isArray(got)) { failed[v.after] = (failed[v.after] || 0) + 1; return failed[v.after] <= got[0] ? broken : got[1]; }
    return got;
  } };
};
const authorsOf = async (pages) => {
  const p = pager(pages);
  const { out } = await withGitHub(p.reply, () => reviewedAuthors("t", "me", RANGE, { wait: 0 }));
  return { out: out && { proto: Object.getPrototypeOf(out), ...out }, asked: p.asked };
};
const counts = (o) => ({ proto: null, ...o });

test("reviewedAuthors pages the search until hasNextPage is false, counts Users only, and keeps a login such as constructor as a plain key", async () => {
  assert.deepEqual(await authorsOf({
    first: authorsPage(["alice", "bob", "alice", { __typename: "Bot", login: "acme-gate" }], 6, "c1"),
    c1: authorsPage(["constructor", { __typename: "Organization", login: "acme" }], 6),
  }), { out: counts({ alice: 2, bob: 1, constructor: 1 }), asked: [null, "c1"] });
});

test("reviewedAuthors leaves out a User whose login is null or missing, and still counts the PR as seen", async () => {
  assert.deepEqual(await authorsOf({ first: authorsPage(["alice", { __typename: "User", login: null }, { __typename: "User" }], 3) }),
    { out: counts({ alice: 1 }), asked: [null] });
});

test("reviewedAuthors stops after 10 pages, the search's 1,000-result cap", async () => {
  const pages = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [i ? `c${i}` : "first", authorsPage(Array(100).fill("alice"), 1000, `c${i + 1}`)]));
  assert.deepEqual(await authorsOf(pages), { out: counts({ alice: 1000 }), asked: [null, "c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9"] });
});

test("reviewedAuthors gives null past 1,000 results, after a page fails twice, and when nodes come back null", async () => {
  assert.deepEqual([
    await authorsOf({ first: authorsPage(["alice"], 1001, "c1") }),
    await authorsOf({ first: authorsPage(["alice"], 2, "c1"), c1: [2, authorsPage(["bob"], 2)] }),
    await authorsOf({ first: authorsPage(["alice", null], 2) }),
  ], [
    { out: null, asked: [null] },
    { out: null, asked: [null, "c1", "c1"] },
    { out: null, asked: [null] },
  ]);
});

test("reviewedAuthors tries a failed page once more, and an answer the second time gives the full counts", async () => {
  assert.deepEqual(await authorsOf({ first: [1, authorsPage(["alice"], 2, "c1")], c1: [1, authorsPage(["bob"], 2)] }),
    { out: counts({ alice: 1, bob: 1 }), asked: [null, null, "c1", "c1"] });
});

test("fetchGitHub returns the same PRs, review count and templates when the reviewed-authors search fails, with no back counts", async () => {
  const pull = { ...pr("", "me/app"), number: 1, url: "https://github.com/me/app/pull/1", createdAt: "2026-03-02T10:00:00Z", mergedAt: null };
  const run = (authors) => withGitHub((q, v) => {
    if (q.includes("root:")) return { json: { data: { r0: { root: tree(["pull_request_template.md", "blob"]), docs: null, gh: null } } } };
    if (q.includes("f0:")) return { json: { data: { f0: { object: { text: "## Why" } } } } };
    if (!v.q) return { json: { data: { viewer: { login: "me", name: "Me", avatarUrl: "x" } } } };
    if (v.q.startsWith("reviewed-by")) return q.includes("first: 100") ? authors : { json: { data: { search: { issueCount: 7 } } } };
    const nodes = v.q.endsWith("2026-03-01..2026-03-31") ? [pull] : [];
    return { json: { data: { search: { issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } };
  }, () => fetchGitHub("t", 2026, () => {}, "UTC")).then(({ out }) => ({ ...out, reviewedAuthors: out.reviewedAuthors && { ...out.reviewedAuthors } }));
  const want = (reviewedAuthors) => ({ viewer: { login: "me", name: "Me", avatarUrl: "x" }, prs: [pull], reviewedCount: 7, templates: { "me/app": ["## Why"] }, reviewedAuthors });
  assert.deepEqual([await run(broken), await run(authorsPage(["alice"], 1))], [want(null), want({ alice: 1 })]);
});

test("fetchGitHub reads file lists for merged PRs in the user's own year only and returns them on the PRs", async () => {
  // In Sydney, 2025-12-31T14:00Z is 1 Jan 2026 and 2026-12-31T14:00Z is 1 Jan 2027.
  const merged = (number, createdAt) => ({ ...pr("", "me/app"), number, url: `https://github.com/me/app/pull/${number}`, createdAt, mergedAt: createdAt, additions: 30, deletions: 0 });
  const inside = merged(1, "2025-12-31T14:00:00Z"), outside = merged(2, "2026-12-31T14:00:00Z");
  const served = [{ path: "src/a.ts", additions: 20, deletions: 0 }, { path: "yarn.lock", additions: 10, deletions: 0 }];
  const asked = [];
  const { out } = await withGitHub((q, v) => {
    if (q.includes("pullRequest(")) { asked.push(v); return { json: { data: { p0: { pullRequest: { files: { pageInfo: { hasNextPage: false, endCursor: "x" }, nodes: served } } } } } }; }
    if (q.includes("root:")) return { json: { data: {} } };
    if (!v.q) return { json: { data: { viewer: { login: "me", name: "Me", avatarUrl: "x" } } } };
    if (v.q.startsWith("reviewed-by")) return { json: { data: { search: { issueCount: 0 } } } };
    const nodes = v.q.endsWith("2025-12-31..2026-01-31") ? [inside] : v.q.endsWith("2026-12-01..2027-01-01") ? [outside] : [];
    return { json: { data: { search: { issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } };
  }, () => fetchGitHub("t", 2026, () => {}, "Australia/Sydney"));
  assert.deepEqual([asked, out.prs.map((p) => [p.number, p.files ?? null, p.filesComplete ?? null])], [
    [{ o0: "me", n0: "app", i0: 1, a0: null }],
    [[1, served, true], [2, null, null]],
  ]);
});

test("fetchTemplates reads every standard location, any case, in two queries", async () => {
  const files = { "HEAD:PULL_REQUEST_TEMPLATE.md": "root", "HEAD:docs/pull_request_template.md": "docs", "HEAD:.github/Pull_Request_Template/bug.md": "bug", "HEAD:.github/Pull_Request_Template/feature.md": "feature" };
  const got = await withGitHub((q, v) => q.includes("root:")
    ? { json: { data: { r0: {
      root: tree(["PULL_REQUEST_TEMPLATE.md", "blob"], ["README.md", "blob"]),
      docs: tree(["pull_request_template.md", "blob"]),
      gh: tree(["workflows", "tree", tree(["ci.yml", "blob"])], ["Pull_Request_Template", "tree", tree(["bug.md", "blob"], ["feature.md", "blob"], ["notes.txt", "blob"])]),
    } } } }
    : { json: { data: Object.fromEntries(Object.keys(v).filter((k) => k[0] === "e").map((k) => [`f${k.slice(1)}`, { object: { text: files[v[k]] } }])) } },
  () => fetchTemplates("t", ["team/app"]));
  assert.deepEqual(got, { out: { "team/app": ["root", "docs", "bug", "feature"] }, calls: 2 });
});

test("fetchTemplates treats a missing template, an unreadable repo and an API error as no template", async () => {
  const missing = await withGitHub(() => ({ json: { data: { r0: { root: tree(["README.md", "blob"]), docs: null, gh: null } } } }), () => fetchTemplates("t", ["team/app"]));
  const unreadable = await withGitHub(() => ({ json: { data: { r0: null }, errors: [{ type: "NOT_FOUND", message: "Could not resolve to a Repository" }] } }), () => fetchTemplates("t", ["acme/secret"]));
  const broken = await withGitHub(() => ({ status: 400, json: { errors: [{ message: "Something went wrong" }] } }), () => fetchTemplates("t", ["team/app"]));
  assert.deepEqual([missing, unreadable, broken], [{ out: {}, calls: 1 }, { out: {}, calls: 1 }, { out: {}, calls: 1 }]);
});

test("fetchTemplates asks nothing when there are no repos", async () => {
  assert.deepEqual(await withGitHub(() => assert.fail("no request expected"), () => fetchTemplates("t", [])), { out: {}, calls: 0 });
});
