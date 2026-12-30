// The shape of the transcript (S-25), with no drawing in here so it can be tested alone.
//
// Items split into exchanges: each of your messages and everything that came after it.
//
// Within an exchange, each visible assistant message closes the preceding activity group.
// One status describes the whole turn, independently of the groups you have expanded.

export function layout(items, { busy = false } = {}) {
  const exchanges = [];
  for (let k = 0; k < items.length; k++) {
    if (!exchanges.length || items[k].type === "user") exchanges.push({ at: k, end: k });
    exchanges.at(-1).end = k + 1;
  }
  return exchanges.map(({ at, end }, x) => ({ at, entries: turnEntries(items, at, end, busy && x === exchanges.length - 1) }));
}

function turnEntries(items, at, end, live) {
  const start = items[at].type === "user" ? at + 1 : at;
  const entries = start > at ? [{ item: at }] : [];
  const terminal = items[end - 1];
  const activity = items.slice(start, end);
  const toolIndex = activity.findLastIndex((item) => item.type === "tool");
  const lastTool = toolIndex < 0 ? -1 : start + toolIndex;
  const waiting = live && activity.some((i) => i.type === "approval" && i.state === "open");
  const status = live ? (waiting ? "waiting" : lastTool >= 0 ? "working" : "thinking")
    : terminal.type === "stopped" ? "stopped" : terminal.type === "error" ? "failed" : "done";
  // Cut off by the queued message right below it (S-21): that message says so.
  const steered = terminal.type === "stopped" && terminal.steered && end < items.length;
  const showStatus = !steered && (live || lastTool >= 0 || status === "stopped" || status === "failed");
  let from = start;
  for (let k = start; k < end; k++) {
    if (items[k].type !== "assistant") continue;
    addActivity(entries, items, from, k, lastTool);
    if (!live && showStatus && k === end - 1) entries.push({ status });
    entries.push({ item: k });
    from = k + 1;
  }
  if (from < end || live) {
    addActivity(entries, items, from, end, lastTool);
    if (showStatus && !(live && lastTool < 0 && terminal.type === "assistant")) entries.push({ status });
  }
  return entries;
}

function addActivity(entries, items, from, end, lastTool) {
  const steps = [];
  const aside = [];
  for (let k = from; k < end; k++) {
    const item = items[k];
    if (item.type === "stopped") continue; // the terminal status carries it
    const fold = item.type === "thinking" ||
      (item.type === "approval" && item.state !== "open") ||
      (item.type === "tool" && item.kind !== "todos" && !(item.state === "failed" && k === lastTool) &&
        !(item.state === "running" && ["background", "helper", "mcp"].includes(item.kind)));
    (fold ? steps : aside).push(k);
  }
  const tools = steps.filter((k) => items[k].type === "tool").map((k) => items[k]);
  if (steps.length && lastTool >= 0) {
    entries.push(...aside.filter((k) => k < steps[0]).map((item) => ({ item })), {
      group: `step-${from}`, steps, tools: tools.length,
      words: tools.length === 0 ? "Thought" : tools.length === 1 ? stepWords(tools[0]) : groupWords(tools),
      kind: tools.at(-1)?.kind ?? "thinking",
    });
    entries.push(...aside.filter((k) => k > steps[0]).map((item) => ({ item })));
  } else {
    entries.push(...steps.concat(aside).sort((a, b) => a - b).map((item) => ({ item })));
  }
}

const VERB = { read: "Read", change: "Edited", command: "Ran", background: "Started", stop: "Stopped", watch: "Set a watch on", helper: "Delegated", "search-web": "Searched the web for", page: "Opened", browser: "Browser:", compact: "Compacted" };

// "Read src/retry.js": the turn line while it holds one step.
export function stepWords(step) {
  const label = /^\.\/?$/.test(step.label ?? "") ? "this folder" : step.label;
  return `${VERB[step.kind] ?? "Used"} ${label ?? "a tool"}`;
}

const COUNT = {
  read: (n) => `read ${n} ${n === 1 ? "file" : "files"}`,
  change: (n) => `edited ${n} ${n === 1 ? "file" : "files"}`,
  command: (n) => `ran ${n} ${n === 1 ? "command" : "commands"}`,
  background: (n) => `started ${n} ${n === 1 ? "process" : "processes"}`,
  stop: (n) => `stopped ${n} ${n === 1 ? "process" : "processes"}`,
  watch: (n) => `set ${n} ${n === 1 ? "watch" : "watches"}`,
  helper: (n) => `delegated ${n} ${n === 1 ? "task" : "tasks"}`,
  mcp: (n) => `called ${n} MCP ${n === 1 ? "tool" : "tools"}`,
  "search-web": (n) => (n === 1 ? "searched the web" : `searched the web ${n} times`),
  page: (n) => `opened ${n} ${n === 1 ? "page" : "pages"}`,
  browser: (n) => `took ${n} browser ${n === 1 ? "step" : "steps"}`,
  compact: (n) => (n === 1 ? "compacted earlier work" : `compacted earlier work ${n} times`),
};

// "Read 4 files, changed 1 file, ran 3 commands, 1 failed": every step of the run, in the order
// each kind first appeared.
export function groupWords(steps) {
  const counts = new Map();
  let failed = 0;
  for (const s of steps) {
    if (s.type !== "tool") continue;
    counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
    if (s.state === "failed") failed++;
  }
  const parts = [...counts].map(([kind, n]) => (COUNT[kind] ?? ((m) => `used ${m} ${m === 1 ? "tool" : "tools"}`))(n));
  if (failed) parts.push(`${failed} failed`);
  const words = parts.join(", ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// "Thought for 6 s", or "Thought" when it was not timed (sessions from before S-25).
export function thoughtWords(item, live) {
  if (live) return "Thinking";
  if (!item.ms) return "Thought";
  const s = Math.max(1, Math.round(item.ms / 1000));
  return s < 60 ? `Thought for ${s} s` : `Thought for ${Math.floor(s / 60)} min ${s % 60} s`;
}

// A command's output starts with how it ended ("Exit code 1." or "Stopped after 120 seconds.").
export function exitOf(output = "") {
  const first = output.split("\n", 1)[0];
  const code = /^Exit code (-?\d+|null)\.$/.exec(first);
  if (code) return { code: code[1] === "null" ? null : Number(code[1]), how: first.slice(0, -1), rest: output.slice(first.length + 1) };
  if (/^Stopped after \d+ seconds\.$/.test(first)) return { code: null, how: first.slice(0, -1), rest: output.slice(first.length + 1) };
  return { code: undefined, how: "", rest: output };
}
