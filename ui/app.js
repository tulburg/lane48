import { commandQuery, enterAction, matchCommands, mentionQuery, mentionText, rankFiles, sentMessages } from "./composer.js";
import { admit, cannotSend, isImage, refusalText } from "./attachments.js";
import { waitingOn, ringShown, RING_AFTER } from "./status.js";
import { exitOf, layout, thoughtWords } from "./timeline.js";
import { activity, activityLine, turnOf } from "./activity.js";
import { attention, badge, watching } from "./attention.js";
import { clockTime, describe as sayRule, earliest, parseWhen, scheduleCommand, soon, when as whenText } from "./schedule.js";
import { createHost } from "./engine.js";
import { search } from "./find.js";
import { drawMarkdown, openable } from "./markdown.js";
import { createStore, folderName } from "./store.js";
import { missingText, normalizeHandle, RESERVED, suggestCode, validCode } from "./texting.js";
import { createTextLine } from "./text-line.js";
import { EFFORTS } from "./effort.js";
import { fillWords } from "./fill.js";
import { checklist, TODO_STATUS } from "./todos.js";
import { setupSkills } from "./skills-settings.js";
import { setupAllowed } from "./allowed-settings.js";
import { setupConnections } from "./connections.js";
import { createEditor } from "./vendor/richtext.js";

const $ = (id) => document.getElementById(id);
$("effort").replaceChildren(...Object.entries(EFFORTS).map(([id, name]) => new Option(name, id)));
const invoke = (command, args) => window.__TAURI__.core.invoke(command, args);
let chrome = null; // { connected, loaded, dir }, once the engine has said (S-34)
const host = createHost({
  onBrowser(state) {
    if (state.connected) $("chrome").close();
    chrome = state;
    if (store.selected) drawComposer();
  },
  readSettings: async () => (await fetch("settings.json")).json(),
  model: localStorage.getItem("lane48.model"),
  onChange: (state) => {
    if (store.selected) drawComposer();
    tellModelDown(state);
    if (state.ok) store.dispatchQueues();
    if (state.engine && !skillsLoaded) {
      skillsLoaded = true;
      skillUI.refresh(true);
    }
  },
  // S-14: a background process started or ended, or a watch fired and its session runs a turn.
  onNews: (m) => (m.background ? store.backgroundNews(m.background) : store.takeWatch(m.watch.session, m.watch.message, m.watch.id)),
});

// The model server cannot start (S-4 v4): the window shows the reason in one line; when you are not
// looking at it, a notification says so, once per reason. Lane48 keeps trying meanwhile.
let toldDown = null;
function tellModelDown({ ok, starting, reason }) {
  if (ok || starting) return void (toldDown = null);
  const problem = reason?.replace(/ Lane48 tries again every minute\.$/, ""); // the same problem, retried
  if (!problem || problem === toldDown || (document.hasFocus() && !document.hidden)) return;
  toldDown = problem;
  invoke("notify", { session: "", title: "Lane48's model is not running", body: reason, approval: null }).catch(() => {});
}
setupAllowed({ request: (action, entry) => host.allowedSettings(action, entry), make: el, icon: glyph });
setupConnections({ request: (action, entry) => host.mcpSettings(action, entry), make: el, icon: glyph });

const store = createStore({
  runTurn: host.runTurn,
  writeTitle: host.title,
  canDispatch: () => host.state.ok,
  identity: (session) => ({ ...host.identity(), ...(session?.model && { model: session.model.id }) }),
  // A new session asks the model chosen in Settings for new sessions, and keeps it (S-30).
  newModel: () => (host.state.model ? { id: host.state.model.id, label: host.state.model.label ?? host.state.model.name } : null),
  onProblem: (message) => notice(message),
  storage: {
    load: () => invoke("load_sessions"),
    save: (id, text) => invoke("save_session", { id, text }),
    remove: (id) => invoke("delete_session", { id }),
    folderExists: (path) => invoke("folder_exists", { path }),
  },
  // S-13: a texted turn's answer and notices go back through Lane48's own texting process.
  textOut: (code, words) => textLine.send(code, words),
});

let skillsLoaded = false;
const skillUI = setupSkills({
  request: (action, entry) => host.skillSettings(action, entry),
  make: el,
  icon: glyph,
  chooseFolder: () => window.__TAURI__.dialog.open({ directory: true, multiple: false, title: "Choose a skill folder" }),
  onChange: () => { if (store.selected) drawComposer(); },
});

$("settings-model-pick").addEventListener("change", (e) => {
  if (host.use(e.target.value)) localStorage.setItem("lane48.model", e.target.value);
});
$("settings-auto-pick").addEventListener("click", () => {
  const session = store.selected;
  if (session) store.setAuto(session.id, !session.auto);
});
$("settings-system-notifications").addEventListener("click", () => invoke("open_notification_settings").catch((e) => notice(String(e))));

// Only a status that asks for something has words; a running session shows motion instead.
const STATUS = { idle: "", running: "", waiting: "Needs you", failed: "Failed" };
const SAID = { idle: "", running: "Running", waiting: "Needs you", failed: "Failed" };
const VERB = { read: ["Reading", "Read"], change: ["Changing", "Changed"], command: ["Running", "Ran"], background: ["Running", "Ran"], stop: ["Stopping", "Stopped"], watch: ["Watching", "Watching"], helper: ["Delegating", "Delegated"], "search-web": ["Searching", "Searched"], page: ["Opening", "Opened"], browser: ["Working in Chrome", "Worked in Chrome"] };

function el(tag, className, text) {
  const n = document.createElement(tag);
  n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

// Sidebar: one button per session, kept between draws so keyboard focus survives.
const rows = new Map();
function drawSidebar() {
  for (const [id, row] of rows) {
    if (store.sessions.some((s) => s.id === id)) continue;
    row.parentElement.remove();
    rows.delete(id);
  }
  for (const s of store.sessions) {
    let row = rows.get(s.id);
    if (!row) {
      const li = document.createElement("li");
      const button = el("button", "session");
      button.type = "button";
      button.append(el("span", "name body-6"), el("span", "where caption-5 muted"), el("span", "status"));
      button.addEventListener("click", () => {
        store.select(s.id);
        store.checkFolder(s.id);
        editor.focus("end");
      });
      button.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        store.select(s.id);
        openMenu({ x: e.clientX, y: e.clientY }, button);
      });
      li.append(button);
      $("sessions").insertBefore(li, $("sessions").children[store.sessions.indexOf(s)] ?? null);
      rows.set(s.id, (row = button));
    }
    const [name, where, status] = row.children;
    name.textContent = s.title;
    name.dataset.writing = String(store.titling(s.id)); // a placeholder while its title is written (S-22)
    where.textContent = folderName(s.folder);
    where.title = s.folder;
    where.hidden = !store.sessions.some((o) => o !== s && o.title === s.title); // only to tell two apart
    status.textContent = STATUS[s.status];
    status.dataset.status = s.status;
    row.setAttribute("aria-current", String(s === store.selected));
    row.dataset.unread = String(s.unread);
    drawDue(row.parentElement, s);
    row.setAttribute("aria-description", [SAID[s.status], s.unread ? "Not seen yet" : ""].filter(Boolean).join(", "));
  }
}

// The timeline's icons (S-25): one line set on a 24 grid, drawn at 16 in a 24 wide column, so
// every row's text starts on one line and its kind reads at a glance.
const PATHS = {
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
  pencil: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  term: '<path d="M5 7l5 5-5 5M12 18h7"/>',
  square: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M21 20c0-2.6-1.6-4.8-4-5.6"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/>',
  brain: '<path d="M12 5a3 3 0 0 0-5.8-1A3 3 0 0 0 4 9a3 3 0 0 0 1 5.5A3 3 0 0 0 9 19a3 3 0 0 0 3-1.5"/><path d="M12 5a3 3 0 0 1 5.8-1A3 3 0 0 1 20 9a3 3 0 0 1-1 5.5A3 3 0 0 1 15 19a3 3 0 0 1-3-1.5V5"/>',
  bot: '<rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 4v4M9 13v2M15 13v2M2 13v3M22 13v3"/>',
  layers: '<path d="M12 4.5l9 5-9 5-9-5z"/><path d="M3 14.5l9 5 9-5"/>',
  ask: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5V14M12 17h.01"/>',
  shield: '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/>',
  plug: '<path d="M8 3v5m8-5v5M6 8h12v3a6 6 0 0 1-12 0V8zm6 9v4"/>',
  book: '<path d="M3 5h6c2 0 3 1 3 2 0-1 1-2 3-2h6v13h-6c-2 0-3 1-3 2 0-1-1-2-3-2H3zm9 2v13"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  checklist: '<path d="M3 6l1.5 1.5L7 5M3 12l1.5 1.5L7 11M3 18l1.5 1.5L7 17M11 6h10M11 12h10M11 18h10"/>',
  pending: '<circle cx="12" cy="12" r="7"/>',
  inProgress: '<circle cx="12" cy="12" r="7"/><path d="M12 8v4h4"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  up: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  alert: '<path d="M12 4L2.5 20h19z"/><path d="M12 10v4M12 17h.01"/>',
  chev: '<path d="M9 6l6 6-6 6"/>',
};
const KIND_ICON = { read: "file", change: "pencil", command: "term", background: "term", stop: "square", watch: "eye", helper: "users", "search-web": "search", page: "globe", browser: "globe", compact: "layers" };

function glyph(name) {
  const n = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  n.setAttribute("viewBox", "0 0 24 24");
  n.setAttribute("aria-hidden", "true");
  n.setAttribute("class", "glyph");
  n.innerHTML = PATHS[name];
  return n;
}

for (const tab of document.querySelectorAll("[data-settings-icon]")) tab.prepend(glyph(tab.dataset.settingsIcon));

// Items are drawn once and kept: a node moves into or out of a group without being drawn again.
const nodes = new WeakMap(); // item -> node
function drawItem(item) {
  const n = drawItemNode(item);
  n.item = item; // a node whose item was replaced (edit, retry) is drawn again
  nodes.set(item, n);
  return n;
}

