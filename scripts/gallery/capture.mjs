// Drives headless Chrome over the DevTools protocol: screenshots every slide of a story in its settled state and runs
// two checks on it. COLLISIONS finds boxes that leave the slide, clipped text, text over text and text over marks it
// does not belong to. LEGIBILITY measures each line of text against the pixels behind it, from a second screenshot
// taken with all text made transparent.
import { spawn } from "node:child_process";
import { writeFileSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

export const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const SIZES = { desk: { width: 900, height: 1000, dsf: 2, mobile: false }, phone: { width: 360, height: 740, dsf: 2, mobile: true } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const COLLISIONS = String.raw`(() => {
  const sl = document.querySelector(".slide:last-child"), S0 = sl.getBoundingClientRect();
  const R = (r) => [r.left - S0.left, r.top - S0.top, r.right - S0.left, r.bottom - S0.top].map((v) => Math.round(v * 10) / 10);
  const name = (n) => { const c = typeof n.className === "string" ? n.className : n.className?.baseVal || ""; return n.tagName.toLowerCase() + (n.id ? "#" + n.id : "") + (c ? "." + c.trim().split(/\s+/).join(".") : ""); };
  const txt = (n) => (n.textContent || "").trim().replace(/\s+/g, " ").slice(0, 28);
  const vis = (n) => { for (let e = n; e && e !== sl.parentNode; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05) return false; } return true; };
  const inter = (a, b, tol = 1) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > tol && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > tol;
  const out = { leaves: [], clipped: [], overlaps: [], marks: [], chrome: [] };
  const all = [...sl.querySelectorAll("*")].filter((n) => !n.closest(".grain, .back") && vis(n));

  // 1. boxes leaving the slide
  for (const n of all) {
    if (n.matches(".fill, canvas") || (n.closest("svg") && n.tagName !== "svg" && n.tagName !== "text")) continue;
    const r = n.getBoundingClientRect(); if (!r.width || !r.height) continue;
    if (r.left < S0.left - 0.5 || r.top < S0.top - 0.5 || r.right > S0.right + 0.5 || r.bottom > S0.bottom + 0.5) out.leaves.push({ el: name(n), text: txt(n), box: R(r) });
  }

  // text boxes: one per line of each element that directly holds text, cut to the em box so leading is not ink
  const inked = (r, size) => { const mid = (r.top + r.bottom) / 2, top = Math.max(r.top, mid - size / 2 + size * 0.12), bottom = Math.min(r.bottom, mid + size / 2); return new DOMRect(r.left, top, r.width, Math.max(1, bottom - top)); };
  // Text in a box that ends it with an ellipsis is only drawn up to the box's edge.
  const shown = (n, r) => { if (getComputedStyle(n).textOverflow !== "ellipsis") return r; const b = n.getBoundingClientRect(); return new DOMRect(r.left, r.top, Math.max(1, Math.min(r.right, b.right) - r.left), r.height); };
  const T = [];
  for (const n of all) {
    if (n.closest("svg")) {
      if (n.tagName !== "text") continue;
      // Glyph by glyph along the baseline, so text on a curve is not taken for the box around the whole curve.
      const m = n.getScreenCTM(), k = Math.hypot(m.a, m.b), fs = parseFloat(n.getAttribute("font-size")) || 12;
      for (let i = 0; i < n.getNumberOfChars(); i++) {
        if (!n.textContent[i]?.trim()) continue;
        const a = n.getStartPositionOfChar(i), b = n.getEndPositionOfChar(i), ang = Math.atan2(b.y - a.y, b.x - a.x);
        const c = new DOMPoint((a.x + b.x) / 2 + Math.sin(ang) * fs * 0.35, (a.y + b.y) / 2 - Math.cos(ang) * fs * 0.35).matrixTransform(m), h = fs * 0.3 * k;
        T.push({ n, r: new DOMRect(c.x - h, c.y - h, 2 * h, 2 * h), svg: true });
      }
      continue;
    }
    const tn = [...n.childNodes].filter((c) => c.nodeType === 3 && c.textContent.trim());
    if (!tn.length) continue;
    for (const c of tn) { const rg = document.createRange(); rg.selectNodeContents(c); for (const r of rg.getClientRects()) if (r.width > 0.5 && r.height > 0.5) T.push({ n, r: shown(n, inked(r, parseFloat(getComputedStyle(n).fontSize))) }); }
  }

  // 2. clipped text
  const seen = new Set();
  for (const n of all) {
    if (n.closest("svg")) continue;
    const cs = getComputedStyle(n);
    if (cs.display !== "inline" && cs.textOverflow !== "ellipsis" && n.textContent.trim() && (n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1) && (cs.overflowX !== "visible" || cs.overflowY !== "visible"))
      out.clipped.push({ el: name(n), text: txt(n), how: "scroll", scroll: [n.scrollWidth, n.scrollHeight], client: [n.clientWidth, n.clientHeight], box: R(n.getBoundingClientRect()) });
  }
  for (const t of T) {
    for (let a = t.n.parentElement; a && a !== sl.parentElement; a = a.parentElement) {
      const cs = getComputedStyle(a); if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
      const ar = a.getBoundingClientRect();
      if (t.r.left < ar.left - 1 || t.r.right > ar.right + 1 || t.r.top < ar.top - 1 || t.r.bottom > ar.bottom + 1) {
        const key = name(t.n) + txt(t.n) + name(a); if (seen.has(key)) continue; seen.add(key);
        out.clipped.push({ el: name(t.n), text: txt(t.n), how: "cut by " + name(a), textBox: R(t.r), clipBox: R(ar) });
      }
    }
  }

  // 3. text vs text
  const rel = (a, b) => a === b || a.contains(b) || b.contains(a);
  const seenP = new Set();
  for (let i = 0; i < T.length; i++) for (let j = i + 1; j < T.length; j++) {
    const a = T[i], b = T[j]; if (rel(a.n, b.n)) continue;
    if (a.n.parentElement === b.n.parentElement && a.n.closest(".bub, .el, .tile, .tl, .pub, .key, .lap")) { /* siblings in one chip still checked */ }
    if (inter(a.r, b.r)) { const key = name(a.n) + txt(a.n) + "|" + name(b.n) + txt(b.n); if (seenP.has(key)) continue; seenP.add(key); out.overlaps.push({ a: name(a.n), aText: txt(a.n), aBox: R(a.r), b: name(b.n), bText: txt(b.n), bBox: R(b.r) }); }
  }

  // 4. text vs marks it does not belong to
  const MARKS = [...sl.querySelectorAll(".rl, .punch, .pub, .bub, .bub .x, .el, .tile, .tl, .crate, .meter, .meter b, .orbit .av, .badge .av, .stamp, .sig img, .sig em, .waffle svg, .yard svg, .files svg, .ghost, .cardwrap, .chatwin, .tokens, .doc, img, .lock, .key")].filter(vis);
  // Avatars are circles: a box only touches one if it reaches inside the circle, not just its square bounds.
  const round = (m) => !!m.closest(".av") || getComputedStyle(m).borderRadius === "50%";
  const inCircle = (r, c) => { const cx = (c.left + c.right) / 2, cy = (c.top + c.bottom) / 2; return Math.hypot(Math.max(r.left - cx, 0, cx - r.right), Math.max(r.top - cy, 0, cy - r.bottom)) < c.width / 2; };
  const seenM = new Set();
  for (const t of T) for (const m of MARKS) {
    if (rel(t.n, m)) continue;
    const mr = m.getBoundingClientRect(); if (!inter(t.r, mr) || (round(m) && !inCircle(t.r, mr))) continue;
    const key = name(t.n) + txt(t.n) + "|" + name(m) + txt(m); if (seenM.has(key)) continue; seenM.add(key);
    out.marks.push({ text: name(t.n), textText: txt(t.n), textBox: R(t.r), mark: name(m), markText: txt(m), markBox: R(mr) });
  }
  // label pills vs each other and vs marks
  const PILLS = [...sl.querySelectorAll(".rl, .punch, .pubs .pub, .bub .x")].filter(vis);
  for (let i = 0; i < PILLS.length; i++) for (const m of MARKS) {
    const p = PILLS[i]; if (rel(p, m) || PILLS.indexOf(m) > -1 && PILLS.indexOf(m) <= i) continue;
    if (m.matches(".chatwin")) continue;
    const pr = p.getBoundingClientRect(), mr = m.getBoundingClientRect();
    if (inter(pr, mr)) out.marks.push({ text: name(p), textText: txt(p), textBox: R(pr), mark: name(m), markText: txt(m), markBox: R(mr), pill: true });
  }
  // ring: labels and copy vs the donut band (annulus)
  const ring = sl.querySelector(".orbit .ring");
  if (ring) {
    const rr = ring.getBoundingClientRect(), cx = rr.left + rr.width / 2, cy = rr.top + rr.height / 2, ro = rr.width * 162 / 400, ri = rr.width * 138 / 400;
    const boxes = [...T.map((t) => ({ n: t.n, r: t.r })), ...[...sl.querySelectorAll(".rl")].map((n) => ({ n, r: n.getBoundingClientRect() }))];
    const seenR = new Set();
    for (const { n, r } of boxes) {
      const near = Math.hypot(Math.max(r.left - cx, 0, cx - r.right), Math.max(r.top - cy, 0, cy - r.bottom));
      const far = Math.max(...[[r.left, r.top], [r.right, r.top], [r.left, r.bottom], [r.right, r.bottom]].map(([x, y]) => Math.hypot(x - cx, y - cy)));
      if (near < ro && far > ri && !seenR.has(n)) { seenR.add(n); out.marks.push({ text: name(n), textText: txt(n), textBox: R(r), mark: "donut band", markBox: R(rr) }); }
    }
  }
  // svg text vs shapes of the same svg (sampled along lines, bbox for the rest)
  for (const t of T.filter((t) => t.svg)) {
    const svg = t.n.closest("svg");
    if (svg.closest(".yard, .badge")) continue;
    for (const s of svg.querySelectorAll("line, circle")) {
      if (!vis(s)) continue;
      let hit = false; const b = s.getBoundingClientRect();
      if (s.tagName === "line") {
        const m = s.getScreenCTM(), p = (x, y) => new DOMPoint(x, y).matrixTransform(m);
        const a = p(s.x1.baseVal.value, s.y1.baseVal.value), z = p(s.x2.baseVal.value, s.y2.baseVal.value);
        for (let k = 0; k <= 40; k++) { const x = a.x + (z.x - a.x) * k / 40, y = a.y + (z.y - a.y) * k / 40; if (x > t.r.left && x < t.r.right && y > t.r.top && y < t.r.bottom) { hit = true; break; } }
      } else if (b.width < S0.width * 0.15) hit = inter(t.r, b, 0.5);
      if (hit) out.marks.push({ text: "svg text", textText: txt(t.n), textBox: R(t.r), mark: s.tagName + "[stroke=" + (s.getAttribute("stroke") || s.getAttribute("fill")) + "]", markBox: R(b) });
    }
  }

  // 5. slide content under the player chrome (progress bars, buttons)
  const CH = [...document.querySelectorAll(".ctrl button, .bars")].filter((n) => !n.hidden && getComputedStyle(n).display !== "none");
  for (const c of CH) { const cr = c.getBoundingClientRect(); for (const t of T) if (inter(t.r, cr)) out.chrome.push({ text: name(t.n), textText: txt(t.n), textBox: R(t.r), chrome: name(c) + " " + txt(c), chromeBox: R(cr) }); }
  out.slide = [Math.round(S0.width), Math.round(S0.height)];
  return out;
})()`;

// Runs in the page: one entry per line of visible text (and per SVG text, and the player's buttons), with its colour
// after every ancestor's opacity, its font size and weight, and which slide part it belongs to.
export const TEXTS = String.raw`(() => {
  const sl = document.querySelector(".slide:last-child"), S0 = sl.getBoundingClientRect();
  const name = (n) => { const c = typeof n.className === "string" ? n.className : n.className?.baseVal || ""; return n.tagName.toLowerCase() + (n.id ? "#" + n.id : "") + (c ? "." + c.trim().split(/\s+/).join(".") : ""); };
  const opacity = (n) => { let o = 1; for (let e = n; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === "none" || cs.visibility === "hidden") return 0; o *= Number(cs.opacity); } return o; };
  const rgba = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; };
  const out = [];
  // A line box is taller than its letters, so only the band from just under the em box's top to its bottom is
  // measured: what sits in the leading above a big number is not behind any letter.
  const band = (r, size) => { const mid = (r.top + r.bottom) / 2, top = Math.max(r.top, mid - size / 2 + size * 0.12), bottom = Math.min(r.bottom, mid + size / 2); return [r.left, top, r.right, Math.max(top + 1, bottom)]; };
  const push = (n, rects, color, cs, text, svgPx = null) => {
    const o = opacity(n), c = rgba(color), size = svgPx ?? parseFloat(cs.fontSize);
    rects = rects.filter((r) => r.width >= 1 && r.height >= 1 && !(r.right < S0.left || r.left > S0.right || r.bottom < S0.top || r.top > S0.bottom));
    if (!c || o * c[3] < 0.05 || !rects.length || n.closest(".back")) return;
    out.push({ el: name(n), text: text.slice(0, 40), boxes: svgPx ? rects.map((r) => [r.left, r.top, r.right, r.bottom]) : rects.map((r) => band(r, size)), color: c.slice(0, 3), alpha: o * c[3], size, weight: Number(cs.fontWeight) || 400 });
  };
  // SVG text is measured glyph by glyph, from where each glyph starts and ends on its baseline, so text on a curve is
  // measured along the curve, not by the box around the whole curve. The box is the middle of the glyph's x-height.
  const glyphs = (t, size) => {
    const m = t.getScreenCTM(), k = Math.hypot(m.a, m.b), out = [];
    for (let i = 0; i < t.getNumberOfChars(); i++) {
      if (!t.textContent[i]?.trim()) continue;
      const a = t.getStartPositionOfChar(i), b = t.getEndPositionOfChar(i), ang = Math.atan2(b.y - a.y, b.x - a.x);
      const c = new DOMPoint((a.x + b.x) / 2 + Math.sin(ang) * size * 0.35, (a.y + b.y) / 2 - Math.cos(ang) * size * 0.35).matrixTransform(m), h = size * 0.22 * k;
      out.push(new DOMRect(c.x - h, c.y - h, 2 * h, 2 * h));
    }
    return out;
  };
  const scope = [...sl.querySelectorAll("*"), ...document.querySelectorAll(".ctrl button:not([hidden]), .ctrl button:not([hidden]) *")];
  for (const n of scope) {
    if (n.closest(".grain")) continue;
    const cs = getComputedStyle(n);
    if (n.closest("svg")) {
      if (n.tagName === "text") { const fs = parseFloat(n.getAttribute("font-size")) || parseFloat(cs.fontSize), m = n.getScreenCTM(); push(n, glyphs(n, fs), cs.fill, cs, n.textContent, fs * Math.hypot(m.a, m.b)); }
      else if (n.closest(".ctrl") && n.tagName === "svg") push(n, [n.getBoundingClientRect()], cs.fill, cs, "(icon)", 24);
      continue;
    }
    for (const c of n.childNodes) {
      if (c.nodeType !== 3 || !c.textContent.trim()) continue;
      const rg = document.createRange(); rg.selectNodeContents(c);
      // An ellipsis box only draws its text up to its own edge.
      const b = n.getBoundingClientRect(), clip = cs.textOverflow === "ellipsis";
      push(n, [...rg.getClientRects()].map((r) => (clip ? new DOMRect(r.left, r.top, Math.max(0, Math.min(r.right, b.right) - r.left), r.height) : r)), cs.color, cs, c.textContent.trim());
    }
  }
  return out;
})()`;

// Rotated and tilting things are laid flat while text is measured: a rotated pill's axis-aligned box pokes outside
// the pill, though the letters never leave it.
// Every entrance is fully visible; text is compared between two looks to see that count-ups have stopped.
const SETTLED = `(() => { const sec = document.querySelector(".slide:last-child"); return { entered: sec.classList.contains("on") && [...sec.querySelectorAll(".in, .pop")].every((n) => Number(getComputedStyle(n).opacity) > 0.99), text: sec.innerText }; })()`;
const FLAT = `(() => { const s = document.createElement("style"); s.id = "qa-flat"; s.textContent = ".punch,.seal{rotate:none!important}.tcard{transform:none!important;transition:none!important}"; document.head.append(s); return 1; })()`;
const HIDE_TEXT = `(() => { const s = document.createElement("style"); s.id = "qa-hide"; s.textContent = "*{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;caret-color:transparent!important} svg text,svg textPath{fill:transparent!important;stroke:transparent!important} .ctrl svg{fill:transparent!important}"; document.head.append(s); return 1; })()`;
const SHOW_TEXT = `(document.getElementById("qa-hide")?.remove(), document.getElementById("qa-flat")?.remove(), 1)`;

// ---------- PNG decoding and colour maths ----------

export function decodePng(buf) {
  let pos = 8, w = 0, h = 0, type = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), kind = buf.toString("ascii", pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len);
    if (kind === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); type = data[9]; if (data[8] !== 8 || data[12] !== 0) throw new Error("unsupported PNG"); }
    if (kind === "IDAT") idat.push(data);
    pos += 12 + len;
  }
  const bpp = type === 6 ? 4 : type === 2 ? 3 : null;
  if (!bpp) throw new Error(`unsupported PNG colour type ${type}`);
  const raw = inflateSync(Buffer.concat(idat)), stride = w * bpp, px = Buffer.alloc(w * h * 3);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? line[x - bpp] : 0, b = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      line[x] = (line[x] + (f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0)) & 255;
    }
    for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) px[(y * w + x) * 3 + k] = line[x * bpp + k];
    prev = line;
  }
  return { w, h, px };
}

