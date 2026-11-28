// Refuses to publish if the npm tarball would contain anything personal (raw data, generated stories, env files)
// or dev-only code (the scenario gallery and its made-up logs, tests).
import { execFileSync } from "node:child_process";
const files = JSON.parse(execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["pack", "--dry-run", "--json"], { encoding: "utf8", shell: process.platform === "win32" }))[0].files.map((f) => f.path);
const bad = files.filter((f) => /local\.json$|index\.html$|\.env|prwrapped-out|^out\/|^scripts\/|^test\//.test(f));
if (bad.length) { console.error("Refusing to publish personal files:", bad); process.exit(1); }
console.log(`Pack check passed: ${files.length} files.`);
