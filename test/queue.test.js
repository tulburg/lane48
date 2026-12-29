import { expect, test } from "bun:test";
import { createStore } from "../ui/store.js";

function memory() {
  const files = new Map();
  return {
    load: async () => [...files.values()],
    save: async (id, text) => { files.set(id, text); },
    remove: async (id) => { files.delete(id); },
    folderExists: async () => true,
  };
}

async function until(predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return;
    await Bun.sleep(5);
  }
  throw new Error("The queue did not reach the expected state.");
}

test("edit and remove queued follow-ups while retaining the other draft and attachments", async () => {
  const seen = [];
  let finish;
  const store = createStore({
    runTurn(input, emit) {
      seen.push(input);
      if (seen.length === 1) return new Promise((resolve) => { finish = resolve; });
      emit({ type: "text", delta: "Done." });
    },
  });
  const s = store.create("/tmp/project");
  const attachment = { name: "notes.txt", path: "notes.txt", size: 12, mime: "text/plain" };
  const first = store.send(s.id, "First");
  store.setAttachments(s.id, [attachment]);
  store.queueDraft(s.id, "Queued one");
  store.queueDraft(s.id, "Queued two");
  const [one, two] = s.queue;
  store.setDraft(s.id, "An unrelated draft");
  store.editQueued(s.id, one.id);
  expect(s.draft).toBe("Queued one");
  expect(s.attachments).toEqual([attachment]);
  store.removeQueued(s.id, two.id);
  finish();
  await first;
  expect(seen).toHaveLength(1);
  store.queueDraft(s.id, "Edited follow-up");
  await until(() => !store.busy(s.id) && seen.length === 2);
  expect(seen.map((turn) => turn.messages.at(-1).text.split("\n\n").at(-1))).toEqual(["First", "Edited follow-up"]);
  expect(s.items.filter((item) => item.type === "user").at(-1).attachments).toEqual([attachment]);
  expect(s.draft).toBe("An unrelated draft");
});

test("restarting dispatches ready queued entries once and in order", async () => {
  const storage = memory();
  const before = createStore({ storage, canDispatch: () => false, runTurn: () => {} });
  const s = before.create("/tmp/project");
  before.setAttachments(s.id, [{ name: "notes.txt", path: "notes.txt" }]);
  before.queueDraft(s.id, "first");
  before.queueDraft(s.id, "second");
  await Bun.sleep(5);
  const seen = [];
  const after = createStore({ storage, runTurn: ({ messages }) => { seen.push(messages.at(-1).text.split("\n\n").at(-1)); } });
  await after.load();
  await until(() => seen.length === 2 && !after.busy(s.id));
  expect(seen).toEqual(["first", "second"]);
  expect(after.selected.items.filter((item) => item.type === "user")[0].attachments[0].name).toBe("notes.txt");
  await Bun.sleep(5);
  const reopened = createStore({ storage, runTurn: () => { throw new Error("unexpected replay"); } });
  await reopened.load();
  expect(reopened.selected.queue).toEqual([]);
  expect(reopened.selected.items.filter((item) => item.type === "user").map((item) => item.text)).toEqual(seen);
});

test("approval holds the queue and Stop holds it until explicit resume", async () => {
  const seen = [];
  const store = createStore({
    runTurn({ messages, signal }, emit) {
      seen.push(messages.at(-1).text.split("\n\n").at(-1));
      if (seen.length > 1) return;
      return new Promise((resolve) => {
        signal.addEventListener("abort", resolve, { once: true });
        emit({ type: "approval", kind: "command", id: "confirm", label: "Fixture", answer: resolve });
      });
    },
  });
  const s = store.create("/tmp/project");
  const first = store.send(s.id, "First");
  store.queueDraft(s.id, "Follow-up");
  expect(s.status).toBe("waiting");
  expect(store.active(s.id)).toBe(true);
  expect(store.resumeQueue(s.id)).toBe(false);
  expect(seen).toEqual(["First"]);
  store.stop(s.id);
  await first;
  expect(s.queueHold).toBe("stopped");
  expect(seen).toEqual(["First"]);
  expect(store.resumeQueue(s.id)).toBe(true);
  await until(() => seen.length === 2 && !store.busy(s.id));
  expect(seen).toEqual(["First", "Follow-up"]);
});

