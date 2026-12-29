import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBackground } from "../ui/engines/local/background.js";
import { callTool } from "../ui/engines/local/tools.js";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "lane48-bg-")));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
const until = async (f, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) if (await f()) return true;
  return false;
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const keeper = (more = {}) => {
  const news = [];
  const bg = createBackground({ news: (m) => news.push(m), suffix: () => "", ...more });
  return { bg, news, watches: () => news.filter((m) => m.watch).map((m) => m.watch) };
};

test("a background process runs past its start, is read since the last read, and ends with its code", async () => {
  const { bg, news } = keeper();
  const job = bg.start({ session: "s1", folder, command: "echo one; sleep 0.3; echo two; exit 3" });
  expect(job).toMatchObject({ id: "bg1", session: "s1", state: "running" });
  expect(await until(() => bg.read("bg1").output.includes("one"))).toBe(true);
  expect(await until(() => news.some((m) => m.background?.state === "failed"))).toBe(true);
  const r = bg.read("bg1");
  expect(r.said).toStartWith("It ended: exit code 3.");
  expect(r.said).toContain("two");
  expect(r.said).not.toContain("one"); // read before
  expect(bg.read("bg1").said).toBe("It ended: exit code 3.\nNothing new since the last read.");
  expect(news.map((m) => m.background.state)).toEqual(["running", "failed"]);
  expect(() => bg.read("bg9")).toThrow("There is no background process bg9.");
});

test("stop ends the process and everything it started", async () => {
  const { bg, news } = keeper();
  bg.start({ session: "s1", folder, command: "sleep 30 & echo $! > child.pid; wait" });
  expect(await until(async () => (await Bun.file(join(folder, "child.pid")).exists()) && (await Bun.file(join(folder, "child.pid")).text()).trim())).toBe(true);
  const child = Number((await Bun.file(join(folder, "child.pid")).text()).trim());
  expect(alive(child)).toBe(true);
  const after = await bg.stop("bg1");
  expect(after.state).toBe("stopped");
  expect(await until(() => !alive(child))).toBe(true);
  expect(news.at(-1).background.state).toBe("stopped");
});

test("a session's processes stop when it is deleted, and every process when Lane48 quits", async () => {
  const { bg } = keeper();
  bg.start({ session: "a", folder, command: "sleep 30" });
  bg.start({ session: "b", folder, command: "sleep 30" });
  await bg.stopAll("a");
  expect(bg.list("a")[0].state).toBe("stopped");
  expect(bg.list("b")[0].state).toBe("running");
  await bg.stopAll();
  expect(bg.list("b")[0].state).toBe("stopped");
});

