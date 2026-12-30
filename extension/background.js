// Lane48's half in Chrome (S-34). It connects to Lane48 on this Mac and lets it work in tabs that
// Lane48 opened, in tabs those open, and in a tab you hand over by clicking the toolbar button.
// Every request names a tab, and a tab that is not on that list is refused here, whatever is asked.
//
// link.json, written beside this file by Lane48, holds the port and a key. Both sides prove they know
// the key before anything else is said, so a website or another program on the port gets nowhere.

const METHODS = new Set([
  "Page.enable", "Page.navigate", "Page.reload", "Page.getFrameTree", "Page.createIsolatedWorld", "Page.captureScreenshot",
  "Page.handleJavaScriptDialog", "Page.getNavigationHistory", "Page.navigateToHistoryEntry", "Page.getLayoutMetrics",
  "Runtime.evaluate", "DOM.describeNode", "Input.dispatchMouseEvent", "Input.dispatchKeyEvent", "Input.insertText",
  "Emulation.setFocusEmulationEnabled", "Target.setAutoAttach",
]);
const EVENTS = new Set(["Target.attachedToTarget", "Target.detachedFromTarget", "Page.javascriptDialogOpening", "Page.javascriptDialogClosed", "Page.frameStartedNavigating", "Page.frameNavigated", "Page.loadEventFired"]);

const BUILD = "development"; // set by Lane48 when it writes this file, to notice an older copy
let socket = null; // set once both sides have proved the key
let connecting = false;
const tabs = new Map(); // tab id -> { session, handed }: every tab Lane48 may touch
const attached = new Set();

const ready = chrome.storage.session.get("tabs").then(async ({ tabs: kept = [] }) => {
  for (const [id, tab] of kept) if (await chrome.tabs.get(id).catch(() => null)) tabs.set(id, tab);
  for (const target of await chrome.debugger.getTargets()) if (target.attached && tabs.has(target.tabId)) attached.add(target.tabId);
});
const keep = () => chrome.storage.session.set({ tabs: [...tabs] });
const tell = (message) => socket?.send(JSON.stringify(message));

const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function proof(key, words) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(words)));
}

async function connect() {
  if (socket || connecting) return;
  connecting = true;
  await ready;
  let link;
  try {
    link = await (await fetch(chrome.runtime.getURL("link.json"), { cache: "no-store" })).json();
  } catch {
    connecting = false;
    return; // this folder was not prepared by Lane48
  }
  const ws = new WebSocket(`ws://127.0.0.1:${link.port}/lane48`);
  const mine = hex(crypto.getRandomValues(new Uint8Array(32)));
  let trusted = false;
  const beat = setInterval(() => ws.readyState === 1 && trusted && ws.send('{"beat":1}'), 20_000); // also keeps this worker awake
  ws.onopen = () => ws.send(JSON.stringify({ hello: mine, version: BUILD }));
  ws.onmessage = async ({ data }) => {
    let m;
    try { m = JSON.parse(data); } catch { return ws.close(); }
    if (!trusted) {
      if (typeof m.nonce !== "string" || m.proof !== (await proof(link.key, `lane48 ${mine} ${m.nonce}`))) return ws.close();
      trusted = true;
      socket = ws;
      ws.send(JSON.stringify({ proof: await proof(link.key, `extension ${m.nonce} ${mine}`), tabs: [...tabs].map(([id, t]) => ({ id, ...t })) }));
      return;
    }
    if (m.reload) return chrome.runtime.reload(); // Lane48 brought a newer copy of these files
    try {
      ws.send(JSON.stringify({ id: m.id, value: (await run(m)) ?? null }));
    } catch (e) {
      ws.send(JSON.stringify({ id: m.id, error: String(e?.message ?? e) }));
    }
  };
  ws.onclose = () => {
    clearInterval(beat);
    connecting = false;
    if (socket === ws) {
      socket = null;
      for (const id of attached) chrome.debugger.detach({ tabId: id }).catch(() => {});
      attached.clear();
    }
    setTimeout(connect, 2000); // while this worker lives; the alarm covers the rest
  };
  ws.onerror = () => {};
}

