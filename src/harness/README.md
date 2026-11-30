# Harness adapters

A harness is a coding agent that leaves logs on your machine (Claude Code, Codex, OpenCode, Pi, Amp).
Each gets an adapter that turns its logs into one shared shape, so the story never needs to know how
a harness stores anything.

## The adapter contract

```js
export const id = "pi";                 // short, lowercase, stable
export const name = "Pi";               // what the slides print
export const signatures = [];           // PR attribution patterns, see below
export function detect({ home, env }) {} // true if this machine has the harness's logs
export async function read({ home, env, since, until }) {} // returns a result
```

`since` and `until` are epoch ms; the adapter drops everything outside them. Tests pass a fake `home`.

## The result

All times are epoch ms. `newResult(id, name)` in `common.js` builds the empty shape.

```js
{
  harness: "pi", name: "Pi",
  coverage: { promptsSince, promptsUntil, toolsSince, toolsUntil }, // first and last time actually found, or null
  sessions:  [{ id, cwd, branch, start, end, parentId, model }],   // parentId set for subagent or forked sessions
  prompts:   [{ t, sessionId, cwd, text, images }],               // typed by the human only
  toolCalls: [{ t, sessionId, name }],                            // name passed through toolName()
  skills:    [{ t, name, by: "user" | "agent", path }],
  commands:  [{ t, name }],                                       // slash or custom commands, when recorded
  subagents: [{ t, sessionId, type }],                            // sessionId is the parent session
  tokens:    [{ t, sessionId, input, output, cacheRead, cacheWrite, unsplit }], // one row per session that logged usage
  touched:   [{ cwd, dir }],                                      // folders tool calls named, by session start folder
  phrases:   { absolutelyRight, youreRight, greatQuestion, goodCatch }, // counts in assistant text
  notes:     ["Pi does not record git branches, ..."],            // what this harness cannot provide
}
```

A session counts when any part of it is in the window. **Coverage.** Harnesses keep different amounts of history (Claude Code deletes transcripts after
30 days by default), so the slides print `coverage` dates, never a fixed "30 days". `prompts*`
covers what the human typed; `tools*` covers what the agent did.

**Tokens.** Whole-number counts the harness logged, never an estimate; a harness that logs none (Amp) has no rows.
`t` is the first counted reply (the thread's start for a Codex SQLite thread, which has one total and is counted
whole when it started inside the window). `tokensSince` in the options starts the token count later than `since`,
for a caller that reads from before its period. `input` is uncached input, `cacheRead` and `cacheWrite` are the prompt cache, `output`
includes reasoning, and `unsplit` holds tokens a harness reports only as a total (Codex's SQLite store keeps one number
per thread). The five add up to the session's total. Count each model reply once: Claude Code repeats a reply's usage
on every line it writes for it and in resumed, forked and subagent transcripts, so replies are keyed by message id and
take the largest value seen per field; Codex logs running totals, so only their growth counts. Pass every number
through `tok()`, which turns anything but a positive whole number into 0.

**Touched.** Unique pairs of a session's start folder (`cwd`, the folder its presence event carries) and a folder
one of its tool calls named (`dir`), recorded with `touch()` from log lines inside the read window, so a past year's
run learns only from that year's logs. A file path gives its folder; a search path, a call's own working folder, a
`cd` or `git -C` target and any absolute shell argument are taken as folders. Relative paths resolve against the
folder the call ran in when the harness records one (a Claude Code line's `cwd`, a Codex call's `workdir` or
`cwd`), else the session's. Shell parsing is only that: one level of quotes off, a leading `~` expanded, anything
holding `$`, a backtick or `(` skipped, and `cd -` and a bare `cd` ignored. A command splits on `;`, `&&`, `||`
and newlines outside quotes (a backslash keeps the next character, except inside single quotes), stops at the first `<<` outside quotes, and
drops the rest of a line from a `#` that starts a word.
Only the first 4,096 characters of a command are read, without the part the cut falls in, and 16 `cd` or `git -C`
targets; a folder over 1,024 characters or 40 levels is skipped; and each harness keeps at most 20,000 unique
pairs of session folder and folder, with a note when it drops more. Fields per harness: Claude Code
`file_path`, `notebook_path`, `path` and `Bash` `command`; Codex SQLite `commandExecution` `command` and `cwd` and
`fileChange` `changes[].path`, rollouts `exec_command` `cmd` and `workdir` and `apply_patch` headers;
OpenCode `state.input` `filePath`, `path`, `workdir`, `patchText` and the shell `command`, in all three eras; Pi
`arguments.path` (a file for `read`, `edit` and `write`) and `bash` `command`. Amp records no folder for its tool
calls, so it has none; a session started in a parent still gets the repos the other harnesses learned for it.

