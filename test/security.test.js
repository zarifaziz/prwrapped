// What the skills board, the printed message, the presence map and the program lookup let through, for inputs a
// log, a repo or a PATH could carry.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { summariseAgents, buildSkillBoard, topRepeats, safeMessage, readWindow } from "../src/agents.js";
import { publisherOf, safeFolder, onDisk, shownName, classifySkill } from "../src/publishers.js";
import { presenceFrom, reposForFolder } from "../src/presence.js";
import { program } from "../src/program.js";
import { tmpHome as tmp, T, result, session, skill, command, prompt, NO_SYMLINKS } from "./harness/fixtures/helpers.js";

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

test("every split of a skill name agrees: the plugin is before the first colon, an unknown plugin's row shows what follows the last", async (t) => {
  const names = ["a:b", "a:b:c", "x:", ":y", ":brainstorming", "superpowers:brainstorming", "superpowers:sub:brainstorming", "plain"];
  const pub = (name) => classifySkill(name, { login: "me" }).id;
  assert.deepEqual(Object.fromEntries(names.map((n) => [n, [shownName(n), pub(n)]])), {
    "a:b": ["b", "you"], "a:b:c": ["c", "you"], "x:": ["", "you"], ":y": ["y", "you"], ":brainstorming": ["brainstorming", "you"],
    "superpowers:brainstorming": ["superpowers:brainstorming", "obra/superpowers"], "superpowers:sub:brainstorming": ["superpowers:sub:brainstorming", "obra/superpowers"], plain: ["plain", "you"],
  });
  // A name with nothing to show is not a row.
  assert.deepEqual(await board(claude({ calls: [["x:", 2], ["a:b:c", 1], [":y", 1]] }), { home: tmpHome(t) }), [row("c", 1), row("y", 1)]);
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

test("onDisk and publisherOf never look inside a harness folder that is a symlink into a guarded folder", { skip: NO_SYMLINKS }, (t) => {
  const home = tmpHome(t), docs = join(home, "Documents"), app = join(home, "code", "app");
  file(join(docs, "cmds", "deploy.md"));
  dir(join(docs, "skills", "secret"));
  dir(join(home, ".claude"));
  symlinkSync(join(docs, "cmds"), join(home, ".claude", "commands"));
  dir(join(app, ".claude"));
  symlinkSync(join(docs, "skills"), join(app, ".claude", "skills"));
  dir(join(home, ".agents", "skills", "ok"));
  file(join(docs, "plugin", "1.0.0", "commands", "ship.md"));
  dir(join(home, ".claude", "plugins", "cache", "mkt"));
  symlinkSync(join(docs, "plugin"), join(home, ".claude", "plugins", "cache", "mkt", "tools"));
  // A second home whose whole plugin cache is a symlink into Documents.
  const home2 = tmpHome(t), docs2 = join(home2, "Documents");
  file(join(docs2, "cache", "mkt", "tools", "1.0.0", "commands", "ship.md"));
  dir(join(home2, ".claude", "plugins"));
  symlinkSync(join(docs2, "cache"), join(home2, ".claude", "plugins", "cache"));
  // Every path statSync, existsSync or readdirSync is asked about, from the named imports src/publishers.js uses.
  const asked = [];
  for (const k of ["statSync", "existsSync", "readdirSync"]) { const real = fs[k]; t.mock.method(fs, k, (p, ...rest) => { asked.push(String(p)); return real(p, ...rest); }); }
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const found = [...["deploy", "secret", "ok", "tools:ship"].map((n) => onDisk(n, { folders: [app], home })), onDisk("tools:ship", { home: home2 })];
  const pub = publisherOf("secret", { login: "me", folders: [app], home }).id;
  const inside = [join(home, ".claude", "commands"), join(app, ".claude", "skills"), join(home, ".claude", "plugins", "cache", "mkt", "tools"), join(home2, ".claude", "plugins", "cache"), docs, docs2];
  assert.deepEqual([found, pub, asked.filter((p) => inside.some((d) => p === d || p.startsWith(d + "/")))], [[false, false, true, false, false], "you", []]);
});

// ---------- guarded folders ----------

test("guarded folders are refused in any case, as macOS file systems usually are", (t) => {
  const home = tmpHome(t);
  assert.deepEqual(["Documents", "documents", "DESKTOP", "library", "code"].map((d) => safeFolder(join(home, d, "app"), home)), [false, false, false, false, true]);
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
  assert.deepEqual({ fast: ms < 2000, words: out.prompts.words, top: out.prompts.topRepeats, alone: topRepeats([".".repeat(n) + "x"]) }, {
    fast: true, words: { bro: 0, wtf: 0, please: 0, thanks: 0, swears: 0, continue: 4 }, top: [{ text: "yes", count: 2 }], alone: [],
  });
});

// ---------- one clock ----------

test("the log window starts 2 hours before 1 Jan in the user's own zone, east and west of UTC", () => {
  const iso = (w) => Object.fromEntries(Object.entries(w).map(([k, v]) => [k, new Date(v).toISOString()]));
  assert.deepEqual([iso(readWindow(2026, "Australia/Sydney")), iso(readWindow(2026, "America/New_York"))], [
    { since: "2025-12-31T11:00:00.000Z", until: "2026-12-31T12:59:59.999Z", tokensSince: "2025-12-31T13:00:00.000Z" },
    { since: "2026-01-01T03:00:00.000Z", until: "2027-01-01T04:59:59.999Z", tokensSince: "2026-01-01T05:00:00.000Z" },
  ]);
});

// ---------- programs ----------

// Each row: a PATH and the program found on it. A folder in the table is on PATH only in the rows that name it.
test("on Windows a program is a .com or .exe in the first absolute PATH folder outside node_modules that holds it, and explorer comes from %SystemRoot%", () => {
  // Windows file names are case-insensitive.
  const files = new Set([".\\git.exe", "relative\\bin\\git.exe", "C:\\Users\\me\\proj\\node_modules\\.bin\\git.exe", "C:\\x\\Node_Modules\\.bin\\git.exe",
    "C:\\Cmd\\git.cmd", "C:\\Both\\git.cmd", "C:\\Both\\git.exe", "C:\\Git\\cmd\\git.exe", "C:\\Git\\cmd\\git.com", "C:\\Quoted dir\\gh.exe", "C:\\Users\\me\\proj\\gh.exe"].map((f) => f.toLowerCase()));
  const exists = (p) => files.has(p.toLowerCase());
  const win = (PATH, name = "git", over = {}) => program(name, { platform: "win32", env: { PATH, PATHEXT: ".CMD;.COM;.EXE", SystemRoot: "D:\\Win", ...over }, exists });
  assert.deepEqual([
    win(".;C:\\Git\\cmd"), win(";C:\\Git\\cmd"), win("relative\\bin;C:\\Git\\cmd"),
    win("C:\\Users\\me\\proj\\node_modules\\.bin;C:\\x\\Node_Modules\\.bin;C:\\Git\\cmd"),
    win("C:\\Cmd;C:\\Both;C:\\Git\\cmd"), win("C:\\Git\\cmd", "git", { PATHEXT: ".EXE;.COM" }),
    win('"C:\\Quoted dir";C:\\Users\\me\\proj', "gh"), win("C:\\Users\\me\\proj", "gh"), win("C:\\Git\\cmd", "sqlite3"),
    win("C:\\Git\\cmd", "explorer"), win("C:\\Git\\cmd", "explorer", { SystemRoot: undefined }),
  ], [
    "C:\\Git\\cmd\\git.COM", "C:\\Git\\cmd\\git.COM", "C:\\Git\\cmd\\git.COM",
    "C:\\Git\\cmd\\git.COM",
    "C:\\Both\\git.EXE", "C:\\Git\\cmd\\git.EXE",
    "C:\\Quoted dir\\gh.EXE", "C:\\Users\\me\\proj\\gh.EXE", null,
    "D:\\Win\\explorer.exe", "C:\\Windows\\explorer.exe",
  ]);
});

test("on macOS and Linux a program is in the first absolute PATH folder outside node_modules that holds it", () => {
  const files = new Set(["git", "relative/bin/git", "/home/me/proj/node_modules/.bin/git", "/opt/Node_Modules/x/git", "/home/me/.local/bin/gh", "/home/me/proj/tools/git", "/usr/bin/git", "/usr/bin/open", "/usr/bin/xdg-open"]);
  const exists = (p) => files.has(p);
  const find = (platform, PATH, name = "git") => program(name, { platform, env: { PATH }, exists });
  assert.deepEqual(["darwin", "linux"].map((p) => [
    find(p, ":/usr/bin"), find(p, ".:/usr/bin"), find(p, "relative/bin:/usr/bin"),
    find(p, "/home/me/proj/node_modules/.bin:/opt/Node_Modules/x:/usr/bin"),
    find(p, "/home/me/.local/bin:/usr/bin", "gh"), find(p, "/home/me/proj/tools:/usr/bin"),
    find(p, "/usr/bin", p === "darwin" ? "open" : "xdg-open"), find(p, "/usr/bin", "sqlite3"),
  ]), [
    ["/usr/bin/git", "/usr/bin/git", "/usr/bin/git", "/usr/bin/git", "/home/me/.local/bin/gh", "/home/me/proj/tools/git", "/usr/bin/open", null],
    ["/usr/bin/git", "/usr/bin/git", "/usr/bin/git", "/usr/bin/git", "/home/me/.local/bin/gh", "/home/me/proj/tools/git", "/usr/bin/xdg-open", null],
  ]);
});

test("where the run starts does not change which program is found: home, the root folder, or a folder deleted after the run started", { skip: process.platform === "win32" && "deleting the current folder is refused on Windows" }, (t) => {
  const start = process.cwd();
  t.after(() => process.chdir(start));
  const home = tmpHome(t), gone = join(home, "gone");
  dir(gone);
  const files = new Set([join(home, ".local", "bin", "gh"), "/usr/bin/git"]);
  const env = { PATH: `${join(home, ".local", "bin")}:/usr/bin` };
  const both = () => ["gh", "git"].map((name) => program(name, { platform: "linux", env, exists: (p) => files.has(p) }));
  const from = (folder) => { process.chdir(folder); return both(); };
  const deleted = () => { process.chdir(gone); fs.rmSync(gone, { recursive: true }); return both(); };
  const want = [join(home, ".local", "bin", "gh"), "/usr/bin/git"];
  assert.deepEqual([from(home), from("/"), deleted()], [want, want, want]);
});

// ---------- publishers from lockfiles and plugin marketplaces ----------

const json = (path, value) => file(path, JSON.stringify(value));
const lockEntry = (source, sourceType = "github") => ({ source, sourceType, skillPath: "skills/x/SKILL.md" });
const credit = (repoId) => ({ id: repoId, owner: repoId.split("/")[0], mine: false });

test("publisherOf credits a skill to the repo npx skills recorded: the home lock for home skills, the project lock for project skills", (t) => {
  const home = tmpHome(t), app = join(home, "code", "app"), mine = join(home, "code", "mine");
  json(join(home, ".agents", ".skill-lock.json"), { version: 1, skills: {
    diagnose: lockEntry("mattpocock/skills"), "from-git": lockEntry("acme/from-git", "local"), bad: lockEntry("acme/.."), "proj-only": lockEntry("acme/home-copy") } });
  for (const s of ["diagnose", "from-git", "bad", "plain", "constructor"]) dir(join(home, ".agents", "skills", s));
  dir(join(home, ".agents", "skills", "ownlock"));
  json(join(app, "skills-lock.json"), { skills: { "proj-only": lockEntry("acme/agent-kit"), ownlock: lockEntry("me/dotskills") } });
  dir(join(app, ".claude", "skills", "proj-only"));
  repo(mine, "acme/tools");
  json(join(mine, "skills-lock.json"), { skills: { tidy: lockEntry("vercel-labs/agent-skills") } });
  dir(join(mine, ".agents", "skills", "tidy"));
  const pub = (name) => publisherOf(name, { login: "me", folders: [app, mine], home });
  assert.deepEqual(Object.fromEntries(["diagnose", "from-git", "bad", "plain", "constructor", "proj-only", "ownlock", "tidy"].map((n) => [n, pub(n)])), {
    diagnose: credit("mattpocock/skills"),
    "from-git": you,
    bad: you,
    plain: you,
    constructor: you,
    "proj-only": credit("acme/agent-kit"),
    ownlock: you,
    tidy: credit("vercel-labs/agent-skills"),
  });
});

// One installed plugin per entry: [plugin, marketplace, the plugin's source in marketplace.json].
function plugins(home, installed, { known = {}, extra = [] } = {}) {
  const base = join(home, ".claude", "plugins");
  json(join(base, "installed_plugins.json"), { version: 2, plugins: Object.fromEntries([...installed, ...extra].map(([p, m]) => [`${p}@${m}`, [{ scope: "user" }]])) });
  json(join(base, "known_marketplaces.json"), known);
  const byMarket = {};
  for (const [p, m, source] of installed) (byMarket[m] ??= []).push({ name: p, source });
  for (const [m, list] of Object.entries(byMarket)) json(join(base, "marketplaces", m, ".claude-plugin", "marketplace.json"), { name: m, plugins: list });
}

test("publisherOf credits an unknown plugin to its source repo, or to its marketplace's repo when it lives inside it", (t) => {
  const home = tmpHome(t);
  plugins(home, [
    ["plannotator", "plannotator", "./apps/hook"],
    ["adlc", "official", { source: "url", url: "https://github.com/SalesforceAIResearch/agentforce-adlc.git", sha: "0" }],
    ["api-sec", "official", { source: "git-subdir", url: "https://github.com/42Crunch-AI/claude-plugins.git", path: "plugins/api", ref: "v1" }],
    ["gh-src", "official", { source: "github", repo: "acme/gh-plugin" }],
    ["inner", "official", "./plugins/inner"],
    ["gitlab", "official", { source: "url", url: "https://gitlab.com/acme/x.git" }],
    ["npm-cmd", "official", { source: "npm", command: "x" }],
    ["self", "official", { source: "github", repo: "me/my-plugin" }],
    ["twice", "official", { source: "github", repo: "acme/twice" }],
    ["local-mkt", "local", "./p"],
  ], {
    known: { plannotator: { source: { source: "github", repo: "backnotprop/plannotator" } }, official: { source: { source: "git", url: "https://example.com/m.git" } }, local: { source: { source: "directory", repo: "acme/local" } } },
    extra: [["twice", "other"], ["missing", "official"]],
  });
  const names = ["plannotator:plan", "adlc:build", "api-sec:scan", "gh-src:go", "inner:x", "gitlab:x", "npm-cmd:x", "self:x", "twice:x", "local-mkt:x", "missing:x", "notinstalled:x", "constructor:x"];
  assert.deepEqual(Object.fromEntries(names.map((n) => [n, publisherOf(n, { login: "me", home })])), {
    "plannotator:plan": credit("backnotprop/plannotator"),
    "adlc:build": credit("SalesforceAIResearch/agentforce-adlc"),
    "api-sec:scan": credit("42Crunch-AI/claude-plugins"),
    "gh-src:go": credit("acme/gh-plugin"),
    "inner:x": you,
    "gitlab:x": you,
    "npm-cmd:x": you,
    "self:x": { id: "you", owner: "me", mine: true },
    "twice:x": you,
    "local-mkt:x": you,
    "missing:x": you,
    "notinstalled:x": you,
    "constructor:x": you,
  });
});

test("a plugin or lockfile credit reaches the board only when isPublic says the repo is public, and the plugin's name stays hidden", async (t) => {
  const home = tmpHome(t);
  plugins(home, [["pub-plugin", "m", { source: "github", repo: "acme/open" }], ["priv-plugin", "m", { source: "github", repo: "acme/closed" }]]);
  json(join(home, ".agents", ".skill-lock.json"), { skills: { locked: lockEntry("acme/secret-skills") } });
  dir(join(home, ".agents", "skills", "locked"));
  const checked = [];
  const top = await board(claude({ calls: [["pub-plugin:open", 2], ["priv-plugin:closed", 1], ["locked", 1]] }), { home, isPublic: async (id) => { checked.push(id); return id === "acme/open"; } });
  assert.deepEqual([top, checked.sort()], [[row("open", 2, credit("acme/open")), row("closed", 1), row("locked", 1)], ["acme/closed", "acme/open", "acme/secret-skills"]]);
});

test("publisherOf never reads plugin files or a lockfile through a symlink into a guarded folder", { skip: NO_SYMLINKS }, (t) => {
  const home = tmpHome(t), docs = join(home, "Documents");
  plugins(docs, [["p", "m", { source: "github", repo: "acme/p" }]]);
  dir(join(home, ".claude"));
  symlinkSync(join(docs, ".claude", "plugins"), join(home, ".claude", "plugins"), "dir");
  dir(join(home, ".agents", "skills", "locked"));
  json(join(docs, "lock.json"), { skills: { locked: lockEntry("acme/locked") } });
  symlinkSync(join(docs, "lock.json"), join(home, ".agents", ".skill-lock.json"));
  assert.deepEqual([publisherOf("p:x", { login: "me", home }), publisherOf("locked", { login: "me", home })], [you, you]);
});

// A FIFO, not /dev/zero: without the guard a FIFO read waits forever, while a /dev/zero read grows until the
// machine runs out of memory (it took a laptop down once).
test("publisherOf skips a lockfile that is not a regular file, such as a FIFO, instead of reading it forever", { skip: NO_SYMLINKS, timeout: 5000 }, (t) => {
  const home = tmpHome(t), evil = join(home, "code", "evil");
  dir(join(evil, ".claude", "skills", "x"));
  execFileSync("mkfifo", [join(evil, "skills-lock.json")]);
  dir(join(home, ".agents", "skills", "y"));
  execFileSync("mkfifo", [join(home, ".agents", ".skill-lock.json")]);
  assert.deepEqual([publisherOf("x", { login: "me", folders: [evil], home }), publisherOf("y", { login: "me", home })], [you, you]);
});

test("publisherOf reads the home lock only for a skill that really lives in ~/.agents/skills, so a stale entry credits nothing", { skip: NO_SYMLINKS }, (t) => {
  const home = tmpHome(t);
  json(join(home, ".agents", ".skill-lock.json"), { skills: { stale: lockEntry("acme/stale"), linked: lockEntry("acme/linked") } });
  dir(join(home, ".claude", "skills", "stale"));
  dir(join(home, ".agents", "skills", "linked"));
  symlinkSync(join(home, ".agents", "skills", "linked"), join(home, ".claude", "skills", "linked"));
  assert.deepEqual([publisherOf("stale", { login: "me", home }), publisherOf("linked", { login: "me", home })], [you, credit("acme/linked")]);
});

test("a plugin inside its marketplace is credited when the marketplace was added by a GitHub git URL", (t) => {
  const home = tmpHome(t);
  plugins(home, [["inner", "m", "./plugins/inner"], ["far", "n", "./x"]], { known: {
    m: { source: { source: "git", url: "https://github.com/acme/market.git" } }, n: { source: { source: "git", url: "https://gitlab.com/acme/market.git" } } } });
  assert.deepEqual([publisherOf("inner:x", { login: "me", home }), publisherOf("far:x", { login: "me", home })], [credit("acme/market"), you]);
});
