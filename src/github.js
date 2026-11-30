import { execFileSync } from "node:child_process";
import { program } from "./program.js";
import { yearStart, inYear, biggestOf } from "./stats.js";

export function getToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  try {
    return execFileSync(program("gh"), ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 }).trim();
  } catch {
    return null;
  }
}

async function gql(token, query, variables, attempt = 0, { retry = true } = {}) {
  let res;
  try {
    res = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json", "User-Agent": "prwrapped" },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (e) {
    if (retry && attempt < 3) return gql(token, query, variables, attempt + 1);
    throw new Error(`Could not reach GitHub: ${e.message}`);
  }
  if (res.status === 401) throw new Error("GitHub rejected the token. Run `gh auth login` again, or check GITHUB_TOKEN.");
  // Search returns 502s under heavy nested queries and 403s for secondary rate limits; both pass on a later retry.
  if (retry && (res.status >= 500 || res.status === 403 || res.status === 429) && attempt < 5) {
    const wait = Number(res.headers.get("retry-after")) * 1000 || 1500 * 2 ** attempt;
    await new Promise((r) => setTimeout(r, Math.min(wait, 60000)));
    return gql(token, query, variables, attempt + 1);
  }
  const json = await res.json().catch(() => ({}));
  // Orgs with SAML enforcement return partial data plus errors; keep what came back.
  if (!json.data) throw new Error(json.errors?.map((e) => e.message).join("; ") || `GitHub returned HTTP ${res.status}`);
  return json.data;
}

const PR_FIELDS = `
  ... on PullRequest {
    number title body url createdAt mergedAt closedAt state additions deletions changedFiles headRefName
    repository { nameWithOwner isPrivate }
    commits(first: 10) { totalCount nodes { commit { message author { user { login } } committer { user { login } } } } }
    comments(first: 40) { totalCount nodes { author { __typename login } } }
    reviews(first: 20) { totalCount nodes { author { __typename login } state } }
  }`;

const SEARCH = `query($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 25, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ${PR_FIELDS} }
  }
}`;

const iso = (d) => d.toISOString().slice(0, 10);
// Search also takes a time, which the review count uses because it cannot be cut to the user's year afterwards.
const at = (t) => new Date(t).toISOString().slice(0, 19) + "Z";

async function searchRange(token, login, from, to, onPage) {
  const q = `author:${login} is:pr created:${iso(from)}..${iso(to)}`;
  const first = await gql(token, SEARCH, { q, after: null });
  // GitHub search caps at 1,000 results, so split busy ranges in half until each fits.
  if (first.search.issueCount > 1000 && to - from > 86400000) {
    const mid = new Date(from.getTime() + Math.floor((to - from) / 2 / 86400000) * 86400000);
    const next = new Date(mid.getTime() + 86400000);
    return [...(await searchRange(token, login, from, mid, onPage)), ...(await searchRange(token, login, next, to, onPage))];
  }
  const out = [...first.search.nodes];
  onPage(out.length);
  let page = first.search;
  while (page.pageInfo.hasNextPage) {
    page = (await gql(token, SEARCH, { q, after: page.pageInfo.endCursor })).search;
    out.push(...page.nodes);
    onPage(page.nodes.length);
  }
  return out;
}

const AUTHORS = `query($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 100, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { author { __typename login } } }
  }
}`;

