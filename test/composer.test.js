import { expect, test } from "bun:test";
import { commandQuery, enterAction, matchCommands, mentionQuery, mentionText, rankFiles, sentMessages } from "../ui/composer.js";
import { parseMarkdown } from "../vendor/richtext.md/src/markdown.ts";

const key = (more) => enterAction({ key: "Enter", lineType: "p", ...more });

test("Enter sends from plain text and headings (D-7)", () => {
  expect(key({})).toBe("send");
  expect(key({ lineType: "h2" })).toBe("send");
  expect(key({ lineType: "quote" })).toBe("send");
});

test("Enter adds a line in lists and code blocks, and Shift+Enter always does", () => {
  for (const lineType of ["ul", "ol", "task", "code"]) expect(key({ lineType })).toBe("editor");
  expect(key({ shiftKey: true })).toBe("editor");
});

test("Cmd+Enter sends even in a list; IME input and an open emoji list keep Enter", () => {
  expect(key({ metaKey: true, lineType: "ul" })).toBe("send");
  expect(key({ ctrlKey: true, lineType: "code" })).toBe("send");
  expect(key({ isComposing: true })).toBe("editor");
  expect(key({ menuOpen: true })).toBe("editor");
  expect(enterAction({ key: "a", lineType: "p" })).toBe("editor");
});

test("@ is found at the start or after a space, not inside a word or an address", () => {
  expect(mentionQuery("@")).toEqual({ at: 0, query: "" });
  expect(mentionQuery("look at @src/ap")).toEqual({ at: 8, query: "src/ap" });
  expect(mentionQuery("mail me@home")).toBeNull();
  expect(mentionQuery("@a.js and more")).toBeNull();
});

test("/ commands only when the message is just the command", () => {
  expect(commandQuery("/")).toBe("");
  expect(commandQuery("/Ren")).toBe("ren");
  expect(commandQuery("see /usr")).toBeNull();
  expect(commandQuery("/new\nmore")).toBeNull();
  expect(matchCommands("ren").map((c) => c.id)).toEqual(["rename"]);
  expect(matchCommands("").map((c) => c.id)).toEqual(["clear", "rename", "new", "schedule"]);
});

test("files rank by name start, then name, then path, shorter first", () => {
  const paths = ["README.md", "src/", "src/app.js", "src/lib/apple.js", "test/app.test.js", "docs/map.md"];
  expect(rankFiles(paths, "app")).toEqual(["src/app.js", "src/lib/apple.js", "test/app.test.js"]);
  expect(rankFiles(paths, "SRC")).toEqual(["src/", "src/app.js", "src/lib/apple.js"]);
  expect(rankFiles(paths, "")).toEqual(["src/", "README.md"]);
  expect(rankFiles(paths, "zzz")).toEqual([]);
  expect(rankFiles(Array.from({ length: 50 }, (_, i) => `f${i}.js`), "f").length).toBe(8);
});

test("a picked path goes in as inline code, so marks in its name survive", () => {
  expect(mentionText("src/__init__.py")).toBe("`src/__init__.py` ");
  const [line] = parseMarkdown(mentionText("a/**b**.md").trim());
  expect(line).toEqual({ type: "p", text: "`a/**b**.md`" });
});

test("the Up arrow history holds only the user's messages, in order", () => {
  const items = [{ type: "user", text: "one" }, { type: "assistant", text: "reply" }, { type: "tool" }, { type: "user", text: "two" }];
  expect(sentMessages(items)).toEqual(["one", "two"]);
});
