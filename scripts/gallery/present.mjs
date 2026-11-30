// Which slides a scenario's sheet shows, row by row, and why each missing slide is missing.
export const ALL = ["intro", "agents", "prompts", "tokens", "skills", "slop", "bots", "collab", "opened", "persona", "biggest", "speed", "clock", "repos", "graveyard", "roast", "summary"];

// Why a slide is absent, in the words the sheet prints. The page decides presence; this only explains it.
export function whyAbsent(id, story) {
  const L = story.agents.local;
  if (id === "prompts") return !L ? "no agent logs" : L.used.every((n) => n === "Amp") ? "Amp keeps prompts on its servers; the local history is undated" : "no typed prompts or nothing to put in a bubble";
  if (id === "skills") return !L ? "no agent logs" : "no skill uses in the logs";
  if (id === "tokens") return !L ? "no agent logs" : L.used.every((n) => n === "Amp") ? "Amp keeps token usage on its servers" : "no token usage in the logs";
  if (id === "agents") return "no agent in any PR and no agent logs";
  if (id === "slop") return "no typographic tells in the descriptions";
  if (id === "bots") return "no bot comments or reviews";
  if (id === "collab") return "no named person reviewed two or more PRs";
  if (id === "speed") return "nothing merged, so no time to merge";
  if (id === "biggest") return "nothing merged";
  if (id === "clock") return "no PRs opened";
  if (id === "graveyard") return "no PR closed without merging";
  if (id === "roast") return "fewer than 2 closing rows hold";
  return "left out by the page";
}

// The roast rows list only what the roast pass shot, so slides that did not change leave no gap boxes there.
export function slideRows(report, story) {
  const present = ALL.filter((id) => (id === "roast" ? Boolean(report.deskRoast?.roast) : id in report.desk));
  return {
    present,
    absent: ALL.filter((id) => !present.includes(id)).map((id) => [id, whyAbsent(id, story)]),
    rows: [["Desktop player", "desk"], ["Phone, 360 wide", "phone"], ["Desktop, roast on", "deskRoast"], ["Phone, roast on", "phoneRoast"]].map(([title, key]) => [title, key, Object.keys(report[key] || {})]),
  };
}
