import { test } from "node:test";
import assert from "node:assert/strict";
import { readAll, merge, SIGNATURES } from "../../src/harness/index.js";
import { mkdirSync, symlinkSync, utimesSync, realpathSync } from "node:fs";
import { join, win32 } from "node:path";
import { safeDir, allowedDir, listFiles, eachFile, finish, newResult, countPhrases, phraseSql, toolName, safeName, nameOf, touch } from "../../src/harness/common.js";
import { openSqlite } from "../../src/harness/sqlite.js";
import { T, tmpHome, result, session, prompt, tokens, noPhrases, makeDb, insert, writeFile, NO_SYMLINKS } from "./fixtures/helpers.js";

const fake = (id, name, fields, { found = true, fail = null } = {}) => ({
  id, name, signatures: [],
  detect: () => found,
  read: async () => { if (fail) throw fail; return result(id, name, fields); },
});

test("readAll: skips harnesses not found, and a failing one becomes an empty result with a note", async () => {
  const err = Object.assign(new Error('bad line: {"display":"my secret prompt"}'), { code: "EACCES" });
  const out = await readAll({ home: "/h" }, [
    fake("a", "A", { prompts: [prompt("2026-01-01T00:00:00Z", "s", null, "hi")] }),
    fake("b", "B", {}, { found: false }),
    fake("c", "C", {}, { fail: err }),
  ]);
  assert.deepEqual(out, [
    result("a", "A", { prompts: [prompt("2026-01-01T00:00:00Z", "s", null, "hi")] }),
    result("c", "C", { notes: ["C logs could not be read (EACCES)."] }),
  ]);
});

test("merge: ranks harnesses by typed prompts, tags every row, sums phrases", () => {
  const p = (t, s) => prompt(t, s, "/w", "x");
  const claude = result("claude", "Claude Code", { prompts: [p("2026-02-01T00:00:00Z", "c1")], sessions: [session("c1", { start: 2 })], phrases: { goodCatch: 1 }, tokens: [tokens("2026-02-01T00:00:00Z", "c1", { output: 5 })] });
  const codex = result("codex", "Codex", { prompts: [p("2026-01-01T00:00:00Z", "x1"), p("2026-03-01T00:00:00Z", "x1")], phrases: { goodCatch: 2, youreRight: 1 }, tokens: [tokens("2026-01-01T00:00:00Z", "x1", { unsplit: 9 })] });
  const amp = result("amp", "Amp", { sessions: [session("T-1", { start: 1 })], notes: ["n"] });
  assert.deepEqual(merge([amp, claude, codex]), {
    harnesses: [
      { harness: "codex", name: "Codex", prompts: 2, sessions: 0, coverage: codex.coverage, notes: [] },
      { harness: "claude", name: "Claude Code", prompts: 1, sessions: 1, coverage: claude.coverage, notes: [] },
      { harness: "amp", name: "Amp", prompts: 0, sessions: 1, coverage: amp.coverage, notes: ["n"] },
    ],
    main: "codex",
    phrases: { ...noPhrases(), goodCatch: 3, youreRight: 1 },
    sessions: [{ harness: "amp", ...session("T-1", { start: 1 }) }, { harness: "claude", ...session("c1", { start: 2 }) }],
    prompts: [{ harness: "codex", ...p("2026-01-01T00:00:00Z", "x1") }, { harness: "claude", ...p("2026-02-01T00:00:00Z", "c1") }, { harness: "codex", ...p("2026-03-01T00:00:00Z", "x1") }],
    toolCalls: [], skills: [], commands: [], subagents: [],
    tokens: [{ harness: "codex", ...tokens("2026-01-01T00:00:00Z", "x1", { unsplit: 9 }) }, { harness: "claude", ...tokens("2026-02-01T00:00:00Z", "c1", { output: 5 }) }],
  });
  assert.equal(merge([]).main, null);
});

