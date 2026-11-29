import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { buildStory, redactPrivate } from "../src/stats.js";

const TEMPLATE = readFileSync(new URL("../src/story.html", import.meta.url), "utf8");
const PAGE_SCRIPT = TEMPLATE.split("<script>").find((s) => s.includes("/*__DATA__*/null")).split("</script>")[0];

// A do-nothing DOM that remembers what is set on it and which listeners are added, so the test can fire the page's
// own handlers. A call returns the same node for the same first argument, so getElementById("pause") is one node.
function node() {
  const props = {}, byArg = new Map(), on = {};
  return new Proxy(function () {}, {
    get: (_, k) => {
      if (k === Symbol.toPrimitive) return () => "";
      if (k === "addEventListener") return (type, f) => (on[type] ||= []).push(f);
      if (k === "on") return on;
      if (k === "setAttribute") return (a, v) => (props["@" + a] = v);
      return k in props ? props[k] : (props[k] = node());
    },
    set: (_, k, v) => ((props[k] = v), true),
    apply: (_, __, [arg]) => { const key = String(arg); if (!byArg.has(key)) byArg.set(key, node()); return byArg.get(key); },
  });
}

const DURATION = 6000;
const built = buildStory({ viewer: { login: "me", name: "Me" }, prs: [{ number: 1, title: "feat: x", body: "", url: null, createdAt: "2026-03-02T10:00:00Z", mergedAt: "2026-03-02T12:00:00Z", closedAt: null, state: "MERGED", additions: 1, deletions: 0, changedFiles: 1, headRefName: "x", repository: { nameWithOwner: "me/app", isPrivate: false }, commits: { nodes: [] }, comments: { totalCount: 0, nodes: [] }, reviews: { totalCount: 0, nodes: [] } }], year: 2026, timeZone: "UTC", now: new Date("2026-04-05T00:00:00Z") });

// Loads the page at time 0 on its first slide and returns actions a user can take, each followed by a frame of
// the page's own tick at that moment.
function player({ reducedMotion = false } = {}) {
  const D = { ...redactPrivate(built), redacted: true };
  D.agents.local = null;
  D.viewer.avatar = null;
  const code = PAGE_SCRIPT.replace("/*__DATA__*/null", () => JSON.stringify(D)).replace("/*__ASSETS__*/{}", "{}") + ";globalThis.__eval = (s) => eval(s);";
  let now = 0;
  const win = node(), document = node();
  const ctx = {
    document, navigator: node(), addEventListener: win.addEventListener, requestAnimationFrame: () => {}, setTimeout: () => {}, open: () => {}, devicePixelRatio: 1,
    window: {}, htmlToImage: { toPng: () => new Promise(() => {}) },
    performance: { now: () => now }, matchMedia: (q) => ({ matches: reducedMotion && q.includes("reduce") }),
  };
  vm.runInNewContext(code, ctx);
  const ev = ctx.__eval, el = (id) => document.getElementById(id);
  const fire = (target, type, e) => target.on[type].forEach((f) => f({ target: node(), stopPropagation() {}, preventDefault() {}, clientX: 0, clientY: 0, ...e }));
  const frame = () => ev("tick")(now);
  ev("go")(0, "50%", "50%");
  frame();
  // A press on the slide, not on a control button.
  const slideTarget = { closest: () => null };
  const act = {
    // The second frame paints the slide an auto-advance moved to.
    wait: (ms) => { now += ms; frame(); frame(); },
    pauseButton: () => { el("pause").onclick(); frame(); },
    space: () => { fire(win, "keydown", { key: " " }); frame(); },
    spaceOnButton: () => { fire(win, "keydown", { key: " ", target: el("pause") }); el("pause").onclick(); frame(); },
    next: () => { fire(el("player"), "pointerdown", { target: slideTarget }); fire(win, "pointerup"); el("next").onclick({ clientX: 0, clientY: 0 }); frame(); },
    prev: () => { fire(el("player"), "pointerdown", { target: slideTarget }); fire(win, "pointerup"); el("prev").onclick({ clientX: 0, clientY: 0 }); frame(); },
    arrow: (key) => { fire(win, "keydown", { key }); frame(); },
    press: () => { fire(el("player"), "pointerdown", { target: slideTarget }); frame(); },
    release: () => { fire(win, "pointerup"); frame(); },
    openShare: () => { el("share").onclick(); frame(); },
    closeShare: () => { el("closeSheet").onclick(); frame(); },
    // What the date-range brush does on a press.
    brush: () => { ev("pinned = true; setPaused(true)"); frame(); },
    // The fake DOM hands back one node per tag, so the re-rendered slide is the one already in place.
    priv: () => { ev(`slidesEl.firstElementChild = document.createElement("section")`); el("priv").onclick(); frame(); },
    roast: () => { ev(`slidesEl.firstElementChild = document.createElement("section")`); el("roast").onclick(); frame(); },
    sheetOpen: () => ev("clock.state.sheet"),
  };
  const state = () => {
    const cur = ev("cur");
    return { slide: cur, progress: ev("barsEl").children[cur].firstChild.style.width, held: ev("clock.state.held"), button: [el("pause")["@aria-label"], el("pause")["@aria-pressed"]] };
  };
  return { act, state };
}

