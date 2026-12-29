// S-28: what the context fill ring beside the model name says. The state comes from the same two
// thresholds the compaction uses, read from context.js, so the ring cannot claim a state the code
// is not in, and changing a threshold there changes the ring with it.

import { SUMMARY_AT, TRIM_AT } from "./engines/local/context.js";

// The state of a size against a window: "far" below SUMMARY_AT, "near" from there (the summary is
// next), "full" from TRIM_AT (old output is about to be trimmed). Null when there is nothing to
// measure against, so the session shows no ring.
export function fillState(size, limit) {
  if (!Number.isFinite(size) || !Number.isFinite(limit) || limit <= 0 || size < 0) return null;
  if (size >= limit * TRIM_AT) return "full";
  if (size >= limit * SUMMARY_AT) return "near";
  return "far";
}

// What the ring shows: how far round it goes, the numbers beside the model name, and the words for
// a hover and for a screen reader, which name the state as well.
export function fillWords(size, limit) {
  const state = fillState(size, limit);
  if (!state) return null;
  const share = Math.min(1, Math.max(0, size / limit));
  const words = `${Math.round(share * 100)}% of ${limit.toLocaleString("en-US")}`;
  const stateWords = state === "full" ? "old output is trimmed next" : state === "near" ? "earlier work is summarized next" : "";
  return { state, share, words, title: stateWords ? `${words} — ${stateWords}` : words };
}
