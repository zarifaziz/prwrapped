// The path to run a program by. Windows looks in the current folder before PATH, so a git.exe planted in the folder
// shipyear runs from would run instead of git. There the program is found on PATH by absolute path, skipping empty,
// relative and current-folder entries, or null when it is not found; explorer always comes from %SystemRoot%.
// Elsewhere the bare name is safe.
import { existsSync } from "node:fs";
import { win32 } from "node:path";

export function program(name, { platform = process.platform, env = process.env, cwd = process.cwd(), exists = existsSync } = {}) {
  if (platform !== "win32") return name;
  if (name === "explorer") return win32.join(env.SystemRoot || "C:\\Windows", "explorer.exe");
  const here = win32.resolve(cwd).toLowerCase();
  const exts = (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  for (const dir of (env.PATH || "").split(";")) {
    if (!/^[a-z]:[\\/]|^\\\\[^\\]/i.test(dir) || win32.resolve(dir).toLowerCase() === here) continue;
    for (const ext of exts) {
      const p = win32.join(dir, name + ext);
      if (exists(p)) return p;
    }
  }
  return null;
}