const playing = (slide, progress) => ({ slide, progress: progress + "%", held: false, button: ["Pause", "false"] });
const paused = (slide, progress) => ({ slide, progress: progress + "%", held: true, button: ["Play", "true"] });
// Runs steps and records the state after each, so a test lists the full timeline it expects.
function timeline(steps, opts) {
  const p = player(opts);
  return [p.state(), ...steps.map(([name, ...args]) => (p.act[name](...args), p.state()))];
}

test("pause then play resumes where it stopped, with paused time left out", () => {
  assert.deepEqual(timeline([["wait", 1500], ["pauseButton"], ["wait", 10000], ["pauseButton"], ["wait", 1500], ["wait", 2999]]), [
    playing(0, 0), playing(0, 25), paused(0, 25), paused(0, 25), playing(0, 25), playing(0, 50), playing(0, 99.98333333333333),
  ]);
});

test("a slide changed while paused stays at the start of its timer", () => {
  assert.deepEqual(timeline([["wait", 3000], ["pauseButton"], ["next"], ["wait", 10000], ["arrow", "ArrowRight"], ["wait", 10000], ["prev"], ["arrow", "ArrowLeft"]]), [
    playing(0, 0), playing(0, 50), paused(0, 50), paused(1, 0), paused(1, 0), paused(2, 0), paused(2, 0), paused(1, 0), paused(0, 0),
  ]);
});

test("play after a paused slide change auto-advances after a full DURATION and not before", () => {
  assert.deepEqual(timeline([["pauseButton"], ["next"], ["wait", 5000], ["pauseButton"], ["wait", DURATION - 1], ["wait", 1], ["wait", 1500]]), [
    playing(0, 0), paused(0, 0), paused(1, 0), paused(1, 0), playing(1, 0), playing(1, 99.98333333333333), playing(2, 0), playing(2, 25),
  ]);
});

test("hold to pause and release resumes when not held", () => {
  assert.deepEqual(timeline([["wait", 1500], ["press"], ["wait", 4000], ["release"], ["wait", 1500]]), [
    playing(0, 0), playing(0, 25), playing(0, 25), playing(0, 25), playing(0, 25), playing(0, 50),
  ]);
});

test("a press and release while held stays paused", () => {
  assert.deepEqual(timeline([["wait", 1500], ["pauseButton"], ["press"], ["release"], ["wait", 9000]]), [
    playing(0, 0), playing(0, 25), paused(0, 25), paused(0, 25), paused(0, 25), paused(0, 25),
  ]);
});

