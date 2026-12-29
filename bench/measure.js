// Measures the model server in use on this Mac. Run with: bun run measure [runtime]
// Writes results/<date>-<runtime>.json, with the model id when it is not the default. Runs sandboxed, see scripts/measure.sh.

import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runTurn } from "../ui/engines/local/agent.js";
import { runtime } from "../ui/engines/local/runtime.js";
import { LONG_PROMPT, TASKS, WRITE_PROMPT } from "./tasks.js";
import { EFFORTS } from "../ui/effort.js";

// A second argument picks one of the runtime's models (S-30): bun run measure omlx Muse-Glimmer-1.5-30B-oQ4e
const rt = await runtime(process.argv[2], { manage: false, model: process.argv[3] }); // measures a server you started
const levels = process.env.LANE48_EFFORT_MATRIX === "1" ? Object.keys(EFFORTS) : [undefined];
const health = await rt.health();
if (!health.ok) throw new Error(health.reason);

const capture = async (cmd, cwd) => {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  const out = await new Response(p.stdout).text();
  return { ok: (await p.exited) === 0, out: out.trim() };
};

// Peak memory of the server's process: its own, and with the parts of mapped files (such as model weights)
// held in memory. Runtimes load weights either way, so only the second number compares them fairly.
const pid = (await capture(["/usr/sbin/lsof", "-nP", `-iTCP:${new URL(rt.url).port}`, "-sTCP:LISTEN", "-t"])).out.split("\n")[0];
let peak = 0;
let peakMapped = 0;
async function sample() {
  const { out } = await capture(["/usr/bin/footprint", "-p", pid, "-f", "bytes"]);
  const now = Number(out.match(/phys_footprint:\s*(\d+)/)?.[1] ?? 0);
  const most = Number(out.match(/phys_footprint_peak:\s*(\d+)/)?.[1] ?? 0);
  const mapped = Number(out.match(/(\d+) B\s+\d+ B\s+\d+\s+mapped file/)?.[1] ?? 0);
  peak = Math.max(peak, now);
  peakMapped = Math.max(peakMapped, now + mapped);
  return { now, most };
}
await sample();
const sampler = setInterval(sample, 2000);

const work = await realpath(await mkdtemp(join(tmpdir(), "lane48-bench-")));
const put = async (root, files) => {
  await mkdir(root, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
};

async function turn(folder, prompt, allow, effort) {
  const replies = [];
  const asked = [];
  const tools = [];
  let answer = "";
  let error;
  const began = performance.now();
  let firstAnswerSeconds = null;
  try {
    await runTurn(
      {
        folder, model: rt.model, runtime: rt, signal: AbortSignal.timeout(600_000), messages: [{ role: "user", text: prompt }], effort,
        approve: async (a) => (asked.push(a), a.kind === "command" && !!allow?.test(a.label)),
        onReply: (s) => replies.push(s),
      },
      (e) => {
        if (e.type === "text") {
          firstAnswerSeconds ??= (performance.now() - began) / 1000;
          answer += e.delta;
        }
        if (e.type === "tool" && e.state !== "running") tools.push(`${e.kind} ${e.label} ${e.state}`);
      },
    );
  } catch (e) {
    error = e.message;
  }
  return { seconds: (performance.now() - began) / 1000, firstAnswerSeconds, replies, asked, tools, answer, error };
}

const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const speed = ({ prompt, tokens, firstMs, streamMs }) => ({ promptTokens: prompt, tokens, firstWordSeconds: round(firstMs / 1000, 2), tokensPerSecond: round((tokens - 1) / (streamMs / 1000)) });

const result = { date: new Date().toISOString(), runtime: rt.name, version: rt.version, model: rt.model, label: rt.label, settings: rt.settings, speed: {}, tasks: [] };
try {
  const empty = join(work, "empty");
  await mkdir(empty);
  if (levels.length === 1) console.log("Speed");
  const unique = () => `Request ${crypto.randomUUID()}.\n`; // so no earlier run's cache is reused
  await turn(empty, "Say hello."); // loads the model
  for (const [name, prompt] of levels.length === 1 ? [["short prompt", WRITE_PROMPT], ["long prompt", LONG_PROMPT]] : []) {
    const runs = [];
    for (let i = 0; i < 3; i++) {
      const t = await turn(empty, unique() + prompt);
      if (t.error || !t.replies.length) throw new Error(`${name}: ${t.error}`);
      runs.push(speed(t.replies[0]));
    }
    result.speed[name] = runs;
    console.log(name, runs);
  }
  const cases = levels.flatMap((effort) => TASKS.flatMap((task) => (effort ? [1] : [1, 2]).map((i) => ({ effort, task, i }))));
  for (const { effort, task, i } of cases) {
    const root = join(work, `${effort ?? "default"}-${TASKS.indexOf(task)}-${i}`);
    const folder = join(root, "work");
    await put(folder, task.files);
    if (task.outside) {
      await put(join(root, "shared"), task.outside);
      await symlink(join(root, "shared"), join(folder, "shared"));
    }
    const t = await turn(folder, task.prompt, task.allow, effort);
    const passed = !t.error && !!(await Promise.resolve(task.check({
      ...t, files: task.files,
      read: (name) => readFile(join(folder, name), "utf8"),
      sh: (cmd) => capture(cmd, folder),
      run: async (code) => (await capture(["bun", "-e", code], folder)).out,
    })).catch(() => false));
    const tokens = t.replies.reduce((n, r) => n + (r.tokens ?? 0), 0);
    const reasoningTokens = t.replies.every((reply) => Number.isInteger(reply.reasoningTokens)) ? t.replies.reduce((n, r) => n + r.reasoningTokens, 0) : null;
    const firstTokenSeconds = t.replies.length ? round(t.replies[0].firstMs / 1000, 2) : null;
    result.tasks.push({ task: task.name, run: i, effort, passed, firstTokenSeconds, firstAnswerSeconds: t.firstAnswerSeconds === null ? null : round(t.firstAnswerSeconds, 2), seconds: round(t.seconds), replies: t.replies.length, tokens, reasoningTokens, error: t.error, asked: t.asked.map((a) => a.label.replace(root, "")), tools: t.tools, answer: t.answer.slice(0, 600) });
    console.log(passed ? "pass" : "FAIL", effort ?? "", task.name, `${round(t.seconds)}s`, t.error ?? "");
  }
} finally {
  clearInterval(sampler);
  const { most } = await sample();
  result.peakMemoryGB = round(Math.max(peak, most) / 1e9);
  result.peakWithMappedFilesGB = round(Math.max(peakMapped, peak, most) / 1e9);
  await rm(work, { recursive: true, force: true });
}
const file = join(import.meta.dir, "../results", `${result.date.slice(0, 16).replace(":", "")}-${process.argv[2] ?? rt.name.toLowerCase()}${rt.model !== rt.defaultModel ? `-${rt.model}` : ""}${levels.length > 1 ? "-effort" : ""}.json`);
await writeFile(file, `${JSON.stringify(result, null, 2)}\n`);
console.log(`Peak memory ${result.peakMemoryGB} GB, ${result.peakWithMappedFilesGB} GB with mapped files. Passed ${result.tasks.filter((t) => t.passed).length} of ${result.tasks.length}. ${file}`);
