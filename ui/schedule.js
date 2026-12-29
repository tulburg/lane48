// Schedules (S-9), with no drawing and no Tauri in here so it can be tested alone.
//
// A rule is { kind: "once", at } | { kind: "days", days: [0..6], time: "HH:MM" } | { kind: "hours", every, from }.
// Times are milliseconds; days count from Sunday as 0, like Date.getDay().

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = [1, 2, 3, 4, 5];

const DAY = "(?:sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day)?s?";
const TIME = "(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?";
const REST = "(?:\\s*[:,]\\s*|\\s+|$)([\\s\\S]*)";

const pad = (n) => String(n).padStart(2, "0");
const dayIndex = (word) => DAY_NAMES.findIndex((d) => d.startsWith(word.replace(/s$/, "").slice(0, 3)));

function clock(h, m, ampm) {
  let hour = Number(h);
  const minute = Number(m ?? 0);
  if (ampm === "pm" && hour < 12) hour += 12;
  if (ampm === "am" && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  return `${pad(hour)}:${pad(minute)}`;
}

function at(date, time) {
  const [h, m] = time.split(":").map(Number);
  const d = new Date(date);
  d.setHours(h, m, 0, 0);
  return d.getTime();
}

function dayList(text) {
  const t = text.trim();
  if (/^(day|days)$/.test(t)) return [0, 1, 2, 3, 4, 5, 6];
  if (/^weekdays?$/.test(t)) return WEEKDAYS;
  if (/^weekends?$/.test(t)) return [0, 6];
  const days = t.split(/\s*(?:,|\band\b|&)\s*/).filter(Boolean).map(dayIndex);
  return days.length && !days.includes(-1) ? [...new Set(days)].sort() : null;
}

// Reads the start of `text` as a time in plain words. Returns { rule, message } with the rest of the
// text as the message, or null when the start is not a time it knows.
export function parseWhen(text, now = Date.now()) {
  const t = text.trim().toLowerCase();
  const original = text.trim();
  const rest = (m) => original.slice(m[0].length - m.at(-1).length).trim();
  let m;

  if ((m = t.match(new RegExp(`^in\\s+(\\d+)\\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d)\\b${REST}`)))) {
    const unit = m[2].startsWith("m") ? MINUTE : m[2].startsWith("h") ? HOUR : 24 * HOUR;
    const n = Number(m[1]);
    if (!n) return null;
    return { rule: { kind: "once", at: Math.ceil((now + n * unit) / MINUTE) * MINUTE }, message: rest(m) };
  }
  if ((m = t.match(new RegExp(`^every\\s+(\\d+)\\s*(hours?|hrs?|h)\\b${REST}`)))) {
    const every = Number(m[1]);
    if (!every || every > 24 * 7) return null;
    return { rule: { kind: "hours", every, from: Math.ceil(now / MINUTE) * MINUTE }, message: rest(m) };
  }
  const daysWords = `((?:${DAY}|days?|weekdays?|weekends?)(?:\\s*(?:,|and|&)\\s*${DAY})*)`;
  if ((m = t.match(new RegExp(`^(?:every|each|on)\\s+${daysWords}\\s+at\\s+${TIME}${REST}`))) || (m = t.match(new RegExp(`^(daily)\\s+at\\s+${TIME}${REST}`)))) {
    // "on friday" is once; "on fridays", "every friday" and "daily" repeat.
    const once = t.startsWith("on ") && !/(days|weekdays|weekends)\b/.test(m[1]);
    const days = m[1] === "daily" ? [0, 1, 2, 3, 4, 5, 6] : dayList(m[1]);
    const time = clock(m[2], m[3], m[4]);
    if (!once) {
      if (!days || !time) return null;
      return { rule: { kind: "days", days, time }, message: rest(m) };
    }
  }
  if ((m = t.match(new RegExp(`^(?:(today|tomorrow)\\s+|on\\s+(\\d{4}-\\d{2}-\\d{2}|${DAY})\\s+)?at\\s+${TIME}${REST}`)))) {
    const time = clock(m[3], m[4], m[5]);
    if (!time) return null;
    const base = new Date(now);
    if (m[1] === "tomorrow") base.setDate(base.getDate() + 1);
    let when;
    if (m[2] && /^\d{4}-/.test(m[2])) {
      const [y, mo, d] = m[2].split("-").map(Number);
      when = at(new Date(y, mo - 1, d), time);
    } else if (m[2]) {
      const day = dayIndex(m[2]);
      if (day < 0) return null;
      base.setDate(base.getDate() + ((day - base.getDay() + 7) % 7));
      when = at(base, time);
      if (when <= now) when = at(new Date(base.getTime() + 7 * 24 * HOUR), time);
    } else {
      when = at(base, time);
      if (when <= now && !m[1]) when = at(new Date(base.getTime() + 24 * HOUR), time); // "at 9:00" means the next 9:00
    }
    if (when <= now) return null;
    return { rule: { kind: "once", at: when }, message: rest(m) };
  }
  return null;
}

// The next time a rule fires after `after`, or null when it never will again.
export function nextTime(rule, after) {
  if (rule.kind === "once") return rule.at > after ? rule.at : null;
  if (rule.kind === "hours") {
    const step = rule.every * HOUR;
    const n = Math.max(1, Math.floor((after - rule.from) / step) + 1);
    return rule.from + n * step;
  }
  const d = new Date(after);
  for (let i = 0; i < 8; i++) {
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
    const when = at(day, rule.time);
    if (rule.days.includes(day.getDay()) && when > after) return when;
  }
  return null;
}

function dayWords(days) {
  const key = [...days].sort().join();
  if (key === "0,1,2,3,4,5,6") return "day";
  if (key === "1,2,3,4,5") return "weekday";
  if (key === "0,6") return "Saturday and Sunday";
  const names = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => LONG[d]);
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

// A short date and time: "today at 15:30", "tomorrow at 09:00", "Fri 20 Dec at 10:00".
export function when(ms, now = Date.now()) {
  const d = new Date(ms);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const today = new Date(now);
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(today.getFullYear(), today.getMonth(), today.getDate())) / (24 * HOUR));
  if (days === 0) return `today at ${time}`;
  if (days === 1) return `tomorrow at ${time}`;
  return `${SHORT[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} at ${time}`;
}

