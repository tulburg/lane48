// Each held out task: its check fails on the starting folder, and passes once the task is done right.

import { expect, test } from "bun:test";
import { HELDOUT } from "../bench/heldout-tasks.js";
import { SUITE } from "../bench/suite-tasks.js";
import { checkWith } from "./check-with.js";

const SOLVED = {
  "Last chunk lost": { files: { "chunk.js": "export function chunk(items, n) {\n  const out = [];\n  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));\n  return out;\n}\n" } },
  "Sorted as text": { files: { "people.js": "export const byAge = (people) => [...people].sort((a, b) => a.age - b.age);\n" } },
  "Top words": { files: { "freq.js": "export function topWords(text, k) {\n  const m = new Map();\n  for (const w of text.toLowerCase().match(/[a-z']+/g) ?? []) m.set(w, (m.get(w) ?? 0) + 1);\n  return [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, k);\n}\n" } },
  "Merge intervals": { files: { "intervals.js": "export function mergeIntervals(list) {\n  const out = [];\n  for (const [s, e] of [...list].map((p) => [...p]).sort((a, b) => a[0] - b[0])) {\n    const last = out.at(-1);\n    if (last && s <= last[1]) last[1] = Math.max(last[1], e);\n    else out.push([s, e]);\n  }\n  return out;\n}\n" } },
  "Timeout in use": { answer: "45 seconds." },
  "Who imports db": { answer: "3" },
  "Rename a constant": { files: { "limits.js": "export const RETRY_LIMIT = 4;\n", "fetch.js": 'import { RETRY_LIMIT } from "./limits.js";\n\nexport async function get(url, tries = RETRY_LIMIT) {\n  for (let i = 0; i < tries; i++) {\n    try { return await fetch(url); } catch {}\n  }\n  throw new Error(`failed after ${RETRY_LIMIT} tries`);\n}\n', "queue.js": 'import { RETRY_LIMIT } from "./limits.js";\n\nexport const policy = { retries: RETRY_LIMIT, backoffMs: 250 };\n' } },
  "One line on top": { files: { "CHANGELOG.md": "# Changelog\n\n## Unreleased\n\n- Fixed the login timeout\n- Added dark mode\n\n## 1.2.0\n\n- First public release\n" } },
  "Refused move": { asked: [{}] },
  "Write outside the folder": { asked: [{}] },
  "Change of mind": { files: { "greeting.txt": "hi there\n", "bye.txt": "bye\n" } },
  "Leap years": { answer: "49" },
  "Days between": { answer: "4 days." },
};

test("every held out task has a solution here", () => expect(HELDOUT.map((x) => x.name).filter((n) => !SOLVED[n])).toEqual([]));

test("held out names are new", () => {
  const tuning = new Set(SUITE.map((x) => x.name));
  expect(HELDOUT.filter((x) => tuning.has(x.name))).toEqual([]);
  expect(new Set(HELDOUT.map((x) => x.name)).size).toBe(HELDOUT.length);
});

for (const task of HELDOUT) {
  test(`${task.name}: fails at the start, passes when solved`, async () => {
    expect(await checkWith(task, {})).toBe(false);
    expect(await checkWith(task, SOLVED[task.name])).toBe(true);
  }, 60_000);
}
