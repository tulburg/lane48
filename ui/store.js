// Sessions and their turns, with no drawing and no Tauri in here so it can be tested alone.
//
// runTurn({ folder, messages, signal }, emit) runs one turn on an engine; docs/engine.md lists the
// events it emits.
//
// Storage keeps one text per session: load() -> texts, save(id, text), remove(id), folderExists(path).
// What is saved is the shell's own format (see `saved`), so it outlives any engine.

const TITLE_LENGTH = 48;
const FORMAT = 1;
const SAVE_MS = 500;
const WOKEN_MS = 3600_000; // how long a message id from Spill counts as already taken (S-13)
const TITLE_TRIES = 3; // finished replies after which a title is asked for, until one is given (S-22)

import { forEngine } from "./attachments.js";
import { due, nextTime } from "./schedule.js";
import { replyText, failedText, stoppedText, waitingText, askingText } from "./texting.js";
import { DEFAULT_EFFORT, isEffort } from "./effort.js";
import { checklist, completedTodos } from "./todos.js";
import { stepWords } from "./timeline.js";

const nowhere = { load: async () => [], save: async () => {}, remove: async () => {}, folderExists: async () => true };

export const folderName = (path) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

// S-28: a pair the ring can draw — a size and a window to measure it against. Anything else is not
// kept, so a session never holds a fill that would not survive reopening it.
function fillOf(value) {
  return Number.isFinite(value?.size) && Number.isFinite(value?.limit) && value.limit > 0 && value.size >= 0
    ? { size: value.size, limit: value.limit }
    : null;
}

function saved({ id, title, named, folder, created, status, items, draft, attachments, unread, muted, schedules, texting, texts, wakes, woken, web, browser, effort, auto, autoChosen, context, fill, draftSkill, queue, queueHold, queueEdit, model, titleTries }) {
  return JSON.stringify({ format: FORMAT, id, title, named, folder, created, status, items, draft, attachments, unread, muted, schedules, texting, texts, wakes, woken, web, browser, effort, auto, autoChosen, context, fill, draftSkill, queue, queueHold, queueEdit, model, titleTries });
}

// A saved session as it was, except that a turn cut off by the app closing is over.
function restored(text) {
  const s = JSON.parse(text);
  if (s.format !== FORMAT || !s.id || !s.folder || !Array.isArray(s.items)) throw new Error("Not a session");
  const session = { id: s.id, title: s.title, named: s.named, folder: s.folder, created: s.created, status: s.status, items: s.items, draft: typeof s.draft === "string" ? s.draft : "", attachments: Array.isArray(s.attachments) ? s.attachments : [], unread: s.unread === true, muted: s.muted === true, schedules: Array.isArray(s.schedules) ? s.schedules : [], texting: s.texting?.code ? s.texting : undefined, texts: Array.isArray(s.texts) ? s.texts : [], missing: false };
  session.queue = Array.isArray(s.queue) ? s.queue : [];
  session.queueHold = typeof s.queueHold === "string" ? s.queueHold : null;
  session.queueEdit = s.queueEdit?.entry?.id ? s.queueEdit : null;
  session.wakes = Array.isArray(s.wakes) ? s.wakes : [];
  session.woken = Array.isArray(s.woken) ? s.woken : [];
  session.titleTries = Number.isInteger(s.titleTries) ? s.titleTries : 0; // sessions from before S-22 keep their titles
  session.draftSkill = typeof s.draftSkill?.name === "string" ? s.draftSkill : null;
  session.web = s.web !== false;
  session.browser = s.browser !== false; // S-34
  // The summary that stands in for the earliest messages when the model is asked (S-28).
  if (typeof s.context?.summary === "string" && Number.isInteger(s.context.covers)) session.context = s.context;
  // How much of the model's window this session was using when it last asked (S-28). The ring is
  // drawn from this, so it shows the same state after reopening the session.
  const fill = fillOf(s.fill);
  if (fill) session.fill = fill;
  session.effort = isEffort(s.effort) ? s.effort : DEFAULT_EFFORT;
  // The model this session asks, or null for the one chosen for new sessions (S-30).
  session.model = typeof s.model?.id === "string" ? { id: s.model.id, label: String(s.model.label ?? s.model.id) } : null;
  // Auto mode is on unless you turned it off for this session. Sessions saved before you could
  // choose were off only because that was the old default, so they turn on too.
  session.autoChosen = s.autoChosen === true;
  session.auto = session.autoChosen ? s.auto === true : true;
  quitBackground(session);
  if (session.status === "running" || openApproval(session)) {
    if (session.queue.length || session.queueEdit) session.queueHold = "interrupted";
    closeTools(session);
    session.items.push({ type: "stopped" });
    session.status = "idle";
  }
  if (session.status === "failed" && session.queue.length && !session.queueHold) session.queueHold = "failed";
  return session;
}