// How many PRs by each user the viewer reviewed in range, or null when the list may be incomplete: past the search's
// 1,000-result cap, after a page fails twice, or with fewer PRs back than the search counted (orgs with SAML
// enforcement return null nodes). Never throws, and never backs off for long: a secondary rate limit is likely here.
export async function reviewedAuthors(token, login, range, { wait = 2000 } = {}) {
  const q = `reviewed-by:${login} -author:${login} is:pr created:${range}`;
  const ask = (after) => gql(token, AUTHORS, { q, after }, 0, { retry: false }).then((d) => d.search);
  const page = (after) => ask(after).catch(() => new Promise((r) => setTimeout(r, wait)).then(() => ask(after))).catch(() => null);
  const out = Object.create(null);
  let seen = 0, total = null, after = null;
  for (let i = 0; i < 10; i++) {
    const s = await page(after);
    if (!Array.isArray(s?.nodes) || !Number.isInteger(s.issueCount)) return null;
    total ??= s.issueCount;
    if (total > 1000) return null;
    for (const n of s.nodes) {
      if (n) seen++;
      if (n?.author?.__typename === "User" && typeof n.author.login === "string") out[n.author.login] = (out[n.author.login] || 0) + 1;
    }
    if (!s.pageInfo?.hasNextPage) break;
    after = s.pageInfo.endCursor;
  }
  return seen < total ? null : out;
}

const TEMPLATE_FILE = /^pull_request_template\.md$/i;
const TEMPLATE_DIR = /^pull_request_template$/i;
const BATCH = 50;
const vars = (pairs) => `(${Object.keys(pairs).map((k) => `$${k}: String!`).join(", ")})`;

// Each repo's PR templates, keyed "owner/name", so the slop count can leave template text out.
// One query lists the folders GitHub reads templates from and one reads the files found, per 50 repos.
// A repo that is gone, unreadable or erroring has no template; this never fails the run.
export async function fetchTemplates(token, repos) {
  const paths = [];
  for (let i = 0; i < repos.length; i += BATCH) {
    const chunk = repos.slice(i, i + BATCH), v = {};
    const body = chunk.map((r, j) => {
      [v[`o${j}`], v[`n${j}`]] = r.split("/");
      return `r${j}: repository(owner: $o${j}, name: $n${j}) {
        root: object(expression: "HEAD:") { ...T }
        docs: object(expression: "HEAD:docs") { ...T }
        gh: object(expression: "HEAD:.github") { ... on Tree { entries { name type object { ...T } } } }
      }`;
    }).join("\n");
    const data = await gql(token, `query${vars(v)} { ${body} } fragment T on Tree { entries { name type } }`, v).catch(() => ({}));
    chunk.forEach((repo, j) => {
      const r = data[`r${j}`];
      const blobs = (tree, dir) => (tree?.entries || []).filter((e) => e.type === "blob" && TEMPLATE_FILE.test(e.name)).map((e) => dir + e.name);
      const found = [...blobs(r?.root, ""), ...blobs(r?.docs, "docs/"), ...blobs(r?.gh, ".github/")];
      for (const d of r?.gh?.entries || []) {
        if (d.type === "tree" && TEMPLATE_DIR.test(d.name)) found.push(...(d.object?.entries || []).filter((e) => e.type === "blob" && /\.md$/i.test(e.name)).map((e) => `.github/${d.name}/${e.name}`));
      }
      for (const path of found) paths.push({ repo, path });
    });
  }
  const out = {};
  for (let i = 0; i < paths.length; i += BATCH) {
    const chunk = paths.slice(i, i + BATCH), v = {};
    const body = chunk.map(({ repo, path }, j) => {
      [v[`o${j}`], v[`n${j}`]] = repo.split("/");
      v[`e${j}`] = `HEAD:${path}`;
      return `f${j}: repository(owner: $o${j}, name: $n${j}) { object(expression: $e${j}) { ... on Blob { text } } }`;
    }).join("\n");
    const data = await gql(token, `query${vars(v)} { ${body} }`, v).catch(() => ({}));
    chunk.forEach(({ repo }, j) => {
      const text = data[`f${j}`]?.object?.text;
      if (text) (out[repo] ||= []).push(text);
    });
  }
  return out;
}

const FILE_BATCH = 10;

