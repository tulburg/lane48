// S-32: another agent's identity and credentials stay out of what Lane48 starts, and the model is
// told which model it is and who made it.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTurn } from "../ui/engines/local/agent.js";
import { createBackground } from "../ui/engines/local/background.js";
import { AGENT_VARIABLE, cleanEnv, scrub, wakeCommand } from "../ui/engines/local/env.js";
import { withModel } from "../ui/engines/local/runtime.js";
import { callTool } from "../ui/engines/local/tools.js";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "lane48-env-")));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const planted = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "s", ANTHROPIC_API_KEY: "sk-test", OPENAI_API_KEY: "o", CODEX_HOME: "/x", OPENCODE: "1", GITHUB_TOKEN: "g", STRIPE_SECRET: "s", MY_SERVICE_API_KEY: "k" };
const saved = {};
beforeAll(() => { for (const [k, v] of Object.entries(planted)) { saved[k] = process.env[k]; process.env[k] = v; } });
afterEach(() => { for (const [k, v] of Object.entries(planted)) process.env[k] = v; });
afterAll(() => { for (const k of Object.keys(planted)) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]); });

test("agent identities and credentials are left out, everything else stays", () => {
  for (const name of Object.keys(planted)) expect(AGENT_VARIABLE.test(name)).toBe(true);
  for (const name of ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "USER", "SHELL", "TOKENIZERS_PARALLELISM", "LANE48_DATA_DIR"]) expect(AGENT_VARIABLE.test(name)).toBe(false);
  const env = cleanEnv({ ...planted, PATH: "/bin", HOME: "/h", TMPDIR: "/t", LANG: "en_GB.UTF-8", EMPTY: undefined });
  expect(env).toEqual({ PATH: "/bin", HOME: "/h", TMPDIR: "/t", LANG: "en_GB.UTF-8" });
  const own = { ...planted, PATH: "/bin" };
  expect(scrub(own).sort()).toEqual(Object.keys(planted).sort());
  expect(own).toEqual({ PATH: "/bin" });
});

const show = "env | cut -d= -f1 | sort";
const names = (text) => new Set(text.split("\n").map((l) => l.trim()).filter(Boolean));

test("a command the model runs sees none of them, and keeps PATH and HOME", async () => {
  const result = await callTool("run_command", { command: show }, { folder, signal: new AbortController().signal, approve: async () => true }, () => {});
  const seen = names(result.text);
  for (const name of Object.keys(planted)) expect(seen.has(name)).toBe(false);
  expect(seen.has("PATH")).toBe(true);
  expect(seen.has("HOME")).toBe(true);
});

test("a background job sees none of them", async () => {
  const background = createBackground();
  try {
    const started = await callTool("start_background", { command: `${show} > seen.txt` }, { folder, background, session: "s", signal: new AbortController().signal, approve: async () => true }, () => {});
    expect(started.ok).toBe(true);
    for (let i = 0; i < 50; i++) { try { if (readFileSync(join(folder, "seen.txt"), "utf8").includes("PATH")) break; } catch {} await Bun.sleep(50); }
    const seen = names(readFileSync(join(folder, "seen.txt"), "utf8"));
    for (const name of Object.keys(planted)) expect(seen.has(name)).toBe(false);
    expect(seen.has("PATH")).toBe(true);
  } finally { await background.stopAll(); }
});

// The system prompt the model gets, from a server that answers once and records the request.
async function promptFor(runtime) {
  let body;
  const s = Bun.serve({ port: 0, async fetch(req) {
    body = await req.json();
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  } });
  try {
    await runTurn({ folder, model: runtime.model, runtime: { ...runtime, url: `http://127.0.0.1:${s.port}/v1`, options: {} }, signal: new AbortController().signal, approve: async () => false, messages: [{ role: "user", text: "who made you?" }] }, () => {});
  } finally { s.stop(true); }
  return body.messages[0].content;
}

test("the model is told which model it is and who made it", async () => {
  const { omlx } = await Bun.file(new URL("../ui/engines/local/runtimes.json", import.meta.url)).json();
  const qwen = await promptFor(withModel(omlx, "Qwen4-35B-A3B-oQ4e-mtp"));
  expect(qwen).toContain("You run on Qwen4 35B (Qwen4-35B-A3B-oQ4e-mtp), a model made by Alibaba's Qwen team, served by oMLX on this Mac.");
  const muse = await promptFor(withModel(omlx, "Muse-Glimmer-1.5-30B-oQ4e"));
  expect(muse).toContain("You run on Muse Glimmer 1.5 (Muse-Glimmer-1.5-30B-oQ4e), a model made by Meta, served by oMLX on this Mac.");
  for (const p of [qwen, muse]) expect(p).not.toContain("Anthropic");
  // A runtime that names no maker adds nothing.
  expect(await promptFor({ name: "Test server", model: "m", label: "M" })).not.toContain("You run on");
});

// S-13 v2: the command that wakes this session, for Spill.
test("a session's commands get the command that wakes it, and only in an app that takes messages", async () => {
  const run = async (session) => (await callTool("run_command", { command: 'set -- $LANE48_WAKE; printf "%s|" "$#" "$2" "$3" "$4"; test -x "$1" && echo runs' }, { folder, session, signal: new AbortController().signal, approve: async () => true }, () => {})).text;
  const before = process.env.LANE48_APP;
  process.env.LANE48_APP = "/Applications/Lane48.app";
  expect(await run("ab-1")).toContain("4|spill|ab-1|/Applications/Lane48.app|runs");
  delete process.env.LANE48_APP;
  expect(await run("ab-1")).toContain("0||||");
  if (before) process.env.LANE48_APP = before;
  expect(wakeCommand("ab-1", "/My Apps/Lane48.app")).toBe(null); // it would not survive being split into words
});
