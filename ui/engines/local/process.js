// The local engine's own process: runs turns against a model server on this Mac.
//
// Reads JSON lines:  { type: "health" | "models", id }, { type: "turn", turn, input },
//                    { type: "answer", turn, approval, allowed }, { type: "stop", turn }
//                    (allowed: true or false, { always: true } where that was offered, or text: a
//                    question's answer, or what was typed instead)
// Also reads:        { type: "title", id, model, messages } (S-22),
//                    { type: "background-stop" | "helper-stop", id }, { type: "session-gone", session }
// Writes JSON lines: { reply: id, value | error }, { turn, event }, { turn, end: true, error? },
//                    { background } when a background process starts or ends, { watch } when a watch fires,
//                    { health } whenever the model server's state changes, unasked (S-4 v4)

import { scrub } from "./env.js";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { createHelpers, runTurn } from "./agent.js";
import { createMcp } from "./mcp.js";
import { createSkills } from "./skills.js";
import { createBackground } from "./background.js";
import { allServers, runtime } from "./runtime.js";
import { createLoading } from "./loading.js";
import { writeTitle } from "./title.js";
import { sandbox } from "./sandbox.js";
import { createBrowser, UNCONNECTED } from "./browser/browser.js";
import { createLink, prepare } from "./browser/link.js";
import { existsSync, writeFileSync } from "node:fs";

// Another agent's identity and credentials never reach what this process starts (S-32).
scrub();

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const turns = new Map(); // id -> { stop: AbortController, answers: Map }
// Background processes of every session (S-14); their news goes to the window unasked.
const background = createBackground({ news: (m) => write(m) });
const helpers = createHelpers();
const loads = createLoading(); // which model answered last, to say when another must load (S-30)
const mcp = createMcp(process.env.LANE48_DATA_DIR && join(process.env.LANE48_DATA_DIR, "mcp.json"));
const mcpCalls = new Map();
const mcpSettings = { list: () => mcp.list(), save: (entry) => mcp.save(entry), enable: (entry) => mcp.enable(entry), remove: (entry) => mcp.remove(entry), test: (entry) => mcp.test(entry) };
const skills = createSkills(process.env.LANE48_DATA_DIR && join(process.env.LANE48_DATA_DIR, "skills"));
const skillSettings = { list: () => skills.list(), install: (entry) => skills.install(entry), enable: (entry) => skills.enable(entry), remove: (entry) => skills.remove(entry) };

// Your Chrome, through Lane48's extension (S-34). The folder you load in Chrome is written on every
// start, so an update of Lane48 reaches the extension too. `loaded` once it has ever connected.
const chrome = { dir: null, link: null, use: null, seen: null, get loaded() { return Boolean(this.seen && existsSync(this.seen)); } };
if (process.env.LANE48_DATA_DIR) {
  chrome.dir = join(process.env.LANE48_DATA_DIR, "Chrome", "Lane48");
  chrome.seen = join(process.env.LANE48_DATA_DIR, "chrome-connected");
  prepare(chrome.dir).then((settings) => {
    chrome.link = createLink(settings, (m) => {
      chrome.use.onEvent(m);
      if (m.event === "here" && !chrome.loaded) writeFileSync(chrome.seen, "");
      if (m.event === "here" || m.event === "gone") write({ browser: chromeState() });
    });
    chrome.use = createBrowser({ link: chrome.link, allowed: sandbox().allowed });
    write({ browser: chromeState() });
  }, (e) => console.error(`Chrome could not be prepared: ${e.message}`));
}
const chromeState = () => ({ connected: chrome.link?.connected === true, loaded: chrome.loaded, dir: chrome.dir && dirname(chrome.dir) });

// What you always allow in a folder (S-33).
const allowedSettings = { list: () => sandbox().allowed.list(), remove: (entry) => sandbox().allowed.remove(entry) };

async function reply(id, job) {
  try {
    write({ reply: id, value: await job() });
  } catch (e) {
    write({ reply: id, error: e.message });
  }
}