// Reads file lists, 100 files per PR per query, for the merged PRs that could still be the biggest on hand-written
// lines, until biggestOf proves one, the PR leading the rest cannot be read further, or budget or time runs out. Sets
// files and filesComplete on the PRs it reads. Any failure just stops reading, so the slide falls back to raw lines.
export async function fetchBiggestFiles(token, merged, { budget = 40, deadlineMs = 60000 } = {}) {
  const end = Date.now() + deadlineMs, cursors = new Map(), unreadable = new Set();
  const readable = (p) => !unreadable.has(p) && p.filesComplete !== true;
  for (let sent = 0; sent < budget && Date.now() < end; sent++) {
    const { blockers } = biggestOf(merged);
    // Nothing below the top blocker can beat its bound, so when it cannot be read no proof is possible.
    if (!blockers.length || !readable(blockers[0])) return;
    const batch = blockers.filter(readable).slice(0, FILE_BATCH), v = {};
    const body = batch.map((p, j) => {
      [v[`o${j}`], v[`n${j}`]] = p.repository.nameWithOwner.split("/");
      v[`i${j}`] = p.number;
      v[`a${j}`] = cursors.get(p) ?? null;
      return `p${j}: repository(owner: $o${j}, name: $n${j}) { pullRequest(number: $i${j}) { files(first: 100, after: $a${j}) { pageInfo { hasNextPage endCursor } nodes { path additions deletions } } } }`;
    }).join("\n");
    const decl = batch.map((_, j) => `$o${j}: String!, $n${j}: String!, $i${j}: Int!, $a${j}: String`).join(", ");
    let data;
    try { data = await gql(token, `query(${decl}) { ${body} }`, v, 0, { retry: false }); } catch { return; }
    batch.forEach((p, j) => {
      const f = data[`p${j}`]?.pullRequest?.files;
      const whole = (n) => typeof n?.path === "string" && Number.isInteger(n.additions) && Number.isInteger(n.deletions);
      if (!Array.isArray(f?.nodes) || !f.nodes.every(whole) || !f.pageInfo || (f.pageInfo.hasNextPage && !f.pageInfo.endCursor)) return unreadable.add(p);
      p.files = [...(p.files || []), ...f.nodes];
      p.filesComplete = !f.pageInfo.hasNextPage;
      cursors.set(p, f.pageInfo.endCursor);
    });
  }
}

// Search days are UTC days, and a year on the user's clock starts up to 14 hours either side of UTC's, so the PR
// search takes a day more at each end and buildStory keeps the user's own year.
export async function fetchGitHub(token, year, onProgress = () => {}, timeZone = "UTC") {
  const { viewer } = await gql(token, `query { viewer { login name avatarUrl } }`, {});
  const months = Array.from({ length: 12 }, (_, m) => [new Date(Date.UTC(year, m, m ? 1 : 0)), new Date(Date.UTC(year, m + 1, m === 11 ? 1 : 0))]);
  let fetched = 0;
  const tick = (n) => onProgress((fetched += n));
  const prs = [];
  // Three months at a time keeps under GitHub's secondary rate limit for concurrent requests.
  for (let i = 0; i < months.length; i += 3) {
    const chunk = await Promise.all(months.slice(i, i + 3).map(([a, b]) => searchRange(token, viewer.login, a, b, tick)));
    prs.push(...chunk.flat());
  }
  const range = `${at(yearStart(year, timeZone))}..${at(yearStart(year + 1, timeZone) - 1000)}`;
  const reviewed = await gql(
    token,
    `query($q: String!) { search(query: $q, type: ISSUE, first: 1) { issueCount } }`,
    { q: `reviewed-by:${viewer.login} -author:${viewer.login} is:pr created:${range}` },
  );
  const seen = new Set();
  const unique = prs.filter((p) => p && p.url && !seen.has(p.url) && seen.add(p.url));
  await fetchBiggestFiles(token, unique.filter((p) => p.mergedAt && inYear(p, year, timeZone)));
  const templates = await fetchTemplates(token, [...new Set(unique.map((p) => p.repository.nameWithOwner))]);
  // Last, so its pages cannot rate-limit the file-list reads, which stop at their first error.
  const authors = await reviewedAuthors(token, viewer.login, range);
  return { viewer, prs: unique, reviewedCount: reviewed.search.issueCount, templates, reviewedAuthors: authors };
}
