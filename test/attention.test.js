import { expect, test } from "bun:test";
import { attention, badge, watching } from "../ui/attention.js";
import { createEngine } from "../ui/engines/fake/engine.js";
import { createStore } from "../ui/store.js";

const session = (status, items) => ({ title: "Fix the build", status, items });

test("a finished, failed or waiting turn is worth a notification; one still running is not", () => {
  expect(attention("running", session("idle", [{ type: "user", text: "go" }, { type: "assistant", text: "## Done\nAll **tests** pass." }]))).toEqual({ title: "Fix the build", body: "Done All tests pass." });
  expect(attention("running", session("failed", [{ type: "error", text: "oMLX could not be reached." }]))).toEqual({ title: "Fix the build", body: "Failed. oMLX could not be reached." });
  expect(attention("running", session("waiting", [{ type: "assistant", text: "Which one?" }])).body).toBe("Which one?");
  expect(attention("running", session("running", []))).toBeNull();
  expect(attention("idle", session("idle", []))).toBeNull();
  expect(attention("running", session("idle", [{ type: "stopped" }]))).toBeNull(); // you pressed Stop
});

test("an approval request carries its id so the notification can answer it", () => {
  const items = [{ type: "approval", id: "a1", kind: "command", label: "npm test", state: "open" }];
  expect(attention("running", session("waiting", items))).toEqual({ title: "Fix the build", body: "Asks to run npm test", approval: "a1" });
  expect(attention("waiting", session("waiting", items))).toBeNull(); // already notified
});

test("nothing is notified for the open session while the window is in front", () => {
  expect(watching(true, "s1", "s1")).toBe(true);
  expect(watching(false, "s1", "s1")).toBe(false);
  expect(watching(true, "s2", "s1")).toBe(false);
});

test("unread and muted are kept with the session, and the badge counts unread sessions", async () => {
  const files = new Map();
  const storage = { load: async () => [...files.values()], save: async (id, t) => void files.set(id, t), remove: async () => {}, folderExists: async () => true };
  const runTurn = createEngine({ wordMs: 0, toolMs: 0 }).startTurn;
  const before = createStore({ runTurn, storage });
  const a = before.create("/a");
  const b = before.create("/b");
  before.setUnread(a.id, true);
  before.setMuted(b.id, true);
  expect(badge(before.sessions)).toBe(1);
  await new Promise((r) => setTimeout(r, 5));
  const after = createStore({ runTurn, storage });
  await after.load();
  const byFolder = Object.fromEntries(after.sessions.map((s) => [s.folder, [s.unread, s.muted]]));
  expect(byFolder).toEqual({ "/a": [true, false], "/b": [false, true] });
});
