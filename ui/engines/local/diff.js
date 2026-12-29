// A line diff for the transcript (S-25): what a change to a file did, as unified lines.
// Each line starts with "+", "-" or " "; "@@ n" starts a hunk at line n of the new file.
// Small and dependable over clever: common ends are trimmed, the middle is matched by longest common
// subsequence when it is small enough, and shown as removed then added when it is not.

const MAX_CELLS = 1_000_000; // lines before × lines after the middle may have for an exact match

function middle(a, b) {
  if (a.length * b.length > MAX_CELLS) return [...a.map((t) => ["-", t]), ...b.map((t) => ["+", t])];
  const n = a.length;
  const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) out.push([" ", a[i++]]), j++;
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push(["-", a[i++]]);
    else out.push(["+", b[j++]]);
  }
  while (i < n) out.push(["-", a[i++]]);
  while (j < m) out.push(["+", b[j++]]);
  return out;
}

export function lineDiff(before, after, { context = 2, max = 400 } = {}) {
  const a = before === null ? [] : before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const ops = [
    ...a.slice(0, start).map((t) => [" ", t]),
    ...middle(a.slice(start, a.length - end), b.slice(start, b.length - end)),
    ...a.slice(a.length - end).map((t) => [" ", t]),
  ];
  // Keep changed lines and `context` lines around them; a gap starts a new hunk.
  const keep = ops.map(() => false);
  ops.forEach(([sign], k) => {
    if (sign === " ") return;
    for (let x = Math.max(0, k - context); x <= Math.min(ops.length - 1, k + context); x++) keep[x] = true;
  });
  const lines = [];
  let line = 1; // line number in the new file
  let open = false;
  ops.forEach(([sign, t], k) => {
    if (keep[k]) {
      if (!open) lines.push(`@@ ${line}`);
      open = true;
      lines.push(sign + t);
    } else open = false;
    if (sign !== "-") line++;
  });
  if (lines.length > max) return [...lines.slice(0, max), `@@ ${lines.length - max} more lines`].join("\n");
  return lines.join("\n");
}

// What one edit_file call changed: the replaced text and two lines around it, at its line.
export function editDiff(before, at, oldText, newText) {
  return lineDiff(before, before.slice(0, at) + newText + before.slice(at + oldText.length));
}
