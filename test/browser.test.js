import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLink, prepare } from "../ui/engines/local/browser/link.js";
import { cardNumber, clickRisk, facts, keyRisk, typeRisk, unknownFacts } from "../ui/engines/local/browser/risk.js";
import { compacted, isPicture, PICTURE_FROM_TOOL, tokensOf } from "../ui/engines/local/context.js";
import { hasChrome, startChrome } from "./browser/chrome.js";

const el = (more) => ({ kind: "button", name: "", fields: [], heading: "", url: "https://a.example/", href: null, form: null, field: false, ...more });
const level = (i) => clickRisk(el(i)).level;

test("steps with consequences ask, and so does a button nobody can read", () => {
  for (const name of ["Send", "Post", "Buy now", "Delete", "Save changes", "Place order", "Confirm", "Wyślij", "Löschen", "", "✈", "Go", "Frobnicate"]) expect([name, level({ name })]).toEqual([name, "ask"]);
  for (const name of ["Next", "Show more", "Close", "Cancel", "Search flights", "Sort by price", "2", "Add to cart"]) expect([name, level({ name })]).toEqual([name, "free"]);
  expect(level({ name: "Search", submit: true, form: { method: "post" }, fields: [{ kind: "text field", name: "Message", key: "" }] })).toBe("ask");
  expect(level({ name: "Search", submit: true, form: { search: true }, fields: [{ kind: "search field", name: "Search", key: "q" }] })).toBe("free");
  expect(level({ kind: "link", name: "Read the report", href: "https://a.example/report" })).toBe("free");
  expect(level({ kind: "link", name: "Remove", href: "https://a.example/x" })).toBe("ask");
  expect(level({ kind: "link", name: "here", href: "https://a.example/account/delete?id=3" })).toBe("ask");
  expect(level({ kind: "checkbox", name: "Public profile", heading: "Account settings" })).toBe("ask");
  expect(level({ name: "Accept all", cookie: true })).toBe("ask");
  expect(level({ name: "Reject all", cookie: true })).toBe("free");
  expect(level({ name: "I'm not a robot", kind: "checkbox" })).toBe("refuse");
  expect(keyRisk("Enter", el({ field: true, kind: "text field", fields: [{ kind: "text field", name: "Message", key: "msg" }] })).level).toBe("ask");
  expect(keyRisk("Enter", el({ field: true, kind: "search field" })).level).toBe("free");
});

test("secrets are never typed, and invented facts are noticed", () => {
  expect(typeRisk(el({ secret: true, name: "Password" }), "x").level).toBe("refuse");
  expect(typeRisk(el({ name: "Note" }), "pay with 4242 4242 4242 4242").level).toBe("refuse");
  expect(cardNumber("order 1234567890123")).toBe(false);
  const known = facts("Call +48 600 100 200 or write to Ada@x.example, budget 1,250");
  expect(unknownFacts("600100200 ada@x.example 1250", known)).toEqual([]);
  expect(unknownFacts("ben@x.example", known)).toEqual(["ben@x.example"]);
  expect(unknownFacts("555-0142, room 77", known)).toEqual(["5550142"]);
  expect(unknownFacts("on 2027-02-18 at 14:30 for 4 guests", known)).toEqual([]);
});

test("a picture from a tool is not the user's message, and is not counted by its length", () => {
  const picture = { role: "user", content: [{ type: "text", text: PICTURE_FROM_TOOL }, { type: "image_url", image_url: { url: `data:image/jpeg;base64,${"A".repeat(400_000)}` } }] };
  expect(isPicture(picture)).toBe(true);
  expect(tokensOf([picture])).toBeLessThan(2000);
  const chat = [{ role: "system", content: "s" }, { role: "user", content: "the task" }, { role: "assistant", tool_calls: [] }, picture, { role: "assistant", content: "x" }];
  expect(compacted(chat, 4, "sum", 1).chat[1].content).toBe("the task");
});

