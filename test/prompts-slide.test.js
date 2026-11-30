import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { buildStory, redactPrivate } from "../src/stats.js";

// Runs the page script the way bin/prwrapped.js inlines it, with a do-nothing DOM and the given local agent stats.
const TEMPLATE = readFileSync(new URL("../src/story.html", import.meta.url), "utf8");
const PAGE_SCRIPT = TEMPLATE.split("<script>").find((s) => s.includes("/*__DATA__*/null")).split("</script>")[0];
const stub = () => new Proxy(function () {}, {
  get: (_, k) => (k === Symbol.toPrimitive ? () => "" : stub()),
  apply: () => stub(),
  set: () => true,
});
const NO_WORDS = { bro: 0, wtf: 0, please: 0, thanks: 0, swears: 0, continue: 0 };
function page({ words = {}, topRepeats = [], absolutelyRight = 0, total = 40 } = {}) {
  const built = buildStory({ viewer: { login: "me", name: "Me" }, prs: [], year: 2026, timeZone: "UTC", now: new Date("2026-04-05T00:00:00Z") });
  const D = { ...redactPrivate(built), redacted: true };
  D.viewer.avatar = null;
  D.agents.local = {
    main: "Claude Code", used: ["Claude Code"], sessions: 1, subagents: null, skills: null,
    prompts: { total, images: 3, words: { ...NO_WORDS, ...words }, topRepeats, by: ["Claude Code"], since: "since 20 May" },
    phrase: absolutelyRight ? { text: "You're absolutely right!", n: absolutelyRight, by: "Claude Code", since: "since 7 Oct" } : null,
  };
  const code = PAGE_SCRIPT.replace("/*__DATA__*/null", () => JSON.stringify(D)).replace("/*__ASSETS__*/{}", "{}") + ";globalThis.__eval = (s) => eval(s);";
  const ctx = { document: stub(), navigator: stub(), matchMedia: stub(), addEventListener: stub(), requestAnimationFrame: () => {}, performance: { now: () => 0 }, open: stub(), setTimeout: stub(), devicePixelRatio: 1 };
  vm.runInNewContext(code, ctx);
  const S = ctx.__eval("S");
  // Runs code in the page with a time limit, so a loop that never ends fails the test instead of hanging it.
  const run = (src, globals = {}) => { Object.assign(ctx, globals); return vm.runInContext(src, ctx, { timeout: 2000 }); };
  return { ids: S.map((s) => s.id), slide: S.find((s) => s.id === "prompts"), run };
}

// ---------- markup ----------

const chatOf = (html) => html.match(/<div class="chat">(.*?)<\/div>\s*<div class="chatin">/s)[1];
// Every bubble in the chat as [who, entrance order, badge, text, note], in document order.
const bubbles = (html) => [...chatOf(html).matchAll(/<div class="bub (me|ai)" style="--d:(\d+)"><span class="x">([^<]*)<\/span>([^<]*)<small>([^<]*)<\/small><\/div>/g)].map((m) => m.slice(1));
const me = (order, text, n, note = `said ${n} times`) => ["me", String(order), `×${n}`, text, note];
const ai = (order, n) => ["ai", String(order), `×${n}`, "You&#39;re absolutely right!", "Claude Code, since 7 Oct"];
const SIX = { words: { please: 536, thanks: 94, wtf: 77, bro: 13, swears: 1109 }, topRepeats: [{ text: "yes", count: 212 }] };
const SIX_ROWS = [me(2, "f***", "1,109", "swear words, said 1,109 times"), me(3, "please", "536"), me(4, "yes", "212", "the whole message"), me(5, "thanks", "94"), me(6, "wtf", "77"), me(7, "bro", "13")];

test("prompts slide is left out when there is no bubble to show", () => {
  assert.deepEqual(page({}).ids.includes("prompts"), false);
  assert.deepEqual(page({ ...SIX, absolutelyRight: 33, total: 0 }).ids.includes("prompts"), false);
});

