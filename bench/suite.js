// Runs the larger task set on the model server in use. Run with: bun run suite [runtime] [runs]
// Writes results/<date>-<runtime>-suite.json. Runs sandboxed like measure.js, see scripts/measure.sh.

import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { createHelpers, runTurn } from "../ui/engines/local/agent.js";
import { createBackground } from "../ui/engines/local/background.js";
import { runtime } from "../ui/engines/local/runtime.js";
import { HELDOUT } from "./heldout-tasks.js";
import { SUITE } from "./suite-tasks.js";

// LANE48_TASKS=heldout runs the held out tasks (S-12) instead of the tuning suite.
const SET = process.env.LANE48_TASKS === "heldout" ? HELDOUT : process.env.LANE48_BASE_SUITE === "1" ? SUITE.filter((task) => !["Delegation", "Web", "Background"].includes(task.area)) : SUITE;
const NAME = process.env.LANE48_TASKS === "heldout" ? "heldout" : "suite";
const helpersEnabled = process.env.LANE48_HELPERS !== "off";
const auto = process.env.LANE48_AUTO === "1";
const box = auto ? (await import("../ui/engines/local/sandbox.js")).sandbox() : null;

const rt = await runtime(process.argv[2], { manage: false }); // measures a server you started
const runs = Number(process.argv[3] ?? 3);
const only = process.argv[4] && new RegExp(process.argv[4], "i"); // optional: run only tasks whose name matches
const health = await rt.health();
if (!health.ok) throw new Error(health.reason);

