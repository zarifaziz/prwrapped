// Runs one scenario through the real pipeline (adapters, aggregation, buildStory, redaction, template) with a fake
// home and made-up PRs. Only the network is replaced: avatars are identicons and no repo is looked up on GitHub.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makePage } from "../../src/page.js";
import { makeHome, makePrs, identicon, reviewedBack } from "./build.mjs";

export async function renderScenario(spec, { keepHome = false, includePrivate = false } = {}) {
  // Resolved like a real home: on macOS the temp folder is behind a symlink, and skill folders are resolved before
  // their repo is looked up, so an unresolved home would never find a skill's repo.
  const home = realpathSync(mkdtempSync(join(tmpdir(), `prwrapped-gallery-${spec.id}-`)));
  try {
    const viewer = { ...spec.viewer, avatarUrl: `https://avatars.githubusercontent.com/${spec.viewer.login}` };
    const prs = makePrs(spec, viewer);
    makeHome(home, spec, prs);
    const year = spec.year ?? 2026;
    const { story, html, logsError } = await makePage({
      raw: { viewer, prs, reviewedCount: spec.reviewedCount ?? Math.round(prs.length * 0.6), templates: spec.templates ?? {}, reviewedAuthors: spec.reviewedAuthors !== undefined ? spec.reviewedAuthors : reviewedBack(spec) },
      year, timeZone: spec.timeZone, home, env: {}, readLogs: true, includePrivate,
      isPublic: async (id) => !spec.prs.repos.some(([name, , priv]) => name === id && priv),
      avatar: async (url) => identicon(url), now: new Date("2026-11-27T09:00:00Z"),
    });
    // Made-up logs are always readable, so an error here is a bug that would leave the agent slides empty.
    if (logsError) throw new Error(`the scenario's agent logs could not be read (${logsError})`);
    return { story, html, home, prs };
  } finally {
    if (!keepHome) rmSync(home, { recursive: true, force: true });
  }
}
