import { expect, test } from "bun:test";
import { activity, activityLine, turnOf } from "../ui/activity.js";
import { clockTime } from "../ui/schedule.js";
import { createStore } from "../ui/store.js";

const bg = (id, state, more = {}) => ({ type: "tool", id, kind: "background", label: id, state, ...more });
const helper = (id, state, more = {}) => ({ type: "tool", id, kind: "helper", label: id, state, ...more });

test("processes and helpers by state, newest finished first; other steps are not listed", () => {
  const items = [{ type: "user", text: "go" }, bg("bg1", "done"), helper("h1", "running"), { type: "tool", id: "r", kind: "read", state: "done" }, helper("h2", "running", { note: "Queued" }), bg("bg2", "running"), helper("h3", "failed")];
  expect(activity(items)).toEqual({ running: [2, 5], queued: [4], finished: [6, 1] });
});

test("each row says what it is and where it stands", () => {
  const at = new Date(2026, 11, 13, 14, 2).getTime();
  expect(activityLine(bg("b", "running", { at }))).toBe(`Background · since ${clockTime(at)}`);
  expect(activityLine(bg("b", "done", { note: "Stopped", ended: at }))).toBe(`Background · stopped ${clockTime(at)}`);
  expect(activityLine(bg("b", "done", { note: "Exit code 0" }))).toBe("Background · exit code 0");
  expect(activityLine(helper("h", "running", { output: "a: done\nb: done" }))).toBe("Helper · 2 steps");
  expect(activityLine(helper("h", "running", { note: "Queued" }))).toBe("Helper · waiting for a free slot");
  expect(activityLine(helper("h", "failed", { note: "Stopped" }))).toBe("Helper · stopped");
  expect(activityLine(helper("h", "failed", { note: "no model" }))).toBe("Helper · failed: no model");
  expect(activityLine(helper("h", "done"), 3)).toBe("Helper · finished · turn 3");
});

test("a tool row records when it started and when it ended", () => {
  const turns = [];
  const store = createStore({ runTurn: (input, emit) => new Promise(() => turns.push(emit)) });
  const s = store.create("/work");
  store.send(s.id, "go");
  turns[0]({ type: "tool", id: "h", kind: "helper", label: "x", state: "running" });
  expect(typeof s.items.at(-1).at).toBe("number");
  expect(s.items.at(-1).ended).toBeUndefined();
  turns[0]({ type: "tool", id: "h", kind: "helper", label: "x", state: "done" });
  expect(typeof s.items.at(-1).ended).toBe("number");
});

test("the turn an item came from", () => {
  const items = [{ type: "user" }, bg("a", "done"), { type: "assistant" }, { type: "user" }, helper("h", "running")];
  expect([turnOf(items, 1), turnOf(items, 4)]).toEqual([1, 2]);
});