describe("the link", () => {
  let dir, link, settings;
  const events = [];
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "lane48-link-"));
    settings = await prepare(dir);
    link = createLink(settings, (m) => events.push(m));
  });
  afterAll(() => (link.close(), rmSync(dir, { recursive: true, force: true })));
  const join48 = (headers, first) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${settings.port}/lane48`, { headers });
    const got = [];
    ws.onopen = () => first && ws.send(JSON.stringify(first));
    ws.onmessage = ({ data }) => (got.push(JSON.parse(data)), ws.send(JSON.stringify({ proof: "0".repeat(64), tabs: [] })));
    ws.onclose = () => resolve(got);
    ws.onerror = () => {};
  });
  const extension = { origin: `chrome-extension://${"a".repeat(32)}` };

  test("keeps its key when prepared again, readable by you only", async () => {
    expect(await prepare(dir)).toEqual(settings);
    expect((await Bun.file(join(dir, "link.json")).stat()).mode & 0o077).toBe(0);
  });
  test("turns away a website, and a program without the key", async () => {
    expect(await join48({ origin: "https://evil.example" }, { hello: "b".repeat(64) })).toEqual([]);
    expect(await join48({}, { hello: "b".repeat(64) })).toEqual([]);
    const got = await join48(extension, { hello: "b".repeat(64), version: settings.version });
    expect(got.length).toBe(1); // only the question to prove the key
    expect(link.connected).toBe(false);
    expect(events).toEqual([]);
    expect((await fetch(`http://127.0.0.1:${settings.port}/lane48`)).status).toBe(403);
  });
});

