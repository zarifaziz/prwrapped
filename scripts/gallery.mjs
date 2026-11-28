// Scenario gallery: renders made-up users through the real pipeline, screenshots every slide at desktop and phone
// size, checks each for collisions and legibility, and writes a test sheet to out/gallery/index.html.
// Usage: node scripts/gallery.mjs [scenario-id ...]
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { SCENARIOS } from "./gallery/scenarios.mjs";
import { renderScenario } from "./gallery/render.mjs";
import { openChrome, capture, VARIATION } from "./gallery/capture.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(root, "out", "gallery");
const only = process.argv.slice(2);
const ALL = ["intro", "agents", "prompts", "tokens", "skills", "slop", "bots", "opened", "persona", "biggest", "speed", "clock", "repos", "graveyard", "summary"];
const COLLISION_KINDS = ["leaves", "clipped", "overlaps", "marks", "chrome"];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => Number(n).toLocaleString("en-US");

// Why a slide is absent, in the words the sheet prints. The page decides presence; this only explains it.
function whyAbsent(id, story) {
  const L = story.agents.local;
  if (id === "prompts") return !L ? "no agent logs" : L.used.every((n) => n === "Amp") ? "Amp keeps prompts on its servers; the local history is undated" : "no typed prompts or nothing to put in a bubble";
  if (id === "skills") return !L ? "no agent logs" : "no skill uses in the logs";
  if (id === "tokens") return !L ? "no agent logs" : L.used.every((n) => n === "Amp") ? "Amp keeps token usage on its servers" : "no token usage in the logs";
  if (id === "agents") return "no agent in any PR and no agent logs";
  if (id === "slop") return "no typographic tells in the descriptions";
  if (id === "bots") return "no bot comments or reviews";
  if (id === "speed") return "nothing merged, so no time to merge";
  if (id === "biggest") return "nothing merged";
  if (id === "clock") return "no PRs opened";
  if (id === "graveyard") return "no PR closed without merging";
  return "left out by the page";
}

function keyNumbers(story) {
  const t = story.totals, L = story.agents.local, r = story.rarity;
  return [
    ["PRs", `${fmt(t.opened)} opened, ${fmt(t.merged)} merged`], ["repos", fmt(t.repos)], ["agent in the loop", `${story.agents.pct}% (${story.agents.signedPct}% signed)`],
    ["main agent", L?.main ?? "none"], ["harnesses", L?.used.join(", ") || "none"],
    ["typed prompts", L?.prompts ? `${fmt(L.prompts.total)} ${L.prompts.since}` : "none"],
    ["phrase", L?.phrase ? `${L.phrase.text} ×${fmt(L.phrase.n)} (${L.phrase.by})` : "none"],
    ["subagents", L?.subagents ? `${fmt(L.subagents.n)} (${L.subagents.by.join(", ")})` : "none"],
    ["skills", L?.skills ? L.skills.top.slice(0, 3).map((s) => `${s.name} ×${s.uses}`).join(", ") : "none"],
    ["tokens", L?.tokens ? `${fmt(L.tokens.total)} ${L.tokens.since} (${L.tokens.by.join(", ")})` : "none"],
    ["card", r ? `${r.name} (${r.score}): ${r.traits.map((x) => x.name).join(", ")}` : "none"],
  ];
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const list = SCENARIOS.filter((s) => !only.length || only.includes(s.id));
  const chrome = await openChrome();
  const results = [];
  try {
    for (const spec of list) {
      const dir = join(OUT, spec.id);
      mkdirSync(dir, { recursive: true });
      const { story, html } = await renderScenario(spec);
      writeFileSync(join(dir, "index.html"), html);
      const report = await capture(chrome, join(dir, "index.html"), dir);
      writeFileSync(join(dir, "checks.json"), JSON.stringify(report, null, 1));
      writeFileSync(join(dir, "story.json"), JSON.stringify(story));
      const { hits, bad } = summarise(report);
      results.push({ spec, story, report, hits, bad });
      console.log(`${spec.id}: ${Object.keys(report.desk).length} slides, ${hits.length ? hits.map((h) => `${h.size}/${h.id} ${h.kind}×${h.n}`).join(" ") : "clean"}${bad ? `, ${bad} slides print null/undefined/NaN` : ""}`);
    }
  } finally { await chrome.close(); }
  // A partial run keeps the other scenarios' sections by re-reading their saved checks.
  const all = SCENARIOS.map((spec) => results.find((r) => r.spec.id === spec.id) || saved(spec)).filter(Boolean);
  writeFileSync(join(OUT, "index.html"), sheet(all));
  console.log(`Gallery: ${join(OUT, "index.html")}`);
}

