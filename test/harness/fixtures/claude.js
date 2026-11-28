// A fake ~/.claude: history.jsonl plus one project with a session, a fork of it, and subagent runs.
import { join } from "node:path";
import { T, ISO, writeJson, writeJsonl, META, READ, SEARCH, SHELL } from "./helpers.js";

export const PROJECT = "/home/dev/app";

const line = (type, t, sessionId, message, extra = {}) => ({ type, timestamp: ISO(t), sessionId, cwd: PROJECT, gitBranch: "feat/login", message, ...extra });
const assistant = (t, sessionId, content, extra) => line("assistant", t, sessionId, { role: "assistant", model: "claude-opus-5", content }, extra);
const user = (t, sessionId, text) => line("user", t, sessionId, { role: "user", content: text });
// A line of one API response: the response's id and usage are repeated on every line it is written on.
const billed = (row, id, [input, output, cacheRead, cacheWrite], requestId) => ({ ...row, ...(requestId ? { requestId } : {}),
  message: { ...row.message, ...(id ? { id } : {}), usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite } } });
const toolUse = (name, input = {}) => ({ type: "tool_use", id: `toolu_${name}`, name, input });
const text = (s) => ({ type: "text", text: s });

export function makeClaudeHome(home) {
  const dir = join(home, ".claude");
  writeJsonl(join(dir, "history.jsonl"), [
    { display: "fix the login bug [Image #1] [Image #2]", timestamp: T("2026-03-01T10:00:00Z"), project: PROJECT, sessionId: "s1" },
    { display: "/ship-it now", timestamp: T("2026-03-01T10:05:00Z"), project: PROJECT, sessionId: "s1" },
    { display: "/clear", timestamp: T("2026-03-01T10:06:00Z"), project: PROJECT, sessionId: "s1" },
    { display: "/Users/dev/app/src/a.ts fails to build", timestamp: T("2026-03-01T10:07:00Z"), project: PROJECT },
    // Bash mode and memory mode: typed, but not prompts.
    { display: "!export TOKEN=sk-do-not-show", timestamp: T("2026-03-01T10:01:00Z"), project: PROJECT, sessionId: "s1" },
    { display: "# always use pnpm", timestamp: T("2026-03-01T10:02:00Z"), project: PROJECT, sessionId: "s1" },
    { display: "last year", timestamp: T("2025-12-30T10:00:00Z"), project: PROJECT },
    "not json",
  ]);
  const proj = join(dir, "projects", "-home-dev-app");
  writeJsonl(join(proj, "s1.jsonl"), [
    { type: "permission-mode", permissionMode: "default", sessionId: "s1" },
    user("2026-03-01T10:00:01Z", "s1", "fix the login bug"),
    // Claude Code writes errors as assistant lines with this model; it is not the session's model.
    billed(line("assistant", "2026-03-01T10:00:02Z", "s1", { role: "assistant", model: "<synthetic>", content: [text("API Error: overloaded")] }), "msg_err", [0, 0, 0, 0]),
    // msg_a is written on two lines; the first was saved before the response finished and has a partial output count.
    billed(assistant("2026-03-01T10:00:05Z", "s1", [
      { type: "thinking", thinking: "You're absolutely right is what I always say" },
      text("You're absolutely right. Also you’re right about the test."),
      toolUse("Bash", { command: "npm test" }),
    ]), "msg_a", [2, 6, 1000, 200]),
    billed(assistant("2026-03-01T10:00:09Z", "s1", [toolUse("Skill", { skill: "tdd", args: "login" }), toolUse("mcp__linear__get_issue", { id: "X-1" }), { type: "tool_use", id: "toolu_noname", input: {} }]), "msg_a", [2, 40, 1000, 200]),
    // Request logs repeat assistant content; they are not new tool calls.
    { type: "api-request-blob", timestamp: ISO("2026-03-01T10:00:40Z"), sessionId: "s1", message: { role: "assistant", type: "assistant", content: [toolUse("Bash"), text("good catch")] }, note: '"type":"assistant"' },
    billed(assistant("2026-03-01T10:00:20Z", "s1", [toolUse("Agent", { subagent_type: "Explore" })]), "msg_b", [5, 10, 3000, 0]),
    // A later copy of msg_a from before it finished: the larger count already seen stays.
    billed(assistant("2026-03-01T10:00:20Z", "s1", []), "msg_a", [2, 6, 1000, 200]),
  ]);
  writeJsonl(join(proj, "s1", "subagents", "agent-a1.jsonl"), [
    user("2026-03-01T10:00:21Z", "s1", "explore the auth module"),
    billed(assistant("2026-03-01T10:00:30Z", "s1", [toolUse("Read", { file_path: "/home/dev/app/auth.ts" }), text("Good catch.")], { uuid: "u-a1-2" }), "msg_s", [1, 7, 500, 50]),
  ]);
  writeJson(join(proj, "s1", "subagents", "agent-a1.meta.json"), { agentType: "Explore", description: "explore auth", toolUseId: "toolu_Agent" });
  // A second subagent whose transcript starts with a copy of a1's line: its tool call and phrase count once.
  writeJsonl(join(proj, "s1", "subagents", "agent-a2.jsonl"), [
    billed(assistant("2026-03-01T10:00:30Z", "s1", [toolUse("Read", { file_path: "/home/dev/app/auth.ts" }), text("Good catch.")], { uuid: "u-a1-2" }), "msg_s", [1, 7, 500, 50]),
    // No message id, so the request id is what marks the second line as the same response.
    billed(assistant("2026-03-01T10:00:35Z", "s1", [toolUse("Grep", { pattern: "token" })]), null, [0, 9, 0, 0], "req_x"),
    billed(assistant("2026-03-01T10:00:35Z", "s1", []), null, [0, 9, 0, 0], "req_x"),
  ]);
  writeJson(join(proj, "s1", "subagents", "agent-a2.meta.json"), { agentType: "Plan", toolUseId: "toolu_Agent2" });
  // A resumed copy of a1 under the same spawning tool call: one subagent run, not two.
  writeJsonl(join(proj, "s1", "subagents", "agent-a3.jsonl"), [billed(assistant("2026-03-01T10:00:31Z", "s1", [text("resumed")]), "msg_bad", ["12", -5, 1.5, 3])]);
  writeJson(join(proj, "s1", "subagents", "agent-a3.meta.json"), { agentType: "Explore", toolUseId: "toolu_Agent" });
  writeJsonl(join(proj, "old.jsonl"), [
    user("2025-12-20T10:00:00Z", "old", "old work"),
    billed(assistant("2025-12-20T10:00:05Z", "old", [toolUse("Bash")]), "msg_old", [9, 9, 9, 9]),
  ]);
}