function drawItemNode(item) {
  if (item.type === "user") {
    const n = el("div", "user body-6");
    if (item.by === "schedule") {
      const by = el("button", "by caption-5 muted", "Sent by a schedule");
      by.type = "button";
      by.addEventListener("click", openPlan);
      n.append(by);
    }
    if (item.by === "watch") {
      // Shows the background process whose watch started this turn.
      const by = el("button", "by caption-5 muted", "Started by a watch");
      by.type = "button";
      by.title = `Show ${item.background}`;
      by.addEventListener("click", () => {
        const s = store.selected;
        const at = s.items.findLastIndex((x) => x.type === "tool" && x.kind === "background" && x.id === item.background);
        const row = reveal(s, at);
        row?.scrollIntoView({ block: "center", behavior: "smooth" });
        row?.querySelector(".open:not([hidden])")?.focus();
      });
      n.append(by);
    }
    if (item.by === "spill") n.append(el("span", "by caption-5 muted", "Sent by Spill"));
    if (item.by === "text") {
      const by = el("button", "by caption-5 muted", "Sent by text");
      by.type = "button";
      by.title = "Change or stop texts to this session";
      by.addEventListener("click", openTexting);
      n.append(by);
    }
    if (item.skill) {
      const skill = el("span", "by caption-5 muted", `Skill · ${item.skill.name}`);
      skill.title = item.skill.source ?? "";
      n.append(skill);
    }
    n.append(drawText(item.text));
    if (item.attachments?.length) n.append(drawChips(item.attachments, store.selected.folder));
    return n;
  }
  if (item.type === "assistant") {
    const n = el("div", "assistant body-6");
    n.append(glyph("bot"), drawText(item.text));
    return n;
  }
  if (item.type === "thinking") return drawThinking(item);
  if (item.type === "error") {
    const n = el("div", "error row body-6");
    n.append(glyph("alert"), el("span", "what", item.text), tryAgain());
    return n;
  }
  if (item.type === "stopped") {
    const n = el("div", "row caption-4 muted");
    n.append(glyph("square"), el("span", "what", "Stopped"));
    return n;
  }
  if (item.type === "approval") return drawDecision(item);
  if (item.type === "model-changed") {
    const n = el("div", "row caption-4 muted");
    n.append(glyph("brain"), el("span", "what", `${item.from} is no longer in the model server, so this session uses ${item.to}`));
    return n;
  }
  if (item.type === "todo-completed") {
    const row = el("div", "todo-completed row caption-4");
    row.append(glyph("check"), el("span", "", "Completed"), el("span", "todo-task", item.task));
    return row;
  }
  if (item.type === "tool" && item.kind === "todos") return drawChecklist(item);
  return drawStep(item);
}

function drawChecklist(item) {
  const n = el("div", "checklist");
  const header = el("button", "row caption-4");
  const body = el("div", "checklist-body");
  header.type = "button";
  header.setAttribute("aria-expanded", "false");
  body.id = `checklist-${item.id}`;
  header.setAttribute("aria-controls", body.id);
  header.append(glyph("checklist"), el("span", "", "To-do list"), el("span", "checklist-count"), glyph("chev"));
  body.hidden = true;
  header.addEventListener("click", () => keepPlace(header, () => {
    body.hidden = !body.hidden;
    header.setAttribute("aria-expanded", String(!body.hidden));
  }));
  n.append(header, body);
  return n;
}

function updateChecklist(n, item) {
  if (n.checklistDrawn && n.tasks === item.todos && n.output === item.output && n.note === item.note) return;
  n.checklistDrawn = true;
  n.tasks = item.todos;
  n.output = item.output;
  n.note = item.note;
  const { tasks, legacyOutput } = checklist(item);
  const [header, body] = n.children;
  const completed = tasks.filter(({ status }) => status === "completed").length;
  header.children[2].textContent = legacyOutput && item.note ? item.note : `${completed} of ${tasks.length} completed`;
  const list = el("ul", "checklist-tasks");
  list.setAttribute("role", "list");
  list.setAttribute("aria-label", "Tasks");
  for (const { task, status } of tasks) {
    const row = el("li", "row caption-4");
    row.dataset.status = status;
    row.append(glyph(status === "completed" ? "check" : status === "in_progress" ? "inProgress" : "pending"),
      el("span", "todo-task", task), el("span", "checklist-status", TODO_STATUS[status]));
    list.append(row);
  }
  body.replaceChildren(...(tasks.length ? [list] : []));
  if (legacyOutput) body.append(el("pre", "checklist-legacy caption-4", legacyOutput));
  else if (!tasks.length) body.append(el("p", "muted caption-4", "No to-dos"));
}

function tryAgain() {
  const b = el("button", "quiet button-sm again", "Try again");
  b.type = "button";
  b.hidden = true;
  b.addEventListener("click", () => retry(store.selected));
  return b;
}

// A message as Markdown, drawn again only when its words change.
function drawText(text) {
  const n = el("div", "text md rt-editor");
  setText(n, text);
  return n;
}

function setText(n, text) {
  if (n.md === text) return;
  n.md = text;
  n.replaceChildren(drawMarkdown(text, document, copyCode));
}

async function copyCode(text, button) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return notice("The code could not be copied.");
  }
  button.textContent = "Copied";
  setTimeout(() => (button.textContent = "Copy"), 1500);
}

// Links in messages open in the default browser, never in this window.
document.addEventListener("click", (e) => {
  const a = e.target.closest?.("a[href]");
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute("href");
  if (openable(href)) invoke("open_link", { url: href }).catch((err) => notice(String(err)));
});

// The model's thinking, folded away until opened: "Thought for 6 s".
function drawThinking(item) {
  const n = el("details", "thinking caption-4");
  const summary = el("summary", "row muted");
  summary.append(glyph("brain"), el("span", "what"), glyph("chev"));
  n.append(summary, el("div", "thought muted"));
  updateThinking(n, item, false);
  return n;
}

function updateThinking(n, item, live) {
  n.firstElementChild.children[1].textContent = thoughtWords(item, live);
  const thought = n.lastElementChild;
  if (thought.textContent !== item.text.trim()) thought.textContent = item.text.trim();
}

const ASK = { "mcp-setup": "Allow this MCP setup?", mcp: "Allow this MCP tool call?", read: "Allow reading outside the folder?", change: "Allow changing something outside the folder?", site: "Allow this site?", "browser-site": "Work on this site in Chrome?", "browser-step": "Allow this step in Chrome?", command: "Run this command?", background: "Run this in the background?", "auto-pause": "Continue after three Auto mode refusals?" };
const ANSWER = { allowed: "Allowed", always: "Always allowed", refused: "Refused", lapsed: "Not answered", answered: "" };

// An approval or a question in the timeline: one waiting line while it is docked on the composer,
// then one line saying what was chosen (S-25).
function drawDecision(item) {
  const n = el("div", "decision row caption-4");
  n.append(el("span", "mark"), el("span", "what"), el("code", "label"), el("span", "said muted"));
  updateDecision(n, item);
  return n;
}

function updateDecision(n, item) {
  const [mark, what, label, said] = n.children;
  const question = item.kind === "question";
  n.dataset.state = item.state;
  const icon = item.state === "open" ? (question ? "ask" : "shield") : item.state === "refused" ? "x" : item.state === "lapsed" ? "clock" : "check";
  if (mark.dataset.icon !== icon) mark.replaceChildren(glyph(icon)), (mark.dataset.icon = icon);
  if (item.state === "open") {
    what.textContent = question ? "Waiting for your answer below" : "Waiting for your OK below";
    label.hidden = said.hidden = true;
    return;
  }
  what.textContent = question ? item.label : item.kind === "auto-pause" ? (item.state === "allowed" ? "Continued after Auto mode refusals" : "Ended the turn after Auto mode refusals") : ANSWER[item.state];
  label.hidden = question || item.kind === "auto-pause";
  label.textContent = firstLine(item.label);
  said.hidden = !item.said;
  said.textContent = item.said ? (question ? item.said : `you wrote: ${item.said}`) : "";
}
const firstLine = (s = "") => s.split("\n", 1)[0];

// A tool step: its kind's icon, what it acted on, and its state on the right. One with output
// opens it below, bounded and selectable (S-25).
function drawStep(item) {
  const n = el("div", "step");
  const row = el("div", "row caption-4");
  // A file the agent read or changed opens in Quick Look; a page in your browser; a command is its text.
  let label = el("code", "what");
  if (item.link && /^https?:\/\//i.test(item.link)) {
    label = el("a", "what web-link");
    label.href = item.link;
    label.title = "Open in your browser";
  }
  if (item.kind === "read" || item.kind === "change") {
    label = el("button", "what file");
    label.type = "button";
    label.title = "Open in Quick Look";
    label.addEventListener("click", () => {
      const { folder } = store.selected;
      invoke("quick_look", { folder, path: n.item.label }).catch((e) => notice(`${n.item.label} could not be opened. ${e}`));
    });
  }
  // A background process or helper keeps running after its turn; Stop ends it (S-14).
  const stopper = el("button", "stopper quiet caption-4", "Stop");
  stopper.type = "button";
  stopper.hidden = true;
  stopper.addEventListener("click", () => {
    stopper.disabled = true;
    const stop = stopActivity(n.item.kind);
    Promise.resolve(stop(n.item.id)).catch((e) => {
      stopper.disabled = false;
      notice(`${n.item.label} could not be stopped. ${e?.message ?? e}`);
    });
  });
  const open = el("button", "open");
  open.type = "button";
  open.append(glyph("chev"));
  open.addEventListener("click", () => keepPlace(open, () => toggleOutput(n, open.getAttribute("aria-expanded") !== "true")));
  row.append(el("span", "mark"), label, el("span", "state"), tryAgain(), stopper, open);
  // The row's empty space opens it too; its own buttons and links keep their meaning.
  row.addEventListener("click", (e) => e.target.closest("button, a") || open.hidden || open.click());
  n.append(row);
  updateStep(n, item);
  return n;
}

function updateStep(n, item) {
  const row = n.firstElementChild;
  const [mark, label, state, , stopper, open] = row.children;
  n.dataset.state = item.state;
  n.dataset.kind = item.kind;
  const icon = KIND_ICON[item.kind] ?? "term";
  if (mark.dataset.icon !== icon) mark.replaceChildren(glyph(icon)), (mark.dataset.icon = icon);
  const [during, after] = VERB[item.kind] ?? ["Using", "Used"];
  mark.title = item.state === "running" ? during : after;
  // Listing the session folder itself comes as "." (or "./").
  label.textContent = /^\.\/?$/.test(item.label ?? "") ? "This folder" : item.label;
  const auto = item.auto === "allowed" ? "Auto" : item.auto === "refused" ? "Refused by auto mode" : "";
  const { code } = item.kind === "command" ? exitOf(item.output) : {};
  const note = item.note && item.note !== item.id ? item.note : "";
  state.textContent = [auto, note || (item.state === "failed" && item.kind !== "background" && !auto ? (code ? `Exit code ${code}` : "Did not finish") : "")].filter(Boolean).join(" · ");
  stopper.hidden = !(["background", "helper", "mcp"].includes(item.kind) && item.state === "running");
  if (stopper.hidden) stopper.disabled = false;
  const has = Boolean(item.output || item.diff);
  open.hidden = !has;
  if (!has) n.querySelector(":scope > .out")?.remove();
  if (!open.hasAttribute("aria-expanded")) open.setAttribute("aria-expanded", "false");
  const action = open.getAttribute("aria-expanded") === "true" ? "Hide" : "Show";
  open.setAttribute("aria-label", `${action} what ${item.label} gave back`);
  if (open.getAttribute("aria-expanded") === "true") fillOutput(n, item);
}

function toggleOutput(n, on) {
  const open = n.querySelector(":scope > .row > .open");
  open.setAttribute("aria-expanded", String(on));
  if (on) fillOutput(n, n.item);
  else n.querySelector(":scope > .out")?.remove();
  updateStep(n, n.item);
}

