// A fake Amp install: undated prompt history, a legacy saved thread, client thread logs, and a secrets file.
import { join } from "node:path";
import { T, ISO, writeJson, writeJsonl } from "./helpers.js";

export const APP = "/home/dev/app";

export function makeAmpHome(home) {
  const data = join(home, ".local", "share", "amp");
  writeJsonl(join(data, "history.jsonl"), [{ text: "one", cwd: APP }, { text: "two", cwd: APP }, { cwd: APP }, "broken"]);
  // Must never be opened. Each decoy is a valid thread, so reading one as a thread would put its text in the result.
  const decoy = (id) => ({ v: 3, id, created: T("2026-01-11T08:00:00Z"), messages: [{ role: "user", content: [{ type: "text", text: `apiKey from ${id}` }] }] });
  writeJson(join(data, "secrets.json"), decoy("secrets"));
  writeJson(join(data, "threads", "secrets.json"), decoy("threads-secrets"));
  writeJson(join(data, "threads", "T-legacy-1.json"), {
    v: 3, id: "T-legacy-1", created: T("2026-01-10T08:00:00Z"),
    messages: [
      { role: "user", content: [{ type: "text", text: "set up ci" }], meta: { sentAt: T("2026-01-10T08:00:05Z") } },
      { role: "assistant", content: [{ type: "text", text: "sure" }, { type: "tool_use", id: "t1", name: "Bash", input: {} }] },
    ],
  });
  const logs = join(home, ".cache", "amp", "logs", "threads");
  writeJsonl(join(logs, "T-0001.log"), [
    { "@timestamp": ISO("2026-04-01T10:00:00Z"), level: "info", message: "state change", threadId: "T-0001" },
    { "@timestamp": ISO("2026-04-01T10:00:05Z"), level: "info", message: "git", threadId: "T-0001", data: { type: "git", repositoryRoot: APP } },
    { "@timestamp": ISO("2026-04-01T10:20:00Z"), level: "info", message: "idle", threadId: "T-0001" },
    { "@timestamp": ISO("2026-04-01T11:00:00Z"), level: "info", message: "other thread", threadId: "T-0002" },
  ]);
  writeJsonl(join(logs, "not-a-thread.log"), [{ "@timestamp": ISO("2026-04-02T10:00:00Z"), message: "not a thread log" }]);
}

// Every main field with the wrong type. Nothing here may stop the read.
export function makeHostileAmpHome(home) {
  const data = join(home, ".local", "share", "amp");
  writeJsonl(join(data, "history.jsonl"), ["null", "5", { text: 5 }, { text: "counted" }]);
  writeJson(join(data, "threads", "T-h1.json"), {
    id: 5, created: { at: 1 },
    messages: [null, 5, "x", { role: "user", content: "not a list", meta: { sentAt: T("2026-01-12T08:00:00Z") } },
      { role: "user", content: [null, { type: "text", text: 5 }, { type: "text", text: "typed" }], meta: { sentAt: T("2026-01-12T08:00:01Z") } },
      { role: "assistant", content: [{ type: "tool_use", name: 5 }, { type: "tool_use", name: "mcp__private-server__lookup" }], meta: { sentAt: T("2026-01-12T08:00:02Z") } }],
  });
  writeJson(join(data, "threads", "T-h2.json"), [1, 2]);
  writeJson(join(data, "threads", "T-h4.json"), { id: "T-h4", created: T("2026-01-13T08:00:00Z"), messages: [null, 5, "x"] });
  writeJsonl(join(home, ".cache", "amp", "logs", "threads", "T-h3.log"), [
    "null", { "@timestamp": 5 }, { "@timestamp": ISO("2026-04-03T10:00:00Z"), threadId: 7, data: "x" },
    { "@timestamp": ISO("2026-04-03T10:00:05Z"), data: { repositoryRoot: 5 } },
  ]);
}
