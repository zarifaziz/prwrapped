import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { buildStory, redactPrivate } from "../src/stats.js";

// Runs the page script the way bin/prwrapped.js inlines it, with a do-nothing DOM, so tests can enter a slide on a
// fake element, change the element's size and call the refit function the slide handed back.
const TEMPLATE = readFileSync(new URL("../src/story.html", import.meta.url), "utf8");
const PAGE_SCRIPT = TEMPLATE.split("<script>").find((s) => s.includes("/*__DATA__*/null")).split("</script>")[0];
const stub = () => new Proxy(function () {}, {
  get: (_, k) => (k === Symbol.toPrimitive ? () => "" : stub()),
  apply: () => stub(),
  set: () => true,
});
const you = { id: "you", owner: "me", mine: true }, acme = { id: "acme", owner: "acme", mine: false };
const LOCAL = {
  main: "Claude Code", used: ["Claude Code"], sessions: 1, prompts: null, phrase: null, subagents: null,
  skills: { top: [{ name: "a", uses: 9, publisher: you }, { name: "b", uses: 5, publisher: you }, { name: "c", uses: 2, publisher: acme }], publishers: [{ ...you, skills: 2, uses: 14 }, { ...acme, skills: 1, uses: 2 }], by: ["Claude Code"], since: "since 4 Oct" },
  tokens: { total: 1000, cacheRead: 600, input: 200, cacheWrite: 100, output: 100, unsplit: 0, by: ["Claude Code"], since: "since 4 Oct", line: "A line.", tail: "A tail.", starts: [] },
};
let seq = 0;
const pr = (repo) => ({
  number: ++seq, title: "feat: x", body: `## Summary\n→ — 🤖 ✅ follow-up ${Array(2500).fill("word").join(" ")}`, url: null, createdAt: "2026-03-02T10:00:00Z",
  mergedAt: "2026-03-02T12:00:00Z", closedAt: null, state: "MERGED", additions: 1, deletions: 0, changedFiles: 1, headRefName: "x",
  repository: { nameWithOwner: repo, isPrivate: false }, commits: { nodes: [] }, comments: { totalCount: 0, nodes: [] }, reviews: { totalCount: 0, nodes: [] },
});
function page(counts = [1], closed = 0) {
  const prs = counts.flatMap((n, i) => Array.from({ length: n }, () => pr(`me/r${i}`)));
  for (let i = 0; i < closed; i++) prs.push({ ...pr("me/r0"), state: "CLOSED", mergedAt: null, closedAt: "2026-03-03T10:00:00Z" });
  const D = { ...redactPrivate(buildStory({ viewer: { login: "me", name: "Me" }, prs, year: 2026, timeZone: "UTC", now: new Date("2026-11-27T00:00:00Z") })), redacted: true };
  D.agents.local = structuredClone(LOCAL);
  D.viewer.avatar = null;
  const code = PAGE_SCRIPT.replace("/*__DATA__*/null", () => JSON.stringify(D)).replace("/*__ASSETS__*/{}", "{}") + ";globalThis.__eval = (s) => eval(s);";
  const ctx = { document: stub(), navigator: stub(), matchMedia: stub(), addEventListener: stub(), requestAnimationFrame: () => {}, performance: { now: () => 0 }, open: stub(), setTimeout: stub(), devicePixelRatio: 1 };
  vm.runInNewContext(code, ctx);
  const run = (src, globals = {}) => { Object.assign(ctx, globals); return vm.runInContext(src, ctx, { timeout: 2000 }); };
  return { enter: (id, el, globals) => run(`S.find((s) => s.id === "${id}").enter(__el)`, { __el: el, ...globals }), run };
}

const rect = (x, y, width, height) => ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height });
class DOMRect { constructor(x, y, w, h) { Object.assign(this, rect(x, y, w, h)); } }
const px = (v) => Math.round((parseFloat(v) || 0) * 10) / 10;
const getComputedStyle = (n) => n.cs;
// One line of text that is wide px across at 100px and scales with its font size. A line that fits reports its
// box's width, as a browser does.
function line(wide, room) {
  const size = () => parseFloat(n.style.fontSize) || 100;
  const n = { clientWidth: room, style: { fontSize: "" }, cs: { get fontSize() { return `${size()}px`; } } };
  Object.defineProperty(n, "scrollWidth", { get: () => Math.max(n.clientWidth, (wide * size()) / 100) });
  return n;
}
// A ResizeObserver and timers the test fires by hand, as in the prompts slide tests.
function resizeWorld() {
  const observers = [], timers = new Map();
  let id = 0;
  class ResizeObserver { constructor(fn) { Object.assign(this, { fn, els: [], off: false }); observers.push(this); } observe(el) { this.els.push(el); } disconnect() { this.off = true; } }
  return {
    globals: { ResizeObserver, setTimeout: (fn) => (timers.set(++id, fn), id), clearTimeout: (k) => timers.delete(k) },
    resize: (el) => { observers.filter((o) => !o.off && o.els.includes(el)).forEach((o) => o.fn()); const due = [...timers.values()]; timers.clear(); due.forEach((f) => f()); },
  };
}