// What a step gave back, as its kind reads best: a command with how it ended, a change as a diff,
// a read file with its line numbers, a page with its title and address. Bounded, selectable,
// copied whole; streaming more keeps your scroll position and focus.
function fillOutput(n, item) {
  let out = n.querySelector(":scope > .out");
  const text = item.diff || item.output || "";
  if (out && out.said === text) return;
  if (!out) {
    out = el("div", "out");
    const head = el("div", "out-head caption-5 muted");
    const copy = el("button", "quiet caption-5", "Copy");
    copy.type = "button";
    copy.addEventListener("click", async () => {
      await navigator.clipboard.writeText(out.copyText).then(() => {
        copy.textContent = "Copied";
        setTimeout(() => (copy.textContent = "Copy"), 1500);
      }, () => notice("The output could not be copied."));
    });
    head.append(el("span", "how"), copy);
    const body = el("pre", "out-body");
    body.tabIndex = 0;
    body.setAttribute("aria-label", `What ${item.label} gave back`);
    out.append(head, body);
    n.append(out);
  }
  const body = out.lastElementChild;
  const stick = body.scrollHeight - body.scrollTop - body.clientHeight < 8;
  const top = body.scrollTop;
  out.said = text;
  const how = out.firstElementChild.firstElementChild;
  if (item.diff) {
    how.textContent = "Changes";
    out.copyText = item.diff;
    body.dataset.view = "diff";
    body.replaceChildren(...item.diff.split("\n").map((line) => el("span", line.startsWith("@@") ? "hunk" : line[0] === "+" ? "add" : line[0] === "-" ? "del" : "same", line.startsWith("@@") ? (/^@@ \d+$/.test(line) ? `Line ${line.slice(3)}` : line.slice(3)) : line.slice(1) || " ")));
  } else if (item.kind === "command" || (item.kind === "background" && item.output)) {
    const ended = exitOf(item.output);
    how.textContent = ended.how || (item.state === "running" ? "Running" : "");
    out.copyText = ended.rest;
    body.dataset.view = "command";
    body.textContent = ended.rest;
  } else if (item.kind === "read" && item.label && !/ output$/.test(item.label) && item.state === "done") {
    const from = item.from ?? 1;
    const lines = item.output.split("\n");
    how.textContent = lines.length === 1 ? `Line ${from}` : `Lines ${from} to ${from + lines.length - 1}`;
    out.copyText = item.output;
    body.dataset.view = "lines";
    body.style.setProperty("--from", from - 1);
    body.replaceChildren(...lines.map((line) => el("span", "line", line || " ")));
  } else if ((item.kind === "page" || item.kind === "browser") && item.link) {
    how.textContent = item.link;
    out.copyText = item.output;
    body.dataset.view = "page";
    body.textContent = item.output;
  } else {
    how.textContent = "";
    out.copyText = item.output;
    body.dataset.view = "text";
    body.textContent = item.output;
  }
  body.scrollTop = stick ? body.scrollHeight : top;
}

// Each visible agent message closes an activity group. Opening one leaves the others alone.
const opened = new Set(); // "session id/step key" of groups you opened
const groups = new Map(); // "session id/step key" -> group node, for the session shown
const TURN_STATUS = {
  thinking: ["Thinking", "ring"],
  working: ["Working", "ring"],
  waiting: ["", "ring"],
  done: ["Done", "check"],
  stopped: ["Stopped", "square"],
  failed: ["Failed", "alert"],
};

function drawGroup(s, entry) {
  const key = `${s.id}/${entry.group}`;
  let group = groups.get(key);
  if (!group) {
    group = el("div", "group");
    const row = el("button", "row caption-4");
    row.type = "button";
    row.append(el("span", "mark"), el("span", "what"), glyph("chev"));
    row.addEventListener("click", () => {
      keepPlace(row, () => {
        opened.has(key) ? opened.delete(key) : opened.add(key);
        drawChat({ keep: true });
      });
    });
    group.append(row, el("div", "steps"));
    groups.set(key, group);
  }
  const [row, steps] = group.children;
  const [mark, what] = row.children;
  const open = opened.has(key);
  const icon = entry.kind === "thinking" ? "brain" : KIND_ICON[entry.kind] ?? "layers";
  if (mark.dataset.icon !== icon) mark.replaceChildren(glyph(icon)), (mark.dataset.icon = icon);
  if (what.textContent !== entry.words) what.textContent = entry.words;
  row.setAttribute("aria-expanded", String(open));
  row.title = open ? "Hide this step's activity" : "Show this step's activity";
  steps.hidden = !open;
  place(steps, open ? entry.steps.map((k) => itemNode(s, k)) : []);
  return group;
}

function drawTurnStatus(box, state, starting) {
  if (!box.turnStatus) {
    const status = el("div", "turn-status row caption-4");
    status.setAttribute("role", "status");
    status.append(el("span", "mark"), el("span", "what"));
    box.turnStatus = status;
  }
  const status = box.turnStatus;
  const [label, icon] = TURN_STATUS[state];
  const [mark, what] = status.children;
  if (mark.dataset.icon !== icon) {
    mark.dataset.icon = icon;
    mark.replaceChildren(icon === "ring" ? el("span", "ring") : glyph(icon));
  }
  const words = state === "thinking" && starting ? starting : label;
  if (what.textContent !== words) what.textContent = words;
  status.dataset.state = state;
  status.hidden = state === "waiting";
  return status;
}

// Opening or closing something keeps the row you clicked where it is: what opens pushes down.
let transcriptTail = 0;
function reserveTranscriptTail(pixels) {
  if (transcriptTail === pixels) return;
  transcriptTail = pixels;
  $("items").style.paddingBottom = pixels ? `${pixels}px` : "";
}

$("scroll").addEventListener("scroll", ({ currentTarget: scroll }) => {
  const naturalBottom = scroll.scrollHeight - transcriptTail - scroll.clientHeight;
  if (transcriptTail && scroll.scrollTop <= naturalBottom - 1) reserveTranscriptTail(0);
});

function keepPlace(anchor, change) {
  const scroll = $("scroll");
  const before = anchor.getBoundingClientRect().top;
  change();
  reserveTranscriptTail(0);
  const after = anchor.getBoundingClientRect().top;
  const desired = scroll.scrollTop + after - before;
  // Closing content near the end can shrink the scroll range past the clicked row.
  reserveTranscriptTail(Math.max(0, Math.ceil(desired - (scroll.scrollHeight - scroll.clientHeight))));
  scroll.scrollTop = desired;
}

// Puts `want` into `box` in order, moving only what is out of place.
function place(box, want) {
  want.forEach((w, j) => box.children[j] !== w && box.insertBefore(w, box.children[j] ?? null));
  while (box.children.length > want.length) box.lastElementChild.remove();
}

// The node for item `k`, drawn once and brought up to date only when something it shows changed.
function itemNode(s, k) {
  const item = s.items[k];
  let n = nodes.get(item);
  if (!n || n.item !== item) n = drawItem(item);
  if (item.type === "tool" && item.kind === "todos") {
    updateChecklist(n, item);
    return n;
  }
  if ((item.type === "user" || item.type === "assistant") && !n.querySelector(":scope > .acts")) drawActs(n, item, k, s);
  const sig = `${item.state}|${item.note}|${item.said}|${item.text?.length}|${item.diff?.length}|${item.ms}|${item.label}`;
  if (n.sig !== sig || n.output !== item.output) {
    n.sig = sig;
    n.output = item.output;
    if (item.type === "tool") updateStep(n, item);
    else if (item.type === "approval") updateDecision(n, item);
    else if (item.type === "assistant") setText(n.querySelector(".text"), item.text);
  }
  return n;
}

// The node showing item `k`, opening its group first if it was folded away.
function reveal(s, k) {
  if (k < 0) return null;
  for (const ex of layout(s.items, { busy: store.active(s.id) })) for (const e of ex.entries) if (e.steps?.includes(k)) opened.add(`${s.id}/${e.group}`);
  drawChat();
  return nodes.get(s.items[k]) ?? null;
}

// Chat: one block per exchange, 32 apart; inside, rows and replies 12 apart (S-25).
let shown = null;
function drawChat({ keep = false } = {}) {
  const s = store.selected;
  const scroll = $("scroll");
  const fresh = shown !== s;
  const atEnd = fresh || (!keep && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 48);
  if (fresh) {
    reserveTranscriptTail(0);
    $("items").replaceChildren();
    groups.clear();
    editor.setMarkdown(s.draft);
    recalled = null;
    closePicker();
    endRename();
    shown = s;
  }
  $("title").textContent = s.title;
  $("mute").textContent = s.muted ? "Unmute" : "Mute";
  drawTextItem(s);
  $("mute").title = s.muted ? "Notify me when this session finishes or needs me" : "Stop notifications for this session";
  $("folder").textContent = folderName(s.folder);
  $("folder").title = `Show ${s.folder} in Finder`;
  $("folder").disabled = s.missing;
  $("start").hidden = true;
  $("missing").hidden = !s.missing;
  $("missing").textContent = `The folder ${s.folder} was not found. You can read this session, but not continue it until the folder is back.`;
  $("start").textContent = `This session works in ${s.folder}. Send a message to begin.`;
  const busy = store.active(s.id);
  const last = s.items.length - 1;
  const exchanges = layout(s.items, { busy });
  const loadingModel = store.loadingModel(s.id);
  const starting = host.state.starting ? host.state.reason || "Starting the model" : loadingModel ? `Loading ${loadingModel}…` : "";
  const host_ = $("items");
  exchanges.forEach((ex, e) => {
    let box = host_.children[e];
    if (!box || box.at !== ex.at || box.first !== s.items[ex.at]) {
      const made = el("div", "exchange");
      made.at = ex.at;
      made.first = s.items[ex.at];
      box ? box.replaceWith(made) : host_.append(made);
      box = made;
    }
    place(box, ex.entries.map((entry) => {
      if (entry.group !== undefined) return drawGroup(s, entry);
      if (entry.status) return drawTurnStatus(box, entry.status, starting);
      return itemNode(s, entry.item);
    }));
  });
  while (host_.children.length > exchanges.length) host_.lastElementChild.remove();
  // What only the end of the transcript shows: live thinking, Try again, and Retry and Edit.
  const tail = exchanges.at(-1)?.at ?? 0;
  for (let k = tail; k <= last; k++) {
    const item = s.items[k];
    const n = nodes.get(item);
    if (!n) continue;
    if (item.type === "thinking") updateThinking(n, item, false);
    const again = n.querySelector(":scope > .again, :scope > .row > .again");
    if (again) again.hidden = busy || s.missing || k !== last || (item.type === "tool" && item.state !== "failed");
  }
  for (let k = Math.max(0, exchanges.at(-2)?.at ?? 0); k <= last; k++) {
    const item = s.items[k];
    const n = nodes.get(item);
    if (n && (item.type === "user" || item.type === "assistant")) drawActs(n, item, k, s);
  }
  // One indicator at a time (S-19): a running tool shows its own state, text shows itself, an open
  // approval waits for you, and live thinking carries the ring on its own line.
  // The status row of the turn is that indicator now (S-26): this line only shows outside a turn.
  showWorking(!busy && waitingOn(s.items, busy), starting || "Thinking");
  drawActivity(s);
  drawDock(s); // before keeping the end in view: the dock takes room from the transcript
  if (atEnd) scroll.scrollTop = scroll.scrollHeight;
  drawComposer();
}

