// Which repos an agent session in a folder counts for: the folder's own repo, plus the repos inside a parent repo that
// the logs show a session started in that parent working in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { learnedRepos, presenceFrom } from "../src/presence.js";
import { newResult, touch } from "../src/harness/common.js";
import { tmpHome as tmp, T, NO_SYMLINKS } from "./harness/fixtures/helpers.js";

const tmpHome = (t) => realpathSync(tmp(t));
const JUN = "2026-06-01T10:00:00Z", MAR = "2026-03-01T10:00:00Z", NOV = "2026-11-01T10:00:00Z";
const ev = (folder, iso = JUN) => ({ folder, t: T(iso) });
const pair = (cwd, dir) => ({ cwd, dir });
function repo(path, remote) {
  mkdirSync(path, { recursive: true });
  execFileSync("git", ["init", "-q", path]);
  if (remote) execFileSync("git", ["-C", path, "remote", "add", "origin", `https://github.com/${remote}.git`]);
}
// The learned Map as a plain object of sorted lists, and the presence map, for one whole-output comparison.
function run(events, touched, home) {
  const learned = Object.fromEntries([...learnedRepos(touched, home)].map(([k, v]) => [k, [...v].sort()]));
  return { learned, byRepo: presenceFrom(events, 2026, home, touched).byRepo };
}
// Every repo credited at the same times.
const credited = (repos, times = [JUN]) => Object.fromEntries(repos.map((r) => [r, times.map(T)]));

// A parent repo holding three inner repos, one of them two folders down.
function metarepo(home, { parentRemote = "me/meta" } = {}) {
  const meta = join(home, "code", "meta");
  repo(meta, parentRemote);
  repo(join(meta, "a"), "me/a");
  repo(join(meta, "b"), "me/b");
  repo(join(meta, "group", "c"), "me/c");
  mkdirSync(join(meta, "a", "src"), { recursive: true });
  return meta;
}

