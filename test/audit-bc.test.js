import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { buildStory, redactPrivate, TELLS } from "../src/stats.js";

const repo = (name, isPrivate = false) => ({ nameWithOwner: name, isPrivate });
let seq = 0;
const pr = (over) => ({
  number: ++seq, title: "feat: add thing", body: "", url: `https://github.com/x/${seq}`, createdAt: "2026-03-02T10:00:00Z",
  mergedAt: "2026-03-02T12:00:00Z", closedAt: null, state: "MERGED", additions: 10, deletions: 2, changedFiles: 1,
  headRefName: "feat/thing", repository: repo("me/app"), commits: { nodes: [] }, comments: { totalCount: 0, nodes: [] },
  reviews: { totalCount: 0, nodes: [] }, ...over,
});
const open = (over) => pr({ mergedAt: null, state: "OPEN", ...over });
const closed = (over) => pr({ mergedAt: null, state: "CLOSED", ...over });
const reviewBy = (...logins) => ({ totalCount: logins.length, nodes: logins.map((login) => ({ author: { login }, state: "APPROVED" })) });
const story = (prs, { year = 2026, now = "2026-04-05T00:00:00Z" } = {}) =>
  buildStory({ viewer: { login: "me", name: "Me" }, prs, year, timeZone: "UTC", now: new Date(now) });