// S-25: an open approval or question floats on the composer, where your hands are. The keys:
// Enter allows (or picks the marked option), Escape refuses, 1 to 9 pick; typing a message instead
// answers the question, or refuses the approval and tells the agent what you wrote.
const openDecision = (s) => (s ? s.items.findLast((i) => i.type === "approval" && i.state === "open") : null);
let docked = null; // the item shown in the dock
let marked = 0; // the option Enter picks
function drawDock(s) {
  const d = openDecision(s);
  const dock = $("dock");
  editor.element.dataset.placeholder = !d ? "Message this session" : d.kind === "question" ? "Other: type your own answer" : "Or tell it something else";
  dock.hidden = !d;
  if (!d) return void (docked = null);
  if (docked !== d) {
    docked = d;
    marked = 0;
    const panel = el("div", "panel");
    const title = el("div", "title");
    title.append(glyph(d.kind === "question" ? "ask" : "shield"), el("span", "body-5", d.kind === "question" ? d.label : (ASK[d.kind] ?? "Allow this?")));
    panel.append(title);
    if (d.kind === "question") {
      const list = el("div", "options");
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-label", d.label);
      (d.options ?? []).forEach((o, j) => {
        const b = el("button", "option body-6");
        b.type = "button";
        b.setAttribute("role", "option");
        b.append(el("kbd", "mono caption-4", String(j + 1)), el("span", "", o));
        b.addEventListener("click", () => decide(s, d, o));
        list.append(b);
      });
      panel.append(list);
    } else {
      if (d.kind !== "auto-pause") panel.append(el("code", "code caption-4", d.label));
      const why = [d.kind === "auto-pause" ? d.label : d.reason, d.helper && `For the helper: ${d.helper}`].filter(Boolean).join(" ");
      if (why) panel.append(el("p", "why caption-4 muted", why));
      if (d.always) panel.append(el("p", "why caption-4 muted", d.always));
      if (d.preview) panel.append(el("pre", "code caption-4 mcp-preview", d.preview));
      const choices = el("div", "choices");
      const choose = (cls, label, key, value) => {
        const b = el("button", `${cls} button-sm`);
        b.type = "button";
        b.append(label, el("kbd", "mono caption-5", key));
        b.addEventListener("click", () => decide(s, d, value));
        return b;
      };
      const paused = d.kind === "auto-pause";
      choices.append(choose("send", paused ? "Continue" : "Allow", "↵", true), ...(d.always ? [choose("quiet", "Always allow", "⌘↵", { always: true })] : []), choose("quiet", paused ? "End turn" : "Refuse", "esc", false));
      panel.append(choices);
    }
    const typed = el("button", "quiet button-sm answer-draft", d.kind === "question" ? "Answer with draft" : "Refuse with draft");
    typed.type = "button";
    typed.addEventListener("click", () => {
      const said = s.draft.trim();
      if (!said || s.queueEdit) return;
      editor.setMarkdown("");
      store.setDraft(s.id, "");
      decide(s, d, said);
    });
    panel.append(typed);
    dock.replaceChildren(panel);
  }
  dock.querySelector(".answer-draft").hidden = !s.draft.trim() || Boolean(s.queueEdit);
  dock.querySelectorAll(".option").forEach((b, j) => b.setAttribute("aria-selected", String(j === marked)));
}

function decide(s, d, value) {
  store.answer(s.id, d.id, value);
  editor.focus("end");
}

// S-20: the Activity panel. Background processes and helpers of the session shown, by state; one
// selected shows its output below the list, with Copy and Show in chat. Stop uses the same path as
// the row in the timeline.
const stopActivity = (kind) => kind === "helper" ? host.stopHelper : kind === "mcp" ? host.stopMcp : host.stopBackground;
let panelOpen = false;
const picked = new Map(); // session id -> id of the item selected in the panel
function drawActivity(s) {
  const { running, queued, finished } = activity(s.items);
  const live = running.length + queued.length;
  const button = $("activity");
  button.hidden = live + finished.length === 0;
  button.dataset.live = String(live > 0);
  button.lastElementChild.textContent = live ? `${live} running` : "Activity";
  button.title = panelOpen ? "Close Activity" : "Background processes and helpers in this session";
  if (button.hidden) panelOpen = false;
  button.setAttribute("aria-expanded", String(panelOpen));
  $("panel").hidden = !panelOpen;
  $("shell").dataset.panel = String(panelOpen);
  if (!panelOpen) return;
  const list = $("act-list");
  const want = [];
  const section = (words, ks) => {
    if (!ks.length) return;
    want.push(actHeading(`${words} · ${ks.length}`));
    for (const k of ks) want.push(actRow(s, k));
  };
  section("Running", running);
  section("Waiting", queued);
  section("Finished", finished);
  place(list, want);
  const chosen = s.items.find((i) => i.type === "tool" && i.id === picked.get(s.id) && ["background", "helper", "mcp"].includes(i.kind));
  list.querySelectorAll(".act-row").forEach((r) => r.setAttribute("aria-selected", String(r.item === chosen)));
  drawActDetail(s, chosen);
}

const headings = new Map(); // words -> node
function actHeading(words) {
  if (!headings.has(words)) headings.set(words, el("h3", "act-heading caption-4 muted", words));
  return headings.get(words);
}

const actRows = new WeakMap(); // item -> row in the panel
function actRow(s, k) {
  const item = s.items[k];
  let n = actRows.get(item);
  if (!n) {
    n = el("div", "act-row");
    n.item = item;
    const pick = el("button", "act-pick");
    pick.type = "button";
    pick.append(el("span", "mark"), el("span", "act-words"));
    pick.lastElementChild.append(el("span", "act-label body-6"), el("span", "act-line caption-4 muted"));
    pick.addEventListener("click", () => {
      picked.set(s.id, item.id);
      drawChat();
    });
    const stop = el("button", "stopper quiet caption-4", "Stop");
    stop.type = "button";
    stop.addEventListener("click", () => {
      stop.disabled = true;
      const end = stopActivity(item.kind);
      Promise.resolve(end(item.id)).catch((e) => {
        stop.disabled = false;
        notice(`${item.label} could not be stopped. ${e?.message ?? e}`);
      });
    });
    n.append(pick, el("span", "ring"), stop);
    actRows.set(item, n);
  }
  const [pick, ring, stop] = n.children;
  const mark = pick.firstElementChild;
  const icon = item.kind === "helper" ? "users" : "term";
  if (mark.dataset.icon !== icon) mark.replaceChildren(glyph(icon)), (mark.dataset.icon = icon);
  const [label, line] = pick.lastElementChild.children;
  label.textContent = item.label;
  line.textContent = activityLine(item, turnOf(s.items, k));
  const going = item.state === "running";
  ring.hidden = stop.hidden = !going;
  if (!going) stop.disabled = false;
  stop.setAttribute("aria-label", `Stop ${item.label}`);
  return n;
}

function drawActDetail(s, item) {
  const box = $("act-detail");
  box.hidden = !item;
  if (!item) return;
  $("act-title").textContent = item.label;
  const out = $("act-out");
  const text = item.output || (item.state === "running" ? "Nothing yet." : "It gave nothing back.");
  if (out.said === text && out.item === item) return;
  // Streaming more keeps your place: at the end it follows, scrolled up it stays (S-20).
  const stick = out.item !== item || out.scrollHeight - out.scrollTop - out.clientHeight < 8;
  const top = out.scrollTop;
  out.item = item;
  out.said = text;
  out.textContent = text;
  out.scrollTop = stick ? out.scrollHeight : top;
}

$("activity").addEventListener("click", () => {
  panelOpen = !panelOpen;
  drawChat();
  if (panelOpen) $("act-list").querySelector(".act-pick")?.focus();
});
$("panel-close").addEventListener("click", () => {
  panelOpen = false;
  drawChat();
  $("activity").focus();
});
$("panel").addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  e.stopPropagation();
  $("panel-close").click();
});
$("act-copy").addEventListener("click", async () => {
  const item = $("act-out").item;
  await navigator.clipboard.writeText(item?.output ?? "").then(() => {
    $("act-copy").textContent = "Copied";
    setTimeout(() => ($("act-copy").textContent = "Copy"), 1500);
  }, () => notice("The output could not be copied."));
});
$("act-show").addEventListener("click", () => {
  const s = store.selected;
  const k = s.items.indexOf($("act-out").item);
  const row = reveal(s, k);
  if (!row) return;
  row.scrollIntoView({ block: "center", behavior: "smooth" });
  row.dataset.found = "true";
  setTimeout(() => delete row.dataset.found, 2000);
  row.querySelector(".open:not([hidden]), .row button:not([hidden]):not(:disabled), .row a")?.focus({ preventScroll: true });
});

// Keys for the dock, while the composer is empty; returns whether the key was used.
function dockKey(e) {
  const s = store.selected;
  const d = openDecision(s);
  const always = d?.always && e.key === "Enter" && e.metaKey; // ⌘↵, only where the dialog offers it
  if (!d || e.shiftKey || (e.metaKey && !always) || e.ctrlKey || e.altKey || e.isComposing || editor.getMarkdown().trim()) return false;
  const use = (f) => (e.preventDefault(), e.stopPropagation(), f(), true);
  const options = d.options ?? [];
  if (d.kind === "question") {
    const n = Number(e.key);
    if (Number.isInteger(n) && n >= 1 && n <= options.length) return use(() => decide(s, d, options[n - 1]));
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && options.length) return use(() => ((marked = (marked + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length), drawDock(s)));
    if (e.key === "Enter" && options.length) return use(() => decide(s, d, options[marked]));
    return false;
  }
  if (always) return use(() => decide(s, d, { always: true }));
  if (e.key === "Enter") return use(() => decide(s, d, true));
  if (e.key === "Escape") return use(() => decide(s, d, false));
  return false;
}

// The ring under the messages, shown only once a wait has lasted --ring-after (400 ms), so quick
// steps never flash it, and gone the moment anything arrives.
let workingSince = null;
let workingTimer;
function showWorking(on, words) {
  const n = $("working");
  if (!on) {
    workingSince = null;
    clearTimeout(workingTimer);
    n.hidden = true;
    return;
  }
  n.lastElementChild.textContent = words;
  if (workingSince === null) {
    workingSince = Date.now();
    workingTimer = setTimeout(() => workingSince !== null && (n.hidden = false), RING_AFTER);
  }
  n.hidden = !ringShown(workingSince, Date.now());
}

// The model can take a message: ready, or still starting, in which case the turn waits for it.
const usable = () => host.state.ok || host.state.starting === true;
// The model that answers this session's next turn (S-30).
const modelFor = (s) => host.state.models?.find((m) => m.id === s?.model?.id) ?? host.state.model;

