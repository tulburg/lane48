// The sandbox Auto mode's commands run in (S-33): Anthropic's sandbox runtime, one process for each
// session (sandbox-host.js). A command can write in its folder and the temporary folders, use this
// Mac's own ports, and reach the sites that are allowed. Any other site waits for your answer while
// the command runs. Protected folders can be neither read nor changed.

import { spawn } from "node:child_process";
import { rmSync, statSync } from "node:fs";
import { mkdtemp, realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createAllowed } from "./allowed.js";
import { cleanEnv } from "./env.js";

const HOST = fileURLToPath(new URL("./sandbox-host.js", import.meta.url));
const START_MS = 10_000;
const IDLE_MS = 10 * 60_000; // an unused sandbox process is ended, and started again when needed
const home = homedir();

// Reached without asking (D-34): the package registries.
export const REGISTRIES = ["registry.npmjs.org", "pypi.org", "files.pythonhosted.org", "crates.io", "index.crates.io", "static.crates.io"];

export const secretPaths = [".ssh", ".gnupg", ".config", ".aws", "Library/Keychains", "Library/LaunchAgents"].map((path) => resolve(home, path))
  .concat(process.env.LANE48_DATA_DIR ? join(process.env.LANE48_DATA_DIR, "Chrome") : []); // holds the key to your browser (S-34)
export const profiles = [".zshrc", ".zprofile", ".zshenv", ".bashrc", ".bash_profile", ".profile", ".gitconfig", ".npmrc"].map((path) => resolve(home, path));
const systemPaths = ["/System", "/private/etc", "/Library/LaunchAgents", "/Library/LaunchDaemons"];
const SHARED_TEMP = "/private/tmp";

let scratch;
// The folders a command may write besides its own: one of Lane48's, and /tmp.
export async function temporaryFolders() {
  scratch ??= mkdtemp(resolve(tmpdir(), "lane48-auto-")).then(async (path) => {
    process.once("exit", () => rmSync(path, { recursive: true, force: true }));
    return realpath(path);
  });
  return [await scratch, SHARED_TEMP];
}

const literal = (path) => ({ path, literal: true }); // never read as a pattern
const loopback = (host) => /^(localhost|127(\.\d+){3}|\[?::1\]?)$/i.test(host);
export const siteName = (host, port) => ([80, 443].includes(port) ? host : `${host}:${port}`).toLowerCase();

const NOT_PERMITTED = /not permitted|\bEPERM\b|\bEACCES\b|permission denied|sandbox/i;
const NO_ADDRESS = /could not resolve|ENOTFOUND|EAI_AGAIN|nodename nor servname|name resolution/i;
const NOISE = /sysctl|system-info|SystemConfiguration|diagnosticd|analyticsd|\/dev\/dtracehelper/;

// What stopped a command that failed, in words, from macOS's own report (`lines`). Null when it
// merely failed: a block counts only when the output shows that the command minded it, since most
// programs try things they can do without.
export function describeBlock(lines, output) {
  const minded = NOT_PERMITTED.test(output);
  const short = (path) => (path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);
  const found = [];
  for (const line of lines) {
    const [, operation, target = ""] = line.match(/deny\(\d+\) (\S+)(?: (.*))?$/) ?? [];
    if (!operation || NOISE.test(line)) continue;
    const named = target.startsWith("/") && output.includes(basename(target));
    if (!minded && !named) continue;
    const says = operation.startsWith("file-write") ? `writing to ${short(target)}`
      : operation.startsWith("file-read") ? `reading ${short(target)}`
      : operation.startsWith("network") ? `connecting to ${short(target)}`
      : operation === "mach-lookup" ? `using the macOS service ${target}`
      : operation === "process-exec" ? `starting ${short(target)}` : `a macOS action (${operation})`;
    const rank = (named ? 4 : 0) + (operation.startsWith("file") ? 2 : operation.startsWith("network") ? 1 : 0);
    found.push({ says, rank });
  }
  found.sort((a, b) => b.rank - a.rank);
  if (found.length) return `The sandbox stopped it from ${found[0].says}.`;
  // macOS starts no program that runs as another user, such as ps, in any sandbox, and does not report it.
  const [, program] = output.match(/: (\/\S+): Operation not permitted/) ?? [];
  if (program && (statSync(program, { throwIfNoEntry: false })?.mode & 0o4000)) return `The sandbox stopped it from starting ${program}.`;
  return NO_ADDRESS.test(output) ? "It tried to reach the internet in a way the sandbox cannot check." : null;
}