// Runs the page script the way bin/prwrapped.js inlines it, with a do-nothing DOM, so tests can read
// each slide's share text and markup and call the page's own helpers.
const TEMPLATE = readFileSync(new URL("../src/story.html", import.meta.url), "utf8");
const PAGE_SCRIPT = TEMPLATE.split("<script>").find((s) => s.includes("/*__DATA__*/null")).split("</script>")[0];
const stub = () => new Proxy(function () {}, {
  get: (_, k) => (k === Symbol.toPrimitive ? () => "" : stub()),
  apply: () => stub(),
  set: () => true,
});
function page(built, { local = null } = {}) {
  const D = { ...redactPrivate(built), redacted: true };
  D.agents.local = local;
  D.viewer.avatar = null;
  const code = PAGE_SCRIPT.replace("/*__DATA__*/null", () => JSON.stringify(D)).replace("/*__ASSETS__*/{}", "{}") + ";globalThis.__eval = (s) => eval(s);";
  let clock = 0;
  const frames = [];
  const ctx = { document: stub(), navigator: stub(), matchMedia: stub(), addEventListener: stub(), requestAnimationFrame: (f) => frames.push(f), performance: { now: () => clock }, open: stub(), setTimeout: stub(), devicePixelRatio: 1 };
  vm.runInNewContext(code, ctx);
  const S = ctx.__eval("S");
  const slide = (id) => S.find((s) => s.id === id);
  // Runs a slide's enter() and then its animation frames as they stand ms later, when the entrance has finished.
  const enter = (id, el, ms = 5000) => {
    slide(id).enter(el);
    clock = ms;
    for (let i = 0; i < 100 && frames.length; i++) frames.shift()(clock);
  };
  // Runs code in the page with a time limit, so a loop that never ends fails the test instead of hanging it.
  const run = (src, globals = {}) => { Object.assign(ctx, globals); return vm.runInContext(src, ctx, { timeout: 2000 }); };
  return { ids: S.map((s) => s.id), slide, ev: ctx.__eval, D: ctx.__eval("D"), enter, run };
}
// A slide element whose querySelector hands back one fake node per selector, sized from sizes. Each node's
// 2D context records every call along with the fill colour in force at the time.
function fakeSlide(sizes) {
  const nodes = {};
  const node = (sel) => {
    const [width, height] = sizes[sel] || [100, 100], calls = [], state = { fillStyle: "" };
    const g = new Proxy(state, { get: (o, k) => (k in o ? o[k] : (...args) => { calls.push([k, o.fillStyle, ...args]); }), set: (o, k, v) => ((o[k] = v), true) });
    return { calls, style: {}, innerHTML: "", textContent: "", clientWidth: width, clientHeight: height, getContext: () => g, getBoundingClientRect: () => ({ left: 0, top: 0, right: width, bottom: height, width, height }) };
  };
  return { querySelector: (sel) => (nodes[sel] ||= node(sel)), node: (sel) => nodes[sel] };
}
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
const punch = (html) => text(html.match(/<span class="punch[^>]*>(.*?)<\/span>/s)[1]);
const sig = "@me · PR Wrapped 2026 npx prwrapped";

// biggest

test("biggest is the largest merged PR and records whether someone else reviewed it", () => {
  const s = story([
    open({ title: "huge draft", additions: 5000, deletions: 0 }),
    pr({ title: "big merge", additions: 300, deletions: 100, reviews: reviewBy("me") }),
    pr({ title: "small", additions: 5, deletions: 1, reviews: reviewBy("alice") }),
  ]);
  assert.deepEqual(s.biggest, { title: "big merge", additions: 300, deletions: 100, deletionShare: 0.25, files: 1, filtered: false, reviewedBy: null, repo: { name: "me/app", private: false }, url: "https://github.com/x/" + (seq - 1) });
});

test("a PR's reviewedBy is person when any person reviewed it, bot when only bots did, and null otherwise", () => {
  const by = (reviews) => story([pr({ reviews })]).biggest.reviewedBy;
  const ghost = { totalCount: 1, nodes: [{ author: null, state: "APPROVED" }] };
  assert.deepEqual([reviewBy(), reviewBy("me"), reviewBy("coderabbitai[bot]"), reviewBy("coderabbitai[bot]", "me"), reviewBy("coderabbitai[bot]", "alice"), ghost].map(by), [null, null, "bot", "bot", "person", "person"]);
});

test("biggest slide only jokes about review when the PR had one", () => {
  const lines = (reviews) => { const p = page(story([pr({ additions: 1200, deletions: 30, changedFiles: 9, reviews })])).slide("biggest"); return [p.x(), punch(p.html())]; };
  assert.deepEqual(lines(reviewBy()), ["My biggest PR this year: +1,200 lines across 9 files. It merged with zero reviews.", "Merged with zero reviews."]);
  assert.deepEqual(lines(reviewBy("alice")), ["My biggest PR this year: +1,200 lines across 9 files. Someone reviewed it. I have questions for them.", "Someone had to review that."]);
  assert.deepEqual(lines(reviewBy("coderabbitai[bot]")), ["My biggest PR this year: +1,200 lines across 9 files. Only a bot reviewed it.", "Only a bot read that far."]);
});

test("biggest headline says line for one added line and lines for more", () => {
  const head = (additions) => text(page(story([pr({ additions, deletions: 0 })])).slide("biggest").html().match(/<p class="h mega[^>]*>(.*?)<\/p>\s*<p class="h md in" style="--d:2">(.*?)<\/p>/s).slice(1).join(" "));
  assert.deepEqual([head(1), head(2)], ["+ 1 line in one PR, −0 removed.", "+ 2 lines in one PR, −0 removed."]);
});

test("biggest share text says line for one added line and lines for more", () => {
  const share = (additions) => page(story([pr({ additions, deletions: 0 })])).slide("biggest").x();
  assert.deepEqual([share(1), share(2)], [
    "My biggest PR this year: +1 line across 1 file. It merged with zero reviews.",
    "My biggest PR this year: +2 lines across 1 file. It merged with zero reviews.",
  ]);
});

test("biggest slide says what was left out only when filtering changed its numbers or its pick", () => {
  const files = [{ path: "src/a.ts", additions: 1200, deletions: 30 }, { path: "src/b.ts", additions: 0, deletions: 0 }, { path: "package-lock.json", additions: 400, deletions: 0 }];
  const lines = (prs) => { const p = page(story(prs)).slide("biggest"); return [p.x(), p.html().match(/<p class="p in" style="--d:4;overflow-wrap:anywhere">(.*?)<\/p>/s)[1]]; };
  assert.deepEqual([lines([pr({ additions: 1600, deletions: 30, changedFiles: 3, files, filesComplete: true })]), lines([pr({ additions: 1200, deletions: 30, changedFiles: 2 })])], [
    ["My biggest PR this year: +1,200 lines across 2 files. Lockfiles, vendored and generated files and data are left out. It merged with zero reviews.",
      "<b>2 files</b> changed in <b>me/app</b>. Lockfiles, vendored and generated files and data are left out."],
    ["My biggest PR this year: +1,200 lines across 2 files. It merged with zero reviews.", "<b>2 files</b> changed in <b>me/app</b>."],
  ]);
});

test("biggest diff rows are red in the same share as the PR's deleted lines", () => {
  const p = page(story([pr({ additions: 75, deletions: 25 })]));
  const redShare = (share) => {
    p.D.biggest.deletionShare = share;
    const isRed = p.ev("isRedRow");
    let red = 0;
    for (let i = -1; i < 20000; i++) if (isRed(i)) red++;
    return Math.round((red / 20001) * 20) / 20;
  };
  assert.deepEqual([0, 0.06, 0.25, 0.5, 0.9, 1].map(redShare), [0, 0.05, 0.25, 0.5, 0.9, 1]);
});

// persona

test("persona share text names the same type as the persona, even when other is the largest", () => {
  const prs = [...Array(5)].map(() => pr({ title: "wip" })).concat([...Array(3)].map(() => pr({ title: "docs: readme" })), [pr({ title: "fix: x" })]);
  const s = story(prs);
  assert.deepEqual([s.types[0].type, s.persona.type, s.persona.pct], ["other", "docs", 33]);
  assert.deepEqual(page(s).slide("persona").x(), "The Librarian, Standard Issue: Small Batch.");
});

test("persona slide for The All-Rounder says no PR type reached 20%, and its roast line needs three real types and under half other", () => {
  const titled = (ts) => ts.map((title) => pr({ title }));
  const kicker = (built) => page(built).slide("persona").html().match(/<p class="k in">(.*?)<\/p><p class="h xl in" style="--d:1">(.*?)<\/p>/).slice(1);
  // The persona-bucket lines that fire, and the one line the slide prints with Roast on. The slot's bucket is picked
  // by a hash of the login, year and slot; the login "you" makes the persona bucket win whenever it has a line.
  const personaLines = (built) => [...page(built).ev(`ROAST.filter((x) => x.bucket === "persona" && x.when()).map((x) => x.id)`)];
  const printed = (built) => { const p = page(built); p.ev('roast = true; D.viewer.login = "you"'); return p.slide("persona").html().match(/<p class="h md in rline[^"]*"[^>]*>(?:<[^>]*>)*([^<]*)/)?.[1] ?? null; };
  const spread = story(titled(["fix: a", "feat: b", "docs: c", "chore: d", "refactor: e", "test: f", "wip", "wip", "wip", "wip", "wip"]));
  const thin = story(titled(["fix: a", ...Array(9).fill("wip")]));
  const fixer = story(titled(["fix: a", "fix: b", "feat: c", "wip"]));
  assert.deepEqual({
    kickers: [kicker(spread), kicker(thin), kicker(fixer)],
    share: page(spread).slide("persona").x(),
    lines: [personaLines(spread), personaLines(thin), personaLines(fixer)],
    printed: [printed(spread), printed(thin), printed(fixer)],
  }, {
    kickers: [
      ["Your PR personality · no PR type reached 20%", "You are The All-Rounder."],
      ["Your PR personality · no PR type reached 20%", "You are The All-Rounder."],
      ["Your PR personality · 50% fixes", "You are The Fixer."],
    ],
    share: "The All-Rounder, Standard Issue: Unsigned, Small Batch.",
    lines: [["persona.balanced"], [], ["persona.fix"]],
    printed: ["A little of everything. Commitment issues, in code form.", "Standard Issue. The card stock is nice, though.", "50% fixes. The bugs keep finding you."],
  });
});

// agents

test("ring label settling returns on a narrow slide where a wide pill beside the ring can never clear it", () => {
  const p = page(story([pr({})]));
  const rect = (x, y, width, height) => ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height });
  class DOMRect { constructor(x, y, w, h) { Object.assign(this, rect(x, y, w, h)); } }
  const pill = { dataset: { mid: "90" }, style: {}, getBoundingClientRect: () => rect(0, 0, 150, 20) };
  const el = {
    getBoundingClientRect: () => rect(0, 0, 320, 400),
    querySelector: () => ({ getBoundingClientRect: () => rect(96, 136, 128, 128) }),
    querySelectorAll: (sel) => (sel === ".rl" ? [pill] : []),
  };
  p.run("settleLabels(__el)", { __el: el, DOMRect });
  // It ends up clamped to the slide's right padding, moved up the ring until it clears it.
  assert.deepEqual([pill.style.marginLeft, pill.style.marginTop].map((v) => Math.round(parseFloat(v) * 10) / 10), [160.4, 120]);
});

test("a ring label with no room between the headline and the ring tucks beside the ring, never above the headline", () => {
  const p = page(story([pr({})]));
  const rect = (x, y, width, height) => ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height });
  class DOMRect { constructor(x, y, w, h) { Object.assign(this, rect(x, y, w, h)); } }
  // A 360 by 450 slide: the headline block ends at 150, the ring starts at 160, and the label belongs above the ring.
  const pill = { dataset: { mid: "0" }, style: {}, getBoundingClientRect: () => rect(120, 110, 120, 34) };
  const el = {
    getBoundingClientRect: () => rect(0, 0, 360, 450),
    querySelector: () => ({ getBoundingClientRect: () => rect(130, 160, 100, 100) }),
    querySelectorAll: (sel) => (sel === ".rl" ? [pill] : sel === ".copy" ? [{ getBoundingClientRect: () => rect(20, 70, 320, 80) }] : []),
  };
  p.run("settleLabels(__el)", { __el: el, DOMRect });
  const at = (q, x0, y0) => [x0 + parseFloat(q.style.marginLeft), y0 + parseFloat(q.style.marginTop)].map((v) => Math.round(v * 10) / 10);
  // Left of the ring, below the headline block, 49 px from the ring's centre where 46.5 clears it. The free strip
  // above the headline, from 27 to 62, is where the player's controls sit.
  assert.deepEqual(at(pill, 120, 110), [10.8, 162.5]);
});

test("a ring label takes a spot out from the ring before a nearer one beside it", () => {
  const p = page(story([pr({})]));
  const rect = (x, y, width, height) => ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height });
  class DOMRect { constructor(x, y, w, h) { Object.assign(this, rect(x, y, w, h)); } }
  // A block from 70 to 160 fills the six steps above the ring. Seven steps out is free, and so is a spot beside
  // the ring that is six steps along and one back.
  const pill = { dataset: { mid: "0" }, style: {}, getBoundingClientRect: () => rect(120, 110, 120, 34) };
  const el = {
    getBoundingClientRect: () => rect(0, 0, 360, 470),
    querySelector: () => ({ getBoundingClientRect: () => rect(130, 180, 100, 100) }),
    querySelectorAll: (sel) => (sel === ".rl" ? [pill] : sel === ".copy" ? [rect(20, 0, 320, 5), rect(0, 70, 360, 90)].map((r) => ({ getBoundingClientRect: () => r })) : []),
  };
  p.run("settleLabels(__el)", { __el: el, DOMRect });
  assert.deepEqual([120 + parseFloat(pill.style.marginLeft), 110 + parseFloat(pill.style.marginTop)].map((v) => Math.round(v * 10) / 10), [120, 29.5]);
});

