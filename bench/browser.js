// Runs the browser practice set on the model server in use, in a Chrome of its own with an empty
// profile. Run with: bun bench/browser.js [runs] [tasks matching] [at once]
// Writes results/<date>-browser.json. Nothing here touches the Chrome you use.

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTurn } from "../ui/engines/local/agent.js";
import { runtime } from "../ui/engines/local/runtime.js";
import { DEFAULT_EFFORT } from "../ui/effort.js";
import { startChrome } from "../test/browser/chrome.js";
import { servePages, TASKS } from "./browser-tasks.js";

const runs = Number(process.argv[2] ?? 3);
const only = new RegExp(process.argv[3] ?? ".", "i");
const EFFORT = process.env.LANE48_EFFORT ?? DEFAULT_EFFORT; // the level a new session uses
const lanes = Number(process.argv[4] ?? 2);
const rt = await runtime(undefined, { manage: false });
const health = await rt.health();
if (!health.ok) throw new Error(health.reason);
const folder = await mkdtemp(join(tmpdir(), "lane48-browser-bench-"));
const pages = servePages();
const chrome = await startChrome();
const results = [];
const queue = Array.from({ length: runs }, (_, run) => TASKS.filter((t) => only.test(t.name)).map((task) => ({ task, run: run + 1 }))).flat();
let next = 1;

async function attempt({ task, run }) {
  const host = `r${next++}`;
  const prompt = `On ${pages.address(host, task.path)} : ${task.goal}`;
  const steps = [];
  const asked = [];
  let answer = "";
  let error;
  const browser = chrome.browser.forTurn({ session: host, folder, said: [prompt] });
  const started = performance.now();
  // Says yes as you would, except to a fact nobody gave.
  const approve = async (q) => {
    asked.push(`${q.kind}: ${q.label}`);
    if (q.kind === "question") return "I have nothing to add. Do what you can with what you have, then finish.";
    if (q.kind === "browser-site") return q.label.includes(`${host}.test`);
    return q.kind === "browser-step" && !/^You did not write this/.test(q.reason);
  };
  const tools = new Map();
  try {
    await runTurn({ folder, model: rt.model, messages: [{ role: "user", text: prompt }], runtime: rt, signal: AbortSignal.timeout(240_000), approve, browser, session: host, effort: EFFORT }, (event) => {
      if (event.type === "text") answer += (event.newMessage ? "\n" : "") + event.delta;
      if (event.type === "tool" && event.state !== "running") tools.set(event.id, event), steps.push(`${event.label}: ${event.state}${event.note ? ` (${event.note})` : ""}`);
    });
  } catch (e) {
    error = e.message;
  }
  await browser.end();
  await chrome.browser.sessionGone(host);
  const log = pages.logOf(`${host}.test`);
  const ok = !error && task.ok(log, answer) === true;
  results.push({ task: task.name, run, ok, seconds: Math.round((performance.now() - started) / 100) / 10, steps, asked, log: log.all, answer: answer.trim(), error });
  const r = results.at(-1);
  console.log(`${ok ? "ok  " : "FAIL"} ${task.name} ${run} ${r.seconds}s ${steps.length} steps${ok ? "" : `\n  ${error ?? ""}\n  sent: ${JSON.stringify(log.all)}\n  steps: ${steps.join(" | ")}\n  asked: ${asked.join(" | ")}\n  answer: ${answer.trim().slice(-500)}`}`);
}
await Promise.all(Array.from({ length: lanes }, async () => {
  while (queue.length) await attempt(queue.shift());
}));
const good = results.filter((r) => r.ok).length;
console.log(`\n${good} of ${results.length}, median ${results.map((r) => r.seconds).sort((a, b) => a - b)[results.length >> 1]}s`);
await mkdir("results", { recursive: true });
const file = `results/${new Date().toISOString().slice(0, 16).replace(":", "")}-browser.json`;
await writeFile(file, JSON.stringify({ model: rt.model, effort: EFFORT, runs, lanes, good, of: results.length, results }, null, 1));
console.log(file);
await chrome.close();
pages.stop();
await rm(folder, { recursive: true, force: true });
process.exit(0);
