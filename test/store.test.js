import { expect, test } from "bun:test";
import { createEngine } from "../ui/engines/fake/engine.js";
import { createStore, folderName } from "../ui/store.js";

// An engine the test drives by hand: one entry per turn started.
function handEngine() {
  const turns = [];
  const runTurn = (input, emit) => new Promise((end, fail) => turns.push({ ...input, emit, end, fail }));
  return { turns, runTurn };
}
const texts = (s) => s.items.map((i) => i.text);
const settle = () => new Promise((r) => setTimeout(r, 0));

test("each session keeps its own messages", async () => {
  const { turns, runTurn } = handEngine();
  const store = createStore({ runTurn });
  const a = store.create("/work/alpha");
  const b = store.create("/work/beta");
  store.send(a.id, "for alpha");
  store.send(b.id, "for beta");
  turns[0].emit({ type: "text", delta: "alpha reply" });
  turns[1].emit({ type: "text", delta: "beta reply" });
  store.select(a.id);
  expect(texts(store.selected)).toEqual(["for alpha", "alpha reply"]);
  store.select(b.id);
  expect(texts(store.selected)).toEqual(["for beta", "beta reply"]);
  expect(turns.map((t) => t.folder)).toEqual(["/work/alpha", "/work/beta"]);
});

test("a streamed reply arrives in parts", () => {
  const { turns, runTurn } = handEngine();
  const store = createStore({ runTurn });
  const s = store.create("/work/alpha");
  const seen = [];
  store.send(s.id, "hello");
  store.subscribe(() => seen.push(s.items.at(-1).text));
  for (const delta of ["One", " two", " three"]) turns[0].emit({ type: "text", delta });
  expect(seen).toEqual(["One", "One two", "One two three"]);
});

test("stop ends the turn and later output is dropped", async () => {
  const { turns, runTurn } = handEngine();
  const store = createStore({ runTurn });
  const s = store.create("/work/alpha");
  store.send(s.id, "hello");
  turns[0].emit({ type: "tool", id: "t", kind: "command", label: "ls", state: "running" });
  store.stop(s.id);
  expect(turns[0].signal.aborted).toBe(true);
  turns[0].emit({ type: "text", delta: "late" });
  turns[0].fail(new Error("late failure"));
  await settle();
  expect(s.status).toBe("idle");
  expect(s.items.map((i) => i.type)).toEqual(["user", "tool", "stopped"]);
  expect(s.items[1].state).toBe("failed");
});

test("a stopped turn does not disturb the next one", async () => {
  const { turns, runTurn } = handEngine();
  const store = createStore({ runTurn });
  const s = store.create("/work/alpha");
  store.send(s.id, "first");
  store.stop(s.id);
  expect(await store.send(s.id, "second")).toBe(false);
  turns[0].end();
  await settle();
  store.send(s.id, "second");
  expect(s.status).toBe("running");
  turns[1].end();
  await settle();
  expect(s.status).toBe("idle");
});

test("switching away leaves a running session running", () => {
  const { turns, runTurn } = handEngine();
  const store = createStore({ runTurn });
  const a = store.create("/work/alpha");
  const b = store.create("/work/beta");
  store.select(a.id);
  store.send(a.id, "go");
  store.select(b.id);
  turns[0].emit({ type: "text", delta: "made meanwhile" });
  expect(a.status).toBe("running");
  store.select(a.id);
  expect(texts(store.selected)).toEqual(["go", "made meanwhile"]);
});

test("tool activity is its own item and splits the text around it", () => {
  const { turns, runTurn } = handEngine();
  const store = createStore({ runTurn });
  const s = store.create("/work/alpha");
  store.send(s.id, "go");
  const { emit } = turns[0];
  emit({ type: "text", delta: "before" });
  emit({ type: "tool", id: "t", kind: "read", label: "a.txt", state: "running" });
  emit({ type: "tool", id: "t", kind: "read", label: "a.txt", state: "done" });
  emit({ type: "text", delta: "after" });
  expect(s.items.map((i) => i.type)).toEqual(["user", "assistant", "tool", "assistant"]);
  expect(s.items[2]).toMatchObject({ kind: "read", label: "a.txt", state: "done" });
});