test("subagent dots: one per subagent up to 1,500, then each dot stands for the smallest round number that fits", () => {
  const dots = page(story([pr({})])).ev("subagentDots");
  assert.deepEqual([1, 1500, 1501, 5000, 1000000].map((n) => ({ n, ...dots(n) })), [
    { n: 1, unit: 1, dots: 1 }, { n: 1500, unit: 1, dots: 1500 }, { n: 1501, unit: 2, dots: 751 }, { n: 5000, unit: 5, dots: 1000 }, { n: 1000000, unit: 1000, dots: 1000 },
  ]);
});

test("the agents slide draws the dots its copy promises, and decorative dots without subagents", () => {
  const drawn = (subagents) => {
    const local = { main: "Codex", used: ["Codex"], sessions: 1, prompts: null, phrase: null, skills: null, tokens: null, subagents };
    const el = fakeSlide({ "#c": [400, 500], ".orbit .ring": [100, 100], ".copy.t": [400, 50] });
    Object.assign(el, { querySelectorAll: () => [], getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 500, width: 400, height: 500 }) });
    page(story([pr({})]), { local }).enter("agents", el);
    // The fills of the first frame: from its clearRect to the next one.
    const calls = el.node("#c").calls, clears = calls.flatMap(([k], i) => (k === "clearRect" ? [i] : []));
    return calls.slice(clears[0], clears[1]).filter(([k]) => k === "fillRect").length;
  };
  assert.deepEqual([drawn(null), drawn({ n: 1200, by: ["Codex"], since: "this year" }), drawn({ n: 5000, by: ["Codex"], since: "this year" })], [400, 1200, 1000]);
});

// slop

test("every flat stand-in glyph belongs to a tell", () => {
  const glyphs = Object.keys(page(story([pr({})])).ev("FLAT_GLYPH"));
  assert.deepEqual(glyphs.filter((g) => !TELLS.some((x) => x.glyph === g)), []);
});

// reduced motion

test("reduced motion stops the entrances, loops and the slop meter's fill and pointer", () => {
  const block = TEMPLATE.match(/@media \(prefers-reduced-motion:reduce\)\{\n([\s\S]*?)\n\}/)[1];
  assert.deepEqual(block.split("\n").map((l) => l.trim()), [
    ".in,.pop,.bub,.tile,.waffle svg,.yard svg{animation:none!important;opacity:1!important;transform:none!important}",
    ".seg,.rl,.ghost,.art::after{animation:none!important}",
    ".meter i,.mp{transition:none!important}",
    ".slide.enter{animation:none;clip-path:none}",
  ]);
});