async function attach(tabId) {
  if (attached.has(tabId)) return;
  await chrome.debugger.attach({ tabId }, "1.3");
  attached.add(tabId);
  await chrome.debugger.sendCommand({ tabId }, "Page.enable");
  await chrome.debugger.sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", { enabled: true });
  await chrome.debugger.sendCommand({ tabId }, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
}

// A session's tabs sit in one group, in a window of their own, so the tab you are using stays in front.
async function group(tabId, session, windowId) {
  try {
    for (const [other, t] of tabs) {
      if (other === tabId || t.session !== session || t.handed) continue;
      const { groupId } = await chrome.tabs.get(other);
      if (groupId > 0) return void (await chrome.tabs.group({ tabIds: tabId, groupId }));
    }
    const made = await chrome.tabs.group({ tabIds: tabId, createProperties: { windowId } });
    await chrome.tabGroups.update(made, { title: "Lane48", color: "blue" });
  } catch {} // a popup window has no groups
}

async function open(session) {
  let windowId;
  for (const [id, t] of tabs) if (t.session === session && !t.handed) windowId = (await chrome.tabs.get(id).catch(() => null))?.windowId ?? windowId;
  const tab = windowId === undefined
    ? (await chrome.windows.create({ url: "about:blank", focused: false, width: 1280, height: 900 })).tabs[0]
    : await chrome.tabs.create({ windowId, url: "about:blank", active: true });
  tabs.set(tab.id, { session, handed: false });
  await keep();
  await group(tab.id, session, tab.windowId);
  await attach(tab.id);
  return tab.id;
}

async function run(m) {
  await ready;
  if (m.do === "open") return open(String(m.session));
  if (m.do === "rest") { // the turn is over: let go of its tabs, and the bar goes away
    for (const [id, t] of tabs) if (t.session === m.session && attached.delete(id)) await chrome.debugger.detach({ tabId: id }).catch(() => {});
    return null;
  }
  const tab = tabs.get(m.tab);
  if (!tab) throw new Error("Lane48 may not use that tab.");
  if (m.do === "claim") {
    if (tab.session && tab.session !== m.session) throw new Error("Another session is using that tab.");
    tab.session = String(m.session);
    return keep();
  }
  if (tab.session !== m.session) throw new Error("That tab belongs to another session.");
  if (m.do === "front") return void (await chrome.tabs.update(m.tab, { active: true }));
  if (m.do === "close") {
    if (tab.handed) return letGo(m.tab); // yours stays open
    return chrome.tabs.remove(m.tab);
  }
  if (m.do === "attach") return attach(m.tab);
  if (m.do === "cdp") {
    if (!METHODS.has(m.method)) throw new Error(`${m.method} is not allowed.`);
    await attach(m.tab);
    return chrome.debugger.sendCommand({ tabId: m.tab, ...(m.child && { sessionId: m.child }) }, m.method, m.params ?? {});
  }
  throw new Error("Unknown request.");
}

async function letGo(id) {
  tabs.delete(id);
  if (attached.delete(id)) await chrome.debugger.detach({ tabId: id }).catch(() => {});
  await chrome.action.setBadgeText({ tabId: id, text: "" }).catch(() => {});
  await keep();
  tell({ event: "closed", tab: id });
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (EVENTS.has(method) && tabs.has(source.tabId)) tell({ event: "cdp", tab: source.tabId, child: source.sessionId, method, params });
});
chrome.debugger.onDetach.addListener((source, reason) => {
  if (!attached.delete(source.tabId)) return;
  tell({ event: reason === "canceled_by_user" ? "cancelled" : "detached", tab: source.tabId });
});
// A tab that a page in one of Lane48's tabs opened is Lane48's too. A new tab you open in the same
// window is not, although Chrome names Lane48's tab as its opener.
chrome.webNavigation.onCreatedNavigationTarget.addListener(async ({ sourceTabId, tabId }) => {
  await ready;
  const from = tabs.get(sourceTabId);
  if (!from?.session || !attached.has(sourceTabId) || tabs.has(tabId)) return;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return;
  tabs.set(tab.id, { session: from.session, handed: false });
  await keep();
  await group(tab.id, from.session, tab.windowId);
  await attach(tab.id).catch(() => {});
  tell({ event: "opened", tab: tab.id, from: sourceTabId, session: from.session });
});
chrome.tabs.onRemoved.addListener(async (id) => {
  await ready;
  attached.delete(id);
  if (tabs.delete(id)) await keep(), tell({ event: "closed", tab: id });
});
// The toolbar button hands over the tab you are on, or takes it back.
chrome.action.onClicked.addListener(async (tab) => {
  await ready;
  if (tabs.has(tab.id)) return letGo(tab.id);
  tabs.set(tab.id, { session: null, handed: true });
  await keep();
  await chrome.action.setBadgeText({ tabId: tab.id, text: "on" });
  tell({ event: "handed", tab: tab.id });
});

chrome.alarms.create("connect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();
