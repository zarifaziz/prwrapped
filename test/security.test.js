// What the skills board, the printed message, the presence map and the program lookup let through, for inputs a
// log, a repo or a PATH could carry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { summariseAgents, buildSkillBoard, topRepeat, safeMessage, readWindow } from "../src/agents.js";
import { publisherOf, safeFolder, onDisk } from "../src/publishers.js";
import { presenceFrom, reposForFolder } from "../src/presence.js";
import { program } from "../src/program.js";
import { tmpHome as tmp, T, result, session, skill, command, prompt } from "./harness/fixtures/helpers.js";

// Resolved, because the system temp folder is behind a symlink on macOS and skill folders are resolved before their
// repo is looked up.
const tmpHome = (t) => realpathSync(tmp(t));

const you = { id: "you", owner: "me", mine: true };
const obra = { id: "obra/superpowers", owner: "obra", mine: false };
const row = (name, uses, publisher = you) => ({ name, uses, publisher });

// One Claude Code result with a session in cwd, the given agent skill calls and typed /names, all on 1 Jun.
const AT = "2026-06-01T10:00:00Z";
function claude({ cwd = null, calls = [], typed = [], toolsSince = null }) {
  return result("claude", "Claude Code", {
    coverage: { toolsSince },
    sessions: [session("s1", { cwd, start: T(AT), end: T(AT) })],
    skills: calls.flatMap(([name, n]) => Array(n).fill(skill(AT, name, "agent"))),
    commands: typed.flatMap(([name, n, t = AT]) => Array(n).fill(command(t, name))),
  });
}
const board = async (r, opts = {}) => (await summariseAgents([r], { year: 2026, login: "me", ...opts }))?.skills?.top ?? null;
const file = (path, text = "x") => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text); };
const dir = (path) => mkdirSync(path, { recursive: true });
function repo(path, remote) {
  dir(path);
  execFileSync("git", ["init", "-q", path]);
  execFileSync("git", ["-C", path, "remote", "add", "origin", `https://github.com/${remote}.git`]);
}

// ---------- skills board ----------

test("an unknown plugin's prefix never reaches the board, and rows that then share a name and publisher are one", async (t) => {
  const home = tmpHome(t);
  assert.deepEqual(await board(claude({ calls: [["acme-internal-marketplace:release", 4], ["release", 2], ["other-mkt:release", 1], ["superpowers:brainstorming", 1]] }), { home }), [
    row("release", 7), row("superpowers:brainstorming", 1, obra),
  ]);
});

test("a typed /name joins the board only with an agent call or a skill folder or command file behind it", (t) => {
  const home = tmpHome(t), proj = join(home, "code", "app");
  dir(join(home, ".claude", "skills", "ship-it"));
  file(join(proj, ".claude", "commands", "deploy-app.md"));
  file(join(home, ".claude", "commands", "team", "standup.md"));
  file(join(home, ".config", "opencode", "command", "oc-global.md"));
  file(join(home, ".config", "opencode", "commands", "oc-global-plural.md"));
  file(join(proj, ".opencode", "command", "oc-proj.md"));
  file(join(proj, ".opencode", "commands", "oc-proj-plural.md"));
  dir(join(home, ".claude", "plugins", "cache", "official", "superpowers", "1.2.0", "skills", "brainstorming"));
  file(join(home, ".claude", "plugins", "cache", "acme-mkt", "acme-tools", "0.1.0", "commands", "ship.md"));
  dir(join(proj, ".opencode", "skill", "folder-skill"));
  const typed = [["tdd", 2], ["ship-it", 1], ["deploy-app", 1], ["standup", 1], ["oc-global", 1], ["oc-global-plural", 1], ["oc-proj", 1], ["oc-proj-plural", 1],
    ["superpowers:brainstorming", 1], ["acme-tools:ship", 1], ["folder-skill", 1],
    ["typo-cmd", 5], ["newbuiltin", 9], ["acme-tools:gone", 3], ["ghost:ship", 2], ["deploy-app.md", 1], ["team", 1], ["x:y:deploy-app", 1], ["../app/.claude/commands/deploy-app", 1]];
  assert.deepEqual(buildSkillBoard(new Map([["tdd", 1]]), new Map(typed), { login: "me", folders: [proj], home }), [
    row("tdd", 3), row("deploy-app", 1), row("folder-skill", 1), row("oc-global", 1), row("oc-global-plural", 1), row("oc-proj", 1), row("oc-proj-plural", 1),
    row("ship", 1), row("ship-it", 1), row("standup", 1), row("superpowers:brainstorming", 1, obra),
  ]);
});