// The kicker, headline and body line above the chat window, as text.
const heading = (html) => [...html.match(/<div class="copy t">(.*?)<\/div>/s)[1].matchAll(/<p [^>]*>(.*?)<\/p>/gs)].map((m) => m[1].replace(/<[^>]+>/g, "").replace(/&#39;/g, "'"));

test("prompts slide with no user bubble shows the agent's bubble alone, headed as the agent's line to you", () => {
  const p = page({ absolutelyRight: 33 });
  assert.deepEqual(p.ids.includes("prompts"), true);
  assert.deepEqual({ heading: heading(p.slide.html()), bubbles: bubbles(p.slide.html()) }, {
    heading: ["Claude Code vs you", "Claude Code's favourite thing to say to you.", "40 prompts and 3 screenshots since 20 May."],
    bubbles: [ai(2, "33")],
  });
  assert.deepEqual(heading(page({ words: { wtf: 77 }, absolutelyRight: 33 }).slide.html()), ["You vs Claude Code", "Your favourite things to say to Claude Code.", "40 prompts and 3 screenshots since 20 May."]);
});

test("prompts slide with one user bubble, with and without the agent's", () => {
  assert.deepEqual(bubbles(page({ words: { wtf: 77 } }).slide.html()), [me(2, "wtf", "77")]);
  assert.deepEqual(bubbles(page({ words: { wtf: 77 }, absolutelyRight: 1234567 }).slide.html()), [me(2, "wtf", "77"), ai(3, "1,234,567")]);
  assert.deepEqual(bubbles(page({ topRepeats: [{ text: "ok", count: 1 }] }).slide.html()), [me(2, "ok", "1", "the whole message")]);
});

test("prompts slide with six user bubbles sorts them by count and puts the agent's last", () => {
  assert.deepEqual(bubbles(page(SIX).slide.html()), SIX_ROWS);
  assert.deepEqual(bubbles(page({ ...SIX, absolutelyRight: 33 }).slide.html()), [...SIX_ROWS, ai(8, "33")]);
});

test("prompts slide skips words that were never said and keeps table order on a tie", () => {
  assert.deepEqual(bubbles(page({ words: { bro: 5, please: 5, thanks: 0 }, topRepeats: [{ text: "go", count: 5 }] }).slide.html()), [me(2, "please", "5"), me(3, "bro", "5"), me(4, "go", "5", "the whole message")]);
});

test("prompts slide with three messages among the words sorts all of them by count, words before messages on a tie", () => {
  const msgs = [{ text: "yes", count: 145 }, { text: "ok", count: 58 }, { text: "go on then", count: 58 }];
  assert.deepEqual(bubbles(page({ words: { please: 300, wtf: 58, bro: 2 }, topRepeats: msgs }).slide.html()), [
    me(2, "please", "300"), me(3, "yes", "145", "the whole message"), me(4, "wtf", "58"), me(5, "ok", "58", "the whole message"), me(6, "go on then", "58", "the whole message"), me(7, "bro", "2"),
  ]);
});

test("prompts slide chat markup, complete, with the most-sent message escaped", () => {
  const html = page({ topRepeats: [{ text: `<b>&"'`, count: 9999 }], absolutelyRight: 2 }).slide.html();
  assert.deepEqual(chatOf(html), [
    `<div class="bub me" style="--d:2"><span class="x">×9,999</span>&lt;b&gt;&amp;&quot;&#39;<small>the whole message</small></div>`,
    `<div class="bub ai" style="--d:3"><span class="x">×2</span>You&#39;re absolutely right!<small>Claude Code, since 7 Oct</small></div>`,
  ].join(""));
});

// ---------- trimToFit ----------

// A column whose inner height is room and whose rows are [id, height, pinned]. Pinned rows are the ones the selector
// does not match. Heights are read through getComputedStyle, as the page reads them.
function fakeBox(room, rows, { gap = 0, pad = 0, border = 0 } = {}) {
  const outer = (r) => `${r + 2 * pad + 2 * border}px`;
  const box = { cs: { height: outer(room), paddingTop: `${pad}px`, paddingBottom: `${pad}px`, borderTopWidth: `${border}px`, borderBottomWidth: `${border}px`, rowGap: gap ? `${gap}px` : "normal" } };
  box.children = rows.map(([id, height, pinned = false]) => {
    const n = { id, pinned, parentNode: box, cs: { height: `${height}px` }, d: null, style: { setProperty: (k, v) => (n.d = v) } };
    n.remove = () => { box.children.splice(box.children.indexOf(n), 1); n.parentNode = null; };
    return n;
  });
  box.querySelectorAll = () => box.children.filter((n) => !n.pinned);
  box.querySelector = () => box.children.find((n) => n.pinned) || null;
  box.insertBefore = (n, ref) => { box.children.splice(ref ? box.children.indexOf(ref) : box.children.length, 0, n); n.parentNode = box; };
  box.resize = (r) => (box.cs.height = outer(r));
  return box;
}
const getComputedStyle = (n) => n.cs;
const ids = (box) => box.children.map((n) => n.id);
const P = page({ ...SIX, absolutelyRight: 33 });
const trim = (box, min) => P.run(min === undefined ? `trimToFit(box, ".row")` : `trimToFit(box, ".row", ${min})`, { box, getComputedStyle });
const rows = (n, h = 40) => Array.from({ length: n }, (_, i) => [`r${i + 1}`, h]);

test("trimToFit keeps every row when they fit, to the fraction of a pixel", () => {
  const exact = fakeBox(7 * 41.5 + 6 * 8.45, rows(7, 41.5), { gap: 8.45, pad: 10 });
  assert.deepEqual([trim(exact), ids(exact)], [true, ["r1", "r2", "r3", "r4", "r5", "r6", "r7"]]);
  const loose = fakeBox(1000, rows(3));
  assert.deepEqual([trim(loose), ids(loose)], [true, ["r1", "r2", "r3"]]);
});

test("trimToFit drops rows from the end until the rest fit, counting gaps, padding and border", () => {
  const plain = fakeBox(130, rows(5));
  assert.deepEqual([trim(plain), ids(plain)], [true, ["r1", "r2", "r3"]]);
  const gapped = fakeBox(130, rows(5), { gap: 10 });
  assert.deepEqual([trim(gapped), ids(gapped)], [true, ["r1", "r2"]]);
  const framed = fakeBox(130, rows(5), { pad: 12, border: 3 });
  assert.deepEqual([trim(framed), ids(framed)], [true, ["r1", "r2", "r3"]]);
});

test("trimToFit always keeps at least min rows and says when they do not fit", () => {
  const tiny = fakeBox(10, rows(4));
  assert.deepEqual([trim(tiny), ids(tiny)], [false, ["r1"]]);
  const two = fakeBox(10, rows(4));
  assert.deepEqual([trim(two, 2), ids(two)], [false, ["r1", "r2"]]);
});

test("trimToFit never drops a row the selector does not match", () => {
  const box = fakeBox(130, [...rows(5), ["agent", 40, true]]);
  assert.deepEqual([trim(box), ids(box)], [true, ["r1", "r2", "agent"]]);
  const onlyPinned = fakeBox(10, [["agent", 40, true]]);
  assert.deepEqual([trim(onlyPinned), ids(onlyPinned)], [false, ["agent"]]);
  const pinnedAlone = fakeBox(50, [...rows(3), ["agent", 40, true]]);
  assert.deepEqual([trim(pinnedAlone), ids(pinnedAlone)], [true, ["agent"]]);
});

test("trimToFit starts from the full list on every call, so rows come back in order when there is more room", () => {
  const box = fakeBox(90, [...rows(5), ["agent", 40, true]]);
  const steps = [];
  for (const room of [90, 240, 130, 1000, 40]) { box.resize(room); trim(box); steps.push([room, ids(box)]); }
  assert.deepEqual(steps, [
    [90, ["r1", "agent"]],
    [240, ["r1", "r2", "r3", "r4", "r5", "agent"]],
    [130, ["r1", "r2", "agent"]],
    [1000, ["r1", "r2", "r3", "r4", "r5", "agent"]],
    [40, ["agent"]],
  ]);
});

test("trimToFit ends on an empty box, zero-height rows and a zero-height box", () => {
  const empty = fakeBox(100, []);
  assert.deepEqual([trim(empty), ids(empty)], [true, []]);
  const flat = fakeBox(0, rows(4, 0));
  assert.deepEqual([trim(flat), ids(flat)], [true, ["r1", "r2", "r3", "r4"]]);
  const noRoom = fakeBox(0, rows(4));
  assert.deepEqual([trim(noRoom), ids(noRoom)], [false, ["r1"]]);
  const unmeasured = fakeBox(100, rows(3));
  unmeasured.cs = {};
  assert.deepEqual([trim(unmeasured), ids(unmeasured)], [false, ["r1"]]);
});

// ---------- the slide's own fit ----------

// A ResizeObserver and timers the test fires by hand. Each observer records what it watches and whether it was
// disconnected; fire(el) reports a resize to every live observer of el, and flush() runs the timers that are due.
function resizeWorld() {
  const observers = [], timers = new Map();
  let seq = 0;
  class ResizeObserver { constructor(fn) { Object.assign(this, { fn, els: [], off: false }); observers.push(this); } observe(el) { this.els.push(el); } disconnect() { this.off = true; } }
  return {
    observers,
    globals: { ResizeObserver, setTimeout: (fn) => (timers.set(++seq, fn), seq), clearTimeout: (id) => timers.delete(id) },
    fire: (el) => observers.filter((o) => !o.off && o.els.includes(el)).forEach((o) => o.fn()),
    flush: () => { const due = [...timers.values()]; timers.clear(); due.forEach((f) => f()); return due.length; },
  };
}

// Enters the prompts slide on a fake element whose chat is box and watches it the way the player does, and returns
// a resize(room, width) that changes the slide's size, fires the observer and runs the timer it set.
function enter(box) {
  const el = { clientWidth: 720, clientHeight: 900, isConnected: true, querySelector: () => box }, world = resizeWorld();
  P.run(`watchSize(el, S.find((s) => s.id === "prompts").enter(el))`, { el, getComputedStyle, ...world.globals });
  const fire = () => { world.fire(el); return world.flush() > 0; };
  return { fire, resize: (room, width) => { box.resize(room); el.clientWidth = width; return fire(); } };
}
// The bubbles left in the chat as [id, entrance order].
const shown = (box) => box.children.map((n) => [n.id, n.d]);
const chat = (room, users, agent = true) => fakeBox(room, [...rows(users), ...(agent ? [["agent", 40, true]] : [])], { gap: 10 });

test("prompts slide keeps the most-said bubbles that fit and the agent's, and staggers their entrance", () => {
  const all = chat(1000, 3); enter(all);
  assert.deepEqual(shown(all), [["r1", 2], ["r2", 3], ["r3", 4], ["agent", 5]]);
  const some = chat(140, 6); enter(some);
  assert.deepEqual(shown(some), [["r1", 2], ["r2", 3], ["agent", 4]]);
  const noAgent = chat(140, 6, false); enter(noAgent);
  assert.deepEqual(shown(noAgent), [["r1", 2], ["r2", 3], ["r3", 4]]);
});

test("prompts slide with room for one bubble keeps the user's and drops the agent's", () => {
  const one = chat(50, 6); enter(one);
  assert.deepEqual(shown(one), [["r1", 2]]);
  const onlyAgent = chat(10, 0); enter(onlyAgent);
  assert.deepEqual(shown(onlyAgent), [["agent", 2]]);
  const pair = chat(90, 6); enter(pair);
  assert.deepEqual(shown(pair), [["r1", 2], ["agent", 3]]);
});

test("prompts slide refits from the full list when the slide changes size, and not when it has not", () => {
  const box = chat(140, 6), slide = enter(box);
  assert.deepEqual(slide.fire(), false);
  assert.deepEqual(shown(box), [["r1", 2], ["r2", 3], ["agent", 4]]);
  const steps = [[50, 360], [1000, 720], [90, 390], [240, 720]].map(([room, width]) => [slide.resize(room, width), shown(box)]);
  assert.deepEqual(steps, [
    [true, [["r1", 0]]],
    [true, [["r1", 0], ["r2", 0], ["r3", 0], ["r4", 0], ["r5", 0], ["r6", 0], ["agent", 0]]],
    [true, [["r1", 0], ["agent", 0]]],
    [true, [["r1", 0], ["r2", 0], ["r3", 0], ["r4", 0], ["agent", 0]]],
  ]);
});

// ---------- watchSize and fitText ----------

test("watchSize refits once, 120 ms after the last change of size, and never after it is stopped", () => {
  const el = { clientWidth: 720, clientHeight: 900, isConnected: true }, world = resizeWorld(), calls = [];
  const stop = P.run(`watchSize(el, () => calls.push([el.clientWidth, el.clientHeight]))`, { el, calls, ...world.globals });
  const step = (w, h) => { [el.clientWidth, el.clientHeight] = [w, h]; world.fire(el); };
  step(720, 900);
  const first = world.flush();
  step(360, 900); step(360, 740);
  const burst = world.flush();
  step(1400, 900);
  stop();
  const stopped = [world.flush(), world.observers.map((o) => o.off)];
  step(720, 900);
  assert.deepEqual({ first, burst, stopped, after: world.flush(), calls: calls.map((c) => [...c]) }, { first: 0, burst: 1, stopped: [0, [true]], after: 0, calls: [[360, 740]] });
});

test("the player watches each slide it shows and stops watching the one it leaves", () => {
  const world = resizeWorld(), frames = [];
  const run = (src) => { P.run(src, { ...world.globals, getComputedStyle, requestAnimationFrame: (f) => frames.push(f) }); frames.splice(0).forEach((f) => { try { f(0); } catch {} }); };
  run(`cur = -1; go(0)`);
  run(`go(1)`);
  assert.deepEqual(world.observers.map((o) => [o.els.length, o.off]), [[1, true], [1, false]]);
});

test("fitText shrinks an overflowing line in proportion and leaves one that fits, and unfit puts back the size it had", () => {
  const line = (scroll, client, inline = "") => ({ scrollWidth: scroll, clientWidth: client, style: { fontSize: inline }, cs: { fontSize: "100px" } });
  const wide = line(634, 317), fits = line(300, 317), styled = line(400, 200, "9cqw");
  const sizes = () => [wide, fits, styled].map((n) => n.style.fontSize);
  P.run(`fitText(a); fitText(b); fitText(c)`, { a: wide, b: fits, c: styled, getComputedStyle });
  const fitted = sizes();
  P.run(`unfit(a); unfit(b); unfit(c)`, { a: wide, b: fits, c: styled });
  assert.deepEqual([fitted, sizes()], [["50px", "", "50px"], ["", "", "9cqw"]]);
});
