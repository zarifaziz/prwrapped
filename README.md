# shipyear

Your year in pull requests, as a story you can share.

```
npx shipyear
```

It reads your PRs from GitHub using your `gh` login (or `GITHUB_TOKEN`), plus your Claude Code and Codex logs on this machine, then opens a 14-slide story in your browser. Slides are 4:5, the shape X, LinkedIn and Instagram show uncropped, and every slide has a Share button that saves it as a 1080×1350 image and opens a matching X post:

- how many PRs you opened and merged, and every merge on one skyline
- your PR personality (Fixer, Builder, Gardener...) and when you ship
- median time to merge, fastest and slowest PRs, your biggest PR
- how many of your PRs carry an AI agent's fingerprints (Claude Code, Codex, Copilot, Cursor, Devin)
- what you typed to Claude ("bro" ×13, your most-typed prompt), and how often it said "You're absolutely right"
- your most AI-sounding PR description, and how many em dashes you shipped
- bots vs humans in your review comments, and the PR graveyard

The last slide is a summary card. Every image carries your avatar, handle and `npx shipyear`.

## Privacy

Nothing leaves your machine. Titles and repo names from private repos are hidden in the story until you click "Private repos: hidden".

## Options

```
--year 2025        a different year
--no-agents        skip local Claude Code and Codex logs
--out dir          where to write the story (default ./shipyear-out)
--from-json file   re-render from a saved raw.local.json without calling GitHub
--no-open          do not open the browser
```