test("signatures: one table across harnesses", () => {
  assert.deepEqual(SIGNATURES.map((s) => `${s.harness}:${s.where}${s.weak ? ":weak" : ""}`), ["claude:text", "claude:branch", "codex:text", "codex:branch", "codex:text:weak", "opencode:committer", "opencode:branch", "amp:text", "amp:text"]);
  const hit = (where, value) => SIGNATURES.filter((s) => s.where === where && s.re.test(value)).map((s) => s.harness);
  assert.deepEqual([hit("committer", "opencode-agent[bot]"), hit("branch", "opencode/issue42-fix-login"), hit("branch", "opencode/feature"), hit("branch", "claude/x")], [["opencode"], ["opencode"], [], ["claude"]]);
});

test("safeDir: never home, above home, or a folder macOS guards, checked on the resolved path", { skip: NO_SYMLINKS }, (t) => {
  const home = tmpHome(t), outside = tmpHome(t);
  for (const d of [".pi/agent/sessions", "Documents/logs", "documents/logs", "Library/x"]) mkdirSync(join(home, d), { recursive: true });
  mkdirSync(join(home, ".claude"));
  symlinkSync(home, join(home, ".claude", "projects"));
  symlinkSync(join(home, "Documents"), join(home, "docs-link"));
  const cases = {
    home, above: join(home, ".."), root: "/", nested: join(home, ".pi/agent/sessions"), outside,
    guarded: join(home, "Documents/logs"), lowercase: join(home, "documents/logs"), library: join(home, "Library/x"),
    linkToHome: join(home, ".claude/projects"), linkToGuarded: join(home, "docs-link"), missing: join(home, "nope"), relative: "relative/dir",
  };
  assert.deepEqual(Object.fromEntries(Object.entries(cases).map(([k, d]) => [k, safeDir(d, home)])), {
    home: false, above: false, root: false, nested: true, outside: true,
    guarded: false, lowercase: false, library: false,
    linkToHome: false, linkToGuarded: false, missing: false, relative: false,
  });
});

test("listFiles: refuses unsafe folders, filters by mtime, does not follow symlinks, and stops at its limits", { skip: NO_SYMLINKS }, (t) => {
  const home = tmpHome(t), dir = join(home, ".tool", "logs"), elsewhere = tmpHome(t);
  writeFile(join(dir, "a.jsonl"), "");
  writeFile(join(dir, "old.jsonl"), "");
  utimesSync(join(dir, "old.jsonl"), new Date("2020-01-01"), new Date("2020-01-01"));
  writeFile(join(dir, "skip.txt"), "");
  writeFile(join(dir, "deep", "1", "2", "3", "d.jsonl"), "");
  writeFile(join(elsewhere, "linked", "x.jsonl"), "");
  symlinkSync(join(elsewhere, "linked"), join(dir, "dirlink"));
  symlinkSync(join(elsewhere, "linked", "x.jsonl"), join(dir, "filelink.jsonl"));
  writeFile(join(home, "Documents", "logs", "doc.jsonl"), "");
  const real = realpathSync(dir), since = T("2025-01-01T00:00:00Z");
  const r = newResult("toy", "Toy");
  const out = {
    all: listFiles(dir, ".jsonl", since, home),
    guarded: listFiles(join(home, "Documents", "logs"), ".jsonl", 0, home),
    noHome: listFiles(dir, ".jsonl", 0),
    shallow: listFiles(dir, ".jsonl", since, home, r, { maxDepth: 2, maxEntries: 100 }),
    few: listFiles(dir, ".jsonl", 0, home, r, { maxDepth: 10, maxEntries: 2 }).length <= 2,
  };
  assert.deepEqual([out, r.notes], [{
    all: [join(real, "a.jsonl"), join(real, "deep", "1", "2", "3", "d.jsonl")],
    guarded: [], noHome: [], shallow: [join(real, "a.jsonl")], few: true,
  }, [
    "Some Toy log folders were too deep or held too many files (over 2 levels or 100 entries), so only part of them was read.",
    "Some Toy log folders were too deep or held too many files (over 10 levels or 2 entries), so only part of them was read.",
  ]]);
});