// A git first on PATH that records the folder each call was run in (`git -C <folder> ...`).
function watchGit(t) {
  const bin = mkdtempSync(join(tmpdir(), "prwrapped-git-")), log = join(bin, "log"), real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "git"), `#!/bin/sh\nprintf '%s\\n' "$2" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  writeFileSync(log, "");
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => { process.env.PATH = path; rmSync(bin, { recursive: true, force: true }); });
  return () => [...new Set(readFileSync(log, "utf8").split("\n").filter(Boolean))].sort();
}

test("a repo inside a parent repo is credited only when a session started in the parent worked in it", (t) => {
  const home = tmpHome(t), meta = metarepo(home);
  assert.deepEqual(run([ev(meta)], [pair(meta, join(meta, "a", "src"))], home), { learned: { [meta]: ["me/a"] }, byRepo: credited(["me/meta", "me/a"]) });
});

test("with no touched folders a session in the parent counts for the parent alone", (t) => {
  const home = tmpHome(t), meta = metarepo(home);
  assert.deepEqual(run([ev(meta)], [], home), { learned: {}, byRepo: credited(["me/meta"]) });
});

test("a repo learned from a November session is credited for a March event in the parent", (t) => {
  const home = tmpHome(t), meta = metarepo(home);
  assert.deepEqual(run([ev(meta, MAR), ev(meta, NOV)], [pair(meta, join(meta, "group", "c"))], home), {
    learned: { [meta]: ["me/c"] }, byRepo: credited(["me/meta", "me/c"], [MAR, NOV]),
  });
});

test("a pair counts only for the parent its own session started in, and only for folders inside that parent", (t) => {
  const home = tmpHome(t), meta = metarepo(home), other = join(home, "code", "other");
  repo(other, "me/other");
  repo(join(other, "x"), "me/x");
  assert.deepEqual(run([ev(meta), ev(other)], [pair(other, join(other, "x")), pair(other, join(meta, "a"))], home), {
    learned: { [other]: ["me/x"] }, byRepo: credited(["me/meta", "me/other", "me/x"]),
  });
});

test("an event and a pair in a plain subfolder of the parent belong to the parent", (t) => {
  const home = tmpHome(t), meta = metarepo(home), docs = join(meta, "notes");
  mkdirSync(docs);
  assert.deepEqual(run([ev(docs)], [pair(docs, join(meta, "a", "src"))], home), { learned: { [meta]: ["me/a"] }, byRepo: credited(["me/meta", "me/a"]) });
});

test("an inner repo three folders down is found", (t) => {
  const home = tmpHome(t), meta = metarepo(home);
  repo(join(meta, "x", "y", "z"), "me/z");
  assert.deepEqual(run([ev(meta)], [pair(meta, join(meta, "x", "y", "z", "lib"))], home), { learned: { [meta]: ["me/z"] }, byRepo: credited(["me/meta", "me/z"]) });
});

test("a pair inside a guarded folder of any case is ignored and git never runs there", (t) => {
  const home = tmpHome(t), meta = metarepo(home);
  repo(join(meta, "documents", "inner"), "me/inner");
  repo(join(meta, "Pictures", "inner2"), "me/inner2");
  const ran = watchGit(t);
  assert.deepEqual(run([ev(meta)], [pair(meta, join(meta, "documents", "inner", "src")), pair(meta, join(meta, "Pictures", "inner2"))], home), { learned: {}, byRepo: credited(["me/meta"]) });
  assert.deepEqual(ran(), [meta]);
});

test("a pair reached through a symlink out of home or into a guarded folder is ignored and git never runs there", { skip: NO_SYMLINKS }, (t) => {
  const home = tmpHome(t), meta = metarepo(home), outside = tmpHome(t), proj = join(home, "Documents", "proj");
  repo(join(outside, "out"), "me/out");
  mkdirSync(join(outside, "out", "src"));
  repo(proj, "me/proj");
  symlinkSync(join(outside, "out"), join(meta, "out"));
  symlinkSync(proj, join(meta, "lib"));
  symlinkSync(proj, join(home, "code", "docs"));
  const ran = watchGit(t);
  const pairs = [pair(meta, join(meta, "out", "src")), pair(meta, join(meta, "lib")), pair(join(home, "code", "docs"), join(home, "code", "docs", "src"))];
  assert.deepEqual(run([ev(meta)], pairs, home), { learned: {}, byRepo: credited(["me/meta"]) });
  assert.deepEqual(ran(), [meta]);
});

test("a session cwd spelled through a symlink to the parent still matches the parent", { skip: NO_SYMLINKS }, (t) => {
  const home = tmpHome(t), meta = metarepo(home), alias = join(home, "alias");
  symlinkSync(meta, alias);
  assert.deepEqual(run([ev(meta)], [pair(alias, join(alias, "a", "src"))], home), { learned: { [meta]: ["me/a"] }, byRepo: credited(["me/meta", "me/a"]) });
});

test("a folder deleted since is mapped by its nearest folder that still exists", (t) => {
  const home = tmpHome(t), meta = metarepo(home);
  assert.deepEqual(run([ev(meta)], [pair(meta, join(meta, "b", "gone", "deeper"))], home), { learned: { [meta]: ["me/b"] }, byRepo: credited(["me/meta", "me/b"]) });
});

test("an inner repo with no GitHub remote credits nothing more", (t) => {
  const home = tmpHome(t), meta = metarepo(home);
  repo(join(meta, "local"), null);
  assert.deepEqual(run([ev(meta)], [pair(meta, join(meta, "local"))], home), { learned: {}, byRepo: credited(["me/meta"]) });
});

test("a worktree of the parent inside the parent is not an inner repo", (t) => {
  const home = tmpHome(t), meta = metarepo(home), env = { ...process.env, GIT_AUTHOR_NAME: "x", GIT_AUTHOR_EMAIL: "x@x", GIT_COMMITTER_NAME: "x", GIT_COMMITTER_EMAIL: "x@x" };
  execFileSync("git", ["-C", meta, "commit", "-q", "--allow-empty", "-m", "x"], { env });
  execFileSync("git", ["-C", meta, "worktree", "add", "-q", join(meta, "wt")], { env, stdio: "ignore" });
  assert.deepEqual(run([ev(meta)], [pair(meta, join(meta, "wt"))], home), { learned: {}, byRepo: credited(["me/meta"]) });
});

test("a session started inside an inner repo counts for that repo only", (t) => {
  const home = tmpHome(t), meta = metarepo(home), a = join(meta, "a");
  assert.deepEqual(run([ev(a)], [pair(a, join(a, "src")), pair(a, join(meta, "b"))], home), { learned: {}, byRepo: credited(["me/a"]) });
});

test("home is never a parent or a credited repo, even when it is a dotfiles repo", (t) => {
  const home = tmpHome(t), code = join(home, "code"), app = join(code, "app");
  repo(home, "me/dotfiles");
  repo(app, "me/app");
  assert.deepEqual([run([ev(home)], [pair(home, app)], home), run([ev(code)], [pair(code, app)], home), run([ev(app)], [], home)], [
    { learned: {}, byRepo: {} },
    { learned: {}, byRepo: {} },
    { learned: {}, byRepo: credited(["me/app"]) },
  ]);
});

test("a parent repo with no remote still passes credit to the repo inside it", (t) => {
  const home = tmpHome(t), meta = metarepo(home, { parentRemote: null });
  assert.deepEqual(run([ev(meta)], [pair(meta, join(meta, "a"))], home), { learned: { [meta]: ["me/a"] }, byRepo: credited(["me/a"]) });
});

test("a home given as a symlink, with paths spelled through it, still learns its inner repos", { skip: NO_SYMLINKS }, (t) => {
  const real = tmpHome(t), meta = metarepo(real), link = join(tmpHome(t), "home");
  symlinkSync(real, link);
  const m = join(link, "code", "meta");
  assert.deepEqual(run([ev(m)], [pair(m, join(m, "a", "src"))], link), { learned: { [meta]: ["me/a"] }, byRepo: credited(["me/meta", "me/a"]) });
});

test("a pair whose path cannot be resolved is dropped and the other pairs still count", { skip: NO_SYMLINKS }, (t) => {
  const home = tmpHome(t), meta = metarepo(home);
  symlinkSync(join(meta, "loop2"), join(meta, "loop1"));
  symlinkSync(join(meta, "loop1"), join(meta, "loop2"));
  assert.deepEqual(run([ev(meta)], [pair(meta, join(meta, "loop1", "x")), pair(meta, join(meta, "b"))], home), {
    learned: { [meta]: ["me/b"] }, byRepo: credited(["me/meta", "me/b"]),
  });
});

test("a home given as a symlink, with the real paths logged, still credits the session's repo and its inner repos", { skip: NO_SYMLINKS }, (t) => {
  const real = tmpHome(t), meta = metarepo(real), link = join(tmpHome(t), "home");
  symlinkSync(real, link);
  assert.deepEqual(run([ev(meta)], [pair(meta, join(meta, "a", "src"))], link), { learned: { [meta]: ["me/a"] }, byRepo: credited(["me/meta", "me/a"]) });
});

// Only a case-insensitive file system lets one folder be logged in two letter cases.
const caseInsensitive = (home) => { writeFileSync(join(home, "probe"), ""); return existsSync(join(home, "PROBE")); };

test("an event and a pair logged with the parent folder in another letter case still get the parent's inner repos", (t) => {
  const home = tmpHome(t);
  if (!caseInsensitive(home)) return t.skip("the file system is case-sensitive");
  const meta = metarepo(home), upper = join(home, "code", "META");
  assert.deepEqual(run([ev(upper)], [pair(upper, join(upper, "a", "src"))], home), { learned: { [meta]: ["me/a"] }, byRepo: credited(["me/meta", "me/a"]) });
});

test("a command of 10,000 chained cds and 100,000 touched pairs, nested or under one deep folder, finish within seconds", (t) => {
  const home = tmpHome(t), meta = metarepo(home), r = newResult("claude", "Claude Code"), deep = join(meta, "b", ...Array(30).fill("d"));
  mkdirSync(deep, { recursive: true });
  const started = Date.now();
  touch(r, home, meta, null, { command: "cd n && ".repeat(10000) });
  const nested = Array.from({ length: 1000 }, (_, i) => pair(meta, join(meta, "a", "src", ...Array(i + 1).fill("n"))));
  const wide = Array.from({ length: 99000 }, (_, i) => pair(meta, join(deep, `g${i % 100}`, `h${i}`)));
  const got = { pairs: r.touched, ...run([ev(meta)], [...r.touched, ...nested, ...wide], home) };
  // Walking each shared folder once keeps this to seconds; walking it once per pair takes minutes.
  assert.ok(Date.now() - started < 10000, `took ${Date.now() - started} ms`);
  assert.deepEqual(got, {
    pairs: Array.from({ length: 17 }, (_, i) => pair(meta, join(meta, ...Array(i).fill("n")))),
    learned: { [meta]: ["me/a", "me/b"] }, byRepo: credited(["me/meta", "me/a", "me/b"]),
  });
});
