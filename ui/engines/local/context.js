// What is sent to the model stays inside its context window (S-28, D-30). Past SUMMARY_AT of the
// window, everything before the latest steps is summarized by the model into the system message,
// each summary building on the one before. Only when that fails, or is not enough (past TRIM_AT),
// is old tool output replaced with a short note. The system instructions, the user's latest message
// and the last steps are always sent word for word.

export const SUMMARY_AT = 0.7;
export const TRIM_AT = 0.8;
export const WORTH = 0.1; // of the window: less old work than this is not worth a summary yet
export const KEEP_STEPS = 6;
const CHARS_PER_TOKEN = 4;
const SUMMARY_HEADING = "\n\nEarlier work in this session, summarized (the user does not see this):\n";

// A picture a tool gave (S-34). It is sent as a user message, but the user did not write it.
export const PICTURE_FROM_TOOL = "[Lane48: the picture browser_look gave, not a message from the user.]";
export const isPicture = (m) => m.role === "user" && /^\[Lane48: (the picture browser_look gave|a check), not a message from the user\.\]/.test(textOf(m.content));

// Learned from a server's "> 65536 maximum context length" error, for servers that do not report it.
const learned = new Map();
export const isContextError = (said = "") => /context_length_exceeded|maximum context length|prompt is too long|context window/i.test(said);
export function learnWindow(key, said = "") {
  const m = /(\d[\d,]*)\s*maximum context length/i.exec(said) ?? /maximum context length (?:is |of )?(\d[\d,]*)/i.exec(said);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  learned.set(key, n);
  return n;
}
export const learnedWindow = (key) => learned.get(key) ?? null;

// A picture counts as what it costs the model, about 1,500 tokens, not as the length of its data.
const PICTURE_SIZE = "x".repeat(6000);
export const tokensOf = (x) => Math.ceil((typeof x === "string" ? x : JSON.stringify(x, (key, value) => (key === "url" && typeof value === "string" && value.startsWith("data:image/") ? PICTURE_SIZE : value))).length / CHARS_PER_TOKEN);

// The request's size: the prompt tokens the server counted last time (for the first `count`
// messages), plus an estimate for what was added since. With nothing counted yet, all estimated.
// `density` corrects the estimate, since numbers and code take more tokens than prose.
export function measure(chat, tools, last, density = 1) {
  if (last?.prompt && last.count <= chat.length) return last.prompt + Math.ceil(tokensOf(chat.slice(last.count)) * density);
  return Math.ceil((tokensOf(chat) + tokensOf(tools ?? [])) * density);
}
// The size a server gave when it refused a request ("66290 tokens > 65536 maximum"), or null.
export const refusedSize = (said = "") => Number(/(\d[\d,]*) tokens\s*>/i.exec(said)?.[1].replace(/,/g, "")) || null;

// Where the last `steps` steps start: each step is an assistant message that called tools. 1 when
// there are fewer.
export function stepsFrom(chat, steps = KEEP_STEPS) {
  let seen = 0;
  for (let k = chat.length - 1; k > 0; k--) {
    if (chat[k].role === "assistant" && chat[k].tool_calls?.length && ++seen === steps) return k;
  }
  return 1;
}

// The tool and target of each call, by id, so a removed output can say what it was.
function callsById(chat) {
  const calls = new Map();
  for (const m of chat) {
    for (const c of m.tool_calls ?? []) {
      let args = {};
      try {
        args = JSON.parse(c.function.arguments || "{}");
      } catch {}
      const target = args.path ?? args.command ?? args.query ?? args.url ?? args.task ?? args.find ?? args.text ?? args.choice ?? args.number ?? args.key ?? "";
      calls.set(c.id, `${c.function.name}${target ? ` ${String(target).slice(0, 120)}` : ""}`);
    }
  }
  return calls;
}

