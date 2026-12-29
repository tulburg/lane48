import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHelpers, runTurn } from "../ui/engines/local/agent.js";
import { compacted, isContextError, learnWindow, measure, render, stepsFrom, summaryOf, trim, withSummary } from "../ui/engines/local/context.js";
import { createStore } from "../ui/store.js";

const folder = mkdtempSync(join(tmpdir(), "lane48-context-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
for (let i = 0; i < 12; i++) writeFileSync(join(folder, `f${i}.txt`), `file ${i}\n${"x".repeat(2400)}\nlast line ${i}`);

const call = (id, name, args) => ({ role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const result = (id, text) => ({ role: "tool", tool_call_id: id, content: text });

test("the window is learned from a context length error", () => {
  const said = '{"error":{"message":"Prompt is too long: 66290 tokens > 65536 maximum context length","code":"context_length_exceeded"}}';
  expect(isContextError(said)).toBe(true);
  expect(isContextError("oMLX memory guard")).toBe(false);
  expect(learnWindow("a/m", said)).toBe(65536);
  expect(learnWindow("b/m", "This model's maximum context length is 8,192 tokens")).toBe(8192);
});

test("size: counted tokens plus an estimate for what came after", () => {
  const chat = [{ role: "system", content: "s" }, { role: "user", content: "x".repeat(400) }];
  expect(measure(chat, [], { prompt: 1000, count: 1 })).toBeGreaterThan(1100);
  expect(measure(chat, [], null)).toBeGreaterThan(100);
});

test("old tool output is trimmed, the last steps stay, and the summary keeps the original", () => {
  const chat = [{ role: "system", content: "base" }, { role: "user", content: "go" }];
  for (let i = 0; i < 8; i++) chat.push(call(`c${i}`, "read_file", { path: `f${i}.txt` }), result(`c${i}`, `out ${i} `.repeat(60)));
  const from = stepsFrom(chat, 6);
  expect(chat[from].tool_calls[0].id).toBe("c2");
  expect(trim(chat, from)).toBe(2);
  expect(chat[3].content).toBe("[Output of read_file f0.txt removed to save room. Call the tool again if you need it.]");
  expect(chat[from + 1].content).toContain("out 2");
  expect(render(chat.slice(1, from), "before", 10_000)).toContain("Assistant called read_file f1.txt");
});

test("the compacted chat keeps the instructions, the latest message and the last steps", () => {
  const history = [{ role: "user", content: "first" }, { role: "assistant", content: "ok" }, { role: "user", content: "now this" }];
  const chat = [{ role: "system", content: "base" }, ...history, call("a", "read_file", { path: "x" }), result("a", "x"), call("b", "read_file", { path: "y" }), result("b", "y")];
  const { chat: out, covers } = compacted(chat, 6, "did a", 3);
  expect(out.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
  expect(out[1].content).toBe("now this");
  expect(summaryOf(out[0].content)).toBe("did a");
  expect(covers).toBe(2);
  expect(summaryOf(withSummary(out[0].content, "newer"))).toBe("newer");
});

// A model server with a small window: it refuses a request past it, as oMLX does, reports the
// prompt tokens it counted, answers the summary request (no tools), and plays the script otherwise.
function server(script, window, summary = () => "SUMMARY: read files f0 to f5, each starts with its number.", weight = 1) {
  const seen = [];
  const s = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = await req.json();
      const tokens = weight * (Math.ceil(JSON.stringify(body.messages).length / 4) + Math.ceil(JSON.stringify(body.tools ?? []).length / 4));
      seen.push({ tokens, tools: !!body.tools, body });
      if (tokens > window) return Response.json({ error: { message: `Prompt is too long: ${tokens} tokens > ${window} maximum context length`, code: "context_length_exceeded" } }, { status: 400 });
      const reply = body.tools ? script.shift() : [{ delta: { content: summary(body.messages[1].content) }, finish_reason: "stop" }];
      const lines = reply.map((d) => `data: ${JSON.stringify({ choices: [d] })}\n\n`).join("") + `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: tokens, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`;
      return new Response(lines);
    },
  });
  return { seen, url: `http://127.0.0.1:${s.port}/v1`, stop: () => s.stop(true) };
}
const read = (i) => [{ delta: { tool_calls: [{ index: 0, id: `r${i}`, function: { name: "read_file", arguments: JSON.stringify({ path: `f${i}.txt` }) } }] }, finish_reason: "tool_calls" }];
const says = (t) => [{ delta: { content: t }, finish_reason: "stop" }];
const go = (s, runtime, more = {}) => {
  const events = [];
  const done = runTurn({ folder, model: "m", messages: [{ role: "user", text: "read every file" }], runtime: { name: "Test", url: s.url, options: {}, ...runtime }, signal: new AbortController().signal, approve: async () => false, tools: undefined, ...more }, (e) => events.push(e));
  return { events, done };
};

const readAll = () => [...Array.from({ length: 12 }, (_, i) => read(i)), says("All read.")];
const summaries = (s) => s.seen.filter((r) => !r.tools).map((r) => r.body.messages[1].content);
// S-28: the engine reports the context fill after every reply, so the answer is no longer the last
// event of a turn. The tail is what is left once that report is set aside.
const tail = (events) => events.filter((e) => e.type !== "fill").at(-1);

test("old work is summarized before anything is trimmed, and each summary builds on the last", async () => {
  let n = 0;
  // Keeps every last line it is given, as a good summary would.
  const keep = (work) => `SUMMARY ${++n}: ${[...new Set(work.match(/last line \d+/g))].join(", ")}`;
  const s = server(readAll(), 8000, keep);
  try {
    const { events, done } = go(s, { window: async () => 8000 });
    await done;
    expect(s.seen.some((r) => r.tokens > 8000)).toBe(false);
    const asked = summaries(s);
    expect(asked.length).toBeGreaterThan(1);
    expect(asked[0]).toContain("last line 0"); // the end of a long output is kept
    expect(asked[1]).toStartWith("Summary of the work before this:\nSUMMARY 1");
    expect(asked.join()).not.toContain("removed to save room");
    const final = JSON.stringify(s.seen.at(-1).body.messages);
    for (let i = 0; i < 12; i++) expect(final).toContain(`last line ${i}`);
    expect(final).not.toContain("removed to save room");
    expect(tail(events)).toMatchObject({ type: "text", delta: "All read." });
  } finally {
    s.stop();
  }
});

test("when the summary fails, old output is trimmed instead and the turn goes on", async () => {
  const s = server(readAll(), 8000, () => "");
  try {
    const { events, done } = go(s, { window: async () => 8000 });
    await done;
    expect(s.seen.some((r) => r.tokens > 8000)).toBe(false);
    expect(events.some((e) => e.kind === "compact" && e.state === "failed")).toBe(true);
    expect(JSON.stringify(s.seen.at(-1).body.messages)).toContain("removed to save room");
    expect(summaries(s).length).toBeLessThan(4); // not once for every step
    expect(tail(events)).toMatchObject({ type: "text", delta: "All read." });
  } finally {
    s.stop();
  }
});

test("a long history is summarized before the turn's first step", async () => {
  const s = server([says("Hello.")], 8000);
  const messages = [{ role: "user", text: "q ".repeat(3000) }, { role: "assistant", text: "a ".repeat(9000) }, { role: "user", text: "and now this" }];
  try {
    const { events, done } = go(s, { window: async () => 8000 }, { messages });
    await done;
    expect(s.seen.map((r) => r.tools)).toEqual([false, true]);
    expect(s.seen.at(-1).body.messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(s.seen.at(-1).body.messages[1].content).toBe("and now this");
    expect(events.find((e) => e.type === "context")).toMatchObject({ covers: 2 });
  } finally {
    s.stop();
  }
});

test("a summary request never cuts the summary before it", () => {
  const long = Array.from({ length: 50 }, (_, i) => ({ role: "user", content: `message ${i} ${"y".repeat(500)}` }));
  const text = render(long, "the earlier facts", 2000);
  expect(text).toStartWith("Summary of the work before this:\nthe earlier facts");
  expect(text).toContain("message 49");
  expect(text).not.toContain("message 1 ");
});

test("long earlier turns are summarized, and the request is never refused", async () => {
  const s = server([...Array.from({ length: 12 }, (_, i) => read(i)), says("All read.")], 9000);
  const earlier = [{ role: "user", text: "q ".repeat(3000) }, { role: "assistant", text: "a ".repeat(6000) }, { role: "user", text: "read every file" }];
  try {
    const { events, done } = go(s, { window: async () => 9000 }, { messages: earlier });
    await done;
    expect(s.seen.some((r) => r.tokens > 9000)).toBe(false);
    expect(s.seen.filter((r) => !r.tools).length).toBeGreaterThan(0);
    expect(s.seen.at(-1).body.messages[0].content).toContain("SUMMARY: read files");
    expect(s.seen.at(-1).body.messages.find((m) => m.role === "user").content).toBe("read every file");
    expect(events.find((e) => e.kind === "compact" && e.state === "done").output).toContain("SUMMARY");
    expect(events.findLast((e) => e.type === "context")).toMatchObject({ covers: 2 });
    expect(tail(events)).toMatchObject({ type: "text", delta: "All read." });
  } finally {
    s.stop();
  }
});

test("a context length error compacts once and sends again", async () => {
  const s = server([...Array.from({ length: 12 }, (_, i) => read(i)), says("All read.")], 9000);
  try {
    const { events, done } = go(s, {}); // the server does not report its window
    await done;
    expect(s.seen.filter((r) => r.tokens > 9000).length).toBe(1);
    expect(events.some((e) => e.kind === "compact" && e.state === "done")).toBe(true);
    expect(tail(events)).toMatchObject({ type: "text", delta: "All read." });
  } finally {
    s.stop();
  }
});

test("one reply that asks for more than the window gets what fits, and can ask again for the rest", async () => {
  const many = (list) => [{ delta: { tool_calls: list.map((i, index) => ({ index, id: `m${i}`, function: { name: "read_file", arguments: JSON.stringify({ path: `f${i}.txt` }) } })) }, finish_reason: "tool_calls" }];
  // This server counts twice the tokens that Lane48 estimates, as text full of numbers does.
  const s = server([many([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), many([10, 11]), says("All read.")], 14000, undefined, 2);
  try {
    const { events, done } = go(s, { window: async () => 14000 });
    await done;
    const second = JSON.stringify(s.seen.filter((r) => r.tools && r.tokens <= 14000)[1].body.messages);
    expect(second).toContain("last line 0");
    expect(second).toContain("Output of read_file f11.txt left out: too much at once");
    expect(s.seen.filter((r) => r.tokens > 14000).length).toBeLessThan(2);
    expect(tail(events)).toMatchObject({ type: "text", delta: "All read." });
  } finally {
    s.stop();
  }
});

test("a helper summarizes its own context, and the session's stays its own", async () => {
  const helper = [{ delta: { tool_calls: [{ index: 0, id: "h", function: { name: "run_subagent", arguments: JSON.stringify({ task: "read every file" }) } }] }, finish_reason: "tool_calls" }];
  const s = server([helper, ...readAll(), says("The helper read them.")], 8000);
  try {
    const { events, done } = go(s, { window: async () => 8000 }, { helpers: createHelpers() });
    await done;
    expect(s.seen.some((r) => r.tokens > 8000)).toBe(false);
    expect(summaries(s).length).toBeGreaterThan(0);
    expect(events.some((e) => e.type === "context")).toBe(false);
    expect(tail(events)).toMatchObject({ type: "text", delta: "The helper read them." });
  } finally {
    s.stop();
  }
});

test("the next turn sends the summary in place of the messages it covers", async () => {
  const inputs = [];
  const store = createStore({
    runTurn: async (input, emit) => {
      inputs.push(input);
      if (inputs.length === 2) emit({ type: "context", summary: "Earlier: two turns about retries.", covers: 3 });
      emit({ type: "text", delta: `reply ${inputs.length}` });
    },
  });
  const s = store.create("/work/alpha");
  for (const text of ["one", "two", "three"]) {
    store.send(s.id, text);
    await new Promise((r) => setTimeout(r, 5));
  }
  expect(inputs[1].messages.map((m) => m.text)).toEqual(["one", "reply 1", "two"]);
  expect(inputs[2].summary).toBe("Earlier: two turns about retries.");
  expect(inputs[2].messages.map((m) => m.text)).toEqual(["reply 2", "three"]);
});
