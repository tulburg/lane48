// The window's side of Lane48's texting process (S-13 v3, `texts/process.js`). It asks for the process
// while it is needed and tells it the codes. A reply stays here until the process has saved it, so one
// given while the process is restarting still goes out, once.

const SECONDS = 25;

export function createTextLine({ invoke, listen, onMissing = () => {}, onProblem = () => {}, newId = () => crypto.randomUUID() }) {
  const line = { handles: [], missing: null, sync, start, stop, send, free, setHandle };
  const unsaved = new Map(); // replies the process has not saved yet
  let waiting = []; // { type, resolve }
  let codes = null; // as last told; null before that
  let running = null;

  const tell = (message) => invoke("texts_line", { line: JSON.stringify(message) });
  const next = (type) =>
    new Promise((resolve, reject) => {
      const late = setTimeout(() => {
        waiting = waiting.filter((w) => w !== mine);
        reject(new Error("Texting did not answer. Try again."));
      }, SECONDS * 1000);
      const mine = { type, resolve: (m) => (clearTimeout(late), resolve(m)) };
      waiting.push(mine);
    });

  function heard(text) {
    let m;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (m.type === "ready") {
      // It started, perhaps again after a crash: it is told everything it needs.
      line.handles = m.handles;
      if (codes) tell({ type: "set", codes }).catch(() => {});
      for (const reply of unsaved.values()) tell(reply).catch(() => {});
    } else if (m.type === "state") {
      line.missing = m.missing;
      onMissing();
    } else if (m.type === "taken") unsaved.delete(m.id);
    else if (m.type === "problem") onProblem(m.code, m.said);
    const now = waiting.filter((w) => w.type === m.type);
    waiting = waiting.filter((w) => w.type !== m.type);
    now.forEach((w) => w.resolve(m));
  }
  const listening = listen("texts-line", (e) => heard(e.payload));

  function start() {
    running ??= (async () => {
      await listening;
      await invoke("texts_start");
      const ready = next("ready");
      await tell({ type: "hello" });
      await ready;
    })().catch((e) => {
      running = null;
      throw e;
    });
    return running;
  }
  async function stop() {
    if (!running) return;
    running = null;
    line.missing = null;
    await invoke("texts_stop").catch(() => {});
  }
  // `now` is every session's code with its title. With none, the process is told so and let go.
  let last = Promise.resolve();
  function sync(now, open) {
    return (last = last.then(async () => {
      const any = Object.keys(now).length > 0;
      const changed = JSON.stringify(now) !== JSON.stringify(codes);
      if (!any && !running && !Object.keys(codes ?? {}).length) return;
      await start();
      if (changed) {
        codes = now;
        await tell({ type: "set", codes });
      }
      if (!any && !open) await stop();
    }).catch(() => {})); // tried again at the next tick
  }
  function send(code, words) {
    const reply = { type: "send", id: newId(), code, words };
    unsaved.set(reply.id, reply);
    tell(reply).catch(() => {}); // not running this moment: it is told when it is ready
  }
  async function free(code) {
    const answer = next("free");
    await tell({ type: "free", code });
    return (await answer).free;
  }
  // Resolves to the one thing still missing, or null.
  async function setHandle(handle) {
    const answer = next("state");
    await tell({ type: "set", handles: [handle] });
    const { missing } = await answer;
    line.handles = [handle];
    return missing;
  }
  return line;
}