const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lum = (r, g, b) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const lstar = (y) => (y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y);
export const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

// WCAG 2.x: large text is 24px and up, or 18.66px (14pt) and up when bold; it needs 3:1, everything else 4.5:1.
// VARIATION is the widest spread of CIE L* allowed behind one line of text. Grain, stripes and the washed backdrops
// measure 13 or less behind every line; the pegboard behind the skills copy measured 23 to 27 before its wash, and
// a sparkle inside a headline numeral 29.
export const VARIATION = 20;
const large = (t) => t.size >= 24 || (t.size >= 18.66 && t.weight >= 700);
export const minRatio = (t) => (large(t) ? 3 : 4.5);

// Returns the failures, and every line's measurements so thresholds can be checked against what was seen.
export function legibility(texts, img, dsf) {
  const fails = [], all = [];
  for (const t of texts) {
    // One CSS pixel in from each edge, so antialiasing of a neighbouring shape at the box edge is not counted.
    let worst = Infinity, lo = Infinity, hi = -Infinity, n = 0;
    const tl = t.color.map(Number);
    for (const box of t.boxes) {
      const [x0, y0, x1, y1] = [box[0] + 1, box[1] + 1, box[2] - 1, box[3] - 1].map((v) => Math.round(v * dsf));
      for (let y = Math.max(0, y0); y < Math.min(img.h, y1); y++) for (let x = Math.max(0, x0); x < Math.min(img.w, x1); x++) {
        const i = (y * img.w + x) * 3, r = img.px[i], g = img.px[i + 1], b = img.px[i + 2];
        const bl = lum(r, g, b), mix = (k, v) => t.alpha * tl[k] + (1 - t.alpha) * v;
        worst = Math.min(worst, ratio(lum(mix(0, r), mix(1, g), mix(2, b)), bl));
        const L = lstar(bl); lo = Math.min(lo, L); hi = Math.max(hi, L); n++;
      }
    }
    if (!n) continue;
    const need = minRatio(t), spread = hi - lo;
    all.push({ el: t.el, text: t.text, size: t.size, large: large(t), contrast: Math.round(worst * 100) / 100, spread: Math.round(spread) });
    if (worst < need || spread > VARIATION) fails.push({ el: t.el, text: t.text, size: t.size, weight: t.weight, contrast: Math.round(worst * 100) / 100, need, spread: Math.round(spread) });
  }
  return { fails, all };
}

