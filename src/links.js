// Links the story page may show, built from package.json so a renamed or moved repo needs no template change.
// Anything other than a plain https://github.com/<owner>/<repo> homepage gives no link at all.
const REPO = /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
// GitHub's anchor for the README heading "How rarity works".
export const RARITY_ANCHOR = "how-rarity-works";

export function storyLinks(pkg) {
  const repo = typeof pkg?.homepage === "string" ? pkg.homepage.split("#")[0] : "";
  return REPO.test(repo) ? { rarity: `${repo}#${RARITY_ANCHOR}` } : {};
}