test("opening and closing the share sheet while held stays paused, and resumes when not held", () => {
  assert.deepEqual(timeline([["wait", 1500], ["pauseButton"], ["openShare"], ["closeShare"], ["wait", 9000], ["pauseButton"], ["openShare"], ["wait", 9000], ["closeShare"], ["wait", 1500]]), [
    playing(0, 0), playing(0, 25), paused(0, 25), paused(0, 25), paused(0, 25), paused(0, 25), playing(0, 25), playing(0, 25), playing(0, 25), playing(0, 25), playing(0, 50),
  ]);
});

test("a brush pin outlasts both the release and an un-hold, and ends with the slide", () => {
  assert.deepEqual(timeline([["wait", 1500], ["brush"], ["release"], ["wait", 9000], ["pauseButton"], ["pauseButton"], ["wait", 9000], ["next"], ["wait", 1500]]), [
    playing(0, 0), playing(0, 25), playing(0, 25), playing(0, 25), playing(0, 25), paused(0, 25), playing(0, 25), playing(0, 25), playing(1, 0), playing(1, 25),
  ]);
});

test("the Private toggle keeps a brush pin, so a picked range stays on screen", () => {
  assert.deepEqual(timeline([["wait", 1500], ["brush"], ["release"], ["priv"], ["wait", 9000], ["next"], ["wait", 1500]]), [
    playing(0, 0), playing(0, 25), playing(0, 25), playing(0, 25), playing(0, 25), playing(0, 25), playing(1, 0), playing(1, 25),
  ]);
});

test("the Roast toggle keeps a brush pin, so a picked range stays on screen", () => {
  assert.deepEqual(timeline([["wait", 1500], ["brush"], ["release"], ["roast"], ["wait", 9000], ["next"], ["wait", 1500]]), [
    playing(0, 0), playing(0, 25), playing(0, 25), playing(0, 25), playing(0, 25), playing(0, 25), playing(1, 0), playing(1, 25),
  ]);
});

test("the Roast toggle closes the share sheet and the slide plays on", () => {
  const p = player(), sheet = [];
  for (const step of [["wait", 1500], ["openShare"], ["roast"], ["wait", 1500]]) { p.act[step[0]](...step.slice(1)); sheet.push([p.act.sheetOpen(), p.state()]); }
  assert.deepEqual(sheet, [[false, playing(0, 25)], [true, playing(0, 25)], [false, playing(0, 25)], [false, playing(0, 50)]]);
});

test("changing slide closes the share sheet, and the new slide plays", () => {
  const p = player(), sheet = [];
  for (const step of [["wait", 1500], ["openShare"], ["arrow", "ArrowRight"], ["wait", 1500]]) { p.act[step[0]](...step.slice(1)); sheet.push([p.act.sheetOpen(), p.state()]); }
  assert.deepEqual(sheet, [[false, playing(0, 25)], [true, playing(0, 25)], [false, playing(1, 0)], [false, playing(1, 25)]]);
});

test("Space toggles the same pause as the button, and Space on the focused button toggles once", () => {
  const steps = (toggle) => timeline([["wait", 1500], [toggle], ["wait", 9000], [toggle], ["wait", 1500]]);
  const expected = [playing(0, 0), playing(0, 25), paused(0, 25), paused(0, 25), playing(0, 25), playing(0, 50)];
  assert.deepEqual([steps("pauseButton"), steps("space"), steps("spaceOnButton")], [expected, expected, expected]);
  assert.deepEqual(timeline([["pauseButton"], ["space"], ["pauseButton"]]), [playing(0, 0), paused(0, 0), playing(0, 0), paused(0, 0)]);
});

test("reduced motion starts paused and the button shows play", () => {
  assert.deepEqual(timeline([["wait", 9000], ["pauseButton"], ["wait", 3000]], { reducedMotion: true }), [paused(0, 0), paused(0, 0), playing(0, 0), playing(0, 50)]);
});
