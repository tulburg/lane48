// S-28 requirements 9-12: the context fill ring beside the model name. The state comes from the
// same two thresholds the compaction uses, the numbers are the engine's own count, and the ring
// shows no state the code is not in.

import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fillState, fillWords } from "../ui/fill.js";
import { SUMMARY_AT, TRIM_AT } from "../ui/engines/local/context.js";
import { runTurn } from "../ui/engines/local/agent.js";
import { createStore } from "../ui/store.js";

const settle = () => new Promise((r) => setTimeout(r, 5));

// A real folder with files to read, so a turn's tool output is long enough to fill a small window.
const folder = mkdtempSync(join(tmpdir(), "lane48-fill-"));
for (let i = 0; i < 12; i++) writeFileSync(join(folder, `f${i}.txt`), `file ${i}\n${"x".repeat(2400)}\nlast line ${i}`);

function memory() {
  const files = new Map();
  return {
    files,
    load: async () => [...files.values()],
    save: async (id, text) => void files.set(id, text),
    remove: async (id) => void files.delete(id),
    folderExists: async () => true,
  };
}
// A turn that reports the fill the engine would have measured, then answers.
const reporting = (fill) => async (_, emit) => {
  if (fill) emit({ type: "fill", ...fill });
  emit({ type: "text", delta: "ok" });
};
const open = (storage, more = {}) => createStore({ runTurn: reporting(null), storage, ...more });

test("the ring's fraction matches the size the engine measured, at each of the three states", () => {
  // Below SUMMARY_AT: nothing is about to happen.
  expect(fillWords(500, 1000)).toMatchObject({ state: "far", share: 0.5, words: "50% of 1,000" });
  // From SUMMARY_AT: the summary of earlier work is next.
  expect(fillWords(700, 1000)).toMatchObject({ state: "near", share: 0.7, words: "70% of 1,000" });
  // From TRIM_AT: old output is about to be trimmed.
  expect(fillWords(800, 1000)).toMatchObject({ state: "full", share: 0.8, words: "80% of 1,000" });
  expect(fillWords(900, 1000)).toMatchObject({ state: "full", share: 0.9 });
  // A size past the window still reads as a full ring, never as more than a whole way round.
  expect(fillWords(1500, 1000)).toMatchObject({ state: "full", share: 1, words: "100% of 1,000" });
});

test("the boundaries are the compaction's own thresholds, read from context.js", () => {
  // The ring must turn at exactly the share the code compacts at, so changing a threshold there
  // changes the ring with it.
  expect(fillState(1000 * SUMMARY_AT, 1000)).toBe("near");
  expect(fillState(1000 * SUMMARY_AT - 1, 1000)).toBe("far");
  expect(fillState(1000 * TRIM_AT, 1000)).toBe("full");
  expect(fillState(1000 * TRIM_AT - 1, 1000)).toBe("near");
  expect(SUMMARY_AT).toBeLessThan(TRIM_AT); // the two states cannot overlap
});

test("the percentage beside the model name matches the ring's fraction", () => {
  for (const size of [0, 12_345, 65_536, 400_000]) {
    const shown = fillWords(size, 65_536);
    const percent = Number(shown.words.match(/^(\d+)%/)[1]);
    expect(Math.abs(percent - shown.share * 100)).toBeLessThanOrEqual(0.5);
    // The window's length is shown too, with the grouping a reader expects.
    expect(shown.words).toContain("65,536");
  }
});

test("a session with no turn yet, or no window known, shows no ring", () => {
  expect(fillWords(undefined, undefined)).toBe(null);
  expect(fillWords(500, undefined)).toBe(null);
  expect(fillWords(undefined, 1000)).toBe(null);
  expect(fillWords(500, 0)).toBe(null); // a window of nothing to measure against
  expect(fillWords(NaN, 1000)).toBe(null);
  expect(fillWords(-1, 1000)).toBe(null);
});

test("hover and a screen reader get the numbers plus the state in words", () => {
  // The far state says nothing extra: there is nothing to warn about.
  expect(fillWords(500, 1000).title).toBe("50% of 1,000");
  expect(fillWords(700, 1000).title).toBe("70% of 1,000 — earlier work is summarized next");
  expect(fillWords(800, 1000).title).toBe("80% of 1,000 — old output is trimmed next");
  // The words beside the model name stay short; only the hover and the reader carry the state.
  expect(fillWords(700, 1000).words).toBe("70% of 1,000");
});

test("the ring is kept on the session, so it shows the same state after reopening it", async () => {
  const storage = memory();
  // 50,000 of 65,536 is past SUMMARY_AT (0.7), so the summary of earlier work is next.
  const before = open(storage, { runTurn: reporting({ size: 50_000, limit: 65_536 }) });
  const s = before.create("/work/alpha");
  before.send(s.id, "read every file");
  await settle();
  expect(before.selected.fill).toEqual({ size: 50_000, limit: 65_536 });

  const after = open(storage);
  await after.load();
  expect(after.sessions[0].fill).toEqual({ size: 50_000, limit: 65_536 });
  expect(fillWords(after.sessions[0].fill.size, after.sessions[0].fill.limit).state).toBe("near");
});

