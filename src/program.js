// The path to run a program by: the first PATH folder that is absolute, has no node_modules part and holds it; null
// when none does. Windows runs a program from the current folder before PATH, so the path is resolved here and run
// absolute. A relative or empty entry is a current-folder lookup in disguise, and `npm exec` and `npx` put
// node_modules/.bin folders on PATH, so a git planted in a package would run instead of git; both are skipped. On
// Windows only .com and .exe count, because Node will not run .cmd or .bat without a shell, and explorer always comes
// from %SystemRoot%.
import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";

export function program(name, { platform = process.platform, env = process.env, exists = existsSync } = {}) {
  const win = platform === "win32", P = win ? win32 : posix;
  if (win && name === "explorer") return P.join(env.SystemRoot || "C:\\Windows", "explorer.exe");
  const exts = win ? (env.PATHEXT || ".COM;.EXE").split(";").filter((e) => /^\.(com|exe)$/i.test(e)) : [""];
  for (let dir of (env.PATH || "").split(win ? ";" : ":")) {
    if (win && dir.length >= 2 && dir.startsWith('"') && dir.endsWith('"')) dir = dir.slice(1, -1);
    if (!(win ? /^[a-z]:[\\/]|^\\\\[^\\]/i.test(dir) : P.isAbsolute(dir))) continue;
    if (dir.split(/[\\/]/).some((part) => part.toLowerCase() === "node_modules")) continue;
    for (const ext of exts) {
      const p = P.join(dir, name + ext);
      if (exists(p)) return p;
    }
  }
  return null;
}