// S-28: the context fill ring beside the model name. The numbers are the engine's own count of
// this session's size over the window it used, and the state comes from fill.js, which reads the
// same two thresholds the compaction uses. A session with no turn yet, or no window known, shows
// no ring.
const CIRCLE = 2 * Math.PI * 6; // the ring is drawn on a 14 grid at radius 6
function drawFill(s) {
  const ring = $("fill");
  const shown = fillWords(s.fill?.size, s.fill?.limit);
  ring.hidden = !shown;
  if (!shown) {
    delete ring.dataset.state;
    ring.removeAttribute("title");
    ring.removeAttribute("aria-label");
    ring.lastElementChild.textContent = "";
    ring.firstElementChild.querySelector(".arc").style.strokeDasharray = "";
    return;
  }
  ring.dataset.state = shown.state;
  ring.firstElementChild.querySelector(".arc").style.strokeDasharray = `${(shown.share * CIRCLE).toFixed(2)} ${CIRCLE.toFixed(2)}`;
  ring.lastElementChild.textContent = shown.words;
  // The same words for a sighted reader on hover and for a screen reader, with the state added.
  ring.title = shown.title;
  ring.setAttribute("aria-label", shown.title);
}

function drawComposer() {
  const s = store.selected;
  const running = store.active(s.id);
  const { ok, reason, engine } = host.state;
  const model = modelFor(s);
  $("web").hidden = !model?.web;
  $("web").setAttribute("aria-checked", String(s.web !== false));
  $("web").textContent = s.web === false ? "Turn web access on" : "Turn web access off";
  // Browser use (S-34): on or off for this session, or the one step that is missing.
  $("browser").hidden = !model?.web || !chrome;
  const ready = chrome?.loaded === true;
  $("browser").setAttribute("role", ready ? "menuitemcheckbox" : "menuitem");
  if (ready) $("browser").setAttribute("aria-checked", String(s.browser !== false));
  else $("browser").removeAttribute("aria-checked");
  $("browser").textContent = !ready ? "Connect Chrome" : s.browser === false ? "Turn browser on" : "Turn browser off";
  // Auto mode chip: one click turns it on or off for this session (S-19).
  $("auto").hidden = !model?.auto;
  $("auto").setAttribute("aria-pressed", String(s.auto === true));
  $("auto").lastElementChild.textContent = s.auto ? "Auto" : "Ask first";
  $("auto").title = s.auto ? "Auto mode: safe commands run without asking. Click to ask before every command." : "Every command asks first. Click for Auto mode.";
  $("engine-problem").hidden = ok || (host.state.starting === true && running); // the ring says it while a turn waits
  $("engine-problem").firstElementChild.textContent = reason ?? "";
  $("engine-problem").dataset.starting = String(host.state.starting === true);
  $("retry").hidden = host.state.starting === true; // it is already on its way
  const models = host.state.models ?? [];
  $("using").hidden = !ok || models.length < 2; // a choice of one is no choice
  if (!$("using").hidden && $("using").dataset.models !== models.map((m) => m.id).join()) {
    $("using").dataset.models = models.map((m) => m.id).join();
    $("using").replaceChildren(...models.map((m) => new Option(m.name, m.id)));
  }
  if (ok) $("using").value = model.id;
  const settingsModel = $("settings-model-pick");
  const forNew = host.state.model;
  const modelKey = models.map(({ id }) => id).join();
  if (settingsModel.dataset.models !== modelKey) {
    settingsModel.dataset.models = modelKey;
    settingsModel.replaceChildren(...models.map(({ name, id }) => new Option(name, id)));
  }
  settingsModel.disabled = !forNew;
  settingsModel.value = forNew?.id ?? "";
  $("settings-auto-pick").textContent = s.auto ? "Turn Auto mode off" : "Turn Auto mode on";
  $("using").previousElementSibling.textContent = $("using").selectedOptions[0]?.text ?? "";
  drawFill(s);
  $("effort").hidden = !model?.effort;
  $("effort").value = s.effort;
  $("effort").previousElementSibling.textContent = $("effort").selectedOptions[0]?.text ?? "";
  const availableSkills = skillUI.enabled;
  const skill = s.draftSkill;
  const select = $("skill-select");
  const options = [["No skill", ""], ...availableSkills.map(({ name }) => [name, name])];
  if (skill && !availableSkills.some(({ name }) => name === skill.name)) options.push([`${skill.name} (unavailable)`, skill.name]);
  const key = JSON.stringify(options);
  if (select.dataset.options !== key) {
    select.dataset.options = key;
    select.replaceChildren(...options.map(([label, value]) => new Option(label, value)));
  }
  select.value = skill?.name ?? "";
  $("skill-select-wrap").hidden = !availableSkills.length && !skill;
  $("skill-select-wrap").title = skill?.source || "Skill for this message";
  select.previousElementSibling.textContent = skill?.name ?? "Skill";
  const queuing = shouldQueue(s);
  $("send").setAttribute("aria-label", queuing ? "Queue message" : "Send");
  $("send").title = queuing ? "Queue message (Enter)" : "Send (Enter)";
  $("send").disabled = !(s.draft.trim() || s.attachments.length) || s.missing || (!queuing && !usable());
  drawQueue(s);
  const typed = $("dock").querySelector(".answer-draft");
  if (typed) typed.hidden = !s.draft.trim() || Boolean(s.queueEdit);
  $("attach").disabled = s.missing;
  const files = s.attachments.map((a) => a.path).join("\n");
  if ($("chips").dataset.files !== files || $("chips").dataset.session !== s.id) {
    $("chips").dataset.files = files;
    $("chips").dataset.session = s.id;
    $("chips").replaceChildren(...drawChips(s.attachments, s.folder, (a) => removeAttachment(s, a)).children);
    $("chips").hidden = !s.attachments.length;
  }
  editor.element.contentEditable = String(!s.missing);
  $("stop").hidden = !store.active(s.id);
}

function draw() {
  const any = store.sessions.length > 0;
  $("shell").hidden = !any;
  $("empty").hidden = any;
  drawSidebar();
  if (!any) return;
  drawChat();
}

// S-8: notify when a session finishes, fails or needs you while you are not looking at it.
const focused = () => document.hasFocus() && document.visibilityState === "visible";
const statuses = new Map(); // session id -> status when last seen here
store.subscribe((id) => {
  const s = store.sessions.find((x) => x.id === id);
  if (!s) return void statuses.delete(id);
  const before = statuses.get(id);
  statuses.set(id, s.status);
  if (before === undefined) return; // just loaded
  const what = attention(before, s);
  if (!what || watching(focused(), store.selected?.id, id)) return;
  store.setUnread(id, true);
  if (!s.muted) invoke("notify", { session: id, ...what, approval: what.approval ?? null }).catch(() => {});
});

// Seeing a session clears its unread mark and its notifications.
function seen() {
  const s = store.selected;
  if (!s || !s.unread || !focused()) return;
  store.setUnread(s.id, false);
  const ids = [s.id, ...s.items.filter((i) => i.type === "approval").map((i) => `${s.id}\n${i.id}`)];
  invoke("clear_notifications", { ids }).catch(() => {});
}
let badged = -1;
function drawBadge() {
  const n = badge(store.sessions);
  if (n === badged) return;
  badged = n;
  window.__TAURI__.window.getCurrentWindow().setBadgeCount(n || undefined).catch(() => {});
}
// S-8: when macOS has Lane48's notifications turned off, say so once, with the one place to turn
// them on. Read again whenever you come back, since that is when the setting may have changed.
let notes = "on";
async function readNotes() {
  notes = await invoke("notification_state").catch(() => "on");
  drawNotes();
}
function drawNotes() {
  $("notes-off").hidden = notes !== "off" || !store.sessions.some((s) => !s.muted);
}
$("notes-on").addEventListener("click", () => invoke("open_notification_settings").catch((e) => notice(String(e))));
store.subscribe(drawNotes);
readNotes();
addEventListener("focus", readNotes);
addEventListener("focus", seen);
document.addEventListener("visibilitychange", seen);

// A notification was clicked: open its session, or answer its approval without opening anything.
window.__TAURI__.event.listen("notification", ({ payload: { session, approval, action } }) => {
  if (action === "open") {
    store.select(session);
    return setTimeout(seen, 0);
  }
  store.answer(session, approval, action === "allow");
});

// Many events can land in one frame; draw once for all of them.
let queued = false;
store.subscribe(() => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    draw();
    seen();
    drawBadge();
  });
});

let noticeTimer;
function notice(message) {
  $("notice").textContent = message;
  $("notice").hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ($("notice").hidden = true), 6000);
}

let choosing = false;
async function newSession() {
  if (choosing) return;
  choosing = true;
  try {
    const folder = await window.__TAURI__.dialog.open({ directory: true, multiple: false, title: "Choose a folder for this session" });
    if (!folder) return;
    store.create(folder);
    draw();
    editor.focus("end");
  } catch (e) {
    notice(`The folder could not be opened. ${e?.message ?? e}`);
  } finally {
    choosing = false;
  }
}

const shouldQueue = (s) => store.busy(s.id) || Boolean(s.queueEdit) || (!s.queueHold && s.queue.length > 0);

function syncQueueEditor(s) {
  if (store.selected !== s) return;
  editor.setMarkdown(s.draft);
  editor.focus("end");
  closePicker();
  drawComposer();
}

const queueReasons = {
  stopped: "Queue paused after stopping.",
  failed: "Queue paused after an error.",
  waiting: "Queue paused while the session needs you.",
  interrupted: "Queue paused after Lane48 closed.",
  storage: "Queue paused because the next message could not be saved.",
};

function drawQueue(s) {
  const list = $("queue-list");
  const key = JSON.stringify([s.id, Boolean(s.queueEdit), s.queue.map(({ id }) => id)]);
  if (list.dataset.rows !== key) {
    list.dataset.rows = key;
    list.replaceChildren(...s.queue.map((entry) => {
      const row = el("li", "row caption-4");
      const summary = entry.text.replace(/\s+/g, " ") || entry.attachments.map(({ name }) => name).join(", ");
      const label = el("span", "what", summary);
      label.title = summary;
      row.append(glyph("clock"), label);
      if (entry.attachments.length && entry.text) {
        const count = el("span", "queue-attachment-count", String(entry.attachments.length));
        count.title = entry.attachments.map(({ name }) => name).join(", ");
        row.append(count);
      }
      const now = el("button", "quiet queue-action queue-now");
      now.type = "button";
      now.title = "Send now";
      now.setAttribute("aria-label", `Send now: ${summary}`);
      now.append(glyph("up"));
      now.addEventListener("click", () => store.sendNow(s.id, entry.id));
      const edit = el("button", "quiet queue-action");
      edit.type = "button";
      edit.title = "Edit";
      edit.setAttribute("aria-label", `Edit queued message: ${summary}`);
      edit.append(glyph("pencil"));
      edit.disabled = Boolean(s.queueEdit);
      edit.addEventListener("click", () => { if (store.editQueued(s.id, entry.id)) syncQueueEditor(s); });
      const remove = el("button", "quiet queue-action");
      remove.type = "button";
      remove.title = "Remove";
      remove.setAttribute("aria-label", `Remove queued message: ${summary}`);
      remove.append(glyph("x"));
      remove.addEventListener("click", () => store.removeQueued(s.id, entry.id));
      row.append(now, edit, remove);
      return row;
    }));
  }
  for (const now of list.querySelectorAll(".queue-now")) now.disabled = Boolean(s.queueEdit) || !host.state.ok || s.missing;
  list.hidden = !s.queue.length;
  const paused = s.queueHold && s.queue.length > 0;
  $("queue-strip").hidden = !s.queue.length && !s.queueEdit;
  $("queue-state").hidden = !paused && !s.queueEdit;
  $("queue-reason").textContent = s.queueEdit ? "Editing a queued message" : queueReasons[s.queueHold] ?? "";
  $("queue-cancel-edit").hidden = !s.queueEdit;
  $("queue-resume").hidden = !paused || Boolean(s.queueEdit);
  $("queue-resume").disabled = store.busy(s.id) || !host.state.ok || s.missing;
}