test("typed /names before the harness's first dated tool call are not added to a skill's count", async (t) => {
  const home = tmpHome(t);
  assert.deepEqual(await board(claude({ calls: [["tdd", 1]], typed: [["tdd", 4, "2026-03-01T10:00:00Z"], ["tdd", 1]], toolsSince: T(AT) }), { home }), [row("tdd", 2)]);
});

test("skill names that are Object.prototype keys never break the run", async (t) => {
  const home = tmpHome(t);
  assert.deepEqual(await board(claude({ calls: [["constructor:x", 1], ["__proto__:x", 2], ["toString:y", 1], ["hasOwnProperty", 1]], typed: [["constructor", 1], ["__proto__", 1]] }), { home }), [
    row("x", 3), row("hasOwnProperty", 1), row("y", 1),
  ]);
});

test("a skill in a third-party repo is credited by name only when isPublic says the repo is public", async (t) => {
  const home = tmpHome(t), priv = join(home, "code", "tools"), pub = join(home, "code", "fmt");
  repo(priv, "acme/tools");
  repo(pub, "acme/fmt");
  dir(join(priv, ".claude", "skills", "release"));
  dir(join(pub, ".claude", "skills", "fmt"));
  const r = claude({ calls: [["release", 2], ["fmt", 1], ["acme-mkt:release", 1]] });
  r.sessions.push(session("s2", { cwd: pub, start: T(AT), end: T(AT) }));
  r.sessions[0].cwd = priv;
  const checked = [];
  assert.deepEqual(await board(r, { home, isPublic: async (id) => { checked.push(id); return id === "acme/fmt"; } }), [
    row("release", 3), row("fmt", 1, { id: "acme/fmt", owner: "acme", mine: false }),
  ]);
  assert.deepEqual(checked.sort(), ["acme/fmt", "acme/tools"]);
});

test("publisherOf finds a skill in every harness's skills folder, in home and in a project", (t) => {
  const DIRS = [".claude/skills", ".agents/skills", ".codex/skills", ".pi/agent/skills", ".pi/skills", ".opencode/skill", ".opencode/skills", ".config/opencode/skill", ".config/opencode/skills"];
  const found = (d, where) => {
    const home = tmpHome(t), base = where === "home" ? home : join(home, "code", "app");
    dir(join(base, ...d.split("/"), "grill-me"));
    return [publisherOf("grill-me", { login: "me", folders: [join(home, "code", "app")], home }).id, onDisk("grill-me", { folders: [join(home, "code", "app")], home })];
  };
  const pack = ["mattpocock/skills", true];
  assert.deepEqual(Object.fromEntries(DIRS.map((d) => [d, [found(d, "home"), found(d, "project")]])), Object.fromEntries(DIRS.map((d) => [d, [pack, pack]])));
});

test("publisherOf and onDisk look only inside the home they are given, and never in a folder macOS guards", (t) => {
  const root = tmpHome(t), docs = join(root, "Documents"), proj = join(docs, "proj");
  repo(proj, "acme/x");
  dir(join(proj, ".claude", "skills", "x"));
  const look = (home) => [publisherOf("x", { login: "me", folders: [proj], home }).id, onDisk("x", { folders: [proj], home })];
  assert.deepEqual([look(docs), look(root)], [["acme/x", true], ["you", false]]);
});

// ---------- guarded folders ----------

test("guarded folders are refused in any case, as macOS file systems usually are", (t) => {
  const home = tmpHome(t);
  assert.deepEqual(["Documents", "documents", "DESKTOP", "library", "code"].map((d) => safeFolder(join(home, d, "app"), home)), [false, false, false, false, true]);
});

test("a metarepo's nested repos are not looked for inside a guarded folder of any case", (t) => {
  const home = tmpHome(t), meta = join(home, "code", "meta");
  repo(meta, "me/meta");
  repo(join(meta, "documents", "inner"), "me/inner");
  repo(join(meta, "Pictures", "inner2"), "me/inner2");
  repo(join(meta, "libs", "ok"), "me/ok");
  assert.deepEqual(reposForFolder(meta, home), ["me/meta", "me/ok"]);
});

test("reposForFolder looks only inside the home it is given", (t) => {
  const root = tmpHome(t), docs = join(root, "Documents"), app = join(docs, "app");
  repo(app, "me/app");
  assert.deepEqual([reposForFolder(app, docs), reposForFolder(app, root), presenceFrom([{ folder: app, t: T(AT) }], 2026, docs).byRepo], [["me/app"], [], { "me/app": [T(AT)] }]);
});

