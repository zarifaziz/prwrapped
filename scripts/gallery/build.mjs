// Builds one made-up user for the gallery: a fake home holding agent logs in each harness's real format, git repos
// for the folders those logs name, and a list of PRs shaped like fetchGitHub's. Everything comes from a seeded
// random generator, so a scenario renders the same every time.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { deflateSync } from "node:zlib";
import { writeJson, writeJsonl } from "../../test/harness/fixtures/helpers.js";

export function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const r = { next, int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), pick: (xs) => xs[Math.floor(next() * xs.length)], chance: (p) => next() < p,
    weighted: (pairs) => { const tot = pairs.reduce((s, [, w]) => s + w, 0); let x = next() * tot; for (const [v, w] of pairs) if ((x -= w) < 0) return v; return pairs[pairs.length - 1][0]; } };
  return r;
}

const H = 3600e3, D = 24 * H;
const iso = (t) => new Date(t).toISOString();

// ---------- PRs ----------

export const TITLES = {
  feat: ["add {x} support", "feat: {x} page", "feat({s}): new {x}", "implement {x}", "support {x} in the api"],
  fix: ["fix: {x} crash on save", "fix({s}): {x} off by one", "fix flaky {x} test", "hotfix: {x} timeout", "fix broken {x}"],
  refactor: ["refactor: split {x}", "rename {x} module", "simplify {x}", "clean up {x}", "remove dead {x} code"],
  test: ["test: cover {x}", "add tests for {x}", "tests: {x} edge cases"],
  docs: ["docs: {x} readme", "docs({s}): explain {x}", "update {x} docs"],
  chore: ["chore: bump {x}", "chore(deps): update {x}", "ci: cache {x}", "build: pin {x}"],
  revert: ['Revert "feat: {x} page"'],
  // No template starts with {x}: nouns such as "cache" are verbs the classifier reads as a type.
  other: ["PROJ-142 {x}", "wip {x}", "tidy {x} bits"],
};
export const NOUNS = ["login", "billing", "search", "upload", "sidebar", "webhook", "cache", "export", "auth", "parser", "scheduler", "invoice", "settings", "onboarding", "rate limit", "dark mode", "csv import", "retry", "queue", "metrics"];
const SCOPES = ["api", "ui", "db", "cli", "core", "web"];

// Body styles: what a PR description looks like before any signature is added.
function body(r, style, template) {
  const n = r.pick(NOUNS);
  if (style === "none") return "";
  if (style === "terse") return r.pick(["", "Small fix.", `Fixes the ${n} bug.`, "See title.", ""]);
  if (style === "hand") return r.pick([
    `The ${n} job was retrying forever when the upstream returned 429. It now backs off and gives up after five tries.`,
    `Moves ${n} out of the request path. Nothing changes for users; the page loads about 200ms faster on my machine.`,
    `Found while chasing a support ticket: ${n} used local time, so people east of UTC saw yesterday's totals.`,
  ]) + (r.chance(0.4) ? `\n\nTested by hand against staging. ${r.pick(["Logs look clean.", "Screens attached in the thread.", "No migration needed."])}` : "");
  if (style === "slop") return `## Summary\nThis PR introduces a comprehensive, robust ${n} flow — it ensures that ${n} works seamlessly → everywhere.\n\n## Key changes\n- ✅ Added ${n} handling — with retries\n- ✅ Leveraged the existing ${r.pick(NOUNS)} helpers → less code\n- 🚀 Enhanced error messages\n\n## Follow-ups\nA follow-up will streamline the ${r.pick(NOUNS)} path.`;
  if (style === "template") return (template || "").replace(/- \[ \]/g, () => (r.chance(0.6) ? "- [x]" : "- [ ]")).replace("<!-- what -->", `Makes ${n} faster for big accounts.`);
  return "";
}

const SIG = {
  claude: (r) => ({ body: "\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)", commit: "Co-Authored-By: Claude <noreply@anthropic.com>" }),
  codex: (r) => ({ branch: "codex/" }),
  amp: (r) => ({ commit: `Amp-Thread-ID: https://ampcode.com/threads/T-${(r.next() * 1e16).toString(16).padStart(12, "0").slice(0, 8)}-${(r.next() * 1e16).toString(16).slice(0, 4)}\nCo-authored-by: Amp <amp@ampcode.com>` }),
  opencode: (r) => ({ committer: "opencode-agent[bot]" }),
  copilot: (r) => ({ branch: "copilot/" }),
};

