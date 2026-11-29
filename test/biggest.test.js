// The biggest PR slide counts only hand-written lines, and shows that count only when the file lists prove the PR
// is the biggest; otherwise it shows the raw biggest PR with raw numbers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStory, isWritten, counted, upper, biggestOf } from "../src/stats.js";
import { fetchBiggestFiles } from "../src/github.js";
import { SCENARIOS } from "../scripts/gallery/scenarios.mjs";
import { makePrs } from "../scripts/gallery/build.mjs";

let seq = 0;
const pr = (over = {}) => {
  const n = ++seq;
  return {
    number: n, title: `feat: change ${n}`, body: "", url: `https://github.com/me/app/pull/${n}`, createdAt: "2026-03-02T10:00:00Z", mergedAt: "2026-03-02T12:00:00Z",
    closedAt: null, state: "MERGED", additions: 10, deletions: 2, changedFiles: 1, headRefName: "feat/x", repository: { nameWithOwner: "me/app", isPrivate: false },
    commits: { nodes: [] }, comments: { totalCount: 0, nodes: [] }, reviews: { totalCount: 0, nodes: [] }, ...over,
  };
};
const file = (path, additions, deletions = 0) => ({ path, additions, deletions });
const sum = (files, k) => files.reduce((n, f) => n + f[k], 0);
// A PR whose whole file list was read, so its raw totals are the sums of its files.
const read = (files, over = {}) => pr({ files, filesComplete: true, additions: sum(files, "additions"), deletions: sum(files, "deletions"), changedFiles: files.length, ...over });
const story = (prs) => buildStory({ viewer: { login: "me" }, prs, year: 2026, timeZone: "UTC", now: new Date("2026-11-27T00:00:00Z") });
// What the page gets for PR p shown with these numbers.
const big = (p, { additions, deletions, deletionShare, files, filtered }) => ({ title: p.title, additions, deletions, deletionShare, files, filtered, reviewedBy: null, repo: { name: "me/app", private: false }, url: p.url });

// ---------- which files count ----------

test("isWritten keeps hand-written files and leaves out lockfiles, vendored, built, generated and data files", () => {
  const kept = [
    "src/app.ts", "docs/guide.md", "infra/deploy.yaml", "db/001_init.sql", "app/src/main/AndroidManifest.xml", "build/lib/task.ts", "out/report.html",
    "scripts/dist", "BUILD", "CMakeLists.txt", "native/CMakeLists.txt", "SRC/App.TS", "Dockerfile", "src/vendor.ts", "lib/generated.py", "src/lockfile.ts",
    "src/mapper.go", "src/snapshot.ts", "test/app.test.js", "styles/main.css", "src/mutex.lock.ts", "db/row.lock.go",
  ];
  const left = [
    "package-lock.json", "yarn.lock", "Cargo.lock", "bun.lockb", "pnpm-lock.yaml", "go.sum", "go.work.sum", "Gemfile.lock", "packages.lock.json",
    "gradle.lockfile", "ios/Package.resolved", "ios/Cartfile.resolved", ".pnp.cjs", ".github/workflows/triage.lock.yml", "x.lock.yml", "x.lock.yaml", ".terraform.lock.hcl",
    "node_modules/react/index.js", "Web/Vendor/jquery.js", "third_party/zlib/inflate.c", "ios/Pods/A/b.m", ".venv/lib/x.py", "VENV/bin/activate",
    "lib/python3.12/site-packages/y.py", "dist/app.js", "packages/ui/compiled/x.js", ".next/server/page.js", "coverage/lcov-report/index.html",
    "htmlcov/index.html", ".yarn/releases/yarn.cjs", "bower_components/x.js", "test/__snapshots__/a.test.js.snap", "src/__generated__/schema.ts",
    "api/generated/client.ts", "test/__fixtures__/a.ts", "pkg/testdata/in.go", "test/cassettes/a.yaml",
    "src/a.snap", "public/app.min.js", "public/app.min.css", "public/app.js.map", "build/app.bundle.js", "build/1.chunk.js", "api/x.pb.go", "x.pb.cc",
    "x.pb.h", "x.pb.ts", "x_pb.js", "x_pb.d.ts", "x_pb2.py", "x_pb2_grpc.py", "lib/a.g.dart", "lib/a.freezed.dart", "Form1.Designer.cs",
    "App.xcodeproj/project.pbxproj", "Main.xib", "Main.storyboard", "api/client.generated.ts", "schema.gen.go", "zz_generated.deepcopy.go",
    "fixtures/cases.json", "DATA.JSON", "a.jsonl", "a.ndjson", "map.geojson", "data.csv", "data.tsv", "logo.svg", "nb.ipynb", "run.log",
    "evals/prompts.txt", "requirements.txt",
  ];
  const all = [...kept, ...left];
  assert.deepEqual(Object.fromEntries(all.map((p) => [p, isWritten(p)])), Object.fromEntries([...kept.map((p) => [p, true]), ...left.map((p) => [p, false])]));
});

