// S-13 v3: Lane48's own texting process, run for real against a stand-in for imsg.
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPhone, MAX_AN_HOUR } from "../ui/texts/phone.js";
import { createTextLine } from "../ui/text-line.js";
import { missingText, normalizeHandle, validCode } from "../ui/texting.js";

const ME = "+15550100100";
const open = [];
afterEach(() => open.splice(0).forEach((p) => p.kill()));

async function until(check, what = "it to happen") {
  for (let i = 0; i < 250; i++) {
    const v = await check();
    if (v) return v;
    await Bun.sleep(20);
  }
  throw new Error(`Waited too long for ${what}`);
}
function phone({ bridge = false, folder = mkdtempSync(join(tmpdir(), "texts-")) } = {}) {
  const messages = join(folder, "imsg");
  require("node:fs").mkdirSync(messages, { recursive: true });
  const bridgeData = join(folder, "bridge");
  require("node:fs").mkdirSync(bridgeData, { recursive: true });
  if (bridge) writeFileSync(join(bridgeData, "bridge.db"), "");
  const lines = (name) => (existsSync(join(messages, name)) ? readFileSync(join(messages, name), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const p = {
    folder,
    said: [],
    codes: { notes: "Notes", site: "Website" },
    process: null,
    start() {
      const child = Bun.spawn([process.execPath, join(import.meta.dir, "../ui/texts/process.js")], {
        stdin: "pipe", stdout: "pipe", stderr: "inherit",
        env: { ...process.env, LANE48_DATA_DIR: folder, LANE48_BRIDGE_DATA: bridgeData, LANE48_BRIDGE: join(folder, "no-bridge"), LANE48_IMSG: JSON.stringify([process.execPath, join(import.meta.dir, "fake-imsg.js"), messages]) },
      });
      open.push(child);
      p.process = child;
      (async () => {
        let rest = "";
        for await (const chunk of child.stdout) {
          const all = (rest + new TextDecoder().decode(chunk)).split("\n");
          rest = all.pop();
          p.said.push(...all.map((l) => JSON.parse(l)));
        }
      })();
    },
    tell: (m) => (p.process.stdin.write(`${JSON.stringify(m)}\n`), p.process.stdin.flush()),
    // Started, told its codes, and reading.
    async ready() {
      p.said.length = 0;
      p.start();
      p.tell({ type: "set", codes: p.codes, handles: [ME] });
      await until(() => p.said.some((m) => m.type === "state" && m.missing === null), "texting to be ready");
    },
    arrives: (id, text, more = {}) => appendFileSync(join(messages, "messages.jsonl"), `${JSON.stringify({ id, guid: `IN-${id}`, chat_id: 1, sender: ME, text, ...more })}\n`),
    inbox: () => (existsSync(join(folder, "inbox")) ? readdirSync(join(folder, "inbox")).filter((n) => n.endsWith(".jsonl")).sort() : []),
    text: (name) => JSON.parse(readFileSync(join(folder, "inbox", name), "utf8")).text,
    sent: () => lines("sent.jsonl").map((s) => s.text),
    sends: () => lines("sent.jsonl"),
    mode: (m) => writeFileSync(join(messages, "mode"), m),
    state: () => JSON.parse(readFileSync(join(folder, "texting.json"), "utf8")),
    read: (id) => until(() => p.state().cursor >= id, `message ${id} to be read`),
    messages,
  };
  return p;
}

test("a code opens a session's channel, every text after it goes there, and answers are only marked when it is closed", async () => {
  const p = phone();
  await p.ready();
  p.arrives(1, ":notes:");
  p.arrives(2, "what does notes.txt say?");
  await until(() => p.inbox().length === 1);
  expect(p.inbox()).toEqual(["notes-2.jsonl"]);
  expect(p.text("notes-2.jsonl")).toBe("what does notes.txt say?");
  p.tell({ type: "send", id: "a", code: "notes", words: "It says hello." });
  p.tell({ type: "send", id: "b", code: "site", words: "The site is up." });
  await until(() => p.sent().length === 3);
  expect(p.sent()).toEqual(["💬 You're talking to Notes (:notes:).", "It says hello.", "[site] The site is up."]);
  expect(p.sends().every((s) => s.to === ME && s.service === "imessage" && s.allow_sms_fallback === false)).toBe(true);
  // A swipe reply goes to the session that sent the text, and leaves the channel as it is.
  await p.read(10_003);
  p.arrives(10_010, "good, now the footer", { reply_to_guid: "OUT-3" });
  p.arrives(10_011, ":site: and the header");
  p.arrives(10_012, ":off:");
  p.arrives(10_013, "nobody listens");
  await p.read(10_013);
  expect(p.inbox()).toEqual(["notes-2.jsonl", "site-10010.jsonl", "site-10011.jsonl"]);
  expect(p.text("site-10011.jsonl")).toBe("and the header");
  await until(() => p.sent().some((t) => t.startsWith("Which session is that for?")));
});

test("anyone else, group chats, SMS, reactions and edits run nothing and are not stored", async () => {
  const p = phone();
  await p.ready();
  p.arrives(1, ":notes: from a stranger SECRET", { sender: "+15550199999" });
  p.arrives(2, ":notes: in a group SECRET", { is_group: true });
  p.arrives(3, ":notes: by SMS SECRET", { chat_id: 2 });
  p.arrives(4, ":notes: by SMS too SECRET", { chat_guid: "SMS;-;+15550100100" });
  p.arrives(5, ":notes: a reaction SECRET", { is_reaction: true });
  p.arrives(6, ":notes: an edit SECRET", { type: "edited" });
  p.arrives(7, ":notes: my own SECRET", { is_from_me: true });
  p.arrives(8, ":notes: yes", { sender: "+1 (555) 010-0100" });
  await p.read(8);
  expect(p.inbox()).toEqual(["notes-8.jsonl"]);
  for (const name of ["texting.json", "texting-codes.json"]) {
    expect(readFileSync(join(p.folder, name), "utf8")).not.toContain("SECRET");
    expect(statSync(join(p.folder, name)).mode & 0o777).toBe(0o600);
  }
  expect(readFileSync(join(p.folder, "texting-codes.json"), "utf8")).not.toContain("555");
});

test("killed while texts arrive, it loses none and stores none twice", async () => {
  const p = phone();
  await p.ready();
  for (let i = 1; i <= 40; i++) p.arrives(i, `:notes: text ${i}`);
  await until(() => p.inbox().length > 0);
  p.process.kill("SIGKILL");
  const taken = p.inbox().map((n) => p.text(n)); // the window takes what is there, then it starts again
  for (const n of p.inbox()) require("node:fs").rmSync(join(p.folder, "inbox", n));
  await p.process.exited;
  await p.ready();
  await p.read(40);
  const all = [...taken, ...p.inbox().map((n) => p.text(n))];
  expect(new Set(all).size).toBe(40);
  // At most the one it was on is written again, under the same number, which its session ignores.
  expect(all.length).toBeLessThanOrEqual(41);
});

test("texts sent while Lane48 is quit are read in order when it opens, but not ones from before texting was on", async () => {
  const p = phone();
  p.arrives(1, ":notes: long ago");
  await p.ready();
  p.process.stdin.end();
  expect(await p.process.exited).toBe(0);
  p.arrives(2, ":notes: first");
  p.arrives(3, "second");
  await p.ready();
  await p.read(3);
  expect(p.inbox()).toEqual(["notes-2.jsonl", "notes-3.jsonl"]);
  // Turned off everywhere, what is sent meanwhile is not for Lane48.
  p.tell({ type: "set", codes: {} });
  await until(() => p.state().cursor === null);
  p.process.stdin.end();
  await p.process.exited;
  p.arrives(4, ":notes: while off");
  await p.ready();
  p.arrives(5, ":notes: on again");
  await p.read(5);
  expect(p.inbox()).toEqual(["notes-2.jsonl", "notes-3.jsonl", "notes-5.jsonl"]);
});

test("a text whose delivery is unknown is never sent again, also after a crash", async () => {
  const p = phone();
  await p.ready();
  p.mode("uncertain");
  p.tell({ type: "send", id: "a", code: "notes", words: "one" });
  await until(() => p.said.some((m) => m.type === "problem"));
  expect(p.said.find((m) => m.type === "problem")).toEqual({ type: "problem", code: "notes", said: "It may not have arrived." });
  p.mode("hang");
  p.tell({ type: "send", id: "b", code: "notes", words: "two" });
  await until(() => p.sent().length === 2);
  p.process.kill("SIGKILL");
  await p.process.exited;
  p.mode("ok");
  await p.ready();
  p.tell({ type: "send", id: "b", code: "notes", words: "two" }); // the window asks again
  p.tell({ type: "send", id: "c", code: "notes", words: "three" });
  await until(() => p.sent().length === 3);
  await Bun.sleep(200);
  expect(p.sent()).toEqual(["[notes] one", "[notes] two", "[notes] three"]);
});

test("what is missing is named: imsg's access, your handle, permission to send", async () => {
  const p = phone();
  p.mode("noaccess");
  p.start();
  p.tell({ type: "set", codes: {} });
  await until(() => p.said.some((m) => m.missing === "access"));
  p.process.kill();
  p.mode("ok");
  p.start();
  p.tell({ type: "set", codes: {} });
  await until(() => p.said.some((m) => m.missing === "handle"));
  p.mode("error");
  p.tell({ type: "set", codes: p.codes, handles: [ME] });
  p.tell({ type: "send", id: "a", code: "notes", words: "hello" });
  await until(() => p.said.some((m) => m.missing === "messages"));
  for (const missing of ["imsg", "access", "messages", "handle"]) expect(missingText(missing)).toBeString();
  expect(missingText(null)).toBe(null);
});

test("a code turned off says so once, and the bridge's codes and replies are left to the bridge", async () => {
  const p = phone({ bridge: true });
  await p.ready();
  p.arrives(1, ":notes: hi");
  await p.read(1);
  p.codes = { site: "Website" };
  p.tell({ type: "set", codes: p.codes });
  await until(() => p.state().retired.length === 1);
  p.arrives(2, "still there?");
  p.arrives(3, "and now?");
  await until(() => p.sent().length === 1);
  p.arrives(20_000, ":cv: for a Claude session");
  p.arrives(20_001, "so is this");
  p.arrives(20_002, "status");
  p.arrives(20_003, "from the bridge", { is_from_me: true, guid: "BRIDGE-1" });
  p.arrives(20_004, ":site:");
  p.arrives(20_005, "a reply to it", { reply_to_guid: "BRIDGE-1" });
  p.arrives(20_006, "for the site");
  await p.read(20_006);
  await until(() => p.sent().length === 2);
  expect(p.sent()).toEqual([":notes: is not in use any more.", "💬 You're talking to Website (:site:)."]);
  expect(p.inbox()).toEqual(["notes-1.jsonl", "site-20006.jsonl"]);
});

test("without the bridge, a code nobody has is answered with the ones there are", async () => {
  const p = phone();
  await p.ready();
  p.arrives(1, ":nope: hi");
  p.arrives(2, ":list:");
  await until(() => p.sent().length === 2);
  expect(p.sent()[0]).toBe("I don't know :nope:. Lane48 sessions you can text:\n:notes: Notes\n:site: Website");
  expect(p.sent()[1]).toStartWith("Lane48 sessions you can text");
  expect(p.inbox()).toEqual([]);
});

test("at most 30 texts an hour go out, and the rest wait instead of being lost", async () => {
  let time = 1_000_000;
  const sent = [];
  const folder = mkdtempSync(join(tmpdir(), "texts-"));
  const client = { call: async (method, params) => (method === "send" ? (sent.push(params.text), {}) : method === "chats.list" ? { chats: [] } : {}) };
  const make = () => createPhone({ folder, out: () => {}, other: () => true, now: () => time });
  const p = make();
  p.set({ codes: { notes: "Notes" }, handles: [ME] });
  await p.start(client);
  for (let i = 0; i < 35; i++) p.text({ id: `t${i}`, code: "notes", words: `${i}` });
  await p.idle();
  expect(sent).toHaveLength(MAX_AN_HOUR);
  p.stop();
  time += 3_600_001;
  const again = make();
  await again.start(client);
  await again.idle();
  expect(sent).toEqual(Array.from({ length: 35 }, (_, i) => `[notes] ${i}`));
});

test("the window tells a restarted process everything again, and asks for it only while it is needed", async () => {
  const calls = [];
  const told = [];
  let hear;
  let up = false;
  const line = createTextLine({
    listen: async (_, fn) => (hear = (m) => fn({ payload: JSON.stringify(m) })),
    newId: () => `r${told.length}`,
    invoke: async (name, args) => {
      calls.push(name);
      if (name === "texts_start") up = true;
      if (name === "texts_stop") up = false;
      if (name !== "texts_line") return;
      if (!up) throw new Error("Texting is starting.");
      const m = JSON.parse(args.line);
      told.push(m);
      if (m.type === "hello") queueMicrotask(() => hear({ type: "ready", handles: [ME] }));
    },
  });
  await line.sync({}, false);
  expect(calls).toEqual([]); // no session has texting on: nothing runs
  await line.sync({ notes: "Notes" }, false);
  expect(line.handles).toEqual([ME]);
  expect(told.at(-1)).toEqual({ type: "set", codes: { notes: "Notes" } });
  up = false; // it was killed: a reply given now waits
  line.send("notes", "done");
  told.length = 0;
  up = true;
  hear({ type: "ready", handles: [ME] });
  await Bun.sleep(0);
  expect(told).toMatchObject([{ type: "set" }, { type: "send", code: "notes", words: "done" }]);
  hear({ type: "taken", id: told[1].id });
  told.length = 0;
  hear({ type: "ready", handles: [ME] });
  expect(told.map((m) => m.type)).toEqual(["set"]);
  await line.sync({}, false);
  expect(told.at(-1)).toEqual({ type: "set", codes: {} });
  expect(calls.at(-1)).toBe("texts_stop");
});

test("handles are written as Messages writes them, and codes never clash with the words", () => {
  expect(normalizeHandle(" +48 600-100-200 ")).toBe("+48600100200");
  expect(normalizeHandle("0048 600 100 200")).toBe("+48600100200");
  expect(normalizeHandle("You@iCloud.com")).toBe("you@icloud.com");
  for (const bad of ["", "600100200", "you@home", null]) expect(normalizeHandle(bad)).toBe(null);
  for (const word of ["off", "list", "help", "status"]) expect(validCode(word)).toBe(false);
});
