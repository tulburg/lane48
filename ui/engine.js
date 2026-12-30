// The shell's side of the engine interface (docs/engine.md): loads the engine named in
// settings.json and turns everything that can go wrong with it into a reason to show.

// For engines that need more than the window allows, such as files and commands: starts
// ui/engines/<name>/process.js and passes lines both ways. Resolves to a function that sends one.
const processStarter = (name) => async (onLine, onEnd) => {
  const { core, event } = window.__TAURI__;
  const early = [];
  let id = null;
  const take = ({ process, line }) => {
    if (process !== id) return;
    if (line !== null) return onLine(line);
    unlisten();
    onEnd();
  };
  const unlisten = await event.listen("engine-line", ({ payload }) => (id === null ? early.push(payload) : take(payload)));
  try {
    id = await core.invoke("engine_start", { name });
  } catch (e) {
    unlisten();
    throw e;
  }
  early.forEach(take);
  return (line) => core.invoke("engine_send", { process: id, line });
};

const loadByName = async (name) => {
  if (!/^[a-z0-9-]+$/.test(name ?? "")) throw new Error("settings.json names no engine");
  return (await import(`./engines/${name}/engine.js`)).createEngine({ startProcess: processStarter(name) });
};

export function createHost({ readSettings, loadEngine = loadByName, onChange = () => {}, onNews = () => {}, onBrowser = () => {}, model: preferred = null }) {
  let engine = null;
  let chosen = preferred;
  let state = { ok: false, reason: "Starting the engine…", engine: null, model: null };
  let again = null; // the next check while the model is starting
  const waiting = new Set(); // turns waiting for the model to finish starting

  function set(next) {
    state = { engine: engine?.name ?? null, model: null, reason: null, ...next };
    if (!state.starting) for (const go of waiting) go();
    onChange(state);
    return state;
  }

  // Loads the engine if it is not loaded yet, then asks how it is.
  async function check() {
    if (!engine) {
      let name;
      try {
        name = (await readSettings()).engine;
        engine = await loadEngine(name);
        engine.watch?.(() => check()); // the engine says when its model server changes (S-4 v4)
        engine.watchBrowser?.(onBrowser); // whether Chrome is connected (S-34)
        engine.listen?.(onNews); // background processes and watches (S-14)
      } catch (e) {
        return set({ ok: false, reason: `The engine ${name ? `"${name}" ` : ""}could not be loaded. ${e?.message ?? e}` });
      }
    }
    try {
      const health = await engine.health();
      if (health.starting) {
        // Its model is loading: messages can be written and sent, and wait for it (S-4 v3).
        const models = await engine.models();
        const model = models.find((m) => m.id === chosen) ?? models[0] ?? null;
        clearTimeout(again);
        again = setTimeout(check, 2000);
        return set({ ok: false, starting: true, reason: health.reason, model, models });
      }
      if (!health.ok) return set({ ok: false, reason: health.reason || "The engine is not ready." });
      const models = await engine.models();
      const model = models.find((m) => m.id === chosen) ?? models[0];
      if (!model) return set({ ok: false, reason: "The engine has no model to use." });
      return set({ ok: true, model, models });
    } catch (e) {
      return set({ ok: false, reason: `The engine is not responding. ${e?.message ?? e}` });
    }
  }

  return {
    get state() {
      return state;
    },
    check,
    // Picks the model for the turns that start from now on.
    use(id) {
      const model = state.models?.find((m) => m.id === id);
      if (!model) return false;
      chosen = id;
      set({ ...state, model });
      return true;
    },
    identity: () => ({ engine: state.engine, model: state.model?.id ?? null }),
    stopBackground: (id) => engine?.stopBackground?.(id),
    stopHelper: (id) => engine?.stopHelper?.(id),
    stopMcp: (id) => engine?.stopMcp?.(id),
    sessionGone: (id) => engine?.sessionGone?.(id),
    mcpSettings(action, entry) {
      if (!engine?.mcpSettings) return Promise.reject(new Error("MCP settings require the local engine."));
      return engine.mcpSettings(action, entry);
    },
    // What Auto mode always allows, by folder (S-33). An engine without Auto mode has none.
    allowedSettings: (action, entry) => engine?.allowedSettings?.(action, entry) ?? Promise.resolve([]),
    skillSettings(action, entry) {
      if (!engine?.skillSettings) return Promise.reject(new Error("Skill settings require the local engine."));
      return engine.skillSettings(action, entry);
    },
    // A short title for a conversation, or null when there is none to be had (S-22).
    async title({ model: wanted, messages }) {
      if (!state.ok || !engine?.title) return null;
      const model = state.models?.find((m) => m.id === wanted) ?? state.model;
      return engine.title({ model: model.id, messages });
    },
    async runTurn(input, emit) {
      if (state.starting) {
        let go;
        await new Promise((resolve) => {
          go = resolve;
          waiting.add(go);
          input.signal.addEventListener("abort", go, { once: true });
        });
        waiting.delete(go);
        input.signal.throwIfAborted();
      }
      if (!state.ok) throw new Error(state.reason);
      try {
        const { effort, model: wanted, ...turn } = input;
        // The session's own model when the engine still offers it, otherwise the one chosen for new
        // sessions; the session hears which one answers instead (S-30).
        const model = (wanted && state.models?.find((m) => m.id === wanted)) || state.model;
        if (wanted && model.id !== wanted) emit({ type: "model-gone", model: wanted, now: { id: model.id, label: model.label ?? model.name } });
        await engine.startTurn({ ...turn, model: model.id, ...(model.effort && { effort }) }, emit);
      } catch (e) {
        if (!input.signal.aborted) check(); // a failed turn may mean the engine is gone
        throw e;
      }
    },
  };
}