test("counted sums the kept files; upper adds the additions not yet seen", () => {
  const none = pr({ additions: 500, deletions: 20 });
  const half = pr({ additions: 1000, deletions: 40, files: [file("src/a.ts", 100, 4), file("package-lock.json", 300, 30)], filesComplete: false });
  const full = read([file("src/a.ts", 100, 5), file("src/b.ts", 7, 1), file("data.json", 50, 1)]);
  // The bound never falls below the lines already counted, even when a list shows more additions than the PR's total.
  const over = pr({ additions: 50, deletions: 0, files: [file("src/a.ts", 80)], filesComplete: false });
  assert.deepEqual([none, half, full, over].map((p) => [counted(p), upper(p)]), [
    [{ additions: 0, deletions: 0, files: 0, dropped: 0 }, 500],
    [{ additions: 100, deletions: 4, files: 1, dropped: 1 }, 700],
    [{ additions: 107, deletions: 6, files: 2, dropped: 1 }, 107],
    [{ additions: 80, deletions: 0, files: 1, dropped: 0 }, 80],
  ]);
});

// ---------- which PR is proven biggest ----------

test("biggestOf: a fully read leader no other PR can beat is proven", () => {
  const a = read([file("src/a.ts", 120)]), b = read([file("src/b.ts", 50), file("data.json", 900)]), c = pr({ additions: 100 });
  assert.deepEqual(biggestOf([b, a, c]), { pr: a, blockers: [] });
});

test("biggestOf: an unread PR with more raw additions blocks the leader", () => {
  const a = read([file("src/a.ts", 120)]), c = pr({ additions: 500 });
  assert.deepEqual(biggestOf([a, c]), { pr: null, blockers: [c] });
});

test("biggestOf: a half-read PR blocks only while the lines not yet seen could beat the leader", () => {
  const a = read([file("src/a.ts", 120)]);
  const low = pr({ additions: 1000, files: [file("src/x.ts", 10), file("package-lock.json", 900)], filesComplete: false });
  const high = pr({ additions: 1000, files: [file("src/x.ts", 10), file("package-lock.json", 800)], filesComplete: false });
  assert.deepEqual(biggestOf([a, low, high]), { pr: null, blockers: [high] });
});

test("biggestOf: an unread PR whose raw additions equal the leader's count still blocks", () => {
  const a = read([file("src/a.ts", 120)]), u = pr({ additions: 120 });
  assert.deepEqual(biggestOf([a, u]), { pr: null, blockers: [u] });
});

test("biggestOf: between fully read PRs a tie goes to more deleted lines, then the first listed", () => {
  const a = read([file("src/a.ts", 100, 5)]), b = read([file("src/b.ts", 100, 9)]), c = read([file("src/c.ts", 100, 9)]);
  assert.deepEqual(biggestOf([a, b, c]), { pr: b, blockers: [] });
});

test("biggestOf: when every PR counts 0 nothing is proven", () => {
  assert.deepEqual(biggestOf([read([file("config.json", 40)]), read([file("yarn.lock", 10)])]), { pr: null, blockers: [] });
});

test("biggestOf: with no file lists every PR with additions blocks, largest first, ties in listed order", () => {
  const x = pr({ additions: 50 }), y = pr({ additions: 300 }), z = pr({ additions: 50 }), w = pr({ additions: 0, deletions: 90 });
  assert.deepEqual(biggestOf([x, y, z, w]), { pr: null, blockers: [y, x, z] });
});

test("biggestOf: a list that ended with additions or deletions still unseen blocks and never leads", () => {
  const a = read([file("src/a.ts", 120)]);
  const shortAdds = pr({ additions: 800, deletions: 0, files: [file("src/e.ts", 500)], filesComplete: true });
  const shortDels = pr({ additions: 500, deletions: 40, files: [file("src/f.ts", 500)], filesComplete: true });
  assert.deepEqual([biggestOf([a, shortDels, shortAdds]), biggestOf([shortDels])], [{ pr: null, blockers: [shortAdds, shortDels] }, { pr: null, blockers: [shortDels] }]);
});

