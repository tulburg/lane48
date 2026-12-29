// What the Activity panel lists (S-20), with no drawing in here so it can be tested alone:
// the background processes and helpers of one session, by state.

import { clockTime } from "./schedule.js";

const LISTED = new Set(["background", "helper", "mcp"]);
const queued = (i) => i.kind === "helper" && i.state === "running" && i.note === "Queued";

// { running, queued, finished }: lists of item indexes, newest finished first.
export function activity(items) {
  const out = { running: [], queued: [], finished: [] };
  items.forEach((i, k) => {
    if (i.type !== "tool" || !LISTED.has(i.kind)) return;
    if (queued(i)) out.queued.push(k);
    else if (i.state === "running") out.running.push(k);
    else out.finished.unshift(k);
  });
  return out;
}

// "Background · since 14:02 · turn 3", "Helper · 4 steps", "Helper · waiting for a free slot",
// "Background · stopped 13:52", "Helper · failed: no such file".
export function activityLine(item, turn = 0) {
  const kind = item.kind === "helper" ? "Helper" : item.kind === "mcp" ? "MCP" : "Background";
  const steps = item.kind === "helper" && item.output ? item.output.split("\n").filter(Boolean).length : 0;
  let what;
  if (queued(item)) what = "waiting for a free slot";
  else if (item.state === "running") what = item.kind === "helper" ? (steps ? `${steps} ${steps === 1 ? "step" : "steps"}` : "starting") : item.at ? `since ${clockTime(item.at)}` : "running";
  else if (item.state === "failed") what = `failed${item.note && item.note !== "Stopped" ? `: ${item.note}` : ""}`;
  else what = `${item.note === "Stopped" || item.note?.startsWith("Stopped") ? "stopped" : item.note?.startsWith("Exit code") ? item.note.toLowerCase() : "finished"}${item.ended ? ` ${clockTime(item.ended)}` : ""}`;
  if (item.state === "failed" && item.note === "Stopped") what = `stopped${item.ended ? ` ${clockTime(item.ended)}` : ""}`;
  return `${kind} · ${what}${turn ? ` · turn ${turn}` : ""}`;
}

// Which of your messages started the turn item `k` came from, counting from 1.
export const turnOf = (items, k) => items.slice(0, k + 1).filter((i) => i.type === "user").length;