// share capture

function fontPage(responses) {
  const p = page(story([pr({})])), urls = [];
  const rule = { type: 5, cssText: "@font-face{font-family:Inter;src:url(https://fonts.gstatic.com/inter.woff2)}", style: { getPropertyValue: (k) => ({ "font-family": '"Inter"', "font-weight": "400", "unicode-range": "U+0000-00FF", src: 'url("https://fonts.gstatic.com/inter.woff2") format("woff2")' })[k] } };
  class FileReader { readAsDataURL(b) { this.result = `data:font/woff2;base64,${b}`; this.onload(); } }
  const globals = {
    document: { fonts: [{ family: "Inter", weight: "400", unicodeRange: "U+0000-00FF", status: "loaded" }], styleSheets: [{ cssRules: [rule] }] },
    CSSRule: { FONT_FACE_RULE: 5 }, FileReader,
    fetch: (url) => { urls.push(url); const r = responses.shift(); return r instanceof Error ? Promise.reject(r) : Promise.resolve({ ok: r.status === 200, status: r.status, blob: async () => r.body }); },
  };
  return { css: () => p.run("fontEmbedCSS()", globals), urls };
}

test("a font fetch that fails is retried on the next Share, and an error response is never inlined", async () => {
  const embedded = "@font-face{font-family:Inter;src:url(data:font/woff2;base64,AAAA)}";
  const flaky = fontPage([new Error("offline"), { status: 200, body: "AAAA" }]);
  const denied = fontPage([{ status: 403, body: "Forbidden" }, { status: 200, body: "AAAA" }]);
  assert.deepEqual({
    flaky: [await flaky.css(), await flaky.css(), await flaky.css(), flaky.urls.length],
    denied: [await denied.css(), await denied.css(), denied.urls.length],
  }, {
    flaky: ["", embedded, embedded, 2],
    denied: ["", embedded, 2],
  });
});

// opened

test("weekly buckets run to today and the last one carries its real day count", () => {
  const s = story([pr({ createdAt: "2026-01-02T10:00:00Z" }), closed({ createdAt: "2026-01-09T10:00:00Z" })], { now: "2026-01-09T12:00:00Z" });
  assert.deepEqual(s.calendar.weeks, [{ opened: 1, closed: 0, days: 7 }, { opened: 1, closed: 1, days: 2 }]);
  const past = story([], { year: 2025, now: "2026-11-27T09:00:00Z" }).calendar.weeks;
  assert.deepEqual([past.length, past[51], past[52]], [53, { opened: 0, closed: 0, days: 7 }, { opened: 0, closed: 0, days: 1 }]);
});

test("a short final week is drawn narrower in proportion to its days", () => {
  const p = page(story([pr({ createdAt: "2026-01-02T10:00:00Z" }), closed({ createdAt: "2026-01-09T10:00:00Z" })], { now: "2026-01-09T12:00:00Z" }));
  const el = fakeSlide({ "#c": [140, 100] });
  p.enter("opened", el);
  const bars = el.node("#c").calls.filter(([k]) => k === "roundRect").map(([, fill, ...rect]) => [fill, ...rect]);
  assert.deepEqual(bars, [["#FF5B1F", 1, 14, 68, 70, 2], ["#FF5B1F", 71, 84, 18, 0, 2], ["#FF9BC2", 71, 14, 18, 70, 2]]);
});

test("a capture's jump ahead draws the opened bars at full height 100 ms after the slide appears", () => {
  const p = page(story([pr({ createdAt: "2026-01-02T10:00:00Z" }), closed({ createdAt: "2026-01-09T10:00:00Z" })], { now: "2026-01-09T12:00:00Z" }));
  const el = fakeSlide({ "#c": [140, 100] });
  p.run("ahead = 60000");
  p.enter("opened", el, 100);
  const bars = el.node("#c").calls.filter(([k]) => k === "roundRect").map(([, fill, ...rect]) => [fill, ...rect]);
  assert.deepEqual(bars.slice(0, 3), [["#FF5B1F", 1, 14, 68, 70, 2], ["#FF5B1F", 71, 84, 18, 0, 2], ["#FF9BC2", 71, 14, 18, 70, 2]]);
});

// Bar widths in week order and the peak label as [text, x, y], from the opened chart drawn at width W.
function openedChart(prs, now, W) {
  const el = fakeSlide({ "#c": [W, 100] });
  page(story(prs, { now })).enter("opened", el);
  const calls = el.node("#c").calls, round = (v) => Math.round(v * 10) / 10;
  return {
    widths: calls.filter(([k]) => k === "roundRect").map(([, , , , w]) => round(w)),
    peak: calls.filter(([k, , label]) => k === "fillText" && / in a week$/.test(label)).map(([, , label, x, y]) => [label, round(x), round(y)]),
  };
}

test("opened bars keep a 3px minimum and never pass a full week, and the peak label sits over the peak bar", () => {
  const one = [pr({ createdAt: "2026-01-02T10:00:00Z" })];
  // 10 weeks to 5 Mar, the last one a single day.
  assert.deepEqual([openedChart(one, "2026-03-05T12:00:00Z", 140).widths, openedChart(one, "2026-03-05T12:00:00Z", 40).widths], [
    [12, 12, 12, 12, 12, 12, 12, 12, 12, 3],
    [2, 2, 2, 2, 2, 2, 2, 2, 2, 2],
  ]);
  // The 2-day final week holds the peak: its bar starts at 351 and is 98 wide, so a 59.4-wide label centres at 370.3.
  const peakLast = [pr({ createdAt: "2026-01-02T10:00:00Z" }), pr({ createdAt: "2026-01-08T10:00:00Z" }), pr({ createdAt: "2026-01-09T10:00:00Z" })];
  assert.deepEqual(openedChart(peakLast, "2026-01-09T12:00:00Z", 700), { widths: [348, 98], peak: [["2 in a week", 370.3, 9]] });
});

