// What the model can do. The rule from D-2 is kept here: files inside the session's folder are
// free, and commands and anything outside the folder wait for the user.

import { commandEnv } from "./env.js";
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { mkdir, open, readdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { TODO_STATUS } from "../../todos.js";
import { lineDiff } from "./diff.js";
import { isInside, realPath } from "./paths.js";
import { searchURL, web as defaultWeb, webURL } from "./web.js";

const MAX_FILE = 5_000_000; // bytes a file may have to be read or edited
const MAX_TEXT = 24_000; // characters of any result given to the model
const COMMAND_MS = 120_000;

const text = (description) => ({ type: "string", description });
const PATH = text("Path, relative to the session's folder or absolute");
const tool = (name, description, properties, required = Object.keys(properties)) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

export const TOOLS = [
  tool("list_folder", "List what is in a folder. Folders end with a slash.", { path: PATH }),
  tool("search_files", "Find lines containing some text in the files under a folder, with file names and line numbers. Use it to find or count things instead of a command.", { text: text("The text to find, matched exactly"), path: text("Folder to search, relative to the session's folder. Default: the whole folder"), ignore_case: { type: "boolean", description: "Match without regard to case" } }, ["text"]),
  tool("read_file", "Read a text file.", { path: PATH, from_line: { type: "integer", description: "First line to read, counting from 1" } }, ["path"]),
  tool("write_file", "Create a file, or replace all of it.", { path: PATH, content: text("The whole new content") }),
  tool("edit_file", "Replace one piece of text in a file.", { path: PATH, old_text: text("Exact text to replace. It must appear exactly once."), new_text: text("What to put there") }),
  tool("run_command", "Run a shell command in the session's folder and wait for it, up to 2 minutes. The user is asked first.", { command: text("The command") }),
  tool("start_background", "Start a command in the background in the session's folder and carry on at once: for servers, watchers, and anything that may take longer than 2 minutes. It keeps running after your turn. The user is asked first. Returns its id.", { command: text("The command") }),
  tool("read_background", "Read what a background process printed since the last read, and whether it still runs.", { id: text("Its id, such as bg1") }),
  tool("stop_background", "Stop a background process and everything it started.", { id: text("Its id, such as bg1") }),
  tool("watch_background", "Be woken when something happens in a background process, even after your turn has ended: a new turn starts by itself saying what was seen. Give text to wait for in its output, or ask for its exit, or name a file in the folder to watch for changes.", { id: text("Its id, such as bg1"), text: text("Wait for a line containing this text"), exit: { type: "boolean", description: "Wait for it to end" }, file: text("A file or folder in the session's folder to watch for changes"), repeat: { type: "boolean", description: "Keep watching after it fires (at most once a minute). Default: once" } }, ["id"]),
];

// S-25: the model may stop and ask; the window docks the question on the composer.
export const ASK_TOOL = tool("ask_user", "Ask the user a question and wait for the answer. Use it only when you cannot go on well without their choice. Give 2 to 9 short options, the likely one first; they can also type their own answer.", {
  question: text("The question, in one sentence"),
  options: { type: "array", items: { type: "string" }, description: "2 to 9 short options" },
});

const MAX_TODOS = 20;
const MAX_TODO_LENGTH = 160;
export const TODO_TOOL = tool("write_todos", "Optionally share or update the to-do list for this turn. Send the entire current list each time and keep each task's description consistent as its status changes.", {
  todos: {
    type: "array",
    maxItems: MAX_TODOS,
    items: {
      type: "object",
      properties: {
        task: { ...text("A short task description"), maxLength: MAX_TODO_LENGTH },
        status: { type: "string", enum: Object.keys(TODO_STATUS) },
      },
      required: ["task", "status"],
    },
  },
});

export function writeTodos(args, id, emit) {
  const { todos } = args;
  if (!Array.isArray(todos) || todos.length > MAX_TODOS) {
    return { ok: false, text: `Provide the entire to-do list with at most ${MAX_TODOS} tasks.` };
  }
  const tasks = [];
  for (const entry of todos) {
    const task = typeof entry?.task === "string" ? entry.task.trim() : "";
    const status = entry?.status;
    if (!task || task.length > MAX_TODO_LENGTH || typeof status !== "string" || !Object.hasOwn(TODO_STATUS, status)) {
      return { ok: false, text: `Each to-do needs a task of 1–${MAX_TODO_LENGTH} characters and a status of pending, in_progress or completed.` };
    }
    tasks.push({ task: task.replace(/\s+/g, " "), status });
  }
  emit({
    type: "tool", id, kind: "todos", state: "done", label: "To-do list",
    todos: tasks,
  });
  return { ok: true, text: "To-do list updated." };
}

export const SUBAGENT_TOOL = tool("run_subagent", "Delegate an independent file-reading or search task to a helper. To delegate several tasks in parallel, call this tool once per task in the same reply.", { task: text("Self-contained task including what to return") });
export const READ_TOOLS = TOOLS.filter(({ function: { name } }) => ["list_folder", "search_files", "read_file"].includes(name));
export const WEB_TOOLS = [
  tool("search_web", "Find public web pages with DuckDuckGo. Returns titles, URLs and short excerpts. Use only public search terms.", { query: text("Public search query") }),
  tool("fetch_page", "Read the main text of one public web page. Use its URL when citing the source.", { url: text("Public HTTP or HTTPS address") }),
];

const KIND = { list_folder: "read", search_files: "read", read_file: "read", write_file: "change", edit_file: "change", run_command: "command", start_background: "background", read_background: "read", stop_background: "stop", watch_background: "watch", search_web: "search-web", fetch_page: "page" };

const clip = (s, hint) => (s.length <= MAX_TEXT ? s : `${s.slice(0, MAX_TEXT)}\n[Cut at ${MAX_TEXT} characters. ${hint}]`);

class Refused extends Error {}

async function readText(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("That is not a file.");
    if (info.size > MAX_FILE) throw new Error(`That file is too large to open (${info.size} bytes).`);
    const bytes = await file.readFile();
    if (bytes.includes(0)) throw new Error("That is not a text file.");
    return bytes.toString("utf8");
  } finally {
    await file.close();
  }
}

