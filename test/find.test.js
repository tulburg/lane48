import { expect, test } from "bun:test";
import { createEngine } from "../ui/engines/fake/engine.js";
import { search, snippet } from "../ui/find.js";
import { createStore } from "../ui/store.js";

const sessions = [
  { id: "a", title: "Release notes", items: [{ type: "user", text: "We decided to ship on Friday." }, { type: "tool", label: "ship.sh" }, { type: "assistant", text: "Noted: shipping\non Friday." }] },
  { id: "b", title: "Build fixes", items: [{ type: "user", text: "Why does the build fail?" }] },
];

test("search finds words in titles and messages, with the words around them", () => {
  const hits = search(sessions, "friday");
  expect(hits.map((h) => [h.session, h.index, h.role])).toEqual([["a", 2, "assistant"], ["a", 0, "user"]]);
  expect(hits[1]).toMatchObject({ before: "We decided to ship on ", match: "Friday", after: "." });
  expect(search(sessions, "BUILD").map((h) => [h.session, h.index])).toEqual([["b", -1], ["b", 0]]);
  expect(search(sessions, "ship.sh")).toEqual([]); // tool activity is not searched
  expect(search(sessions, "  ")).toEqual([]);
  expect(search(sessions, "build", { only: "a" })).toEqual([]);
  expect(snippet("x".repeat(100) + "needle" + "y".repeat(100), "needle")).toEqual({ before: `…${"x".repeat(48)}`, match: "needle", after: `${"y".repeat(48)}…` });
});

async function withTurns() {
  const store = createStore({ runTurn: createEngine({ wordMs: 0, toolMs: 0 }).startTurn });
  const s = store.create("/work");
  await store.send(s.id, "first");
  await store.send(s.id, "second");
  return { store, s };
}

test("retry replaces the last reply, and edit replaces your last message and the reply after it", async () => {
  const { store, s } = await withTurns();
  const before = s.items.length;
  expect(store.changedAfter(s.id, s.items.findLastIndex((i) => i.type === "user"))).toEqual(["notes.txt"]);
  await store.retry(s.id);
  expect(s.items.length).toBe(before);
  expect(s.items.filter((i) => i.type === "user").map((i) => i.text)).toEqual(["first", "second"]);
  await store.edit(s.id, "second, said better");
  expect(s.items.filter((i) => i.type === "user").map((i) => i.text)).toEqual(["first", "second, said better"]);
  expect(s.items.length).toBe(before);
  expect(s.items.at(-1).type).toBe("assistant");
  expect(await store.edit(s.id, "  ")).toBe(false);
});

test("a branch is a new session in the same folder with the conversation up to that message", async () => {
  const { store, s } = await withTurns();
  const firstReply = s.items.findIndex((i) => i.type === "assistant" && i.text.startsWith("The steps"));
  const copy = store.branch(s.id, firstReply);
  expect(copy.folder).toBe("/work");
  expect(copy.title).toBe("first, branch");
  expect(copy.items).toEqual(s.items.slice(0, firstReply + 1));
  expect(copy.items).not.toBe(s.items);
  expect(store.selected.id).toBe(copy.id);
  expect(store.branch(copy.id, 0).title).toBe("first, branch");
});