$("queue-resume").addEventListener("click", () => store.resumeQueue(store.selected.id));
$("queue-cancel-edit").addEventListener("click", () => {
  const s = store.selected;
  if (store.cancelQueueEdit(s.id)) syncQueueEditor(s);
});

async function send() {
  const s = store.selected;
  if (!s || (!s.draft.trim() && !s.attachments.length)) return;
  if (!shouldQueue(s) && !usable()) return;
  const problem = cannotSend(s.attachments, modelFor(s));
  if (problem) return notice(problem);
  await store.checkFolder(s.id);
  if (store.selected !== s || s.missing) return;
  closePicker();
  if (shouldQueue(s)) {
    if (store.queueDraft(s.id, s.draft)) syncQueueEditor(s);
    return;
  }
  if (editing?.session === s.id) return finishEdit(s);
  store.send(s.id, s.draft);
  if (!s.draft) editor.setMarkdown("");
  recalled = null;
}

function startRename() {
  $("name").value = store.selected.title;
  $("title").hidden = true;
  $("name").hidden = false;
  $("name").focus();
  $("name").select();
}
function saveName() {
  if ($("name").hidden) return; // already finished with Enter or Escape
  const name = $("name").value;
  endRename();
  store.rename(shown.id, name); // a blank name keeps the old one
}
function endRename() {
  $("name").hidden = true;
  $("title").hidden = false;
}

function confirmDelete() {
  const s = store.selected;
  const box = $("confirm");
  $("ask").textContent = `Delete "${s.title}"?`;
  box.returnValue = "";
  box.onclose = () => {
    if (box.returnValue !== "delete") return;
    Promise.resolve(host.sessionGone(s.id)).catch(() => {}); // its background processes stop (S-14)
    store.remove(s.id);
    syncTexting(); // frees its code
  };
  box.showModal();
}

