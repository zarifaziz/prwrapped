import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { buildStory, redactPrivate } from "../src/stats.js";

const TEMPLATE = readFileSync(new URL("../src/story.html", import.meta.url), "utf8");
const PAGE_SCRIPT = TEMPLATE.split("<script>").find((s) => s.includes("/*__DATA__*/null")).split("</script>")[0];

// A do-nothing DOM node that remembers what is set on it. A call returns the same node for the same first argument.
function node() {
  const props = {}, byArg = new Map();
  return new Proxy(function () {}, {
    get: (_, k) => (k === Symbol.toPrimitive ? () => "" : k in props ? props[k] : (props[k] = node())),
    set: (_, k, v) => ((props[k] = v), true),
    apply: (_, __, [arg]) => { const key = String(arg); if (!byArg.has(key)) byArg.set(key, node()); return byArg.get(key); },
  });
}

const built = buildStory({ viewer: { login: "me", name: "Me" }, prs: [], year: 2026, timeZone: "UTC", now: new Date("2026-04-05T00:00:00Z") });

// Loads the page with a frame queue and a clock the test moves, and the capture library replaced by one that records
// the slide as it stands when the capture is taken.
function load(globals = {}) {
  const D = { ...redactPrivate(built), redacted: true };
  D.agents.local = null;
  D.viewer.avatar = null;
  const code = PAGE_SCRIPT.replace("/*__DATA__*/null", () => JSON.stringify(D)).replace("/*__ASSETS__*/{}", "{}") + ";globalThis.__eval = (s) => eval(s);";
  let now = 0, frames = [];
  const captured = [];
  const ctx = {
    document: node(), navigator: node(), addEventListener: () => {}, setTimeout: () => {}, open: () => {}, devicePixelRatio: 1, window: {},
    requestAnimationFrame: (f) => frames.push(f), performance: { now: () => now }, matchMedia: () => ({ matches: false }),
    ResizeObserver: class { observe() {} disconnect() {} },
    htmlToImage: { toPng: async (sec) => { captured.push(sec.state()); return "data:image/png;base64,AAAA"; } },
    ...globals,
  };
  vm.runInNewContext(code, ctx);
  const ev = ctx.__eval;
  // Runs the frames queued so far at time t, as one browser frame would.
  const frame = (t) => { now = t; const run = frames; frames = []; run.forEach((f) => f(now)); };
  return { ev, frame, captured };
}

// A slide with two finite entrances, one endless loop, a count-up number and a SMIL fade, and a state() that reads
// all of them.
function fakeSlide() {
  const log = [];
  const anim = (name, endless = false) => ({ finish() { if (endless) throw new Error("InvalidStateError"); log.push(name); } });
  const count = { dataset: { count: "889407" }, textContent: "0" };
  const g = { attrs: { opacity: "0" }, setAttribute(k, v) { this.attrs[k] = v; } };
  const fade = { parentNode: g, removed: false, getAttribute: (k) => ({ attributeName: "opacity", to: "1" })[k], remove() { this.removed = true; } };
  const sec = {
    offsetWidth: 720,
    getAnimations: ({ subtree }) => (subtree ? [anim("rise"), anim("holo", true), anim("needle")] : []),
    querySelectorAll: (sel) => ({ "[data-count]": [count], "animate[fill=freeze]": [fade] })[sel] || [],
    state: () => ({ finished: [...log], count: count.textContent, done: "done" in count.dataset, fade: [g.attrs.opacity, fade.removed] }),
  };
  return { sec, count };
}

test("finishSlide ends every finite animation, puts count-ups on their value and SMIL fades on their end value", () => {
  const p = load(), { sec } = fakeSlide();
  p.ev("finishSlide")(sec);
  assert.deepEqual(sec.state(), { finished: ["rise", "needle"], count: "889,407", done: true, fade: ["1", true] });
});

test("a count-up that finishSlide ended stays on its value", () => {
  const p = load(), { sec, count } = fakeSlide();
  p.ev("countUp")({ querySelectorAll: () => [count] });
  p.frame(900);
  const mid = count.textContent;
  p.ev("finishSlide")(sec);
  p.frame(950);
  p.frame(1000);
  assert.deepEqual([mid !== "889,407", count.textContent], [true, "889,407"]);
});