test("eachFile: an error that is not a file system error is a bug and propagates", async (t) => {
  const r = newResult("toy", "Toy");
  const bug = (f) => { f.missing.field; };
  await assert.rejects(eachFile(r, ["a"], bug), TypeError);
  await assert.rejects(eachFile(r, ["a"], () => { throw Object.assign(new Error("x"), { code: "ERR_INVALID_ARG_TYPE" }); }), { code: "ERR_INVALID_ARG_TYPE" });
  assert.deepEqual(finish(r).notes, []);
});

test("eachFile: a file too large to read, or with a line too long for a string, is counted, not fatal", async () => {
  const r = newResult("toy", "Toy");
  const fail = (code) => () => { throw Object.assign(new Error("x"), { code }); };
  await eachFile(r, ["a"], fail("ERR_FS_FILE_TOO_LARGE"));
  await eachFile(r, ["b"], fail("ERR_STRING_TOO_LONG"));
  assert.deepEqual(finish(r).notes, ["2 files could not be read."]);
});

test("finish: sessions whose ids are not strings still sort", () => {
  const r = newResult("toy", "Toy");
  r.sessions.push({ id: 7, start: 1 }, { id: 5, start: 1 }, { id: null, start: 0 });
  assert.deepEqual(finish(r).sessions.map((s) => s.id), [null, 5, 7]);
});

test("eachFile: a file that vanished or cannot be read is counted in one note, and the others are read", async (t) => {
  const home = tmpHome(t), r = newResult("toy", "Toy"), read = [];
  writeFile(join(home, "a"), "");
  await eachFile(r, [join(home, "a"), join(home, "gone"), join(home, "gone2")], async (f) => {
    const { readFileSync } = await import("node:fs");
    readFileSync(f);
    read.push(f);
  });
  assert.deepEqual([read, finish(r).notes], [[join(home, "a")], ["2 files could not be read."]]);
});

test("phrases: the JS count and the SQL count agree, curly apostrophes included", async (t) => {
  const texts = ["You’re absolutely right! You're right.", "GOOD CATCH, good catch", "great question?", null];
  const js = noPhrases();
  for (const x of texts) countPhrases(x, js);
  assert.deepEqual(js, { absolutelyRight: 1, youreRight: 1, greatQuestion: 1, goodCatch: 2 });
  const path = `${tmpHome(t)}/p.db`;
  if (!(await makeDb(path, `CREATE TABLE m (text TEXT); ${insert("m", texts.map((text) => ({ text })))}`))) return t.skip("no SQLite available");
  const { db } = await openSqlite(path);
  const [row] = db.all(`SELECT ${phraseSql("text")} FROM m`);
  db.close();
  assert.deepEqual(row, js);
});

test("toolName: one name for the same tool across harnesses, every MCP tool is just mcp, other unknown names unchanged", () => {
  assert.deepEqual(["Bash", "shell", "exec_command", "Task", "spawn_agent", "apply_patch", "Read", "mcp__linear__get_issue", "MCP__Internal-Billing__refund", "acme__lookup", "constructor", "__proto__", "toString"].map(toolName),
    ["shell", "shell", "shell", "subagent", "subagent", "patch", "read", "mcp", "mcp", "mcp", "constructor", "mcp", "toString"]);
});

test("safeName: plain and namespaced names pass; markup, sentences, long names and non-strings do not", () => {
  const names = ["tdd", "frontend-design", "anthropic-skills:docx", "plugin:review.v2", "general-purpose", "a".repeat(64),
    "a".repeat(65), "<img src=x onerror=alert(1)>", "fix the login bug", "", "a&b", "x\ny", 5, null, { name: "x" },
    "@scope/name", "Users/alice/secret-project", "alice@corp.com", "evil.example/login", "../..", "..", "a..b", ".hidden"];
  assert.deepEqual(names.map(safeName), ["tdd", "frontend-design", "anthropic-skills:docx", "plugin:review.v2", "general-purpose", "a".repeat(64),
    null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null]);
  const r = newResult("toy", "Toy");
  assert.deepEqual([[nameOf(r, "ok"), nameOf(r, null), nameOf(r, undefined), nameOf(r, "<b>")], finish(r).notes],
    [["ok", null, null, null], ["1 name was skipped because it does not look like a plain skill, command or agent name."]]);
});

