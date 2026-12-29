// The model server Lane48 runs for itself (S-4 v3). It starts the server when nothing answers,
// stops the one it started when Lane48 quits, and can restart it. A server that was already
// answering, started by you, is used as it is and never stopped or restarted.
//
// The server runs under a small watchdog shell in its own process group: if this process ends in
// any way, even killed, the watchdog stops the server within a few seconds. What was started is
// written to a state file, so a server left behind (both killed at once) is known as ours next time.

import { cleanEnv } from "./env.js";
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const STATE_DIR = join(homedir(), "Library/Application Support/dev.lane48.app");

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

// `r` is a runtime from runtimes.json with a `server` entry: { command, args, startSeconds }.
// A start that fails is tried again on the next check; after 3 failures in 5 minutes, once a
// minute (S-4 v4), so a missing or broken oMLX is not started over and over.
export const FAILURES = 3;
export const FAILURE_WINDOW = 5 * 60_000;
export const SLOW_RETRY = 60_000;

export function createServer(r, { stateDir = STATE_DIR, parent = process.pid, now = Date.now } = {}) {
  const stateFile = join(stateDir, `${r.use ?? "server"}-server.json`);
  const logFile = join(stateDir, `${r.use ?? "server"}-server.log`);
  let mine = null; // { pid } of the process group we started, or null
  let starting = null; // the start in progress
  let failed = null; // why the last start failed
  let told = true; // that failure was reported by a check; the next check tries again
  let failures = []; // when starts failed, within the last FAILURE_WINDOW

  async function answering() {
    try {
      return (await fetch(`${r.url}/models`, { signal: AbortSignal.timeout(2000) })).ok;
    } catch {
      return false;
    }
  }

  function saved() {
    try {
      const s = JSON.parse(readFileSync(stateFile, "utf8"));
      return s.url === r.url && alive(-s.pid) ? s : null; // its process group: the watchdog may be gone
    } catch {
      return null;
    }
  }

  function start() {
    const { command, args = [] } = r.server;
    if (!existsSync(command)) throw new Error(`${r.name} was not found at ${command}. Install ${r.name}, then try again.`);
    mkdirSync(stateDir, { recursive: true });
    const log = openSync(logFile, "w");
    // The watchdog: runs the server and stops it when Lane48's engine process is gone.
    const watch = `"$@" & s=$!; trap 'kill $s 2>/dev/null; exit' TERM INT HUP; while kill -0 ${parent} 2>/dev/null && kill -0 $s 2>/dev/null; do sleep 1; done; kill $s 2>/dev/null; wait $s`;
    const child = spawn("/bin/sh", ["-c", watch, "lane48-model-server", command, ...args], { env: cleanEnv(), detached: true, stdio: ["ignore", log, log] });
    closeSync(log);
    child.unref();
    mine = { pid: child.pid };
    writeFileSync(stateFile, JSON.stringify({ pid: child.pid, url: r.url, started: Date.now() }));
    let ended = false;
    child.on("exit", () => (ended = true));
    const limit = Date.now() + (r.server.startSeconds ?? 300) * 1000;
    return (async () => {
      while (Date.now() < limit) {
        if (await answering()) return;
        if (ended) throw new Error(`${r.name} stopped while starting. ${lastLines()}`.trim());
        await pause(1000);
      }
      await stop();
      throw new Error(`${r.name} did not start within ${r.server.startSeconds ?? 300} seconds. ${lastLines()}`.trim());
    })();
  }

  function lastLines() {
    try {
      const line = readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).at(-1) ?? "";
      return line ? `Its last words: ${line.slice(0, 300)}` : "";
    } catch {
      return "";
    }
  }

  // Starts the server if nothing answers. "ready", or "starting" while it loads; throws if it cannot.
  async function ensure() {
    if (starting) return "starting";
    if (await answering()) {
      const left = !mine && saved();
      if (left) mine = { pid: left.pid }; // ours, left running by an earlier Lane48
      return "ready";
    }
    if (!r.server) throw new Error(`${r.name} is not running. ${r.start}`);
    failures = failures.filter((t) => now() - t < FAILURE_WINDOW);
    const slow = failures.length >= FAILURES;
    if (failed && (!told || (slow && now() - failures.at(-1) < SLOW_RETRY))) {
      told = true;
      throw slow ? new Error(`${failed.message} Lane48 tries again every minute.`) : failed;
    }
    mine = null;
    let attempt;
    try {
      attempt = start();
    } catch (e) {
      // It could not even be run (not installed): a failure like any other.
      failed = e;
      failures.push(now());
      throw failures.length >= FAILURES ? new Error(`${e.message} Lane48 tries again every minute.`) : e;
    }
    starting = attempt
      .then(() => {
        failed = null;
        failures = [];
      })
      .catch((e) => {
        failed = e;
        told = false;
        failures.push(now());
        mine = null;
      })
      .finally(() => (starting = null));
    return "starting";
  }

  // Waits for a start in progress. True when the server answers.
  async function ready() {
    if (starting) await starting;
    return answering();
  }

  // Stops the server we started; a server we did not start is left alone.
  async function stop() {
    const pid = mine?.pid;
    if (!pid) return;
    mine = null;
    rmSync(stateFile, { force: true });
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      return;
    }
    // oMLX's web server can take several seconds to wind down after SIGTERM, longer than the shell
    // gives this process when Lane48 quits, so it gets one second before SIGKILL.
    for (let i = 0; i < 10 && alive(-pid); i++) await pause(100);
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
  }

  // Restarts the server we started. False, changing nothing, for a server you started.
  async function restart() {
    if (!mine) return false;
    await stop();
    for (let i = 0; i < 50 && (await answering()); i++) await pause(200);
    await ensure().catch(() => {});
    return ready();
  }

  return {
    ensure,
    ready,
    stop,
    restart,
    get mine() {
      return mine !== null;
    },
    get starting() {
      return starting !== null;
    },
  };
}