// A complete file list: per group [folder, files, additions, deletions], spread evenly with the remainder on its last file.
const fileList = (groups) => groups.flatMap(([dir, n, add, del]) => Array.from({ length: n }, (_, i) => ({
  path: `${dir}/file${i}.ts`, additions: Math.floor(add / n) + (i === n - 1 ? add % n : 0), deletions: Math.floor(del / n) + (i === n - 1 ? del % n : 0) })));

export const REVIEWERS = ["sam-lee", "priya-n"];
// Authors typed as GitHub's API types them, so the gallery runs the same person-or-app rule as a fresh fetch.
const person = (login) => ({ __typename: "User", login }), app = (login) => ({ __typename: "Bot", login });
// How many of each reviewer's PRs the user reviewed back, made up per scenario so the slide's back line shows.
export const reviewedBack = (spec) => Object.fromEntries((spec.prs.reviewers || REVIEWERS).map((login, i) => [login, (i * 7 + 3) % 11]));

// spec.prs: { n, year, repos: [[name, weight, private?]], types: [[type, w]], typeCounts: [[type, count]] summing to n
// (exact counts in that order, in place of types), hours: [[hour, w]], weekend, mergeRate,
// closeRate, mergeHours: [lo, hi] log-uniform, style: [[style, w]], signed: [[agent, w]], reviewers, bots, months,
// apps: [[login, rate]] (review apps with no [bot] suffix), huge: [{ at, additions, deletions, files, title, repo?, fileGroups? }] }
export function makePrs(spec, viewer) {
  const r = rng(spec.seed * 7 + 1), p = spec.prs, out = [];
  const months = p.months || [0, 11];
  const lastDay = p.year === 2026 ? Date.UTC(2026, 10, 26) : Date.UTC(p.year, 11, 31);
  const fixedTypes = p.typeCounts && p.typeCounts.flatMap(([t, k]) => Array(k).fill(t));
  if (fixedTypes && fixedTypes.length !== p.n) throw new Error(`${spec.id}: typeCounts sum to ${fixedTypes.length}, not n = ${p.n}`);
  for (let i = 0; i < p.n; i++) {
    const [repo, , isPrivate] = r.weighted(p.repos.map((x) => [x, x[1]]));
    // A day in the allowed months, kept to weekends or weekdays as the spec says.
    let day;
    for (let k = 0; k < 50; k++) {
      day = Date.UTC(p.year, r.int(months[0], months[1]), r.int(1, 28));
      if (day > lastDay) continue;
      const wd = new Date(day).getUTCDay(), we = wd === 0 || wd === 6;
      if (p.weekend === "only" ? we : p.weekend === "never" ? !we : r.chance(we ? (p.weekend ?? 0.12) * 2.5 : 1)) break;
    }
    const hour = r.weighted(p.hours || [[10, 3], [11, 4], [14, 5], [15, 4], [16, 3], [17, 2], [21, 1]]);
    const created = day + hour * H + r.int(0, 59) * 60e3 - (p.utcOffset || 0) * H;
    // typeCounts pins each type's count exactly. The weighted draw still runs, so every later draw is unchanged.
    const drawn = r.weighted(p.types || [["feat", 4], ["fix", 4], ["refactor", 2], ["chore", 1], ["docs", 1], ["test", 1]]);
    const type = fixedTypes ? fixedTypes[i] : drawn;
    const title = r.pick(TITLES[type]).replace("{x}", r.pick(NOUNS)).replace("{s}", r.pick(SCOPES));
    const merged = r.chance(p.mergeRate ?? 0.9), closed = !merged && r.chance(p.closeRate ?? 0.7);
    const [lo, hi] = p.mergeHours || [0.3, 60];
    const mh = Math.exp(Math.log(lo) + r.next() * (Math.log(hi) - Math.log(lo)));
    const sig = r.weighted(p.signed || [[null, 1]]);
    const s = sig ? SIG[sig](r) : {};
    const style = r.weighted(p.style || [["terse", 1]]);
    const add = r.int(...(p.size || [5, 400])), del = Math.floor(add * r.next() * (p.delRatio ?? 0.6));
    const reviewers = r.chance(p.reviewRate ?? 0.6) ? Array.from({ length: r.int(1, 2) }, () => r.pick(p.reviewers || REVIEWERS)) : [];
    const bots = (p.bots || []).flatMap(([login, rate]) => (r.chance(rate) ? Array.from({ length: r.int(1, 3) }, () => login) : []));
    const humans = r.chance(p.commentRate ?? 0.3) ? Array.from({ length: r.int(1, 4) }, () => r.pick(p.reviewers || REVIEWERS)) : [];
    const user = { user: { login: viewer.login } };
    out.push({
      number: i + 1, title, body: body(r, style, p.template) + (s.body || ""), url: `https://github.com/${repo}/pull/${i + 1}`,
      createdAt: iso(created), mergedAt: merged ? iso(created + mh * H) : null, closedAt: merged || closed ? iso(created + mh * H) : null,
      state: merged ? "MERGED" : closed ? "CLOSED" : "OPEN", additions: add, deletions: del, changedFiles: Math.max(1, Math.round(Math.sqrt(add + del) / 2)),
      headRefName: (s.branch || p.branchPrefix || `${viewer.login.split("-")[0]}/`) + title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30),
      repository: { nameWithOwner: repo, isPrivate: !!isPrivate },
      commits: { totalCount: 1, nodes: [{ commit: { message: `${title}${s.commit ? `\n\n${s.commit}` : ""}`, author: user, committer: s.committer ? { user: { login: s.committer } } : user } }] },
      comments: { totalCount: bots.length + humans.length, nodes: [...bots.map(app), ...humans.map(person)].map((author) => ({ author })) },
      reviews: { totalCount: reviewers.length, nodes: reviewers.map((login) => ({ author: person(login), state: "APPROVED" })) },
    });
  }
  // A pass of its own after every other draw, so adding apps to a scenario changes nothing else in it.
  for (const [login, rate] of p.apps || []) for (const pr of out) {
    if (!r.chance(rate)) continue;
    pr.reviews.nodes.push({ author: app(login), state: "COMMENTED" }); pr.reviews.totalCount++;
    pr.comments.nodes.push({ author: app(login) }); pr.comments.totalCount++;
  }
  for (const h of p.huge || []) Object.assign(out[h.at], { additions: h.additions, deletions: h.deletions, changedFiles: h.files, title: h.title, mergedAt: out[h.at].mergedAt || out[h.at].createdAt, state: "MERGED",
    ...(h.repo && { repository: { nameWithOwner: h.repo, isPrivate: false }, url: `https://github.com/${h.repo}/pull/${h.at + 1}` }),
    ...(h.fileGroups && { files: fileList(h.fileGroups), filesComplete: true }) });
  for (const x of p.exact || []) out.push(x(viewer));
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