async function writeText(path, content) {
  await mkdir(dirname(path), { recursive: true });
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644);
  try {
    if (!(await file.stat()).isFile()) throw new Error("That is not a file.");
    await file.truncate(0);
    await file.writeFile(content);
  } finally {
    await file.close();
  }
}

// A time limit that stands still while you are being asked about a site (S-33).
function countdown(ms) {
  let left = ms;
  let timer, since, run;
  let holds = 0;
  const go = () => run && ((since = Date.now()), (timer = setTimeout(run, left)));
  return {
    start: (f) => ((run = f), holds || go()),
    hold() {
      if (holds++ || !run) return;
      clearTimeout(timer);
      left -= Date.now() - since;
    },
    release: () => --holds || go(),
    stop: () => (clearTimeout(timer), (run = null)),
  };
}

// `boxed` is how to start it inside the sandbox, see sandbox.js.
function runCommand(command, folder, signal, ms, boxed, session, limit = countdown(ms)) {
  return new Promise((resolve, reject) => {
    // Its own process group, so stopping it also stops what it started.
    signal.throwIfAborted();
    const [executable, ...args] = boxed?.argv ?? ["/bin/sh", "-c", command];
    const child = spawn(executable, args, { cwd: folder, env: { ...commandEnv(session), ...boxed?.env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let timedOut = false;
    let left = false; // something it started was still running when it ended
    const end = () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {} // already gone
    };
    limit.start(() => ((timedOut = true), end()));
    signal.addEventListener("abort", end, { once: true });
    const add = (chunk) => output.length <= MAX_TEXT && (output += chunk);
    child.stdout.setEncoding("utf8").on("data", add);
    child.stderr.setEncoding("utf8").on("data", add);
    child.on("error", reject);
    // In Auto mode nothing keeps running unseen: only start_background does that, with a row and a Stop.
    if (boxed) child.on("exit", () => {
      if (timedOut || signal.aborted) return;
      try {
        process.kill(-child.pid, 0);
        left = true;
        end();
      } catch {} // it left nothing
    });
    child.on("exit", () => setTimeout(() => (child.stdout.destroy(), child.stderr.destroy()), 200));
    child.on("close", (code) => {
      limit.stop();
      signal.removeEventListener("abort", end);
      if (signal.aborted) return reject(new Error("Stopped"));
      const how = timedOut ? `Stopped after ${ms / 1000} seconds.` : `Exit code ${code}.`;
      resolve({ ok: code === 0 && !timedOut, text: `${how}\n${clip(output, "Narrow the command down.")}${left ? "\n[Lane48: what this command left running was stopped. Use start_background to keep something running.]" : ""}`, note: code === 0 ? undefined : how.slice(0, -1) });
    });
  });
}

// Runs one call and resolves to { ok, text } for the model. Only a stopped turn rejects.
export async function callTool(name, args, { folder, signal, approve, commandMs = COMMAND_MS, session = null, background = null, web = false, auto = false, sandbox = null }, emit) {
  const definition = TOOLS.find((t) => t.function.name === name) ?? (web && WEB_TOOLS.find((t) => t.function.name === name));
  if (!definition) return { ok: false, text: `There is no tool called ${name}.` };
  const kind = KIND[name];
  const spec = definition.function.parameters;
  if (name === "search_files") args = { path: ".", ...args };
  const missing = spec.required.filter((k) => typeof args?.[k] !== "string");
  if (missing.length) return { ok: false, text: `Missing text for: ${missing.join(", ")}.` };

  const id = crypto.randomUUID();
  let label = args.path ?? args.command ?? args.query ?? args.url;
  let link;
  let autoResult;
  const show = (state, note, output, extra) => emit({ type: "tool", id, kind, label, state, note, ...(autoResult && { auto: autoResult }), ...(link && { link }), ...(output !== undefined && { output }), ...extra });
  const allow = async (what, reason, always) => {
    const said = await approve({ kind, label: what, ...(reason && { reason }), ...(always && { always }) });
    if (always && said?.always === true) return "always";
    // Typed instead of answering (S-25): a refusal with what they said.
    if (typeof said === "string" && said.trim()) throw new Refused(`The user refused this and wrote instead: ${said.trim()}`);
    if (said !== true) throw new Refused("The user refused this. Do not do the same thing another way. If you only wanted to look something up (find, count, list or read files in the folder), you can still do that with your file tools, which need no approval; otherwise carry on without it or ask them.");
  };

  try {
    signal.throwIfAborted();
    if (kind === "search-web" || kind === "page") {
      const client = web === true ? defaultWeb : web;
      link = kind === "page" ? webURL(args.url).href : searchURL(args.query.trim());
      show("running");
      const result = await (kind === "page" ? client.fetch(args.url, signal) : client.search(args.query, signal));
      signal.throwIfAborted();
      show("done", undefined, result);
      return { ok: true, text: result };
    }
    const root = await realPath(folder);
    if (kind === "command" || name === "start_background") {
      if (kind === "background" && !background) return { ok: false, text: "Background processes are not available here." };
      const policy = auto ? await import("./auto.js").catch(() => null) : null;
      const box = policy && (sandbox ?? policy.sharedSandbox());
      const plan = policy ? await policy.planCommand(args.command, root, box.allowed) : (auto ? { action: "ask", reason: "Auto mode could not load its rules." } : { action: "ask" });
      if (plan.action === "refuse") {
        autoResult = "refused";
        const text = `Refused by auto mode: ${plan.reason} Do not try the same action another way.`;
        show("failed", plan.reason, text);
        return { ok: false, text, autoRefusal: true };
      }
      // Running it outside the sandbox, once or always in this folder (S-33).
      const leave = async (reason) => {
        const covers = policy?.rememberable(args.command, root);
        const said = await allow(args.command, reason, covers && `Always covers ${covers} with any options, in this folder.`);
        signal.throwIfAborted();
        if (said === "always") box.allowed.add(root, "commands", covers);
        autoResult = auto ? "manual" : undefined;
      };
      let start = null; // how it runs inside the sandbox, or null outside
      if (plan.action === "sandbox") start = await enterSandbox();
      else if (plan.reads && !policy.rememberable(args.command, root)) {
        await allow(args.command, plan.reason);
        signal.throwIfAborted();
        start = await enterSandbox();
      }
      else if (plan.action === "ask") await leave(plan.reason);
      else autoResult = "allowed"; // you always allow it in this folder
      if (signal.aborted) start?.done();
      signal.throwIfAborted();

      // The way into the sandbox, or null once you allowed the command to run without one.
      async function enterSandbox() {
        const limit = countdown(commandMs);
        const over = new AbortController(); // the command ended, so its question about a site lapses
        const refusals = [];
        const ask = async (site) => {
          limit.hold();
          try {
            const said = await approve({
              kind: "site", label: site, reason: `Asked for by: ${args.command.split("\n", 1)[0]}`, always: "Always covers this site for every command in this folder.",
              signal: AbortSignal.any([signal, over.signal]),
            });
            if (said?.always === true) return "always";
            if (said !== true) refusals.push(`The user did not allow ${site}${typeof said === "string" && said.trim() ? ` and wrote: ${said.trim()}` : ""}.`);
            return said === true;
          } catch {
            return false; // the turn or the command ended first
          } finally {
            limit.release();
          }
        };
        try {
          const boxed = await box.wrap({ session, folder: root, command: args.command, ask });
          autoResult = "allowed";
          return { ...boxed, limit, refusals, over };
        } catch {
          signal.throwIfAborted();
          await leave("The sandbox could not start, so this waits for you.");
          return null;
        }
      }
      // Why the sandbox stopped it, when it did. A site you refused is an answer, not a reason to ask again.
      const blocked = async (output) => (start.refusals.length ? null : start.report(output));

      if (kind === "background") {
        const launch = (boxed) => {
          const job = background.start({ session, folder: root, command: args.command, boxed });
          emit({ type: "tool", id: job.id, kind, label, state: "running", note: job.id, ...(autoResult && { auto: autoResult }) });
          return job;
        };
        let job = launch(start);
        if (start) {
          const first = await background.startup(job.id);
          signal.throwIfAborted();
          const why = first.state === "failed" && (await blocked(first.output));
          if (why) {
            await leave(`${why} Allow starting it again outside the sandbox?`);
            job = launch(null);
          }
        }
        return { ok: true, text: `Started in the background as ${job.id}. Use read_background to see its output, watch_background to be woken by it, and stop_background to end it.` };
      }
      show("running");
      let result;
      try {
        result = await runCommand(args.command, root, signal, commandMs, start, session, start?.limit);
        start?.over.abort();
        const why = start && !result.ok && (await blocked(result.text));
        if (why) {
          show("failed", "Stopped by the sandbox", result.text);
          await leave(`${why} Allow running the command again outside the sandbox?`);
          show("running");
          result = await runCommand(args.command, root, signal, commandMs, null, session);
        } else if (start?.refusals.length) {
          result.text += `\n[Lane48: ${start.refusals.join(" ")} Do not reach it another way.]`;
        }
      } finally {
        start?.over.abort();
        start?.done();
      }
      show(result.ok ? "done" : "failed", result.note, result.text);
      return result;
    }
    if (name.endsWith("_background")) {
      if (!background) return { ok: false, text: "Background processes are not available here." };
      return await useBackground(name, args, { root, background, emit });
    }

    const path = await realPath(args.path, root);
    const inside = isInside(path, root);
    label = inside ? relative(root, path) || "." : path;
    if (!inside) {
      await allow(path);
      signal.throwIfAborted();
      // It may have been swapped for a link to somewhere else while the user decided.
      if ((await realPath(args.path, root)) !== path) throw new Error("That path changed while waiting. Try again.");
    }
    show("running");
    const result = await useFile(name, path, args, inside ? root : path, signal);
    signal.throwIfAborted();
    const { text: said, ...extra } = typeof result === "string" ? { text: result } : result;
    show("done", undefined, said, extra);
    return { ok: true, text: said };
  } catch (e) {
    if (signal.aborted) throw new Error("Stopped");
    const text = e.code === "ENOENT" ? `Not found: ${label}` : e.message;
    if (!(e instanceof Refused)) show("failed", e.code === "ENOENT" ? "Not found" : undefined, text);
    return { ok: false, text };
  }
}

// S-14. Starting one asks first, like any command; its row stays and keeps running after the turn,
// and the window updates it when the process ends. Reading, watching and stopping need no approval.
async function useBackground(name, args, { root, background, emit }) {
  const row = (id, kind, label, state, note, output) => emit({ type: "tool", id, kind, label, state, note, ...(output !== undefined && { output }) });
  const id = String(args.id ?? "").trim();
  if (name === "read_background") {
    const { said } = background.read(id);
    row(crypto.randomUUID(), "read", `${id} output`, "done", undefined, said);
    return { ok: true, text: clip(said, "Read again for more.") };
  }
  if (name === "stop_background") {
    const job = await background.stop(id);
    row(crypto.randomUUID(), "stop", job.command, "done", id);
    return { ok: true, text: `${id} stopped.` };
  }
  let file;
  if (typeof args.file === "string" && args.file) {
    file = await realPath(args.file, root);
    if (!isInside(file, root)) throw new Error("Only files inside the session's folder can be watched.");
  }
  const said = background.watch(id, { text: args.text || undefined, exit: args.exit === true, file, repeat: args.repeat === true });
  row(crypto.randomUUID(), "watch", args.text ? `${id} for "${args.text}"` : file ? relative(root, file) || "." : `${id} until it ends`, "done", args.repeat ? "Repeats" : undefined);
  return { ok: true, text: said };
}

// Every file under a folder, without following links: Bun's recursive readdir goes into linked
// folders, which would let a search read outside the session's folder.
async function* walk(folder, signal) {
  signal.throwIfAborted();
  for (const e of await readdir(folder, { withFileTypes: true })) {
    signal.throwIfAborted();
    const at = join(folder, e.name);
    if (e.isDirectory() && e.name !== "node_modules" && e.name !== ".git") yield* walk(at, signal);
    else if (e.isFile()) yield at;
  }
}

// Lines with the text in every text file under a folder. Links are not followed, so a search never
// reads outside the folder it was given; large and binary files are skipped.
async function search(folder, args, root, signal) {
  const want = args.ignore_case ? args.text.toLowerCase() : args.text;
  if (!want) throw new Error("Give some text to find.");
  const hits = [];
  let files = 0;
  for await (const at of walk(folder, signal)) {
    if (!isInside(await realPath(at), folder)) continue; // a link out, however it got there
    let body;
    try {
      body = await readText(at);
    } catch {
      continue;
    }
    files += 1;
    body.split("\n").forEach((line, i) => {
      if ((args.ignore_case ? line.toLowerCase() : line).includes(want)) hits.push(`${relative(root, at)}:${i + 1}: ${line.trim()}`);
    });
  }
  if (!hits.length) return `No lines contain that text (${files} files searched).`;
  return clip(`${hits.length} matching lines in ${new Set(hits.map((h) => h.split(":")[0])).size} files:\n${hits.join("\n")}`, "Search a smaller folder or more exact text.");
}

async function useFile(name, path, args, root, signal) {
  if (name === "search_files") return search(path, args, root, signal);
  if (name === "list_folder") {
    const entries = await readdir(path, { withFileTypes: true });
    const names = entries.map((e) => e.name + (e.isDirectory() ? "/" : "")).sort();
    return clip(names.join("\n"), "List a folder inside it.") || "The folder is empty.";
  }
  if (name === "read_file") {
    const from = Math.max(1, Math.trunc(Number(args.from_line)) || 1);
    const lines = (await readText(path)).split("\n").slice(from - 1).join("\n");
    return { text: clip(lines, "Use from_line to read further.") || "Nothing there.", ...(from > 1 && { from }) };
  }
  if (name === "write_file") {
    const before = await readText(path).catch((e) => (e.code === "ENOENT" ? null : ""));
    await writeText(path, args.content);
    return { text: "Written.", diff: lineDiff(before, args.content) };
  }
  const before = await readText(path);
  const at = args.old_text ? before.indexOf(args.old_text) : -1;
  if (at < 0) throw new Error("old_text was not found in the file. Read it again and copy the text exactly.");
  if (before.indexOf(args.old_text, at + 1) >= 0) throw new Error("old_text appears more than once. Include more of the text around it.");
  const after = before.slice(0, at) + args.new_text + before.slice(at + args.old_text.length);
  await writeText(path, after);
  return { text: "Edited.", diff: lineDiff(before, after) };
}
