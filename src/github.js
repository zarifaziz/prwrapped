import { execFileSync } from "node:child_process";

export function getToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

async function gql(token, query, variables, attempt = 0) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json", "User-Agent": "shipyear" },
    body: JSON.stringify({ query, variables }),
  });
  // GitHub's search API returns 502s under heavy nested queries; a smaller retry usually passes.
  if ((res.status >= 500 || res.status === 403) && attempt < 5) {
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    return gql(token, query, variables, attempt + 1);
  }
  const json = await res.json();
  if (json.errors) throw new Error(json.errors.map((e) => e.message).join("; "));
  return json.data;
}

const PR_FIELDS = `
  ... on PullRequest {
    number title body url createdAt mergedAt closedAt state additions deletions changedFiles headRefName
    repository { nameWithOwner isPrivate }
    commits(first: 10) { totalCount nodes { commit { message } } }
    comments(first: 40) { totalCount nodes { author { login } body } }
    reviews(first: 20) { totalCount nodes { author { login } state body } }
  }`;

const SEARCH = `query($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 25, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ${PR_FIELDS} }
  }
}`;

const iso = (d) => d.toISOString().slice(0, 10);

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

export async function fetchGitHub(token, year, onProgress = () => {}) {
  const { viewer } = await gql(token, `query { viewer { login name avatarUrl } }`, {});
  const months = Array.from({ length: 12 }, (_, m) => [new Date(Date.UTC(year, m, 1)), new Date(Date.UTC(year, m + 1, 0))]);
  let fetched = 0;
  const tick = (n) => onProgress((fetched += n));
  const prs = [];
  // Three months at a time keeps under GitHub's secondary rate limit for concurrent requests.
  for (let i = 0; i < months.length; i += 3) {
    const chunk = await Promise.all(months.slice(i, i + 3).map(([a, b]) => searchRange(token, viewer.login, a, b, tick)));
    prs.push(...chunk.flat());
  }
  const reviewed = await gql(
    token,
    `query($q: String!) { search(query: $q, type: ISSUE, first: 1) { issueCount } }`,
    { q: `reviewed-by:${viewer.login} -author:${viewer.login} is:pr created:${year}-01-01..${year}-12-31` },
  );
  const seen = new Set();
  const unique = prs.filter((p) => p && p.url && !seen.has(p.url) && seen.add(p.url));
  return { viewer, prs: unique, reviewedCount: reviewed.search.issueCount };
}