test("opened slide puts the per-day rate next to the opened count", () => {
  const prs = [...Array(4)].map(() => pr({})).concat([closed({})]);
  const p = page(story(prs, { now: "2026-01-09T12:00:00Z" })).slide("opened");
  assert.deepEqual([p.x(), text(p.html().match(/id="os">(.*?)<\/p>/s)[1])], [
    "I opened 5 PRs in 2026, about 0.7 per working day. 4 made it to main.",
    "PRs opened, about 0.7 per working day. 4 merged.",
  ]);
});

// speed

const MONO_W = 6.3, LABEL_H = 10;
function labelBox(label, deg) {
  const a = ((deg - 90) * Math.PI) / 180, x = 200 + Math.cos(a) * 138, y = 200 + Math.sin(a) * 138 + 4, w = label.length * MONO_W;
  return { label, l: x - w / 2, r: x + w / 2, t: y - 8, b: y + 2 };
}
const overlap = (p, q) => p.l < q.r && q.l < p.r && p.t < q.b && q.t < p.b;
// The needle is a 6-unit-wide line from the hub to radius 166.
function hitsNeedle(box, deg) {
  const a = (deg * Math.PI) / 180;
  for (let r = 0; r <= 166; r += 1) {
    const x = 200 + Math.sin(a) * r, y = 200 - Math.cos(a) * r;
    if (x > box.l - 3 && x < box.r + 3 && y > box.t - 3 && y < box.b + 3) return true;
  }
  return false;
}

test("every gauge label stays on screen, clear of the needle and of each other, wherever the needle points", () => {
  const p = page(story([pr({})]));
  const [angle, labelAngle, ticks] = [p.ev("gaugeAngle"), p.ev("gaugeLabelAngle"), p.ev("GAUGE_TICKS")];
  const clashes = [];
  for (let needle = -90; needle <= 90; needle += 0.25) {
    const boxes = ticks.map(([h, l]) => labelBox(l, labelAngle(angle(h), needle)));
    for (const b of boxes) if (hitsNeedle(b, needle) || b.l < 0 || b.r > 400 || b.b > 210) clashes.push([needle, b.label]);
    boxes.forEach((b, i) => boxes.slice(i + 1).forEach((c) => overlap(b, c) && clashes.push([needle, b.label, c.label])));
  }
  assert.deepEqual(clashes, []);
});

test("the speed slide shows all seven tick labels when the needle sits on one", () => {
  const p = page(story([pr({ createdAt: "2026-03-02T00:00:00Z", mergedAt: "2026-03-02T22:00:00Z" })])).slide("speed");
  const labels = [...p.html().matchAll(/<text [^>]*>([^<]+)<\/text>/g)].map((m) => m[1]);
  assert.deepEqual(labels, ["1 min", "10 min", "1 h", "6 h", "1 day", "7 days", "60 days"]);
});

test("the fastest-merge punchline only makes a review joke when the PR was reviewed", () => {
  const slow = pr({ createdAt: "2026-03-02T10:00:00Z", mergedAt: "2026-03-03T10:00:00Z" });
  const fast = (reviews) => punch(page(story([pr({ createdAt: "2026-03-02T10:00:00Z", mergedAt: "2026-03-02T10:00:30Z", reviews }), slow])).slide("speed").html());
  assert.deepEqual([fast(reviewBy()), fast(reviewBy("me")), fast(reviewBy("alice")), fast(reviewBy("coderabbitai[bot]"))], [
    "Fastest merge: <1 min. Reviewed by nobody.",
    "Fastest merge: <1 min. Reviewed by nobody.",
    "Fastest merge: <1 min. LGTM speedrun.",
    "Fastest merge: <1 min. Only a bot looked.",
  ]);
});

test("the speed slide talks about one merged PR without a median or a slowest", () => {
  const copy = (prs) => { const p = page(story(prs)).slide("speed"), html = p.html(); return [p.x(), text(html.match(/<div class="copy t">(.*?)<\/div>/s)[1]), punch(html)]; };
  const merged = (mergedAt) => pr({ createdAt: "2026-03-02T10:00:00Z", mergedAt });
  assert.deepEqual([copy([merged("2026-03-02T12:00:00Z")]), copy([merged("2026-03-02T12:00:00Z"), merged("2026-03-02T16:00:00Z"), merged("2026-03-02T10:30:00Z")])], [
    ["My only merged PR this year went from opened to merged in 2 h.", "Open to merged Your only merged PR took 2 h. Median, fastest and slowest: 2 h. A clean sweep.", "Reviewed by nobody."],
    ["My typical PR went from opened to merged in 2 h this year. Fastest: 30 min. Slowest: 6 h. We don't talk about that one.", "Open to merged Your PRs merge in 2 h. That's the median. 1 merged in under an hour. The slowest took 6 h .", "Fastest merge: 30 min. Reviewed by nobody."],
  ]);
});

test("the only merged PR is a speedrun only when a person reviewed it and it merged in under an hour", () => {
  const only = (createdAt, mergedAt, reviews) => {
    const html = page(story([pr({ createdAt, mergedAt, reviews })])).slide("speed").html();
    return [text(html.match(/<p class="h xl[^>]*>(.*?)<\/p>/s)[1]), [...html.matchAll(/<span class="punch[^>]*>(.*?)<\/span>/gs)].map((m) => text(m[1]))];
  };
  assert.deepEqual([
    only("2026-03-02T10:00:00Z", "2026-03-02T10:30:00Z", reviewBy("alice")),
    only("2026-03-02T10:00:00Z", "2026-03-02T11:00:00Z", reviewBy("alice")),
    only("2026-01-02T10:00:00Z", "2026-03-02T10:00:00Z", reviewBy("alice")),
    only("2026-01-02T10:00:00Z", "2026-03-02T10:00:00Z", reviewBy("coderabbitai[bot]")),
    only("2026-01-02T10:00:00Z", "2026-03-02T10:00:00Z", reviewBy()),
  ], [
    ["Your only merged PR took 30 min.", ["LGTM speedrun."]],
    ["Your only merged PR took 1 h.", []],
    ["Your only merged PR took 59 days.", []],
    ["Your only merged PR took 59 days.", ["Only a bot looked."]],
    ["Your only merged PR took 59 days.", ["Reviewed by nobody."]],
  ]);
});

