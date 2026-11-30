// Made-up users for the gallery. None of this is anyone's real data: logins, repos, prompts and PRs are invented,
// and each scenario says what it is there to exercise.

const TEMPLATE = `## What does this PR do?
<!-- what -->

## Checklist
- [ ] **Tests** added or updated
- [ ] **Docs** updated
- [ ] Migration reviewed by **#data**
- [ ] Feature flag named in the description
- [ ] Screenshots for UI changes

## Risk
**Low / Medium / High**`;

const MATT = ["ask-matt", "grill-me", "tdd", "to-spec", "handoff", "diagnosing-bugs"];
// Strings that sit in the all-five scenario's logs and PRs and must never reach its page. The private repo's folder
// is the folder canary. message is the most-typed message but holds digits; command is typed with no file behind it;
// plugin prefixes a skill the agent ran; app is a review app whose login has no [bot] suffix.
export const CANARY = {
  prompt: "deploy zebracanary-prompt to the staging cluster tonight", mcp: "canarymcpserver", token: "ghp_CANARYtoken1234567890abcdefXYZ", privateRepo: "kestrel-corp/canaryfolder-cwd",
  message: "kestrel 7731", command: "canarycommand", plugin: "canaryplugin", branch: "canarybranch", bot: "canarybot-kestrel", touched: "canarytouched-inner",
  app: "acme-review-gate",
};