// `secrets` are the folders no command can read or change.
export function createSandbox({ path, host = HOST, idleMs = IDLE_MS, secrets = secretPaths } = {}) {
  const allowed = createAllowed(path);
  const sessions = new Map(); // session -> its sandbox process
  let next = 1;

  function open(session) {
    const env = cleanEnv();
    const s = { waiting: new Map(), commands: new Set(), asking: new Map(), asker: null, idle: null, over: false };
    s.started = temporaryFolders().then(([temp]) => new Promise((ready, fail) => {
      const child = (s.child = spawn(process.execPath, [host], { cwd: temp, env: { ...env, CLAUDE_CODE_TMPDIR: temp }, stdio: ["pipe", "pipe", "ignore"] }));
      s.send = (message) => child.stdin.writable && child.stdin.write(`${JSON.stringify(message)}\n`);
      child.stdin.on("error", () => {}); // it ended; "close" below says so
      const late = setTimeout(() => end(new Error("The sandbox did not start.")), START_MS);
      const end = (error) => {
        clearTimeout(late);
        s.over = true;
        if (sessions.get(session) === s) sessions.delete(session);
        fail(error);
        for (const { reject } of s.waiting.values()) reject(error);
        s.waiting.clear();
        child.stdin.end();
      };
      child.on("error", end);
      child.on("close", () => end(new Error("The sandbox stopped.")));
      createInterface({ input: child.stdout }).on("line", (line) => {
        const m = JSON.parse(line);
        if (m.ready) return clearTimeout(late), ready();
        if (m.failed) return end(new Error(m.failed));
        if (m.ask) return void site(s, m).then((yes) => s.send({ answer: m.ask, allowed: yes }), () => s.send({ answer: m.ask, allowed: false }));
        const key = m.wrapped ?? `report ${m.reported}`;
        const asked = s.waiting.get(key);
        s.waiting.delete(key);
        if (m.error) asked?.reject(new Error(m.error));
        else asked?.resolve(m);
      });
      s.send({ start: { sites: REGISTRIES } });
    }));
    s.started.catch(() => {});
    s.request = (key, message) => new Promise((resolve, reject) => {
      if (s.over) return reject(new Error("The sandbox stopped."));
      s.waiting.set(key, { resolve, reject });
      s.send(message);
    });
    sessions.set(session, s);
    return s;
  }

  // A command wants to reach a site that is not on the list. Several requests at once ask once.
  async function site(s, { host: name, port }) {
    if (loopback(name)) return true;
    const label = siteName(name, port);
    const asker = s.asker;
    if (!asker) return false;
    if (asker.granted.has(label) || allowed.has(asker.folder, "sites", label)) return true;
    if (asker.refused.has(label)) return false;
    if (!s.asking.has(label)) {
      s.asking.set(label, asker.ask(label).then((said) => {
        if (said === "always") allowed.add(asker.folder, "sites", label);
        (said ? asker.granted : asker.refused).add(label);
        return Boolean(said);
      }).finally(() => s.asking.delete(label)));
    }
    return s.asking.get(label);
  }

  function rest(session, s) {
    clearTimeout(s.idle);
    if (s.commands.size || s.over) return;
    s.idle = setTimeout(() => !s.commands.size && close(session), idleMs);
    s.idle.unref?.();
  }
  function close(session) {
    const s = sessions.get(session);
    if (!s) return;
    sessions.delete(session);
    clearTimeout(s.idle);
    s.child?.stdin.end(); // it ends itself
  }

  return {
    allowed,
    // How to start `command` inside the sandbox: { argv, env, report, done }. Throws when the sandbox
    // cannot start. `ask(site)` resolves to true, "always" or false. The newest command's `ask` also
    // answers for what the session already runs, such as a server started earlier.
    async wrap({ session, folder, command, ask = async () => false }) {
      const key = session ?? folder;
      const s = sessions.get(key) ?? open(key);
      clearTimeout(s.idle);
      const id = `lane48-command-${next++}-${crypto.randomUUID()}`;
      s.commands.add(id);
      const asker = { folder, ask, granted: new Set(), refused: new Set() };
      try {
        await s.started;
        const temps = await temporaryFolders();
        const { argv, env } = await s.request(id, {
          wrap: id, command,
          allowWrite: [folder, ...temps].map(literal),
          denyWrite: [...secrets, ...profiles, ...systemPaths].map(literal),
          denyRead: secrets.map(literal),
        });
        s.asker = asker;
        const cache = (name) => join(temps[0], name);
        return {
          argv,
          // Package managers keep their caches in the home folder, which the sandbox does not let them
          // change. Node's fetch takes the proxy only when told to, and says so on every start.
          env: { ...env, NODE_USE_ENV_PROXY: "1", NODE_NO_WARNINGS: "1", npm_config_cache: cache("npm"), BUN_INSTALL_CACHE_DIR: cache("bun"), PIP_CACHE_DIR: cache("pip"), UV_CACHE_DIR: cache("uv"), CARGO_HOME: cache("cargo"), GOCACHE: cache("go") },
          refused: asker.refused,
          // Why it failed, or null. macOS reports a block a moment after it happens.
          async report(output) {
            for (let tries = 0; ; tries++) {
              const { lines } = await s.request(`report ${id}`, { report: id }).catch(() => ({ lines: [] }));
              const why = describeBlock(lines, output);
              if (why || tries === 4) return why;
              await new Promise((r) => setTimeout(r, 100));
            }
          },
          done() {
            s.commands.delete(id);
            rest(key, s);
          },
        };
      } catch (e) {
        s.commands.delete(id);
        rest(key, s);
        throw e;
      }
    },
    close,
    closeAll: () => [...sessions.keys()].forEach(close),
  };
}

let shared;
export const sandbox = () => (shared ??= createSandbox({ path: process.env.LANE48_DATA_DIR && join(process.env.LANE48_DATA_DIR, "allowed.json") }));