async function turn(id, input) {
  const over = new AbortController(); // a server still running may ask for a site after the turn (S-33)
  const t = { stop: new AbortController(), answers: new Map(), model: input.model };
  turns.set(id, t);
  let emit = (event) => write({ turn: id, event }); // wrapped below to say when a model loads (S-30)
  const approve = ({ kind, label, helper, reason, options, preview, always, signal: asked = t.stop.signal }) =>
    new Promise((resolve, reject) => {
      const signal = AbortSignal.any([asked, over.signal]);
      signal.throwIfAborted();
      const approval = crypto.randomUUID();
      const cancel = () => {
        t.answers.delete(approval);
        emit({ type: "approval-lapsed", id: approval });
        reject(new Error("Stopped"));
      };
      t.answers.set(approval, (allowed) => {
        signal.removeEventListener("abort", cancel);
        resolve(allowed);
      });
      signal.addEventListener("abort", cancel, { once: true });
      emit({ type: "approval", id: approval, kind, label, helper, reason, preview, ...(options && { options }), ...(always && { always }) });
    });
  let error;
  let browser = null;
  try {
    const r = await runtime(undefined, { model: input.model });
    emit = loads.begin(r, emit);
    // Only a server Lane48 started, and only while no other turn is using it.
    const recover = async () => turns.size === 1 && r.server.mine && (await r.server.restart());
    // The server went away mid turn: the keeper (below) brings one back, and the turn waits for it.
    const reconnect = async () => {
      await r.server.ensure().catch(() => {});
      return r.server.ready();
    };
    const skill = input.skill ? await skills.selected(input.skill) : null;
    const mcpTools = await mcp.tools(t.stop.signal, input.folder).catch(() => new Map());
    if (input.browser && chrome.use) browser = chrome.loaded
      ? chrome.use.forTurn({ session: input.session, folder: input.folder, said: input.messages.filter((m) => m.role === "user").map((m) => m.text ?? "") })
      : { tools: [], guidance: UNCONNECTED, has: () => false };
    await runTurn({ ...input, browser, runtime: r, signal: t.stop.signal, approve, recover, reconnect, background, helpers, mcp, mcpTools, mcpCalls, skill }, emit);
  } catch (e) {
    error = e.message || String(e);
  }
  over.abort();
  browser?.end?.();
  emit.done?.();
  turns.delete(id);
  write({ turn: id, end: true, error });
}

// Names a session (S-22). Never makes the server swap models under a turn that is running.
async function title({ model, messages }) {
  const r = await runtime(undefined, { model });
  for (const t of turns.values()) if (t.model && t.model !== r.model) return null;
  return writeTitle(r, messages);
}

// The keeper: Lane48 never runs without its model server (S-4 v4). From the moment this process
// starts, the server is checked every 5 seconds and started when nothing answers (it crashed, was
// killed, or the one you started went away). The window hears of every change.
const KEEP_EVERY = Number(process.env.LANE48_KEEP_EVERY ?? 5000);
let told = null;
async function keep() {
  let health;
  try {
    health = await (await runtime()).health();
  } catch (e) {
    health = { ok: false, reason: e.message };
  }
  const said = JSON.stringify(health);
  if (said !== told) {
    told = said;
    write({ health });
  }
  setTimeout(keep, KEEP_EVERY);
}
keep();

const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  const m = JSON.parse(line);
  const t = turns.get(m.turn);
  if (m.type === "health") reply(m.id, async () => (await runtime()).health());
  else if (m.type === "models") reply(m.id, async () => (await runtime()).models());
  else if (m.type === "title") reply(m.id, () => title(m));
  else if (m.type === "mcp-settings" && Object.hasOwn(mcpSettings, m.action)) reply(m.id, () => mcpSettings[m.action](m.entry));
  else if (m.type === "skill-settings" && Object.hasOwn(skillSettings, m.action)) reply(m.id, () => skillSettings[m.action](m.entry));
  else if (m.type === "allowed-settings" && Object.hasOwn(allowedSettings, m.action)) reply(m.id, async () => allowedSettings[m.action](m.entry));
  else if (m.type === "browser") reply(m.id, async () => chromeState());
  else if (m.type === "turn") turn(m.turn, m.input);
  else if (m.type === "stop") t?.stop.abort();
  else if (m.type === "background-stop") background.stop(m.id).catch(() => {});
  else if (m.type === "helper-stop") helpers.stop(m.id);
  else if (m.type === "mcp-stop") mcpCalls.get(m.id)?.abort();
  else if (m.type === "session-gone") background.stopAll(m.session), sandbox().close(m.session), chrome.use?.sessionGone(m.session).catch(() => {});
  else if (m.type === "answer") {
    t?.answers.get(m.approval)?.(typeof m.allowed === "string" ? m.allowed : m.allowed?.always === true ? { always: true } : m.allowed === true);
    t?.answers.delete(m.approval);
  }
});
// The app has gone: stop every turn, which also ends its commands, and the model server Lane48
// started. The shell waits two seconds before ending this process, so stopping is kept short.
input.on("close", async () => {
  for (const t of turns.values()) t.stop.abort();
  mcp.close();
  chrome.link?.close();
  sandbox().closeAll();
  // Background processes stop with Lane48 (D-13 A); the watchdogs catch any that outlive this.
  await Promise.race([Promise.all([...allServers().map((s) => s.stop()), background.stopAll()]), new Promise((r) => setTimeout(r, 1800))]);
  process.exit(0);
});
