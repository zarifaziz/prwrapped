// The CLI end to end, on a fake home, re-rendering saved data so no GitHub or network call is made: GITHUB_TOKEN
// stands in for a login, the avatar URL is not a GitHub one, and fetch is replaced before the CLI loads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpHome } from "./harness/fixtures/helpers.js";

const BIN = fileURLToPath(new URL("../bin/prwrapped.js", import.meta.url));
const NOT_POSIX = process.platform === "win32" && "uses a shell script as a fake program";

const pr = (year) => ({
  number: 1, title: "feat: thing", body: "", url: "https://github.com/me/app/pull/1", createdAt: `${year}-03-02T10:00:00Z`, mergedAt: `${year}-03-02T12:00:00Z`, closedAt: null,
  state: "MERGED", additions: 1, deletions: 1, changedFiles: 1, headRefName: "feat/thing", repository: { nameWithOwner: "me/app", isPrivate: false },
  commits: { nodes: [] }, comments: { totalCount: 0, nodes: [] }, reviews: { totalCount: 0, nodes: [] },
});

// Resolved, because the system temp folder is behind a symlink on macOS and skill folders are resolved before their
// repo is looked up.
const home = (t) => realpathSync(tmpHome(t));

// Runs the CLI on a fresh fake home holding raw.json. setup(home) adds files first; fetchBody is what every fetch
// answers with, or null for a fetch that fails; fetchJs replaces the fake fetch with this function source; open
// leaves out --no-open; raw replaces the saved data.
function run(t, args, { env = {}, setup = () => {}, fetchBody = null, fetchJs = null, open = false, raw = null } = {}) {
  const h = home(t), json = join(h, "raw.json");
  writeFileSync(json, JSON.stringify(raw ?? { viewer: { login: "me", name: "Me", avatarUrl: "x" }, prs: [pr(2025)], reviewedCount: 0, templates: {} }));
  setup(h);
  const fake = `data:text/javascript,globalThis.fetch=${fetchJs ?? `async()=>${fetchBody === null ? "{throw new Error('offline')}" : `new Response(${JSON.stringify(fetchBody)},{status:200})`}`}`;
  const r = spawnSync(process.execPath, ["--import", fake, BIN, "--from-json", json, ...(open ? [] : ["--no-open"]), ...args.map((a) => a.replaceAll("$HOME", h))], {
    encoding: "utf8", timeout: 60000, env: { HOME: h, PATH: process.env.PATH, GITHUB_TOKEN: "fake", ...env },
  });
  return { home: h, code: r.status, out: r.stdout.trim().replaceAll(h, "~"), err: r.stderr.trim() };
}
const STORY = "1 PR merged in 2025. Your story: ~/out/index.html";

test("--year takes a value after a space or an equals sign, and anything but a four-digit year stops with one line", (t) => {
  const msg = "--year needs a four-digit year, such as --year 2025.";
  const go = (...args) => { const r = run(t, ["--no-agents", "--out", "$HOME/out", ...args]); return [r.code, r.code ? r.err : r.out]; };
  assert.deepEqual([go("--year", "2025"), go("--year=2025"), go("--year"), go("--year", "abc"), go("--year=25"), go("--year", "--no-open")], [
    [0, STORY], [0, STORY], [1, msg], [1, msg], [1, msg], [1, msg],
  ]);
});

test("--out keeps a .gitignore the folder already has, and writes one of * where there is none", (t) => {
  const fresh = run(t, ["--year", "2025", "--no-agents", "--out", "$HOME/out"]);
  const kept = run(t, ["--year", "2025", "--no-agents", "--out", "$HOME/out"], { setup: (h) => { mkdirSync(join(h, "out")); writeFileSync(join(h, "out", ".gitignore"), "node_modules\n"); } });
  const look = (r) => [r.code, r.out, readFileSync(join(r.home, "out", ".gitignore"), "utf8")];
  assert.deepEqual([look(fresh), look(kept)], [[0, STORY, "*\n"], [0, STORY, "node_modules\n"]]);
});

test("a machine with no program to open the story still finishes the run, with the path printed", (t) => {
  const r = run(t, ["--year", "2025", "--no-agents", "--out", "$HOME/out"], { open: true, env: { PATH: "/nonexistent-prwrapped-path" } });
  assert.deepEqual([r.code, r.out, r.err], [0, STORY, ""]);
});

