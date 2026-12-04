# prwrapped

**Your year in pull requests and AI coding agents, as a story you can share.**

<img width="701" height="880" alt="CleanShot 2026-12-05 at 9 07 41 AM" src="https://github.com/user-attachments/assets/525f069a-c38d-4454-910f-db1bd979a085" />
<img width="706" height="882" alt="CleanShot 2026-12-05 at 9 07 51 AM" src="https://github.com/user-attachments/assets/6572a87e-331d-4f14-bb59-a15228dcc8a2" />

```sh
npx prwrapped
```

One command reads your GitHub pull requests and the coding-agent logs already on your machine (Claude Code, Codex, OpenCode, Pi and Amp). It opens a story of up to 16 slides in your browser, up to 17 with Roast on. Every slide is a 4:5 card, the shape X, LinkedIn and Instagram show uncropped, and has a **Share** button. The **Roast** button above the story swaps in sharper lines read from your own numbers and adds a closing slide of the worst of them; it starts off every time the page opens.

Nothing is uploaded. There is no server, no sign-up and no tracking.

## What's in your story

| Slide | Example |
| --- | --- |
| Who wrote your PRs | **85%** of your PRs had an AI agent in the loop |
| You vs your agent | `please` ×532, `wtf` ×77, most-typed prompt `yes` ×141, named after the agents you used |
| Token spend | **7,945,173,594** tokens read and written by your agents. At one token a metre, that is to the Moon and back 10 times |
| The skills that did the work | your most-used agent skills, credited to their publishers |
| The slop-o-meter | a periodic table of the tells in your PR descriptions: 1,253 em dashes, 412 arrows, 97 robot emoji. Verdict: Clanker. 9.2 tells per 1,000 words |
| Your PR reviewers | **71%** of your PR comments came from bots |
| Who reviewed you | the people who reviewed your PRs: alice on 223 of them, and you reviewed 31 of theirs |
| Your year in PRs | 806 PRs, 3.4 every working day. Drag across the weeks to zoom into any date range |
| PR personality | a trading card with a rarity tier: The Fixer, Uncommon |
| Biggest PR, speed, peak hour, repos, graveyard | +12,087 lines in one PR. You ship hardest at 3pm. 26 PRs never made it |

## How sharing works

Press **Share slide**. The slide is copied to your clipboard as a 1080×1350 image, and you get a button that opens an X post with matching text. Press <kbd>⌘</kbd> <kbd>V</kbd> (or <kbd>Ctrl</kbd> <kbd>V</kbd>) in the composer to attach the image. X's post link can only carry text, so this paste is the one manual step.

Every image carries your avatar, your handle and `npx prwrapped`.

## Requirements