test("biggestOf: a list with pages still to come never leads, even when the pages read hold all of the PR's lines", () => {
  const open = pr({ additions: 100, deletions: 0, files: [file("src/a.ts", 100)], filesComplete: false });
  assert.deepEqual(biggestOf([open]), { pr: null, blockers: [open] });
});

// ---------- what the page gets ----------

test("a proven biggest PR carries its counted numbers and filtered: true", () => {
  const data = read([file("data/big.json", 90000), file("src/load.ts", 40)]);
  const locky = read([file("package-lock.json", 5000), file("src/x.ts", 30)]);
  const real = read([file("src/a.ts", 400, 50), file("src/b.ts", 200, 10), file("yarn.lock", 100, 300)]);
  const rawWinner = read([file("src/a.ts", 300), file("package-lock.json", 20)]), small = read([file("src/b.ts", 10)]);
  assert.deepEqual([story([data, locky, real]).biggest, story([small, rawWinner]).biggest], [
    big(real, { additions: 600, deletions: 60, deletionShare: 0.091, files: 2, filtered: true }),
    big(rawWinner, { additions: 300, deletions: 0, deletionShare: 0, files: 1, filtered: true }),
  ]);
});

test("a proven biggest PR with nothing left out is filtered only when a data PR outranked it on raw lines", () => {
  const winner = read([file("src/a.ts", 50, 3), file("src/b.ts", 30), file("src/c.ts", 7)]), other = read([file("src/x.ts", 20)]);
  const data = read([file("fixtures/cases.json", 108000)]);
  assert.deepEqual([story([other, winner]).biggest, story([data, other, winner]).biggest], [
    big(winner, { additions: 87, deletions: 3, deletionShare: 0.033, files: 3, filtered: false }),
    big(winner, { additions: 87, deletions: 3, deletionShare: 0.033, files: 3, filtered: true }),
  ]);
});

test("without proof the raw biggest PR shows, ranked by added lines and then deleted lines", () => {
  const deleter = pr({ additions: 10, deletions: 500, changedFiles: 4 }), adder = pr({ additions: 87, deletions: 0, changedFiles: 3 });
  const tieLow = pr({ additions: 50, deletions: 1, changedFiles: 2 }), tieHigh = pr({ additions: 50, deletions: 9, changedFiles: 5 });
  assert.deepEqual([story([deleter, adder]).biggest, story([tieLow, tieHigh]).biggest], [
    big(adder, { additions: 87, deletions: 0, deletionShare: 0, files: 3, filtered: false }),
    big(tieHigh, { additions: 50, deletions: 9, deletionShare: 0.153, files: 5, filtered: false }),
  ]);
});

test("a PR outside the user's year never counts toward the biggest", () => {
  const late = read([file("src/a.ts", 900)], { createdAt: "2026-12-31T20:00:00Z", mergedAt: "2026-12-31T21:00:00Z" }), inside = read([file("src/b.ts", 40)]);
  assert.deepEqual(buildStory({ viewer: { login: "me" }, prs: [late, inside], year: 2026, timeZone: "Australia/Sydney", now: new Date("2027-01-05T00:00:00Z") }).biggest,
    big(inside, { additions: 40, deletions: 0, deletionShare: 0, files: 1, filtered: false }));
});

// ---------- fetching file lists ----------

