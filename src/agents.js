// Turns what the harness adapters read into the few aggregates the slides print. Prompt text, sessions, folders,
// skill paths and tool names stay here: the page gets counts, dates, names that passed safeName(), at most three
// short vetted messages, and the token slide's set comparison line.
import { readAll } from "./harness/index.js";
import { TOKEN_FIELDS } from "./harness/common.js";
import { analogy } from "./tokens.js";
import { publisherOf, onDisk, shownName, PACKS } from "./publishers.js";
import { localDate, sincePhrase, yearStart } from "./stats.js";
import { PRESENCE_WINDOW_MS } from "./presence.js";

// Counted in the user's own prompts. Display text is what the story shows.
export const PROMPT_WORDS = [
  { key: "bro", re: /\bbro\b/gi },
  { key: "wtf", re: /\bwtf\b/gi },
  { key: "please", re: /\b(please|pls|plz)\b/gi },
  { key: "thanks", re: /\b(thanks|thank you|thx|ty)\b/gi },
  { key: "swears", re: /\b(fuck\w*|shit\w*|damn)\b/gi },
  { key: "continue", re: /^(continue|keep going|go on|go)\s*[.!]*$/gi },
];

// The agent tic shown on the prompts slide, as it is printed. "You're absolutely right" wins whenever it was said.
export const PHRASE_TEXT = { absolutelyRight: "You're absolutely right!", youreRight: "You're right.", greatQuestion: "Great question!", goodCatch: "Good catch!" };

export function readWindow(year, timeZone) {
  // The presence rule looks back from each PR, so the logs are read from that long before 1 Jan.
  return { since: yearStart(year, timeZone) - PRESENCE_WINDOW_MS, until: yearStart(year + 1, timeZone) - 1, tokensSince: yearStart(year, timeZone) };
}

const count = (text, re) => { re.lastIndex = 0; return (text.match(re) || []).length; };
const inc = (map, k, n = 1) => map.set(k, (map.get(k) || 0) + n);

