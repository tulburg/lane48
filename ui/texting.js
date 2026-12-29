// S-13. What a session texts you: its reply as plain text, cut to fit a text, and one line notices.

export const TEXT_LIMIT = 1500; // characters; longer replies are cut at a sentence
const REST = "The rest is in Lane48.";

// Markdown made readable as a plain text: the marks go, the words and links stay.
export function plainText(md) {
  const lines = [];
  let fence = false;
  for (const raw of String(md ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fence = !fence;
      continue;
    }
    if (fence) {
      lines.push(raw);
      continue;
    }
    let line = raw
      .replace(/^\s{0,3}#{1,6}\s+/, "")
      .replace(/^\s{0,3}>\s?/, "")
      .replace(/^(\s*)[-*+]\s+\[( |x|X)\]\s+/, (_, s, x) => `${s}${x === " " ? "☐" : "☑"} `)
      .replace(/^(\s*)[-*+]\s+/, "$1• ")
      .replace(/^\s{0,3}([-*_]\s*){3,}$/, "");
    line = line
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, (_, t, u) => (t === u ? u : `${t} (${u})`))
      .replace(/`([^`]+)`/g, "$1")
      .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2")
      .replace(/(^|[\s(])\*(?=\S)([^*]+?)(?<=\S)\*(?=[\s).,;:!?]|$)/g, "$1$2")
      .replace(/~~(.+?)~~/g, "$1");
    lines.push(line);
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// At most `limit` characters, cut after a sentence when one ends late enough, and saying so.
export function cutText(text, limit = TEXT_LIMIT) {
  if (text.length <= limit) return text;
  const room = text.slice(0, limit - REST.length - 2);
  const ends = [...room.matchAll(/[.!?…](?=\s)|\n/g)].map((m) => m.index + 1);
  const at = ends.findLast((i) => i > room.length / 2) ?? room.lastIndexOf(" ");
  return `${room.slice(0, at > 0 ? at : room.length).trimEnd()}\n\n${REST}`;
}

// The text for a finished turn: what the agent said, and the files it changed.
export function replyText(said, changed = []) {
  const parts = [];
  const words = plainText(said);
  if (words) parts.push(words);
  if (changed.length) parts.push(`Changed: ${changed.join(", ")}.`);
  return cutText(parts.join("\n\n") || "✅ Done, with nothing to say.");
}

const firstLine = (s) => String(s ?? "").split("\n").find((l) => l.trim())?.trim() ?? "";
const short = (s, n = 200) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export const failedText = (why) => `⚠️ That failed: ${short(firstLine(why) || "the turn stopped with an error")}`;
export const stoppedText = (why) => (why ? `⚠️ Stopped: ${short(firstLine(why))}` : "⚠️ Stopped at the Mac.");
export const waitingText = (label) => `⏸ Waiting for you at the Mac to allow: ${short(firstLine(label))}`;
export const askingText = (question) => `⏸ Waiting for your answer at the Mac: ${short(firstLine(question))}`;

// A code suggested from a session's title: its first word, in letters and digits, 2 to 12 long.
export function suggestCode(title) {
  const words = String(title ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9\s]/g, "")
    .split(/\s+/)
    .filter(Boolean);
  const code = (words.find((w) => w.length >= 2) ?? words.join("")).slice(0, 12);
  return code.length >= 2 ? code : "lane";
}

// Words that already mean something in a text.
export const RESERVED = ["off", "list", "help", "status", "bridge", "claude"];
export const validCode = (code) => /^[a-z0-9]{2,12}$/.test(code) && !RESERVED.includes(code);

// Your phone number or Apple ID as Messages writes it: "+48 600-100-200" is "+48600100200". Null when
// it is neither.
export function normalizeHandle(words) {
  const s = String(words ?? "").trim();
  if (s.includes("@")) return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(s) ? s.toLowerCase() : null;
  const digits = s.replace(/[^\d+]/g, "").replace(/^00/, "+");
  return /^\+\d{7,15}$/.test(digits) ? digits : null;
}

// The one thing texting still needs, and what to do about it.
export const missingText = (missing) =>
  ({
    imsg: "Texting needs imsg, which is not on this Mac. Install it with Homebrew: brew install steipete/tap/imsg",
    access: "imsg cannot read Messages yet. In System Settings, open Privacy & Security, Full Disk Access, and turn on imsg.",
    messages: "imsg may not send texts yet. In System Settings, open Privacy & Security, Automation, and allow imsg to use Messages.",
    handle: "Add your phone number or Apple ID, so Lane48 knows which texts are yours.",
  })[missing] ?? null;
