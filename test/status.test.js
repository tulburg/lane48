import { expect, test } from "bun:test";
import { waitingOn, ringShown, RING_AFTER } from "../ui/status.js";

const user = { type: "user", text: "hi" };

test("the ring waits on a turn that has nothing to show yet", () => {
  expect(waitingOn([user], true)).toBe(true);
  expect(waitingOn([], true)).toBe(true);
  expect(waitingOn([user], false)).toBe(false); // no turn, no ring
});

test("anything already showing progress takes the ring's place", () => {
  expect(waitingOn([user, { type: "assistant", text: "Sure" }], true)).toBe(false);
  expect(waitingOn([user, { type: "thinking", text: "hm" }], true)).toBe(false);
  expect(waitingOn([user, { type: "tool", state: "running" }], true)).toBe(false);
  expect(waitingOn([user, { type: "approval", state: "open" }], true)).toBe(false);
});

test("after a step finishes and before the next shows, the ring comes back", () => {
  expect(waitingOn([user, { type: "tool", state: "done" }], true)).toBe(true);
  expect(waitingOn([user, { type: "approval", state: "allowed" }], true)).toBe(true);
});

test("a wait shorter than 400 ms never shows the ring", () => {
  expect(RING_AFTER).toBe(400);
  expect(ringShown(null, 5000)).toBe(false);
  expect(ringShown(1000, 1399)).toBe(false);
  expect(ringShown(1000, 1400)).toBe(true);
});