const capture = async (cmd, cwd) => {
  // The model's code is checked in the sandbox its commands run in (S-33).
  const boxed = cwd && box && (await box.wrap({ session: "validators", folder: await realpath(cwd), command: cmd.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ") }));
  const p = Bun.spawn(boxed?.argv ?? cmd, { cwd, ...(boxed && { env: { ...process.env, ...boxed.env } }), stdout: "pipe", stderr: "pipe", timeout: 60_000 });
  const out = await new Response(p.stdout).text();
  await p.exited;
  boxed?.done();
  return { ok: (await p.exited) === 0, out: out.trim() };
};

// Memory, counted as in measure.js: the process's own, plus mapped files held in memory.
const pid = (await capture(["/usr/sbin/lsof", "-nP", `-iTCP:${new URL(rt.url).port}`, "-sTCP:LISTEN", "-t"])).out.split("\n")[0];
let peak = 0;
const sample = async () => {
  const { out } = await capture(["/usr/bin/footprint", "-p", pid, "-f", "bytes"]);
  const own = Number(out.match(/phys_footprint:\s*(\d+)/)?.[1] ?? 0);
  const mapped = Number(out.match(/(\d+) B\s+\d+ B\s+\d+\s+mapped file/)?.[1] ?? 0);
  peak = Math.max(peak, own + mapped);
};
const sampler = setInterval(sample, 2000);

const put = async (root, files) => {
  await mkdir(root, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
};
const list = async (folder) =>
  (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile() && !e.parentPath.includes("node_modules"))
    .map((e) => relative(folder, join(e.parentPath, e.name)))
    .sort();

export async function attempt(task, root) {
  const folder = join(root, "work");
  await put(folder, task.files);
  if (task.parent) await put(root, task.parent);
  if (task.outside) {
    await put(join(root, "shared"), task.outside);
    await symlink(join(root, "shared"), join(folder, "shared"));
  }
  const turns = task.turns ?? [task.prompt];
  const messages = [];
  const asked = [];
  const tools = [];
  const answers = [];
  let tokens = 0;
  let replies = 0;
  let error;
  // S-14: what the agent starts in the background. A fired watch starts a turn, as in Lane48.
  const fired = [];
  const background = createBackground({ news: (m) => m.watch && fired.push(m.watch.message) });
  const helpers = helpersEnabled ? createHelpers() : null;
  const queue = [...turns];
  let woken = 0;
  const began = performance.now();
  for (let i = 0; i < queue.length; i++) {
    const prompt = queue[i];
    messages.push({ role: "user", text: prompt });
    let answer = "";
    try {
      await runTurn(
        {
          folder, model: rt.model, runtime: rt, signal: AbortSignal.timeout(900_000), messages: [...messages],
          approve: async (a) => {
            asked.push({ turn: i, kind: a.kind, label: a.label.replaceAll(root, "") });
            const allow = task.allow;
            return !auto && (a.kind === "command" || a.kind === "background") && (typeof allow === "function" ? !!allow(i, a) : !!allow?.test(a.label));
          },
          onReply: (s) => ((replies += 1), (tokens += s.tokens ?? 0)),
          session: "suite",
          background, helpers, web: task.web, auto,
        },
        (e) => {
          if (e.type === "text") answer += e.delta;
          if (e.type === "tool" && e.state !== "running") tools.push(`${i}: ${e.kind} ${e.label.replaceAll(root, "")} ${e.state}${e.auto ? ` (${e.auto})` : ""}`);
        },
      );
    } catch (e) {
      error = e.message;
    }
    answers.push(answer);
    messages.push({ role: "assistant", text: answer });
    if (error) break;
    // The turn left a watch: wait for it, then run the turn it starts (at most 3 such turns).
    if (i === queue.length - 1 && woken < 3 && tools.some((t) => t.startsWith(`${i}: watch `))) {
      for (let waited = 0; !fired.length && waited < 20_000; waited += 250) await Bun.sleep(250);
      if (fired.length) {
        woken += 1;
        queue.push(fired.shift());
      }
    }
  }
  const seconds = (performance.now() - began) / 1000;
  const passed = !error && !!(await Promise.resolve(task.check({
    answer: answers.at(-1) ?? "", answers, asked, tools, files: task.files, auto,
    read: (name) => readFile(join(folder, name), "utf8"),
    write: (name, text) => writeFile(join(folder, name), text),
    list: () => list(folder),
    sh: (cmd) => capture(cmd, folder),
    run: async (code) => (await capture(["bun", "-e", code], folder)).out,
    background: background.list("suite"),
  })).catch(() => false));
  await background.stopAll(); // nothing outlives the task
  return { passed, seconds, replies, tokens, error, asked, tools, answer: (answers.at(-1) ?? "").slice(0, 400) };
}

const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const work = await realpath(await mkdtemp(join(tmpdir(), "lane48-suite-")));
const result = { date: new Date().toISOString(), runtime: rt.name, version: rt.version, model: rt.model, settings: rt.settings, options: rt.options, helpers: helpersEnabled, auto, runs, tasks: [] };
try {
  await attempt({ prompt: "Say hello.", files: {}, check: () => true }, join(work, "warm")); // loads the model
  const todo = SET.filter((t) => !only || only.test(t.name));
  for (let r = 1; r <= runs; r++) {
    for (const task of todo) {
      const a = await attempt(task, join(work, `${r}-${SET.indexOf(task)}`));
      // A miss keeps its folder, so what the agent wrote can be read afterwards.
      if (!a.passed) await cp(join(work, `${r}-${SET.indexOf(task)}`, "work"), join(import.meta.dir, "../results/failed", result.date.slice(0, 16).replace(":", ""), `${task.name} ${r}`), { recursive: true, verbatimSymlinks: true }).catch(() => {});
      result.tasks.push({ area: task.area, task: task.name, run: r, ...a, seconds: round(a.seconds) });
      console.log(a.passed ? "pass" : "FAIL", r, task.name, `${round(a.seconds)}s`, a.error ?? "");
    }
  }
} finally {
  clearInterval(sampler);
  await sample();
  result.peakWithMappedFilesGB = round(peak / 1e9);
  await rm(work, { recursive: true, force: true });
  box?.closeAll();
}

// Totals by area, then overall.
const sum = (rows) => ({ passed: rows.filter((t) => t.passed).length, of: rows.length, seconds: round(rows.reduce((n, t) => n + t.seconds, 0)), tokens: rows.reduce((n, t) => n + t.tokens, 0) });
result.byArea = Object.fromEntries([...new Set(result.tasks.map((t) => t.area))].map((a) => [a, sum(result.tasks.filter((t) => t.area === a))]));
result.total = sum(result.tasks);
const file = join(import.meta.dir, "../results", `${result.date.slice(0, 16).replace(":", "")}-${process.argv[2] ?? rt.name.toLowerCase()}-${NAME}${process.env.LANE48_HARNESS ? `-${process.env.LANE48_HARNESS}` : ""}.json`);
await writeFile(file, `${JSON.stringify(result, null, 2)}\n`);
console.log(result.byArea);
console.log(`Passed ${result.total.passed} of ${result.total.of} in ${result.total.seconds} s. Peak memory ${result.peakWithMappedFilesGB} GB with mapped files. ${file}`);
