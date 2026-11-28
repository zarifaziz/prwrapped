// A fake ~/.pi/agent with one session, a fork of it, and one session in a flat PI_CODING_AGENT_SESSION_DIR.
import { join } from "node:path";
import { ISO, T, writeJsonl, META, READ, SEARCH, SHELL } from "./helpers.js";

export const APP = "/home/dev/app";

const header = (id, t, extra = {}) => ({ type: "session", version: 3, id, timestamp: ISO(t), cwd: APP, ...extra });
// Entry ids are short hex; the nested message timestamp is epoch ms.
const msg = (id, t, message) => ({ type: "message", id, parentId: null, timestamp: ISO(t), message: { timestamp: T(t), ...message } });
const user = (id, t, content) => msg(id, t, { role: "user", content });
const assistant = (id, t, content, usage) => msg(id, t, { role: "assistant", content, provider: "anthropic", model: "claude-opus-5", ...(usage ? { usage } : {}) });
const spent = (input, output, cacheRead, cacheWrite) => ({ input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite, cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.3 } });

export const SKILL_PATH = "/home/dev/.pi/agent/skills/tdd/SKILL.md";

export function makePiHome(home) {
  const sessions = join(home, ".pi", "agent", "sessions", "--home-dev-app--");
  const first = user("a0000001", "2026-07-01T09:00:10Z", "write the parser");
  const reply = assistant("a0000006", "2026-07-01T09:00:50Z", [
    { type: "thinking", thinking: "you're absolutely right" },
    { type: "text", text: "You're absolutely right." },
    { type: "toolCall", id: "c1", name: "bash", arguments: { command: "npm test" } },
    { type: "toolCall", id: "c2", name: "read", arguments: { path: "/home/dev/.pi/agent/skills/lint/SKILL.md" } },
  ], spent(30, 12, 400, 40));
  writeJsonl(join(sessions, "2026-07-01T09-00-00-000Z_s-main.jsonl"), [
    header("s-main", "2026-07-01T09:00:00Z"),
    msg("a0000000", "2026-07-01T09:00:01Z", { role: "system", content: "", sections: { preamble: "You are..." } }),
    first,
    user("a0000002", "2026-07-01T09:00:20Z", [{ type: "text", text: "match this design" }, { type: "image", data: "AAAA", mimeType: "image/png" }]),
    user("a0000003", "2026-07-01T09:00:30Z", `<skill name="tdd" location="${SKILL_PATH}">\nReferences are relative to /x.\n\nbody\n</skill>\n\nfor the tokenizer`),
    user("a0000004", "2026-07-01T09:00:40Z", '<file name="/home/dev/app/a.ts">\nconst a = 1;\n</file>\n<file name="/home/dev/app/b.ts">\nb\n</file>\nwhy does this fail'),
    user("a0000005", "2026-07-01T09:00:45Z", `<skill name="review" location="/s/review/SKILL.md">\nbody\n</skill>`),
    reply,
    msg("a0000007", "2026-07-01T09:00:51Z", { role: "toolResult", toolCallId: "c1", toolName: "bash", content: [{ type: "text", text: "ok" }] }),
    msg("a0000008", "2026-07-01T09:00:52Z", { role: "bashExecution", command: "ls", output: "" }),
    msg("a0000009", "2026-07-01T09:00:53Z", { role: "custom", customType: "note", content: "extension text", display: true }),
    { type: "model_change", id: "a000000a", parentId: null, timestamp: ISO("2026-07-01T09:00:54Z"), provider: "openai", modelId: "gpt-5" },
  ]);
  // A fork copies the parent's entries (same ids and times) and adds its own, so the copied reply's usage is not new.
  writeJsonl(join(sessions, "2026-07-02T09-00-00-000Z_s-fork.jsonl"), [
    header("s-fork", "2026-07-02T09:00:00Z", { parentSession: join(sessions, "2026-07-01T09-00-00-000Z_s-main.jsonl") }),
    first, reply,
    user("b0000001", "2026-07-02T09:00:10Z", "try a different approach"),
    assistant("b0000002", "2026-07-02T09:00:10Z", [], spent(5, 2, 0, 0)),
  ]);
  writeJsonl(join(home, "pi-flat", "2026-07-03T09-00-00-000Z_s-flat.jsonl"), [
    header("s-flat", "2026-07-03T09:00:00Z", { cwd: "/home/dev/other" }),
    user("c0000001", "2026-07-03T09:00:10Z", [{ type: "text", text: "hello from a custom dir" }]),
  ]);
}

