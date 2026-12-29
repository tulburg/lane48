import { expect, test } from "bun:test";
import { createEngine } from "../ui/engines/fake/engine.js";
import { createStore } from "../ui/store.js";
import { layout } from "../ui/timeline.js";

function memory(missing = []) {
  const files = new Map();
  return {
    files,
    load: async () => [...files.values()],
    save: async (id, text) => void files.set(id, text),
    remove: async (id) => void files.delete(id),
    folderExists: async (path) => !missing.includes(path),
  };
}
let clock = 0;
const open = (storage, more = {}) => createStore({ runTurn: createEngine({ wordMs: 0, toolMs: 0 }).startTurn, storage, now: () => ++clock, ...more });
const settle = () => new Promise((r) => setTimeout(r, 5));

test("sessions and their messages are back after a restart, newest first", async () => {
  const storage = memory();
  const before = open(storage);
  const a = before.create("/work/alpha");
  const b = before.create("/work/beta");
  await before.send(a.id, "for alpha");
  await before.send(b.id, "/ask");
  await settle();
  const after = open(storage);
  await after.load();
  expect(after.sessions.map((s) => [s.title, s.folder, s.status])).toEqual([["/ask", "/work/beta", "waiting"], ["for alpha", "/work/alpha", "idle"]]);
  expect(after.sessions[1].items).toEqual(a.items);
});

test("the saved checklist and each completed item stay in the timeline across messages", async () => {
  const storage = memory();
  const task = (task, status = "pending") => ({ task, status });
  const a = task("Locate the report", "completed");
  const b = task("Read the report", "completed");
  const c = task("Verify the title", "completed");
  const d = task("Verify the status", "completed");
  const before = open(storage, {
    runTurn: async (_, emit) => {
      const step = { type: "tool", id: "checklist", kind: "todos", label: "To-do list", state: "done" };
      emit({ type: "text", delta: "I’ll verify it." });
      emit({ ...step, todos: [a, task(b.task, "in_progress"), task(c.task), task(d.task)] });
      emit({ type: "tool", id: "read", kind: "read", label: "report.txt", state: "done" });
      emit({ type: "text", delta: "I found it." });
      emit({ ...step, todos: [a, b, task(c.task), task(d.task)] });
      emit({ ...step, todos: [a, b, c, d] });
      emit({ ...step, todos: [d, c, b, a] });
      emit({ ...step, todos: [d, c, b, a] });
      emit({ type: "text", delta: "Verified.", newMessage: true });
    },
  });
  const session = before.create("/work/alpha");
  await before.send(session.id, "Verify it");
  await settle();
  const after = open(storage);
  await after.load();
  const items = after.sessions[0].items;
  const entries = layout(items)[0].entries;
  const groups = entries.filter((entry) => entry.group !== undefined);
  expect(groups).toHaveLength(1);
  expect(groups[0]).toMatchObject({ words: "Read report.txt", tools: 1 });
  expect(entries.map((entry) => {
    const item = items[entry.item];
    return item?.text ?? item?.task ?? item?.kind ?? entry.words ?? entry.status;
  })).toEqual([
    "Verify it", "I’ll verify it.", "todos", a.task, "Read report.txt", "I found it.",
    b.task, c.task, d.task, "done", "Verified.",
  ]);
  expect(items.filter((item) => item.kind === "todos")).toMatchObject([{ id: "checklist", todos: [d, c, b, a] }]);
});

test("each turn records its engine and model", async () => {
  const storage = memory();
  const models = ["one", "two"];
  const store = open(storage, { identity: () => ({ engine: "E", model: models.shift() }) });
  const s = store.create("/work/alpha");
  await store.send(s.id, "first");
  await store.send(s.id, "second");
  await settle();
  const turns = JSON.parse(storage.files.get(s.id)).items.filter((i) => i.type === "user");
  expect(turns.map((t) => [t.engine, t.model])).toEqual([["E", "one"], ["E", "two"]]);
});

test("web access defaults on and can be saved off for one session", async () => {
  const storage = memory();
  const before = open(storage);
  const first = before.create("/work/alpha");
  before.create("/work/beta");
  before.setWeb(first.id, false);
  await settle();
  const seen = [];
  const after = open(storage, { runTurn: async ({ web }) => { seen.push(web); } });
  await after.load();
  await after.send(first.id, "first");
  await after.send(after.selected.id, "second");
  expect(seen).toEqual([false, true]);
});

test("Auto mode is on by default, for old sessions too, and turning it off lasts", async () => {
  const storage = memory();
  const before = open(storage);
  const off = before.create("/work/off");
  const fresh = before.create("/work/fresh");
  expect(fresh.auto).toBe(true);
  before.setAuto(off.id, false);
  await settle();
  // Saved before Auto mode was the default: off only because that was the default then.
  const old = JSON.parse(storage.files.get(fresh.id));
  delete old.autoChosen;
  old.auto = false;
  storage.files.set(fresh.id, JSON.stringify(old));
  const seen = {};
  const after = open(storage, { runTurn: async ({ folder, auto }) => { seen[folder] = auto; } });
  await after.load();
  for (const s of after.sessions) await after.send(s.id, "go");
  expect(seen).toEqual({ "/work/off": false, "/work/fresh": true });
});