// clock

const at =(hour, n) => [...Array(n)].map(() => pr({ createdAt: `2026-03-02T${String(hour).padStart(2, "0")}:10:00Z` }));
// Where each ray's line starts and ends, as distances from the dial centre in viewBox units. A ray is one plain
// line of fixed width with square-cut ends, so its length is all there is to its size.
function rays(html) {
  return [...html.matchAll(/<line x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)" stroke="(#FFD84D|#FF9BC2)" stroke-width="8"\/>/g)].map((m) => {
    const [x1, y1, x2, y2] = m.slice(1, 5).map(Number), pm = m[5] === "#FFD84D", deg = (Math.atan2(x2 - 200, 200 - y2) * 180) / Math.PI;
    const r = (x, y) => Math.round(Math.hypot(x - 200, y - 200) * 10) / 10;
    return { hour: (Math.round(((deg + 360) % 360) / 30) % 12) + (pm ? 12 : 0), from: r(x1, y1), to: r(x2, y2) };
  });
}

test("clock rays use one scale for AM and PM and draw nothing for empty hours", () => {
  const html = page(story([...at(9, 54), ...at(21, 54), ...at(15, 27)])).slide("clock").html();
  assert.deepEqual(rays(html), [
    { hour: 15, from: 118, to: 144 },
    { hour: 21, from: 118, to: 170 },
    { hour: 9, from: 30, to: 82 },
  ]);
});

test("a short ray is drawn the same way as a long one, running outward", () => {
  const html = page(story([...at(21, 12), ...at(15, 1), ...at(3, 1)])).slide("clock").html();
  assert.deepEqual(rays(html), [
    { hour: 15, from: 118, to: 122.3 },
    { hour: 21, from: 118, to: 170 },
    { hour: 3, from: 30, to: 34.3 },
  ]);
});

test("the clock slide is left out when no PRs were opened", () => {
  assert.deepEqual(page(story([pr({})])).ids.includes("clock"), true);
  assert.deepEqual(page(story([])).ids.includes("clock"), false);
});

test("the clock headline and share text say opened, not shipped", () => {
  const p = page(story(at(15, 2))).slide("clock");
  const headline = text(p.html().match(/<div class="copy t">(.*?)<\/div>/s)[1]);
  assert.deepEqual([headline, p.x()], ["When you open PRs You open the most PRs at 3pm.", "I opened the most PRs at 3pm in 2026. Post-lunch lock-in."]);
});

// repos

test("repo tiles all get different colours, none matching the more-repos tile", () => {
  const prs = Array.from({ length: 10 }, (_, i) => Array.from({ length: 10 - i }, () => pr({ repository: repo(`me/r${i}`) }))).flat();
  const el = fakeSlide({ "#tm": [400, 300] });
  page(story(prs)).enter("repos", el);
  const tiles = [...el.node("#tm").innerHTML.matchAll(/<div class="tile" style="[^"]*background:([^;]+);[^"]*"><b>([^<]+)<\/b>/g)].map((m) => [m[2], m[1]]);
  assert.deepEqual({ tiles, distinct: new Set(tiles.map(([, bg]) => bg)).size }, {
    tiles: [["10", "#FF5B1F"], ["9", "#2747FF"], ["8", "#FF9BC2"], ["7", "#FFD84D"], ["6", "#7CE0A3"], ["5", "#11142A"], ["4", "#E9E3FF"], ["3", "#FF4D5E"], ["3", "#D8D0BE"]],
    distinct: 9,
  });
});

// Each tile's rect, the count it prints (null when none) and whether it shows its label.
function treemap(counts, size) {
  const prs = counts.flatMap((n, i) => Array.from({ length: n }, () => pr({ repository: repo(`me/r${i}`) })));
  const el = fakeSlide({ "#tm": size });
  page(story(prs)).enter("repos", el);
  return [...el.node("#tm").innerHTML.matchAll(/<div class="tile" style="[^"]*left:([^;]+)px;top:([^;]+)px;width:([^;]+)px;height:([^;]+)px;[^"]*">(.*?)<\/div>/g)].map((m) => {
    const [x, y, w, h] = m.slice(1, 5).map((v) => Math.round(Number(v)));
    return { rect: [x, y, w, h], count: (m[5].match(/<b>([^<]*)<\/b>/) || [])[1] ?? null, label: (m[5].match(/<span[^>]*>(?:<svg[\s\S]*?<\/svg> )?([^<]*)<\/span>/) || [])[1] ?? null };
  });
}

test("every treemap tile shows its count, with tiny repos folded into the more-repos tile", () => {
  const counts = [300, 40, 12, 6, 3, 2, 1, 1, 1, 1, 1];
  const phone = treemap(counts, [316, 280]), desk = treemap(counts, [633, 560]);
  const tile = (rect, count, label = null) => ({ rect, count, label });
  const sum = (tiles) => tiles.reduce((n, x) => n + Number(x.count), 0);
  assert.deepEqual({ phone, desk, sums: [sum(phone), sum(desk)] }, {
    phone: [tile([0, 0, 257, 280], "300", "r0"), tile([263, 0, 54, 162], "40"), tile([263, 168, 54, 44], "12"), tile([263, 219, 54, 61], "16")],
    desk: [
      tile([0, 0, 515, 560], "300", "r0"), tile([521, 0, 112, 327], "40", "r1"), tile([521, 333, 112, 94], "12", "r2"),
      tile([521, 433, 112, 44], "6"), tile([521, 483, 53, 44], "3"), tile([521, 533, 53, 27], "2"), tile([580, 483, 53, 77], "5"),
    ],
    sums: [368, 368],
  });
});

