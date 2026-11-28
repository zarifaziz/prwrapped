// Runs every harness adapter found on this machine and combines what they read.
import * as claude from "./claude.js";
import * as codex from "./codex.js";
import * as opencode from "./opencode.js";
import * as pi from "./pi.js";
import * as amp from "./amp.js";
import { newResult } from "./common.js";

export const ADAPTERS = [claude, codex, opencode, pi, amp];

// One table for PR attribution: where is "text" (PR body or commit message), "branch" or "committer".
export const SIGNATURES = ADAPTERS.flatMap((a) => a.signatures.map((s) => ({ harness: a.id, name: a.name, ...s })));

// opts: { home, env, since, until }. A failing adapter becomes an empty result with a note; the error text is
// left out because it could quote a log line.
export async function readAll(opts, adapters = ADAPTERS) {
  const out = [];
  for (const a of adapters) {
    try {
      if (!a.detect(opts)) continue;
      out.push(await a.read(opts));
    } catch (e) {
      const r = newResult(a.id, a.name);
      r.notes.push(`${a.name} logs could not be read (${e?.code || e?.name || "error"}).`);
      out.push(r);
    }
  }
  return out;
}

const LISTS = ["sessions", "prompts", "toolCalls", "skills", "commands", "subagents", "tokens"];

// Harnesses ranked by typed prompts (then sessions), so the story can name the main agent and list the others.
export function merge(results) {
  const ranked = [...results].sort((a, b) => b.prompts.length - a.prompts.length || b.sessions.length - a.sessions.length);
  const merged = {
    harnesses: ranked.map((r) => ({ harness: r.harness, name: r.name, prompts: r.prompts.length, sessions: r.sessions.length, coverage: r.coverage, notes: r.notes })),
    main: ranked.find((r) => r.prompts.length || r.sessions.length)?.harness ?? null,
    phrases: {},
  };
  for (const k of LISTS) merged[k] = ranked.flatMap((r) => r[k].map((x) => ({ harness: r.harness, ...x })));
  for (const k of LISTS) if (k !== "sessions") merged[k].sort((a, b) => a.t - b.t);
  merged.sessions.sort((a, b) => a.start - b.start);
  for (const r of ranked) for (const [k, n] of Object.entries(r.phrases)) merged.phrases[k] = (merged.phrases[k] || 0) + n;
  return merged;
}
