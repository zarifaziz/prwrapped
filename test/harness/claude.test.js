import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync } from "node:fs";
import * as claude from "../../src/harness/claude.js";
import { T, tmpHome, result, session, prompt, tool, skill, command, subagent, tokens, coverage, writeJsonl, CANT_LOCK, touched, META, SHELL_DIRS } from "./fixtures/helpers.js";
import { makeClaudeHome, makeHostileClaudeHome, makeClaudeTouchHome, PROJECT } from "./fixtures/claude.js";

const YEAR = { since: T("2026-01-01T00:00:00Z"), until: T("2026-12-31T23:59:59Z") };
const NOTES = [
  "Claude Code deletes transcripts after a retention period (30 days unless cleanupPeriodDays is set), so sessions, tool calls, skills and subagents start at coverage.toolsSince.",
  "Typed /commands are listed as commands; a /name that runs a skill is not told apart from a custom command.",
  "Token counts come from the same transcripts, so they start at coverage.toolsSince too. A subagent's tokens are in its parent session's row.",
];
const sub = (id, start, end) => session(id, { cwd: PROJECT, branch: "feat/login", start: T(start), end: T(end), parentId: "s1", model: "claude-opus-5" });

const expected = (extraNotes = []) => result("claude", "Claude Code", {
  coverage: coverage("2026-03-01T10:00:00Z", "2026-03-01T10:07:00Z", "2026-03-01T10:00:01Z", "2026-03-01T10:00:35Z"),
  sessions: [
    // The <synthetic> error line is not taken as the model.
    session("s1", { cwd: PROJECT, branch: "feat/login", start: T("2026-03-01T10:00:01Z"), end: T("2026-03-01T10:00:20Z"), model: "claude-opus-5" }),
    sub("a1", "2026-03-01T10:00:21Z", "2026-03-01T10:00:30Z"),
    sub("a2", "2026-03-01T10:00:30Z", "2026-03-01T10:00:35Z"),
    sub("a3", "2026-03-01T10:00:31Z", "2026-03-01T10:00:31Z"),
  ],
  // Left out: /clear, the /ship-it command, last year's prompt, and the ! and # inputs.
  prompts: [
    prompt("2026-03-01T10:00:00Z", "s1", PROJECT, "fix the login bug [Image #1] [Image #2]", 2),
    // Starts with a slash but is a path, not a command.
    prompt("2026-03-01T10:07:00Z", null, PROJECT, "/Users/dev/app/src/a.ts fails to build"),
  ],
  commands: [command("2026-03-01T10:05:00Z", "ship-it")],
  // The nameless tool_use is skipped, the Read that a2 copied from a1 counts once, and the MCP tool is just "mcp".
  toolCalls: [
    tool("2026-03-01T10:00:05Z", "s1", "shell"),
    tool("2026-03-01T10:00:09Z", "s1", "mcp"),
    tool("2026-03-01T10:00:09Z", "s1", "skill"),
    tool("2026-03-01T10:00:20Z", "s1", "subagent"),
    tool("2026-03-01T10:00:30Z", "s1", "read"),
    tool("2026-03-01T10:00:35Z", "s1", "grep"),
  ],
  skills: [skill("2026-03-01T10:00:09Z", "tdd", "agent")],
  // a3 resumes a1's run (same spawning tool call), so it is not a second subagent.
  subagents: [subagent("2026-03-01T10:00:21Z", "s1", "Explore"), subagent("2026-03-01T10:00:30Z", "s1", "Plan")],
  // Thinking blocks, request logs and the line a2 copied from a1 are not counted, and curly apostrophes match.
  // One row for the session and its subagents. msg_a's two lines count once at its final output (40, not 6 or 46),
  // msg_s copied into a2 counts once, the two req_x lines count once, msg_bad adds only its one count that is a
  // positive whole number (3), and the <synthetic> line and the 2025 session add nothing.
  tokens: [tokens("2026-03-01T10:00:05Z", "s1", { input: 2 + 5 + 1, output: 40 + 10 + 7 + 9, cacheRead: 1000 + 3000 + 500, cacheWrite: 200 + 50 + 3 })],
  phrases: { absolutelyRight: 1, youreRight: 1, goodCatch: 1 },
  // The Bash call's own folder and the Read's file folder are both the project folder.
  touched: touched(PROJECT, [PROJECT]),
  notes: [...NOTES, ...extraNotes],
});

test("claude: reads typed prompts, commands, tool calls, skills, subagents and phrases", async (t) => {
  const home = tmpHome(t);
  makeClaudeHome(home);
  assert.equal(claude.detect({ home }), true);
  assert.deepEqual(await claude.read({ home, ...YEAR }), expected());
});

test("claude: touched pairs the session's start folder with every folder a tool call named, inside the read window", async (t) => {
  const home = tmpHome(t);
  makeClaudeTouchHome(home);
  assert.deepEqual((await claude.read({ home, ...YEAR })).touched, touched(META, [
    `${META}/repo-a/src`, `${META}/repo-b/lib`, `${META}/repo-c`, `${META}/nb`, ...SHELL_DIRS(home), `${META}/x/rel`,
  ]));
});