// Serves GitHub's GraphQL endpoint from `lists`, the whole file list of each PR by number, 100 files a page, with the
// cursor as the offset reached. `shape(j, number, files)` can replace an alias's answer. Records every query.
async function serveFiles(lists, fn, { shape = (j, n, files) => ({ pullRequest: { files } }), status = 200, throws = false } = {}) {
  const real = globalThis.fetch, calls = [];
  globalThis.fetch = async (_url, init) => {
    const { query, variables } = JSON.parse(init.body);
    calls.push({ query, variables });
    if (throws) throw new TypeError("fetch failed");
    if (status !== 200) return new Response("{}", { status });
    const data = {};
    for (let j = 0; `i${j}` in variables; j++) {
      const n = variables[`i${j}`], from = Number(variables[`a${j}`] ?? 0), all = lists[n];
      data[`p${j}`] = shape(j, n, { pageInfo: { hasNextPage: from + 100 < all.length, endCursor: String(from + 100) }, nodes: all.slice(from, from + 100) });
    }
    return new Response(JSON.stringify({ data }), { status: 200 });
  };
  try { await fn(); return calls; } finally { globalThis.fetch = real; }
}
const many = (n, path, lines) => Array.from({ length: n }, (_, i) => file(`${path}${i}.ts`, lines));
// A merged PR whose raw totals match the served list, but with no list read yet.
const unread = (files, over = {}) => pr({ additions: sum(files, "additions"), deletions: sum(files, "deletions"), changedFiles: files.length, ...over });
const ALIAS = (j) => `p${j}: repository(owner: $o${j}, name: $n${j}) { pullRequest(number: $i${j}) { files(first: 100, after: $a${j}) { pageInfo { hasNextPage endCursor } nodes { path additions deletions } } } }`;
const QUERY = (n) => `query(${Array.from({ length: n }, (_, j) => `$o${j}: String!, $n${j}: String!, $i${j}: Int!, $a${j}: String`).join(", ")}) { ${Array.from({ length: n }, (_, j) => ALIAS(j)).join("\n")} }`;
const asks = (...prs) => Object.fromEntries(prs.flatMap(([p, cursor], j) => [[`o${j}`, "me"], [`n${j}`, "app"], [`i${j}`, p.number], [`a${j}`, cursor]]));
const sentVars = (calls) => calls.map((c) => c.variables);

test("fetchBiggestFiles reads the top ten PRs in one query and stops once they prove a leader", async () => {
  const fs = Array.from({ length: 12 }, (_, i) => [file(`src/f${i}.ts`, 1200 - i * 100)]), prs = fs.map((f) => unread(f));
  const calls = await serveFiles(Object.fromEntries(prs.map((p, i) => [p.number, fs[i]])), () => fetchBiggestFiles("t", prs));
  assert.deepEqual([calls, biggestOf(prs).pr === prs[0], prs.map((p) => p.files ?? null)], [
    [{ query: QUERY(10), variables: asks(...prs.slice(0, 10).map((p) => [p, null])) }], true,
    [...fs.slice(0, 10), null, null],
  ]);
});

test("fetchBiggestFiles sends a second query when the first ten prove nothing", async () => {
  const lists = {}, prs = Array.from({ length: 12 }, (_, i) => { const fs = [file(i < 10 ? `data/d${i}.json` : `src/f${i}.ts`, 1200 - i * 100)]; const p = unread(fs); lists[p.number] = fs; return p; });
  const calls = await serveFiles(lists, () => fetchBiggestFiles("t", prs));
  assert.deepEqual([sentVars(calls), biggestOf(prs).pr === prs[10]], [[asks(...prs.slice(0, 10).map((p) => [p, null])), asks([prs[10], null], [prs[11], null])], true]);
});

test("fetchBiggestFiles pages two half-read PRs together, each with its own cursor, and never pages one that cannot win", async () => {
  const fa = many(150, "src/a", 2), fb = many(140, "src/b", 2), fc = [file("src/c.ts", 260)], fd = [...many(100, "data/d", 3).map((f) => ({ ...f, path: f.path + ".json" })), ...many(100, "src/d", 1)];
  const a = unread(fa), b = unread(fb), c = unread(fc), d = unread(fd);
  const calls = await serveFiles({ [a.number]: fa, [b.number]: fb, [c.number]: fc, [d.number]: fd }, () => fetchBiggestFiles("t", [a, b, c, d]));
  assert.deepEqual([sentVars(calls), biggestOf([a, b, c, d]).pr === a, d.files.length, d.filesComplete], [
    [asks([d, null], [a, null], [b, null], [c, null]), asks([a, "100"], [b, "100"])], true, 100, false,
  ]);
});

test("fetchBiggestFiles never sends more than budget queries, and none with no time left", async () => {
  const fs = many(1000, "src/x", 1), lists = {}, mk = () => { const p = unread(fs); lists[p.number] = fs; return p; };
  const one = mk(), two = mk();
  const capped = await serveFiles(lists, () => fetchBiggestFiles("t", [one], { budget: 3 }));
  const late = await serveFiles(lists, () => fetchBiggestFiles("t", [two], { deadlineMs: 0 }));
  assert.deepEqual([capped.length, one.files.length, late.length, two.files ?? null], [3, 300, 0, null]);
});

test("fetchBiggestFiles stops after one request on a 502 or a network error, and resolves", async () => {
  const fs = [file("src/a.ts", 10)], a = unread(fs), b = unread(fs);
  const bad = await serveFiles({ [a.number]: fs }, () => fetchBiggestFiles("t", [a]), { status: 502 });
  const down = await serveFiles({ [b.number]: fs }, () => fetchBiggestFiles("t", [b]), { throws: true });
  assert.deepEqual([bad.length, down.length, a.files ?? null, b.files ?? null], [1, 1, null, null]);
});