// ---------- Chrome ----------

export async function openChrome() {
  const port = 9600 + Math.floor(Math.random() * 300), profile = mkdtempSync(join(tmpdir(), "prwrapped-chrome-"));
  const proc = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--hide-scrollbars", "--no-first-run", "--disable-extensions", "--disable-renderer-backgrounding", "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--allow-file-access-from-files", "about:blank"], { stdio: "ignore" });
  let url;
  for (let i = 0; i < 80 && !url; i++) { try { url = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === "page")?.webSocketDebuggerUrl; } catch {} if (!url) await sleep(200); }
  if (!url) throw new Error("Chrome did not start");
  const ws = new WebSocket(url);
  await new Promise((r) => (ws.onopen = r));
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } };
  const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); }).then((d) => { if (d.error) throw new Error(JSON.stringify(d.error)); return d.result; });
  const ev = async (expression) => { const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  await send("Page.enable");
  return { send, ev, close: async () => { ws.close(); proc.kill(); await sleep(300); rmSync(profile, { recursive: true, force: true }); } };
}

// Screenshots every slide of file at each size into outDir as <size>-<nn>-<id>.png, and returns the checks per slide.
// Then Roast goes on in the same page, and every slide whose markup changed, plus the closing roast slide, is shot
// again as <size>-roast-<nn>-<id>.png, with its checks under <size>Roast.
export async function capture(chrome, file, outDir, { settle = 4200, sizes = Object.keys(SIZES), ids: only = null } = {}) {
  const { send, ev } = chrome, report = {};
  for (const name of sizes) {
    const sz = SIZES[name];
    await send("Emulation.setDeviceMetricsOverride", { width: sz.width, height: sz.height, deviceScaleFactor: sz.dsf, mobile: sz.mobile });
    await send("Page.navigate", { url: "file://" + file });
    await sleep(1200);
    await ev(`document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 500)))`);
    const shoot = async (pass, i, id, png) => {
      await ev(`cur = -1; go(${i}); setPaused(true); pinned = true; 1`);
      await sleep(settle);
      // A machine that is asleep or busy can starve the page of frames, which leaves entrances invisible and
      // count-ups at 0. Wait until the slide stops changing rather than screenshot a half-entered slide.
      let seen = null, settled = false;
      for (let n = 0; n < 40 && !settled; n++) {
        const now = await ev(SETTLED);
        settled = now.entered && now.text === seen;
        seen = now.text;
        if (!settled) await sleep(400);
      }
      if (!settled) throw new Error(`${pass} ${id}: the slide never settled`);
      const box = await ev(`(() => { const r = document.getElementById("player").getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
      const shot = await send("Page.captureScreenshot", { format: "png", clip: { ...box, scale: 1 } });
      writeFileSync(join(outDir, png), Buffer.from(shot.data, "base64"));
      const collisions = await ev(COLLISIONS);
      const body = await ev(`document.querySelector(".slide:last-child").innerText`);
      await ev(FLAT);
      await sleep(80);
      const texts = await ev(TEXTS);
      await ev(HIDE_TEXT);
      await sleep(80);
      const bare = await send("Page.captureScreenshot", { format: "png" });
      if (process.env.QA_BARE) writeFileSync(join(outDir, `bare-${png}`), Buffer.from(bare.data, "base64"));
      await ev(SHOW_TEXT);
      const leg = legibility(texts, decodePng(Buffer.from(bare.data, "base64")), sz.dsf);
      return { png, collisions, legibility: leg.fails, measured: leg.all, texts: texts.length, body };
    };
    const ids = await ev(`S.map((s) => s.id)`);
    report[name] = {};
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (only && !only.includes(id)) continue;
      report[name][id] = await shoot(name, i, id, `${name}-${String(i + 1).padStart(2, "0")}-${id}.png`);
    }
    // The toggle can add the closing slide, so ids are read again and shot by their new index.
    const changed = await ev(`(() => { const before = new Map(S.map((s) => [s.id, s.html()])); document.getElementById("roast").click(); return roast && S.map((s) => [s.id, before.get(s.id) !== s.html()]); })()`);
    // A click that did nothing would leave this pass empty, which reads as a story with no roast lines.
    if (!changed) throw new Error(`${name}: Roast did not turn on`);
    report[name + "Roast"] = {};
    for (const [i, [id, diff]] of changed.entries()) {
      if (!diff || (only && !only.includes(id))) continue;
      report[name + "Roast"][id] = await shoot(name + "Roast", i, id, `${name}-roast-${String(i + 1).padStart(2, "0")}-${id}.png`);
    }
  }
  return report;
}
