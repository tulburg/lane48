// Texts between your phone and Lane48's sessions (S-13 v3). It decides which message is yours, which
// session it is for, and what may be sent back. It runs in its own process (process.js) and keeps what
// it must remember in two files in Lane48's data folder:
//
//   texting.json         your handles, where reading left off, the open channel, texts still to send
//   texting-codes.json   Lane48's codes and the ids of its texts, which the iMessage bridge reads so it
//                        stays quiet on them (D-38). No message and no handle is ever in it.
//
// A message that is not yours is dropped before anything is written. Nothing is logged.
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { normalizeHandle } from "../texting.js";

export const MAX_AN_HOUR = 30;
const HOUR = 3_600_000;
const SWITCH = /^\s*:([A-Za-z0-9]{2,12}):\s*([\s\S]*)$/;
const REMEMBERED = 200; // ids of texts sent, for swipe replies

const read = (path, otherwise) => {
  try {
    return { ...otherwise, ...JSON.parse(readFileSync(path, "utf8")) };
  } catch {
    return otherwise;
  }
};
// Written whole, then moved into place, readable by you alone.
function write(path, text) {
  writeFileSync(`${path}.new`, text, { mode: 0o600 });
  chmodSync(`${path}.new`, 0o600);
  renameSync(`${path}.new`, path);
}

// The bridge saves its heartbeat every second while it runs.
export function bridgeRuns(home = process.env.LANE48_BRIDGE_DATA ?? join(homedir(), ".config/imessage-bridge/data")) {
  return ["bridge.db-wal", "bridge.db"].some((name) => {
    try {
      return Date.now() - statSync(join(home, name)).mtimeMs < 90_000;
    } catch {
      return false;
    }
  });
}

// Whether the bridge already uses a code. Its own command lists them; without the bridge, none is taken.
export async function bridgeHas(code, command = process.env.LANE48_BRIDGE ?? join(homedir(), "Developer/imessage-bridge/imessage-bridge")) {
  try {
    const run = Bun.spawn([command, "channels"], { stdout: "pipe", stderr: "ignore", timeout: 10_000 });
    return (await new Response(run.stdout).text()).split("\n").some((line) => line.startsWith(`:${code}:`));
  } catch {
    return false;
  }
}

