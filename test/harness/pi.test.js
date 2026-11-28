import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync } from "node:fs";
import * as pi from "../../src/harness/pi.js";
import { T, tmpHome, result, session, prompt, tool, skill, tokens, coverage, writeJsonl, CANT_LOCK } from "./fixtures/helpers.js";
import { makePiHome, makeHostilePiHome, APP, SKILL_PATH } from "./fixtures/pi.js";

const YEAR = { since: T("2026-01-01T00:00:00Z"), until: T("2026-12-31T23:59:59Z") };
const NOTES = [
  "Pi does not record git branches, subagents or commit signatures, and never deletes sessions.",
  "Prompt templates and built-in slash commands expand before they are saved, so commands are not recoverable.",
];

const expected = (extraNotes = []) => result("pi", "Pi", {
  coverage: coverage("2026-07-01T09:00:10Z", "2026-07-03T09:00:10Z", "2026-07-01T09:00:50Z", "2026-07-02T09:00:10Z"),
  sessions: [
    session("s-main", { cwd: APP, start: T("2026-07-01T09:00:00Z"), end: T("2026-07-01T09:00:53Z"), model: "claude-opus-5" }),
    session("s-fork", { cwd: APP, start: T("2026-07-02T09:00:00Z"), end: T("2026-07-02T09:00:10Z"), parentId: "s-main", model: "claude-opus-5" }),
    session("s-flat", { cwd: "/home/dev/other", start: T("2026-07-03T09:00:00Z"), end: T("2026-07-03T09:00:10Z") }),
  ],
  prompts: [
    prompt("2026-07-01T09:00:10Z", "s-main", APP, "write the parser"),
    prompt("2026-07-01T09:00:20Z", "s-main", APP, "match this design", 1),
    prompt("2026-07-01T09:00:30Z", "s-main", APP, "for the tokenizer"),
    prompt("2026-07-01T09:00:40Z", "s-main", APP, "why does this fail"),
    prompt("2026-07-02T09:00:10Z", "s-fork", APP, "try a different approach"),
    prompt("2026-07-03T09:00:10Z", "s-flat", "/home/dev/other", "hello from a custom dir"),
  ],
  toolCalls: [tool("2026-07-01T09:00:50Z", "s-main", "read"), tool("2026-07-01T09:00:50Z", "s-main", "shell")],
  skills: [
    skill("2026-07-01T09:00:30Z", "tdd", "user", SKILL_PATH),
    skill("2026-07-01T09:00:45Z", "review", "user", "/s/review/SKILL.md"),
    skill("2026-07-01T09:00:50Z", "lint", "agent", "/home/dev/.pi/agent/skills/lint/SKILL.md"),
  ],
  // The reply the fork copied from s-main counts once, in s-main.
  tokens: [
    tokens("2026-07-01T09:00:50Z", "s-main", { input: 30, output: 12, cacheRead: 400, cacheWrite: 40 }),
    tokens("2026-07-02T09:00:10Z", "s-fork", { input: 5, output: 2 }),
  ],
  phrases: { absolutelyRight: 1 },
  notes: [...NOTES, ...extraNotes],
});

test("pi: typed prompts without skill and file blocks, forks counted once, both session folders", async (t) => {
  const home = tmpHome(t);
  makePiHome(home);
  const env = { PI_CODING_AGENT_SESSION_DIR: `${home}/pi-flat` };
  assert.equal(pi.detect({ home, env }), true);
  assert.deepEqual(await pi.read({ home, env, ...YEAR }), expected());
});

test("pi: tokensSince starts the token count later than the rest of the read", async (t) => {
  const home = tmpHome(t);
  makePiHome(home);
  const r = await pi.read({ home, ...YEAR, tokensSince: T("2026-07-02T00:00:00Z") });
  assert.deepEqual([r.tokens, r.sessions.length], [[tokens("2026-07-02T09:00:10Z", "s-fork", { input: 5, output: 2 })], 2]);
});

