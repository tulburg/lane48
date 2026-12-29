import { afterAll, expect, test } from "bun:test";
import { cleanTitle, writeTitle } from "../ui/engines/local/title.js";
import { createHost } from "../ui/engine.js";
import { createStore } from "../ui/store.js";

// Short session titles (S-22).
const asked = [];
let answer = () => Response.json({ choices: [{ finish_reason: "stop", message: { content: "Retry settings in the worker" } }] });
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => (asked.push(await req.json()), answer()) });
afterAll(() => void server.stop(true));
const runtime = { name: "Stand in", url: `http://127.0.0.1:${server.port}`, model: "m", effort: true, efforts: { off: "low" }, options: { temperature: 0.6 } };
const talk = [{ role: "user", text: "why does the worker retry forever" }, { role: "assistant", text: "The backoff has no limit." }];
const settle = () => new Promise((r) => setTimeout(r, 5));

test("only a short phrase counts as a title", () => {
  expect(cleanTitle("Retry settings in the worker")).toBe("Retry settings in the worker");
  expect(cleanTitle('**Title: "Fix the login test."**\n')).toBe("Fix the login test");
  expect(cleanTitle("Résumé des ventes")).toBe("Résumé des ventes");
  for (const bad of ["", null, "NONE", "None.", "...", "One\nTwo", "x".repeat(49), "<think>hm</think>", '{"title":"a"}']) expect(cleanTitle(bad)).toBe(null);
});

test("the request is small, has no tools and asks for the least thinking", async () => {
  asked.length = 0;
  expect(await writeTitle(runtime, [{ role: "user", text: "y".repeat(9000) }, talk[1]])).toBe("Retry settings in the worker");
  const [body] = asked;
  expect(body.tools).toBeUndefined();
  expect(body).toMatchObject({ model: "m", stream: false, reasoning_effort: "low" });
  expect(body.max_tokens).toBeLessThanOrEqual(400);
  expect(JSON.stringify(body.messages).length).toBeLessThan(4000);
});

test("a cut off answer, a refusal and a server that takes too long give no title", async () => {
  const good = answer;
  answer = () => Response.json({ choices: [{ finish_reason: "length", message: { content: "Retry" } }] });
  expect(await writeTitle(runtime, talk)).toBe(null);
  answer = () => new Response("busy", { status: 500 });
  expect(writeTitle(runtime, talk)).rejects.toThrow("answered 500");
  answer = async () => (await Bun.sleep(400), new Response("late"));
  const from = Date.now();
  await expect(writeTitle(runtime, talk, { ms: 50 })).rejects.toThrow();
  expect(Date.now() - from).toBeLessThan(1000);
  answer = good;
});

// A store whose replies and titles the test finishes by hand.
function open(saved = []) {
  const turns = [];
  const titles = [];
  const disk = new Map(saved.map((text) => [JSON.parse(text).id, text]));
  const storage = { load: async () => [...disk.values()], save: async (id, text) => void disk.set(id, text), remove: async (id) => void disk.delete(id), folderExists: async () => true };
  const store = createStore({
    storage,
    runTurn: (input, emit) => new Promise((end, fail) => turns.push({ input, emit, end, fail })),
    writeTitle: (input) => new Promise((give, fail) => titles.push({ input, give, fail })),
  });
  return { store, turns, titles, disk };
}
const long = "hey so the worker keeps retrying failed jobs forever in staging, can you look";
const reply = async (turn, delta = "It has no limit.") => {
  turn.emit({ type: "text", delta });
  turn.end();
  await settle();
};

test("the first line stands until the first reply is done, then the title replaces it and is saved", async () => {
  const { store, turns, titles, disk } = open();
  const s = store.create("/work/api");
  store.send(s.id, long);
  await settle();
  expect(s.title).toStartWith("hey so the worker");
  expect(titles.length).toBe(0); // nothing competes with the first reply
  await reply(turns[0]);
  expect(titles.length).toBe(1);
  expect(store.titling(s.id)).toBe(true);
  expect(titles[0].input.messages).toEqual([{ role: "user", text: long }, { role: "assistant", text: "It has no limit." }]);
  titles[0].give("Endless job retries");
  await settle();
  expect(s.title).toBe("Endless job retries");
  expect(store.titling(s.id)).toBe(false);
  const again = open([...disk.values()]);
  await again.store.load();
  expect(again.store.sessions[0].title).toBe("Endless job retries");
  store.send(s.id, "and now?");
  await reply(turns[1]);
  expect(titles.length).toBe(1); // once is enough
});

test("a rename during generation wins, and survives reopening", async () => {
  const { store, turns, titles, disk } = open();
  const s = store.create("/work/api");
  store.send(s.id, long);
  await reply(turns[0]);
  store.rename(s.id, "Mine");
  titles[0].give("Endless job retries");
  await settle();
  expect(s.title).toBe("Mine");
  const again = open([...disk.values()]);
  await again.store.load();
  expect(again.store.sessions[0]).toMatchObject({ title: "Mine", named: true });
});

test("a failure keeps the first line, and later replies try twice more at most", async () => {
  const { store, turns, titles } = open();
  const s = store.create("/work/api");
  for (let i = 0; i < 5; i++) {
    store.send(s.id, i ? "more" : long);
    await reply(turns[i]);
    if (i === 0) titles[0].fail(new Error("timed out"));
    else titles[i]?.give(null);
    await settle();
  }
  expect(titles.length).toBe(3);
  expect(s.title).toStartWith("hey so the worker");
  expect(store.titling(s.id)).toBe(false);
});

test("a failed reply asks for no title, and a deleted session stays deleted", async () => {
  const { store, turns, titles, disk } = open();
  const s = store.create("/work/api");
  store.send(s.id, long);
  turns[0].fail(new Error("no model"));
  await settle();
  expect(titles.length).toBe(0);
  store.send(s.id, "again");
  await reply(turns[1]);
  await store.remove(s.id);
  titles[0].give("Endless job retries");
  await settle();
  expect(disk.size).toBe(0);
});

test("sessions saved before this keep their titles", async () => {
  const old = JSON.stringify({ format: 1, id: "o", title: "why does the wor…", named: false, folder: "/w", created: 1, status: "idle", items: [{ type: "user", text: "hi" }] });
  const { store, turns, titles } = open([old]);
  await store.load();
  store.send("o", "more");
  await reply(turns[0]);
  expect(titles.length).toBe(0);
  expect(store.sessions[0].title).toBe("why does the wor…");
});

test("an engine that writes no titles gives none", async () => {
  const host = createHost({ readSettings: async () => ({ engine: "x" }), loadEngine: async () => ({ name: "x", health: async () => ({ ok: true }), models: async () => [{ id: "m", name: "m" }] }) });
  await host.check();
  expect(await host.title({ messages: talk })).toBe(null);
});