- Node 18 or newer.
- A GitHub login. prwrapped uses the [GitHub CLI](https://cli.github.com) login if you have one (`gh auth login`). Otherwise set `GITHUB_TOKEN` to a token that can read your repositories.
- Optional: one or more coding agents. Without any, the agent slides are skipped. What each one gives the story:

| Agent | Prompts and words | Phrase count | Skills | Subagents | Tokens | Sessions and presence | PR signature |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Code | yes | yes | yes | yes | yes | yes | yes |
| Codex | yes | yes | yes | yes | yes (a total per thread) | yes | yes |
| OpenCode | yes | yes | yes | yes | yes | yes | yes (GitHub Action) |
| Pi | yes | yes | yes | no | yes | yes | no |
| Amp | no (kept on Amp's servers) | no | no | no | no (kept on Amp's servers) | session times | yes (commit trailers) |

## Privacy and security

prwrapped runs on strangers' machines and reads personal logs, so it is built to be boring about data.

**What it reads, all locally:**

- Your PRs for the year from the GitHub API: titles, descriptions, sizes, dates, commit messages, and who commented and reviewed (each login, and whether GitHub marks it as a user or an app). It does not fetch comment text.
- The authors of the PRs you reviewed this year, from one search of up to 1,000 PRs, so the reviewers slide can say how many of each reviewer's PRs you reviewed back. Like the reviewer logins, they are stored in `raw.local.json`.
- The PR template of each repo you opened PRs in (`pull_request_template.md` in the root, `docs/` or `.github/`, or `.github/PULL_REQUEST_TEMPLATE/`): one GraphQL query per 50 repos finds them and one per 50 files reads them. It is used only to leave template text out of the slop-o-meter, and never reaches the page.
- The file lists (paths and line counts) of your largest merged PRs, so the biggest PR slide counts only lines a person wrote: lockfiles, vendored, built and generated files, snapshots and data (JSON, CSV, text files and notebooks) are left out, and when the lists cannot prove which PR is biggest the slide shows raw line counts instead. The paths are kept in `raw.local.json` and never reach the page.
- Agent logs, streamed and parsed in memory: `~/.claude/history.jsonl` and `~/.claude/projects/**/*.jsonl` (Claude Code), `~/.codex/` session files and its SQLite thread store (Codex), `~/.local/share/opencode/` (OpenCode), `~/.pi/agent/sessions/` (Pi), and Amp's local history and thread logs under `~/.local/share/amp/` and `~/.cache/amp/`. Only typed prompts, times, folders, tool and skill names, subagent runs, a few assistant phrases and the token counts each reply was logged with are taken from them. What reaches the story is counts, dates, up to three vetted messages, and the names of your skills and custom commands. The messages are the prompts you typed most often, the first sent at least twice and the others at least five times. A message is kept only if it is at most 40 characters (line breaks count as spaces) of letters, spaces, apostrophes and `, . ! ?`, with no digits or other symbols, holds nothing that looks like a secret, token, email, URL or path, is not only a word the slide already counts (such as "thanks"), and holds none of the swears the slide counts. They are printed on the chat slide and in its share text, so read that slide before you share it. A skill or command name is shown only when the agent ran that skill or a skill folder or command file of that name is on disk, so typos and built-in commands stay out, and an unknown plugin's prefix is dropped: only the part after the last colon is shown (`acme-marketplace:release` and `acme-marketplace:tools:release` both show as `release`), and a name with nothing after its last colon is left out. Credential files such as Amp's `secrets.json` or Codex's `auth.json` are never opened. Coverage dates are printed as the logs give them, never a fixed window.
- `git remote get-url origin` and `git rev-parse --show-toplevel` on folders from those logs, to link prompts to repos and skills to their publishers. For this it also reads the folders that agent tool calls named (files read or edited, search paths, `cd` and `git -C` targets and absolute paths in shell commands). A repo inside another repo (a metarepo) counts for a session started in that outer repo only when such a call from a session started there reached into it. That list is learned from the logs that still exist (Claude Code keeps about 30 days of transcripts, and a run for a past year reads only that year's logs) and applied to the whole year, and those folders never reach the page. It never looks in your home folder itself, or in Documents, Desktop, Downloads, Library or other folders macOS guards.

**Where data goes:**

| Destination | What is sent |
| --- | --- |
| `api.github.com` | GraphQL queries with your token, and one check per third-party skill repo to see if it is public |
| `github.com`, `avatars.githubusercontent.com` | requests for your avatar, skill publishers' avatars and your top three reviewers' avatars (also on `--from-json` re-renders) |
| `fonts.googleapis.com`, `fonts.gstatic.com` | font requests when the story page opens |
| `x.com` | only when you press Open X post: the share text, in the URL of the new tab |

The story page's Content-Security-Policy blocks scripts, fetches, images and form posts to any other host.

**What it writes:** `~/.prwrapped/<year>/index.html` (the story) and `raw.local.json` (data for re-rendering, owner-only permissions). The folder holds a `.gitignore` of `*`, unless it already had a `.gitignore` of its own. That folder sits outside your repos, so nothing ends up in a commit.

**Private repos stay private.** Before the story is written, repo names, titles and URLs from private repos are removed. The one thing from private repos that does reach the page is your reviewers' GitHub handles and counts, shown on the reviewers slide in every mode, with no repo or title. Accounts GitHub marks as apps, and known bots, are left out, though a machine account registered as a user can still appear. A re-render from a `raw.local.json` saved by an older version shows no reviewers slide until the next fresh run. Folders, prompt text (beyond the vetted messages), tool and MCP server names, model names and skill paths never reach it. Skill and custom command names do, as described above, including skills kept in a private repo, because they are yours and you see the slide before you share it. Those skills, and skills from unknown plugins, are credited to "you", never to a private org or repo, and custom bots show as "a custom bot". Pass `--include-private` to keep private repo details in your own copy.

**Supply chain:** there are no runtime npm dependencies. The image exporter, [html-to-image](https://github.com/bubkoo/html-to-image) 1.11.11 (MIT), is vendored into `src/vendor/`, so no remote script runs on a page holding your data. Its SHA-256 is `0181b9a4ea3351540751b2e72b6baecb5c2297093fcb0bd2af94fc531cb0fbda`. Every subprocess (`git`, `gh`, `sqlite3` to read an agent's database on a Node without `node:sqlite`, and `open`, `xdg-open` or `explorer` to open the story) runs with an argument array, never a shell. git calls time out after 5 seconds and `gh auth token` after 10. `git`, `gh`, `open` and `xdg-open` are run by their full path, taken from the first `PATH` folder that is absolute, has no `node_modules` part and holds the program. Empty and relative entries are skipped, so Windows never runs a copy from the current folder and `npx` never runs one from a `node_modules/.bin` folder; any other folder on `PATH` is trusted, as your shell trusts it. On Windows only a `.com` or `.exe` file counts, and `explorer` comes from `%SystemRoot%`.

Found a problem? Please open a private security advisory on GitHub rather than a public issue.

## How the token count works

The token slide adds up the usage numbers your agents already wrote to their logs. Nothing is estimated, and no price is worked out: plans and model prices differ too much for a dollar figure to mean anything.

- **What is counted.** Every token the models read or wrote: tokens re-read from the prompt cache, new input (uncached input plus tokens written to the cache), and output (replies, reasoning and tool calls). Cache re-reads are most of any agent's total, because the model reads the whole conversation again on every turn, so the slide shows the split next to the headline.
- **Once each.** Claude Code writes one reply on several log lines and copies lines into resumed and subagent transcripts. A reply is counted once, by its message id. Codex logs a running total per thread, so the growth of that total is counted, never the sum of the log lines. Subagent runs are counted once, as their own usage.
- **No split.** Codex's current store keeps one total per thread, with no split into cache, input and output. Those tokens are in the headline and shown as "No split in the logs". A thread there is counted whole on the day it started.
- **The window is the logs' own.** The slide prints the day the count starts. Claude Code deletes transcripts after about 30 days unless `cleanupPeriodDays` says otherwise, so its count usually covers weeks, not the year. When your agents' logs start on different days, each agent's own start day is printed.
- **Not counted.** Amp (usage stays on its servers), Codex sessions that exist only as compressed archives (`.jsonl.zst`), a thread in Codex's current store that started before 1 Jan (one that started this year is counted whole, to its end; a thread kept in a rollout file counts only what it used during the year), and anything an agent did on another machine.

The comparison under the count is one of seven set lines, picked by the size of the count. Each pictures one token per metre, per second or per year, so none depends on how many words a token is. Multiples are rounded down.

| Tokens | Line | Figure used | Source |
| --- | --- | --- | --- |
| under 400 | less than one lap of a running track | 400 m | World Athletics, standard outdoor track, lane 1 |
| 400 to 42,194 | laps of a running track, at one token a metre | 400 m | as above |
| 42,195 to 999,999 | marathons, at one token a metre | 42,195 m | World Athletics Technical Rules |
| 1,000,000 to 40,075,016 | full days to read out, at one token a second | 86,400 s in a day | |
| 40,075,017 to 768,799,999 | laps of the Earth, at one token a metre | 40,075,017 m | equatorial circumference of the WGS 84 ellipsoid |
| 768,800,000 to 13,999,999,999 | trips to the Moon and back, at one token a metre | 2 × 384,400 km | NASA, average Earth to Moon distance |
| 14,000,000,000 and up | tokens for every year since the Big Bang | 14 billion years | upper bound on the 13.787 ± 0.020 billion years of Planck 2018 |

## How rarity works

The persona is your most common PR type when it covers at least 20% of your PRs, read from conventional prefixes (`fix:`), area tags (`[ui] `, `editor: `) and common verbs at the start of titles ("Don't...", "Allow..."). Below 20% you are The All-Rounder; when no title fits a type you are The Wildcard.

The PR personality card carries a rarity tier, worked out from fixed rules on your own data:

1. Your PRs earn traits, such as Night Shift for opening at least 25% of them from 2 to 5am.
2. Each trait is worth 1, 2, 3 or 5 points. Worth more also needs more PRs over more weeks: 2 points need 10 PRs opened in 4 different weeks, 3 points need 20 in 6, and 5 points need 40 in 12.
3. Traits come in families, and a card keeps only the best trait from each family. Ties go to the trait listed first below.
4. The card shows its three best traits. Their points add up to a score from 1 to 15.
5. The score sets the tier. Nothing is random, and since no data leaves your machine, the card never claims how many people share it.

| Tier | Mark | Score |
| --- | --- | --- |
| Standard Issue | disc | 1 to 3 |
| Uncommon | diamond | 4 to 6 |
| Rare | one star | 7 to 9 |
| Holo | two stars | 10 to 12 |
| Secret Rare | three stars | 13 to 15 |

A Rare card needs at least one trait worth 3 or more, a Holo needs a 5-point trait, and a Secret Rare needs two 5-point traits and a third worth 3 or more.

| Trait | Family | Points | Earned when |
| --- | --- | --- | --- |
| Perfect Run | landed | 5 | every PR merged, and PRs opened in at least 80% of weeks |
| Flawless | landed | 3 | every PR merged |
| Cutting Room | landed | 2 | more PRs closed unmerged than merged |
| Blink Merge | pace | 2 | a PR merged under 10 seconds after it was opened |
| Express Lane | pace | 2 | 10 or more merges, with a median time to merge under 1 hour |
| Slow Cooker | pace | 2 | 10 or more merges, with a median time to merge of 72 hours or more |
| Night Shift | clock | 5 | at least 25% of PRs opened from 2 to 5am |
| Never Sleeps | clock | 3 | 100 or more PRs, with at least 2% of them opened in every hour of the day |
| Witching Hour | clock | 3 | at least 10% of PRs opened from 2 to 5am |
| Weekends Only | week | 5 | every PR opened on a Saturday or Sunday |
| Weekender | week | 2 | at least 40% of PRs opened on a Saturday or Sunday |
| Off Switch | week | 2 | 50 or more PRs, none opened on a weekend |
| Tourist | repos | 3 | at least one repo for every two PRs |
| Homebody | repos | 2 | 20 or more PRs, all in one repo |
| Nomad | repos | 2 | PRs in 25 or more repos |
| Demolisher | net | 5 | 40 or more merges that deleted at least twice the lines they added, with half or more of them deleting more than they added |
| Net Deleter | net | 3 | 20 or more merges that deleted more lines than they added, with half or more of them deleting more than they added |
| Ctrl+Z | undo | 2 | 3 or more revert PRs, and at least one PR in 20 a revert |
| Code Critic | review | 3 | reviewed 20 or more PRs, at least twice as many as you opened |
| Second Pair | review | 2 | reviewed 20 or more PRs, more than you opened |
| Solo Act | solo | 2 | 10 or more merges, at least 80% with no review from another person |
| Peer Reviewed | solo | 1 | 10 or more merges, at least 80% reviewed by another person |
| Ghostwritten | signed | 3 | every PR carries an agent signature |
| Collector | signed | 3 | 3 or more different agents each signed 3 or more PRs |
| Unsigned | signed | 1 | 10 or more PRs, none with an agent signature |
| Specialist | type | 3 | at least 90% of PRs share your persona's type (The Wildcard and The All-Rounder never count) |
| House Style | type | 2 | at least 60% of PRs share your persona's type (The Wildcard and The All-Rounder never count) |
| Blank Page | words | 2 | 20 or more PRs, under 5 description words per PR |
| Clean Prose | words | 2 | 2,000 or more description words, with no em dash |
| Iron Streak | rhythm | 3 | a merge every day for 30 or more days in a row |
| Metronome | rhythm | 2 | 25 or more PRs, opened in at least 70% of weeks |
| Small Batch | fallback | 1 | 1 to 24 PRs |
| Steady Hands | fallback | 1 | 25 or more PRs, and no trait worth 2 or more points |

Known limits:

- Hours and weekends follow your machine's time zone, and a weekend is Saturday and Sunday.
- Agent signatures are found in PR descriptions, branch names and the first commits, so a signature can be missed or matched by mistake.
- Only the first 20 reviews of a PR are read, and bots are recognised from a fixed list, so the review traits can be slightly off on very busy PRs.
- PRs opened by automation under your own account count as yours.
- A card is made from your own data on your own machine. Nothing verifies it.
- A story made early in the year sees fewer PRs, so the points floors are harder to reach.

## How agent detection works

A PR counts as **agent in the loop** when either of these is true:

1. **Signed by the agent.** The description or a commit carries a marker such as `Generated with Claude Code`, `Co-Authored-By: Claude` or Amp's `Amp-Thread-ID:` trailer, a commit comes from `opencode-agent[bot]`, or the branch starts with `claude/`, `codex/`, `opencode/`, `copilot/`, `cursor/` or `devin/`.
2. **You were prompting an agent there.** Any agent's logs show a prompt or a session start in that repo, or in a folder that contains it, within 2 hours before the PR was opened.

The second rule catches the PRs agents wrote after you turned their signatures off. Agent logs only go back so far, so PRs from before your logs begin can only count through rule 1.

## Skill publishers

The skills slide credits each skill to whoever published it:

- plugin skills (`superpowers:brainstorming`) go to the plugin's publisher. Other Claude Code plugins go to the GitHub repo their marketplace lists for them (`~/.claude/plugins/installed_plugins.json`, `known_marketplaces.json` and the marketplace's `marketplace.json`);
- known packs are recognised by their signature skills: [mattpocock/skills](https://github.com/mattpocock/skills), [obra/superpowers](https://github.com/obra/superpowers) and [anthropics/skills](https://github.com/anthropics/skills);
- skills installed with `npx skills` go to the GitHub repo its lockfile records: `~/.agents/.skill-lock.json` for skills in your home folder, a project's `skills-lock.json` for skills in that project;
- other skills are followed to the git repo they live in.

A skill is credited to a repo by name only if that repo is public; otherwise it shows as yours. The name of a plugin that is not a known pack is never shown, unless its public repo carries that name.

Publish a skill pack and want it recognised? Add it to `PACKS` in [`src/publishers.js`](src/publishers.js) and open a PR.

## Options

```text
npx prwrapped [options]

  --year 2025          a different year (default: this year)
  --no-agents          skip coding-agent logs
  --include-private    keep private repo titles and names in your own copy
  --out <dir>          where to write the story (default: ~/.prwrapped/<year>)
  --from-json <file>   re-render from a saved raw.local.json without calling GitHub
  --no-open            do not open the browser
```

## Development

```sh
git clone https://github.com/zarifaziz/prwrapped && cd prwrapped
node bin/prwrapped.js --no-open      # writes ~/.prwrapped/<year>/index.html
node --test                         # snapshot-style tests for the stats
node scripts/gallery.mjs            # renders made-up users to out/gallery/ (needs Chrome)
```

`src/stats.js` is pure: it turns raw PRs and log summaries into the story data, and the tests pin its exact output. `src/story.html` is the template, and the CLI fills it with that data.

## License

MIT