test("if the engine process dies, even killed, its background processes are stopped by the watchdog", async () => {
  // A stand-in engine: a process that starts a background job, prints its pid, then is killed.
  const script = join(folder, "engine.js");
  writeFileSync(script, `import { createBackground } from ${JSON.stringify(join(import.meta.dir, "../ui/engines/local/background.js"))};
const bg = createBackground({ suffix: () => "" });
const j = bg.start({ session: "s", folder: ${JSON.stringify(folder)}, command: "sleep 60" });
console.log(j.id); setTimeout(() => {}, 60000);`);
  const engine = spawn(process.execPath, [script], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((r) => engine.stdout.once("data", r));
  const sleeper = () => Bun.spawnSync(["pgrep", "-f", "^sleep 60$"]).stdout.toString().trim().split("\n").filter(Boolean).map(Number);
  expect(await until(() => sleeper().length > 0)).toBe(true);
  engine.kill("SIGKILL");
  expect(await until(() => sleeper().length === 0, 8000)).toBe(true); // nothing left that Lane48 no longer tracks
});

test("a watch on a line fires once with the line, and a watch on the exit fires when it ends", async () => {
  const { bg, watches } = keeper();
  bg.start({ session: "s1", folder, command: "sleep 0.2; echo 'compiled'; echo 'Ready on http://localhost:4000'; sleep 0.2; echo 'Ready again'; sleep 0.2" });
  expect(bg.watch("bg1", { text: "Ready" })).toBe('Watching bg1 for "Ready", once.');
  bg.watch("bg1", { exit: true });
  expect(await until(() => watches().length === 2)).toBe(true);
  expect(watches()[0]).toMatchObject({ session: "s1", id: "bg1" });
  expect(watches()[0].message).toContain("Ready on http://localhost:4000");
  expect(watches()[1].message).toContain("It ended: exit code 0.");
  expect(watches().filter((w) => w.message.includes("saw \"Ready\"")).length).toBe(1); // once
  expect(() => bg.watch("bg1", { text: "x" })).toThrow("already ended");
  expect(() => bg.watch("bg1", {})).toThrow("Say what to wait for");
});

test("a repeating watch on a noisy log fires at most once per period, with the latest line", async () => {
  const notices = [];
  const repeatMs = 400;
  const { bg } = keeper({ repeatMs, news: ({ watch }) => { if (watch) notices.push({ ...watch, at: performance.now() }); } });
  bg.start({ session: "s1", folder, command: "for i in $(seq 1 30); do echo \"error $i\"; sleep 0.04; done" });
  bg.watch("bg1", { text: "error", repeat: true });
  await until(() => bg.list("s1")[0].state !== "running");
  await Bun.sleep(500);
  expect(notices.length).toBeGreaterThanOrEqual(2);
  expect(notices[0].message).toContain("error 1");
  for (let i = 1; i < notices.length; i++) {
    expect(notices[i].at - notices[i - 1].at).toBeGreaterThanOrEqual(repeatMs - 1);
    const lineNumber = (notice) => Number(notice.message.match(/\nerror (\d+)/)?.[1]);
    expect(lineNumber(notices[i])).toBeGreaterThan(lineNumber(notices[i - 1]));
  }
});

test("a watch on a file in the folder fires when it changes", async () => {
  const { bg, watches } = keeper();
  writeFileSync(join(folder, "report.txt"), "before");
  bg.start({ session: "s1", folder, command: "sleep 2" });
  bg.watch("bg1", { file: join(folder, "report.txt") });
  await Bun.sleep(100);
  writeFileSync(join(folder, "report.txt"), "after");
  expect(await until(() => watches().length === 1)).toBe(true);
  expect(watches()[0].message).toContain("report.txt changed.");
  await bg.stopAll();
});

test("the tools: starting asks first and shows a row that stays running; reading, watching and stopping do not ask", async () => {
  const { bg } = keeper();
  const rows = [];
  const asked = [];
  const use = (name, args, approve = async (a) => (asked.push(a), true)) => callTool(name, args, { folder, signal: new AbortController().signal, approve, session: "s1", background: bg }, (e) => rows.push(e));
  const refused = await use("start_background", { command: "sleep 5" }, async () => false);
  expect(refused.ok).toBe(false);
  expect(bg.list("s1")).toEqual([]); // nothing started
  const started = await use("start_background", { command: "echo up; sleep 5" });
  expect(started.text).toStartWith("Started in the background as bg1.");
  expect(asked).toEqual([{ kind: "background", label: "echo up; sleep 5" }]);
  expect(rows.at(-1)).toMatchObject({ type: "tool", id: "bg1", kind: "background", label: "echo up; sleep 5", state: "running", note: "bg1" });
  await until(() => bg.read("bg1").output.includes("up"));
  expect((await use("watch_background", { id: "bg1", text: "done" })).text).toBe('Watching bg1 for "done", once.');
  expect((await use("watch_background", { id: "bg1", file: "/etc/hosts" })).text).toBe("Only files inside the session's folder can be watched.");
  expect((await use("read_background", { id: "bg1" })).text).toStartWith("Still running.");
  expect((await use("stop_background", { id: "bg1" })).text).toBe("bg1 stopped.");
  expect(asked.length).toBe(1);
  expect((await use("read_background", { id: "nope" })).ok).toBe(false);
  expect((await callTool("start_background", { command: "true" }, { folder, signal: new AbortController().signal, approve: async () => true }, () => {})).text).toBe("Background processes are not available here.");
});

test("ids are not reused by a new engine, as after Lane48 restarts", () => {
  const a = createBackground(), b = createBackground();
  const one = a.start({ session: "s", folder: tmpdir(), command: "true" }).id;
  const two = b.start({ session: "s", folder: tmpdir(), command: "true" }).id;
  expect(one).toMatch(/^bg1[a-z0-9]{3}$/);
  expect(two).not.toBe(one);
});
