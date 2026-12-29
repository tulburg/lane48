import { expect, test } from "bun:test";
import { lineDiff } from "../ui/engines/local/diff.js";

test("a diff keeps two lines around each change and starts a hunk after a gap", () => {
  const before = Array.from({ length: 20 }, (_, i) => `l${i + 1}`).join("\n");
  const after = before.replace("l3\n", "L3\n").replace("l18", "L18");
  expect(lineDiff(before, after)).toBe(["@@ 1", " l1", " l2", "-l3", "+L3", " l4", " l5", "@@ 16", " l16", " l17", "-l18", "+L18", " l19", " l20"].join("\n"));
});

test("a new file is all added, an unchanged one is empty, a long one is cut", () => {
  expect(lineDiff(null, "x\ny")).toBe("@@ 1\n+x\n+y");
  expect(lineDiff("same", "same")).toBe("");
  const big = lineDiff(null, Array.from({ length: 500 }, (_, i) => String(i)).join("\n"), { max: 10 });
  expect(big.split("\n")).toHaveLength(11);
  expect(big.split("\n").at(-1)).toBe("@@ 491 more lines");
});

test("an insertion in the middle is matched, not shown as a rewrite", () => {
  expect(lineDiff("a\nb\nc\nd", "a\nb\nnew\nc\nd")).toBe("@@ 1\n a\n b\n+new\n c\n d");
});