test("a repo check whose answer is not JSON counts the repo as not public instead of failing the run", (t) => {
  const setup = (h) => {
    const tools = join(h, "code", "tools");
    mkdirSync(join(tools, ".claude", "skills", "lint-fix"), { recursive: true });
    execFileSync("git", ["init", "-q", tools]);
    execFileSync("git", ["-C", tools, "remote", "add", "origin", "https://github.com/acme/tools.git"]);
    const line = { type: "assistant", timestamp: "2025-06-01T10:00:00.000Z", cwd: tools, uuid: "u1", message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Skill", input: { skill: "lint-fix" } }] } };
    mkdirSync(join(h, ".claude", "projects", "p"), { recursive: true });
    writeFileSync(join(h, ".claude", "projects", "p", "s1.jsonl"), JSON.stringify(line) + "\n");
  };
  const r = run(t, ["--year", "2025", "--out", "$HOME/out"], { setup, fetchBody: "<html>not json</html>" });
  const html = r.code === 0 ? readFileSync(join(r.home, "out", "index.html"), "utf8") : "";
  assert.deepEqual([r.code, r.out, html.includes('"name":"lint-fix"'), html.includes("acme")], [0, STORY, true, false]);
});

test("an unexpected error while reading agent logs still writes the GitHub story, with one line naming the error", (t) => {
  const setup = (h) => {
    const tools = join(h, "code", "tools");
    mkdirSync(join(tools, ".claude", "skills", "lint-fix"), { recursive: true });
    execFileSync("git", ["init", "-q", tools]);
    execFileSync("git", ["-C", tools, "remote", "add", "origin", "https://github.com/acme/tools.git"]);
    const line = { type: "assistant", timestamp: "2025-06-01T10:00:00.000Z", cwd: tools, uuid: "u1", message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Skill", input: { skill: "lint-fix" } }] } };
    mkdirSync(join(h, ".claude", "projects", "p"), { recursive: true });
    writeFileSync(join(h, ".claude", "projects", "p", "s1.jsonl"), JSON.stringify(line) + "\n");
  };
  // The repo check is the one call inside the log summary that a fake can make throw.
  const r = run(t, ["--year", "2025", "--out", "$HOME/out"], { setup, fetchJs: "async()=>({get ok(){throw new TypeError('x')}})" });
  assert.deepEqual([r.code, r.out, r.err], [0, STORY, "Reading your coding-agent logs on this machine... could not be read (TypeError), so the story has your GitHub data only."]);
});

test("--from-json needs no GitHub login: with no gh and no GITHUB_TOKEN the story is still written", (t) => {
  const r = run(t, ["--year", "2025", "--no-agents", "--out", "$HOME/out"], { env: { GITHUB_TOKEN: "", PATH: "/nonexistent-prwrapped-path" } });
  assert.deepEqual([r.code, r.out, r.err], [0, STORY, ""]);
});

test("gh auth token is given up on after a timeout, so a hung gh cannot stall the run", { skip: NOT_POSIX, timeout: 60000 }, (t) => {
  const bin = join(tmpHome(t), "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), "#!/bin/sh\nexec /bin/sleep 40\n");
  chmodSync(join(bin, "gh"), 0o755);
  const code = `import { getToken } from ${JSON.stringify(new URL("../src/github.js", import.meta.url).href)}; const t0 = Date.now(); const tok = getToken(); console.log(JSON.stringify({ tok, quick: Date.now() - t0 < 20000 }));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 50000, env: { PATH: bin } });
  assert.deepEqual(JSON.parse(r.stdout), { tok: null, quick: true });
});

test("raw.local.json keeps the reviewed-authors counts, and a --from-json re-render shows them on the reviewers slide", (t) => {
  const reviewed = (n) => ({ ...pr(2025), number: n, url: `https://github.com/me/app/pull/${n}`, reviews: { totalCount: 1, nodes: [{ author: { __typename: "User", login: "alice" }, state: "APPROVED" }] } });
  const raw = { viewer: { login: "me", name: "Me", avatarUrl: "x" }, prs: [reviewed(1), reviewed(2)], reviewedCount: 4, templates: {}, reviewedAuthors: { alice: 4 } };
  const r = run(t, ["--year", "2025", "--no-agents", "--out", "$HOME/out"], { raw });
  const saved = JSON.parse(readFileSync(join(r.home, "out", "raw.local.json"), "utf8"));
  const html = readFileSync(join(r.home, "out", "index.html"), "utf8");
  assert.deepEqual([r.code, r.out, saved.reviewedAuthors, html.includes('"reviewedAuthors"'), html.includes('"back":4')], [0, "2 PRs merged in 2025. Your story: ~/out/index.html", { alice: 4 }, false, true]);
});
