// S-30: several models per runtime, a model per session, and the news when one loads or goes.
import { expect, test } from "bun:test";
import { createHost } from "../ui/engine.js";
import { effortFor } from "../ui/engines/local/agent.js";
import { createLoading } from "../ui/engines/local/loading.js";
import { modelsOf, offered, withModel } from "../ui/engines/local/runtime.js";
import { createStore } from "../ui/store.js";

const omlx = {
  name: "oMLX",
  url: "http://127.0.0.1:1/v1",
  model: "qwen",
  models: {
    qwen: { label: "Qwen4 35B", options: { temperature: 0.6, top_k: 20 }, images: true, effort: true },
    muse: { label: "Muse Glimmer 1.5", options: { temperature: 1 }, images: true, effort: false },
  },
};

test("each model brings its own label, sampling, image and effort settings", () => {
  expect(withModel(omlx, "muse")).toMatchObject({ model: "muse", label: "Muse Glimmer 1.5", options: { temperature: 1 }, effort: false, defaultModel: "qwen", name: "oMLX" });
  expect(withModel(omlx, "muse").options.top_k).toBeUndefined();
  expect(withModel(omlx)).toMatchObject({ model: "qwen", label: "Qwen4 35B", effort: true });
  expect(withModel(omlx, "gone").model).toBe("qwen"); // an unknown model means the default
  expect(withModel(omlx, "muse").models).toBeUndefined();
});

test("a runtime written before S-30 reads as a list of one", () => {
  const old = { name: "oMLX", model: "qwen", label: "Qwen4 35B", options: { temperature: 0.6 }, effort: true };
  expect(Object.keys(modelsOf(old))).toEqual(["qwen"]);
  expect(withModel(old)).toMatchObject({ model: "qwen", label: "Qwen4 35B", options: { temperature: 0.6 } });
});

test("only configured models the server has are offered, the default first", () => {
  expect(offered(omlx, new Set(["muse", "qwen", "other"]))).toEqual(["qwen", "muse"]);
  expect(offered(omlx, new Set(["qwen"]))).toEqual(["qwen"]); // muse not downloaded: not offered
  expect(offered(omlx, null)).toEqual(["qwen"]); // the server cannot be asked yet
  expect(offered(omlx, new Set(["other"]))).toEqual(["qwen"]);
});

test("the shipped runtimes.json keeps Qwen4 as the default with its tuned sampling", async () => {
  const { omlx: shipped } = await Bun.file(new URL("../ui/engines/local/runtimes.json", import.meta.url)).json();
  expect(withModel(shipped)).toMatchObject({ model: "Qwen4-35B-A3B-oQ4e-mtp", label: "Qwen4 35B", options: { temperature: 0.6 }, images: true, effort: true });
});

test("switching models says loading until the new model first answers", () => {
  const loads = createLoading();
  const seen = [];
  const qwen = { model: "qwen", label: "Qwen4 35B", defaultModel: "qwen" };
  const muse = { model: "muse", label: "Muse Glimmer 1.5", defaultModel: "qwen" };
  let emit = loads.begin(qwen, (e) => seen.push(e)); // the default is what the server loads first
  emit({ type: "text", delta: "hi" });
  emit.done();
  expect(seen).toEqual([{ type: "text", delta: "hi" }]);
  seen.length = 0;
  emit = loads.begin(muse, (e) => seen.push(e));
  expect(seen).toEqual([{ type: "loading", label: "Muse Glimmer 1.5" }]);
  emit({ type: "thinking", delta: "…" });
  emit({ type: "text", delta: "a" });
  emit.done();
  expect(seen.map((e) => e.type)).toEqual(["loading", "loading", "thinking", "text"]);
  expect(seen[1]).toEqual({ type: "loading", label: null });
  seen.length = 0;
  emit = loads.begin(muse, (e) => seen.push(e)); // already loaded: nothing to say
  emit.done();
  expect(seen).toEqual([]);
  emit = loads.begin(qwen, (e) => seen.push(e));
  emit({ type: "error", message: "oMLX could not be reached." }); // no answer: still not loaded
  emit.done();
  expect(seen.map((e) => (e.type === "loading" ? e.label : e.type))).toEqual(["Qwen4 35B", "error", null]);
  seen.length = 0;
  loads.begin(qwen, (e) => seen.push(e)).done();
  expect(seen[0]).toEqual({ type: "loading", label: "Qwen4 35B" });
});

