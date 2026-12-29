import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../ui/engines/local/server.js";

const dir = mkdtempSync(join(tmpdir(), "lane48-server-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const bun = process.execPath;
const fixture = join(import.meta.dir, "fixtures/model-server.js");
let nextPort = 18700 + Math.floor(Math.random() * 500);
const runtime = (more = {}) => {
  const port = nextPort++;
  return { use: `t${port}`, name: "Test server", start: "Start it.", url: `http://127.0.0.1:${port}/v1`, server: { command: bun, args: [fixture, String(port)], startSeconds: 20 }, ...more };
};
const answers = async (r) => {
  try {
    return (await fetch(`${r.url}/models`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
};
const until = async (f, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(100)) if (await f()) return true;
  return false;
};

test("with nothing answering it starts the server, and stops only what it started", async () => {
  const r = runtime();
  const s = createServer(r, { stateDir: dir });
  expect(await s.ensure()).toBe("starting");
  expect(s.starting).toBe(true);
  expect(await s.ensure()).toBe("starting"); // one start, not two
  expect(await s.ready()).toBe(true);
  expect(s.mine).toBe(true);
  expect(existsSync(join(dir, `${r.use}-server.json`))).toBe(true);
  await s.stop();
  expect(await until(async () => !(await answers(r)))).toBe(true);
  expect(existsSync(join(dir, `${r.use}-server.json`))).toBe(false);
}, 30000);

test("a server you started is used, never stopped or restarted", async () => {
  const r = runtime();
  const yours = spawn(bun, r.server.args, { stdio: "ignore" });
  try {
    expect(await until(() => answers(r))).toBe(true);
    const s = createServer(r, { stateDir: dir });
    expect(await s.ensure()).toBe("ready");
    expect(s.mine).toBe(false);
    expect(await s.restart()).toBe(false);
    await s.stop();
    expect(await answers(r)).toBe(true);
  } finally {
    yours.kill();
  }
}, 30000);

test("a server left running by an earlier Lane48 is known as its own and reused", async () => {
  const r = runtime();
  const before = createServer(r, { stateDir: dir });
  await before.ensure();
  expect(await before.ready()).toBe(true);
  const after = createServer(r, { stateDir: dir }); // a new engine process, same state file
  expect(await after.ensure()).toBe("ready");
  expect(after.mine).toBe(true);
  expect(after.starting).toBe(false);
  await after.stop();
  expect(await until(async () => !(await answers(r)))).toBe(true);
}, 30000);

test("the server stops by itself when the engine process is gone, even killed", async () => {
  const r = runtime();
  const engine = spawn("/bin/sleep", ["60"]); // stands in for the engine process
  const s = createServer(r, { stateDir: dir, parent: engine.pid });
  await s.ensure();
  expect(await s.ready()).toBe(true);
  engine.kill("SIGKILL");
  expect(await until(async () => !(await answers(r)))).toBe(true);
}, 30000);

test("a restart brings back a server it started", async () => {
  const r = runtime();
  const s = createServer(r, { stateDir: dir });
  await s.ensure();
  await s.ready();
  expect(await s.restart()).toBe(true);
  expect(s.mine).toBe(true);
  await s.stop();
}, 30000);

test("a missing server or one that fails to start says why, in one line", async () => {
  const missing = createServer(runtime({ server: { command: "/Applications/Nothing.app/nope" } }), { stateDir: dir });
  await expect(missing.ensure()).rejects.toThrow("Test server was not found at /Applications/Nothing.app/nope. Install Test server, then try again.");
  const r = runtime();
  const failing = createServer({ ...r, server: { ...r.server, args: [fixture, "0", "fail"] } }, { stateDir: dir });
  expect(await failing.ensure()).toBe("starting");
  expect(await failing.ready()).toBe(false);
  await expect(failing.ensure()).rejects.toThrow("Test server stopped while starting. Its last words: Not enough memory to load the model.");
  const none = createServer({ ...runtime(), server: undefined }, { stateDir: dir });
  await expect(none.ensure()).rejects.toThrow("Test server is not running. Start it.");
}, 30000);

test("after 3 failed starts in 5 minutes it tries once a minute, and a success resets that", async () => {
  let clock = 1_000_000;
  const now = () => clock;
  const missing = createServer(runtime({ server: { command: "/Applications/Nothing.app/nope" } }), { stateDir: dir, now });
  for (let i = 0; i < 2; i++) await expect(missing.ensure()).rejects.toThrow("was not found");
  await expect(missing.ensure()).rejects.toThrow("Lane48 tries again every minute.");
  clock += 30_000; // within the minute: no new try, the same reason
  await expect(missing.ensure()).rejects.toThrow("Lane48 tries again every minute.");
  clock += 31_000; // a minute on: it tries again, and fails again
  await expect(missing.ensure()).rejects.toThrow("Lane48 tries again every minute.");
  clock += 6 * 60_000; // the failures are old: back to trying on every check
  await expect(missing.ensure()).rejects.toThrow(/was not found.*try again\.$/);
});

test("stopping a server it did not start keeps the record of one it did", async () => {
  const r = runtime();
  const ours = createServer(r, { stateDir: dir });
  await ours.ensure();
  await ours.ready();
  const other = createServer(r, { stateDir: dir, parent: 1 });
  Object.defineProperty(other, "mine", { value: false }); // as if it had not read the record
  await other.stop();
  expect(existsSync(join(dir, `${r.use}-server.json`))).toBe(true);
  await ours.stop();
}, 30000);
