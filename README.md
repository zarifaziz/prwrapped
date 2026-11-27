# shipyear

**Your year in pull requests and AI coding agents, as a story you can share.**

```sh
npx shipyear
```

One command reads your GitHub pull requests and the Claude Code and Codex logs already on your machine. It opens a 14-slide story in your browser. Every slide is a 4:5 card, the shape X, LinkedIn and Instagram show uncropped, and has a **Share** button.

Nothing is uploaded. There is no server, no sign-up and no tracking.

## What's in your story

| Slide | Example |
| --- | --- |
| Who wrote your PRs | **85%** of your PRs had an AI agent in the loop |
| You vs Claude | `please` ×532, `wtf` ×77, most-typed prompt `yes` ×141 |
| The skills that did the work | your most-used Claude Code skills, credited to their publishers |
| The slop-o-meter | **1,253** em dashes in your PR descriptions. Verdict: Clanker |
| Your PR reviewers | **71%** of your PR comments came from bots |
| Your year in PRs | 806 PRs, 3.4 every working day. Drag across the weeks to zoom into any date range |
| PR personality | a holographic trading card: The Fixer, Cyborg edition |
| Biggest PR, speed, peak hour, repos, graveyard | +441,207 lines in one PR. You ship hardest at 3pm. 26 PRs never made it |

## How sharing works

Press **Share slide**. The slide is copied to your clipboard as a 1080×1350 image, and you get a button that opens an X post with matching text. Press <kbd>⌘</kbd> <kbd>V</kbd> (or <kbd>Ctrl</kbd> <kbd>V</kbd>) in the composer to attach the image. X's post link can only carry text, so this paste is the one manual step.

Every image carries your avatar, your handle and `npx shipyear`.

## Requirements

- Node 18 or newer.
- A GitHub login. shipyear uses the [GitHub CLI](https://cli.github.com) login if you have one (`gh auth login`). Otherwise set `GITHUB_TOKEN` to a token that can read your repositories.
- Optional: Claude Code or Codex. Without them the agent slides are skipped.

## Privacy and security

shipyear runs on strangers' machines and reads personal logs, so it is built to be boring about data.

**What it reads, all locally:**

- Your PRs for the year from the GitHub API: titles, descriptions, sizes, dates, commit messages, and who commented. It does not fetch comment text.
- `~/.claude/history.jsonl`: the text, folder and time of each prompt. Prompts are counted for words like "please"; the one prompt you typed most often (up to 30 characters) appears on the chat slide. No other prompt text leaves this file.
- `~/.claude/projects/**/*.jsonl` (Claude Code transcripts), streamed line by line and matched only for tool names, skill names and the phrase "You're absolutely right".
- `~/.codex/sessions/<year>` and the year before, only the first line of each file (time, folder and subagent name).
- `git remote get-url origin` and `git rev-parse --show-toplevel` on folders from those logs, to link prompts to repos and skills to their publishers. For a repo that holds other repos (a metarepo), it also looks two folder levels down for the repos inside. It never looks in your home folder itself, or in Documents, Desktop, Downloads, Library or other folders macOS guards.

**Where data goes:**

| Destination | What is sent |
| --- | --- |
| `api.github.com` | GraphQL queries with your token, and one check per third-party skill repo to see if it is public |
| `github.com`, `avatars.githubusercontent.com` | requests for your avatar and skill publishers' avatars (also on `--from-json` re-renders) |
| `fonts.googleapis.com`, `fonts.gstatic.com` | font requests when the story page opens |
| `x.com` | only when you press Open X post: the share text, in the URL of the new tab |

The story page's Content-Security-Policy blocks scripts, fetches, images and form posts to any other host.

**What it writes:** `~/.shipyear/<year>/index.html` (the story) and `raw.local.json` (data for re-rendering, owner-only permissions). The folder holds a `.gitignore` of `*`. That folder sits outside your repos, so nothing ends up in a commit.

**Private repos stay private.** Before the story is written, titles, URLs and names from private repos are removed, and so are tool names, custom command names and raw skill lists from your agent logs, so `index.html` is safe to share. Skills from private repos or unknown plugins are credited to "you", and custom bots show as "a custom bot", never by a private org name. Pass `--include-private` to keep private repo details in your own copy.

**Supply chain:** there are no runtime npm dependencies. The image exporter, [html-to-image](https://github.com/bubkoo/html-to-image) 1.11.11 (MIT), is vendored into `src/vendor/`, so no remote script runs on a page holding your data. Its SHA-256 is `0181b9a4ea3351540751b2e72b6baecb5c2297093fcb0bd2af94fc531cb0fbda`. Every subprocess (`git`, `gh`, and `open`, `xdg-open` or `explorer` to open the story) runs with an argument array, never a shell, and git calls time out after 5 seconds.

Found a problem? Please open a private security advisory on GitHub rather than a public issue.

## How agent detection works

A PR counts as **agent in the loop** when either of these is true:

1. **Signed by the agent.** The description or a commit carries a marker such as `Generated with Claude Code` or `Co-Authored-By: Claude`, or the branch starts with `claude/`, `codex/`, `copilot/`, `cursor/` or `devin/`.
2. **You were prompting an agent there.** Your Claude Code or Codex logs show a prompt in that repo, or in a folder that contains it, within 8 hours before the PR was opened.

The second rule catches the PRs agents wrote after you turned their signatures off. Claude Code's history file only goes back so far, so PRs from before your logs begin can only count through rule 1.

## Skill publishers

The skills slide credits each skill to whoever published it, so pack authors get the shout-out:

- plugin skills (`superpowers:brainstorming`) go to the plugin's publisher;
- known packs are recognised by their signature skills: [mattpocock/skills](https://github.com/mattpocock/skills), [obra/superpowers](https://github.com/obra/superpowers) and [anthropics/skills](https://github.com/anthropics/skills);
- other skills are followed to the git repo they live in, and credited by name only if that repo is public.

Publish a skill pack and want it recognised? Add it to `PACKS` in [`src/publishers.js`](src/publishers.js) and open a PR.

## Options

```text
npx shipyear [options]

  --year 2025          a different year (default: this year)
  --no-agents          skip Claude Code and Codex logs
  --include-private    keep private repo titles and names in your own copy
  --out <dir>          where to write the story (default: ~/.shipyear/<year>)
  --from-json <file>   re-render from a saved raw.local.json without calling GitHub
  --no-open            do not open the browser
```

## Development

```sh
git clone https://github.com/zarifaziz/shipyear && cd shipyear
node bin/shipyear.js --no-open      # writes ~/.shipyear/<year>/index.html
node --test                         # snapshot-style tests for the stats
```

`src/stats.js` is pure: it turns raw PRs and log summaries into the story data, and the tests pin its exact output. `src/story.html` is the template, and the CLI fills it with that data.

## License

MIT