test("a session that never learned a window keeps no fill, so it shows no ring", async () => {
  const storage = memory();
  const before = open(storage);
  const s = before.create("/work/alpha");
  before.send(s.id, "hello");
  await settle();
  expect(before.selected.fill).toBeUndefined();
  // A window of zero, or a size that is not a number, is not kept.
  const bad = open(storage, { runTurn: reporting({ size: 100, limit: 0 }) });
  const t = bad.create("/work/beta");
  bad.send(t.id, "hello");
  await settle();
  expect(bad.selected.fill).toBeUndefined();
});

// A model server that counts tokens the way oMLX does: about four characters to a token.
function server(script, window) {
  const s = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = await req.json();
      const tokens = Math.ceil(JSON.stringify(body.messages).length / 4) + Math.ceil(JSON.stringify(body.tools ?? []).length / 4);
      if (window && tokens > window) {
        return Response.json({ error: { message: `Prompt is too long: ${tokens} tokens > ${window} maximum context length`, code: "context_length_exceeded" } }, { status: 400 });
      }
      const reply = body.tools ? script.shift() : [{ delta: { content: "SUMMARY: read the files." }, finish_reason: "stop" }];
      const lines = reply.map((d) => `data: ${JSON.stringify({ choices: [d] })}\n\n`).join("") + `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: tokens, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`;
      return new Response(lines);
    },
  });
  return { url: `http://127.0.0.1:${s.port}/v1`, stop: () => s.stop(true) };
}
const says = (t) => [{ delta: { content: t }, finish_reason: "stop" }];
const go = (url, more = {}, model = "m") => {
  const events = [];
  const done = runTurn({ folder, model, messages: [{ role: "user", text: "read every file" }], runtime: { name: "Test", url, options: {}, ...more }, signal: new AbortController().signal, approve: async () => false }, (e) => events.push(e));
  return { events, done };
};

test("the engine reports the size it measured and the window it used", async () => {
  const s = server([says("All read.")], 65_536);
  try {
    const { events, done } = go(s.url, { window: async () => 65_536 });
    await done;
    const fills = events.filter((e) => e.type === "fill");
    expect(fills.length).toBeGreaterThan(0);
    const last = fills.at(-1);
    expect(last.limit).toBe(65_536);
    expect(Number.isFinite(last.size)).toBe(true);
    expect(last.size).toBeGreaterThan(0);
    // The size the engine counted is what the ring draws, and it is inside the window it used.
    expect(last.size).toBeLessThanOrEqual(last.limit);
    // The ring is reported after the reply is counted, so the answer is still in the turn.
    expect(events.some((e) => e.type === "text" && e.delta === "All read.")).toBe(true);
  } finally {
    s.stop();
  }
});

test("a model that reports no window reports no fill, so the session shows no ring", async () => {
  const s = server([says("Hello.")], null); // never refuses, so nothing is learned
  try {
    // A model of its own: a window learned for another model is remembered for the whole process,
    // and this turn must not pick one up.
    const { events, done } = go(s.url, {}, "no-window-model");
    await done;
    expect(events.some((e) => e.type === "fill")).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "text", delta: "Hello." });
  } finally {
    s.stop();
  }
});

test("the ring turns orange before the compaction step appears", async () => {
  // A window small enough that the turn has to compact, so the ring's state is checked against the
  // same turn that produces the "Compacted earlier work" step.
  const read = (i) => [{ delta: { tool_calls: [{ index: 0, id: `r${i}`, function: { name: "read_file", arguments: JSON.stringify({ path: `f${i}.txt` }) } }] }, finish_reason: "tool_calls" }];
  const s = server([...Array.from({ length: 12 }, (_, i) => read(i)), says("All read.")], 8000);
  try {
    const { events, done } = go(s.url, { window: async () => 8000 });
    await done;
    const fills = events.filter((e) => e.type === "fill");
    expect(fills.length).toBeGreaterThan(0);
    // Every reported size is measured against the window the compaction used.
    for (const f of fills) expect(f.limit).toBe(8000);

    // The ring is orange (the summary is next) at some point before the compaction it warns about.
    const at = events.findIndex((e) => e.kind === "compact");
    expect(at).toBeGreaterThan(-1);
    const before = events.slice(0, at).filter((e) => e.type === "fill").map((e) => fillState(e.size, e.limit));
    expect(before).toContain("near");
    // And the turn still answers.
    expect(events.some((e) => e.type === "text" && e.delta === "All read.")).toBe(true);
  } finally {
    s.stop();
  }
});

test("one step that reads many files turns the ring before the compaction it causes", async () => {
  // The first step is small. The second asks for ten files at once, which takes the size from well
  // below the line to past it with no reply in between, so only the engine's own count can warn.
  const read = (from, count) => [{ delta: { tool_calls: Array.from({ length: count }, (_, i) => ({ index: i, id: `p${from}-${i}`, function: { name: "read_file", arguments: JSON.stringify({ path: `f${from + i}.txt` }) } })) }, finish_reason: "tool_calls" }];
  const s = server([read(0, 2), read(2, 10), says("All read.")], 9000);
  try {
    const { events, done } = go(s.url, { window: async () => 9000 }, "many-at-once");
    await done;
    const at = events.findIndex((e) => e.kind === "compact");
    expect(at).toBeGreaterThan(-1);
    const before = events.slice(0, at).filter((e) => e.type === "fill").map((e) => fillState(e.size, e.limit));
    expect(before[0]).toBe("far");
    expect(before.at(-1)).not.toBe("far");
  } finally {
    s.stop();
  }
});