test("claude: tokensSince starts the token count later than the rest of the read", async (t) => {
  const home = tmpHome(t);
  makeClaudeHome(home);
  const r = await claude.read({ home, ...YEAR, tokensSince: T("2026-03-01T10:00:10Z") });
  // msg_a's two lines before 10:00:10 are out, so its later copy is the first one seen.
  assert.deepEqual([r.tokens, r.toolCalls.length], [[tokens("2026-03-01T10:00:20Z", "s1", { input: 2 + 5 + 1, output: 6 + 10 + 7 + 9, cacheRead: 1000 + 3000 + 500, cacheWrite: 200 + 50 + 3 })], expected().toolCalls.length]);
});

test("claude: nothing outside the window, and no folder means not detected", async (t) => {
  const home = tmpHome(t);
  assert.equal(claude.detect({ home }), false);
  makeClaudeHome(home);
  assert.deepEqual(await claude.read({ home, since: T("2027-01-01T00:00:00Z"), until: T("2027-12-31T00:00:00Z") }), result("claude", "Claude Code", { notes: NOTES }));
});

test("claude: CLAUDE_CONFIG_DIR replaces ~/.claude", async (t) => {
  const home = tmpHome(t), other = tmpHome(t);
  makeClaudeHome(other);
  const r = await claude.read({ home, env: { CLAUDE_CONFIG_DIR: `${other}/.claude` }, ...YEAR });
  assert.deepEqual([r.prompts.length, r.sessions.length], [2, 4]);
});

test("claude: a folder named subagents above the transcripts does not make every session a subagent", async (t) => {
  const home = tmpHome(t), dir = `${home}/subagents/claude`;
  writeJsonl(`${dir}/projects/-w/s9.jsonl`, [{ type: "user", timestamp: "2026-03-01T10:00:00.000Z", cwd: "/w", message: { role: "user", content: "hi" } }]);
  const r = await claude.read({ home, env: { CLAUDE_CONFIG_DIR: dir }, ...YEAR });
  assert.deepEqual([r.sessions, r.subagents], [[session("s9", { cwd: "/w", start: T("2026-03-01T10:00:00Z"), end: T("2026-03-01T10:00:00Z") })], []]);
});

test("claude: an unreadable transcript is skipped and counted, and the rest is still read", { skip: CANT_LOCK }, async (t) => {
  const home = tmpHome(t);
  makeClaudeHome(home);
  const locked = `${home}/.claude/projects/-home-dev-app/locked.jsonl`;
  writeJsonl(locked, []);
  chmodSync(locked, 0o000);
  assert.deepEqual(await claude.read({ home, ...YEAR }), expected(["1 file could not be read."]));
});

test("claude: CLAUDE_CONFIG_DIR set to home is refused, so ~/projects is never walked", async (t) => {
  const home = tmpHome(t);
  mkdirSync(`${home}/projects/x`, { recursive: true });
  writeJsonl(`${home}/projects/x/notes.jsonl`, [{ type: "user", timestamp: "2026-03-01T10:00:00Z", message: { content: "private" } }]);
  writeJsonl(`${home}/history.jsonl`, [{ display: "private", timestamp: T("2026-03-01T10:00:00Z") }]);
  assert.deepEqual(await claude.read({ home, env: { CLAUDE_CONFIG_DIR: home }, ...YEAR }), result("claude", "Claude Code", {
    notes: ["Claude Code's config folder is your home folder, above it, or a protected folder, so it was not read."],
  }));
});

test("claude: an unreadable history.jsonl loses only the typed prompts", { skip: CANT_LOCK }, async (t) => {
  const home = tmpHome(t);
  makeClaudeHome(home);
  chmodSync(`${home}/.claude/history.jsonl`, 0o000);
  const all = expected(["1 file could not be read."]);
  assert.deepEqual(await claude.read({ home, ...YEAR }), { ...all, prompts: [], commands: [], coverage: { ...all.coverage, promptsSince: null, promptsUntil: null } });
});

test("claude: fields with the wrong type skip that record, and names that are not plain names are dropped and counted", async (t) => {
  const home = tmpHome(t);
  makeHostileClaudeHome(home);
  assert.deepEqual(await claude.read({ home, ...YEAR }), result("claude", "Claude Code", {
    coverage: coverage("2026-03-02T10:00:01Z", "2026-03-02T10:00:02Z", "2026-03-02T10:00:03Z", "2026-03-02T10:00:06Z"),
    sessions: [
      session("h1", { start: T("2026-03-02T10:00:03Z"), end: T("2026-03-02T10:00:05Z") }),
      session("b1", { start: T("2026-03-02T10:00:06Z"), end: T("2026-03-02T10:00:06Z"), parentId: "h1" }),
    ],
    prompts: [prompt("2026-03-02T10:00:01Z", null, null, "ok prompt")],
    toolCalls: [tool("2026-03-02T10:00:05Z", "h1", "skill"), tool("2026-03-02T10:00:05Z", "h1", "skill")],
    subagents: [subagent("2026-03-02T10:00:06Z", "h1")],
    notes: [...NOTES, "3 names were skipped because they do not look like a plain skill, command or agent name."],
  }));
});