// ---------- agent logs ----------

const ASKS = ["fix the failing test in {x}", "why is {x} slow", "add a retry to {x}", "rename {x} to something clearer", "write tests for {x}", "explain this {x} error",
  "make {x} work on mobile", "the {x} build is broken again", "can you clean up {x}", "check the {x} migration", "update the {x} docs", "look at the {x} logs"];

// One typed prompt with the scenario's habits sprinkled in.
function ask(r, v) {
  let s = r.pick(ASKS).replace("{x}", r.pick(NOUNS));
  if (r.chance(v.please ?? 0)) s = r.pick(["please ", "pls "]) + s;
  if (r.chance(v.bro ?? 0)) s = "bro " + s;
  if (r.chance(v.wtf ?? 0)) s = "wtf, " + s;
  if (r.chance(v.swears ?? 0)) s = s + r.pick([", this is fucking annoying", ", shit", ", damn"]);
  if (r.chance(v.thanks ?? 0)) s = s + r.pick([". thanks", ", thank you", " ty"]);
  return s;
}

const REPLIES = { absolutelyRight: "You're absolutely right, the retry was never awaited.", youreRight: "You're right, that check is backwards.", greatQuestion: "Great question. The cache is per process.", goodCatch: "Good catch, the index was off by one." };

// Sessions for one harness: a list of { id, cwd, start, prompts, replies, skills, subagents } in that harness's window.
function sessionsFor(r, a, ctx) {
  const out = [], from = Date.parse(a.from), to = a.to ? Math.min(Date.parse(a.to), ctx.until) : ctx.until;
  const anchors = ctx.anchors.filter((x) => x.t >= from && x.t <= to && r.chance(a.anchorShare ?? 0));
  const starts = [...anchors.map((t) => ({ t: t.t - r.int(1, 90) * 60e3, repo: t.repo, anchored: true })), ...Array.from({ length: a.sessions }, () => ({ t: from + r.next() * (to - from), repo: r.weighted(ctx.repoWeights) }))];
  starts.forEach((st, i) => {
    const hourOf = new Date(st.t).getUTCHours();
    const t0 = a.hours && !st.anchored ? st.t - hourOf * H + r.weighted(a.hours) * H : st.t;
    const s = { id: `${a.harness}-${i.toString(36)}-${r.int(1e5, 9e5)}`, cwd: ctx.folder(st.repo), branch: `feat/${r.pick(NOUNS).replace(/ /g, "-")}`, start: t0, prompts: [], replies: [], skills: [], subagents: [] };
    const np = r.int(1, a.prompts ?? 6);
    for (let k = 0; k < np; k++) {
      const t = t0 + k * r.int(2, 9) * 60e3;
      const rep = a.repeats && r.chance(a.repeatShare ?? 0.2) ? r.weighted(a.repeats) : null;
      s.prompts.push({ t, text: rep ?? ask(r, a.vocab || {}), images: r.chance(a.images ?? 0) ? 1 : 0 });
      s.replies.push({ t: t + 20e3, text: a.phrases ? r.weighted([...Object.entries(a.phrases).map(([k2, w]) => [REPLIES[k2], w]), ["Done. The tests pass.", a.plain ?? 20]]) : "Done. The tests pass." });
    }
    for (const [name, w, by] of a.skills || []) if (r.chance(w)) s.skills.push({ t: t0 + 90e3, name, by: by || "agent" });
    for (let k = 0; k < (r.chance(a.subagentRate ?? 0) ? r.int(1, a.subagentMax ?? 3) : 0); k++) s.subagents.push({ t: t0 + 120e3 + k * 1000, type: r.pick(["Explore", "general-purpose", "Plan"]) });
    s.end = t0 + np * 10 * 60e3;
    out.push(s);
  });
  return out.filter((s) => s.start >= from && s.start <= ctx.until);
}