$("new").addEventListener("click", newSession);
$("first").addEventListener("click", newSession);
// The session menu: from the ⋯ button in the header, or a right click on a session.
function openMenu(at, from) {
  const menu = $("menu");
  menu.hidden = false;
  const r = at instanceof Element ? at.getBoundingClientRect() : null;
  const x = r ? r.right - menu.offsetWidth : at.x;
  const y = r ? r.bottom + 4 : at.y;
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8))}px`;
  menu.returnTo = from;
  $("more").setAttribute("aria-expanded", "true");
  [...menu.children].find((b) => !b.hidden)?.focus();
}
function closeMenu(refocus = true) {
  if ($("menu").hidden) return;
  $("menu").hidden = true;
  $("more").setAttribute("aria-expanded", "false");
  if (refocus) $("menu").returnTo?.focus();
}
$("more").addEventListener("click", () => ($("menu").hidden ? openMenu($("more"), $("more")) : closeMenu()));
$("menu").addEventListener("click", (e) => e.target.closest("button") && closeMenu(false));
$("menu").addEventListener("keydown", (e) => {
  const items = [...$("menu").children].filter((b) => !b.hidden);
  const i = items.indexOf(document.activeElement);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
  } else if (e.key === "Home" || e.key === "End") {
    e.preventDefault();
    items.at(e.key === "Home" ? 0 : -1).focus();
  } else if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeMenu();
  } else if (e.key === "Tab") closeMenu(false);
});
document.addEventListener("pointerdown", (e) => !e.target.closest("#menu, #more") && closeMenu(false));
$("folder").addEventListener("click", () => invoke("reveal", { folder: store.selected.folder }).catch((e) => notice(String(e))));
$("using").addEventListener("change", () => {
  const model = host.state.models?.find((m) => m.id === $("using").value);
  if (model && store.selected) store.setModel(store.selected.id, { id: model.id, label: model.label ?? model.name });
});
$("effort").addEventListener("change", () => store.setEffort(store.selected.id, $("effort").value));

$("rename").addEventListener("click", startRename);
$("plan-open").addEventListener("click", openPlan);
$("mute").addEventListener("click", () => store.setMuted(store.selected.id, !store.selected.muted));
$("browser").addEventListener("click", () => {
  if (chrome.loaded) return store.setBrowser(store.selected.id, store.selected.browser === false);
  $("chrome-note").hidden = true;
  $("chrome").showModal();
});
$("chrome-folder").addEventListener("click", () => invoke("reveal", { folder: chrome.dir }).catch((e) => {
  $("chrome-note").textContent = `The folder could not be shown. ${e}`;
  $("chrome-note").hidden = false;
}));
$("web").addEventListener("click", () => store.setWeb(store.selected.id, store.selected.web === false));
$("auto").addEventListener("click", () => store.setAuto(store.selected.id, !store.selected.auto));
$("name").addEventListener("keydown", (e) => {
  if (e.isComposing) return;
  if (e.key === "Enter") saveName();
  if (e.key === "Escape") endRename();
});
$("name").addEventListener("blur", saveName);
$("retry").addEventListener("click", () => host.check());
$("delete").addEventListener("click", confirmDelete);
$("stop").addEventListener("click", () => {
  store.stop(store.selected.id);
  editor.focus();
});
$("skill-select").addEventListener("change", (event) => {
  const name = event.target.value;
  const entry = skillUI.enabled.find((option) => option.name === name);
  if (!name || entry) store.setSkill(store.selected.id, entry ? { name: entry.name, source: entry.source } : null);
});
$("composer").addEventListener("submit", (e) => {
  e.preventDefault();
  send();
});
addEventListener("keydown", (e) => {
  // The dock's keys also work with nothing focused, or the transcript (S-25).
  if (store.selected && !e.defaultPrevented && (e.target === document.body || e.target === $("scroll")) && dockKey(e)) return;
  if (e.metaKey && !e.shiftKey && !e.altKey && (e.key.toLowerCase() === "k" || e.key.toLowerCase() === "f") && store.selected) {
    e.preventDefault();
    e.stopPropagation();
    return openFind(e.key.toLowerCase() === "f" ? store.selected.id : null);
  }
  if (e.metaKey && !e.shiftKey && e.key.toLowerCase() === "n") {
    e.preventDefault();
    newSession();
  }
});

// The composer: RichText.md, so messages are written and sent as Markdown (S-5).
const editor = createEditor({
  parent: $("text"),
  placeholder: "Message this session",
  label: "Message",
  onChange(markdown) {
    if (!store.selected) return;
    if (recalled !== null && markdown !== recalled) recalled = null;
    store.setDraft(store.selected.id, markdown);
    drawComposer();
    updatePicker();
  },
  onSubmit: () => send(),
  onFiles: (files) => attachFiles(files),
});
editor.element.addEventListener("keyup", (e) => !e.key.startsWith("Arrow") || updatePicker());
editor.element.addEventListener("click", updatePicker);
editor.element.addEventListener("blur", () => setTimeout(() => document.activeElement === editor.element || closePicker(), 0));

// The Up arrow in an empty composer brings back the last message; Down puts the empty draft back.
let recalled = null;
const lineTypeAtCaret = () => editor.element.querySelectorAll(".rt-line")[editor.getCaret()?.line ?? -1]?.dataset.type ?? "p";

$("text").addEventListener("keydown", (e) => {
  if (picker && pickerKey(e)) return;
  if (dockKey(e)) return;
  const plain = !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing;
  if (plain && e.key === "ArrowUp" && !editor.getMarkdown()) {
    const last = sentMessages(store.selected.items).at(-1);
    if (!last) return;
    e.preventDefault();
    e.stopPropagation();
    editor.setMarkdown(last);
    store.setDraft(store.selected.id, last);
    recalled = last;
    editor.focus("end");
    return drawComposer();
  }
  if (plain && e.key === "ArrowDown" && recalled !== null && editor.getMarkdown() === recalled) {
    e.preventDefault();
    e.stopPropagation();
    editor.setMarkdown("");
    store.setDraft(store.selected.id, "");
    recalled = null;
    return drawComposer();
  }
  const menuOpen = editor.element.getAttribute("aria-expanded") === "true"; // RichText.md's emoji list
  if (enterAction({ ...pick(e), lineType: lineTypeAtCaret(), menuOpen }) === "send") {
    e.preventDefault();
    e.stopPropagation();
    send();
  }
}, true);
const pick = ({ key, shiftKey, metaKey, ctrlKey, altKey, isComposing }) => ({ key, shiftKey, metaKey, ctrlKey, altKey, isComposing });

// One list above the composer: files for `@`, commands for `/`. It shows only while one is typed.
let picker = null; // { kind, items, active, at?, node?, end? }
const fileCache = new Map(); // folder -> { at, paths }
async function folderFiles(folder) {
  const hit = fileCache.get(folder);
  if (hit && Date.now() - hit.at < 30_000) return hit.paths;
  const paths = await invoke("list_files", { folder }).catch(() => []);
  fileCache.set(folder, { at: Date.now(), paths });
  return paths;
}

function caretText() {
  const sel = getSelection();
  const node = sel?.anchorNode;
  if (!sel?.isCollapsed || node?.nodeType !== Node.TEXT_NODE || !editor.element.contains(node)) return null;
  return { node, offset: sel.anchorOffset };
}

async function updatePicker() {
  const s = store.selected;
  if (!s) return;
  const markdown = editor.getMarkdown();
  if (/^\/schedule\s/i.test(markdown)) return openPicker({ kind: "schedule", items: [scheduleCommand(markdown)] });
  const command = commandQuery(markdown);
  if (command !== null) {
    const skills = skillUI.enabled.filter((entry) => entry.name.includes(command.toLowerCase()))
      .map((entry) => ({ ...entry, skill: true, label: entry.name }));
    return openPicker({ kind: "command", items: [...matchCommands(command), ...skills] });
  }
  const c = caretText();
  const q = c && mentionQuery(c.node.data.slice(0, c.offset));
  if (!q) return closePicker();
  const paths = await folderFiles(s.folder);
  const now = caretText(); // the caret may have moved while the list loaded
  if (store.selected !== s || !now || now.node !== c.node || now.offset !== c.offset) return;
  openPicker({ kind: "file", items: rankFiles(paths, q.query), node: c.node, at: q.at, end: c.offset });
}

function openPicker(next) {
  if (!next.items.length) return closePicker();
  const same = picker && picker.kind === next.kind && picker.items.join() === next.items.join();
  picker = { ...next, active: same ? picker.active : 0 };
  const list = $("picker");
  list.replaceChildren(...picker.items.map((item, i) => {
    const li = el("li", "", "");
    li.id = `pick-${i}`;
    li.setAttribute("role", "option");
    li.setAttribute("aria-selected", String(i === picker.active));
    if (picker.kind === "file") li.append(el("code", "", item));
    else if (picker.kind === "schedule" && item.parsed) li.append(el("span", "", `${sayRule(item.parsed.rule)}: ${item.parsed.message}`), el("span", "muted", "Enter to save"));
    else if (picker.kind === "schedule") (li.append(el("span", "muted", item.hint)), li.setAttribute("aria-disabled", "true"));
    else if (item.skill) {
      const details = el("span", "skill-suggestion");
      details.append(el("span", "", item.label), el("span", "caption-5 muted", item.description));
      li.append(glyph("book"), details);
    } else li.append(el("span", "", item.label), el("span", "muted", `/${item.name}`));
    li.addEventListener("mousedown", (e) => (e.preventDefault(), choosePick(i)));
    return li;
  }));
  list.hidden = false;
  editor.element.setAttribute("aria-activedescendant", `pick-${picker.active}`);
  list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}

function closePicker() {
  picker = null;
  $("picker").hidden = true;
  $("picker").replaceChildren();
  editor.element.removeAttribute("aria-activedescendant");
}

function pickerKey(e) {
  if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return false;
  const n = picker.items.length;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") picker.active = (picker.active + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
  else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) choosePick(picker.active);
  else if (e.key === "Escape") closePicker();
  else return false;
  e.preventDefault();
  e.stopPropagation();
  if (picker) openPicker(picker);
  return true;
}

function choosePick(i) {
  const p = picker;
  closePicker();
  if (!p) return;
  if (p.kind === "schedule") {
    const { parsed } = p.items[0];
    if (!parsed) return updatePicker();
    const added = store.addSchedule(store.selected.id, parsed);
    if (!added) return notice("That time has already passed.");
    editor.setMarkdown("");
    store.setDraft(store.selected.id, "");
    drawComposer();
    notice(`Scheduled: ${sayRule(added.rule)}, next ${whenText(added.next)}.`);
    syncWake();
    return editor.focus("end");
  }
  if (p.kind === "command") {
    editor.setMarkdown("");
    store.setDraft(store.selected.id, "");
    drawComposer();
    if (p.items[i].skill) {
      const { name, source } = p.items[i];
      store.setSkill(store.selected.id, { name, source });
      return editor.focus("end");
    }
    const id = p.items[i].id;
    if (id === "rename") return startRename();
    if (id === "new") return newSession();
    if (id === "schedule") return openPlan();
    return editor.focus("end");
  }
  if (!p.node.isConnected) return;
  const range = document.createRange();
  range.setStart(p.node, p.at);
  range.setEnd(p.node, Math.min(p.end, p.node.data.length));
  getSelection().removeAllRanges();
  getSelection().addRange(range);
  editor.insertMarkdown(mentionText(p.items[i]));
}

// Attachments (S-7): dropped on the window, pasted, or chosen with Attach. Files from outside the
// folder are copied into it by the Rust side, which also refuses files over 20 MB.
const FILE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/></svg>';
const FOLDER_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/></svg>';
const REMOVE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

const previews = new Map(); // folder/path -> object URL
async function preview(img, folder, path) {
  const key = `${folder}/${path}`;
  if (!previews.has(key)) {
    previews.set(key, invoke("read_attachment", { folder, path }).then((bytes) => URL.createObjectURL(new Blob([bytes]))));
  }
  try {
    img.src = await previews.get(key);
  } catch {
    previews.delete(key);
    img.replaceWith(Object.assign(el("span", "kind"), { innerHTML: FILE_ICON }));
  }
}

// A list of chips. Each opens its file in Quick Look; with `remove`, each also has a remove button.
function drawChips(attachments, folder, remove) {
  const list = el("ul", "chips");
  for (const a of attachments) {
    const li = el("li", "chip caption-4");
    const open = el("button", "open");
    open.type = "button";
    open.title = a.copied ? `${a.path}, copied into this folder so the agent can read it` : a.path;
    if (isImage(a)) {
      const img = el("img", "");
      img.alt = "";
      preview(img, folder, a.path);
      open.append(img);
    } else {
      open.append(Object.assign(el("span", "kind"), { innerHTML: a.type === "inode/directory" ? FOLDER_ICON : FILE_ICON }));
    }
    open.append(el("span", "", a.name));
    open.addEventListener("click", () => invoke("quick_look", { folder, path: a.path }).catch((e) => notice(`${a.name} could not be opened. ${e}`)));
    li.append(open);
    if (remove) {
      const x = el("button", "remove");
      x.type = "button";
      x.setAttribute("aria-label", `Remove ${a.name}`);
      x.innerHTML = REMOVE_ICON;
      x.addEventListener("click", () => {
        remove(a);
        editor.focus();
      });
      li.append(x);
    }
    list.append(li);
  }
  return list;
}

function removeAttachment(s, a) {
  store.setAttachments(s.id, s.attachments.filter((x) => x.path !== a.path));
  const original = s.queueEdit?.entry.attachments.some(({ path }) => path === a.path);
  if (a.copied && !original) invoke("remove_attachment", { folder: s.folder, path: a.path }).catch(() => {});
}

// Adds files to the selected session's next message. Each source is a path, or a File when pasted.
async function attach(sources) {
  const s = store.selected;
  if (!s || s.missing || !sources.length) return;
  const named = sources.map((src) => (typeof src === "string" ? { name: src.split("/").filter(Boolean).at(-1), src } : { name: src.name || "pasted file", size: src.size, src }));
  const { accepted, refused } = admit(s.attachments, named);
  const added = [];
  for (const { name, src } of accepted) {
    try {
      const a =
        typeof src === "string"
          ? await invoke("attach_path", { folder: s.folder, source: src })
          : await invoke("save_attachment", new Uint8Array(await src.arrayBuffer()), { headers: { folder: encodeURIComponent(s.folder), name: encodeURIComponent(name) } });
      if (s.attachments.some((x) => x.path === a.path) || added.some((x) => x.path === a.path)) continue;
      added.push(a);
    } catch (e) {
      refused.push({ name, reason: String(e?.message ?? e) });
    }
  }
  if (added.length) store.setAttachments(s.id, [...s.attachments, ...added]);
  if (refused.length) notice(refusalText(refused));
  drawComposer();
}
const attachFiles = (files) => attach(files);

$("attach").addEventListener("click", async () => {
  const chosen = await window.__TAURI__.dialog.open({ multiple: true, title: "Attach files" }).catch(() => null);
  editor.focus();
  if (chosen) attach([chosen].flat());
});

// Drops land anywhere on the window; the composer shows where they will go.
const dropping = (on) => (store.selected && !store.selected.missing ? ($("composer").dataset.drop = String(on)) : null);
const { listen } = window.__TAURI__.event;
listen("tauri://drag-enter", () => dropping(true));
listen("tauri://drag-leave", () => dropping(false));
listen("tauri://drag-drop", ({ payload }) => {
  dropping(false);
  attach(payload.paths ?? []);
});

// Schedules (S-9): each session's are listed in the Schedule dialog, and the sidebar shows one that
// fires within the hour. Lane48 checks them every 15 seconds while it runs, window open or not.
function drawDue(li, s) {
  const next = soon(s.schedules);
  let due = li.querySelector(".due");
  li.firstElementChild.toggleAttribute("data-due", Boolean(next));
  if (!next) return due?.remove();
  if (!due) {
    due = el("button", "due caption-4");
    due.type = "button";
    due.addEventListener("click", () => {
      store.select(s.id);
      openPlan();
    });
    li.append(due);
  }
  due.textContent = clockTime(next.next);
  due.setAttribute("aria-label", `Next schedule at ${clockTime(next.next)}. Change or skip it`);
}

function drawPlans() {
  const s = store.selected;
  $("plan-title").textContent = `Schedules for ${s.title}`;
  $("plans").replaceChildren(...s.schedules.map((x) => {
    const li = el("li", "body-6");
    const what = el("span", "what");
    what.append(el("span", "", `${sayRule(x.rule)}: ${x.message}`), el("span", "caption-5 muted", ` Next ${whenText(x.next)}`));
    const button = (label, aria, f) => {
      const b = el("button", "quiet caption-4", label);
      b.type = "button";
      b.setAttribute("aria-label", aria);
      b.addEventListener("click", () => (f(), drawPlans(), syncWake()));
      return b;
    };
    li.append(what, button("Skip", `Skip the next time of ${sayRule(x.rule)}`, () => store.skipSchedule(s.id, x.id)), button("Remove", `Remove ${sayRule(x.rule)}`, () => store.removeSchedule(s.id, x.id)));
    return li;
  }));
  $("plans").hidden = !s.schedules.length;
  $("wake").hidden = wakeReady || !store.sessions.some((x) => x.schedules.length);
}

function planInput() {
  const text = $("plan-when").value;
  const parsed = text.trim() ? parseWhen(text) : null;
  const message = $("plan-message").value.trim() || parsed?.message || "";
  $("plan-hint").hidden = !text.trim() || Boolean(parsed);
  $("plan-hint").textContent = "Start with a time, such as in 2 hours, at 15:30, every weekday at 9:00 or every 3 hours.";
  $("plan-save").disabled = !parsed || !message;
  $("plan-save").textContent = parsed ? `Add: ${sayRule(parsed.rule)}` : "Add";
  return parsed && message ? { rule: parsed.rule, message, approvalMinutes: Math.min(1440, Math.max(1, Number($("plan-wait").value) || 30)) } : null;
}

function openPlan() {
  if (!store.selected) return;
  $("plan-form").reset();
  planInput();
  drawPlans();
  $("plan").showModal();
  $("plan-when").focus();
}

$("plan-when").addEventListener("input", planInput);
$("plan-message").addEventListener("input", planInput);
$("plan-close").addEventListener("click", () => $("plan").close());
$("plan-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const schedule = planInput();
  if (!schedule || !store.addSchedule(store.selected.id, schedule)) return;
  $("plan-form").reset();
  planInput();
  drawPlans();
  syncWake();
  $("plan-when").focus();
});
$("wake").addEventListener("click", async () => {
  try {
    await invoke("wake_setup");
    wakeReady = true;
    drawPlans();
    syncWake();
  } catch (e) {
    notice(String(e?.message ?? e));
  }
});

// Waking the Mac (D-6): one power schedule, a minute before the earliest schedule, kept up to date.
let wakeReady = false;
const pad2 = (n) => String(n).padStart(2, "0");
const pmsetDate = (ms) => {
  const d = new Date(ms);
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}/${pad2(d.getFullYear() % 100)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:00`;
};
async function syncWake() {
  if (!wakeReady) return;
  const t = earliest(store.sessions);
  const target = t !== null && t - 60_000 > Date.now() + 30_000 ? pmsetDate(t - 60_000) : null;
  const before = localStorage.getItem("lane48.wake");
  if (target === before) return;
  if (before) await invoke("wake_cancel", { date: before }).catch(() => {});
  if (!target) return localStorage.removeItem("lane48.wake");
  await invoke("wake_at", { date: target }).then(
    () => localStorage.setItem("lane48.wake", target),
    () => localStorage.removeItem("lane48.wake"),
  );
}

