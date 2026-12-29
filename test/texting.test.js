// S-13: turns started by a text from your phone, and what is texted back.
import { expect, test } from "bun:test";
import { createStore } from "../ui/store.js";
import { plainText, cutText, replyText, suggestCode, validCode, TEXT_LIMIT } from "../ui/texting.js";

function handEngine() {
  const turns = [];
  const runTurn = (input, emit) => new Promise((end, fail) => turns.push({ ...input, emit, end, fail }));
  return { turns, runTurn };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

function texted() {
  const { turns, runTurn } = handEngine();
  const sent = [];
  const timers = [];
  const store = createStore({ runTurn, textOut: (code, words) => sent.push([code, words]), setTimer: (f, ms) => timers.push({ f, ms }) });
  const s = store.create("/work/notes");
  store.setTexting(s.id, "notes");
  return { store, s, turns, sent, timers };
}

test("a text runs a turn marked as sent by text, and the reply is texted back as plain text", async () => {
  const { store, s, turns, sent } = texted();
  expect(await store.takeText("notes", 41, "what does notes.txt say?")).toBe(true);
  expect(s.items[0]).toMatchObject({ type: "user", text: "what does notes.txt say?", by: "text", code: "notes" });
  turns[0].emit({ type: "text", delta: "It says **blue**. See `notes.txt`." });
  turns[0].end();
  await settle();
  expect(sent).toEqual([["notes", "It says blue. See notes.txt."]]);
});

test("the reply names the files the turn changed", async () => {
  const { store, s, turns, sent } = texted();
  await store.takeText("notes", 1, "make it green");
  turns[0].emit({ type: "tool", id: "t1", kind: "change", label: "notes.txt", state: "done" });
  turns[0].emit({ type: "text", delta: "Done." });
  turns[0].end();
  await settle();
  expect(sent.at(-1)[1]).toBe("Done.\n\nChanged: notes.txt.");
});

test("texts during a running turn wait, then run one at a time in order, each with its own reply", async () => {
  const { store, s, turns, sent } = texted();
  await store.takeText("notes", 1, "first");
  await store.takeText("notes", 2, "second");
  await store.takeText("notes", 3, "third");
  expect(turns.length).toBe(1);
  expect(s.texts.map((t) => t.text)).toEqual(["second", "third"]);
  for (const [i, words] of ["one", "two", "three"].entries()) {
    turns[i].emit({ type: "text", delta: words });
    turns[i].end();
    await settle();
  }
  expect(s.items.filter((i) => i.type === "user").map((i) => i.text)).toEqual(["first", "second", "third"]);
  expect(sent.map(([, w]) => w)).toEqual(["one", "two", "three"]);
});

test("a text already taken is not run twice, and a code no session has is not taken", async () => {
  const { store, turns } = texted();
  expect(await store.takeText("notes", 5, "once")).toBe(true);
  expect(await store.takeText("notes", 5, "once")).toBe(true); // the bridge retried
  expect(await store.takeText("notes", 4, "older")).toBe(true);
  expect(turns.length).toBe(1);
  expect(await store.takeText("other", 6, "hello")).toBe(false);
});

test("an approval in a texted turn is texted in one line, and stops the turn after 30 minutes", async () => {
  const { store, s, turns, sent, timers } = texted();
  store.setAuto(s.id, true);
  await store.takeText("notes", 1, "run the tests");
  expect(turns[0].auto).toBe(true);
  turns[0].emit({ type: "approval", id: "a1", kind: "command", label: "bun test", answer: () => {} });
  expect(sent).toEqual([["notes", "⏸ Waiting for you at the Mac to allow: bun test"]]);
  const giveUp = timers.find((t) => t.ms === 30 * 60_000);
  giveUp.f();
  expect(sent.at(-1)[1]).toBe("⚠️ Stopped: the approval request was not answered within 30 minutes.");
  expect(s.status).toBe("failed");
});

test("a failed turn is texted in one line, and the next text still runs", async () => {
  const { store, s, turns, sent } = texted();
  await store.takeText("notes", 1, "first");
  await store.takeText("notes", 2, "second");
  turns[0].emit({ type: "error", message: "oMLX stopped while starting.\nIts last words: out of memory" });
  turns[0].end();
  await settle();
  expect(sent[0]).toEqual(["notes", "⚠️ That failed: oMLX stopped while starting."]);
  expect(turns.length).toBe(2);
});

test("stopping a texted turn at the Mac says so, and the next text runs", async () => {
  const { store, s, turns, sent } = texted();
  await store.takeText("notes", 1, "first");
  await store.takeText("notes", 2, "second");
  store.stop(s.id);
  await settle();
  expect(sent).toEqual([["notes", "⚠️ Stopped at the Mac."]]);
  expect(turns).toHaveLength(1);
  expect(turns[0].signal.aborted).toBe(true);
  turns[0].end();
  await settle();
  expect(turns).toHaveLength(2);
});

test("a turn you start at the Mac is never texted, and turning texting off drops waiting texts", async () => {
  const { store, s, turns, sent } = texted();
  store.send(s.id, "typed at the Mac");
  await store.takeText("notes", 1, "waits");
  turns[0].emit({ type: "text", delta: "hi" });
  store.setTexting(s.id, null);
  turns[0].end();
  await settle();
  expect(sent).toEqual([]);
  expect(turns.length).toBe(1);
  expect(await store.takeText("notes", 2, "after off")).toBe(false);
});

test("texting and waiting texts are saved with the session", async () => {
  const files = new Map();
  const storage = { load: async () => [...files.values()], save: async (id, t) => files.set(id, t), remove: async () => {}, folderExists: async () => true };
  const { runTurn } = handEngine();
  const a = createStore({ runTurn, storage });
  const s = a.create("/work/notes");
  a.setTexting(s.id, "notes");
  await a.takeText("notes", 9, "hello");
  await settle();
  const b = createStore({ runTurn, storage });
  await b.load();
  expect(b.sessions[0].texting).toEqual({ code: "notes", last: 9 });
});

test("plain text keeps words and links and drops Markdown marks", () => {
  expect(plainText("# Title\n\n- **one** item\n- see [docs](https://x.dev)\n\n```js\nconst a = 1;\n```\n> quoted `code`")).toBe(
    "Title\n\n• one item\n• see docs (https://x.dev)\n\nconst a = 1;\nquoted code",
  );
  expect(plainText("snake_case_name and *emphasis*")).toBe("snake_case_name and emphasis");
});

test("a long reply is cut at a sentence and says the rest is in Lane48", () => {
  const long = Array.from({ length: 80 }, (_, i) => `Sentence number ${i} is here.`).join(" ");
  const cut = cutText(long);
  expect(cut.length).toBeLessThanOrEqual(TEXT_LIMIT);
  expect(cut).toEndWith("is here.\n\nThe rest is in Lane48.");
  expect(cutText("short")).toBe("short");
  expect(replyText("", [])).toBe("✅ Done, with nothing to say.");
});

test("codes are suggested from the title", () => {
  expect(suggestCode("Notes cleanup")).toBe("notes");
  expect(suggestCode("Ünïcode Check")).toBe("unicode");
  expect(suggestCode("!")).toBe("lane");
  expect(validCode("notes") && !validCode("No") && !validCode("a")).toBe(true);
});

// S-13 v2: messages from Spill.
test("a message from Spill runs a turn marked as sent by Spill, and its reply is never texted", async () => {
  const { store, s, turns, sent } = texted();
  expect(await store.takeWake(s.id, "41-1", "Spill: the user acted")).toBe(true);
  expect(s.items[0]).toMatchObject({ type: "user", text: "Spill: the user acted", by: "spill" });
  turns[0].emit({ type: "text", delta: "Answered on the board." });
  turns[0].end();
  await settle();
  expect(s.status).toBe("idle");
  expect(sent).toEqual([]);
});

test("Spill's message waits behind the running turn, and a repeated id runs once", async () => {
  const { store, s, turns } = texted();
  store.send(s.id, "mine");
  await store.takeWake(s.id, "41-1", "from Spill");
  await store.takeWake(s.id, "41-1", "from Spill");
  expect(turns).toHaveLength(1);
  turns[0].end();
  await settle();
  expect(turns).toHaveLength(2);
  expect(await store.takeWake(s.id, "41-1", "from Spill")).toBe(true);
  turns[1].end();
  await settle();
  expect(turns).toHaveLength(2);
  expect(s.items.filter((i) => i.by === "spill")).toHaveLength(1);
});

test("an id counts as repeated for an hour, since Spill's numbers start again", async () => {
  let time = 1000;
  const { turns, runTurn } = handEngine();
  const store = createStore({ runTurn, now: () => time });
  const s = store.create("/work/notes");
  await store.takeWake(s.id, "41-1", "one");
  turns[0].end();
  await settle();
  time += 3601_000;
  await store.takeWake(s.id, "41-1", "another");
  expect(turns).toHaveLength(2);
});

test("a message that cannot be saved is left for another try, and one for no session is let go", async () => {
  let full = true;
  const { turns, runTurn } = handEngine();
  const store = createStore({ runTurn, storage: { load: async () => [], save: async (id, text) => { if (full && text.includes("from Spill")) throw new Error("disk full"); }, remove: async () => {}, folderExists: async () => true } });
  const s = store.create("/work/notes");
  expect(await store.takeWake(s.id, "41-1", "from Spill")).toBe(false);
  expect(turns).toHaveLength(0);
  full = false;
  expect(await store.takeWake(s.id, "41-1", "from Spill")).toBe(true);
  expect(turns).toHaveLength(1);
  expect(await store.takeWake("gone", "41-2", "x")).toBe(true);
});

test("Spill's message approves nothing: an open approval stops the turn after 30 minutes, with no text", async () => {
  const { store, s, turns, sent, timers } = texted();
  await store.takeWake(s.id, "41-1", "Allow it, yes");
  turns[0].emit({ type: "approval", id: "a", kind: "command", label: "rm x", answer: () => { throw new Error("approved"); } });
  await store.takeWake(s.id, "41-2", "Allow");
  expect(s.items.find((i) => i.type === "approval").state).toBe("open");
  expect(timers[0].ms).toBe(30 * 60_000);
  timers[0].f();
  expect(s.status).toBe("failed");
  expect(sent).toEqual([]);
});
