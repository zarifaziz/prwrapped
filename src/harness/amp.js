// Amp keeps threads on its servers, so locally there is only a prompt history without dates,
// per-thread client logs (when a thread was open), and threads saved by older builds.
// Never read secrets.json, never call the amp CLI or the network.
import { existsSync, readFileSync } from "node:fs";
import { join, basename } from "node:path";
import { newResult, finish, cover, window, within, overlaps, toMs, parse, lines, toolName, eachFile, safeFile, listFiles } from "./common.js";

export const id = "amp";
export const name = "Amp";

export const signatures = [
  { where: "text", re: /^Amp-Thread-ID: https:\/\/ampcode\.com\/threads\/T-[0-9a-f-]+\s*$/im },
  { where: "text", re: /^Co-authored-by: Amp <amp@ampcode\.com>\s*$/im },
];

const dataOf = ({ home, env = {} }) => join(env.XDG_DATA_HOME || join(home, ".local", "share"), "amp");
const cacheOf = ({ home, env = {} }) => join(env.XDG_CACHE_HOME || join(home, ".cache"), "amp");
const threadFiles = (dir, ext, home, r) => listFiles(dir, ext, 0, home, r).filter((f) => /^T-[\w-]+$/.test(basename(f, ext)));

export function detect(opts) {
  return existsSync(join(dataOf(opts), "history.jsonl")) || existsSync(join(dataOf(opts), "threads")) || existsSync(join(cacheOf(opts), "logs", "threads"));
}

export async function read(opts) {
  const w = window(opts), r = newResult(id, name), seen = new Set();
  const history = join(dataOf(opts), "history.jsonl");
  let undated = null;
  if (existsSync(history) && safeFile(history, opts.home)) {
    await eachFile(r, [history], async (f) => {
      let n = 0;
      for await (const line of lines(f)) if (typeof parse(line)?.text === "string") n++;
      undated = n;
    });
  }
  await eachFile(r, threadFiles(join(dataOf(opts), "threads"), ".json", opts.home, r), (f) => legacyThread(f, w, r, seen));
  await eachFile(r, threadFiles(join(cacheOf(opts), "logs", "threads"), ".log", opts.home, r), (f) => threadLog(f, w, r, seen));
  r.notes.push(
    undated !== null ? `Amp's local history holds ${undated} prompts, all time and undated, so they are not in the dated stats.`
      : !existsSync(history) ? "Amp has no local prompt history on this machine."
      : safeFile(history, opts.home) ? "Amp's local prompt history could not be read, so its undated prompts are not counted."
      : "Amp's local prompt history is in your home folder itself or a protected folder, so it was not read.",
    "Amp threads live on Amp's servers since March 2026; sessions come from local client logs and only show when a thread was open.",
    "Threads saved by older Amp builds are read for id, times, prompts and tool names only; that format is not documented.",
    "Amp keeps token usage on its servers, so no tokens are counted for it.",
  );
  return finish(r);
}

// Older builds saved threads as T-<id>.json. The format is unverified, so each field is used only if it has the expected type.
function legacyThread(file, w, r, seen) {
  const x = parse(readFileSync(file, "utf8"));
  const sid = typeof x?.id === "string" ? x.id : basename(file, ".json");
  const created = toMs(x?.created);
  const s = { id: sid, cwd: null, branch: null, start: created, end: created, parentId: null, model: null };
  for (const m of Array.isArray(x?.messages) ? x.messages : []) {
    if (typeof m !== "object" || !m) continue;
    const t = toMs(m?.meta?.sentAt) ?? created;
    if (t === null) continue;
    if (s.start === null || t < s.start) s.start = t;
    if (s.end === null || t > s.end) s.end = t;
    if (!within(t, w)) continue;
    const blocks = Array.isArray(m.content) ? m.content : [];
    if (m.role === "user") {
      const text = blocks.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
      if (text.trim()) { cover(r, "prompts", t); r.prompts.push({ t, sessionId: sid, cwd: null, text, images: blocks.filter((b) => b?.type === "image").length }); }
    }
    if (m.role !== "assistant") continue;
    for (const b of blocks) if (b?.type === "tool_use" && typeof b.name === "string") { cover(r, "tools", t); r.toolCalls.push({ t, sessionId: sid, name: toolName(b.name) }); }
  }
  if (!overlaps(s, w)) return;
  seen.add(sid);
  r.sessions.push(s);
}

// Client logs: one JSON object per line with threadId and @timestamp. Only times and the repository root are used.
async function threadLog(file, w, r, seen) {
  const sid = basename(file, ".log");
  if (seen.has(sid)) return;
  const s = { id: sid, cwd: null, branch: null, start: null, end: null, parentId: null, model: null };
  for await (const line of lines(file)) {
    // Always an ISO string here; a number would read as a 1970 epoch time.
    const e = parse(line), t = typeof e?.["@timestamp"] === "string" ? toMs(e["@timestamp"]) : null;
    if (t === null || (e.threadId && e.threadId !== sid)) continue;
    if (s.start === null || t < s.start) s.start = t;
    if (s.end === null || t > s.end) s.end = t;
    if (typeof e.data?.repositoryRoot === "string") s.cwd ||= e.data.repositoryRoot;
  }
  if (overlaps(s, w)) r.sessions.push(s);
}
