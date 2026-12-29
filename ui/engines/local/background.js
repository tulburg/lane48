// Background processes (S-14): commands the agent starts and keeps working past, such as a dev
// server, a test watcher or a long build. They belong to a session, outlive the turn that started
// them, and stop when Lane48 quits (D-13 A) or their session is deleted.
//
// Each runs in its own process group, so stopping it stops what it started. A small watchdog
// stops the group if this engine process ends in any way, even killed, so Lane48 never leaves a
// process running that it no longer tracks.

import { commandEnv } from "./env.js";
import { spawn } from "node:child_process";
import { watch as watchFiles } from "node:fs";

const KEEP = 200_000; // characters of output kept per process; older output is dropped
const REPEAT_MS = 60_000; // a repeating watch fires at most once a minute

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

// news(message) receives { background } when a process starts or ends and { watch } when a watch
// fires; process.js passes both to the window.
// suffix: makes ids differ after Lane48 restarts within one session, so bg1 never names two processes.
export function createBackground({ news = () => {}, parent = process.pid, repeatMs = REPEAT_MS, suffix = () => Math.random().toString(36).slice(2, 5) } = {}) {
  const jobs = new Map(); // id -> job
  let next = 1;

  const view = (j) => ({ id: j.id, session: j.session, command: j.command, state: j.state, code: j.code, output: j.output.slice(-4000) });
  const tell = (j) => news({ background: view(j) });

  function start({ session, folder, command, boxed = null }) {
    const id = `bg${next++}${suffix()}`;
    const [executable, ...args] = boxed?.argv ?? ["/bin/sh", "-c", command];
    const child = spawn(executable, args, { cwd: folder, env: { ...commandEnv(session), ...boxed?.env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    // The watchdog: stops the group when this process is gone, or when the group is.
    const dog = spawn("/bin/sh", ["-c", `while kill -0 ${parent} 2>/dev/null && kill -0 -${child.pid} 2>/dev/null; do sleep 1; done; kill -TERM -${child.pid} 2>/dev/null; sleep 2; kill -KILL -${child.pid} 2>/dev/null`], { detached: true, stdio: "ignore" });
    dog.unref();
    const closed = new Promise((resolve) => child.once("close", resolve));
    if (boxed) closed.then(() => boxed.done());
    const j = { id, session, folder, command, pid: child.pid, state: "running", code: null, output: "", read: 0, dropped: 0, watches: [], started: Date.now(), closed };
    jobs.set(id, j);
    const add = (chunk) => {
      j.output += chunk;
      if (j.output.length > KEEP) {
        const cut = j.output.length - KEEP;
        j.output = j.output.slice(cut);
        j.dropped += cut;
        j.read = Math.max(0, j.read - cut);
      }
      for (const w of [...j.watches]) if (w.text && chunk.includes(w.text)) fire(j, w, lineWith(j.output, w.text));
    };
    child.stdout.setEncoding("utf8").on("data", add);
    child.stderr.setEncoding("utf8").on("data", add);
    child.on("error", (e) => add(`\n${e.message}\n`));
    child.on("exit", (code, signal) => {
      if (j.state === "running") j.state = j.stopping ? "stopped" : code === 0 ? "done" : "failed";
      j.code = code ?? signal;
      tell(j);
      for (const w of [...j.watches]) if (w.exit) fire(j, w, `It ended: ${how(j)}.`);
      for (const w of j.watches) {
        w.files?.close();
        clearTimeout(w.later);
      }
      j.watches = [];
    });
    tell(j);
    return view(j);
  }

  const lineWith = (output, text) => output.split("\n").findLast((l) => l.includes(text))?.trim() ?? text;
  const how = (j) => (j.state === "stopped" ? "stopped" : `exit code ${j.code}`);

  // Give an immediate sandbox failure time to arrive while the turn can still ask for approval.
  async function startup(id) {
    const j = jobs.get(id);
    let timer;
    await Promise.race([j.closed, new Promise((resolve) => { timer = setTimeout(resolve, 350); })]);
    clearTimeout(timer);
    return view(j);
  }

  // What it printed since the last read, and whether it still runs.
  function read(id) {
    const j = jobs.get(id);
    if (!j) throw new Error(`There is no background process ${id}.`);
    const fresh = j.output.slice(j.read);
    j.read = j.output.length;
    const state = j.state === "running" ? "Still running." : `It ended: ${how(j)}.`;
    return { ...view(j), fresh, said: `${state}\n${fresh || "Nothing new since the last read."}` };
  }

  // SIGTERM to the whole group, then SIGKILL two seconds later if it is still there.
  async function stop(id) {
    const j = jobs.get(id);
    if (!j) throw new Error(`There is no background process ${id}.`);
    if (j.state !== "running") return view(j);
    j.stopping = true;
    try {
      process.kill(-j.pid, "SIGTERM");
    } catch {}
    for (let i = 0; i < 20 && alive(-j.pid); i++) await new Promise((r) => setTimeout(r, 100));
    try {
      process.kill(-j.pid, "SIGKILL");
    } catch {}
    for (let i = 0; i < 20 && j.state === "running"; i++) await new Promise((r) => setTimeout(r, 50));
    return view(j);
  }

  // A watch on a process: a line containing `text`, its exit, or a change to `file` (a path inside
  // the session's folder). It fires once, or at most once a minute when `repeat` is set.
  function watch(id, { text, exit = false, file, repeat = false }) {
    const j = jobs.get(id);
    if (!j) throw new Error(`There is no background process ${id}.`);
    if (!text && !exit && !file) throw new Error("Say what to wait for: some text, the process ending, or a file.");
    if (j.state !== "running" && !file) throw new Error(`It has already ended: ${how(j)}.`);
    const w = { text, exit, file, repeat, last: -Infinity, later: null };
    if (file) {
      w.files = watchFiles(file, { persistent: false }, () => fire(j, w, `${file} changed.`));
    }
    j.watches.push(w);
    return `Watching ${id}${text ? ` for "${text}"` : ""}${exit ? " until it ends" : ""}${file ? ` and ${file} for changes` : ""}${repeat ? ", at most once a minute" : ", once"}.`;
  }

  function fire(j, w, seen) {
    if (!w.repeat) {
      w.files?.close();
      j.watches = j.watches.filter((x) => x !== w);
      return say(j, w, seen);
    }
    const now = performance.now();
    const wait = w.last + repeatMs - now;
    if (wait <= 0) {
      clearTimeout(w.later);
      w.later = null;
      w.last = now;
      return say(j, w, seen);
    }
    // Inside the minute: one fire at its end, with the latest thing seen.
    w.seen = seen;
    w.later ??= setTimeout(() => {
      w.later = null;
      if (j.watches.includes(w)) fire(j, w, w.seen);
    }, Math.ceil(wait));
  }

  function say(j, w, seen) {
    const what = w.text ? `"${w.text}"` : w.exit ? "it ending" : `changes to ${w.file}`;
    news({ watch: { session: j.session, id: j.id, message: `Your watch on the background process ${j.id} (${j.command}) saw ${what}:\n${seen}` } });
  }

  // Everything of a session (deleted), or everything (Lane48 quits).
  const stopAll = (session) => Promise.all([...jobs.values()].filter((j) => !session || j.session === session).map((j) => stop(j.id)));

  return { start, startup, read, stop, watch, stopAll, list: (session) => [...jobs.values()].filter((j) => j.session === session).map(view) };
}