// ---------- the player ----------

test("on a resize the player puts each headline line back to full size, fits it again, then runs the slide's refit", () => {
  const p = page(), world = resizeWorld(), frames = [], log = [];
  const big = line(800, 400), small = line(300, 400);
  const sec = {
    style: { setProperty() {} }, dataset: {}, classList: { add() {}, remove() {} }, addEventListener() {}, clientWidth: 720, clientHeight: 900, isConnected: true,
    querySelectorAll: (sel) => (sel === ".mega, .fit" ? [big, small] : []),
  };
  const document = { createElement: () => sec, getElementById: () => ({}), querySelector: () => ({ style: {} }) };
  p.run(`S.push({ id: "probe", bg: "", fg: "", html: () => "", enter: () => () => log.push(["refit", big.style.fontSize, small.style.fontSize]) }); render(S.length - 1)`,
    { document, log, big, small, getComputedStyle, requestAnimationFrame: (f) => frames.push(f), ...world.globals });
  frames.splice(0).forEach((f) => f(0));
  const sizes = () => [big.style.fontSize, small.style.fontSize];
  const steps = [sizes()];
  for (const [room, width] of [[600, 1080], [200, 360]]) {
    big.clientWidth = small.clientWidth = room; sec.clientWidth = width;
    world.resize(sec);
    steps.push(sizes());
  }
  assert.deepEqual({ steps, log: log.map((entry) => [...entry]) }, {
    steps: [["50px", ""], ["75px", ""], ["25px", "66.66666666666667px"]],
    log: [["refit", "75px", ""], ["refit", "25px", "66.66666666666667px"]],
  });
});

// ---------- tokens and skills ----------

test("the tokens slide hands back a refit that shrinks the count again for a narrower slide", () => {
  const mega = line(800, 400), el = { querySelector: () => mega };
  const refit = page().enter("tokens", el, { getComputedStyle });
  const entered = mega.style.fontSize;
  mega.clientWidth = 200;
  refit();
  assert.deepEqual([typeof refit, entered, mega.style.fontSize], ["function", "50px", "25px"]);
});

// A column whose inner height is room, holding 40px rows that each carry their publisher's index.
function skillsColumn(room, pubs) {
  const box = { cs: { height: `${room}px`, paddingTop: "0px", paddingBottom: "0px", borderTopWidth: "0px", borderBottomWidth: "0px", rowGap: "normal" } };
  box.children = pubs.map((pub, i) => {
    const n = { id: `r${i}`, parentNode: box, dataset: { pub: String(pub) }, cs: { height: "40px" } };
    n.remove = () => { box.children.splice(box.children.indexOf(n), 1); n.parentNode = null; };
    return n;
  });
  box.querySelectorAll = () => box.children;
  box.insertBefore = (n, ref) => { box.children.splice(ref ? box.children.indexOf(ref) : box.children.length, 0, n); n.parentNode = box; };
  return box;
}

test("the skills slide hands back a refit that brings back rows and their publisher's swatch when the slide grows", () => {
  const box = skillsColumn(1000, [0, 0, 1]);
  const swatches = ["0", "1"].map((pub) => { const sw = { hidden: false, removed: false, parentNode: { dataset: { pub } } }; sw.remove = () => (sw.removed = true); return sw; });
  const el = { querySelector: () => box, querySelectorAll: (sel) => (sel === ".srow" ? box.children : swatches.filter((s) => !s.removed)) };
  const shown = () => [box.children.map((r) => r.id), swatches.filter((s) => !s.removed && !s.hidden).map((s) => s.parentNode.dataset.pub)];
  const refit = page().enter("skills", el, { getComputedStyle });
  const steps = [shown()];
  for (const room of [80, 1000]) { box.cs.height = `${room}px`; refit(); steps.push(shown()); }
  assert.deepEqual(steps, [
    [["r0", "r1", "r2"], ["0", "1"]],
    [["r0", "r1"], ["0"]],
    [["r0", "r1", "r2"], ["0", "1"]],
  ]);
});

// ---------- repos, agents and slop ----------

// A treemap box of the given size, with each tile it holds as [entrance order, x, y, w, h], rounded.
function treemapBox(width, height) {
  const box = { clientWidth: width, clientHeight: height, innerHTML: "" };
  const tiles = () => [...box.innerHTML.matchAll(/--d:([^;]+);--n:[^;]+;left:([^;]+)px;top:([^;]+)px;width:([^;]+)px;height:([^;]+)px;/g)].map((m) => m.slice(1).map((v) => Math.round(Number(v))));
  return { box, tiles };
}