const openApproval = (session) => session.items.some((i) => i.type === "approval" && i.state === "open");

// Background processes stop when Lane48 quits (D-13 A): a row still running from before is over.
function quitBackground(session, note = "Stopped when Lane48 quit") {
  for (const i of session.items) if (i.type === "tool" && i.kind === "background" && i.state === "running") Object.assign(i, { state: "done", note });
}

// When a turn is over, tool activity still running did not finish and open requests lapse.
function closeTools(session) {
  for (const i of session.items) {
    if (i.type === "tool" && i.state === "running" && i.kind !== "background") i.state = "failed"; // background ones outlive the turn (S-14)
    if (i.type === "approval" && i.state === "open") i.state = "lapsed";
  }
}

// What a reply had done when Send now cut it off (S-21), told to the model with the message that
// did: tool activity is otherwise left out of the conversation, so it would not know.
const TOLD_STEPS = 30;
function cutNote(tools) {
  const line = (i) => `- ${stepWords(i).replace(/\s+/g, " ").slice(0, 160)}${i.state === "running" ? " (still running)" : i.state === "failed" ? (i.ended ? " (failed)" : " (cut off before it finished)") : ""}`;
  const steps = tools.filter((i) => i.kind !== "todos");
  const lines = steps.slice(-TOLD_STEPS).map(line);
  if (steps.length > lines.length) lines.unshift(`- ${steps.length - lines.length} earlier steps`);
  return `[Lane48: this message stopped your reply before it was finished. ${lines.length ? `Your steps up to then:\n${lines.join("\n")}` : "You had taken no steps yet."}]`;
}

// The conversation as an engine sees it: what was said, with tool activity left out.
function conversation(session) {
  const messages = [];
  let tools = [];
  let cut = false;
  for (const item of session.items) {
    const { type, attachments } = item;
    if (type === "tool") tools.push(item);
    if (type === "stopped") cut = item.steered === true;
    if (type !== "user" && type !== "assistant") continue;
    let { text } = item;
    if (type === "user") {
      if (cut) text = [cutNote(tools), text].filter(Boolean).join("\n\n");
      tools = [];
      cut = false;
    }
    const files = forEngine(attachments);
    const last = messages.at(-1);
    if (last?.role === type) {
      last.text = [last.text, text].filter(Boolean).join("\n\n");
      if (files.length) last.attachments = [...(last.attachments ?? []), ...files];
    } else messages.push({ role: type, text, ...(files.length && { attachments: files }) });
  }
  return messages;
}