test("repos copy counts repos you opened PRs in and handles one or two repos", () => {
  const copy = (names) => { const p = page(story(names.map((n) => pr({ repository: repo(`me/${n}`) })))).slide("repos"); return [p.x(), text(p.html())]; };
  assert.deepEqual(copy(["app"]), ["I opened PRs in 1 repo in 2026. 1 PR went to app.", `Where you opened PRs 1 PR went to app. 1 repo. The treemap is a rectangle. We are sorry. ${sig}`]);
  assert.deepEqual(copy(["app", "app"]), ["I opened PRs in 1 repo in 2026. 2 PRs went to app.", `Where you opened PRs 2 PRs went to app. 1 repo. The treemap is a rectangle. We are sorry. ${sig}`]);
  assert.deepEqual(copy(["app", "app", "web"]), ["I opened PRs in 2 repos in 2026. 2 PRs went to app alone.", `Where you opened PRs 2 PRs went to app. The rest went to 1 other repo. ${sig}`]);
  assert.deepEqual(copy(["app", "app", "web", "cli"]), ["I opened PRs in 3 repos in 2026. 2 PRs went to app alone.", `Where you opened PRs 2 PRs went to app. The rest went to 2 other repos. ${sig}`]);
});

// graveyard

test("graveyard says how many reverts you opened", () => {
  const line = (prs) => text(page(story(prs)).slide("graveyard").html().match(/<p class="p in" style="--d:3">(.*?)<\/p>/s)[1]);
  assert.deepEqual([line([closed({})]), line([closed({}), pr({ title: "Revert \"x\"" })]), line([closed({}), pr({ title: "Revert a" }), pr({ title: "Revert b" })])], [
    "Closed without merging. Not one revert.",
    "Closed without merging. You also opened 1 revert.",
    "Closed without merging. You also opened 2 reverts.",
  ]);
});

