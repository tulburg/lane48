import { expect, test } from "bun:test";
import { describe as say, due, earliest, nextTime, parseWhen, scheduleCommand, soon, when } from "../ui/schedule.js";

// Sunday 13 December 2026, 10:20 local time.
const now = new Date(2026, 11, 13, 10, 20).getTime();
const local = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
const read = (text) => {
  const p = parseWhen(text, now);
  return p && [say(p.rule, now), p.message];
};

test("plain words become a rule, with the rest as the message", () => {
  expect(read("in 2 minutes check the build")).toEqual(["Once, today at 10:22", "check the build"]);
  expect(read("in 1 hour: tidy notes")).toEqual(["Once, today at 11:20", "tidy notes"]);
  expect(read("at 9:00 standup notes")).toEqual(["Once, tomorrow at 09:00", "standup notes"]);
  expect(read("today at 3pm, ship it")).toEqual(["Once, today at 15:00", "ship it"]);
  expect(read("tomorrow at 8:30 run tests")).toEqual(["Once, tomorrow at 08:30", "run tests"]);
  expect(read("on 2026-12-20 at 10:00 release")).toEqual(["Once, Sun 20 Dec at 10:00", "release"]);
  expect(read("on friday at 17:00 week notes")).toEqual(["Once, Fri 18 Dec at 17:00", "week notes"]);
  expect(read("every weekday at 9:00 check the build")).toEqual(["Every weekday at 09:00", "check the build"]);
  expect(read("every day at 7am")).toEqual(["Every day at 07:00", ""]);
  expect(read("daily at 18:15 summary")).toEqual(["Every day at 18:15", "summary"]);
  expect(read("every monday and friday at 17:00 Tidy Notes")).toEqual(["Every Monday and Friday at 17:00", "Tidy Notes"]);
  expect(read("on fridays at 16:00 retro")).toEqual(["Every Friday at 16:00", "retro"]);
  expect(read("every 3 hours pull and test")).toEqual(["Every 3 hours", "pull and test"]);
});

test("what is not a time is refused, not guessed", () => {
  for (const text of ["check the build", "at 25:00 x", "in 0 minutes x", "every 0 hours", "every blursday at 9:00", "today at 8:00 too late"]) expect(parseWhen(text, now)).toBeNull();
});

test("next times: once, on chosen days, and every few hours", () => {
  expect(nextTime({ kind: "once", at: local(13, 11) }, now)).toBe(local(13, 11));
  expect(nextTime({ kind: "once", at: local(13, 11) }, local(13, 11))).toBeNull();
  const weekdays = { kind: "days", days: [1, 2, 3, 4, 5], time: "09:00" };
  expect(nextTime(weekdays, now)).toBe(local(14, 9)); // the 13th is a Sunday in 2026
  expect(nextTime(weekdays, local(18, 9))).toBe(local(21, 9)); // Friday after 9:00 is Monday
  expect(nextTime({ kind: "days", days: [0], time: "12:00" }, now)).toBe(local(13, 12));
  const hours = { kind: "hours", every: 3, from: local(13, 10) };
  expect(nextTime(hours, now)).toBe(local(13, 13));
  expect(nextTime(hours, local(13, 13))).toBe(local(13, 16));
});

test("a missed schedule is due once, and the sidebar shows only what is within the hour", () => {
  const list = [{ id: "a", next: local(13, 9) }, { id: "b", next: local(13, 10, 50) }, { id: "c", next: local(14, 9) }, { id: "d", next: null }];
  expect(due(list, now).map((s) => s.id)).toEqual(["a"]);
  expect(soon(list, now).id).toBe("a");
  expect(soon(list.slice(1), now).id).toBe("b");
  expect(soon(list.slice(2), now)).toBeNull();
  expect(earliest([{ schedules: list.slice(1) }, { schedules: [] }])).toBe(local(13, 10, 50));
  expect(when(local(14, 9), now)).toBe("tomorrow at 09:00");
});

