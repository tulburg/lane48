// The window's half of the local engine: passes turns to process.js and its events back.
// Messages are JSON, one per line. See process.js for the other half.

export async function createEngine({ startProcess }) {
  let send = null; // null while the process is not running
  let starting = null;
  let next = 1;
  const asks = new Map(); // id -> { resolve, reject }
  const turns = new Map(); // id -> { emit, resolve, reject }
  let watcher = () => {}; // told when the model server's state changes, or the process ended
  let browserSeen = () => {}; // told when Chrome connects or goes (S-34)
  let listener = () => {}; // told of background processes and fired watches (S-14)

  function onLine(line) {
    const m = JSON.parse(line);
    if (m.health) return watcher(m.health);
    if (m.browser) return browserSeen(m.browser);
    if (m.background || m.watch) return listener(m);
    if (m.reply) {
      const ask = asks.get(m.reply);
      asks.delete(m.reply);
      if (m.error) ask?.reject(new Error(m.error));
      else ask?.resolve(m.value);
      return;
    }
    const turn = turns.get(m.turn);
    if (!turn) return;
    if (m.end) {
      turns.delete(m.turn);
      if (m.error) turn.reject(new Error(m.error));
      else turn.resolve();
    } else if (m.event.type === "approval") {
      const answer = (allowed) => post({ type: "answer", turn: m.turn, approval: m.event.id, allowed });
      turn.emit({ ...m.event, answer });
    } else {
      turn.emit(m.event);
    }
  }

  function onEnd() {
    send = null;
    const gone = new Error("The engine's process stopped.");
    for (const waiting of [...asks.values(), ...turns.values()]) waiting.reject(gone);
    asks.clear();
    turns.clear();
    watcher(null); // the shell starts it again; the next check takes the new one
  }

  async function start() {
    if (send) return;
    starting ??= startProcess(onLine, onEnd).finally(() => (starting = null));
    send = await starting;
  }

  const post = (message) => send?.(JSON.stringify(message));

  async function ask(type, fields = {}) {
    await start();
    const id = next++;
    return new Promise((resolve, reject) => {
      asks.set(id, { resolve, reject });
      post({ type, id, ...fields });
    });
  }

  return {
    name: "Local engine",
    // Unasked news from the process (S-4 v4): the window checks again when it hears any.
    watch(f) {
      watcher = f;
      start().catch(() => {}); // the process runs from Lane48's start; listen to it now
    },
    // Background processes and their watches (S-14): news comes unasked, the window can stop one,
    // and a deleted session's processes are stopped.
    listen(f) {
      listener = f;
    },
    // Whether Chrome is connected, and the folder to load in it (S-34).
    watchBrowser(f) {
      browserSeen = f;
      ask("browser").then(f, () => {});
    },
    stopBackground: (id) => start().then(() => post({ type: "background-stop", id })),
    stopHelper: (id) => start().then(() => post({ type: "helper-stop", id })),
    stopMcp: (id) => start().then(() => post({ type: "mcp-stop", id })),
    sessionGone: (session) => start().then(() => post({ type: "session-gone", session })),
    health: () => ask("health"),
    models: () => ask("models"),
    // A short title for a conversation, or null when the model gave none (S-22).
    title: (input) => ask("title", input),
    mcpSettings: (action, entry) => ask("mcp-settings", { action, entry }),
    skillSettings: (action, entry) => ask("skill-settings", { action, entry }),
    allowedSettings: (action, entry) => ask("allowed-settings", { action, entry }),
    async startTurn({ signal, ...input }, emit) {
      await start();
      signal.throwIfAborted();
      const id = next++;
      return new Promise((resolve, reject) => {
        turns.set(id, { emit, resolve, reject });
        signal.addEventListener("abort", () => post({ type: "stop", turn: id }), { once: true });
        post({ type: "turn", turn: id, input });
      });
    },
  };
}