// Collision and legibility hits per slide, and how many slides print null, undefined or NaN.
function summarise(report) {
  const hits = Object.entries(report).flatMap(([size, slides]) => Object.entries(slides).flatMap(([id, c]) => {
    const n = COLLISION_KINDS.reduce((t, k) => t + c.collisions[k].length, 0);
    return [...(n ? [{ size, id, kind: "collision", n }] : []), ...(c.legibility.length ? [{ size, id, kind: "legibility", n: c.legibility.length }] : [])];
  }));
  const bad = Object.values(report).flatMap((slides) => Object.values(slides).map((c) => c.body)).filter((b) => /\b(null|undefined|NaN)\b/.test(b)).length;
  return { hits, bad };
}

function saved(spec) {
  const f = join(OUT, spec.id, "checks.json"), story = join(OUT, spec.id, "story.json");
  if (!existsSync(f)) return null;
  const report = JSON.parse(readFileSync(f, "utf8"));
  return { spec, story: JSON.parse(readFileSync(story, "utf8")), report, ...summarise(report) };
}

function sheet(all) {
  const clean = all.every((r) => !r.hits.length && !r.bad);
  const nav = all.map((r) => `<a href="#${r.spec.id}">${esc(r.spec.name)}</a>`).join("");
  const shot = (r, size, id) => {
    const c = r.report[size]?.[id];
    if (!c) return `<div class="gap"><span>${esc(id)}</span><small>${esc(whyAbsent(id, r.story))}</small></div>`;
    const flags = [c.legibility.length ? `${c.legibility.length} legibility` : "", COLLISION_KINDS.some((k) => c.collisions[k].length) ? "collision" : ""].filter(Boolean);
    return `<a class="shot ${size}" href="${r.spec.id}/index.html" title="${esc(id)}"><img loading="lazy" src="${r.spec.id}/${c.png}" alt="${esc(r.spec.name)}, ${esc(id)} slide"><span>${esc(id)}${flags.length ? ` <b>${flags.join(", ")}</b>` : ""}</span></a>`;
  };
  const sections = all.map((r) => {
    const present = Object.keys(r.report.desk), absent = ALL.filter((id) => !present.includes(id));
    return `<section id="${r.spec.id}">
  <h2>${esc(r.spec.name)} <small>${esc(r.spec.viewer.login)} · ${r.spec.year ?? 2026} · ${esc(r.spec.timeZone)}</small></h2>
  <p>${esc(r.spec.description)}</p>
  <div class="meta"><dl>${keyNumbers(r.story).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
    <div><h3>Exercises</h3><ul>${r.spec.exercises.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
    <h3>Slides</h3><p>${present.length} present${absent.length ? `; absent: ${absent.map((id) => `<b>${id}</b> (${esc(whyAbsent(id, r.story))})`).join(", ")}` : ""}</p>
    <p><a href="${r.spec.id}/index.html">Open the live story</a> to try Share and Pause.</p></div></div>
  <h3>Desktop player</h3><div class="row">${present.map((id) => shot(r, "desk", id)).join("")}</div>
  <h3>Phone, 360 wide</h3><div class="row">${present.map((id) => shot(r, "phone", id)).join("")}</div>
</section>`;
  }).join("\n");
  const bySlide = ALL.map((id) => `<section id="slide-${id}"><h2>${id}</h2><div class="row">${all.map((r) => `<figure>${shot(r, "desk", id)}<figcaption>${esc(r.spec.name)}</figcaption></figure>`).join("")}</div></section>`).join("\n");
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PR Wrapped scenario gallery</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@600;800&family=JetBrains+Mono:wght@500;700&display=swap" rel="stylesheet">
<style>
:root{--ink:#11142A;--cream:#F2ECDD;--orange:#FF5B1F;--mint:#7CE0A3;--pink:#FF9BC2}
body{margin:0;background:var(--cream);color:var(--ink);font:14px/1.45 "JetBrains Mono",ui-monospace,monospace;padding:0 16px 60px}
h1,h2{font-family:"Bricolage Grotesque",system-ui,sans-serif;font-weight:800;margin:.4em 0}
h2 small{font:500 12px "JetBrains Mono",monospace;opacity:.7;margin-left:8px}
h3{font-size:12px;text-transform:uppercase;letter-spacing:.08em;margin:18px 0 6px}
header{max-width:1100px;padding-top:24px}
nav{position:sticky;top:0;z-index:2;background:var(--ink);color:var(--cream);margin:16px -16px 0;padding:8px 16px;display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center}
nav a{color:var(--cream);text-decoration:none;font-size:12px}nav a:hover{color:var(--orange)}
nav button{font:700 11px "JetBrains Mono",monospace;background:var(--orange);color:var(--ink);border:0;border-radius:99px;padding:6px 12px;cursor:pointer;margin-left:auto}
section{border-top:2px solid var(--ink);padding-top:14px;margin-top:28px;scroll-margin-top:48px}
.meta{display:flex;flex-wrap:wrap;gap:24px}dl{display:grid;grid-template-columns:auto 1fr;gap:2px 12px;margin:0;max-width:560px}dt{opacity:.65}dd{margin:0}
.meta ul{margin:0;padding-left:18px}
.row{display:flex;gap:10px;overflow-x:auto;padding-bottom:8px}
.shot{flex:none;text-decoration:none;color:var(--ink);font-size:11px}.shot img{display:block;border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,.25)}
.shot.desk img{width:240px}.shot.phone img{width:160px}.shot b{color:#c0262d}
.gap{flex:none;width:200px;height:250px;border:2px dashed rgba(17,20,42,.3);border-radius:6px;display:flex;flex-direction:column;justify-content:center;padding:12px;box-sizing:border-box}
.gap small{opacity:.7}figure{margin:0;flex:none}figcaption{font-size:11px;opacity:.7;max-width:240px}
body.byslide #scenarios{display:none}body:not(.byslide) #slides{display:none}
.ok{background:var(--mint);padding:2px 6px;border-radius:4px}.no{background:var(--pink);padding:2px 6px;border-radius:4px}
</style>
<header><h1>PR Wrapped scenario gallery</h1>
<p>${all.length} made-up users, each rendered through the real pipeline: harness adapters reading made-up logs in a fake home, the aggregation step, <code>buildStory</code>, redaction and the template. Only the network is replaced (identicon avatars, no GitHub calls). No owner data is used.</p>
<p>Every slide was screenshotted in its settled state at the desktop player size (900×1000) and on a 360-wide phone, then checked for collisions (boxes leaving the slide, clipped text, text over text, text over marks) and legibility: each line of text against every background pixel behind it, from a second screenshot with the text made transparent. Thresholds: contrast at least 4.5:1 for text under 24px (under 18.66px when bold) and 3:1 for larger text, and a spread of at most ${VARIATION} in CIE L* across the pixels behind any line, so a busy pattern fails even when its average contrast passes. Text drawn into a canvas (the month labels and peak label on the weeks chart) is not covered. Result: ${clean ? `<span class="ok">every slide passed both checks</span>` : `<span class="no">some slides fail; they are marked in red below</span>`}.</p>
<p>Click any screenshot for the live story. Regenerate with <code>node scripts/gallery.mjs</code>.</p></header>
<nav>${nav}<button type="button" id="toggle">Same slide across scenarios</button></nav>
<div id="scenarios">${sections}</div>
<div id="slides">${bySlide}</div>
<script>document.getElementById("toggle").onclick=function(){var on=document.body.classList.toggle("byslide");this.textContent=on?"Scenario by scenario":"Same slide across scenarios";scrollTo(0,0);};</script>`;
}

main().catch((e) => { console.error(e); process.exit(1); });