// A message is printed only when nothing in it could be private: a secret or token, an email, a URL, a path, an id.
// Only letters, spaces, apostrophes and , . ! ? may appear, so no password, PIN, IP address or "key: value" is shown.
const ALLOWED = /^[\p{L}\p{M} '’,.!?]+$/u;
const UNSAFE = [/\b(sk|pk|rk)-[\w-]{6,}|\bgh[pousr]_\w{6,}|github_pat_|\bxox[abprs]-|\bAKIA[0-9A-Z]{8,}/i, /[A-Za-z0-9_+=-]{20,}/, /(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{12,}/, /\S@\S/, /:\/\/|\bwww\.|\b[\w-]+\.(com|net|org|io|dev|ai|app|co|sh|me|xyz)\b/i, /[\\/~]/, /\d{7,}/, /\[image/i];
export const safeMessage = (s) => s.length > 0 && s.length <= 40 && ALLOWED.test(s) && !UNSAFE.some((re) => re.test(s));

// A message the slide already shows as a word bubble ("thanks", "pls") would sit beside it twice, and the slide
// masks swears that a message would print spelled out. Both checks run only on text safeMessage() passed.
const bare = (w) => new RegExp(`^(?:${w.re.source})$`, "i");
const ONLY_A_WORD = PROMPT_WORDS.filter((w) => ["please", "thanks", "wtf", "bro"].includes(w.key)).map(bare);
const SWEAR = new RegExp(PROMPT_WORDS.find((w) => w.key === "swears").re.source, "i");

// Typed text normalised so "Yes", "yes." and " yes" are one message, and a run of whitespace (tabs, line breaks) counts as one space.
// Shell (!) and memory (#) input never counts.
// Up to three, most sent first: the first needs 2 sends, the others 5, because a prompt resent after an interrupt
// or a crash is sent twice and is often specific.
export function topRepeats(texts) {
  const repeats = new Map();
  for (const text of texts) {
    if (/^\s*[!#]/.test(text)) continue;
    // Trailing punctuation is cut by a loop: /[ .!?,]+$/ backtracks quadratically on a long run of dots.
    let norm = text.trim().toLowerCase().replace(/\s+/g, " "), end = norm.length;
    while (end > 0 && " .!?,".includes(norm[end - 1])) end--;
    norm = norm.slice(0, end);
    if (safeMessage(norm) && !ONLY_A_WORD.some((re) => re.test(norm)) && !SWEAR.test(norm)) inc(repeats, norm);
  }
  const ranked = [...repeats].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([text, count]) => ({ text, count }));
  return ranked.filter((m, i) => m.count >= (i ? 5 : 2)).slice(0, 3);
}

// Rows that show the same name for the same publisher become one, most used first.
function mergeRows(rows) {
  const out = new Map();
  for (const r of rows) {
    const key = `${r.name}\0${r.publisher.id}`, had = out.get(key);
    if (had) had.uses += r.uses; else out.set(key, { ...r });
  }
  return [...out.values()].sort((a, b) => b.uses - a.uses || (a.name < b.name ? -1 : 1));
}

// Skill uses = times an agent invoked the skill, plus times you typed it as /name. A typed /name counts only when
// the agents invoked that skill or a skill folder or command file of that name exists, which leaves out typos,
// deleted commands and an agent's own built-in commands.
export function buildSkillBoard(skillCalls, typed, { login, folders, home }) {
  const uses = new Map(skillCalls);
  for (const [k, n] of typed) if (uses.get(k) || onDisk(k, { folders, home })) inc(uses, k, n);
  return mergeRows([...uses].filter(([name]) => shownName(name)).map(([name, n]) => ({ name: shownName(name), uses: n, publisher: publisherOf(name, { login, folders, home }) })));
}

export function summariseSkills(all) {
  const pubs = new Map();
  for (const s of all) {
    const p = pubs.get(s.publisher.id) || { ...s.publisher, skills: 0, uses: 0 };
    p.skills++; p.uses += s.uses;
    pubs.set(s.publisher.id, p);
  }
  return { top: all.slice(0, 7), publishers: [...pubs.values()].sort((a, b) => b.uses - a.uses).slice(0, 4) };
}

// results: readAll() output. Everything is cut to the story year in the user's time zone, so a count and the "since"
// phrase printed with it always come from the same days. isPublic(repoId) is async and never throws.
export async function summariseAgents(results, { year, timeZone = "UTC", login = "", home, isPublic = async () => false }) {
  const inYear = (t) => typeof t === "number" && localDate(t, timeZone).slice(0, 4) === String(year);
  const day = (t) => localDate(t, timeZone);
  const since = (times) => { const ts = times.filter((t) => typeof t === "number"); return ts.length ? sincePhrase(day(Math.min(...ts)), year) : null; };
  const hs = results.map((r) => ({
    r, name: r.name,
    prompts: r.prompts.filter((p) => inYear(p.t)),
    sessions: r.sessions.filter((s) => inYear(s.start) || inYear(s.end)),
    subagents: r.subagents.filter((s) => inYear(s.t)),
    skills: r.skills.filter((s) => inYear(s.t)),
    commands: r.commands.filter((c) => inYear(c.t)),
  })).filter((h) => h.prompts.length || h.sessions.length);
  hs.sort((a, b) => b.prompts.length - a.prompts.length || b.sessions.length - a.sessions.length);
  if (!hs.length) return null;
  const main = hs[0];

  const typed = hs.filter((h) => h.prompts.length), all = typed.flatMap((h) => h.prompts);
  // Trimmed, so the anchored "continue" pattern needs no \s* at either end, which backtracks quadratically.
  const trimmed = all.map((p) => p.text.trim());
  const words = Object.fromEntries(PROMPT_WORDS.map((w) => [w.key, trimmed.reduce((n, t) => n + count(t, w.re), 0)]));
  const prompts = all.length ? {
    total: all.length, images: all.reduce((n, p) => n + p.images, 0), words, topRepeats: topRepeats(all.map((p) => p.text)),
    by: typed.map((h) => h.name), since: since(typed.map((h) => h.r.coverage.promptsSince ?? Math.min(...h.prompts.map((p) => p.t)))),
  } : null;

  // The phrase table counts assistant text over the whole read, so it is the main harness's own, dated by its tools.
  const ph = main.r.phrases, key = ph.absolutelyRight ? "absolutelyRight" : Object.keys(PHRASE_TEXT).sort((a, b) => ph[b] - ph[a])[0];
  const phrase = ph[key] ? { text: PHRASE_TEXT[key], n: ph[key], by: main.name, since: since([main.r.coverage.toolsSince]) } : null;

  const spawning = hs.filter((h) => h.subagents.length);
  const subagents = spawning.length ? { n: spawning.reduce((n, h) => n + h.subagents.length, 0), by: spawning.map((h) => h.name), since: since(spawning.map((h) => h.r.coverage.toolsSince)) } : null;

  // Typed /names are cut to the days that harness's skill calls cover, so both halves of a skill's count span the same
  // days. A harness with no dated tool calls keeps all of its typed names.
  const calls = new Map(), typedNames = new Map(), skillHs = [];
  for (const h of hs) {
    const cut = h.r.coverage.toolsSince ?? -Infinity;
    const cmds = h.commands.filter((c) => c.t >= cut);
    for (const s of h.skills) inc(calls, s.name);
    for (const c of cmds) inc(typedNames, c.name);
    if (h.skills.length || cmds.length) skillHs.push(h);
  }
  const folders = [...new Set(hs.flatMap((h) => [...h.sessions.map((s) => s.cwd), ...h.prompts.map((p) => p.cwd)]).filter((f) => typeof f === "string"))];
  let board = buildSkillBoard(calls, typedNames, { login, folders, home });
  // Only public repos are credited by name. A skill from a private repo (often a company's) shows as yours,
  // so no private org or repo name ever reaches a share card.
  for (const s of board) {
    const p = s.publisher;
    if (!p.mine && p.id.includes("/") && !PACKS.some((k) => k.id === p.id) && !(await isPublic(p.id))) s.publisher = { id: "you", owner: login, mine: true };
  }
  board = mergeRows(board);
  const skills = board.length ? { ...summariseSkills(board), by: skillHs.map((h) => h.name), since: since(skillHs.map((h) => h.r.coverage.toolsSince ?? h.r.coverage.promptsSince)) } : null;

  // Token rows are one per session, dated by the first reply that was counted. Only harnesses that record usage
  // have rows, so the total is named after those alone and dated from their first row. Harnesses keep different
  // amounts of history, so each one's own start day goes along for the slide to print when they differ.
  const spenders = hs.map((h) => ({ name: h.name, rows: h.r.tokens.filter((x) => inYear(x.t)) })).filter((x) => x.rows.length)
    .map((x) => ({ ...x, from: x.rows.reduce((t, row) => Math.min(t, row.t), Infinity) }));
  const counts = Object.fromEntries(TOKEN_FIELDS.map((f) => [f, spenders.reduce((n, x) => n + x.rows.reduce((m, row) => m + row[f], 0), 0)]));
  const total = TOKEN_FIELDS.reduce((n, f) => n + counts[f], 0);
  const tokens = total ? {
    total, ...counts, by: spenders.map((x) => x.name), since: since(spenders.map((x) => x.from)),
    starts: spenders.map((x) => ({ name: x.name, since: since([x.from]) })), ...analogy(total),
  } : null;

  return {
    main: main.name, used: hs.map((h) => h.name),
    sessions: hs.reduce((n, h) => n + h.sessions.filter((s) => !s.parentId).length, 0),
    prompts, phrase, subagents, skills, tokens,
  };
}

// When and where an agent was working: every typed prompt and every session start that has a folder.
export function agentEvents(results) {
  return results.flatMap((r) => [
    ...r.prompts.map((p) => ({ folder: p.cwd, t: p.t })),
    ...r.sessions.map((s) => ({ folder: s.cwd, t: s.start })),
  ]).filter((e) => typeof e.folder === "string" && typeof e.t === "number");
}

export async function readAgents({ home, env, year, timeZone, login, isPublic }) {
  const results = await readAll({ home, env, ...readWindow(year, timeZone) });
  return { local: await summariseAgents(results, { year, timeZone, login, home, isPublic }), events: agentEvents(results), touched: results.flatMap((r) => r.touched) };
}