test("an interrupted dispatched message is not replayed after a restart", async () => {
  const storage = memory();
  let start;
  const started = new Promise((resolve) => { start = resolve; });
  let ready = false;
  const before = createStore({
    storage,
    canDispatch: () => ready,
    runTurn({ signal }) {
      start();
      return new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    },
  });
  const session = before.create("/tmp/project");
  before.queueDraft(session.id, "Already dispatched");
  before.queueDraft(session.id, "Still queued");
  ready = true;
  before.dispatchQueues();
  await started;
  const seen = [];
  const after = createStore({
    storage,
    runTurn({ messages }) { seen.push(messages.at(-1).text.split("\n\n").at(-1)); },
  });
  await after.load();
  expect(after.selected.queueHold).toBe("interrupted");
  expect(after.selected.queue.map(({ text }) => text)).toEqual(["Still queued"]);
  expect(seen).toEqual([]);
  after.resumeQueue(session.id);
  await until(() => !after.busy(session.id) && seen.length === 1);
  expect(seen).toEqual(["Still queued"]);
});

// Send now (S-21): each turn waits for the test, and a stopped one ends a little later.
function steering(options = {}) {
  const turns = [];
  let running = 0;
  const store = createStore({
    ...options,
    runTurn: (input, emit) => {
      if (++running > 1) throw new Error("Two turns at once");
      return new Promise((end) => {
        const over = () => { running--; end(); };
        turns.push({ input, emit, end: over, said: input.messages.at(-1).text });
        input.signal.addEventListener("abort", () => setTimeout(over, 10), { once: true });
      });
    },
  });
  const s = store.create("/tmp/project");
  const mine = () => s.items.filter((i) => i.type === "user").map((i) => i.text);
  return { store, turns, s, mine };
}

test("Send now on the second of three stops the reply and runs it, then the others in order", async () => {
  const { store, turns, s, mine } = steering();
  store.send(s.id, "start");
  turns[0].emit({ type: "text", delta: "Looking at the" });
  for (const text of ["one", "two", "three"]) store.queueDraft(s.id, text);
  expect(store.sendNow(s.id, s.queue[1].id)).toBe(true);
  expect(turns).toHaveLength(1); // not before the stopped turn has ended
  expect(turns[0].input.signal.aborted).toBe(true);
  await until(() => turns.length === 2);
  expect(s.queueHold).toBe(null);
  expect(s.items.map((i) => i.text ?? i.type)).toEqual(["start", "Looking at the", "stopped", "two"]);
  expect(s.queue.map((e) => e.text)).toEqual(["one", "three"]);
  turns[1].end();
  await until(() => turns.length === 3);
  turns[2].end();
  await until(() => turns.length === 4);
  turns[3].end();
  await until(() => !store.busy(s.id));
  expect(mine()).toEqual(["start", "two", "one", "three"]);
});

test("the next reply is told what was done, what was cut off and what still runs", async () => {
  const { store, turns, s } = steering();
  store.send(s.id, "start");
  turns[0].emit({ type: "tool", id: "a", kind: "change", label: "notes.txt", state: "running" });
  turns[0].emit({ type: "tool", id: "a", kind: "change", label: "notes.txt", state: "done" });
  turns[0].emit({ type: "tool", id: "b", kind: "background", label: "bun run worker", state: "running" });
  turns[0].emit({ type: "tool", id: "c", kind: "command", label: "sleep 60", state: "running" });
  store.queueDraft(s.id, "do this instead");
  store.sendNow(s.id, s.queue[0].id);
  await until(() => turns.length === 2);
  expect(turns[1].said).toContain("- Edited notes.txt\n- Started bun run worker (still running)\n- Ran sleep 60 (cut off before it finished)");
  expect(turns[1].said).toEndWith("do this instead");
  expect(s.items.at(-1).text).toBe("do this instead"); // the note is for the model only
  expect(s.items.find((i) => i.id === "b").state).toBe("running");
});