test("the repos slide hands back a refit that lays the tiles out on the box's current size, all arriving at once", () => {
  const p = page([6, 3, 2]), big = treemapBox(900, 500), small = treemapBox(300, 400);
  const refit = p.enter("repos", { querySelector: () => big.box });
  const entered = big.tiles();
  Object.assign(big.box, { clientWidth: 300, clientHeight: 400 });
  refit();
  p.enter("repos", { querySelector: () => small.box });
  assert.deepEqual({ entered, refit: big.tiles(), fresh: small.tiles() }, {
    entered: [[0, 0, 0, 488, 500], [1, 494, 0, 406, 298], [2, 494, 304, 406, 196]],
    refit: [[0, 0, 0, 300, 215], [0, 0, 221, 178, 179], [0, 184, 221, 116, 179]],
    fresh: [[0, 0, 0, 300, 215], [1, 0, 221, 178, 179], [2, 184, 221, 116, 179]],
  });
});

// The agents slide as boxes: a pill that sits 25px above the ring's top edge, centred on it, plus wherever its margins
// moved it, and a slide and ring that the test can move.
function agentsSlide(layout) {
  const pill = { dataset: { mid: "0" }, style: {} };
  pill.getBoundingClientRect = () => { const r = layout.ring; return rect(r.x + r.width / 2 - 75 + px(pill.style.marginLeft), r.y - 25 + px(pill.style.marginTop), 150, 20); };
  const g = new Proxy({}, { get: () => () => {} });
  const nodes = {
    ".orbit .ring": { getBoundingClientRect: () => rect(layout.ring.x, layout.ring.y, layout.ring.width, layout.ring.height) },
    ".copy.t": { getBoundingClientRect: () => rect(0, 0, layout.slide[0], 40) },
    "#c": { getBoundingClientRect: () => rect(0, 0, ...layout.slide), getContext: () => g },
  };
  const el = { getBoundingClientRect: () => rect(0, 0, ...layout.slide), querySelector: (sel) => nodes[sel], querySelectorAll: (sel) => (sel === ".rl" ? [pill] : []) };
  return { el, margins: () => [px(pill.style.marginLeft), px(pill.style.marginTop)] };
}

test("the agents slide hands back a refit that settles the ring pills again from the current layout", () => {
  const p = page(), narrow = { slide: [320, 400], ring: { x: 96, y: 136, width: 128, height: 128 } }, wide = { slide: [900, 700], ring: { x: 300, y: 200, width: 300, height: 300 } };
  const layout = { ...narrow }, moved = agentsSlide(layout), fresh = agentsSlide(wide);
  const refit = p.enter("agents", moved.el, { DOMRect });
  const entered = moved.margins();
  Object.assign(layout, wide);
  refit();
  p.enter("agents", fresh.el, { DOMRect });
  assert.deepEqual({ entered, refit: moved.margins(), fresh: fresh.margins() }, {
    entered: [0, 11.2],
    refit: [0, 27.5],
    fresh: [0, 27.5],
  });
});

// The slop meter's zone labels: each starts centred on its zone in a track that the test can resize, then moves by
// its margin.
function slopZones(width, zones) {
  const track = { width };
  const spans = zones.map(([centre, w]) => {
    const n = { style: {} };
    n.getBoundingClientRect = () => rect((track.width * centre) / 100 - w / 2 + px(n.style.marginLeft), 0, w, 12);
    return n;
  });
  const el = { querySelector: () => ({ getBoundingClientRect: () => rect(0, 0, track.width, 12) }), querySelectorAll: () => spans };
  return { el, track, margins: () => spans.map((n) => px(n.style.marginLeft)) };
}

test("the slop slide hands back a refit that places the zone labels again in the track's current width", () => {
  const p = page(), zones = [[6, 50], [18, 80], [62, 60]];
  const moved = slopZones(300, zones), fresh = slopZones(240, zones);
  const refit = p.enter("slop", moved.el);
  const entered = moved.margins();
  moved.track.width = 240;
  refit();
  p.enter("slop", fresh.el);
  assert.deepEqual({ entered, refit: moved.margins(), fresh: fresh.margins() }, {
    entered: [7, 44, 0],
    refit: [10.6, 54.8, 27.2],
    fresh: [10.6, 54.8, 27.2],
  });
});

test("the graveyard slide hands back a refit that sizes the stones again for the yard's current size", () => {
  const p = page([1], 7);
  const yard = (width, height) => {
    const y = { clientWidth: width, clientHeight: height, children: { length: 7 }, cs: { columnGap: "8px" }, sw: null, style: { setProperty: (k, v) => { if (k === "--sw") y.sw = v; } } };
    return y;
  };
  const big = yard(600, 400), small = yard(240, 300);
  const refit = p.enter("graveyard", { querySelector: (q) => (q === ".yard" ? big : stub()), getBoundingClientRect: () => rect(0, 0, 600, 750) }, { getComputedStyle });
  const entered = big.sw;
  Object.assign(big, { clientWidth: 240, clientHeight: 300 });
  refit();
  p.enter("graveyard", { querySelector: (q) => (q === ".yard" ? small : stub()), getBoundingClientRect: () => rect(0, 0, 300, 375) }, { getComputedStyle });
  assert.deepEqual({ entered, refit: big.sw, fresh: small.sw }, { entered: "120px", refit: "48px", fresh: "48px" });
});
