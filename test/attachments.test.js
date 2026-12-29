import { expect, test } from "bun:test";
import { mkdtemp, mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { admit, cannotSend, MAX_BYTES, refusalText } from "../ui/attachments.js";
import { content } from "../ui/engines/local/agent.js";
import { createEngine } from "../ui/engines/fake/engine.js";
import { createStore } from "../ui/store.js";

const png = { name: "shot.png", type: "image/png", path: ".lane48/attachments/shot.png", size: 5, copied: true };
const log = { name: "run.log", type: "text/plain", path: "run.log", size: 9, copied: false };

test("over 20 MB, or past 10 files, a file is left out with its name and the reason", () => {
  const ten = Array.from({ length: 9 }, (_, i) => ({ path: `f${i}` }));
  const { accepted, refused } = admit(ten, [{ name: "big.mov", size: 30 * 1024 * 1024 }, { name: "ok.txt", size: 10 }, { name: "late.txt", size: 10 }]);
  expect(accepted.map((f) => f.name)).toEqual(["ok.txt"]);
  expect(refusalText(refused)).toBe("Left out big.mov: it is over 20 MB (30.0 MB). Left out late.txt: a message takes up to 10 files.");
  expect(admit([], [{ name: "edge", size: MAX_BYTES }]).accepted).toHaveLength(1);
  expect(admit([], [{ name: "dropped by path" }]).accepted).toHaveLength(1); // its size is checked when copied
});

test("a model that cannot read images is named before sending, not after", () => {
  expect(cannotSend([png], { name: "Text only", images: false })).toBe("Text only cannot read images. Remove the image to send, or switch to a model that reads them.");
  expect(cannotSend([log], { name: "Text only", images: false })).toBeNull();
  expect(cannotSend([png], { name: "Qwen4", images: true })).toBeNull();
});

test("attachments wait with the draft, survive a restart, and go with the message", async () => {
  const files = new Map();
  const storage = { load: async () => [...files.values()], save: async (id, t) => void files.set(id, t), remove: async () => {}, folderExists: async () => true };
  let seen = null;
  const engine = createEngine({ wordMs: 0, toolMs: 0 });
  const runTurn = (input, emit) => ((seen = input.messages), engine.startTurn(input, emit));
  const before = createStore({ runTurn, storage });
  const s = before.create("/work/a");
  before.setAttachments(s.id, [png]);
  await new Promise((r) => setTimeout(r, 5));

  const after = createStore({ runTurn, storage });
  await after.load();
  const back = after.sessions[0];
  expect(back.attachments).toEqual([png]);
  expect(await after.send(back.id, "")).toBe(true); // attachments alone are a message
  expect(back.title).toBe("shot.png");
  expect(back.attachments).toEqual([]);
  expect(back.items[0]).toMatchObject({ type: "user", text: "", attachments: [png] });
  expect(seen).toEqual([{ role: "user", text: "", attachments: [{ name: "shot.png", type: "image/png", path: ".lane48/attachments/shot.png" }] }]);
  expect(back.items.at(-1).text).toContain("You attached .lane48/attachments/shot.png (image/png)");
});

test("the model gets text files inline, images as images, and others by name", async () => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "lane48-attach-")));
  const outside = await realpath(await mkdtemp(join(tmpdir(), "lane48-out-")));
  await mkdir(join(folder, ".lane48/attachments"), { recursive: true });
  await writeFile(join(folder, "run.log"), "line one");
  await writeFile(join(folder, ".lane48/attachments/shot.png"), Buffer.from([1, 2, 3]));
  await writeFile(join(folder, "data.bin"), Buffer.from([0, 1]));
  await writeFile(join(outside, "secret.txt"), "secret");
  await symlink(outside, join(folder, "away"));
  const message = {
    text: "look",
    attachments: [log, png, { name: "data.bin", type: "application/octet-stream", path: "data.bin" }, { name: "secret.txt", type: "text/plain", path: "away/secret.txt" }, { name: "gone", type: "text/plain", path: "gone.txt" }],
  };

  const [words, picture] = await content(folder, message, true);
  expect(words.text).toContain("look\n\n[Attached run.log]\n```\nline one\n```");
  expect(words.text).toContain("[Attached image .lane48/attachments/shot.png, shown below.]");
  expect(words.text).toContain("[Attached data.bin (application/octet-stream). Read it with your tools if you need it.]");
  expect(words.text).toContain("[Attached away/secret.txt, which is outside the folder, so it was left out.]");
  expect(words.text).not.toContain("secret\n");
  expect(words.text).toContain("[Attached gone.txt, which could not be read.");
  expect(picture).toEqual({ type: "image_url", image_url: { url: "data:image/png;base64,AQID" } });

  const textOnly = await content(folder, { text: "look", attachments: [png] }, false);
  expect(textOnly).toBe("look\n\n[Attached .lane48/attachments/shot.png (image/png). Read it with your tools if you need it.]");
  expect(await content(folder, { text: "plain" }, true)).toBe("plain");
});