test("snapshot moves canvas loops to their end and finishes the slide before it captures", async () => {
  const p = load(), { sec } = fakeSlide(), drawn = [], settled = () => new Promise((r) => setImmediate(r));
  const state = sec.state;
  sec.state = () => ({ ...state(), drawn: [...drawn] });
  p.ev("slidesEl").lastElementChild = sec;
  p.ev("loop")((ms) => { drawn.push(ms); });
  p.frame(100);
  const shot = p.ev("snapshot")();
  // Two frames: one to draw the loops at their end, one for the browser to paint it.
  await settled();
  p.frame(116);
  await settled();
  p.frame(132);
  await shot;
  assert.deepEqual(p.captured, [{ finished: ["rise", "needle"], count: "889,407", done: true, fade: ["1", true], drawn: [100, 60116, 60132] }]);
});

test("an image that finishes after the sheet was closed is not shown or saved", async () => {
  const p = load(), { sec } = fakeSlide();
  p.ev("slidesEl").lastElementChild = sec;
  p.ev("cur = 0");
  p.ev(`document.getElementById("share").onclick()`);
  p.ev("closeSheet()");
  p.frame(16);
  p.frame(32);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([p.captured.length, p.ev("sheetUrl")], [1, null]);
});

// A clipboard that records each image it is handed once the image's promise settles, and the page's fetch of the
// finished image.
function clipboardWorld() {
  const written = [];
  class ClipboardItem { constructor(items) { this.items = items; } }
  const navigator = { platform: "MacIntel", clipboard: { write: async ([item]) => { written.push(await item.items["image/png"]); } } };
  return { written, globals: { navigator, ClipboardItem, window: { ClipboardItem }, fetch: async (url) => ({ blob: async () => `blob of ${url}` }) } };
}
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

test("an image that finishes after the sheet was closed is not written to the clipboard", async () => {
  const share = async (closeFirst) => {
    const world = clipboardWorld(), p = load(world.globals), { sec } = fakeSlide();
    p.ev("slidesEl").lastElementChild = sec;
    p.ev("cur = 0");
    p.ev(`document.getElementById("share").onclick()`);
    if (closeFirst) p.ev("closeSheet()");
    p.frame(16);
    p.frame(32);
    await settle();
    return [world.written, p.ev(`document.getElementById("sheetTitle").textContent`)];
  };
  assert.deepEqual({ open: await share(false), closed: await share(true) }, {
    open: [["blob of data:image/png;base64,AAAA"], "Image copied"],
    closed: [[], "Making your image..."],
  });
});

test("a capture leaves playing as playing and paused as paused, before and after the sheet closes", async () => {
  const share = async (held) => {
    const world = clipboardWorld(), p = load(world.globals), { sec } = fakeSlide();
    p.ev("slidesEl").lastElementChild = sec;
    p.ev("cur = 0");
    p.ev(`clock.set("held", ${held}, 0)`);
    const state = (t) => [p.ev("clock.state.held"), p.ev("clock.state.sheet"), p.ev(`clock.elapsed(${t + 1000}) - clock.elapsed(${t})`)];
    const steps = [state(0)];
    p.ev(`document.getElementById("share").onclick()`);
    p.frame(16);
    p.frame(32);
    await settle();
    steps.push(state(32));
    p.ev("closeSheet()");
    steps.push(state(32));
    return [p.captured.length, steps];
  };
  assert.deepEqual({ playing: await share(false), paused: await share(true) }, {
    playing: [1, [[false, false, 1000], [false, true, 0], [false, false, 1000]]],
    paused: [1, [[true, false, 0], [true, true, 0], [true, false, 0]]],
  });
});

test("a new slide's loops start from zero after a capture moved the last one's", async () => {
  const p = load(), { sec } = fakeSlide(), drawn = [];
  p.ev("slidesEl").lastElementChild = sec;
  const shot = p.ev("snapshot")();
  p.frame(16);
  p.frame(32);
  await shot;
  p.ev("render")(0);
  p.ev("loop")((ms) => { drawn.push(ms); });
  p.frame(48);
  // The loop started at 32, so the frame at 48 is 16 ms in.
  assert.deepEqual([p.ev("ahead"), drawn], [0, [16]]);
});
