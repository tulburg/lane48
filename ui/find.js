// Finding words across sessions (S-10), with no drawing in here so it can be tested alone.

const AROUND = 48; // characters of context on each side of a match

const plain = (text) => text.replace(/\s+/g, " ");

// { before, match, after } around the first match of `q` in `text`, or null.
export function snippet(text, q) {
  const flat = plain(text);
  const at = flat.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return null;
  const start = Math.max(0, at - AROUND);
  const end = Math.min(flat.length, at + q.length + AROUND);
  return {
    before: (start > 0 ? "…" : "") + flat.slice(start, at).trimStart(),
    match: flat.slice(at, at + q.length),
    after: flat.slice(at + q.length, end).trimEnd() + (end < flat.length ? "…" : ""),
  };
}

// Matches in titles and in what you and the agent said, newest session first and, within one
// session, latest message first. `index` is the item's place in the session, or -1 for its title.
export function search(sessions, query, { only = null, limit = 40 } = {}) {
  const q = query.trim();
  if (!q) return [];
  const results = [];
  for (const s of sessions) {
    if (only && s.id !== only) continue;
    const title = only ? null : snippet(s.title, q);
    if (title) results.push({ session: s.id, title: s.title, index: -1, role: "title", ...title });
    for (let i = s.items.length - 1; i >= 0; i--) {
      const item = s.items[i];
      if (item.type !== "user" && item.type !== "assistant") continue;
      const hit = snippet(item.text, q);
      if (hit) results.push({ session: s.id, title: s.title, index: i, role: item.type, ...hit });
    }
    if (results.length >= limit) break;
  }
  return results.slice(0, limit);
}
