// The one status indicator under the messages (S-19). A wait shows the ring only when nothing else
// in the timeline already shows progress: a running tool has its own state, text shows itself,
// an open approval waits for you, and live thinking carries its own ring.
export const RING_AFTER = 400; // ms: a shorter wait shows nothing

export function waitingOn(items, busy) {
  if (!busy) return false;
  const last = items.at(-1);
  if (!last || last.type === "user") return true;
  if (last.type === "tool") return last.state !== "running";
  if (last.type === "approval") return last.state !== "open";
  return false; // text or thinking is on screen
}

// Whether the ring is visible `now`, given when the wait began (null when there is no wait).
export const ringShown = (since, now) => since !== null && now - since >= RING_AFTER;