test("Send now withdraws an open approval, and an answer after that does nothing", async () => {
  const { store, turns, s } = steering();
  const answers = [];
  store.send(s.id, "start");
  turns[0].emit({ type: "approval", id: "ok", kind: "command", label: "rm x", answer: (a) => answers.push(a) });
  store.queueDraft(s.id, "never mind");
  store.sendNow(s.id, s.queue[0].id);
  store.answer(s.id, "ok", true);
  await until(() => turns.length === 2);
  expect(s.items.find((i) => i.type === "approval").state).toBe("lapsed");
  expect(answers).toEqual([]);
});

test("two quick presses, and a press as the reply ends, each send the message once", async () => {
  const { store, turns, s, mine } = steering();
  store.send(s.id, "start");
  store.queueDraft(s.id, "one");
  const { id } = s.queue[0];
  store.sendNow(s.id, id);
  store.sendNow(s.id, id);
  await until(() => turns.length === 2);
  expect(store.sendNow(s.id, id)).toBe(false); // already sent
  store.queueDraft(s.id, "two");
  turns[1].end();
  store.sendNow(s.id, s.queue[0].id);
  await until(() => turns.length === 3);
  await Bun.sleep(30);
  expect(turns).toHaveLength(3);
  expect(mine()).toEqual(["start", "one", "two"]);
});

test("with the queue paused, Send now sends that message first and the queue carries on", async () => {
  const { store, turns, s, mine } = steering();
  store.send(s.id, "start");
  store.queueDraft(s.id, "one");
  store.queueDraft(s.id, "two");
  store.stop(s.id);
  await until(() => !store.busy(s.id));
  expect(s.queueHold).toBe("stopped");
  store.sendNow(s.id, s.queue[1].id);
  await until(() => turns.length === 2);
  turns[1].end();
  await until(() => turns.length === 3);
  expect(mine()).toEqual(["start", "two", "one"]);
  expect(turns[1].said).not.toContain("[Lane48:"); // you stopped that reply yourself, so there is no note
});

test("Send now does nothing while editing, without the engine, or without the folder", () => {
  let up = true;
  const { store, turns, s } = steering({ canDispatch: () => up });
  store.send(s.id, "start");
  store.queueDraft(s.id, "one");
  store.queueDraft(s.id, "two");
  const { id } = s.queue[1];
  store.editQueued(s.id, s.queue[0].id);
  expect(store.sendNow(s.id, id)).toBe(false);
  store.cancelQueueEdit(s.id);
  up = false;
  expect(store.sendNow(s.id, id)).toBe(false);
  up = true;
  s.missing = true;
  expect(store.sendNow(s.id, id)).toBe(false);
  expect(turns[0].input.signal.aborted).toBe(false);
});

test("a message that cannot be saved goes back to its place in the queue", async () => {
  const storage = memory();
  const save = storage.save;
  storage.save = async (id, text) => {
    if (JSON.parse(text).items.some((i) => i.text === "two")) throw new Error("disk full");
    return save(id, text);
  };
  const { store, turns, s } = steering({ storage });
  store.send(s.id, "start");
  for (const text of ["one", "two", "three"]) store.queueDraft(s.id, text);
  store.sendNow(s.id, s.queue[1].id);
  await until(() => s.queueHold === "storage");
  expect(s.queue.map((e) => e.text)).toEqual(["one", "two", "three"]);
  expect(turns).toHaveLength(1);
});

test("a session closed between the stop and the send still has the message", async () => {
  const storage = memory();
  const { store, s } = steering({ storage });
  store.send(s.id, "start");
  store.queueDraft(s.id, "one");
  store.sendNow(s.id, s.queue[0].id);
  await Bun.sleep(1);
  const after = createStore({ storage, canDispatch: () => false, runTurn: () => {} });
  await after.load();
  expect(after.selected.queue.map((e) => e.text)).toEqual(["one"]);
});
