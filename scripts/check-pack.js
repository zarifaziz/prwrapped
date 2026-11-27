// Refuses to publish if the npm tarball would contain anything personal (raw data, generated stories, env files).
import { execFileSync } from "node:child_process";
const files = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { encoding: "utf8" }))[0].files.map((f) => f.path);
const bad = files.filter((f) => /local\.json$|index\.html$|\.env|shipyear-out|^out\//.test(f));
if (bad.length) { console.error("Refusing to publish personal files:", bad); process.exit(1); }
console.log(`Pack check passed: ${files.length} files.`);