test("git remotes named like Object.prototype keys are plain repos in the presence map", (t) => {
  const home = tmpHome(t), a = join(home, "code", "a"), b = join(home, "code", "b");
  repo(a, "constructor");
  repo(b, "__proto__");
  const p = presenceFrom([{ folder: a, t: T(AT) }, { folder: b, t: T(AT) }], 2026, home);
  assert.deepEqual(p, { byRepo: Object.fromEntries([["constructor", [T(AT)]], ["__proto__", [T(AT)]]]), since: T(AT) });
});

// ---------- the one printed message ----------

test("a message is printed only when it is letters, spaces, apostrophes and , . ! ? and passes the other checks", () => {
  const accepted = ["yes", "keep going", "lgtm, ship it", "why?!", "it's fine", "it’s fine", "c'est parfait", "ありがとう", "погнали", "नमस्ते", "ok ".repeat(13) + "o"];
  const rejected = ["hunter2", "tr0ub4dor&3", "my pin is 4821", "export foo=bar", "192.168.1.20", "10.0.0.5:8080", "acme-1234", "customer: globex corp",
    "ship it to project_x", "ok :)", "done #2", "50%", "ok ".repeat(13) + "ok", "a".repeat(20), "", "mail me at a@b.co", "see https://x.dev", "open src/app.ts", "look at [image #1]"];
  assert.deepEqual(Object.fromEntries([...accepted, ...rejected].map((s) => [s, safeMessage(s)])), Object.fromEntries([...accepted.map((s) => [s, true]), ...rejected.map((s) => [s, false])]));
});

test("long adversarial prompts cost linear time in the message and word counts", async () => {
  const n = 200000, start = process.hrtime.bigint();
  const texts = [".".repeat(n) + "x", "a" + "!".repeat(n) + "x", "go" + " ".repeat(n) + "x", "go" + " ".repeat(n), " continue. ", "go on!", "keep going \n", "yes!!!", "yes"];
  const r = result("codex", "Codex", { sessions: [session("s1", { start: T(AT), end: T(AT) })], prompts: texts.map((x) => prompt(AT, "s1", null, x)) });
  const out = await summariseAgents([r], { year: 2026, login: "me" });
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  assert.deepEqual({ fast: ms < 2000, words: out.prompts.words, top: out.prompts.topRepeat, alone: topRepeat([".".repeat(n) + "x"]) }, {
    fast: true, words: { bro: 0, wtf: 0, please: 0, thanks: 0, swears: 0, continue: 4 }, top: { text: "yes", count: 2 }, alone: null,
  });
});

// ---------- one clock ----------

test("the log window starts 8 hours before 1 Jan in the user's own zone, east and west of UTC", () => {
  const iso = (w) => Object.fromEntries(Object.entries(w).map(([k, v]) => [k, new Date(v).toISOString()]));
  assert.deepEqual([iso(readWindow(2026, "Australia/Sydney")), iso(readWindow(2026, "America/New_York"))], [
    { since: "2025-12-31T05:00:00.000Z", until: "2026-12-31T12:59:59.999Z", tokensSince: "2025-12-31T13:00:00.000Z" },
    { since: "2025-12-31T21:00:00.000Z", until: "2027-01-01T04:59:59.999Z", tokensSince: "2026-01-01T05:00:00.000Z" },
  ]);
});

// ---------- programs ----------

test("on Windows a program is found on PATH by absolute path, never in the current or a relative folder", () => {
  // Windows file names are case-insensitive.
  const files = new Set(["C:\\Users\\me\\proj\\git.exe", "relative\\bin\\git.exe", ".\\git.exe", "C:\\Git\\cmd\\git.exe", "C:\\Git\\cmd\\git.com", "C:\\Tools\\gh.exe"].map((f) => f.toLowerCase()));
  const exists = (p) => files.has(p.toLowerCase());
  const env = { PATH: ".;;relative\\bin;C:\\USERS\\me\\Proj\\;C:\\Git\\cmd;C:\\Tools", PATHEXT: ".COM;.EXE", SystemRoot: "D:\\Win" };
  const win = (name, over = {}) => program(name, { platform: "win32", env: { ...env, ...over }, cwd: "C:\\Users\\me\\proj", exists });
  assert.deepEqual([
    win("git"), win("git", { PATHEXT: ".EXE;.COM" }), win("gh"), win("sqlite3"), win("explorer"), win("explorer", { SystemRoot: undefined }),
    program("git", { platform: "darwin", env, exists }), program("xdg-open", { platform: "linux", env, exists }),
  ], [
    "C:\\Git\\cmd\\git.COM", "C:\\Git\\cmd\\git.EXE", "C:\\Tools\\gh.EXE", null, "D:\\Win\\explorer.exe", "C:\\Windows\\explorer.exe", "git", "xdg-open",
  ]);
});