test("reasoning effort is restored for text turns and a change applies from the next turn", async () => {
  const storage = memory();
  const before = open(storage);
  const s = before.create("/work/alpha");
  expect(s.effort).toBe("high");
  before.setEffort(s.id, "xhigh");
  before.setTexting(s.id, "notes");
  await settle();
  const seen = [];
  let end;
  const store = open(storage, { runTurn: (input) => { seen.push(input.effort); return new Promise((resolve) => { end = resolve; }); } });
  await store.load();
  await store.takeText("notes", 1, "first");
  store.setEffort(s.id, "off");
  expect(seen).toEqual(["xhigh"]);
  end();
  await settle();
  await store.takeText("notes", 2, "second");
  expect(seen).toEqual(["xhigh", "off"]);
  end();
});

test("a turn cut off by closing the app comes back as stopped", async () => {
  const storage = memory();
  const before = open(storage, { runTurn: (_, emit) => (emit({ type: "tool", id: "t", kind: "read", label: "a", state: "running" }), new Promise(() => {})) });
  const s = before.create("/work/alpha");
  before.send(s.id, "go");
  await new Promise((r) => setTimeout(r, 550));
  const after = open(storage);
  await after.load();
  expect(after.selected.status).toBe("idle");
  expect(after.selected.items.map((i) => i.type)).toEqual(["user", "tool", "stopped"]);
  expect(after.selected.items[1].state).toBe("failed");
});

test("rename lasts, and the first message does not undo it", async () => {
  const storage = memory();
  const store = open(storage);
  const s = store.create("/work/alpha");
  store.rename(s.id, "  Parser work ");
  store.rename(s.id, "   ");
  await store.send(s.id, "hello");
  await settle();
  const after = open(storage);
  await after.load();
  expect(after.selected.title).toBe("Parser work");
});

test("a deleted session stays deleted, even while it was running", async () => {
  const storage = memory();
  let emit;
  const store = open(storage, { runTurn: (_, e) => ((emit = e), new Promise(() => {})) });
  const a = store.create("/work/alpha");
  const b = store.create("/work/beta");
  store.send(b.id, "go");
  emit({ type: "text", delta: "x" });
  await store.remove(b.id);
  emit({ type: "text", delta: "late" });
  await new Promise((r) => setTimeout(r, 550));
  expect([...storage.files.keys()]).toEqual([a.id]);
  expect(store.selected).toBe(a);
});

test("a session whose folder is gone opens for reading only", async () => {
  const storage = memory();
  const before = open(storage);
  const s = before.create("/work/gone");
  await before.send(s.id, "hello");
  await settle();
  const after = open({ ...storage, folderExists: async () => false });
  await after.load();
  expect(after.selected.missing).toBe(true);
  expect(after.selected.items.length).toBeGreaterThan(1);
  expect(await after.send(s.id, "more")).toBe(false);
});

test("an unreadable file is reported and left alone", async () => {
  const storage = memory();
  storage.files.set("bad", "{ nope");
  const problems = [];
  const store = open(storage, { onProblem: (m) => problems.push(m) });
  store.create("/work/alpha");
  await settle();
  const after = open(storage, { onProblem: (m) => problems.push(m) });
  await after.load();
  expect(after.sessions.length).toBe(1);
  expect(problems).toEqual(["1 saved session could not be read."]);
  expect(storage.files.get("bad")).toBe("{ nope");
});

test("an unsent draft is saved with its session and back after a restart", async () => {
  const storage = memory();
  const before = open(storage);
  const a = before.create("/work/alpha");
  const b = before.create("/work/beta");
  before.setDraft(a.id, "## Plan\n- half written");
  await new Promise((r) => setTimeout(r, 600)); // drafts are saved at most every 500 ms
  const after = open(storage);
  await after.load();
  const byId = Object.fromEntries(after.sessions.map((s) => [s.id, s.draft]));
  expect(byId).toEqual({ [a.id]: "## Plan\n- half written", [b.id]: "" });
});

test("sending clears the saved draft", async () => {
  const storage = memory();
  const before = open(storage);
  const a = before.create("/work/alpha");
  before.setDraft(a.id, "hello");
  await before.send(a.id, "hello");
  await settle();
  const after = open(storage);
  await after.load();
  expect(after.sessions[0].draft).toBe("");
});

test("sessions saved before drafts existed still open", async () => {
  const storage = memory();
  storage.files.set("old", JSON.stringify({ format: 1, id: "old", title: "Old", named: false, folder: "/work/old", created: 1, status: "idle", items: [] }));
  const store = open(storage);
  await store.load();
  expect(store.sessions[0].draft).toBe("");
});