// A host on an engine with both models, and a store whose sessions pick between them.
async function open({ models = ["qwen", "muse"] } = {}) {
  const asked = [];
  const all = { qwen: { id: "qwen", name: "Qwen4 35B on oMLX", label: "Qwen4 35B", effort: true }, muse: { id: "muse", name: "Muse Glimmer 1.5 on oMLX", label: "Muse Glimmer 1.5", effort: false } };
  const engine = {
    name: "Local engine",
    health: async () => ({ ok: true }),
    models: async () => models.map((id) => all[id]),
    startTurn: async (input, emit) => {
      asked.push(input);
      emit({ type: "text", delta: `from ${input.model}` });
    },
  };
  const host = createHost({ readSettings: async () => ({ engine: "local" }), loadEngine: async () => engine });
  await host.check();
  const saves = new Map();
  const storage = { load: async () => [...saves.values()], save: async (id, text) => saves.set(id, text), remove: async () => {}, folderExists: async () => true };
  const store = createStore({
    runTurn: host.runTurn,
    identity: (s) => ({ ...host.identity(), ...(s?.model && { model: s.model.id }) }),
    newModel: () => ({ id: host.state.model.id, label: host.state.model.label }),
    storage,
  });
  return { host, store, asked, saves, setModels: (ids) => (models = ids) };
}

test("each session keeps its own model and sends with it", async () => {
  const { store, asked } = await open();
  const a = store.create("/work/a");
  const b = store.create("/work/b");
  store.setModel(b.id, { id: "muse", label: "Muse Glimmer 1.5" });
  await store.send(a.id, "one");
  await store.send(b.id, "two");
  expect(asked.map((t) => t.model)).toEqual(["qwen", "muse"]);
  expect(asked[0].effort).toBeDefined();
  expect(asked[1].effort).toBeUndefined(); // Muse takes no reasoning effort
  expect(b.items.at(-1).text).toBe("from muse");
  expect(b.items.find((i) => i.type === "user")).toMatchObject({ model: "muse" });
  expect(a.model).toEqual({ id: "qwen", label: "Qwen4 35B" });
});

test("a new session takes the model chosen for new sessions, and later choices leave it alone", async () => {
  const { host, store } = await open();
  const before = store.create("/work/a");
  host.use("muse");
  const after = store.create("/work/b");
  expect(before.model.id).toBe("qwen");
  expect(after.model.id).toBe("muse");
});

test("the session's model is saved and restored", async () => {
  const { store, saves } = await open();
  const s = store.create("/work/a");
  store.setModel(s.id, { id: "muse", label: "Muse Glimmer 1.5" });
  await new Promise((r) => setTimeout(r, 0));
  expect(JSON.parse(saves.get(s.id)).model).toEqual({ id: "muse", label: "Muse Glimmer 1.5" });
  const again = createStore({ runTurn: async () => {}, storage: { load: async () => [...saves.values()], save: async () => {}, remove: async () => {}, folderExists: async () => true } });
  await again.load();
  expect(again.sessions.find((x) => x.id === s.id).model).toEqual({ id: "muse", label: "Muse Glimmer 1.5" });
});

test("a model the server no longer has falls back to the default with a note", async () => {
  const { host, store, asked, setModels } = await open();
  const s = store.create("/work/a");
  store.setModel(s.id, { id: "muse", label: "Muse Glimmer 1.5" });
  setModels(["qwen"]);
  await host.check();
  await store.send(s.id, "hello");
  expect(asked.at(-1).model).toBe("qwen");
  expect(s.items.find((i) => i.type === "model-changed")).toEqual({ type: "model-changed", from: "Muse Glimmer 1.5", to: "Qwen4 35B" });
  expect(s.model).toBeNull();
  await store.send(s.id, "again");
  expect(s.items.filter((i) => i.type === "model-changed")).toHaveLength(1); // said once
});

test("the store knows while a session's turn waits for its model to load", async () => {
  let go;
  const store = createStore({ runTurn: (input, emit) => new Promise((done) => (go = () => (emit({ type: "loading", label: null }), emit({ type: "text", delta: "ok" }), done()), emit({ type: "loading", label: "Muse Glimmer 1.5" }))) });
  const s = store.create("/work/a");
  const sent = store.send(s.id, "hi");
  await new Promise((r) => setTimeout(r, 0));
  expect(store.loadingModel(s.id)).toBe("Muse Glimmer 1.5");
  go();
  await sent;
  expect(store.loadingModel(s.id)).toBeNull();
});

test("Muse Glimmer is offered with its own sampling and never sent an effort it rejects", async () => {
  const { omlx: shipped } = await Bun.file(new URL("../ui/engines/local/runtimes.json", import.meta.url)).json();
  const muse = withModel(shipped, "Muse-Glimmer-1.5-30B-oQ4e");
  expect(muse).toMatchObject({ label: "Muse Glimmer 1.5", options: { temperature: 1, top_p: 0.95, top_k: 64 }, effort: true, images: true });
  // Its chat template accepts low, medium, high and xhigh only.
  for (const level of ["off", "low", "high", "xhigh"]) expect(["low", "medium", "high", "xhigh"]).toContain(effortFor(muse, level));
  expect(effortFor(muse, "off")).toBe("low");
  expect(effortFor(withModel(shipped), "off")).toBe("off"); // Qwen4 keeps its off
  expect(offered(shipped, new Set(["Muse-Glimmer-1.5-30B-oQ4e", "Qwen4-35B-A3B-oQ4e-mtp"]))).toEqual(["Qwen4-35B-A3B-oQ4e-mtp", "Muse-Glimmer-1.5-30B-oQ4e"]);
});