**Prompts.** Only text the person typed. Leave out text the harness injects (AGENTS.md, environment
blocks, compaction summaries, synthetic parts), briefs a parent agent sends a subagent, and prompts a
script sends (`codex exec`). Strip wrappers around typed text: Pi saves `/skill:tdd fix it` as
`<skill name="tdd" location="...">...</skill>\n\nfix it`, which becomes a user skill use plus the prompt `fix it`.

**Tool names.** `toolName()` gives each tool one name across harnesses: `Bash`, `bash`, `exec_command`
become `shell`; `Task`, `spawn_agent` become `subagent`. Every MCP tool (any name containing `__`, such as
`mcp__<server>__<tool>`, and Codex's `mcpToolCall` items) becomes `mcp`. OpenCode saves MCP tools as
`<server>_<tool>`, which cannot be told apart from a built-in such as `apply_patch`, so those pass through
unchanged, as do other unknown names (plugins, Codex dynamic tools, Pi extensions). Neither `toolName()` nor
`safeName()` removes those server prefixes, so a tool name can carry a private server's name: tool names are
only ever counted, never printed.

**Names.** Skill, command and subagent names come from logs, so each goes through `nameOf(r, name)`, which
keeps it only if `safeName()` accepts it (`/^[\w.:-]{1,64}$/`, not starting with `.` and without `..`, so
`tdd` and `plugin:review` pass and `<img src=x>`, a path, an email or a sentence does not). A dropped name is
counted in one note ("2 names were skipped ..."). Model names are not filtered (a fine-tune id can carry an
org name), so they are never printed.

**Phrases.** `countPhrases(text, r.phrases)` counts each phrase in `PHRASES` as a case-insensitive
substring (curly apostrophes count too). Only assistant text, never thinking or tool input. For a
SQLite store, `phraseSql(column)` counts the same way inside the query, so the text stays in the DB.

**Signatures.** PR attribution patterns, joined into `SIGNATURES` by `index.js`. `where` is `"text"`
(PR body or commit message), `"branch"` or `"committer"`: `{ where: "branch", re: /^codex\// }`. A signature marked
`weak: true` (the bare word "codex" in the text) names its agent only when no other signature of any agent matches.

## Running them

```js
const all = merge(await readAll({ home: os.homedir(), env: process.env, since, until }));
all.main;      // "claude": the harness with the most typed prompts; all.harnesses lists the rest
all.prompts[0]; // { harness: "codex", t, sessionId, cwd, text, images }
```

`readAll` never throws: a harness that fails comes back empty with a note like
"OpenCode logs could not be read (TypeError)." Inside an adapter, one unreadable or vanished file is skipped
and counted ("3 files could not be read."), and a SQLite store that fails leaves the other stores read. Only
file system errors (`ENOENT`, `EACCES`, `EISDIR`, ...) are counted that way; any other error is a bug and
fails the adapter, so it shows up. A log record whose fields have unexpected types is skipped, not fatal, and
so is a file over 2 GiB or a line too long for a string.

## Wiring rules

For whoever connects these results to the HTML story:

- Reduce to aggregates in Node. Never pass `merge()` output, `prompts`, `sessions`, `skills[].path` or raw
  `notes` to the page; pass counts, dates and the few strings a slide prints.
- Skill paths become bare names (`/home/me/.codex/skills/tdd/SKILL.md` becomes `tdd`).
- A typed `/name` joins the skills board only when the agents ran a skill of that name or a skill folder or
  custom command file of that name exists (`onDisk()` in `src/publishers.js`). An unknown plugin's prefix is
  never shown: only the part after the last colon is printed, so `acme-marketplace:release` and `acme-marketplace:tools:release` are both `release`, and a name with nothing after its last colon is left out (`shownName()`).
- Names from logs (skills, commands, tools, subagent types, models) can name private things or carry markup a
  prompt-injected repo steered the model into writing. Skill, command and subagent names have already passed
  `safeName()`, and MCP tools are already `mcp`; any other name from a log goes through `safeName()` before it
  is printed. Every name must still be HTML-escaped on the page.
- The up to three messages shown on a slide (the most-repeated short messages; the first sent at least twice,
  the others at least five times) are picked in Node by `topRepeats()` in
  `src/agents.js`, after leaving out `!` and `#` input and after redaction. Redaction drops a message, it does not edit it: a message is left out
  if it is longer than 40 characters, holds anything but letters, spaces, apostrophes and `, . ! ?` (so no
  digit or other symbol), or contains anything that looks like a secret or token (`sk-...`, `ghp_...`, a long
  run of letters), an email address, a URL or a file path. A message that is only a word the slide already counts
  (`please`, `thanks`, `wtf`, `bro`) or that holds a swear is also left out. If no message passes, the slide
  shows its other bubbles without one.
- Count names (tools, skills, commands, agents, harnesses) in a `Map`, never a plain object: `constructor`
  or `__proto__` can be a name in a log.
- Print `coverage` dates, never a fixed window such as "30 days".
- `touched` folders are used only to map sessions to repos in `src/presence.js`. They never reach the page, a note,
  an error message or `raw.local.json`.
- Token rows reach the page as sums, the names of the harnesses that logged them and their start days. No dollar
  amount is ever derived from them, and model names stay out.

## Privacy rules

- Read only documented log locations. Never open credential files (`auth.json`, `secrets.json`).
  In SQLite, select only the columns you need.
- No network calls and no harness CLIs. A subprocess (only `sqlite3`) gets an argument array, a
  timeout and no shell.
- Prompt text stays in memory: never log it, put it in a note or put it in an error. The only disk writes
  are in the private SQLite folder described below: the database copies and, when the `sqlite3` tool reads
  them, its query results (`out.json`), which can hold prompt text. Both are deleted with the folder.
- Stream big logs line by line with `lines(file)`.
- Scan folders with `listFiles(dir, ext, since, home, r)`: after resolving symlinks it refuses home,
  anything above it, and folders macOS guards (Documents, Desktop, Downloads, Library, ..., in any
  case). It does not follow symlinks inside the folder and stops at 10 levels or 100,000 entries, with
  a note. Check a folder taken from an env var with `safeDir` before reading anything in it, and a file
  path with `safeFile`.
- Read files through `eachFile(r, files, fn)` so one bad file is counted, not fatal. Every log folder,
  including OpenCode's JSON-era storage and Amp's thread folders, is listed with `listFiles`.
- Ids from log content must match `/^[\w-]+$/` before they are joined into a path.
- Open SQLite with `openSqlite(path)`. It copies the database and its `-wal` into a fresh 0700 folder
  under the system temp folder and reads the copy (`node:sqlite` when Node has it, unflagged from 22.13
  and 23.4, else the `sqlite3` tool, 3.33 or later, with an empty init file; never the tool on Windows,
  where a `sqlite3.exe` in the current folder would run first). If the database changed (size or mtime) or
  its WAL restarted (the salt in the WAL header) while it was copied, the copy is taken again, up to 3 times,
  then the store is reported as busy. The folder is deleted on `close()`, on failure, on exit, and on SIGINT,
  SIGTERM or SIGHUP. After a signal the folder is always deleted; the signal is then raised again so the
  process ends from it, but only when no other listener for it is left. A folder a
  crash still left behind is deleted by the next run once it is over an hour old. `close()` never throws. Nothing is created or changed next to the
  user's database. Databases over 1 GB are skipped with a note (`sqliteNote`).
- In SQL, wrap every JSON column in `json()` from `sqlite.js` before `json_extract` or `json_each`, so a row
  holding invalid JSON is skipped instead of failing the whole query.

## Add a harness

1. Create `src/harness/<id>.js` with the five exports. A tiny one, for a harness that writes one
   JSONL file per session with `{ type: "user" | "assistant", time, text, tools }` lines:

```js
import { existsSync } from "node:fs";
import { join, basename } from "node:path";
import { newResult, finish, cover, window, within, overlaps, parse, lines, listFiles, eachFile, countPhrases, toolName } from "./common.js";

export const id = "toy", name = "Toy", signatures = [{ where: "branch", re: /^toy\// }];
const dir = ({ home }) => join(home, ".toy", "sessions");
export const detect = (opts) => existsSync(dir(opts));

export async function read(opts) {
  const w = window(opts), r = newResult(id, name);
  await eachFile(r, listFiles(dir(opts), ".jsonl", w.since, opts.home, r), async (f) => {
    const s = { id: basename(f, ".jsonl"), cwd: null, branch: null, start: null, end: null, parentId: null, model: null };
    for await (const line of lines(f)) {
      const e = parse(line);
      if (typeof e?.time !== "number") continue;
      s.start ??= e.time; s.end = e.time;
      if (!within(e.time, w)) continue;
      cover(r, e.type === "user" ? "prompts" : "tools", e.time);
      if (e.type === "user" && typeof e.text === "string") r.prompts.push({ t: e.time, sessionId: s.id, cwd: null, text: e.text, images: 0 });
      else countPhrases(e.text, r.phrases);
      for (const n of Array.isArray(e.tools) ? e.tools : []) r.toolCalls.push({ t: e.time, sessionId: s.id, name: toolName(n) });
    }
    if (overlaps(s, w)) r.sessions.push(s);
  });
  r.notes.push("Toy does not record git branches.");
  return finish(r);
}
```

2. Add it to `ADAPTERS` in `index.js`.
3. Add `test/harness/fixtures/<id>.js` writing made-up logs with real field names into a temp home,
   and `test/harness/<id>.test.js` comparing the whole `read()` result with `assert.deepEqual`.
   Cover every case you filter, then remove each filter once and check a test fails.