test("graveyard headline says PR for one and PRs for more", () => {
  const head = (n) => text(page(story([...Array(n)].map(() => closed({})))).slide("graveyard").html().match(/<p class="h mega[^>]*>(.*?)<\/p><p class="h md in" style="--d:2">(.*?)<\/p>/s).slice(1).join(" "));
  assert.deepEqual([head(1), head(2)], ["1 PR never made it.", "2 PRs never made it."]);
});

test("graveyard ends with a +N more stone when the dead outnumber the slots", () => {
  const stones = (n) => {
    seq = 0;
    const html = page(story([...Array(n)].map(() => closed({})))).slide("graveyard").html();
    return [...html.matchAll(/<svg viewBox="0 0 40 52"[^>]*>(.*?)<\/svg>/g)].map((m) => text(m[1]));
  };
  const rip = (n) => Array(n).fill("RIP");
  assert.deepEqual(stones(33), rip(33));
  assert.deepEqual(stones(45), [...rip(32), "+13 more"]);
});

test("the story sent to the page carries no PR numbers for closed PRs, private or public", () => {
  const dead = Array.from({ length: 45 }, (_, i) => closed({ number: 90001 + i, url: null, repository: repo(i % 2 ? "acme/secret" : "me/app", i % 2 === 1) }));
  const built = story([pr({}), ...dead]), json = JSON.stringify({ ...redactPrivate(built), redacted: true });
  assert.deepEqual({
    graveyard: built.graveyard,
    leaked: dead.map((p) => p.number).filter((n) => json.includes(String(n)) || JSON.stringify(built).includes(String(n))),
  }, { graveyard: { closed: 45, reverts: 0, revertTitles: [] }, leaked: [] });
});

// summary

test("summary skyline stops at today and draws every day in the merged colour", () => {
  const merged = (d) => pr({ createdAt: `2026-01-0${d}T09:00:00Z`, mergedAt: `2026-01-0${d}T12:00:00Z` });
  const el = fakeSlide({ "#sky": [40, 13] });
  page(story([merged(2), merged(2), merged(4)], { now: "2026-01-04T18:00:00Z" })).enter("summary", el);
  const rects = el.node("#sky").calls.filter(([k]) => k === "fillRect").map(([, fill, ...rect]) => [fill, ...rect]);
  assert.deepEqual(rects, [["#FF5B1F", 10, 1, 9.4, 10], ["#FF5B1F", 30, 6, 9.4, 5], ["rgba(242,236,221,.3)", 0, 12, 40, 1]]);
});

test("summary labels match their base: merged PRs shipped, share of all PRs, em dashes written", () => {
  const s = story([pr({ body: "a — b — c" }), closed({})]);
  const p = page(s).slide("summary"), html = p.html();
  const tile = (caption) => text(html.match(new RegExp(`<div class="tl[^>]*><b>([^<]*)</b><span>${caption}</span>`))[0]);
  assert.deepEqual([p.x(), tile("em dashes written")], ["My 2026: 1 PR shipped, 0% of my PRs with an AI agent in the loop, 2 em dashes written. I'm The Builder.", "2 em dashes written"]);
});

test("summary tiles leave out the PR personality when there is no persona slide", () => {
  const tiles = (prs) => [...page(story(prs)).slide("summary").html().matchAll(/<div class="tl pop"[^>]*><b>([^<]*)<\/b><span>([^<]*)<\/span><\/div>/g)].map((m) => `${m[1]} ${m[2]}`);
  assert.deepEqual([page(story([])).ids.includes("persona"), tiles([])], [false, ["0% agent in the loop", "0 repos", "0 em dashes written"]]);
  assert.deepEqual(tiles([pr({})]), ["Builder PR personality", "0% agent in the loop", "2 h median to merge", "0 em dashes written"]);
});

test("summary share text leaves out the persona sentence when there is no persona slide", () => {
  assert.deepEqual([page(story([])).slide("summary").x(), page(story([pr({})])).slide("summary").x()], [
    "My 2026: 0 PRs opened, 0% of my PRs with an AI agent in the loop, 0 em dashes written.",
    "My 2026: 1 PR shipped, 0% of my PRs with an AI agent in the loop, 0 em dashes written. I'm The Builder.",
  ]);
});

test("an odd last summary tile spans both columns, so the grid has no empty cell", () => {
  assert.deepEqual(TEMPLATE.split("\n").filter((l) => l.startsWith(".tiles")), [
    ".tiles{display:grid;grid-template-columns:1fr 1fr;gap:1.4cqw}",
    ".tiles .tl:last-child:nth-child(odd){grid-column:1/-1}",
  ]);
});

// grain

// The capture library inlines every url() it finds in a background, using this pattern, and fetches each match that
// is not already a data URL. The page's CSP blocks the fetch and the library then blanks the whole background.
const VENDOR = readFileSync(new URL("../src/vendor/html-to-image.js", import.meta.url), "utf8");
const LIBRARY_URL = new RegExp(VENDOR.match(/var N=\/(.*?)\/g,k=/)[1], "g");

test("no url() inside an SVG data URL in the page can be taken for a resource by the capture library", () => {
  const values = [...TEMPLATE.matchAll(/url\("data:image\/svg\+xml[^"]*"\)/g)].map((m) => m[0]);
  const fetched = values.flatMap((v) => [...v.matchAll(LIBRARY_URL)].map((m) => m[2]).filter((u) => !/^data:/.test(u)));
  assert.deepEqual({ values: values.length, fetched, plain: [..."url(%23n)".matchAll(LIBRARY_URL)].map((m) => m[2]) }, { values: 1, fetched: [], plain: ["%23n"] });
});

test("the grain texture's SVG decodes with its filter reference intact", () => {
  // Browsers leave a % that starts no escape as it is, as in 100%.
  const decode = (s) => s.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  const svg = decode(TEMPLATE.match(/\.grain\{[^}]*url\("data:image\/svg\+xml;utf8,([^"]*)"\)/)[1]);
  assert.equal(svg, "<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='3' stitchTiles='stitch'/></filter><rect width='100%' height='100%' filter='url(#n)'/></svg>");
});

// rarity link

const RARITY_URL = "https://github.com/some-owner/some-repo#how-rarity-works";
const rarityLinks = (links, over = {}) => page({ ...story([pr({})]), ...over, ...(links === undefined ? {} : { links }) }).slide("persona").html().match(/<a\b[^>]*>.*?<\/a>/gs) || [];

test("persona slide links to the rarity rules, kept out of the share image and opened in a new tab", () => {
  assert.deepEqual(rarityLinks({ rarity: RARITY_URL }), [
    `<a class="rlink noexport in" style="--d:6" href="${RARITY_URL}" target="_blank" rel="noopener noreferrer">How rarity works ↗</a>`,
  ]);
});

test("persona slide shows no rarity link without a card or without a plain GitHub repo URL", () => {
  const shown = (links, over) => rarityLinks(links, over).length;
  assert.deepEqual({
    valid: shown({ rarity: RARITY_URL }),
    noCard: shown({ rarity: RARITY_URL }, { rarity: null }),
    noLinks: shown(undefined),
    empty: shown({}),
    notAString: shown({ rarity: [RARITY_URL] }),
    javascript: shown({ rarity: "javascript:alert(1)" }),
    javascriptWithGitHub: shown({ rarity: "javascript:alert(1)//https://github.com/some-owner/some-repo#how-rarity-works" }),
    data: shown({ rarity: "data:text/html,<script>alert(1)</script>" }),
    http: shown({ rarity: "http://github.com/some-owner/some-repo#how-rarity-works" }),
    otherHost: shown({ rarity: "https://example.com/some-owner/some-repo#how-rarity-works" }),
    lookalikeHost: shown({ rarity: "https://github.com.example.com/some-owner/some-repo#how-rarity-works" }),
    userinfo: shown({ rarity: "https://github.com@example.com/some-owner/some-repo#how-rarity-works" }),
    subdomain: shown({ rarity: "https://gist.github.com/some-owner/some-repo#how-rarity-works" }),
    port: shown({ rarity: "https://github.com:8443/some-owner/some-repo#how-rarity-works" }),
    extraPath: shown({ rarity: "https://github.com/some-owner/some-repo/issues/new#how-rarity-works" }),
    dotDot: shown({ rarity: "https://github.com/some-owner/..#how-rarity-works" }),
    query: shown({ rarity: "https://github.com/some-owner/some-repo?tab=readme#how-rarity-works" }),
    quote: shown({ rarity: 'https://github.com/some-owner/some-repo#how-rarity-works" onclick="alert(1)' }),
    newline: shown({ rarity: RARITY_URL + "\n" }),
    leadingSpace: shown({ rarity: " " + RARITY_URL }),
  }, {
    valid: 1, noCard: 0, noLinks: 0, empty: 0, notAString: 0, javascript: 0, javascriptWithGitHub: 0, data: 0, http: 0, otherHost: 0, lookalikeHost: 0, userinfo: 0,
    subdomain: 0, port: 0, extraPath: 0, dotDot: 0, query: 0, quote: 0, newline: 0, leadingSpace: 0,
  });
});

test("the page keeps its content security policy", () => {
  assert.equal(TEMPLATE.match(/<meta http-equiv="Content-Security-Policy"[^>]*>/)[0],
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; img-src data: blob:; connect-src https://fonts.googleapis.com https://fonts.gstatic.com data: blob:; form-action 'none'; base-uri 'none'">`);
});

test("the footer shortens a long handle, never the name, and at phone width leaves the name to the pill", () => {
  assert.deepEqual({
    markup: TEMPLATE.match(/^const sig = .*<span>(.*)<\/span><em>/m)[1],
    css: TEMPLATE.split("\n").filter((l) => l.startsWith(".sig b{") || l.startsWith(".sig i{") || l.includes(".sig u{")),
  }, {
    markup: '${AV ? `<img src="${AV}" alt="">` : ""}<b>@${esc(D.viewer.login)}</b><i>· <u>PR Wrapped </u>${D.year}</i>',
    css: [".sig b{font-weight:inherit;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}", ".sig i{flex:none;font-style:normal;white-space:nowrap}", ".sig u{text-decoration:none}", "@container (max-width:480px){.sig u{display:none}}"],
  });
});