// `out(event)` tells the window. `other()` says whether the bridge is there to answer the rest.
export function createPhone({ folder, out, other = bridgeRuns, now = Date.now }) {
  const inbox = join(folder, "inbox");
  mkdirSync(inbox, { recursive: true });
  const statePath = join(folder, "texting.json");
  const state = read(statePath, { handles: [], codes: {}, retired: [], cursor: null, open: null, sent: [], others: [], queue: [], times: [], taken: [] });
  const services = new Map(); // iMessage or SMS, by chat
  let imsg = null;
  let sending = null;
  let busy = false;
  let later = null;
  let reading = Promise.resolve();

  function save() {
    write(statePath, JSON.stringify(state));
    write(join(folder, "texting-codes.json"), JSON.stringify({ codes: state.codes, retired: state.retired, sent: state.sent.map((s) => s.guid) }));
  }

  // What Lane48 has: its sessions' codes with their titles, and your handles when they were changed.
  function set({ codes, handles }) {
    if (handles) state.handles = handles.map(normalizeHandle).filter(Boolean);
    if (codes) {
      const gone = Object.keys(state.codes).filter((c) => !(c in codes));
      state.codes = codes;
      state.retired = [...state.retired.filter((c) => !gone.includes(c)), ...gone].filter((c) => !(c in codes)).slice(-20);
      if (!Object.keys(codes).length) Object.assign(state, { cursor: null, open: null, retired: [] }); // off: texts sent from now on are not for Lane48
    }
    save();
  }
  const on = () => Object.keys(state.codes).length > 0 && state.handles.length > 0;

  // ---- coming in ----
  async function yours(m) {
    if (m.is_from_me || m.is_group || !state.handles.includes(normalizeHandle(m.sender))) return false;
    const named = /^(imessage|sms|rcs);/i.exec(m.chat_guid ?? "")?.[1].toLowerCase();
    if (named) return named === "imessage";
    if (!services.has(m.chat_id)) {
      const r = await imsg.call("chats.get", { chat_id: m.chat_id }, 15).catch((e) => {
        if (e.uncertain) throw e; // no answer: read this message again
        return null; // a chat imsg does not know is not yours
      });
      if (!r) return false;
      services.set(m.chat_id, String((r.chat ?? r)?.service ?? "").toLowerCase());
    }
    return services.get(m.chat_id) === "imessage";
  }
  const say = (text) => state.queue.push({ id: null, code: null, text });
  const listing = () => Object.entries(state.codes).map(([code, title]) => `:${code}: ${title}${code === state.open ? " 👈 open" : ""}`).join("\n");

  function deliver(code, id, text) {
    if (!(code in state.codes)) {
      say(`:${code}: is not in use any more.`);
      state.retired = state.retired.filter((c) => c !== code); // said once
      if (state.open === code) state.open = null;
    } else if (!text) say("I can only read words for now, so nothing ran.");
    else write(join(inbox, `${code}-${id}.jsonl`), `${JSON.stringify({ msg_id: id, text })}\n`);
  }
  function route(m) {
    const text = String(m.text ?? "").trim();
    const [, word, rest] = SWITCH.exec(text) ?? [];
    if (word) {
      const code = word.toLowerCase();
      if (code === "off") {
        if (state.open) say("👋 Channel closed. Text a :code: to open one again.");
        state.open = null;
      } else if (code === "list") say(`Lane48 sessions you can text 💬\n${listing()}`);
      else if (code in state.codes) {
        state.open = code;
        if (rest.trim()) deliver(code, m.id, rest.trim());
        else say(`💬 You're talking to ${state.codes[code]} (:${code}:).`);
      } else if (state.retired.includes(code)) deliver(code, m.id, "");
      else {
        state.open = null; // another program's channel, or a slip
        if (!other()) say(`I don't know :${code}:. Lane48 sessions you can text:\n${listing()}`);
      }
      return;
    }
    if (m.reply_to_guid) {
      const mine = state.sent.find((s) => s.guid === m.reply_to_guid);
      if (mine?.code) return deliver(mine.code, m.id, text);
      if (state.others.includes(m.reply_to_guid)) return; // a reply to another program's text
    }
    if (state.open) deliver(state.open, m.id, text);
    else if (!other()) say(`Which session is that for? Text its :code: first.\n${listing()}`);
  }

  // What Messages shows as sent from this Mac: the id of one of our texts, or of another program's.
  const mark = (text) => String(Bun.hash(String(text).trim()));
  function own(m) {
    if (!m.guid) return;
    const ours = state.sent.find((s) => s.guid === m.guid) ?? state.sent.find((s) => !s.guid && s.mark === mark(m.text));
    if (ours) ours.guid = m.guid;
    else state.others = [...state.others, m.guid].slice(-REMEMBERED);
  }

  async function handle(m) {
    const id = Number(m.id) || 0;
    if (m.type || !id || id <= state.cursor) return; // an edit or unsend, or read before
    if (m.is_from_me) own(m);
    else if (!m.is_reaction && (await yours(m))) route({ ...m, id });
    state.cursor = id; // saved with what the message led to, so a crash loses and repeats nothing
    save();
    send();
  }

  // ---- going out ----
  // A text from a session. Told twice (the window asks again after a restart), it goes out once.
  function text({ id, code, words }) {
    if (!state.taken.includes(id)) {
      state.taken = [...state.taken, id].slice(-REMEMBERED);
      if (code in state.codes) state.queue.push({ id, code, text: words });
      save();
    }
    out({ type: "taken", id });
    send();
  }
  // One at a time. `busy` is dropped the moment nothing is left, so a text added right after starts it again.
  function send() {
    if (!busy) sending = sendAll();
  }
  async function sendAll() {
    busy = true;
    clearTimeout(later);
    try {
      await sendQueued();
    } finally {
      busy = false;
    }
    if (imsg && on() && state.queue.length && !later) send();
  }
  async function sendQueued() {
    later = null;
    while (imsg && on() && state.queue.length) {
      state.times = state.times.filter((t) => now() - t < HOUR);
      if (state.times.length >= MAX_AN_HOUR) {
        later = setTimeout(() => ((later = null), send()), state.times[0] + HOUR - now() + 50); // it waits, and is not lost
        return;
      }
      const next = state.queue[0];
      const words = next.code && next.code !== state.open ? `[${next.code}] ${next.text}` : next.text;
      const record = { guid: null, code: next.code, mark: mark(words) };
      state.sent = [...state.sent, record].slice(-REMEMBERED);
      state.times.push(now());
      next.sending = true; // a crash from here on leaves it unknown, and it is not sent again
      save();
      let problem = null;
      try {
        const r = await imsg.call("send", { to: state.handles[0], text: words, service: "imessage", allow_sms_fallback: false, transport: "applescript" }, 45);
        if (r?.guid && !record.guid) record.guid = r.guid;
        if (r?.disposition === "may_have_completed" || r?.may_have_completed) problem = "It may not have arrived.";
        out({ type: "state", missing: null });
      } catch (e) {
        problem = e.uncertain ? "It may not have arrived." : e.message;
        if (/-1743|not authori[sz]ed|not allowed/i.test(`${e.message} ${e.detail}`)) out({ type: "state", missing: "messages" });
      }
      state.queue.shift();
      save();
      if (problem) out({ type: "problem", code: next.code, said: problem });
    }
  }

  // ---- life ----
  async function start(client) {
    imsg = client;
    if (state.cursor === null) {
      // Reading starts after the newest message there is; only its number is used.
      const chat = (await imsg.call("chats.list", { limit: 1 })).chats?.[0];
      const newest = chat && (await imsg.call("messages.history", { chat_id: chat.id, limit: 1 })).messages?.[0];
      state.cursor = Number(newest?.id) || 0;
      save();
    }
    const cut = state.queue.filter((q) => q.sending);
    if (cut.length) {
      state.queue = state.queue.filter((q) => !q.sending);
      save();
      for (const q of cut) out({ type: "problem", code: q.code, said: "It may not have arrived." });
    }
    await watch();
    send();
  }
  const watch = () => imsg.call("watch.subscribe", { debounce_ms: 300, since_rowid: state.cursor });
  // One at a time, in order. A message that cannot be judged yet stops the reading: `failed` starts again from it.
  const message = (m, failed) => (reading = reading.then(() => handle(m)).catch(failed));
  function stop() {
    imsg = null;
    clearTimeout(later);
  }
  return { set, on, start, stop, watch, message, text, handles: () => state.handles, idle: () => Promise.all([reading, sending]) };
}