const REMOVED = /^\[Output of .* removed to save room/;

// Old tool output, before message `from`, becomes one line. Returns how many were removed.
export function trim(chat, from) {
  const calls = callsById(chat);
  let removed = 0;
  for (let k = 1; k < from; k++) {
    const m = chat[k];
    if (m.role !== "tool" || typeof m.content !== "string" || m.content.length < 200 || REMOVED.test(m.content)) continue;
    m.content = `[Output of ${calls.get(m.tool_call_id) ?? "a tool"} removed to save room. Call the tool again if you need it.]`;
    removed++;
  }
  return removed;
}

const READS = /^(read_file|list_folder|search_files|search_web|fetch_page|browser_read|browser_open|browser_recall|read_background|read_skill_file)\b/;
// The latest step alone can be too much, when one reply asks for many things. From its last result
// back, a read is left out with a note to ask again, and any other output keeps its start and end,
// until `fits`. Its first result always stays.
export function holdBack(chat, fits) {
  const calls = callsById(chat);
  const from = stepsFrom(chat, 1);
  for (let k = chat.length - 1; k > from + 1 && !fits(); k--) {
    const m = chat[k];
    if (m.role !== "tool" || typeof m.content !== "string" || m.content.length < 1500) continue;
    const call = calls.get(m.tool_call_id) ?? "a tool";
    m.content = READS.test(call) ? `[Output of ${call} left out: too much at once. Call the tool again for it, a few at a time.]` : ends(m.content, 600, 600);
  }
}

const textOf = (content) => (typeof content === "string" ? content : Array.isArray(content) ? content.filter((p) => p.type === "text").map((p) => p.text).join("\n") : "");
const cut = (s, n) => (s.length <= n ? s : `${s.slice(0, n)} [cut]`);
// Long output keeps its start and its end, where results and errors usually are.
const ends = (s, start, end) => (s.length <= start + end ? s : `${s.slice(0, start)}\n[middle cut]\n${s.slice(-end)}`);

// The older part of the conversation as text for the summary request, at most `budget` characters;
// when too long, the oldest part goes first, since the newest is closest to what is going on now. The
// summary before it is never cut: nothing else holds what it says.
export function render(messages, previous, budget) {
  const calls = callsById(messages);
  const lines = [];
  for (const m of messages) {
    if (isPicture(m)) continue;
    if (m.role === "user") lines.push(`User: ${cut(textOf(m.content), 4000)}`);
    else if (m.role === "assistant") {
      const said = textOf(m.content);
      if (said) lines.push(`Assistant: ${cut(said, 4000)}`);
      for (const c of m.tool_calls ?? []) lines.push(`Assistant called ${calls.get(c.id)}`);
    } else if (m.role === "tool") lines.push(`Result of ${calls.get(m.tool_call_id) ?? "a tool"}: ${calls.get(m.tool_call_id)?.startsWith("browser_") ? ends(textOf(m.content), 3000, 1000) : ends(textOf(m.content), 1000, 700)}`);
  }
  let text = lines.join("\n\n");
  if (text.length > budget) text = `[Older part cut]\n${text.slice(text.length - budget)}`;
  return previous ? `Summary of the work before this:\n${previous}\n\n${text}` : text;
}

export const SUMMARY_PROMPT =
  "You keep a coding agent's working memory. Summarize the work below so the agent can carry on without it. Write plain text with these parts: the user's goal and requests; what was done; files read and what matters in them; files changed and how; commands run and their results; findings and decisions; what is left to do. Keep exact paths, names, numbers and error messages. Keep each fact read on a web page together with the address of that page, and never complete a fact that is missing. When the work begins with an earlier summary, carry over what it says that still matters. Leave out anything that no longer matters. Do not add anything that is not in the work below.";

// The compacted chat: the instructions with the summary added, the user's latest message, and the
// messages from `from` on. `covers`: how many of the `history` messages the summary now stands for.
export function compacted(chat, from, summary, history) {
  const base = baseOf(chat[0].content);
  const latest = chat.findLastIndex((m) => m.role === "user" && !isPicture(m));
  const out = [{ ...chat[0], content: base + SUMMARY_HEADING + summary }];
  if (latest > 0 && latest < from) out.push(chat[latest]);
  out.push(...chat.slice(from));
  // History messages sit at 1..history; the last of them is the user's latest message, kept.
  const covers = Math.max(0, Math.min(from - 1, history) - (history < from ? 1 : 0));
  return { chat: out, covers };
}

export const baseOf = (system) => (typeof system === "string" && system.includes(SUMMARY_HEADING) ? system.slice(0, system.indexOf(SUMMARY_HEADING)) : system);
export const summaryOf = (system) => (typeof system === "string" && system.includes(SUMMARY_HEADING) ? system.slice(system.indexOf(SUMMARY_HEADING) + SUMMARY_HEADING.length) : "");
export const withSummary = (system, summary) => (summary ? baseOf(system) + SUMMARY_HEADING + summary : system);
