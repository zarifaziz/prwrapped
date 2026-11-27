// Turns raw GitHub PRs and local agent stats into the data each story slide needs.
// Pure: no I/O, so tests can pin the exact output.
import { agentInLoop } from "./presence.js";

// Public bots and apps worth naming. Any other [bot] login still counts, but shows as "a custom bot",
// since custom bots on private repos often carry the company's name.
const KNOWN_BOTS = /^(coderabbitai|copilot|copilot-pull-request-reviewer|github-actions|sonarcloud|codecov|vercel|netlify|graphite-app|cursor|claude|devin-ai-integration|sourcery-ai|greptile-apps|ellipsis-dev|qodo-merge-pro|renovate|dependabot|chatgpt-codex-connector|gemini-code-assist|linear)(\[bot\])?$/i;
const BOT_LOGINS = /(\[bot\]$|^(coderabbitai|copilot|copilot-pull-request-reviewer|github-actions|sonarcloud|codecov|vercel|netlify|graphite-app|cursor|claude|devin-ai-integration|sourcery-ai|greptile-apps|ellipsis-dev|qodo-merge-pro|renovate|dependabot)$)/i;

export const AGENT_FINGERPRINTS = [
  { agent: "Claude Code", re: /generated with \[?claude code|co-authored-by: claude|claude\.ai\/code|anthropic\.com/i, branch: /^claude\//i },
  { agent: "Codex", re: /\bcodex\b|chatgpt\.com\/codex/i, branch: /^codex\//i },
  { agent: "Copilot", re: /co-authored-by: copilot|copilot-swe-agent/i, branch: /^copilot\//i },
  { agent: "Cursor", re: /cursor agent|cursor\.com|co-authored-by: cursor/i, branch: /^cursor\//i },
  { agent: "Devin", re: /devin\.ai|devin-ai/i, branch: /^devin\//i },
];

// Phrases that make a PR description read like a model wrote it. Weight = how damning.
export const SLOP = [
  ["—", 1], ["comprehensive", 2], ["robust", 2], ["seamless", 3], ["leverag", 2], ["delve", 4],
  ["streamlin", 2], ["enhance", 1], ["utiliz", 2], ["this pr introduces", 3], ["key changes", 2],
  ["in summary", 3], ["it's worth noting", 4], ["ensures that", 2], ["elevat", 3], ["holistic", 4],
  ["game-changer", 5], ["✅", 1], ["🚀", 2], ["✨", 2], ["🎯", 2], ["you're absolutely right", 6],
];

const TYPES = [
  ["revert", /^revert\b/i],
  ["fix", /^(fix|bugfix|hotfix)\b|\b(fix(es|ed)?|bug|broken|crash|error)\b/i],
  ["feat", /^feat\b|\b(add(s|ed)?|implement|support|introduce|new|enable)\b/i],
  ["refactor", /^(refactor|perf)\b|\b(refactor|clean ?up|rename|move|simplify|extract|remove|delete)\b/i],
  ["test", /^test\b|\btests?\b/i],
  ["docs", /^docs?\b|\b(docs?|readme|adr|comment)\b/i],
  ["chore", /^(chore|build|ci|deps?)\b|\b(bump|upgrade|deps|dependenc|ci|lint|config)\b/i],
];

// Typographic tells of model-written text, shown as a periodic table. n counts occurrences in PR descriptions.
export const TELLS = [
  { sym: "Em", glyph: "—", name: "em dash", count: (b) => b.split("—").length - 1 },
  { sym: "Bd", glyph: "B", name: "bold phrase", count: (b) => Math.floor((b.split("**").length - 1) / 2) },
  { sym: "Cx", glyph: "☑", name: "ticked box", count: (b) => (b.match(/^\s*[-*] \[x\]/gim) || []).length },
  { sym: "Ar", glyph: "→", name: "arrow", count: (b) => b.split("→").length - 1 },
  { sym: "Tp", glyph: "PR", name: '"this PR"', count: (b) => (b.match(/\bthis pr\b/gi) || []).length },
  { sym: "Rb", glyph: "🤖", name: "robot emoji", count: (b) => b.split("🤖").length - 1 },
  { sym: "Ck", glyph: "✅", name: "check emoji", count: (b) => b.split("✅").length - 1 },
  { sym: "Fu", glyph: "↻", name: '"follow-up"', count: (b) => (b.match(/\bfollow-ups?\b/gi) || []).length },
  { sym: "Sm", glyph: "##", name: "## Summary heading", count: (b) => (b.match(/^#{1,3}\s*summary/gim) || []).length },
];

export const PERSONAS = {
  fix: { name: "The Fixer", line: "Something broke. You were already on it." },
  feat: { name: "The Builder", line: "You shipped new things, mostly." },
  refactor: { name: "The Gardener", line: "You pulled weeds nobody else saw." },
  test: { name: "The Skeptic", line: "Trust, but write a test." },
  docs: { name: "The Librarian", line: "Future you says thanks." },
  chore: { name: "The Janitor", line: "Bumps, configs, CI. The quiet work." },
  revert: { name: "The Undertaker", line: "You buried more than you built." },
  other: { name: "The Wildcard", line: "Your titles defy classification." },
};

export function classify(title) {
  const conventional = title.match(/^(\w+)(\([^)]*\))?!?:/);
  if (conventional) {
    const t = conventional[1].toLowerCase();
    const map = { feature: "feat", bug: "fix", hotfix: "fix", perf: "refactor", build: "chore", ci: "chore", deps: "chore", doc: "docs", tests: "test" };
    const k = map[t] || t;
    if (PERSONAS[k]) return k;
  }
  for (const [k, re] of TYPES) if (re.test(title)) return k;
  return "other";
}

export function slopScore(body) {
  if (!body) return { score: 0, hits: [] };
  const lower = body.toLowerCase();
  const words = Math.max(1, body.split(/\s+/).length);
  const hits = [];
  let raw = 0;
  for (const [phrase, w] of SLOP) {
    const n = lower.split(phrase).length - 1;
    if (n) { hits.push(phrase); raw += n * w; }
  }
  const headers = (body.match(/^#{2,3} /gm) || []).length;
  raw += Math.max(0, headers - 2);
  // Per 100 words, with a floor so a two-line body with one em dash does not win.
  return { score: Math.round((raw * 100) / Math.max(words, 120)), hits };
}

function excerpt(body, hits) {
  const sentences = body.replace(/\r/g, "").split(/(?<=[.!?])\s+|\n+/).map((s) => s.replace(/^[#>*\-\s]+/, "").trim()).filter((s) => s.length > 20);
  let best = sentences[0] || body.slice(0, 160);
  let bestN = -1;
  for (const s of sentences) {
    const l = s.toLowerCase();
    const n = hits.filter((h) => l.includes(h)).length;
    if (n > bestN) { best = s; bestN = n; }
  }
  return best.length > 180 ? best.slice(0, 177) + "..." : best;
}

function agentOf(pr) {
  const text = [pr.body || "", ...(pr.commits?.nodes || []).map((n) => n.commit.message)].join("\n");
  for (const f of AGENT_FINGERPRINTS) if (f.re.test(text) || f.branch.test(pr.headRefName || "")) return f.agent;
  return null;
}

function localParts(isoString, timeZone) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(new Date(isoString)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), weekday: p.weekday };
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function repoLabel(pr) {
  return { name: pr.repository.nameWithOwner, private: pr.repository.isPrivate };
}

// Mon to Fri from 1 Jan up to today (or 31 Dec for a past year). Public holidays are not excluded.
export function workdaysSoFar(year, now) {
  const end = Math.min(Date.UTC(year, 11, 31), Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  let n = 0;
  for (let d = Date.UTC(year, 0, 1); d <= end; d += 86400000) { const w = new Date(d).getUTCDay(); if (w > 0 && w < 6) n++; }
  return n;
}

// Strips everything identifying about private repos before the story is written to disk,
// so index.html is safe to share even though the browser can't un-hide anything.
export function redactPrivate(story) {
  const s = structuredClone(story);
  const hide = (o) => { if (o && o.repo?.private) { o.title = null; o.url = null; o.quote = null; o.repo = { name: "private", private: true }; } return o; };
  hide(s.speed.fastest); hide(s.speed.slowest); hide(s.biggest); hide(s.mostDiscussed);
  s.graveyard.revertTitles = s.graveyard.revertTitles.map(hide);
  s.slop.top = s.slop.top.map(hide);
  s.repos = s.repos.map((r) => (r.private ? { name: "private", private: true, n: r.n } : r));
  return s;
}

export function buildStory({ viewer, prs, reviewedCount = 0, agents = {}, presence = null, year, timeZone = "UTC", now = new Date() }) {
  const workdays = workdaysSoFar(year, now);
  const merged = prs.filter((p) => p.mergedAt);
  const closed = prs.filter((p) => !p.mergedAt && p.state === "CLOSED");

  // Daily merges across the whole year, for the skyline.
  const start = Date.UTC(year, 0, 1);
  const days = Math.round((Date.UTC(year + 1, 0, 1) - start) / 86400000);
  const daily = Array(days).fill(0);
  for (const p of merged) {
    const d = localParts(p.mergedAt, timeZone).date;
    const i = Math.round((Date.parse(d + "T00:00:00Z") - start) / 86400000);
    if (i >= 0 && i < days) daily[i]++;
  }
  const openedDaily = Array(days).fill(0), closedDaily = Array(days).fill(0);
  for (const p of prs) {
    const i = Math.round((Date.parse(localParts(p.createdAt, timeZone).date + "T00:00:00Z") - start) / 86400000);
    if (i < 0 || i >= days) continue;
    openedDaily[i]++;
    if (!p.mergedAt && p.state === "CLOSED") closedDaily[i]++;
  }
  const bestIdx = daily.indexOf(Math.max(...daily));
  let streak = 0, run = 0;
  for (const n of daily) { run = n ? run + 1 : 0; streak = Math.max(streak, run); }
  const activeDays = daily.filter(Boolean).length;

  // When PRs get opened.
  const hours = Array(24).fill(0);
  const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const weekdays = Array(7).fill(0);
  let weekend = 0;
  for (const p of prs) {
    const lp = localParts(p.createdAt, timeZone);
    hours[lp.hour]++;
    weekdays[WEEK.indexOf(lp.weekday)]++;
    if (lp.weekday === "Sat" || lp.weekday === "Sun") weekend++;
  }
  const share = (from, to) => hours.slice(from, to).reduce((a, b) => a + b, 0) / Math.max(1, prs.length);
  const night = share(22, 24) + share(0, 5);
  const early = share(5, 9);
  const peakHour = hours.indexOf(Math.max(...hours));
  const clock = night >= 0.2 ? { name: "Night Owl", line: `${Math.round(night * 100)}% of your PRs were opened between 10pm and 5am.` }
    : early >= 0.2 ? { name: "Early Bird", line: `${Math.round(early * 100)}% of your PRs were opened before 9am.` }
    : { name: peakHour < 12 ? "Morning Shipper" : peakHour < 17 ? "Afternoon Shipper" : "Evening Shipper", line: `Your busiest hour was ${peakHour}:00.` };

  // PR types and the persona that falls out of them.
  const typeCounts = {};
  for (const p of prs) { const t = classify(p.title); typeCounts[t] = (typeCounts[t] || 0) + 1; }
  const types = Object.entries(typeCounts).sort((a, b) => b[1] - a[1]).map(([type, n]) => ({ type, n, pct: Math.round((n / Math.max(1, prs.length)) * 100) }));
  const topType = types.find((t) => t.type !== "other")?.type || "other";

  // Speed.
  const mergeHours = merged.map((p) => (Date.parse(p.mergedAt) - Date.parse(p.createdAt)) / 3600000);
  const byMergeTime = merged.map((p, i) => ({ p, h: mergeHours[i] })).sort((a, b) => a.h - b.h);
  const pick = (x) => x && { title: x.p.title, hours: Math.round(x.h * 100) / 100, repo: repoLabel(x.p), url: x.p.url };

  // Biggest PR.
  const biggest = [...prs].sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions))[0];

  // Repos.
  const repoCounts = new Map();
  for (const p of prs) {
    const k = p.repository.nameWithOwner;
    const r = repoCounts.get(k) || { ...repoLabel(p), n: 0 };
    r.n++;
    repoCounts.set(k, r);
  }
  const repos = [...repoCounts.values()].sort((a, b) => b.n - a.n);

  // Agents in the PRs.
  const agentCounts = {};
  let agentPrs = 0, signedPrs = 0, inLoopOnly = 0;
  for (const p of prs) {
    const a = agentOf(p);
    if (a) { signedPrs++; agentCounts[a] = (agentCounts[a] || 0) + 1; }
    const loop = !a && agentInLoop(p, presence);
    if (loop) inLoopOnly++;
    if (a || loop) agentPrs++;
  }

  // Slop.
  const scored = prs.filter((p) => p.body && p.body.length > 200).map((p) => ({ p, ...slopScore(p.body) })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  const emDashes = prs.reduce((n, p) => n + ((p.body || "").split("—").length - 1), 0);
  const tells = TELLS.map((t) => ({ sym: t.sym, glyph: t.glyph, name: t.name, n: prs.reduce((s, p) => s + t.count(p.body || ""), 0) })).filter((t) => t.n > 0);
  const descWords = prs.reduce((n, p) => n + (p.body ? p.body.split(/\s+/).length : 0), 0);

  // Bots and arguments.
  const botCounts = Object.create(null);
  let botComments = 0, humanComments = 0;
  for (const p of prs) {
    for (const c of [...(p.comments?.nodes || []), ...(p.reviews?.nodes || [])]) {
      const login = c.author?.login || "ghost";
      if (login === viewer.login) continue;
      if (BOT_LOGINS.test(login)) { botComments++; const k = KNOWN_BOTS.test(login) ? login.replace(/\[bot\]$/, "") : "a custom bot"; botCounts[k] = (botCounts[k] || 0) + 1; }
      else humanComments++;
    }
  }
  const mostDiscussed = [...prs].sort((a, b) => (b.comments?.totalCount || 0) + (b.reviews?.totalCount || 0) - ((a.comments?.totalCount || 0) + (a.reviews?.totalCount || 0)))[0];

  const reverts = prs.filter((p) => /^revert\b/i.test(p.title));

  return {
    year,
    viewer: { login: viewer.login, name: viewer.name || viewer.login, avatarUrl: viewer.avatarUrl },
    totals: {
      opened: prs.length, merged: merged.length, closedUnmerged: closed.length, open: prs.filter((p) => p.state === "OPEN").length,
      mergeRate: prs.length ? Math.round((merged.length / prs.length) * 100) : 0,
      additions: prs.reduce((n, p) => n + p.additions, 0), deletions: prs.reduce((n, p) => n + p.deletions, 0),
      reviewed: reviewedCount, repos: repos.length,
      workdays, perWorkday: workdays ? Math.round((prs.length / workdays) * 10) / 10 : 0,
    },
    calendar: { daily, openedDaily, closedDaily, today: localParts(now.toISOString(), timeZone).date, best: { date: new Date(start + bestIdx * 86400000).toISOString().slice(0, 10), n: daily[bestIdx] }, streak, activeDays },
    clock: { hours, weekdays, weekend, ...clock },
    types, persona: { type: topType, ...PERSONAS[topType] },
    speed: {
      medianHours: mergeHours.length ? Math.round(median(mergeHours) * 10) / 10 : null,
      under1h: mergeHours.filter((h) => h < 1).length,
      fastest: pick(byMergeTime[0]),
      slowest: pick(byMergeTime[byMergeTime.length - 1]),
    },
    biggest: biggest && { title: biggest.title, additions: biggest.additions, deletions: biggest.deletions, files: biggest.changedFiles, repo: repoLabel(biggest), url: biggest.url },
    repos: repos.slice(0, 8),
    otherRepoPrs: repos.slice(8).reduce((n, r) => n + r.n, 0),
    agents: {
      prs: agentPrs, pct: prs.length ? Math.round((agentPrs / prs.length) * 100) : 0,
      signed: signedPrs, signedPct: prs.length ? Math.round((signedPrs / prs.length) * 100) : 0, inLoopOnly,
      logsSince: presence?.since ? new Date(presence.since).toISOString().slice(0, 10) : null,
      by: Object.entries(agentCounts).sort((a, b) => b[1] - a[1]).map(([agent, n]) => ({ agent, n })),
      local: agents,
    },
    slop: {
      emDashes, descWords, tells,
      top: scored.slice(0, 3).map((x) => ({ title: x.p.title, score: x.score, hits: x.hits.slice(0, 5), quote: excerpt(x.p.body, x.hits), repo: repoLabel(x.p), url: x.p.url })),
    },
    bots: { comments: botComments, humanComments, top: Object.entries(botCounts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([login, n]) => ({ login, n })) },
    mostDiscussed: mostDiscussed && { title: mostDiscussed.title, comments: (mostDiscussed.comments?.totalCount || 0) + (mostDiscussed.reviews?.totalCount || 0), repo: repoLabel(mostDiscussed), url: mostDiscussed.url },
    graveyard: { closed: closed.length, numbers: closed.slice(0, 40).map((p) => p.number), reverts: reverts.length, revertTitles: reverts.slice(0, 3).map((p) => ({ title: p.title, repo: repoLabel(p) })) },
  };
}