test("a question leaves the session waiting and a failure leaves it failed", async () => {
  const store = createStore({ runTurn: createEngine({ wordMs: 0, toolMs: 0 }).startTurn });
  const s = store.create("/work/alpha");
  await store.send(s.id, "/ask");
  expect(s.status).toBe("waiting");
  await store.send(s.id, "/fail");
  expect(s.status).toBe("failed");
  expect(s.items.at(-1).type).toBe("error");
  await store.send(s.id, "carry on");
  expect(s.status).toBe("idle");
});

test("empty messages and a second message during a turn are refused", async () => {
  const { runTurn } = handEngine();
  const store = createStore({ runTurn });
  const s = store.create("/work/alpha");
  expect(await store.send(s.id, "  ")).toBe(false);
  store.send(s.id, "first");
  expect(await store.send(s.id, "second")).toBe(false);
});

test("the first message names the session", () => {
  const { runTurn } = handEngine();
  const store = createStore({ runTurn });
  const s = store.create("/work/alpha/");
  store.send(s.id, "Fix the parser\nand more");
  expect(s.title).toBe("Fix the parser");
  expect(folderName(s.folder)).toBe("alpha");
});

test("thinking and tool output are kept for the window but never sent back as the conversation", async () => {
  const { turns, runTurn } = handEngine();
  const store = createStore({ runTurn });
  const s = store.create("/work/alpha");
  store.send(s.id, "hello");
  for (const delta of ["Let me", " look."]) turns[0].emit({ type: "thinking", delta });
  turns[0].emit({ type: "tool", id: "t", kind: "read", label: "a.txt", state: "done", output: "file words" });
  turns[0].emit({ type: "thinking", delta: "Found it." });
  turns[0].emit({ type: "text", delta: "It says hi." });
  turns[0].end();
  await settle();
  expect(s.items.map((i) => [i.type, i.text ?? i.output])).toEqual([["user", "hello"], ["thinking", "Let me look."], ["tool", "file words"], ["thinking", "Found it."], ["assistant", "It says hi."]]);
  store.send(s.id, "and?");
  expect(turns[1].messages.map((m) => [m.role, m.text])).toEqual([["user", "hello"], ["assistant", "It says hi."], ["user", "and?"]]);
});

// S-25
test("a question is answered with text, and typing instead of an approval refuses it with that text", () => {
  const { turns, runTurn } = handEngine();
  const store = createStore({ runTurn });
  const s = store.create("/work/alpha");
  store.send(s.id, "go");
  const said = [];
  turns[0].emit({ type: "approval", id: "q1", kind: "question", label: "Which?", options: ["A", "B"], answer: (v) => said.push(v) });
  expect(s.status).toBe("waiting");
  store.answer(s.id, "q1", true); // a question takes only an answer
  expect(s.items.at(-1).state).toBe("open");
  store.answer(s.id, "q1", " B ");
  expect(s.items.at(-1)).toMatchObject({ kind: "question", options: ["A", "B"], state: "answered", said: "B" });
  turns[0].emit({ type: "approval", id: "a1", kind: "command", label: "ls", answer: (v) => said.push(v) });
  store.answer(s.id, "a1", "list it with the file tool");
  expect(s.items.at(-1)).toMatchObject({ state: "refused", said: "list it with the file tool" });
  expect(said).toEqual(["B", "list it with the file tool"]);
  expect(s.status).toBe("running");
});

test("thinking is timed", () => {
  const { turns, runTurn } = handEngine();
  const store = createStore({ runTurn });
  const s = store.create("/work/alpha");
  store.send(s.id, "go");
  turns[0].emit({ type: "thinking", delta: "a" });
  turns[0].emit({ type: "thinking", delta: "b" });
  expect(s.items.at(-1).text).toBe("ab");
  expect(typeof s.items.at(-1).at).toBe("number");
  expect(s.items.at(-1).ms).toBeGreaterThanOrEqual(0);
});

test("always allowing is passed on only where the approval offers it, and is remembered as such", () => {
  const { turns, runTurn } = handEngine();
  const store = createStore({ runTurn });
  const s = store.create("/work/alpha");
  store.send(s.id, "go");
  const said = [];
  const ask = (id, more) => turns[0].emit({ type: "approval", id, kind: "site", label: "tides.example", answer: (a) => said.push(a), ...more });
  ask("one", { always: "Always covers this site." });
  store.answer(s.id, "one", { always: true });
  ask("two");
  store.answer(s.id, "two", { always: true });
  expect(said).toEqual([{ always: true }, false]);
  expect(s.items.filter((i) => i.type === "approval").map((i) => i.state)).toEqual(["always", "refused"]);
});
