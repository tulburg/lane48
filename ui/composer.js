// The composer's rules, apart from the DOM so they can be tested: which key sends, what an `@` or
// `/` asks for, and how files are ranked for what was typed.

const KEEPS_ENTER = new Set(["ul", "ol", "task", "code"]); // Enter adds a line in these (D-7)

// What a key press in the composer does: "send", or "editor" to leave it to RichText.md.
export function enterAction({ key, shiftKey, metaKey, ctrlKey, altKey, isComposing, lineType, menuOpen }) {
  if (key !== "Enter" || isComposing || menuOpen || altKey) return "editor";
  if (metaKey || ctrlKey) return "send";
  if (shiftKey || KEEPS_ENTER.has(lineType)) return "editor";
  return "send";
}

// `@name` right before the caret, at the start or after a space: { at, query } or null.
export function mentionQuery(before) {
  const m = /(^|\s)@([^\s@`]*)$/.exec(before);
  return m ? { at: m.index + m[1].length, query: m[2] } : null;
}

// `/word` as the whole message so far: the command query, or null.
export function commandQuery(markdown) {
  const m = /^\/([a-z]*)$/i.exec(markdown);
  return m ? m[1].toLowerCase() : null;
}

export const COMMANDS = [
  { id: "clear", name: "clear", label: "Clear the draft" },
  { id: "rename", name: "rename", label: "Rename this session" },
  { id: "new", name: "new", label: "New session" },
  { id: "schedule", name: "schedule", label: "Schedule a message" },
];

export const matchCommands = (query) => COMMANDS.filter((c) => c.name.startsWith(query) || c.label.toLowerCase().includes(query));

// Files for an `@` query: names starting with it first, then names containing it, then paths
// containing it; shorter paths first within each. An empty query lists the top of the folder.
export function rankFiles(paths, query, limit = 8) {
  const q = query.toLowerCase();
  const scored = [];
  for (const path of paths) {
    const p = path.toLowerCase();
    const name = p.replace(/\/$/, "").split("/").at(-1);
    let score;
    if (!q) score = p.replace(/\/$/, "").includes("/") ? -1 : 0;
    else if (name.startsWith(q)) score = 0;
    else if (name.includes(q)) score = 1;
    else if (p.includes(q)) score = 2;
    else score = -1;
    if (score >= 0) scored.push([score, path.length, path]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2].localeCompare(b[2]));
  return scored.slice(0, limit).map((s) => s[2]);
}

// The path as the message carries it: inline code, so Markdown marks in names stay as written.
export const mentionText = (path) => `\`${path.replaceAll("`", "")}\` `;

// The user's messages in a session, newest last, for the Up arrow.
export const sentMessages = (items) => items.filter((i) => i.type === "user").map((i) => i.text);
