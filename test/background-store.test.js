// S-14: background process rows in a session, and turns started by a watch.
import { expect, test } from "bun:test";
import { createStore } from "../ui/store.js";

function handEngine() {
  const turns = [];
  const runTurn = (input, emit) => new Promise((end, fail) => turns.push({ ...input, emit, end, fail }));
  return { turns, runTurn };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

function opened() {
  const { turns, runTurn } = handEngine();
  const store = createStore({ runTurn, setTimer: () => {} });
  const s = store.create("/work/site");
  return { store, s, turns };
}

test("a turn knows its session, and a background row stays running after the turn, then shows how it ended", async () => {
  const { store, s, turns } = opened();
  store.send(s.id, "start the dev server");
  expect(turns[0].session).toBe(s.id);
  turns[0].emit({ type: "tool", id: "bg1", kind: "background", label: "npm run dev", state: "running", note: "bg1" });
  turns[0].emit({ type: "tool", id: "t2", kind: "command", label: "ls", state: "running" });
  turns[0].end();
  await settle();
  const row = s.items.find((i) => i.id === "bg1");
  expect(row.state).toBe("running"); // outlives the turn
  expect(s.items.find((i) => i.id === "t2").state).toBe("failed"); // an ordinary command does not
  store.backgroundNews({ session: s.id, id: "bg1", state: "stopped", code: "SIGTERM", output: "Ready on :3000" });
  expect(row).toMatchObject({ state: "done", note: "Stopped", output: "Ready on :3000" });
  store.backgroundNews({ session: s.id, id: "bg1", state: "failed", code: 1, output: "" });
  expect(row).toMatchObject({ state: "failed", note: "Exit code 1" });
  store.backgroundNews({ session: "gone", id: "bg1", state: "done", code: 0 }); // nothing to update
});

test("a fired watch runs a turn marked as started by it, after the turn running now", async () => {
  const { store, s, turns } = opened();
  store.send(s.id, "watch the tests");
  expect(store.takeWatch(s.id, "Your watch on bg1 saw \"failed\"", "bg1")).toBe(true);
  expect(turns.length).toBe(1); // waits for the running turn
  turns[0].end();
  await settle();
  expect(turns.length).toBe(2);
  expect(s.items.at(-1)).toMatchObject({ type: "user", text: "Your watch on bg1 saw \"failed\"", by: "watch", background: "bg1" });
  expect(store.takeWatch("nobody", "x", "bg1")).toBe(false);
});

test("a session copied from one with a running background process does not claim it", () => {
  const { store, s, turns } = opened();
  store.send(s.id, "start it");
  turns[0].emit({ type: "tool", id: "bg1", kind: "background", label: "npm run dev", state: "running", note: "bg1" });
  const copy = store.branch(s.id, 1);
  expect(copy.items.find((i) => i.id === "bg1")).toMatchObject({ state: "done", note: "Runs in the session this came from" });
  expect(s.items.find((i) => i.id === "bg1").state).toBe("running");
});

test("in a texted session, a turn started by a watch the texted turn set is texted back too", async () => {
  const { turns, runTurn } = handEngine();
  const sent = [];
  const store = createStore({ runTurn, setTimer: () => {}, textOut: (code, words) => sent.push([code, words]) });
  const s = store.create("/work/site");
  store.setTexting(s.id, "site");
  await store.takeText("site", 1, "start the dev server and tell me when it is ready");
  turns[0].emit({ type: "tool", id: "w1", kind: "watch", label: "bg1 for \"Ready\"", state: "done" });
  turns[0].emit({ type: "text", delta: "Starting it." });
  turns[0].end();
  await settle();
  store.takeWatch(s.id, "Your watch saw Ready on :5173", "bg1");
  turns[1].emit({ type: "text", delta: "It is ready on http://localhost:5173." });
  turns[1].end();
  await settle();
  expect(sent.map(([, w]) => w)).toEqual(["Starting it.", "It is ready on http://localhost:5173."]);
  // A watch set by a turn you typed at the Mac does not text you.
  const t = store.create("/work/other");
  store.setTexting(t.id, "other");
  store.send(t.id, "watch the tests");
  turns[2].emit({ type: "tool", id: "w2", kind: "watch", label: "bg2", state: "done" });
  turns[2].end();
  await settle();
  store.takeWatch(t.id, "Your watch saw failed", "bg2");
  turns[3].emit({ type: "text", delta: "A test failed." });
  turns[3].end();
  await settle();
  expect(sent.length).toBe(2);
});