// S-13. Texts from your phone. Lane48's own texting process leaves each one in the inbox; once it is
// saved in its session it is taken out. The process runs while a session has texting on, and while
// the dialog is open, to say what is missing.
const textLine = createTextLine({
  invoke,
  listen: (name, fn) => window.__TAURI__.event.listen(name, fn),
  onMissing: () => drawMissing(),
  onProblem: (code, said) => notice(code ? `A text from :${code}: was not sent. ${said}` : `A text was not sent. ${said}`),
});
let sessionsLoaded = false; // before that, no session seems to have texting on
function syncTexting() {
  if (!sessionsLoaded) return;
  const codes = Object.fromEntries(store.sessions.filter((x) => x.texting).map((x) => [x.texting.code, x.title]));
  textLine.sync(codes, $("texting").open);
}
function drawTextItem(s) {
  $("text-open").textContent = s.texting ? `Texts to :${s.texting.code}:` : "Text this session";
}
function textHint(words) {
  $("text-hint").textContent = words ?? "";
  $("text-hint").hidden = !words;
}
// The one thing in the way, seen again every few seconds until it is fixed. A missing handle has its field.
function drawMissing() {
  if ($("texting").open) textHint(textLine.missing === "handle" ? null : missingText(textLine.missing));
}
async function openTexting() {
  const s = store.selected;
  if (!s) return;
  const on = s.texting?.code;
  $("texting-title").textContent = on ? `Texts to :${on}:` : "Text this session";
  $("texting-about").textContent = on
    ? `Text :${on}: from your phone, and it runs here as your message. The answer is texted back.`
    : "Pick a code. Texts to it from your phone run here as your message, and the answer is texted back.";
  $("text-code").value = on ?? suggestCode(s.title);
  $("text-setup").hidden = Boolean(on);
  $("text-on").hidden = Boolean(on);
  $("text-off").hidden = !on;
  $("text-handle").value = textLine.handles[0] ?? "";
  $("text-login").checked = await invoke("open_at_login", {}).catch(() => false);
  textHint(null);
  $("texting").showModal();
  (on ? $("text-off") : $("text-code")).focus();
  try {
    await textLine.start();
  } catch (e) {
    return textHint(String(e?.message ?? e));
  }
  if (!$("text-handle").value) $("text-handle").value = textLine.handles[0] ?? "";
  drawMissing();
}
$("text-open").addEventListener("click", openTexting);
$("texting-close").addEventListener("click", () => $("texting").close());
$("texting").addEventListener("close", syncTexting);
$("text-code").addEventListener("input", () => textHint(null));
$("text-handle").addEventListener("input", () => textHint(null));
const setLogin = (on) => invoke("open_at_login", { on }).catch((e) => notice(`Opening at login could not be changed. ${e}`));
$("text-login").addEventListener("change", () => store.selected?.texting && setLogin($("text-login").checked));
$("texting-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const s = store.selected;
  const code = $("text-code").value.trim().toLowerCase();
  const handle = normalizeHandle($("text-handle").value);
  if (RESERVED.includes(code)) return textHint(`:${code}: already has a meaning in texts. Pick another code.`);
  if (!validCode(code)) return textHint("A code is 2 to 12 lowercase letters or digits, like notes or lane2.");
  if (store.sessions.some((x) => x.texting?.code === code)) return textHint(`:${code}: already texts another session. Pick another code.`);
  if (!handle) return textHint("Write your number with its country code, like +48600100200, or your Apple ID.");
  $("text-on").disabled = true;
  try {
    await textLine.start();
    if (!(await textLine.free(code))) return textHint(`:${code}: is already taken in the iMessage bridge. Pick another code.`);
    const missing = await textLine.setHandle(handle);
    if (missing) return textHint(missingText(missing));
  } catch (err) {
    return textHint(String(err?.message ?? err));
  } finally {
    $("text-on").disabled = false;
  }
  store.setTexting(s.id, code);
  if ($("text-login").checked) setLogin(true);
  drawTextItem(s);
  $("texting").close();
  notice(`Texts to :${code}: now run in this session.`);
});
$("text-off").addEventListener("click", async () => {
  const s = store.selected;
  const code = s?.texting?.code;
  if (!code) return;
  store.setTexting(s.id, null);
  if (!store.sessions.some((x) => x.texting)) setLogin(false); // nothing left to open for
  drawTextItem(s);
  $("texting").close();
  notice(`Texts to :${code}: are off, and the code is free.`);
});

let taking = false;
async function takeTexts() {
  if (taking) return;
  taking = true;
  try {
    const texts = await invoke("take_texts");
    const done = [];
    for (const t of texts) {
      let message = null;
      try {
        message = JSON.parse(t.line);
      } catch {}
      // A text no session has (texting was turned off) is taken all the same, so nothing retries it.
      if (message?.msg_id === t.id) await store.takeText(t.code, t.id, message.text);
      done.push(t.name);
    }
    // Messages from Spill for a session whose agent asked to be woken (S-13 v2).
    for (const w of (await invoke("take_wakes")) ?? []) if (await store.takeWake(w.session, w.id, w.text)) done.push(w.name);
    if (done.length) await invoke("done_texts", { names: done });
    store.textsWaiting();
  } catch {
    // The inbox is read again in a second.
  } finally {
    taking = false;
  }
}
setInterval(takeTexts, 1000);
function tick() {
  syncTexting(); // a renamed session is texted under its new name
  store.fireDue();
  drawSidebar();
  syncWake();
}
setInterval(tick, 15_000);
invoke("wake_ready").then((ready) => {
  wakeReady = ready === true;
  syncWake();
}, () => {});

// S-10: Retry is on the last reply and Edit on your last message, while no turn is running.
function act(label, aria, f) {
  const b = el("button", "quiet caption-4", label);
  b.type = "button";
  b.setAttribute("aria-label", aria);
  b.addEventListener("click", f);
  return b;
}

function drawActs(n, item, i, s) {
  let acts = n.querySelector(":scope > .acts");
  if (!acts) {
    acts = el("div", "acts");
    acts.append(
      act(item.type === "user" ? "Edit" : "Retry", item.type === "user" ? "Edit and send your last message again" : "Retry the last reply", () => (item.type === "user" ? startEdit(s) : retry(s))),
    );
    n.append(acts);
  }
  const lastUser = s.items.findLastIndex((x) => x.type === "user");
  const last = item.type === "user" ? i === lastUser : i === s.items.findLastIndex((x) => x.type === "assistant") && i > lastUser;
  acts.lastElementChild.hidden = !last || store.busy(s.id) || s.missing;
}

// Asks before a retry or edit when the agent changed files: those changes are not undone.
function sure(title, body, confirm) {
  const box = $("sure");
  $("sure-title").textContent = title;
  $("sure-body").textContent = body;
  $("sure-ok").textContent = confirm;
  box.returnValue = "";
  box.showModal();
  return new Promise((resolve) => (box.onclose = () => resolve(box.returnValue === "ok")));
}
async function keepChanges(s, title, confirm) {
  const files = store.changedAfter(s.id, s.items.findLastIndex((x) => x.type === "user"));
  if (!files.length) return true;
  return sure(title, `Files the agent changed after your message stay changed: ${files.join(", ")}.`, confirm);
}

async function retry(s) {
  if (!usable()) return notice(host.state.reason);
  if (await keepChanges(s, "Retry the last reply?", "Retry")) store.retry(s.id);
}

let editing = null; // { session, saved }: your last message is in the composer to be sent again
function startEdit(s) {
  const last = s.items.findLast((x) => x.type === "user");
  editing = { session: s.id, saved: s.draft };
  editor.setMarkdown(last.text);
  store.setDraft(s.id, last.text);
  $("editing").hidden = false;
  drawComposer();
  editor.focus("end");
}
function endEdit(restore) {
  const s = store.sessions.find((x) => x.id === editing?.session);
  if (s && restore) {
    editor.setMarkdown(editing.saved);
    store.setDraft(s.id, editing.saved);
  }
  editing = null;
  $("editing").hidden = true;
}
async function finishEdit(s) {
  if (!(await keepChanges(s, "Send your edited message?", "Send"))) return;
  const { saved } = editing;
  const text = s.draft;
  endEdit(false);
  store.edit(s.id, text);
  editor.setMarkdown(saved);
  store.setDraft(s.id, saved);
}
$("edit-cancel").addEventListener("click", () => (endEdit(true), editor.focus("end")));

// Cmd+K searches every session; Cmd+F the open one. Enter opens the session at that message.
let found = { only: null, results: [], active: 0 };
function openFind(only) {
  found = { only, results: [], active: 0 };
  $("find-q").value = "";
  $("find-q").placeholder = only ? `Find in ${store.selected.title}` : "Search every session";
  $("find-q").setAttribute("aria-label", $("find-q").placeholder);
  drawFound();
  $("find").showModal();
}
function drawFound() {
  const q = $("find-q").value;
  $("find-results").replaceChildren(
    ...found.results.map((r, i) => {
      const li = el("li", "");
      li.id = `found-${i}`;
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(i === found.active));
      if (!found.only) li.append(el("span", "where caption-4 muted", r.title));
      const line = el("span", "line body-6");
      line.append(r.before, el("mark", "", r.match), r.after);
      li.append(line);
      li.addEventListener("mousedown", (e) => (e.preventDefault(), go(r)));
      return li;
    }),
  );
  if (q.trim() && !found.results.length) $("find-results").append(el("li", "none caption-4 muted", "Nothing found"));
  $("find-q").setAttribute("aria-activedescendant", found.results.length ? `found-${found.active}` : "");
  $("find-results").querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
}
function go(r) {
  $("find").close();
  store.select(r.session);
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const n = reveal(store.selected, r.index);
      if (!n) return ($("scroll").scrollTop = 0);
      n.scrollIntoView({ block: "center" });
      n.dataset.found = "true";
      setTimeout(() => delete n.dataset.found, 2000);
    }),
  );
}
$("find-q").addEventListener("input", () => {
  found.results = search(store.sessions, $("find-q").value, { only: found.only });
  found.active = 0;
  drawFound();
});
$("find-q").addEventListener("keydown", (e) => {
  const n = found.results.length;
  if (e.isComposing || !n) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    found.active = (found.active + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
    drawFound();
  } else if (e.key === "Enter") {
    e.preventDefault();
    go(found.results[found.active]);
  }
});

store.load().then(() => ((sessionsLoaded = true), draw(), tick()), (e) => {
  draw();
  notice(`Saved sessions could not be opened. ${e?.message ?? e}`);
});
host.check();