const slug = (p) => p.replace(/[^A-Za-z0-9]/g, "-");

// One reply's token usage, or null for a harness whose scenario records none. a.tokens gives the average per reply
// as [cacheRead, input, cacheWrite, output]; each reply lands between half and one and a half times that. It draws
// from its own generator, so adding tokens to a scenario leaves the rest of its logs as they were.
function usageOf(tr, a) {
  if (!a.tokens) return null;
  const [cacheRead, input, cacheWrite, output] = a.tokens.map((n) => Math.round(n * (0.5 + tr.next())));
  return { cacheRead, input, cacheWrite, output };
}

function writeClaude(home, ss, a, tr) {
  const dir = join(home, ".claude"), hist = [], tFrom = Date.parse(a.transcriptsFrom || a.from);
  let tid = 0;
  for (const s of ss) {
    for (const p of s.prompts) hist.push({ display: p.text + (p.images ? " [Image #1]" : ""), timestamp: p.t, project: s.cwd, sessionId: s.id });
    for (const k of s.skills) if (k.by === "user") hist.push({ display: `/${k.name}`, timestamp: k.t, project: s.cwd, sessionId: s.id });
    if (s.start < tFrom) continue;
    const proj = join(dir, "projects", slug(s.cwd));
    const line = (type, t, message) => ({ type, timestamp: iso(t), sessionId: s.id, cwd: s.cwd, gitBranch: s.branch, message });
    const rows = [];
    s.prompts.forEach((p, i) => {
      rows.push(line("user", p.t, { role: "user", content: p.text }));
      const u = usageOf(tr, a);
      rows.push(line("assistant", s.replies[i].t, { role: "assistant", model: "claude-opus-5", ...(u ? { id: `msg_${tid + 1}`, usage: { input_tokens: u.input, output_tokens: u.output, cache_read_input_tokens: u.cacheRead, cache_creation_input_tokens: u.cacheWrite } } : {}),
        content: [{ type: "text", text: s.replies[i].text }, { type: "tool_use", id: `toolu_${++tid}`, name: "Bash", input: { command: "npm test" } }] }));
    });
    for (const k of s.skills) if (k.by === "agent") rows.push(line("assistant", k.t, { role: "assistant", model: "claude-opus-5", content: [{ type: "tool_use", id: `toolu_${++tid}`, name: "Skill", input: { skill: k.name } }] }));
    // a.touched names a folder inside the session's repo that an Edit and a cd reach, so its path is in the logs.
    if (a.touched) rows.push(line("assistant", s.start + 110e3, { role: "assistant", model: "claude-opus-5", content: [
      { type: "tool_use", id: `toolu_${++tid}`, name: "Edit", input: { file_path: `${s.cwd}/${a.touched}/src/a.ts`, old_string: "a", new_string: "b" } },
      { type: "tool_use", id: `toolu_${++tid}`, name: "Bash", input: { command: `cd ${a.touched} && git push` } }] }));
    for (const m of a.mcp || []) rows.push(line("assistant", s.start + 100e3, { role: "assistant", model: "claude-opus-5", content: [{ type: "tool_use", id: `toolu_${++tid}`, name: m, input: {} }] }));
    writeJsonl(join(proj, `${s.id}.jsonl`), rows);
    s.subagents.forEach((g, i) => {
      const use = `toolu_${++tid}`, f = join(proj, s.id, "subagents", `agent-${s.id}-${i}`);
      writeJsonl(`${f}.jsonl`, [line("assistant", g.t, { role: "assistant", model: "claude-opus-5", content: [{ type: "tool_use", id: `toolu_${++tid}`, name: "Read", input: { file_path: `${s.cwd}/src/index.ts` } }] })]);
      writeJson(`${f}.meta.json`, { agentType: g.type, toolUseId: use });
    });
  }
  hist.sort((x, y) => x.timestamp - y.timestamp);
  writeJsonl(join(dir, "history.jsonl"), hist);
}

