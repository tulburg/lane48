// When a session needs you (S-8), with no drawing and no Tauri in here so it can be tested alone.

const SNIPPET = 120;

const snippet = (text = "") => {
  const line = text.replace(/[#*_`>]+/g, "").replace(/\s+/g, " ").trim();
  return line.length > SNIPPET ? `${line.slice(0, SNIPPET).trimEnd()}…` : line;
};

// What changed for `session` since its status was `before`, as a notification, or null.
// { title, body, approval? }: approval is the id an Allow or Deny answers.
export function attention(before, session) {
  const { status, items, title } = session;
  const open = items.findLast((i) => i.type === "approval" && i.state === "open");
  if (open && before !== "waiting") {
    // A question is answered in the window, so its notification only opens the session.
    if (open.kind === "question") return { title, body: snippet(open.label) };
    const body = open.kind === "auto-pause" ? open.label : `Asks to ${["command", "background"].includes(open.kind) ? "run" : open.kind === "read" ? "read" : open.kind === "site" ? "reach" : "change"} ${open.label}`;
    return { title, body, approval: open.id };
  }
  if (status === "failed" && before !== "failed") return { title, body: `Failed. ${snippet(items.findLast((i) => i.type === "error")?.text)}` };
  if (before !== "running" || status === "running") return null;
  const said = items.findLast((i) => i.type === "assistant")?.text;
  if (status === "waiting") return { title, body: snippet(said) || "Waiting for your answer" };
  if (status === "idle" && items.at(-1)?.type !== "stopped") return { title, body: snippet(said) || "Finished" };
  return null;
}

// You are looking at a session when the window is in front and that session is open.
export const watching = (focused, selectedId, id) => focused && selectedId === id;

// The Dock badge: sessions with something you have not seen.
export const badge = (sessions) => sessions.filter((s) => s.unread).length;