test("pi: not detected without a sessions folder", () => {
  assert.equal(pi.detect({ home: "/nonexistent-home" }), false);
});

test("pi: a session folder named twice is read once", async (t) => {
  const home = tmpHome(t);
  makePiHome(home);
  const r = await pi.read({ home, env: { PI_CODING_AGENT_SESSION_DIR: `${home}/.pi/agent/sessions` }, ...YEAR });
  assert.deepEqual(r.sessions.map((s) => s.id), ["s-main", "s-fork"]);
});

test("pi: an unreadable session file is skipped and counted, and the rest is still read", { skip: CANT_LOCK }, async (t) => {
  const home = tmpHome(t);
  makePiHome(home);
  const locked = `${home}/.pi/agent/sessions/--home-dev-app--/2026-07-04T09-00-00-000Z_s-locked.jsonl`;
  writeJsonl(locked, []);
  chmodSync(locked, 0o000);
  const env = { PI_CODING_AGENT_SESSION_DIR: `${home}/pi-flat` };
  assert.deepEqual(await pi.read({ home, env, ...YEAR }), expected(["1 file could not be read."]));
});

test("pi: PI_CODING_AGENT_DIR set to home is refused, so ~/sessions is never walked", async (t) => {
  const home = tmpHome(t);
  writeJsonl(`${home}/sessions/x_s-private.jsonl`, [{ type: "session", id: "s-private", timestamp: "2026-07-01T09:00:00Z" }]);
  assert.deepEqual(await pi.read({ home, env: { PI_CODING_AGENT_DIR: home }, ...YEAR }), result("pi", "Pi", {
    notes: ["PI_CODING_AGENT_DIR is your home folder, above it, or a protected folder, so it was not read.", ...NOTES],
  }));
});

test("pi: each env folder that is not read gets a note saying why", async (t) => {
  const home = tmpHome(t);
  makePiHome(home);
  const out = [];
  for (const env of [
    { PI_CODING_AGENT_DIR: `${home}/nope` },
    { PI_CODING_AGENT_SESSION_DIR: `${home}/nope` },
    { PI_CODING_AGENT_SESSION_DIR: home },
    { PI_CODING_AGENT_DIR: home, PI_CODING_AGENT_SESSION_DIR: `${home}/pi-flat` },
  ]) out.push((await pi.read({ home, env, ...YEAR })).notes.slice(0, -NOTES.length));
  assert.deepEqual(out, [
    ["PI_CODING_AGENT_DIR is set to a folder that does not exist, so nothing was read from it."],
    ["PI_CODING_AGENT_SESSION_DIR is set to a folder that does not exist, so nothing was read from it."],
    ["PI_CODING_AGENT_SESSION_DIR is your home folder, above it, or a protected folder, so it was not read."],
    ["PI_CODING_AGENT_DIR is your home folder, above it, or a protected folder, so it was not read."],
  ]);
});

test("pi: fields with the wrong type skip that entry, and the rest is still read", async (t) => {
  const home = tmpHome(t);
  makeHostilePiHome(home);
  assert.deepEqual(await pi.read({ home, ...YEAR }), result("pi", "Pi", {
    coverage: coverage("2026-07-05T10:00:02Z", "2026-07-05T10:00:04Z", "2026-07-05T10:00:06Z", "2026-07-05T10:00:06Z"),
    // The header's id is not a string, so the file name gives it; its parentSession is not a string, so it has no parent.
    sessions: [session("h-main", { start: T("2026-07-05T10:00:00Z"), end: T("2026-07-05T10:00:06Z"), model: "m" })],
    prompts: [prompt("2026-07-05T10:00:03Z", "h-main", null, "typed"), prompt("2026-07-05T10:00:04Z", "h-main", null, "after")],
    toolCalls: [tool("2026-07-05T10:00:06Z", "h-main", "read")],
    notes: [...NOTES, "1 name was skipped because it does not look like a plain skill, command or agent name."],
  }));
});