// Every main field with the wrong type, plus names that are not plain names. Nothing here may stop the read.
export function makeHostileClaudeHome(home) {
  const dir = join(home, ".claude");
  writeJsonl(join(dir, "history.jsonl"), [
    { display: 42, timestamp: T("2026-03-02T10:00:00Z") },
    { display: "ok prompt", timestamp: T("2026-03-02T10:00:01Z"), sessionId: { x: 1 }, project: 7 },
    { display: `/${"a".repeat(70)}`, timestamp: T("2026-03-02T10:00:02Z") },
    "null", "[]", "5",
  ]);
  const proj = join(dir, "projects", "-x");
  writeJsonl(join(proj, "h1.jsonl"), [
    "null", "5",
    { type: "assistant", timestamp: { at: 1 }, message: { content: [] } },
    { type: "assistant", timestamp: ISO("2026-03-02T10:00:03Z"), cwd: 5, gitBranch: ["x"], message: "not an object" },
    { type: "assistant", timestamp: ISO("2026-03-02T10:00:04Z"), message: { model: 9, content: { type: "text", text: "good catch" } } },
    { type: "assistant", timestamp: ISO("2026-03-02T10:00:05Z"), uuid: 12, message: { content: [
      null, 5, { type: "tool_use", name: 7 }, { type: "tool_use", id: 3, name: "Skill", input: "x" },
      { type: "tool_use", id: "k", name: "Skill", input: { skill: "<img src=x onerror=alert(1)>" } },
    ] } },
  ]);
  writeJsonl(join(proj, "h1", "subagents", "agent-b1.jsonl"), [{ type: "assistant", timestamp: ISO("2026-03-02T10:00:06Z"), message: { content: [] } }]);
  writeJson(join(proj, "h1", "subagents", "agent-b1.meta.json"), { agentType: "<b>x</b>", toolUseId: 5 });
}

// One session started in META whose tool calls name folders. After `cd x` Claude Code writes the new folder as the
// cwd of every later line, and the last line is from before the read window.
export function makeClaudeTouchHome(home) {
  let n = 0;
  const call = (sec, name, input, cwd = META) => ({ type: "assistant", timestamp: ISO(`2026-04-01T10:00:${String(sec).padStart(2, "0")}Z`), sessionId: "touch", cwd, uuid: `u${++n}`,
    message: { role: "assistant", content: [{ type: "tool_use", id: `toolu_t${n}`, name, input }] } });
  writeJsonl(join(home, ".claude", "projects", "-home-dev-meta", "touch.jsonl"), [
    call(1, "Read", { file_path: READ }),
    call(2, "Edit", { file_path: "repo-b/lib/util.ts", old_string: "a", new_string: "b" }),
    call(3, "Grep", { pattern: "token", path: SEARCH }),
    call(4, "NotebookEdit", { notebook_path: `${META}/nb/a.ipynb` }),
    call(5, "mcp__runner__exec", { command: "cd not-bash" }),
    ...SHELL.map((command, i) => call(10 + i, "Bash", { command })),
    call(30, "Read", { file_path: "rel/file.ts" }, `${META}/x`),
    call(31, "Bash", { command: "npm test" }, `${META}/x`),
    call(32, "Bash", { command: ["cd", "not-a-string"] }, `${META}/x`),
    { ...call(33, "Bash", { command: "cd late-only" }), timestamp: ISO("2025-12-20T10:00:00Z") },
  ]);
}
