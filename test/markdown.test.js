import { expect, test } from "bun:test";
import { blocks, openable } from "../ui/markdown.js";

test("headings, lists, inline marks and code come out as the composer parses them", () => {
  const b = blocks("\n## Plan\n\n- one `x`\n    1. inner\n2. **two**\n\n```js\nconst a = 1;\n\n  b();\n```\n");
  expect(b.map((x) => x.type)).toEqual(["h2", "p", "ul", "ol", "ol", "p", "code"]);
  expect(b[0].inline).toEqual(["Plan"]);
  expect(b[2]).toEqual({ type: "ul", inline: ["one ", { tag: "code", text: "x" }], indent: 0 });
  expect(b[3]).toMatchObject({ type: "ol", indent: 1, n: 1 });
  expect(b[4]).toMatchObject({ type: "ol", indent: 0, n: 2, inline: [{ tag: "b", kids: ["two"] }] });
  expect(b[6]).toEqual({ type: "code", lang: "js", text: "const a = 1;\n\n  b();" }); // exact, blank line and indent kept
});

test("two code blocks in a row stay apart when text sits between them", () => {
  const b = blocks("```\na\n```\nthen\n```\nb\n```");
  expect(b.filter((x) => x.type === "code").map((x) => x.text)).toEqual(["a", "b"]);
});

test("an unfinished fence while a reply streams is already code", () => {
  expect(blocks("Here:\n```py\nprint(1)")).toEqual([
    { type: "p", inline: ["Here:"] },
    { type: "code", lang: "py", text: "print(1)" },
  ]);
});

test("HTML stays text", () => {
  expect(blocks("<img src=x onerror=alert(1)>")).toEqual([{ type: "p", inline: ["<img src=x onerror=alert(1)>"] }]);
});

test("only http, https and mailto links keep their target", () => {
  expect(["https://a.b", "http://a.b", "mailto:x@y.z", " HTTPS://A.B"].every(openable)).toBe(true);
  expect(["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "/relative", "tauri://x"].some(openable)).toBe(false);
  const [line] = blocks("[safe](https://a.b) and [bad](javascript:alert`1`)");
  expect(line.inline).toEqual([{ tag: "a", href: "https://a.b", kids: ["safe"] }, " and ", { tag: "span", kids: ["bad"] }]);
});