// identity(session) names what answers a turn: { engine, model }.
// writeTitle({ model, messages }) resolves to a short title for a new session, or null (S-22).
// textOut(code, words) sends a text through the iMessage bridge (S-13).
export function createStore({ runTurn, identity = () => ({ engine: null, model: null }), storage = nowhere, onProblem = () => {}, newId = () => crypto.randomUUID(), now = Date.now, setTimer = setTimeout, canDispatch = () => true, textOut = () => {}, newModel = () => null, writeTitle = null }) {
  const sessions = [];
  const stopping = new Map();
  const turns = new Map(); // session id -> AbortController of its running turn
  const answers = new Map(); // "session id/approval id" -> the engine's answer function
  const listeners = new Set();
  const timers = new Map(); // session id -> its pending save
  const writes = new Map(); // session id -> its last write, so writes land in order
  let selectedId = null;
  const steers = new Map(); // session id -> the queued message to send next, whatever its place (S-21)
  const titling = new Set(); // ids of sessions whose title is being written (S-22)
  const loading = new Map(); // session id -> the label of the model its turn waits to load (S-30)

  const get = (id) => sessions.find((s) => s.id === id);
  const busy = (id) => turns.has(id) || stopping.has(id);
  const changed = (id) => listeners.forEach((f) => f(id));

  function write(id, job) {
    const next = (writes.get(id) ?? Promise.resolve()).then(job);
    writes.set(id, next.catch(() => {}));
    return next;
  }

  function save(session, strict = false) {
    clearTimeout(timers.get(session.id));
    timers.delete(session.id);
    const text = saved(session);
    return write(session.id, () => storage.save(session.id, text)).catch((e) => {
      onProblem(`"${session.title}" could not be saved. ${e?.message ?? e}`);
      if (strict) throw e;
    });
  }

  // For streamed output: at most one save per SAVE_MS.
  function saveSoon(session) {
    if (!timers.has(session.id)) timers.set(session.id, setTimeout(() => save(session), SAVE_MS));
  }

  async function load() {
    let unreadable = 0;
    for (const text of await storage.load()) {
      try {
        sessions.push(restored(text));
      } catch {
        unreadable++; // the file is left as it is
      }
    }
    sessions.sort((a, b) => b.created - a.created);
    selectedId ??= sessions[0]?.id ?? null;
    if (unreadable) onProblem(`${unreadable} saved ${unreadable === 1 ? "session" : "sessions"} could not be read.`);
    changed(selectedId);
    await Promise.all(sessions.map((s) => checkFolder(s.id)));
    dispatchQueues();
  }

  async function checkFolder(id) {
    const session = get(id);
    if (!session) return;
    const missing = !(await storage.folderExists(session.folder));
    if (missing === session.missing) return;
    session.missing = missing;
    changed(id);
  }

  function create(folder) {
    const session = { id: newId(), title: "New session", named: false, folder, created: now(), status: "idle", items: [], draft: "", attachments: [], queue: [], queueHold: null, queueEdit: null, unread: false, muted: false, schedules: [], texts: [], wakes: [], woken: [], effort: DEFAULT_EFFORT, auto: true, autoChosen: false, model: newModel(), titleTries: TITLE_TRIES, missing: false };
    sessions.unshift(session);
    selectedId = session.id;
    save(session);
    changed(session.id);
    return session;
  }

  function select(id) {
    if (!get(id) || id === selectedId) return;
    selectedId = id;
    changed(id);
  }

  function rename(id, title) {
    const session = get(id);
    const name = title.trim();
    if (!session || !name) return;
    session.title = name;
    session.named = true;
    save(session);
    changed(id);
  }

  // S-22. After a finished reply, so the first one is never slowed: a new session trades its first
  // line for a short title. A name you gave wins, also while this runs, and whatever goes wrong
  // leaves the first line.
  async function giveTitle(session) {
    const id = session.id;
    if (!writeTitle || session.named || !session.titleTries || titling.has(id)) return;
    session.titleTries--;
    titling.add(id);
    changed(id);
    const messages = conversation(session).slice(0, 4).map(({ role, text }) => ({ role, text }));
    const title = await Promise.resolve().then(() => writeTitle({ model: session.model?.id, messages })).catch(() => null);
    titling.delete(id);
    if (!sessions.includes(session)) return;
    if (title && !session.named) {
      session.title = title;
      session.titleTries = 0;
    }
    save(session);
    changed(id);
  }

  // Removes the session and its history. Its folder is not Lane48's to touch.
  async function remove(id) {
    const at = sessions.findIndex((s) => s.id === id);
    if (at < 0) return;
    stop(id);
    const [session] = sessions.splice(at, 1);
    clearTimeout(timers.get(id));
    timers.delete(id);
    steers.delete(id);
    if (selectedId === id) selectedId = (sessions[at] ?? sessions[at - 1])?.id ?? null;
    changed(id);
    await write(id, () => storage.remove(id)).catch((e) => onProblem(`"${session.title}" could not be deleted and will come back. ${e?.message ?? e}`));
  }

  function apply(session, event) {
    const last = session.items.at(-1);
    if (event.type === "text") {
      if (last?.type === "assistant" && !event.newMessage) last.text += event.delta;
      else session.items.push({ type: "assistant", text: event.delta });
    } else if (event.type === "thinking") {
      // Timed, so the timeline can say "Thought for 6 s" (S-25).
      if (last?.type === "thinking") (last.text += event.delta), last.at && (last.ms = Date.now() - last.at);
      else session.items.push({ type: "thinking", text: event.delta, at: Date.now() });
    } else if (event.type === "tool") {
      const { type, ...tool } = event;
      const known = session.items.findLast((i) => i.type === "tool" && i.id === tool.id);
      const completed = tool.kind === "todos" && Array.isArray(tool.todos)
        ? completedTodos(known ? checklist(known).tasks : [], tool.todos)
        : [];
      // When it started and ended, for the Activity panel (S-20).
      if (known) Object.assign(known, tool, known.state === "running" && tool.state !== "running" && { ended: Date.now() });
      else session.items.push({ type: "tool", ...tool, at: Date.now() });
      for (const task of completed) session.items.push({ type: "todo-completed", task });
    } else if (event.type === "approval") {
      answers.set(`${session.id}/${event.id}`, event.answer);
      giveUp(session, event.id);
      session.items.push({ type: "approval", id: event.id, kind: event.kind, label: event.label, state: "open", ...(event.helper && { helper: event.helper }), ...(event.reason && { reason: event.reason }), ...(event.options && { options: event.options }), ...(event.always && { always: event.always }) });
      if (event.preview) Object.defineProperty(session.items.at(-1), "preview", { value: event.preview });
      tell(session, event.kind === "question" ? askingText(event.label) : waitingText(event.label));
      session.status = "waiting";
    } else if (event.type === "approval-lapsed") {
      const item = session.items.findLast((i) => i.type === "approval" && i.id === event.id);
      if (item?.state !== "open") return;
      item.state = "lapsed";
      answers.delete(`${session.id}/${event.id}`);
      if (!openApproval(session)) session.status = "running";
    } else if (event.type === "waiting") {
      session.status = "waiting";
    } else if (event.type === "loading") {
      // The model server is loading this turn's model (S-30); null once it answers. Not saved.
      if (event.label) loading.set(session.id, event.label);
      else loading.delete(session.id);
    } else if (event.type === "model-gone") {
      // The session's model is no longer offered, so the default answers from now on (S-30).
      const was = session.model?.id === event.model ? session.model.label : event.model;
      session.model = null;
      session.items.push({ type: "model-changed", from: was, to: event.now.label });
    } else if (event.type === "error") {
      session.status = "failed";
      session.items.push({ type: "error", text: event.message });
    }
  }

  // `value`: true or false for an approval, or { always: true } where it offers that (S-33); text for a question's answer, or for what was typed
  // instead of answering an approval, which refuses it and tells the agent that text (S-25).
  function answer(id, approvalId, value) {
    const session = get(id);
    const item = session?.items.find((i) => i.type === "approval" && i.id === approvalId && i.state === "open");
    if (!item) return;
    const said = typeof value === "string" ? value.trim() : "";
    const always = Boolean(item.always) && value?.always === true;
    if (item.kind === "question" && !said) return;
    item.state = item.kind === "question" ? "answered" : always ? "always" : value === true ? "allowed" : "refused";
    if (said) item.said = said;
    if (!openApproval(session)) session.status = "running";
    save(session);
    changed(id);
    const key = `${id}/${approvalId}`;
    const reply = answers.get(key);
    answers.delete(key);
    reply?.(said || (always ? { always } : value === true));
  }

  function endTurn(session) {
    loading.delete(session.id);
    turns.delete(session.id);
    for (const key of answers.keys()) if (key.startsWith(`${session.id}/`)) answers.delete(key);
    closeTools(session);
  }

  function appendMessage(session, text, attachments, origin, skill) {
    if (!session.items.length && !session.named) {
      const line = text.split("\n")[0] || attachments.map((a) => a.name).join(", ");
      session.title = line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH).trimEnd()}…` : line;
    }
    const item = { type: "user", text, ...(skill && { skill }), ...(attachments.length && { attachments }),
      ...(origin?.by === "text" ? { by: "text", code: origin.code }
        : origin?.by === "spill" ? { by: "spill" }
        : origin?.by === "watch" ? { by: "watch", background: origin.background }
        : origin && { by: "schedule", schedule: origin.id, approvalMinutes: origin.approvalMinutes }),
      ...identity(session),
    };
    session.items.push(item);
    return item;
  }

  // A scheduled, watched or texted turn leaves the current draft intact.
  async function send(id, text, origin = null) {
    const session = get(id);
    const message = text.trim();
    const attachments = origin ? [] : (session?.attachments ?? []);
    if (!session || (!message && !attachments.length) || session.missing || busy(id)) return false;
    appendMessage(session, message, attachments, origin, origin ? null : session.draftSkill);
    if (!origin) putDraft(session);
    return run(session);
  }

  const draftOf = (session) => ({ text: session.draft ?? "", attachments: session.attachments, skill: session.draftSkill });
  function putDraft(session, { text = "", attachments = [], skill = null } = {}) {
    session.draft = text;
    session.attachments = attachments;
    session.draftSkill = skill;
  }

  function queueDraft(id, text) {
    const session = get(id);
    if (!session || session.missing || (!text.trim() && !session.attachments.length)) return false;
    const editing = session.queueEdit;
    const entry = { ...draftOf(session), id: editing?.entry.id ?? newId(), text: text.trim() };
    session.queue.splice(editing?.index ?? session.queue.length, 0, entry);
    session.queueEdit = null;
    putDraft(session, editing?.previous);
    save(session);
    changed(id);
    dispatchQueue(session);
    return true;
  }

  function editQueued(id, entryId) {
    const session = get(id);
    if (!session || session.queueEdit) return false;
    const index = session.queue.findIndex((entry) => entry.id === entryId);
    if (index < 0) return false;
    const [entry] = session.queue.splice(index, 1);
    session.queueEdit = { entry, index, previous: draftOf(session) };
    putDraft(session, entry);
    save(session);
    changed(id);
    return true;
  }

  function cancelQueueEdit(id) {
    const session = get(id);
    const editing = session?.queueEdit;
    if (!editing) return false;
    session.queue.splice(editing.index, 0, editing.entry);
    putDraft(session, editing.previous);
    session.queueEdit = null;
    save(session);
    changed(id);
    dispatchQueue(session);
    return true;
  }

  function removeQueued(id, entryId) {
    const session = get(id);
    if (!session) return;
    const index = session.queue.findIndex((entry) => entry.id === entryId);
    if (index < 0) return;
    session.queue.splice(index, 1);
    if (!session.queue.length && !session.queueEdit) session.queueHold = null;
    if (session.queueEdit && index < session.queueEdit.index) session.queueEdit.index--;
    save(session);
    changed(id);
  }

  function resumeQueue(id) {
    const session = get(id);
    if (!session || busy(id) || openApproval(session) || !canDispatch()) return false;
    session.queueHold = null;
    if (session.status === "failed" || session.status === "waiting") session.status = "idle";
    if (!dispatchQueue(session)) {
      save(session);
      changed(id);
    }
    return true;
  }

  function dispatchQueue(session) {
    if (!sessions.includes(session) || busy(session.id) || session.missing || session.status !== "idle" ||
        session.queueHold || session.queueEdit || openApproval(session) || !session.queue.length || !canDispatch()) return false;
    // The message you chose with Send now goes first; the others keep their order.
    const index = Math.max(0, session.queue.findIndex((e) => e.id === steers.get(session.id)));
    steers.delete(session.id);
    const [entry] = session.queue.splice(index, 1);
    const item = appendMessage(session, entry.text, entry.attachments, null, entry.skill);
    void run(session, { entry, item, index });
    return true;
  }

  // Sends a queued message at once (S-21): stops the reply in progress and starts this one as soon
  // as that has ended. The message leaves the queue only then, so it is sent once and never lost.
  function sendNow(id, entryId) {
    const session = get(id);
    if (!session || session.missing || session.queueEdit || !canDispatch() || !session.queue.some((e) => e.id === entryId)) return false;
    steers.set(id, entryId);
    session.queueHold = null;
    if (turns.has(id)) {
      halt(session, { steered: true });
      return true;
    }
    if (!busy(id)) {
      if (session.status !== "idle") session.status = "idle"; // failed, or waiting for you: this is your answer
      dispatchQueue(session);
    }
    return true;
  }

  const dispatchQueues = () => sessions.forEach(dispatchQueue);

  // Runs a turn for the conversation as it stands, which ends with a message from you.
  async function run(session, queued = null) {
    const id = session.id;
    const turn = new AbortController();
    turns.set(id, turn);
    session.status = "running";
    const started = save(session, Boolean(queued));
    changed(id);

    const current = () => turns.get(id) === turn;
    // S-28: a summary from earlier turns stands in for the messages it covers.
    const history = conversation(session);
    const kept = session.context && session.context.covers < history.length ? session.context : null;
    const base = kept?.covers ?? 0;
    const emit = (event) => {
      if (!current()) return; // stopped: whatever the engine still sends is dropped
      if (event.type === "context") {
        session.context = { summary: event.summary, covers: base + event.covers };
        saveSoon(session);
        return;
      }
      if (event.type === "fill") {
        // S-28: the size the engine measured and the window it used, for the ring in the composer.
        // Nothing is kept unless it can be drawn, so the session and the file always agree.
        const fill = fillOf(event);
        if (fill) session.fill = fill;
        saveSoon(session);
        changed(id);
        return;
      }
      apply(session, event);
      saveSoon(session);
      changed(id);
    };
    if (queued) {
      try { await started; }
      catch {
        if (sessions.includes(session)) {
          session.items = session.items.filter((item) => item !== queued.item);
          session.queue.splice(queued.index, 0, queued.entry);
          session.queueHold = "storage";
          if (current()) {
            endTurn(session);
            session.status = "idle";
          }
          save(session);
          changed(id);
        }
        if (stopping.get(id) === turn) stopping.delete(id);
        return false;
      }
    }
    try {
      turn.signal.throwIfAborted();
      const skill = session.items.findLast((item) => item.type === "user")?.skill?.name;
      await runTurn({ ...(skill && { skill }), session: id, folder: session.folder, messages: history.slice(base), ...(kept && { summary: kept.summary }), signal: turn.signal, web: session.web !== false, browser: session.browser !== false, effort: session.effort, auto: session.auto === true, ...(session.model && { model: session.model.id }) }, emit);
    } catch (e) {
      emit({ type: "error", message: e?.message || String(e) });
    }
    if (!current()) {
      if (stopping.get(id) === turn) {
        stopping.delete(id);
        if (sessions.includes(session)) {
          changed(id);
          nextText(session);
        }
      }
      return true;
    }
    const lapsed = openApproval(session);
    endTurn(session);
    if (lapsed && session.status === "waiting") session.status = "idle";
    if (session.status === "running") session.status = "idle";
    if (session.queue.length || session.queueEdit) {
      if (session.status === "failed") session.queueHold = "failed";
      if (lapsed || session.status === "waiting") session.queueHold = "waiting";
    }
    save(session);
    changed(id);
    answerText(session);
    if (session.status !== "failed") void giveTitle(session);
    if (!dispatchQueue(session)) {
      nextText(session);
      nextWatch(session);
    }
    return true;
  }

  // S-10. Where your last message is, and what the agent changed after a point (not undone).
  const lastUser = (session) => session.items.findLastIndex((i) => i.type === "user");
  function changedAfter(id, index) {
    const session = get(id);
    if (!session) return [];
    return [...new Set(session.items.slice(index + 1).filter((i) => i.type === "tool" && i.kind === "change" && i.state === "done").map((i) => i.label))];
  }

  // Replaces everything after your last message with a new reply.
  function retry(id) {
    const session = get(id);
    const at = session ? lastUser(session) : -1;
    if (at < 0 || busy(id) || session.missing) return false;
    session.items.splice(at + 1);
    return run(session);
  }

  // Replaces your last message, and the reply after it, with `text`. Its attachments stay.
  function edit(id, text) {
    const session = get(id);
    const at = session ? lastUser(session) : -1;
    const message = text.trim();
    if (at < 0 || !message || busy(id) || session.missing) return false;
    const { by, schedule, approvalMinutes, ...mine } = session.items[at];
    session.items.splice(at, Infinity, { ...mine, text: message, ...identity(session) });
    session.draft = "";
    return run(session);
  }

  // A new session in the same folder holding the conversation up to and including `index`.
  function branch(id, index) {
    const from = get(id);
    if (!from || index < 0 || index >= from.items.length) return null;
    const copy = create(from.folder);
    copy.web = from.web;
    copy.browser = from.browser;
    copy.items = structuredClone(from.items.slice(0, index + 1));
    closeTools(copy);
    quitBackground(copy, "Runs in the session this came from"); // its process stays with the original
    copy.title = `${from.title.replace(/, branch( \d+)?$/, "")}, branch`;
    copy.named = true;
    copy.titleTries = 0;
    save(copy);
    changed(copy.id);
    return copy;
  }

  // The unsent message, kept with the session so it survives switching and quitting.
  function setDraft(id, text) {
    const session = get(id);
    if (!session || session.draft === text) return;
    session.draft = text;
    saveSoon(session);
  }

  // Unread: something happened while you were away. Muted: no notifications for this session.
  function mark(id, field, value) {
    const session = get(id);
    if (!session || session[field] === value) return;
    session[field] = value;
    save(session);
    changed(id);
  }

  // Files waiting to go with the next message.
  function setAttachments(id, attachments) {
    const session = get(id);
    if (!session) return;
    session.attachments = attachments;
    save(session);
    changed(id);
  }

  // Schedules (S-9). Each is { id, rule, message, approvalMinutes, next }.
  function addSchedule(id, { rule, message, approvalMinutes = 30 }) {
    const session = get(id);
    const next = nextTime(rule, now());
    if (!session || next === null || !message.trim()) return null;
    const schedule = { id: newId(), rule, message: message.trim(), approvalMinutes, next };
    session.schedules = [...session.schedules, schedule];
    save(session);
    changed(id);
    return schedule;
  }

  function editSchedule(id, scheduleId, change) {
    const session = get(id);
    const at = session?.schedules.findIndex((x) => x.id === scheduleId) ?? -1;
    if (at < 0) return;
    const next = change(session.schedules[at]);
    session.schedules = next ? session.schedules.toSpliced(at, 1, next) : session.schedules.toSpliced(at, 1);
    save(session);
    changed(id);
  }
  const removeSchedule = (id, scheduleId) => editSchedule(id, scheduleId, () => null);
  // Skips the next time; a schedule that fires once is then gone.
  const skipSchedule = (id, scheduleId) =>
    editSchedule(id, scheduleId, (x) => {
      const next = nextTime(x.rule, x.next);
      return next === null ? null : { ...x, next };
    });

  // Fires what is due. A session that is running keeps its schedule due until the turn ends, and
  // a schedule missed many times (asleep, closed) fires once. Returns the schedules fired.
  function fireDue() {
    const fired = [];
    const time = now();
    for (const session of sessions) {
      if (busy(session.id) || session.missing || dispatchQueue(session)) continue;
      const [schedule] = due(session.schedules, time);
      if (!schedule) continue;
      editSchedule(session.id, schedule.id, (x) => {
        const next = nextTime(x.rule, time);
        return next === null ? null : { ...x, next };
      });
      fired.push(schedule);
      send(session.id, schedule.message, schedule);
    }
    return fired;
  }

  // In a scheduled turn nobody may be there to answer, so an approval left too long stops the turn.
  function giveUp(session, approvalId) {
    const by = session.items.findLast((i) => i.type === "user");
    if (by?.by !== "schedule" && by?.by !== "text" && by?.by !== "watch" && by?.by !== "spill") return;
    const minutes = by.approvalMinutes ?? 30;
    const turn = turns.get(session.id);
    setTimer(() => {
      const item = session.items.find((i) => i.type === "approval" && i.id === approvalId);
      if (turns.get(session.id) !== turn || item?.state !== "open") return;
      const why = `the approval request was not answered within ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
      stop(session.id, why);
      session.items.push({ type: "error", text: `Stopped: ${why}` });
      session.status = "failed";
      save(session);
      changed(session.id);
    }, minutes * 60_000);
  }

  function stop(id, why = null) {
    const turn = turns.get(id);
    if (!turn) return;
    const session = get(id);
    if (session.queue.length || session.queueEdit) session.queueHold = "stopped";
    halt(session, { why });
  }

  // Ends the running turn. `steered`: a queued message takes over, so the queue is not paused.
  function halt(session, { why = null, steered = false } = {}) {
    const { id } = session;
    const turn = turns.get(id);
    stopping.set(id, turn);
    endTurn(session);
    turn.abort();
    session.items.push({ type: "stopped", ...(steered && { steered }) });
    session.status = "idle";
    save(session);
    changed(id);
    tell(session, stoppedText(why));
  }

  // S-13. Texts from your phone. A session you turned texting on for has a code; each text for it
  // waits in the session's queue (saved, so a text is never lost) and runs as a turn of its own.
  // A turn a text started, or one a watch started that a texted turn set (S-14): you are away.
  const textedBy = (session) => {
    const by = session.items.findLast((i) => i.type === "user" && i.by !== "watch");
    const last = session.items.findLast((i) => i.type === "user");
    if (last?.by === "watch" && !session.items.slice(session.items.indexOf(by)).some((i) => i.type === "tool" && i.kind === "watch")) return null;
    return by?.by === "text" && session.texting?.code === by.code ? by.code : null;
  };
  // A one line notice to your phone, only during a turn a text started.
  function tell(session, words) {
    const code = textedBy(session);
    if (code) textOut(code, words);
  }
  // The finished turn's answer, or what went wrong.
  function answerText(session) {
    const code = textedBy(session);
    if (!code) return;
    const from = lastUser(session);
    const turn = session.items.slice(from + 1);
    if (turn.some((i) => i.type === "stopped")) return; // stop() said so already
    const error = turn.findLast((i) => i.type === "error");
    if (error) return textOut(code, failedText(error.text));
    const said = turn.filter((i) => i.type === "assistant").map((i) => i.text).join("\n\n");
    textOut(code, replyText(said, changedAfter(session.id, from)));
  }
  function nextText(session) {
    if (busy(session.id) || session.missing || dispatchQueue(session)) return;
    if (!session.texting || !session.texts?.length) return nextWake(session);
    const [text, ...rest] = session.texts;
    session.texts = rest;
    send(session.id, text.text, { by: "text", code: session.texting.code });
  }
  // S-13 v2: the next message from Spill, once nothing else is waiting. Its reply is never texted.
  function nextWake(session) {
    if (!session.wakes?.length) return;
    const [wake, ...rest] = session.wakes;
    session.wakes = rest;
    send(session.id, wake.text, { by: "spill" });
  }
  // A message from Spill's wake command. True once it is saved in its session, was taken before, or can
  // never be (its session is gone, or it is empty), so its file can go; false to try it again. Spill numbers
  // its messages afresh each time it starts, so an id is remembered for an hour and not for good.
  async function takeWake(sessionId, wakeId, words) {
    const session = get(sessionId);
    const text = String(words ?? "").trim();
    if (!session || !text) return true;
    const time = now();
    const recent = session.woken.filter((w) => time - w.at < WOKEN_MS);
    if (recent.some((w) => w.id === wakeId)) return true;
    session.woken = [...recent, { id: wakeId, at: time }];
    session.wakes = [...session.wakes, { id: wakeId, text }];
    try {
      await save(session, true);
    } catch {
      session.woken = session.woken.filter((w) => w.id !== wakeId);
      session.wakes = session.wakes.filter((w) => w.id !== wakeId);
      return false;
    }
    changed(session.id);
    nextText(session);
    return true;
  }
  // A text from the bridge. True once it is saved in its session (or is one already there), so it
  // can be taken out of the inbox; false when no session has the code.
  async function takeText(code, msgId, words) {
    const session = sessions.find((s) => s.texting?.code === code);
    if (!session) return false;
    if (msgId > (session.texting.last ?? 0)) {
      session.texting = { ...session.texting, last: msgId };
      session.texts = [...(session.texts ?? []), { id: msgId, text: String(words ?? "") }];
      await save(session);
      changed(session.id);
      nextText(session);
    }
    return true;
  }
  function setTexting(id, code) {
    const session = get(id);
    if (!session) return;
    session.texting = code ? { code, last: session.texting?.last ?? 0 } : undefined;
    if (!code) session.texts = [];
    save(session);
    changed(id);
  }
  const textsWaiting = () => sessions.forEach(nextText);

  // S-14. A background process started or ended: its row in its session shows it.
  function backgroundNews({ session: sessionId, id, state, code, output }) {
    const session = get(sessionId);
    const row = session?.items.findLast((i) => i.type === "tool" && i.kind === "background" && i.id === id);
    if (!row) return;
    if (state === "running") Object.assign(row, { state: "running", note: id, output });
    else Object.assign(row, { state: state === "failed" ? "failed" : "done", note: state === "stopped" ? "Stopped" : `Exit code ${code}`, output, ended: Date.now() });
    saveSoon(session);
    changed(session.id);
  }

  // A watch fired: its session runs a turn with what was seen, after the one running now if any.
  const watches = new Map(); // session id -> waiting { message, background }
  function takeWatch(sessionId, message, background) {
    const session = get(sessionId);
    if (!session || session.missing) return false;
    watches.set(sessionId, [...(watches.get(sessionId) ?? []), { message, background }]);
    nextWatch(session);
    return true;
  }
  function nextWatch(session) {
    const waiting = watches.get(session.id);
    if (busy(session.id) || session.missing || dispatchQueue(session) || !waiting?.length) return;
    const [first, ...rest] = waiting;
    if (rest.length) watches.set(session.id, rest);
    else watches.delete(session.id);
    send(session.id, first.message, { by: "watch", background: first.background });
  }

  return {
    get sessions() {
      return sessions;
    },
    get selected() {
      return get(selectedId) ?? null;
    },
    load,
    checkFolder,
    create,
    select,
    rename,
    remove,
    send,
    queueDraft,
    editQueued,
    cancelQueueEdit,
    removeQueued,
    resumeQueue,
    sendNow,
    dispatchQueues,
    setDraft,
    setSkill: (id, value) => mark(id, "draftSkill", value),
    setAttachments,
    retry,
    edit,
    branch,
    changedAfter,
    addSchedule,
    removeSchedule,
    skipSchedule,
    fireDue,
    takeText,
    takeWake,
    backgroundNews,
    takeWatch,
    setTexting,
    textsWaiting,
    setUnread: (id, value) => mark(id, "unread", value),
    setMuted: (id, value) => mark(id, "muted", value),
    setWeb: (id, value) => mark(id, "web", value),
    setBrowser: (id, value) => mark(id, "browser", value),
    setEffort: (id, value) => { if (isEffort(value)) mark(id, "effort", value); },
    // { id, label } of the model for this session's next turns, or null for the default (S-30).
    setModel: (id, model) => mark(id, "model", model?.id ? { id: model.id, label: String(model.label ?? model.id) } : null),
    titling: (id) => titling.has(id),
    loadingModel: (id) => loading.get(id) ?? null,
    setAuto: (id, value) => {
      const session = get(id);
      if (session) session.autoChosen = true;
      mark(id, "auto", value === true);
    },
    stop,
    answer,
    busy,
    active: (id) => turns.has(id),
    subscribe(f) {
      listeners.add(f);
      return () => listeners.delete(f);
    },
  };
}