// Every main field with the wrong type, including a parentSession that is not a string. Nothing here may stop the read.
export function makeHostilePiHome(home) {
  const sessions = join(home, ".pi", "agent", "sessions", "--x--");
  writeJsonl(join(sessions, "2026-07-05T09-00-00-000Z_h-bad-header.jsonl"), ["5", header("never", "2026-07-05T09:00:00Z")]);
  writeJsonl(join(sessions, "2026-07-05T10-00-00-000Z_h-main.jsonl"), [
    header({ id: 1 }, "2026-07-05T10:00:00Z", { cwd: 5, parentSession: { path: "x" } }),
    "null", { type: "message", message: "not an object", timestamp: ISO("2026-07-05T10:00:01Z") },
    msg("e1", "2026-07-05T10:00:02Z", { role: "user", content: 5 }),
    msg("e2", "2026-07-05T10:00:03Z", { role: "user", content: [null, { type: "text", text: 5 }, { type: "text", text: "typed" }] }),
    msg("e3", "2026-07-05T10:00:04Z", { role: "user", content: '<skill name="<img src=x>" location="/s/x/SKILL.md">\nbody\n</skill>\n\nafter' }),
    msg("e4", "2026-07-05T10:00:05Z", { role: "assistant", model: 7, content: { type: "text" }, usage: "lots" }),
    msg("e5", "2026-07-05T10:00:06Z", { role: "assistant", model: "m", usage: { input: "5", output: -2, cacheRead: 1.5, cacheWrite: null }, content: [5, { type: "toolCall", name: 5 }, { type: "toolCall", name: "read", arguments: "x" }] }),
  ]);
}

// One session started in META whose tool calls name folders. Pi's read, edit and write take a file path, its other
// tools a folder; Pi records no folder per call. The last call is from before the read window.
export function makePiTouchHome(home) {
  let n = 0;
  const call = (t, name, args) => assistant(`d${++n}`, t, [{ type: "toolCall", id: `c${n}`, name, arguments: args }]);
  const t = (sec) => `2026-07-01T09:00:${String(sec).padStart(2, "0")}Z`;
  writeJsonl(join(home, ".pi", "agent", "sessions", "--home-dev-meta--", "2026-07-01T09-00-00-000Z_s-touch.jsonl"), [
    header("s-touch", "2025-12-20T09:00:00Z", { cwd: META }),
    call("2025-12-20T10:00:00Z", "bash", { command: "cd late-only" }),
    call(t(1), "read", { path: READ }),
    call(t(2), "edit", { path: "repo-b/lib/util.ts", oldText: "a", newText: "b" }),
    call(t(3), "grep", { pattern: "token", path: SEARCH }),
    call(t(4), "deploy", { command: "cd not-bash" }),
    ...SHELL.map((command, i) => call(t(10 + i), "bash", { command })),
    call(t(30), "bash", { command: ["cd", "not-a-string"] }),
  ]);
  // A session whose folder is not an absolute path has nothing to pair a folder with.
  writeJsonl(join(home, ".pi", "agent", "sessions", "--rel--", "2026-07-01T09-00-00-000Z_s-rel.jsonl"), [
    header("s-rel", "2026-07-01T09:00:00Z", { cwd: "relative/dir" }),
    call(t(40), "read", { path: READ }),
  ]);
}