export const SCENARIOS = [
  {
    id: "claude-power", name: "Claude Code power user", seed: 11, timeZone: "Australia/Sydney",
    viewer: { login: "maya-okafor", name: "Maya Okafor" },
    description: "Hundreds of PRs over many repos, a known skill pack plus her own skills, lots of subagents, signed and unsigned PRs, one enormous PR.",
    exercises: ["Claude Code copy everywhere", "skill board with mattpocock/skills, obra/superpowers and her own", "subagent dots", "signed and prompted ring segments", "huge single PR", "transcripts that only reach back to October", "billions of tokens, nearly all cache reads (Moon line)"],
    prs: {
      n: 640, year: 2026, utcOffset: 11, weekend: 0.1, mergeRate: 0.9,
      repos: [["maya-okafor/tidepool", 30], ["maya-okafor/hearth-ui", 18], ["kestrel-corp/billing-core", 25, true], ["kestrel-corp/ledger-api", 15, true], ["maya-okafor/dotfiles", 4],
        ...Array.from({ length: 24 }, (_, i) => [`maya-okafor/side-${["ant", "bee", "cod", "doe", "eel", "fox", "gnu", "hen", "ibis", "jay", "kiwi", "lark", "mole", "newt", "orca", "puma", "quail", "ray", "seal", "tern", "urchin", "vole", "wren", "yak"][i]}`, 1])],
      signed: [["claude", 4], [null, 5], ["copilot", 0.2]], style: [["slop", 2], ["terse", 3], ["hand", 1]],
      bots: [["coderabbitai[bot]", 0.5], ["github-actions[bot]", 0.3]], reviewRate: 0.45,
      // The file list sums to the raw totals, so the slide counts the 340 src files and leaves the vendored ones out.
      huge: [{ at: 200, additions: 482113, deletions: 9120, files: 1840, title: "chore: vendor the generated api client", repo: "maya-okafor/tidepool",
        fileGroups: [["vendor/api-client", 1500, 341000, 0], ["src/api", 340, 141113, 9120]] }],
    },
    skillDirs: { ".claude/skills": [...MATT, "ship-it", "release-notes"] },
    agents: [{ harness: "claude", from: "2026-01-01", transcriptsFrom: "2026-10-04", sessions: 900, prompts: 8, anchorShare: 0.8,
      vocab: { please: 0.35, thanks: 0.05, wtf: 0.02, bro: 0.01, swears: 0.03 }, repeats: [["yes", 6], ["continue", 4], ["lgtm", 1]], repeatShare: 0.15, images: 0.03,
      phrases: { absolutelyRight: 3, youreRight: 2 }, plain: 40, subagentRate: 0.5, subagentMax: 4, tokens: [5200000, 900, 210000, 26000],
      skills: [["grill-me", 0.3], ["tdd", 0.25], ["to-spec", 0.1], ["ship-it", 0.35], ["release-notes", 0.1], ["superpowers:brainstorming", 0.08], ["ship-it", 0.05, "user"]] }],
  },
  {
    id: "codex-mostly", name: "Codex-mostly user", seed: 23, timeZone: "America/Los_Angeles",
    viewer: { login: "devon-reyes", name: "Devon Reyes" },
    description: "Codex is the main agent, with a little Claude Code on the side. PRs signed through codex/ branches.",
    exercises: ["Codex named as the main agent", "no Claude wording where Codex is meant", "subagents from both harnesses summed", "Codex skills read from SKILL.md paths", "hundreds of millions of tokens across two harnesses (laps of the Earth line)"],
    prs: {
      n: 180, year: 2026, utcOffset: -8, mergeRate: 1, types: [["feat", 93], ["fix", 7]], repos: [["devon-reyes/orchard", 10], ["devon-reyes/pantry-api", 6], ["devon-reyes/fieldnotes", 3]],
      signed: [["codex", 3], [null, 4], ["claude", 0.4]], style: [["terse", 3], ["hand", 2]], bots: [["chatgpt-codex-connector", 0.4]],
    },
    agents: [
      { harness: "codex", from: "2026-01-01", sessions: 320, prompts: 6, anchorShare: 0.7, vocab: { please: 0.1, thanks: 0.2, wtf: 0.04 }, repeats: [["go ahead", 3], ["ship it", 1]], repeatShare: 0.12,
        phrases: { youreRight: 3, goodCatch: 1 }, plain: 30, subagentRate: 0.6, subagentMax: 5, skills: [["review", 0.2], ["changelog", 0.1]], tokens: [180000, 9000, 0, 1400] },
      { harness: "claude", from: "2026-08-01", transcriptsFrom: "2026-10-20", sessions: 25, prompts: 4, vocab: { please: 0.2 }, phrases: { absolutelyRight: 1 }, subagentRate: 0.3, tokens: [240000, 300, 20000, 2000] },
    ],
  },
  {
    id: "opencode-codex", name: "OpenCode and Codex, about even", seed: 37, timeZone: "Europe/Berlin",
    viewer: { login: "hana-sato", name: "佐藤 花子" },
    description: "Splits her prompts between OpenCode and Codex. A display name in Japanese.",
    exercises: ["two harnesses named together (\"Codex and OpenCode\")", "OpenCode JSON-era storage", "non-Latin display name", "a phrase counted in one harness only", "tens of millions of tokens, Codex's as a total with no split (days line, four legend rows)"],
    prs: { n: 120, year: 2026, utcOffset: 1, repos: [["hana-sato/kumo", 6], ["hana-sato/tsuki-cli", 4], ["hana-sato/hoshi", 2]], signed: [[null, 3], ["codex", 1]], style: [["hand", 2], ["terse", 2]], reviewRate: 0.3 },
    agents: [
      { harness: "opencode", from: "2026-01-01", sessions: 140, prompts: 5, anchorShare: 0.4, vocab: { please: 0.25, thanks: 0.25 }, phrases: { greatQuestion: 1 }, subagentRate: 0.2, skills: [["frontend-design", 0.15]], tokens: [22000, 1500, 2500, 600] },
      { harness: "codex", from: "2026-01-01", sessions: 150, prompts: 5, anchorShare: 0.4, vocab: { please: 0.1, bro: 0.03 }, repeats: [["ok", 2]], repeatShare: 0.1, phrases: { youreRight: 2 }, subagentRate: 0.2, tokens: [30000, 2000, 0, 500], totalOnly: true },
    ],
  },
  {
    id: "pi-only", name: "Pi only, logs start mid-year", seed: 41, timeZone: "Asia/Kolkata",
    viewer: { login: "arjun-mehta", name: "Arjun Mehta" },
    description: "Uses Pi, which records no subagents, branches or signatures. His logs start in July.",
    exercises: ["no subagent line", "\"since 1 Jul\" style windows", "Logs start line on the agents slide", "Pi /skill: blocks counted as typed skills", "hundreds of thousands of tokens (marathons line)"],
    prs: { n: 90, year: 2026, utcOffset: 5.5, repos: [["arjun-mehta/ledgerline", 5], ["arjun-mehta/chai", 2]], signed: [[null, 1]], style: [["terse", 2], ["hand", 1]] },
    agents: [{ harness: "pi", from: "2026-07-04", sessions: 110, prompts: 5, anchorShare: 0.6, vocab: { please: 0.15, wtf: 0.05 }, repeats: [["try again", 2]], repeatShare: 0.1,
      phrases: { absolutelyRight: 1, goodCatch: 1 }, skills: [["tdd", 0.2, "user"], ["lint", 0.2]], tokens: [1100, 240, 90, 130] }],
  },
  {
    id: "amp-only", name: "Amp only", seed: 53, timeZone: "America/New_York",
    viewer: { login: "noor-haddad", name: "Noor Haddad" },
    description: "Amp keeps threads on its servers, so locally there are only session times. Her PRs carry Amp's commit trailers.",
    exercises: ["no prompts slide (Amp keeps prompts on its servers, undated)", "no tokens slide (Amp keeps usage on its servers)", "\"signed by Amp\" from commit trailers", "presence from thread logs"],
    prs: { n: 140, year: 2026, utcOffset: -5, repos: [["noor-haddad/atlas", 5], ["noor-haddad/compass", 3]], signed: [["amp", 3], [null, 2]], style: [["terse", 1], ["hand", 1]] },
    agents: [{ harness: "amp", from: "2026-03-01", sessions: 160, prompts: 3, anchorShare: 0.6 }],
  },
  {
    id: "all-five", name: "Every harness at once", seed: 67, timeZone: "UTC",
    viewer: { login: "sam-quill", name: "Sam Quill" },
    description: "Claude Code, Codex, OpenCode, Pi and Amp all on one machine. Also carries canary strings that must never reach the page.",
    exercises: ["\"your agents\" for sums over three or more harnesses", "the main harness named for the phrase", "private MCP server, folder, prompt and token canaries", "a private repo", "tens of billions of tokens from four harnesses, an 11-digit headline (Big Bang line)"],
    prs: { n: 260, year: 2026, repos: [["sam-quill/mosaic", 6], ["sam-quill/relay", 4], [CANARY.privateRepo, 3, true]], signed: [["claude", 1], ["codex", 1], ["amp", 1], ["opencode", 1], [null, 3]], style: [["terse", 2], ["slop", 1]],
      branchPrefix: `${CANARY.branch}/`, bots: [[`${CANARY.bot}[bot]`, 0.5]], apps: [[CANARY.app, 0.3]] },
    agents: [
      { harness: "claude", from: "2026-01-01", transcriptsFrom: "2026-09-15", sessions: 120, prompts: 5, anchorShare: 0.3, vocab: { please: 0.2 }, repeats: [["yes", 3], [CANARY.message, 6], [CANARY.prompt, 1], [CANARY.token, 1]], repeatShare: 0.2,
        phrases: { absolutelyRight: 2 }, subagentRate: 0.3, mcp: [`mcp__${CANARY.mcp}__lookup`], touched: CANARY.touched, skills: [["tdd", 0.2], [`${CANARY.plugin}:release`, 0.2], [CANARY.command, 0.3, "user"]], tokens: [9000000, 1200, 400000, 30000] },
      { harness: "codex", from: "2026-01-01", sessions: 90, prompts: 5, anchorShare: 0.2, vocab: { thanks: 0.2 }, phrases: { youreRight: 1 }, subagentRate: 0.3, skills: [["review", 0.1]], tokens: [60000000, 900000, 0, 110000], totalOnly: true },
      { harness: "opencode", from: "2026-02-01", sessions: 60, prompts: 4, vocab: { wtf: 0.05 }, subagentRate: 0.2, mcp: [`${CANARY.mcp}_lookup`], tokens: [3000000, 60000, 90000, 14000] },
      { harness: "pi", from: "2026-05-01", sessions: 40, prompts: 4, vocab: { bro: 0.05 }, tokens: [800000, 20000, 30000, 6000] },
      { harness: "amp", from: "2026-06-01", sessions: 30, prompts: 2 },
    ],
  },
  {
    id: "hand-writer", name: "No agent at all", seed: 71, timeZone: "Europe/London",
    viewer: { login: "ellis-grant", name: "Ellis Grant" },
    description: "Writes every PR by hand. No agent logs, no signatures, careful prose without em dashes.",
    exercises: ["no prompts, skills or subagent content", "an agents slide that reads as 0% without looking broken", "Clean Prose and Unsigned traits"],
    prs: { n: 75, year: 2026, utcOffset: 0, repos: [["ellis-grant/quarry", 4], ["ellis-grant/millpond", 2]], signed: [[null, 1]], style: [["hand", 1]], reviewRate: 0.8, mergeHours: [2, 70] },
  },
  {
    id: "light-weekend", name: "Weekend hobbyist", seed: 83, timeZone: "America/Chicago",
    viewer: { login: "tomasz-k", name: "Tomasz Kowal" },
    description: "About 20 PRs to one repo, almost all on Saturdays and Sundays, with a little Claude Code.",
    exercises: ["a small year that still reads as intentional", "The All-Rounder (no PR type reaches 20%)", "one repo (Homebody)", "weekend traits", "small prompt counts", "a few thousand tokens, a 4-digit headline (laps of a track line)"],
    prs: { n: 20, year: 2026, utcOffset: -6, weekend: "only", repos: [["tomasz-k/birdfeeder", 1]], signed: [[null, 3], ["claude", 1]], style: [["terse", 1]], hours: [[10, 2], [15, 2], [20, 1]],
      // Counts read as 3 of each real type: one "test" title ("add tests for {x}") classifies as feat.
      typeCounts: [["fix", 3], ["feat", 2], ["refactor", 3], ["docs", 3], ["chore", 3], ["test", 4], ["other", 2]] },
    agents: [{ harness: "claude", from: "2026-02-01", transcriptsFrom: "2026-10-30", sessions: 18, prompts: 3, anchorShare: 0.5, vocab: { please: 0.2, thanks: 0.3 }, phrases: { absolutelyRight: 1 }, plain: 6, tokens: [520, 40, 110, 60] }],
  },
  {
    id: "one-pr", name: "One PR in the whole year", seed: 97, timeZone: "Pacific/Auckland",
    viewer: { login: "a-very-long-github-login-for-tests-0039", name: "Long Login" },
    description: "A single merged PR, to a private repo, from a user with a 39-character login.",
    exercises: ["\"1 PR\" grammar on every slide", "39-character login in the intro ring, footer and summary", "only private repos", "Small Batch, a Standard Issue card", "agent logs with no token usage in them, so no tokens slide"],
    prs: { n: 1, year: 2026, utcOffset: 13, months: [5, 5], mergeRate: 1, repos: [["quietco/internal-tools", 1, true]], signed: [[null, 1]], style: [["terse", 1]], reviewRate: 1 },
    agents: [{ harness: "codex", from: "2026-06-01", to: "2026-06-30", sessions: 3, prompts: 2, anchorShare: 1 }],
  },
  {
    id: "nothing-merged", name: "A year with nothing merged", seed: 101, timeZone: "Europe/Madrid",
    viewer: { login: "lucia-ferrer", name: "Lucía Ferrer" },
    description: "Six PRs opened, none merged: some closed, some still open.",
    exercises: ["\"0 PRs\" headline without NaN or empty charts", "no speed slide", "graveyard with a handful of stones"],
    prs: { n: 6, year: 2026, utcOffset: 1, mergeRate: 0, closeRate: 0.6, repos: [["upstream-org/big-oss", 1], ["lucia-ferrer/notes", 1]], signed: [[null, 1]], style: [["hand", 1]], reviewRate: 0.5 },
  },
  {
    id: "team-engineer", name: "Team engineer with PR templates", seed: 113, timeZone: "Europe/Paris",
    viewer: { login: "camille-roux", name: "Camille Roux" },
    description: "About 150 PRs to company repos with a checkbox-heavy template, writes by hand, reviews a lot, never ships on weekends, uses Codex.",
    exercises: ["template text left out of the slop count", "Code Critic and Off Switch traits", "only private repos", "Codex prompts with no signatures", "millions of tokens (days line)"],
    prs: { n: 150, year: 2026, utcOffset: 1, weekend: "never", repos: [["lumen-labs/platform", 6, true], ["lumen-labs/web-app", 4, true], ["lumen-labs/infra", 2, true]], signed: [[null, 1]],
      style: [["template", 4], ["hand", 1]], template: TEMPLATE, reviewRate: 0.95, reviewers: ["ines-b", "marc-delacroix-fontaine-beaumont-review", "yuki-t"], mergeHours: [3, 90], bots: [["sonarcloud[bot]", 0.4], ["vercel[bot]", 0.5]] },
    templates: { "lumen-labs/platform": [TEMPLATE], "lumen-labs/web-app": [TEMPLATE], "lumen-labs/infra": [TEMPLATE] }, reviewedCount: 410,
    agents: [{ harness: "codex", from: "2026-01-01", sessions: 140, prompts: 4, anchorShare: 0.5, vocab: { please: 0.3, thanks: 0.3 }, repeats: [["merci", 1], ["continue", 2]], repeatShare: 0.1, phrases: { goodCatch: 1 }, plain: 30, tokens: [14000, 1800, 0, 450] }],
  },
  {
    id: "bump-bot", name: "Automation-like account, past year", seed: 127, timeZone: "UTC", year: 2025,
    viewer: { login: "deps-o-matic", name: "Deps-o-matic" },
    description: "Thousands of dependency-bump PRs at every hour, rendered for 2025 with --year.",
    exercises: ["a past year (--year 2025)", "thousands of PRs in the calendar and clock", "Never Sleeps and Specialist traits", "graveyard +N more stone"],
    prs: { n: 3100, year: 2025, repos: Array.from({ length: 12 }, (_, i) => [`deps-o-matic/svc-${String(i + 1).padStart(2, "0")}`, 1]), types: [["chore", 97], ["fix", 2], ["revert", 1]],
      hours: Array.from({ length: 24 }, (_, h) => [h, 1]), weekend: 0.4, mergeRate: 0.86, closeRate: 1, mergeHours: [0.002, 3], size: [1, 30], delRatio: 1, style: [["none", 1]], reviewRate: 0.02, branchPrefix: "deps/" },
  },
  {
    id: "night-perfectionist", name: "Secret Rare night owl", seed: 131, timeZone: "America/Denver",
    viewer: { login: "ravi-night", name: "Ravi Iyer" },
    description: "Opens a third of his PRs between 2 and 5am, every one of them merged, almost every week, and nearly all are fixes. Earns Secret Rare under the README rules.",
    exercises: ["Secret Rare card treatment (tier 5)", "Night Shift + Perfect Run + Specialist", "a clock with most rays in the small hours"],
    prs: { n: 160, year: 2026, utcOffset: -7, mergeRate: 1, repos: [["ravi-night/lantern", 3], ["ravi-night/owlbear", 2]], types: [["fix", 95], ["feat", 5]],
      hours: [[2, 3], [3, 3], [4, 2], [13, 2], [22, 3], [23, 2]], signed: [["claude", 1], [null, 2]], style: [["terse", 1]] },
    agents: [{ harness: "claude", from: "2026-01-01", transcriptsFrom: "2026-10-01", sessions: 140, prompts: 4, anchorShare: 0.6, vocab: { wtf: 0.1, swears: 0.06, please: 0.05 }, repeats: [["again", 2]], repeatShare: 0.15, phrases: { absolutelyRight: 2 }, subagentRate: 0.2, hours: [[2, 3], [3, 3], [23, 2]], tokens: [11000000, 700, 500000, 40000] }],
  },
];