test("fetchBiggestFiles leaves a missing PR, a null file list and a list without pageInfo unread and never asks again", async () => {
  const lists = {}, mk = (n) => { const fs = [file("src/a.ts", n)]; const p = unread(fs); lists[p.number] = fs; return p; };
  const gone = mk(400), nullFiles = mk(300), noPage = mk(200), ok = mk(100);
  const shape = (j, n, files) => [{ pullRequest: null }, { pullRequest: { files: null } }, { pullRequest: { files: { nodes: files.nodes } } }, { pullRequest: { files } }][j];
  const calls = await serveFiles(lists, () => fetchBiggestFiles("t", [gone, nullFiles, noPage, ok]), { shape });
  assert.deepEqual([calls.length, [gone, nullFiles, noPage].map((p) => ["files" in p, "filesComplete" in p]), ok.files], [1, [[false, false], [false, false], [false, false]], lists[ok.number]]);
});

test("fetchBiggestFiles leaves a PR unread when a file comes back null, without a path or without either line count, or a page has no cursor to the next", async () => {
  const lists = {}, mk = (n) => { const fs = [file("src/a.ts", n)]; const p = unread(fs); lists[p.number] = fs; return p; };
  const nullFile = mk(600), nullPath = mk(500), noAdded = mk(400), noDeleted = mk(300), noCursor = mk(200), ok = mk(100);
  const shape = (j, n, files) => ({ pullRequest: { files: [
    { ...files, nodes: [null, ...files.nodes] },
    { ...files, nodes: [{ path: null, additions: 500, deletions: 0 }] },
    { ...files, nodes: [{ path: "src/a.ts", deletions: 0 }] },
    { ...files, nodes: [{ path: "src/a.ts", additions: 300 }] },
    { ...files, pageInfo: { hasNextPage: true, endCursor: null } },
    files,
  ][j] } });
  const calls = await serveFiles(lists, () => fetchBiggestFiles("t", [nullFile, nullPath, noAdded, noDeleted, noCursor, ok]), { shape });
  assert.deepEqual([calls.length, [nullFile, nullPath, noAdded, noDeleted, noCursor].map((p) => ["files" in p, "filesComplete" in p]), ok.files], [1, Array(5).fill([false, false]), lists[ok.number]]);
});

test("fetchBiggestFiles never asks again for a PR whose list ended short of its additions, and stops when it leads the blockers", async () => {
  const served = [file("src/e.ts", 100)], e = pr({ additions: 500, deletions: 0 }), g = unread([file("src/g.ts", 50)]);
  const stop = await serveFiles({ [e.number]: served, [g.number]: [file("src/g.ts", 50)] }, () => fetchBiggestFiles("t", [e, g]));
  const ft = many(101, "src/t", 10), t = unread(ft), e2 = pr({ additions: 500, deletions: 0 });
  const skip = await serveFiles({ [t.number]: ft, [e2.number]: served }, () => fetchBiggestFiles("t", [t, e2]));
  // The half-read PR below the stuck one could be read on, but nothing it holds can get past the stuck one's bound.
  const e3 = pr({ additions: 500, deletions: 0 }), fh = many(101, "src/h", 2), h = unread(fh);
  const lower = await serveFiles({ [e3.number]: served, [h.number]: fh }, () => fetchBiggestFiles("t", [e3, h]));
  assert.deepEqual([sentVars(stop), sentVars(skip), sentVars(lower)], [[asks([e, null], [g, null])], [asks([t, null], [e2, null]), asks([t, "100"])], [asks([e3, null], [h, null])]]);
});

// ---------- gallery ----------

test("the gallery's huge vendor drop is proven biggest on its hand-written lines, in a public repo", () => {
  const spec = SCENARIOS.find((s) => s.id === "claude-power"), viewer = { ...spec.viewer, avatarUrl: "x" };
  const s = buildStory({ viewer, prs: makePrs(spec, viewer), year: 2026, timeZone: spec.timeZone, now: new Date("2026-11-27T09:00:00Z") });
  assert.deepEqual(s.biggest, {
    title: "chore: vendor the generated api client", additions: 141113, deletions: 9120, deletionShare: 0.061, files: 340, filtered: true,
    reviewedBy: "person", repo: { name: "maya-okafor/tidepool", private: false }, url: "https://github.com/maya-okafor/tidepool/pull/201",
  });
});