function writeCodex(home, ss, a, tr) {
  const dir = join(home, ".codex");
  for (const s of ss) {
    const d = new Date(s.start), folder = join(dir, "sessions", String(d.getUTCFullYear()), String(d.getUTCMonth() + 1).padStart(2, "0"), String(d.getUTCDate()).padStart(2, "0"));
    const at = (t, type, payload) => ({ timestamp: iso(t), type, payload });
    const rows = [at(s.start, "session_meta", { id: s.id, timestamp: iso(s.start), cwd: s.cwd, originator: "codex-tui", source: "cli", git: { branch: s.branch } }), at(s.start, "turn_context", { model: "gpt-5.5" })];
    // Codex logs a thread's running totals. With a.totalOnly the split is left out, as in its SQLite store.
    const sum = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, total_tokens: 0 };
    s.prompts.forEach((p, i) => {
      rows.push(at(p.t, "event_msg", { type: "user_message", message: p.text, images: p.images ? ["data:image/png;base64,AAAA"] : [] }));
      rows.push(at(s.replies[i].t, "response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: s.replies[i].text }] }));
      rows.push(at(s.replies[i].t, "response_item", { type: "function_call", name: "exec_command", arguments: '{"cmd":"npm test"}' }));
      const u = usageOf(tr, a);
      if (!u) return;
      sum.input_tokens += u.input + u.cacheWrite + u.cacheRead; sum.cached_input_tokens += u.cacheRead; sum.output_tokens += u.output; sum.total_tokens = sum.input_tokens + sum.output_tokens;
      rows.push(at(s.replies[i].t, "event_msg", { type: "token_count", info: { total_token_usage: a.totalOnly ? { total_tokens: sum.total_tokens } : { ...sum } } }));
    });
    for (const k of s.skills) rows.push(at(k.t, "response_item", { type: "function_call", name: "exec_command", arguments: JSON.stringify({ cmd: `sed -n 1,80p ${home}/.codex/skills/${k.name}/SKILL.md` }) }));
    writeJsonl(join(folder, `rollout-${iso(s.start).replace(/[:.]/g, "-")}-${s.id}.jsonl`), rows);
    s.subagents.forEach((g, i) => {
      const id = `${s.id}-sub${i}`;
      writeJsonl(join(folder, `rollout-${iso(g.t).replace(/[:.]/g, "-")}-${id}.jsonl`), [
        at(g.t, "session_meta", { id, timestamp: iso(g.t), cwd: s.cwd, source: { subagent: { thread_spawn: { parent_thread_id: s.id, agent_role: "worker" } } } }),
        at(g.t + 1000, "response_item", { type: "function_call", name: "exec_command", arguments: "{}" }),
      ]);
    });
  }
}

function writeOpenCode(home, ss, a, tr) {
  const st = join(home, ".local", "share", "opencode", "storage");
  let n = 0;
  const id = (p) => `${p}_${(++n).toString(36).padStart(6, "0")}`;
  for (const s of ss) {
    const sid = s.id.replace(/[^\w-]/g, "_");
    writeJson(join(st, "session", "proj", `${sid}.json`), { id: sid, projectID: "proj", directory: s.cwd, time: { created: s.start, updated: s.end } });
    s.prompts.forEach((p, i) => {
      const u = id("msg"), as = id("msg"), used = usageOf(tr, a);
      writeJson(join(st, "message", sid, `${u}.json`), { id: u, sessionID: sid, role: "user", time: { created: p.t } });
      writeJson(join(st, "part", u, `${id("prt")}.json`), { type: "text", text: p.text });
      if (p.images) writeJson(join(st, "part", u, `${id("prt")}.json`), { type: "file", mime: "image/png", url: "file:///tmp/s.png" });
      writeJson(join(st, "message", sid, `${as}.json`), { id: as, sessionID: sid, role: "assistant", modelID: "claude-sonnet-5", time: { created: s.replies[i].t },
        ...(used ? { tokens: { input: used.input, output: used.output, reasoning: 0, cache: { read: used.cacheRead, write: used.cacheWrite } } } : {}) });
      writeJson(join(st, "part", as, `${id("prt")}.json`), { type: "text", text: s.replies[i].text });
      writeJson(join(st, "part", as, `${id("prt")}.json`), { type: "tool", tool: "bash", state: { status: "completed", input: { command: "ls" }, time: { start: s.replies[i].t } } });
      for (const m of i === 0 ? a.mcp || [] : []) writeJson(join(st, "part", as, `${id("prt")}.json`), { type: "tool", tool: m, state: { status: "completed", input: {}, time: { start: s.replies[i].t } } });
      if (i === 0) {
        for (const k of s.skills) writeJson(join(st, "part", as, `${id("prt")}.json`), { type: "tool", tool: "skill", state: { status: "completed", input: { name: k.name }, time: { start: k.t } } });
        for (const g of s.subagents) writeJson(join(st, "part", as, `${id("prt")}.json`), { type: "tool", tool: "task", state: { status: "completed", input: { subagent_type: "general", prompt: "look around" }, time: { start: g.t } } });
      }
    });
  }
}

function writePi(home, ss, a, tr) {
  const dir = join(home, ".pi", "agent", "sessions");
  let n = 0;
  const eid = () => (++n).toString(16).padStart(8, "0");
  for (const s of ss) {
    const msg = (t, message) => ({ type: "message", id: eid(), parentId: null, timestamp: iso(t), message: { timestamp: t, ...message } });
    const rows = [{ type: "session", version: 3, id: s.id, timestamp: iso(s.start), cwd: s.cwd }];
    s.prompts.forEach((p, i) => {
      const k = s.skills.find((x) => x.by === "user" && i === 0);
      const text = k ? `<skill name="${k.name}" location="${home}/.pi/agent/skills/${k.name}/SKILL.md">\nbody\n</skill>\n\n${p.text}` : p.text;
      rows.push(msg(p.t, { role: "user", content: p.images ? [{ type: "text", text }, { type: "image", data: "AAAA", mimeType: "image/png" }] : text }));
      const content = [{ type: "text", text: s.replies[i].text }, { type: "toolCall", id: `c${eid()}`, name: "bash", arguments: { command: "npm test" } }];
      if (i === 0) for (const x of s.skills.filter((x) => x.by === "agent")) content.push({ type: "toolCall", id: `c${eid()}`, name: "read", arguments: { path: `${home}/.pi/agent/skills/${x.name}/SKILL.md` } });
      const u = usageOf(tr, a);
      rows.push(msg(s.replies[i].t, { role: "assistant", content, provider: "anthropic", model: "claude-opus-5", ...(u ? { usage: { ...u, totalTokens: u.input + u.output + u.cacheRead + u.cacheWrite } } : {}) }));
    });
    writeJsonl(join(dir, `--${slug(s.cwd)}--`, `${iso(s.start).replace(/[:.]/g, "-")}_${s.id}.jsonl`), rows);
  }
}

function writeAmp(home, ss) {
  const data = join(home, ".local", "share", "amp"), logs = join(home, ".cache", "amp", "logs", "threads");
  writeJsonl(join(data, "history.jsonl"), ss.flatMap((s) => s.prompts.map((p) => ({ text: p.text, cwd: s.cwd }))));
  for (const s of ss) {
    const tid = `T-${s.id.replace(/[^\w-]/g, "")}`;
    writeJsonl(join(logs, `${tid}.log`), [
      { "@timestamp": iso(s.start), level: "info", message: "state change", threadId: tid },
      { "@timestamp": iso(s.start + 5000), level: "info", message: "git", threadId: tid, data: { type: "git", repositoryRoot: s.cwd } },
      { "@timestamp": iso(s.end), level: "info", message: "idle", threadId: tid },
    ]);
  }
}

const WRITERS = { claude: writeClaude, codex: writeCodex, opencode: writeOpenCode, pi: writePi, amp: writeAmp };

// Skill folders, so the publisher lookup finds packs (by their marker skills) and the user's own skills.
function writeSkillDirs(home, dirs) {
  for (const [root, names] of Object.entries(dirs || {})) for (const n of names) {
    mkdirSync(join(home, root, n), { recursive: true });
    writeFileSync(join(home, root, n, "SKILL.md"), `---\nname: ${n}\n---\n`);
  }
}

// Every repo folder a log names is a real git repo whose origin is the GitHub repo, as on a real machine.
function writeRepos(home, repos) {
  for (const name of repos) {
    const dir = join(home, "code", name.split("/")[1]);
    mkdirSync(dir, { recursive: true });
    execFileSync("git", ["init", "-q", dir], { timeout: 10000 });
    execFileSync("git", ["-C", dir, "remote", "add", "origin", `https://github.com/${name}.git`], { timeout: 10000 });
  }
}

export function makeHome(home, spec, prs) {
  const r = rng(spec.seed * 13 + 5), until = spec.until ?? Date.parse("2026-11-26T22:00:00Z");
  const repos = spec.prs.repos.map((x) => x[0]);
  writeRepos(home, repos);
  writeSkillDirs(home, spec.skillDirs);
  const ctx = {
    until, folder: (repo) => join(home, "code", repo.split("/")[1]),
    repoWeights: spec.prs.repos.map((x) => [x[0], x[1]]),
    // PRs not signed by an agent are the ones a session before them can explain, so sessions anchor to those.
    anchors: prs.filter((p) => !/codex\/|Claude Code|Amp-Thread|opencode-agent/.test(p.headRefName + p.body + JSON.stringify(p.commits))).map((p) => ({ t: Date.parse(p.createdAt), repo: p.repository.nameWithOwner })),
  };
  (spec.agents || []).forEach((a, i) => WRITERS[a.harness](home, sessionsFor(r, a, ctx), a, rng(spec.seed * 31 + i)));
}

// ---------- avatar ----------

// A 5x5 mirrored identicon as a PNG data URI, so made-up users get a face without any network call.
export function identicon(key, size = 200) {
  let h = 2166136261;
  for (const c of key) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  const hues = [[255, 91, 31], [39, 71, 255], [255, 155, 194], [124, 224, 163], [255, 216, 77], [17, 20, 42]];
  const fg = hues[h % hues.length], bg = [242, 236, 221], cell = size / 5;
  const on = (x, y) => (h >>> ((y * 3 + Math.min(x, 4 - x)) % 31)) & 1;
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const c = on(Math.floor(x / cell), Math.floor(y / cell)) ? fg : bg, o = y * (size * 3 + 1) + 1 + x * 3;
      raw[o] = c[0]; raw[o + 1] = c[1]; raw[o + 2] = c[2];
    }
  }
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4), t = Buffer.from(type), c = Buffer.alloc(4); len.writeUInt32BE(data.length); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString("base64")}`;
}