test("allowedDir: on Windows a folder on another drive is outside home, and folders named ..x are inside it", () => {
  const h = "c:\\users\\me", w = (d) => allowedDir(d, h, win32);
  assert.deepEqual(
    ["d:\\logs", "c:\\users\\me", "c:\\users", "c:\\", "c:\\users\\me\\.codex", "c:\\users\\me\\documents\\x", "c:\\users\\me\\..x\\documents", "c:\\other"].map(w),
    [true, false, false, false, true, false, false, true],
  );
});

test("safeDir: a folder named ..x is inside home, so the protected-folder check still applies", (t) => {
  const base = tmpHome(t), home = join(base, "..me");
  for (const d of ["..x/Documents/logs", "..x/logs"]) mkdirSync(join(home, d), { recursive: true });
  // base is above a home named ..me, which a prefix test on ".." would take for a folder below it.
  assert.deepEqual([safeDir(join(home, "..x/Documents/logs"), home), safeDir(join(home, "..x/logs"), home), safeDir(base, home)], [false, true, false]);
});

test("readAll: an empty home finds nothing", async (t) => {
  assert.deepEqual(await readAll({ home: tmpHome(t), env: {}, since: T("2026-01-01T00:00:00Z"), until: T("2026-12-31T00:00:00Z") }), []);
});

const dirsOf = (command, base = "/h/meta") => { const r = newResult("x", "X"); touch(r, "/h", base, null, { command }); return r.touched.map((p) => p.dir); };

test("touch: a shell command is read to 4,096 characters less its cut-off last part, with at most 16 cd or git -C targets, and no folder over 1,024 characters or 40 levels", () => {
  const deep = "/" + Array(40).fill("d").join("/"), long = "/h/" + "x".repeat(1021);
  const cutInWord = "cd a && echo ".padEnd(4096 - " && cd app".length, "x") + " && cd app-v2 && ls";
  assert.deepEqual([
    dirsOf("cd a && cd b && echo ".padEnd(4096, "x") + " && cd late"),
    [cutInWord.slice(4090, 4096), ...dirsOf(cutInWord)],
    dirsOf(Array.from({ length: 20 }, (_, i) => (i % 2 ? `git -C g${i} log` : `cd c${i}`)).join("; ")),
    dirsOf(`ls ${deep} ${deep}/e ${long} ${long}x`),
  ], [
    ["/h/meta", "/h/meta/a", "/h/meta/a/b"],
    ["cd app", "/h/meta", "/h/meta/a"],
    ["/h/meta", ...Array.from({ length: 16 }, (_, i) => `/h/meta/${Array.from({ length: Math.floor(i / 2) + 1 }, (_, k) => `c${2 * k}`).join("/")}${i % 2 ? `/g${i}` : ""}`)],
    ["/h/meta", deep, long],
  ]);
});

test("touch: an adapter keeps its first 20,000 folders and says once that the rest were left out", () => {
  const r = newResult("x", "X");
  for (let i = 0; i < 20005; i++) touch(r, "/h", "/h/meta", null, { dirs: [`d${i}`] });
  assert.deepEqual({ pairs: r.touched.length, last: r.touched.at(-1), notes: r.notes }, {
    pairs: 20000, last: { cwd: "/h/meta", dir: "/h/meta/d19999" },
    notes: ["X tool calls named more than 20,000 folders, so only the first 20,000 were used to find repos inside a parent folder."],
  });
});
