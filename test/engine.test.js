import { expect, test } from "bun:test";
import { createHost } from "../ui/engine.js";
import { createEngine } from "../ui/engines/fake/engine.js";
import { createStore } from "../ui/store.js";

const quick = () => createEngine({ wordMs: 0, toolMs: 0 });
const until = async (ok) => {
  for (let i = 0; i < 500 && !ok(); i++) await new Promise((r) => setTimeout(r, 2));
  expect(ok()).toBe(true);
};
async function open(loadEngine = async () => quick()) {
  const host = createHost({ readSettings: async () => ({ engine: "fake" }), loadEngine });
  await host.check();
  const store = createStore({ runTurn: host.runTurn, identity: host.identity });
  return { host, store, session: store.create("/work/alpha") };
}

test("the setting names the engine folder to load", async () => {
  const host = createHost({ readSettings: async () => ({ engine: "fake" }) });
  expect(await host.check()).toMatchObject({ ok: true, engine: "Fake engine", model: { id: "scripted" } });
});

test("a full turn on the fake engine, tool activity included", async () => {
  const { store, session } = await open();
  await store.send(session.id, "hello");
  expect(session.status).toBe("idle");
  expect(session.items.map((i) => i.type)).toEqual(["user", "assistant", "tool", "tool", "assistant"]);
  expect(session.items[0]).toMatchObject({ engine: "Fake engine", model: "scripted" });
  expect(session.items.filter((i) => i.type === "tool").every((i) => i.state === "done")).toBe(true);
});

test("the engine gets the conversation so far", async () => {
  const seen = [];
  const engine = { ...quick(), startTurn: async ({ messages }, emit) => (seen.push(messages), emit({ type: "text", delta: "reply" })) };
  const { store, session } = await open(async () => engine);
  await store.send(session.id, "one");
  await store.send(session.id, "two");
  expect(seen[1]).toEqual([{ role: "user", text: "one" }, { role: "assistant", text: "reply" }, { role: "user", text: "two" }]);
});

for (const [allowed, state, tools] of [[true, "allowed", 1], [false, "refused", 0]]) {
  test(`a command waits for approval and is ${state}`, async () => {
    const { store, session } = await open();
    const turn = store.send(session.id, "/run");
    await until(() => session.status === "waiting");
    const request = session.items.at(-1);
    expect(request).toMatchObject({ type: "approval", kind: "command", label: "ls", state: "open" });
    expect(store.busy(session.id)).toBe(true);
    store.answer(session.id, request.id, allowed);
    store.answer(session.id, request.id, !allowed); // only the first answer counts
    await turn;
    expect(request.state).toBe(state);
    expect(session.items.filter((i) => i.type === "tool").length).toBe(tools);
    expect(session.status).toBe("idle");
  });
}

test("stopping a turn lapses its approval request", async () => {
  const { store, session } = await open();
  store.send(session.id, "/run");
  await until(() => session.status === "waiting");
  store.stop(session.id);
  expect(session.items.map((i) => i.state ?? i.type)).toEqual(["user", "assistant", "lapsed", "stopped"]);
  expect(session.status).toBe("idle");
});

test("a missing engine gives a reason and a failed turn, not a crash", async () => {
  const host = createHost({ readSettings: async () => ({ engine: "gone" }) });
  const state = await host.check();
  expect(state.ok).toBe(false);
  expect(state.reason).toStartWith('The engine "gone" could not be loaded.');
  const store = createStore({ runTurn: host.runTurn });
  const s = store.create("/work/alpha");
  await store.send(s.id, "hello");
  expect(s.status).toBe("failed");
});

test("an engine that stops during a turn fails that turn and can be tried again", async () => {
  const { host, store, session } = await open();
  await store.send(session.id, "/crash");
  expect(session.status).toBe("failed");
  expect(session.items.at(-1)).toMatchObject({ type: "error", text: "The engine stopped during this turn." });
  await until(() => !host.state.ok);
  await host.check();
  await store.send(session.id, "hello again");
  expect(session.status).toBe("idle");
});

test("while the model starts, a message waits for it and is then answered", async () => {
  let up = false;
  const loadEngine = async () => {
    const e = quick();
    return { ...e, health: async () => (up ? { ok: true } : { ok: false, starting: true, reason: "Starting oMLX and loading Qwen4 35B…" }) };
  };
  const { host, store, session } = await open(loadEngine);
  expect(host.state).toMatchObject({ ok: false, starting: true, reason: "Starting oMLX and loading Qwen4 35B…", model: { id: "scripted" } });
  const sent = store.send(session.id, "hello");
  await new Promise((r) => setTimeout(r, 50));
  expect(session.items.map((i) => i.type)).toEqual(["user"]); // waiting, not failed
  expect(session.status).toBe("running");
  up = true;
  await host.check(); // the next check finds it up
  await sent;
  expect(session.status).toBe("idle");
  expect(session.items.at(-1).type).toBe("assistant");
});

test("when the engine says its server changed, the window checks again at once", async () => {
  let up = true;
  let tell;
  const loadEngine = async () => {
    const e = quick();
    return { ...e, watch: (f) => (tell = f), health: async () => (up ? { ok: true } : { ok: false, starting: true, reason: "Starting oMLX and loading Qwen4 35B…" }) };
  };
  const { host } = await open(loadEngine);
  expect(host.state.ok).toBe(true);
  up = false; // the server crashed; the engine's keeper is starting it again
  tell({ ok: false, starting: true });
  await until(() => host.state.starting === true);
  up = true;
  tell({ ok: true });
  await until(() => host.state.ok === true);
});
