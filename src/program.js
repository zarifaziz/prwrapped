// The path to run a program by. Windows looks in the current folder before PATH, and `npm exec` and `npx` put the
// node_modules/.bin folders of the current folder and its parents on PATH, so a git planted in a cloned repo would run
// instead of git. So the program is found on PATH by absolute path, skipping empty and relative entries, the current
// folder and anything inside it (compared after resolving symlinks), and any folder with a node_modules part; null when
// it is not found. On Windows only .com and .exe count, because Node will not run .cmd or .bat without a shell, and
// explorer always comes from %SystemRoot%.
import { existsSync, realpathSync } from "node:fs";
import { posix, win32 } from "node:path";

export function program(name, { platform = process.platform, env = process.env, cwd = process.cwd(), exists = existsSync, realpath = realpathSync.native } = {}) {
  const win = platform === "win32", P = win ? win32 : posix;
  if (win && name === "explorer") return P.join(env.SystemRoot || "C:\\Windows", "explorer.exe");
  const real = (p) => { try { return realpath(p); } catch { return P.resolve(p); } };
  const here = real(P.resolve(cwd));
  const exts = win ? (env.PATHEXT || ".COM;.EXE").split(";").filter((e) => /^\.(com|exe)$/i.test(e)) : [""];
  for (let dir of (env.PATH || "").split(win ? ";" : ":")) {
    if (win && dir.length >= 2 && dir.startsWith('"') && dir.endsWith('"')) dir = dir.slice(1, -1);
    if (!(win ? /^[a-z]:[\\/]|^\\\\[^\\]/i.test(dir) : P.isAbsolute(dir))) continue;
    if (dir.split(/[\\/]/).some((part) => part.toLowerCase() === "node_modules")) continue;
    const rel = P.relative(here, real(dir));
    // The current folder (an empty rel) or a folder inside it.
    if (rel !== ".." && !rel.startsWith(".." + P.sep) && !P.isAbsolute(rel)) continue;
    for (const ext of exts) {
      const p = P.join(dir, name + ext);
      if (exists(p)) return p;
    }
  }
  return null;
}
