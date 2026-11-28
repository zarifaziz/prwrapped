import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { storyLinks, RARITY_ANCHOR } from "../src/links.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const PKG = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

test("the rarity link is the package homepage's repo plus the README anchor", () => {
  assert.deepEqual(storyLinks({ homepage: "https://github.com/some-owner/some.repo_1#readme" }), { rarity: "https://github.com/some-owner/some.repo_1#how-rarity-works" });
  assert.deepEqual(storyLinks({ homepage: "https://github.com/some-owner/some-repo" }), { rarity: "https://github.com/some-owner/some-repo#how-rarity-works" });
});

test("a homepage that is not a plain GitHub repo URL gives no links", () => {
  const homepages = [
    undefined, null, 42, "", "javascript:alert(1)", "http://github.com/some-owner/some-repo", "https://example.com/some-owner/some-repo",
    "https://github.com.example.com/some-owner/some-repo", "https://github.com@example.com/some-owner/some-repo", "https://github.com/some-owner",
    "https://github.com/some-owner/some-repo/", "https://github.com/some-owner/some-repo/tree/main", "https://github.com/some-owner/some-repo?tab=readme",
    "https://github.com/some-owner/..", "https://github.com/-owner/some-repo", "https://github.com/some-owner/some-repo\n", " https://github.com/some-owner/some-repo",
  ];
  assert.deepEqual(homepages.map((homepage) => storyLinks({ homepage })), homepages.map(() => ({})));
  assert.deepEqual([storyLinks(undefined), storyLinks({})], [{}, {}]);
});

test("this package's homepage yields a rarity link", () => {
  assert.deepEqual(storyLinks(PKG), { rarity: `${PKG.homepage.split("#")[0]}#how-rarity-works` });
});

// GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens. A repeated heading gets a
// numbered suffix, so the heading has to be the only one with that anchor.
test("the README has exactly one heading whose GitHub anchor is the rarity anchor", () => {
  const slug = (h) => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
  const headings = readFileSync(join(root, "README.md"), "utf8").replace(/```[\s\S]*?```/g, "").split("\n").filter((l) => /^#{1,6} /.test(l));
  assert.deepEqual(headings.filter((h) => slug(h.replace(/^#+ /, "")) === RARITY_ANCHOR), ["## How rarity works"]);
});

test("a --from-json render carries the rarity link into the page data", () => {
  const dir = mkdtempSync(join(tmpdir(), "prwrapped-links-"));
  try {
    const pr = { number: 1, title: "feat: add thing", body: "", url: "https://github.com/x/1", createdAt: "2026-03-02T10:00:00Z", mergedAt: "2026-03-02T12:00:00Z", closedAt: null,
      state: "MERGED", additions: 10, deletions: 2, changedFiles: 1, headRefName: "feat/thing", repository: { nameWithOwner: "me/app", isPrivate: false },
      commits: { nodes: [] }, comments: { totalCount: 0, nodes: [] }, reviews: { totalCount: 0, nodes: [] } };
    writeFileSync(join(dir, "raw.json"), JSON.stringify({ viewer: { login: "me", name: "Me" }, prs: [pr] }));
    for (const flags of [[], ["--include-private"]]) {
      execFileSync(process.execPath, [join(root, "bin", "prwrapped.js"), "--from-json", join(dir, "raw.json"), "--out", join(dir, "out"), "--year", "2026", "--no-open", "--no-agents", ...flags], { stdio: "pipe" });
      const data = JSON.parse(readFileSync(join(dir, "out", "index.html"), "utf8").match(/const D = (\{.*\});\nconst ASSETS/s)[1]);
      assert.deepEqual(data.links, storyLinks(PKG));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
