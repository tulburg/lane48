import { expect, test } from "bun:test";
import { exitOf, groupWords, layout, stepWords, thoughtWords } from "../ui/timeline.js";
import { checklist, completedTodos } from "../ui/todos.js";

const step = (id, kind, state = "done") => ({ type: "tool", id, kind, label: id, state });
const user = (text) => ({ type: "user", text });
const reply = (text) => ({ type: "assistant", text });

const think = { type: "thinking", text: "hm" };
const entriesOf = (items, busy) => layout(items, { busy })[0].entries;

test("one status row describes the current work", () => {
  expect(entriesOf([user("go")], true)).toEqual([{ item: 0 }, { status: "thinking" }]);
  expect(entriesOf([user("go"), think], true)).toEqual([{ item: 0 }, { item: 1 }, { status: "thinking" }]);
  expect(entriesOf([user("go"), step("a", "read")], true).at(-1)).toEqual({ status: "working" });
});

test("each agent message closes the preceding activity group", () => {
  const opening = [user("go"), reply("I’ll read the file and edit it."), step("a", "read")];
  const first = { group: "step-2", steps: [2], words: "Read a", kind: "read", tools: 1 };
  expect(entriesOf(opening, true)).toEqual([{ item: 0 }, { item: 1 }, first, { status: "working" }]);
  const active = [...opening, reply("I found it."), think, step("c", "change")];
  expect(entriesOf(active, true)).toEqual([
    { item: 0 }, { item: 1 }, first, { item: 3 },
    { group: "step-4", steps: [4, 5], words: "Edited c", kind: "change", tools: 1 }, { status: "working" },
  ]);
  active.push(step("test", "command"), reply("Done."));
  expect(entriesOf(active).slice(3)).toEqual([
    { item: 3 }, { group: "step-4", steps: [4, 5, 6], words: "Edited 1 file, ran 1 command", kind: "command", tools: 2 },
    { status: "done" }, { item: 7 },
  ]);
});

test("activity before the first agent message stays in its own group", () => {
  expect(entriesOf([user("go"), think, step("a", "read"), reply("I’ll edit it."), step("b", "change"), reply("Done.")]))
    .toMatchObject([{ item: 0 }, { steps: [1, 2] }, { item: 3 }, { steps: [4] }, { status: "done" }, { item: 5 }]);
  expect(entriesOf([user("go"), { type: "tool", kind: "read", label: ".", state: "done" }], true)[1].words).toBe("Read this folder");
});

test("what needs you and terminal outcomes stay visible", () => {
  const items = [user("go"), step("a", "read"), reply("Here's what I found"), { type: "approval", id: "p", kind: "command", state: "open" }, step("bg", "background", "running"), step("t", "command", "failed")];
  expect(entriesOf(items, true).slice(2)).toEqual([{ item: 2 }, { item: 3 }, { item: 4 }, { item: 5 }, { status: "waiting" }]);
  items[3].state = "allowed";
  items.push(step("t2", "command"));
  expect(entriesOf(items, true).slice(3)).toEqual([
    { group: "step-3", steps: [3, 5, 6], words: "Ran 2 commands, 1 failed", kind: "command", tools: 2 },
    { item: 4 }, { status: "working" },
  ]);
  expect(entriesOf([...items, { type: "stopped" }]).at(-1)).toEqual({ status: "stopped" });
  const steered = [...items, { type: "stopped", steered: true }, { type: "user", text: "this instead" }];
  expect(layout(steered).at(-2).entries.some((e) => e.status)).toBe(false); // S-21: the message below says so
  expect(entriesOf([...items, { type: "error", text: "boom" }]).slice(-2)).toEqual([{ item: 7 }, { status: "failed" }]);
});

test("simple and consecutive messages have no empty summaries", () => {
  expect(entriesOf([user("go"), think, reply("hi")])).toEqual([{ item: 0 }, { item: 1 }, { item: 2 }]);
  expect(entriesOf([user("go"), reply("first"), reply("second")])).toEqual([{ item: 0 }, { item: 1 }, { item: 2 }]);
  expect(entriesOf([user("go"), reply("hi")], true)).toEqual([{ item: 0 }, { item: 1 }]);
  const ex = layout([reply("before"), user("a"), reply("x"), user("b"), reply("y")]);
  expect(ex.map((e) => [e.at, e.entries.map((x) => x.item)])).toEqual([[0, [0]], [1, [1, 2]], [3, [3, 4]]]);
});

test("legacy checklists stay visible and recover known statuses without losing original output", () => {
  const old = { ...step("old", "todos"), output: "Completed · Read · notes\nPending · Check\nOther saved line" };
  expect(entriesOf([user("go"), old, reply("Done.")])).toEqual([{ item: 0 }, { item: 1 }, { status: "done" }, { item: 2 }]);
  expect(checklist(old)).toEqual({
    tasks: [{ task: "Read · notes", status: "completed" }, { task: "Check", status: "pending" }],
    legacyOutput: old.output,
  });
  expect(checklist({ output: "No to-dos" })).toEqual({ tasks: [] });
});

test("reordering identical tasks does not hide another completion or report it twice", () => {
  const done = { task: "Check", status: "completed" };
  const pending = { ...done, status: "pending" };
  expect(completedTodos([done, pending], [pending, done])).toEqual([]);
  expect(completedTodos([done, pending], [done, done])).toEqual(["Check"]);
  expect(completedTodos([done, done], [done, done])).toEqual([]);
});

test("group words", () => {
  expect(groupWords([step("a", "search-web"), step("b", "page"), step("c", "page")])).toBe("Searched the web, opened 2 pages");
  expect(groupWords([step("a", "helper"), step("b", "mystery")])).toBe("Delegated 1 task, used 1 tool");
  expect(stepWords(step("bun test", "command"))).toBe("Ran bun test");
});

test("thinking time and how a command ended", () => {
  expect(thoughtWords({ ms: 6200 })).toBe("Thought for 6 s");
  expect(thoughtWords({ ms: 125000 })).toBe("Thought for 2 min 5 s");
  expect(thoughtWords({})).toBe("Thought");
  expect(thoughtWords({ ms: 10 }, true)).toBe("Thinking");
  expect(exitOf("Exit code 1.\nboom")).toEqual({ code: 1, how: "Exit code 1", rest: "boom" });
  expect(exitOf("Stopped after 120 seconds.\n")).toMatchObject({ code: null, how: "Stopped after 120 seconds" });
  expect(exitOf("Written.")).toEqual({ code: undefined, how: "", rest: "Written." });
});