describe.skipIf(!hasChrome)("in Chrome", () => {
  let chrome, server, base;
  const sent = [];
  const PAGES = {
    "/": `<h1>Shop</h1><button onclick="log('sent')">Send</button><button onclick="log('icon')"><svg width=16 height=16><rect width=16 height=16 /></svg></button><a href="/other">Other page</a>
      <form onsubmit="event.preventDefault();log('order '+a.value)"><label>Name <input id=a></label><label>Password <input type=password id=p></label><label>Card number <input id=c autocomplete=cc-number></label><label>Verification code <input id=o></label><button>Buy</button></form>
      <button id=d onclick="if(confirm('Delete all?'))log('deleted')">Next</button><label>Mail <input id=m></label><button id=cov onclick="log('covered')">Show more</button><div style="position:fixed;bottom:0;left:0;right:0;height:60px;background:#eee">Bar</div>`,
    "/other": "<h1>Other</h1><p>Reach us at help@shop.example.</p>",
    "/covered": `<button onclick="log('covered')">Send now</button><div style="position:fixed;inset:0;background:#fffc">Please wait</div>`,
    "/old": `<h1>Account settings</h1><form onsubmit="event.preventDefault();log('old')"><label>Name <input name=n></label><input type=submit value="Buy it"><input type=image alt="Pay" src="data:,"></form>
      <input type=button value="Delete all" onclick="log('old')"><label><input type=checkbox onchange="log('old')"> Public profile</label><div role=textbox contenteditable aria-label="Note"></div>`,
    "/opens": `<a href="/other" target="_blank" rel="noopener">Pop</a>`,
    "/slow": `<h1>Slow</h1><script>setTimeout(()=>document.body.append("Ready now"),900)</script>`,
  };
  beforeAll(async () => {
    server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(r) {
      const path = new URL(r.url).pathname;
      if (path === "/log") return sent.push(await r.text()), new Response("ok");
      return PAGES[path] ? new Response(`<!doctype html><title>${path}</title><script>const log=(b)=>fetch("/log",{method:"POST",body:b})</script>${PAGES[path]}`, { headers: { "content-type": "text/html" } }) : new Response("no", { status: 404 });
    } });
    base = `http://shop.test:${server.port}`;
    chrome = await startChrome();
  }, 30_000);
  afterAll(async () => (server?.stop(true), await chrome?.close()), 30_000);

  // One turn whose answers come from `answer(question)`; every question is kept.
  function turn(session, answer = () => true, said = []) {
    const asked = [];
    const rows = [];
    const looks = [];
    const stop = new AbortController();
    const t = chrome.browser.forTurn({ session, folder: "/work", said });
    return {
      asked, rows, looks, stop, end: t.end,
      go: async (name, args = {}) => {
        const once = async () => (await t.call(`browser_${name}`, args, { signal: stop.signal, approve: async (q) => (asked.push(q), answer(q)) }, (row) => rows.push(row))).text;
        const said = await once();
        return said.startsWith("Nothing was done yet") ? (looks.push(said), once()) : said;
      },
    };
  }
  const n = (page, name) => Number(page.match(new RegExp(`\\[(\\d+)\\] [a-z ]+"${name}`))[1]);

  test("asks for a site once, and before every step with consequences", async () => {
    const t = turn("a", (q) => q.kind === "browser-site");
    const page = await t.go("open", { url: `${base}/` });
    expect(page).toContain("# Shop");
    sent.length = 0;
    expect(await t.go("click", { number: n(page, "Send") })).toContain("refused");
    expect(await t.go("click", { number: n(page, "\\(no name\\)") })).toContain("refused");
    expect(await t.go("click", { number: n(page, "Buy") })).toContain("refused");
    expect(sent).toEqual([]);
    const other = await t.go("click", { number: n(page, "Other page") });
    expect(other).toContain("# Other");
    expect(t.asked.map((q) => q.kind)).toEqual(["browser-site", "browser-step", "browser-step", "browser-step"]);
    expect(t.asked[1].label).toBe(`Click "Send" on shop.test:${server.port}`);
    expect(await t.go("click", { number: n(page, "Send") })).toContain("no longer open");
  }, 30_000);

  test("old style buttons and ticks in settings ask too, and are not taken for text fields", async () => {
    const t = turn("old", (q) => q.kind === "browser-site");
    const page = await t.go("open", { url: `${base}/old` });
    expect(page).toContain('checkbox "Public profile" (off)');
    sent.length = 0;
    for (const name of ["Buy it", "Pay", "Delete all", "Public profile"]) expect([name, (await t.go("click", { number: n(page, name) })).includes("refused")]).toEqual([name, true]);
    expect(await t.go("type", { number: n(page, "Public profile"), text: "x" })).toContain("not a field");
    expect(t.asked.length).toBe(5);
    expect(sent).toEqual([]);
  }, 30_000);

  test("shows what a form sends, never types secrets, and asks about an address nobody gave", async () => {
    const t = turn("b", (q) => !q.reason?.startsWith("You did not write this"), ["Order as Ada, write to ada@x.example"]);
    const page = await t.go("open", { url: `${base}/` });
    for (const name of ["Password", "Card number", "Verification code"]) expect(await t.go("type", { number: n(page, name), text: "1234" })).toContain("left to the user");
    expect(await t.go("type", { number: n(page, "Mail"), text: "bob@y.example" })).toContain("refused");
    expect(await t.go("type", { number: n(page, "Mail"), text: "ada@x.example" })).toContain('now holds "ada@x.example"');
    await t.go("type", { number: n(page, "Name"), text: "Ada" });
    sent.length = 0;
    await t.go("click", { number: n(page, "Buy") });
    expect(t.asked.at(-1).preview).toBe("Name: Ada");
    expect(t.asked.at(-1).reason).not.toContain("Not from your message");
    expect(sent).toEqual(["order Ada"]);
    // The model was made to look first, before you were asked.
    expect(t.looks.at(-1)).toContain('Click "Buy"');
    expect(t.looks.at(-1)).toContain("Under the heading: Shop");
    await t.go("open", { url: `${base}/other` }); // shows help@shop.example
    const again = await t.go("open", { url: `${base}/` });
    await t.go("type", { number: n(again, "Name"), text: "help@shop.example" });
    await t.go("click", { number: n(again, "Buy") });
    expect(t.asked.at(-1).reason).toContain("Not from your message: help@shop.example");
  }, 30_000);

  test("does not click what is covered, says when nothing happened, and waits for words", async () => {
    const t = turn("c");
    const page = await t.go("open", { url: `${base}/covered` });
    sent.length = 0;
    expect(await t.go("click", { number: n(page, "Send now") })).toContain("covered");
    expect(t.asked.length).toBe(1); // the site; no question about a click that cannot land
    expect(sent).toEqual([]);
    await t.go("open", { url: `${base}/slow` });
    expect(await t.go("wait", { seconds: 5, words: "ready now" })).toContain('now shows "ready now"');
    expect(await t.go("key", { key: "Escape" })).toContain("Nothing on the page changed");
  }, 30_000);

  test("a question in the page's own message box is yours", async () => {
    const t = turn("d", (q) => q.reason !== "The page asks this before going on.");
    const page = await t.go("open", { url: `${base}/` });
    sent.length = 0;
    const said = await t.go("click", { number: n(page, "Next") });
    expect(said).toContain("answered with Cancel");
    expect(t.asked.at(-1).preview).toBe("Delete all?");
    expect(sent).toEqual([]);
  }, 30_000);

  test("sessions keep to their own tabs, and facts stay with their address", async () => {
    const one = turn("e");
    await one.go("open", { url: `${base}/other` });
    await one.go("open", { url: `${base}/` });
    expect(await one.go("recall", { find: "reach us" })).toContain(`${base}/other`);
    const two = turn("f");
    expect(await two.go("tabs", { action: "list" })).toBe("No tabs are open.");
    expect(await two.go("read")).toContain("No page is open");
    const id = await chrome.link.send({ do: "open", session: "e" });
    await expect(chrome.link.send({ do: "cdp", session: "f", tab: id, method: "Runtime.evaluate", params: { expression: "1" } })).rejects.toThrow("another session");
    await expect(chrome.link.send({ do: "cdp", session: "e", tab: 1, method: "Runtime.evaluate" })).rejects.toThrow("may not use that tab");
    await expect(chrome.link.send({ do: "cdp", session: "e", tab: id, method: "Network.getCookies" })).rejects.toThrow("not allowed");
  }, 30_000);

  test("figures are compared by Lane48, and an answer with a figure nobody read is questioned", async () => {
    const asked = [];
    const t = chrome.browser.forTurn({ session: "r", folder: "/work", said: ["at most 300 euros"] });
    const o = { signal: new AbortController().signal, approve: async (q) => (asked.push(q), true) };
    expect(t.review("It costs 499 euros")).toBe(null); // no page was used in this turn
    await t.call("browser_open", { url: `${base}/other` }, o, () => {});
    const { text } = await t.call("browser_compare", { options: [{ name: "A", amounts: [118, 25] }, { name: "B", amounts: [129] }, { name: "C", amounts: [122, 15] }] }, o, () => {});
    expect(text).toContain("Lowest: B. Highest: A.");
    expect(t.review(`B is cheapest at 129, then 137 and 143, under your 300. See ${base}/other or help@shop.example`)).toBe(null);
    expect(t.review("The fee is 499 crowns")).toContain("499");
  }, 30_000);

  test("a site you always allow is kept, and Stop ends a step at once", async () => {
    const t = turn("g", () => ({ always: true }));
    await t.go("open", { url: `${base}/slow` });
    expect(chrome.allowed.list()).toEqual([{ folder: "/work", kind: "browser", name: `shop.test:${server.port}` }]);
    const waiting = t.go("wait", { seconds: 20 });
    const from = Date.now();
    setTimeout(() => t.stop.abort(), 200);
    await expect(waiting).rejects.toThrow();
    expect(Date.now() - from).toBeLessThan(1500);
    chrome.allowed.remove(chrome.allowed.list()[0]);
  }, 30_000);

  test("a new tab you open in Lane48's window stays yours; one the page opens is Lane48's", async () => {
    const t = turn("w");
    const page = await t.go("open", { url: `${base}/opens` });
    const { targetInfos } = await chrome.send("Target.getTargets");
    const { sessionId } = await chrome.send("Target.attachToTarget", { targetId: targetInfos.find((i) => i.url === `chrome-extension://${chrome.extension}/background.js`).targetId, flatten: true });
    const run = async (expression) => (await chrome.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
    await run(`chrome.tabs.query({}).then(async (all) => { const own = all.at(-1); await chrome.tabs.create({ openerTabId: own.id, windowId: own.windowId, url: "${base}/other" }); })`);
    await Bun.sleep(500);
    expect((await t.go("tabs", { action: "list" })).split("\n").length).toBe(1);
    expect(await t.go("click", { number: n(page, "Pop") })).toContain("A new tab opened");
    expect((await t.go("tabs", { action: "list" })).split("\n").length).toBe(2);
  }, 30_000);

  test("Chrome comes back by itself after Lane48 restarts, and keeps its tabs", async () => {
    const t = turn("h");
    await t.go("open", { url: `${base}/other` });
    chrome.link.close();
    const back = [];
    const again = createLink(chrome.settings, (m) => back.push(m));
    try {
      expect(await again.wait(12_000)).toBe(true);
      const here = back.find((m) => m.event === "here");
      expect(here.tabs.some((tab) => tab.session === "h")).toBe(true);
    } finally {
      again.close();
    }
  }, 30_000);
});