// The rule said back as a sentence, so it can be checked before it is saved.
export function describe(rule, now = Date.now()) {
  if (rule.kind === "once") return `Once, ${when(rule.at, now)}`;
  if (rule.kind === "hours") return rule.every === 1 ? "Every hour" : `Every ${rule.every} hours`;
  return `Every ${dayWords(rule.days)} at ${rule.time}`;
}

// A clock time for the sidebar: "09:00".
export const clockTime = (ms) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

// `/schedule every weekday at 9:00 check the build` in the composer: the time and the message.
export function scheduleCommand(markdown, now = Date.now()) {
  const m = markdown.match(/^\/schedule\b\s*([\s\S]*)$/i);
  if (!m) return null;
  if (!m[1].trim()) return { parsed: null, hint: "Write when, then the message: every weekday at 9:00 check the build" };
  const parsed = parseWhen(m[1], now);
  if (!parsed) return { parsed: null, hint: "Start with a time, such as in 2 hours, at 15:30, every day at 9:00 or every 3 hours" };
  if (!parsed.message) return { parsed: null, hint: `${describe(parsed.rule, now)}. Now write the message to send` };
  return { parsed, hint: null };
}

// Schedules due now: each fires once, however many times it was missed (asleep, closed, busy).
export const due = (schedules, now) => schedules.filter((s) => s.next !== null && s.next <= now);

// The earliest time any schedule fires, for waking the Mac.
export function earliest(sessions) {
  const times = sessions.flatMap((s) => (s.schedules ?? []).map((x) => x.next)).filter((t) => t !== null);
  return times.length ? Math.min(...times) : null;
}

// The first schedule of a session due within the hour, for the sidebar.
export function soon(schedules = [], now = Date.now()) {
  const next = schedules.filter((s) => s.next !== null && s.next - now <= HOUR).sort((a, b) => a.next - b.next)[0];
  return next ?? null;
}