test("/schedule in the composer reads back the sentence before saving", () => {
  expect(scheduleCommand("hello", now)).toBeNull();
  expect(scheduleCommand("/schedule", now).hint).toContain("Write when");
  expect(scheduleCommand("/schedule soon", now).hint).toContain("Start with a time");
  expect(scheduleCommand("/schedule every day at 9:00", now).hint).toBe("Every day at 09:00. Now write the message to send");
  const { parsed } = scheduleCommand("/schedule every weekday at 9:00 check the build", now);
  expect([say(parsed.rule, now), parsed.message]).toEqual(["Every weekday at 09:00", "check the build"]);
});

import { createEngine } from "../ui/engines/fake/engine.js";
import { createStore } from "../ui/store.js";

function setup() {
  let clock = local(13, 10, 20);
  const timers = [];
  const store = createStore({
    runTurn: createEngine({ wordMs: 0, toolMs: 0 }).startTurn,
    now: () => clock,
    setTimer: (f, ms) => timers.push({ f, at: clock + ms }),
  });
  const advance = (ms) => {
    clock += ms;
    for (const t of timers.filter((t) => t.at <= clock)) t.f();
  };
  return { store, advance, at: () => clock };
}
const settle = () => new Promise((r) => setTimeout(r, 20));
const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
};

test("a schedule two minutes ahead sends its message as a normal turn, and leaves the draft alone", async () => {
  const { store, advance } = setup();
  const s = store.create("/work");
  store.setDraft(s.id, "half written");
  store.addSchedule(s.id, { ...parseWhen("in 2 minutes check the build", local(13, 10, 20)), message: "check the build" });
  advance(60_000);
  expect(store.fireDue()).toEqual([]);
  advance(60_000);
  expect(store.fireDue().map((x) => x.message)).toEqual(["check the build"]);
  await until(() => s.status === "idle");
  expect(s.items[0]).toMatchObject({ type: "user", text: "check the build", by: "schedule" });
  expect(s.items.at(-1).type).toBe("assistant");
  expect(s.draft).toBe("half written");
  expect(s.schedules).toEqual([]); // once, so it is gone
});

test("a schedule due while a turn runs fires once, after that turn", async () => {
  const { store, advance } = setup();
  const s = store.create("/work");
  store.addSchedule(s.id, { rule: { kind: "hours", every: 1, from: local(13, 10, 20) }, message: "pull" });
  const running = store.send(s.id, "a message by hand");
  advance(3 * 60 * 60_000); // three hours pass while it runs: due three times over
  expect(store.busy(s.id)).toBe(true);
  expect(store.fireDue()).toEqual([]); // busy: not now
  await running;
  expect(store.fireDue().map((x) => x.message)).toEqual(["pull"]);
  expect(store.fireDue()).toEqual([]);
  await settle();
  expect(s.items.filter((i) => i.by === "schedule")).toHaveLength(1);
  expect(s.schedules[0].next).toBe(local(13, 14, 20));
});

test("an approval left unanswered in a scheduled turn stops it after the set time", async () => {
  const { store, advance } = setup();
  const s = store.create("/work");
  store.addSchedule(s.id, { rule: { kind: "once", at: local(13, 10, 21) }, message: "/run", approvalMinutes: 5 });
  advance(60_000);
  store.fireDue();
  await until(() => s.status === "waiting");
  expect(s.status).toBe("waiting");
  advance(4 * 60_000);
  expect(s.status).toBe("waiting");
  advance(60_000);
  expect(s.status).toBe("failed");
  expect(s.items.at(-1).text).toBe("Stopped: the approval request was not answered within 5 minutes.");
  expect(s.items.find((i) => i.type === "approval").state).toBe("lapsed");
});

test("skip moves a repeating schedule on, and removes one that fires once", () => {
  const { store } = setup();
  const s = store.create("/work");
  const daily = store.addSchedule(s.id, { rule: { kind: "days", days: [0, 1, 2, 3, 4, 5, 6], time: "11:00" }, message: "a" });
  const once = store.addSchedule(s.id, { rule: { kind: "once", at: local(13, 12) }, message: "b" });
  store.skipSchedule(s.id, daily.id);
  store.skipSchedule(s.id, once.id);
  expect(s.schedules.map((x) => [x.message, x.next])).toEqual([["a", local(14, 11)]]);
  store.removeSchedule(s.id, daily.id);
  expect(s.schedules).toEqual([]);
  expect(store.addSchedule(s.id, { rule: { kind: "once", at: local(13, 9) }, message: "past" })).toBeNull();
});
