// Runs inside a page, in a world of its own that the page's scripts cannot see (S-34). It reads the
// page as lines of text in reading order, gives everything that can be used an id, and finds the point
// where a real click lands on it. It never acts by itself, except for what real input cannot reach:
// the list of a native menu, and date, time, color and range fields.
//
// Sent as text, so it must not use anything outside its own body.

export function install() {
  if (globalThis.__lane48) return;
  const ids = new WeakMap();
  const byId = new Map();
  let next = 1;
  let frames = [];
  const OPEN = "\u0002";
  const idOf = (e) => {
    if (!ids.has(e)) ids.set(e, next), byId.set(next++, new WeakRef(e));
    return ids.get(e);
  };
  const get = (id) => {
    const e = byId.get(id)?.deref();
    return e?.isConnected ? e : null;
  };
  // Page text cannot pass for one of the numbers or marks that Lane48 writes itself.
  const plain = (s, max = 400) => {
    const t = String(s ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u200b-\u200f\u202a-\u202e\u2060-\u2069]/g, "").replace(/\[(\d+)\]/g, "($1)").replace(/\s+/g, " ").trim();
    return t.length > max ? `${t.slice(0, max)}…` : t;
  };
  const SECRET = /pass(word|code|phrase|wort)|contrase|has[łl]o|senha|mot de passe|card.?(number|no\b)|kartennummer|\bcvv|\bcvc|\bcsc\b|security.?code|one.?time|\botp\b|2fa|mfa|verification.?code|auth.*code|\bpin\b|\bssn\b|social.?security|\biban\b|routing.?number|account.?number|sort.?code|secret|api.?key|token/i;
  const SECRET_AUTO = /password|^cc-|one-time-code/i;
  const parentOf = (e) => e.parentElement ?? (e.getRootNode() instanceof ShadowRoot ? e.getRootNode().host : null);
  const childrenOf = (e) => (e.shadowRoot ? e.shadowRoot.childNodes : e.tagName === "SLOT" && e.assignedNodes().length ? e.assignedNodes() : e.childNodes);
  const seen = (e) => getComputedStyle(e).visibility === "visible";
  const inView = (e) => {
    const r = e.getBoundingClientRect();
    return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  };
  const textOf = (e) => plain(e.innerText ?? e.textContent ?? "", 160);
  const byIds = (e, attr) => (e.getAttribute(attr) ?? "").split(/\s+/).filter(Boolean).map((id) => e.getRootNode().getElementById?.(id)).filter(Boolean).map(textOf).join(" ");
  function labelOf(e) {
    const own = [...(e.labels ?? [])].map((l) => {
      const copy = l.cloneNode(true);
      copy.querySelectorAll("input,select,textarea,button,script,style").forEach((x) => x.remove());
      return plain(copy.textContent, 160);
    }).filter(Boolean).join(" ");
    return own;
  }
  function nameOf(e) {
    const tag = e.tagName;
    const field = /^(INPUT|SELECT|TEXTAREA)$/.test(tag);
    const button = tag === "INPUT" && /^(button|submit|reset|image)$/.test(e.type);
    const picture = () => [...e.querySelectorAll("img[alt],svg title,[aria-label]")].map((x) => x.getAttribute("alt") ?? x.getAttribute("aria-label") ?? x.textContent).find((x) => x?.trim());
    return plain(byIds(e, "aria-labelledby") || e.getAttribute("aria-label") || labelOf(e) || (button ? e.value || e.alt || (e.type === "submit" ? "Submit" : "") : "") || (field || e.isContentEditable ? e.getAttribute("placeholder") || e.getAttribute("aria-placeholder") || e.title || e.name : "") || (field ? "" : textOf(e) || picture() || e.title), 160);
  }
  const roleOf = (e) => (e.getAttribute("role") ?? "").split(" ")[0].toLowerCase();
  const USABLE = new Set(["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "combobox", "textbox", "searchbox", "slider", "spinbutton", "treeitem"]);
  const editRoot = (e) => e.isContentEditable && !parentOf(e)?.isContentEditable;
  function kindOf(e) {
    const tag = e.tagName;
    const role = roleOf(e);
    if (tag === "INPUT") {
      if (e.type === "hidden") return null;
      if (/^(button|submit|reset|image)$/.test(e.type)) return "button";
      if (role === "switch") return "switch";
      if (/^(checkbox|radio)$/.test(e.type)) return e.type;
      if (e.type === "file") return "file field";
      return /^(date|time|month|week|datetime-local|number|range|color|email|tel|url|search|password)$/.test(e.type) ? `${e.type} field` : "text field";
    }
    if (tag === "SELECT") return "menu";
    if (tag === "TEXTAREA" || editRoot(e)) return "text field";
    if (tag === "SUMMARY") return "button";
    if (USABLE.has(role)) return role === "textbox" || role === "searchbox" ? "text field" : role;
    if (tag === "A" && e.hasAttribute("href")) return "link";
    if (tag === "BUTTON") return "button";
    if (e.hasAttribute("onclick")) return "clickable";
    if (tag !== "LABEL" && tag !== "BODY" && tag !== "HTML" && getComputedStyle(e).cursor === "pointer") {
      const p = parentOf(e);
      if (p && getComputedStyle(p).cursor !== "pointer") return "clickable";
    }
    return null;
  }
  const secret = (e) => e.type === "password" || SECRET_AUTO.test(e.autocomplete ?? "") || SECRET.test([nameOf(e), e.name, e.id, e.placeholder, e.getAttribute("aria-label")].join(" ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ")) || (e.tagName === "INPUT" && e.maxLength === 1 && /^(text|tel|number|password)$/.test(e.type));
  // Something that holds text. Buttons, ticks and file choosers are INPUT too, and must not pass for one.
  const isField = (e) => e.tagName === "TEXTAREA" || (e.tagName === "INPUT" && !/^(button|submit|reset|image|checkbox|radio|file|hidden)$/.test(e.type)) || editRoot(e) || /^(textbox|searchbox|combobox)$/.test(roleOf(e));
  const valueOf = (e) => (e.isContentEditable ? e.innerText : e.value) ?? "";
  // Where an element can be clicked: itself, or its label when it is drawn by the page's own style.
  function target(e) {
    const box = (x) => {
      const r = x.getBoundingClientRect();
      return r.width > 1 && r.height > 1 && getComputedStyle(x).opacity !== "0" ? x : null;
    };
    return box(e) ?? [...(e.labels ?? [])].map(box).find(Boolean) ?? e;
  }
  function deepest(x, y) {
    let e = document.elementFromPoint(x, y);
    while (e?.shadowRoot) {
      const inner = e.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === e) break;
      e = inner;
    }
    return e;
  }
  const holds = (outer, inner) => {
    for (let p = inner; p; p = parentOf(p)) if (p === outer) return true;
    return false;
  };
  function spots(e) {
    const out = [];
    for (const r of [...e.getClientRects()].filter((r) => r.width > 1 && r.height > 1).slice(0, 4))
      for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75], [0.1, 0.5], [0.9, 0.5]]) out.push([r.left + r.width * fx, r.top + r.height * fy]);
    return out;
  }
  // The first spot where a click reaches `e`, or what is in the way.
  function free(e) {
    const t = target(e);
    let over = null;
    for (const [x, y] of spots(t)) {
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      const hit = deepest(x, y);
      if (hit && (holds(t, hit) || holds(hit, t) || holds(e, hit) || [...(e.labels ?? [])].some((l) => holds(l, hit)))) return { x, y };
      over ??= hit;
    }
    return { over };
  }
  function stateOf(e, kind) {
    const s = [];
    if (e.matches(":disabled") || e.getAttribute("aria-disabled") === "true") s.push("disabled");
    if (/^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(kind)) s.push((e.checked ?? e.getAttribute("aria-checked") === "true") || e.getAttribute("aria-checked") === "true" ? "on" : "off");
    if (e.getAttribute("aria-expanded")) s.push(e.getAttribute("aria-expanded") === "true" ? "open" : "closed");
    if (e.getAttribute("aria-selected") === "true" || (e.getAttribute("aria-current") ?? "false") !== "false") s.push("selected");
    if (e.required || e.getAttribute("aria-required") === "true") s.push("required");
    if (e.getAttribute("aria-invalid") === "true" || (e.validity && !e.validity.valid && valueOf(e))) s.push(`not valid${e.validationMessage ? `: ${plain(e.validationMessage, 80)}` : ""}`);
    if (e.readOnly) s.push("read only");
    if (inView(target(e)) && e.getBoundingClientRect().width > 0 && free(e).over) s.push("covered by something on top");
    return s;
  }
  function lineOf(e, kind) {
    let s = `${OPEN}${idOf(e)}${OPEN} ${kind} "${nameOf(e) || "(no name)"}"`;
    if (e.tagName === "SELECT") {
      const all = [...e.options];
      s += ` = "${plain([...e.selectedOptions].map((o) => o.text).join(", "), 80)}", choices: ${all.slice(0, 60).map((o) => plain(o.text, 60)).join(" | ")}${all.length > 60 ? ` | and ${all.length - 60} more` : ""}`;
    } else if (isField(e) && kind !== "file field") s += secret(e) ? " = (left to the user)" : ` = "${plain(valueOf(e), 300)}"`;
    const state = stateOf(e, kind);
    return state.length ? `${s} (${state.join(", ")})` : s;
  }

  function snapshot() {
    frames = [];
    const lines = [];
    let run = "";
    let view = false;
    let lead = "";
    const flush = () => {
      const t = run.replace(/[ \t]+/g, " ").trim();
      if (t) lines.push({ t: lead + t, v: view });
      run = "";
      view = false;
      lead = "";
    };
    const walk = (node, inside) => {
      if (node.nodeType === 3) {
        if (!inside && node.data.trim() && seen(node.parentElement ?? node.getRootNode().host)) {
          run += plain(node.data, 4000).replace(/^(?=.)/, /^\s/.test(node.data) ? " " : "") + (/\s$/.test(node.data) ? " " : "");
          view ||= inView(node.parentElement ?? node.getRootNode().host);
        }
        return;
      }
      if (node.nodeType !== 1 || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD|LINK|META)$/.test(node.tagName)) return;
      const css = getComputedStyle(node);
      if (css.display === "none" || node.closest?.("[inert]")) return;
      if (node.tagName === "IFRAME" || node.tagName === "FRAME") {
        const r = node.getBoundingClientRect();
        if (seen(node) && r.width > 8 && r.height > 8) flush(), lines.push({ f: frames.push(node) - 1, v: inView(node) });
        return;
      }
      if (node.tagName === "BR") return flush();
      const block = !/^(inline|contents|ruby)/.test(css.display) && node.tagName !== "TD" && node.tagName !== "TH";
      const kind = kindOf(node);
      const usable = kind && (seen(node) || node.labels?.length);
      const breaks = block && (!usable || !/^(BUTTON|INPUT|SELECT|TEXTAREA|A)$/.test(node.tagName));
      if (breaks) flush();
      if (/^H[1-6]$/.test(node.tagName) && !lead) lead = `${"#".repeat(Number(node.tagName[1]))} `;
      else if (node.tagName === "LI" && !lead) lead = "- ";
      if (usable) {
        run += ` ${lineOf(node, kind)} `;
        view ||= inView(target(node));
        // Something usable inside something usable, such as a button on a card, gets its own number.
        const nested = kind !== "menu" && [...node.querySelectorAll("a[href],button,input,select,textarea,[role],iframe")].some((x) => x.tagName === "IFRAME" || kindOf(x));
        if (nested || (kind === "clickable" && node.children.length && textOf(node).length >= 160)) for (const c of childrenOf(node)) walk(c, kind !== "clickable");
      } else if (node.tagName === "IMG" || (node.tagName === "svg" && node.getAttribute("aria-label"))) {
        const alt = plain(node.alt ?? node.getAttribute("aria-label"), 160);
        if (alt && seen(node) && !inside) run += ` (picture: ${alt}) `, (view ||= inView(node));
      } else if (node.tagName === "CANVAS" && seen(node) && node.getBoundingClientRect().width > 80) run += " (a drawing that has no text; look at it with browser_look) ";
      else if (node.tagName === "LABEL" && node.control && !inside) {
        // The field says its own label; only other things inside the label are read here.
        for (const c of node.children) if (c === node.control || c.contains(node.control)) walk(c, true);
      } else for (const c of childrenOf(node)) walk(c, inside);
      if (node.tagName === "TD" || node.tagName === "TH") run += " | ";
      if (breaks) flush();
    };
    if (document.body) walk(document.body, false);
    flush();
    const d = document.scrollingElement ?? document.documentElement;
    return { lines: lines.slice(0, 6000), title: plain(document.title, 160), url: location.href, below: Math.max(0, Math.round((d.scrollHeight - d.scrollTop - innerHeight) / innerHeight * 10) / 10), above: Math.round(d.scrollTop / innerHeight * 10) / 10 };
  }

  // What is known about an element before acting on it. The rules in risk.js decide with this.
  function info(id) {
    const e = id === null ? (() => { let a = document.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a === document.body ? null : a; })() : get(id);
    if (!e) return null;
    const kind = kindOf(e) ?? "other";
    const form = e.form ?? e.closest("form");
    const near = form ?? e.closest('dialog,[role="dialog"],section,main') ?? document.body;
    const fields = [...near.querySelectorAll("input,select,textarea,[contenteditable]")].filter((x) => x.type !== "hidden" && !/^(button|submit|reset|image)$/.test(x.type) && (!x.isContentEditable || editRoot(x))).slice(0, 40).map((x) => ({
      name: nameOf(x), kind: kindOf(x) ?? "text field", key: `${x.name ?? ""} ${x.id ?? ""} ${x.autocomplete ?? ""}`, secret: secret(x),
      value: secret(x) ? (valueOf(x) ? "(hidden)" : "") : /^(checkbox|radio)$/.test(x.type) ? (x.checked ? "on" : "") : x.tagName === "SELECT" ? plain([...x.selectedOptions].map((o) => o.text).join(", "), 200) : plain(valueOf(x), 300),
    }));
    const submits = form && [...form.elements].find((x) => x.type === "submit" || x.type === "image");
    let under = ""; // the heading this belongs to: the last one before it
    for (const h of e.getRootNode().querySelectorAll("h1,h2,h3,h4,legend")) if (h.compareDocumentPosition(e) & 4) under = textOf(h) || under;
    let holder = e;
    let captcha = false;
    for (let p = e; p; p = parentOf(p)) if (/captcha|turnstile/i.test(`${p.className?.baseVal ?? p.className ?? ""} ${p.id}`)) captcha = true;
    while (holder && !holder.matches('dialog,[role="dialog"],[role="alertdialog"]')) holder = parentOf(holder);
    const cookie = /cookie|consent|privacy|datenschutz|prywatn/i.test(textOf(holder ?? e.closest("section,aside,form,div") ?? e).slice(0, 600));
    return {
      id: idOf(e), under, kind, name: nameOf(e), tag: e.tagName, type: e.type ?? "", role: roleOf(e), secret: isField(e) && secret(e), captcha, cookie,
      disabled: e.matches(":disabled") || e.getAttribute("aria-disabled") === "true", readOnly: e.readOnly === true,
      href: e.closest("a[href]") && !/^(javascript:|#)/i.test(e.closest("a[href]").getAttribute("href").trim()) ? e.closest("a[href]").href : null,
      download: e.closest("a[download]") !== null, popup: e.hasAttribute("aria-haspopup") || e.hasAttribute("aria-expanded") || e.tagName === "SUMMARY",
      multiline: e.tagName === "TEXTAREA" || e.isContentEditable, field: isField(e), value: isField(e) && !secret(e) ? plain(valueOf(e), 300) : "",
      submit: Boolean(form) && ((e.tagName === "BUTTON" && e.type === "submit") || (e.tagName === "INPUT" && /^(submit|image)$/.test(e.type))),
      form: form && { method: (form.getAttribute("method") ?? "").toLowerCase(), search: roleOf(form) === "search" || form.closest('[role="search"],search') !== null, submit: submits ? nameOf(submits) : "", action: form.action?.href ?? String(form.action ?? "") },
      fields, saves: [...document.querySelectorAll('button,input[type="submit"],[role="button"]')].some((b) => /save|submit|apply|update|speichern|zapisz/i.test(nameOf(b))),
      heading: plain([...document.querySelectorAll("h1,h2")].slice(0, 6).map((h) => h.textContent).join(" "), 300), url: location.href,
    };
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // Brings an element into view, waits until it stops moving, and gives the point to click.
  async function point(id) {
    const e = get(id);
    if (!e) return { gone: true };
    const t = target(e);
    t.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    let last = "";
    for (let i = 0; i < 20; i++) {
      await wait(60);
      if (!e.isConnected) return { gone: true };
      const r = t.getBoundingClientRect();
      const now = [r.x, r.y, r.width, r.height].map(Math.round).join();
      if (now === last) break;
      last = now;
      if (i === 19) return { moving: true };
    }
    const r = t.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return { hidden: true };
    const spot = free(e);
    return "x" in spot ? spot : { covered: spot.over ? plain(`${spot.over.tagName.toLowerCase()} ${textOf(spot.over)}`, 100) : "the edge of the window" };
  }
  // The place of a frame in this page, and whether the point (x, y) inside it is free here.
  function frameAt(i, x, y) {
    const e = frames[i];
    if (!e?.isConnected) return null;
    const r = e.getBoundingClientRect();
    const css = getComputedStyle(e);
    const at = { x: r.left + e.clientLeft + parseFloat(css.paddingLeft) + x, y: r.top + e.clientTop + parseFloat(css.paddingTop) + y };
    return { ...at, free: deepest(at.x, at.y) === e };
  }

  function choose(id, option) {
    const e = get(id);
    if (!e) return "gone";
    if (e.tagName !== "SELECT") return "not a menu";
    if (e.matches(":disabled")) return "disabled";
    const want = option.trim().toLowerCase();
    const all = [...e.options].filter((o) => !o.disabled);
    const text = (o) => o.text.replace(/\s+/g, " ").trim().toLowerCase();
    const starts = all.filter((o) => text(o).startsWith(want));
    const o = all.find((o) => text(o) === want) ?? all.find((o) => o.value.toLowerCase() === want) ?? (starts.length === 1 ? starts[0] : null);
    if (!o) return "no such choice";
    e.focus();
    e.value = o.value;
    o.selected = true;
    e.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    e.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    return "";
  }
  function setValue(id, value) {
    const e = get(id);
    if (!e) return "gone";
    e.focus();
    e.value = value;
    e.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    e.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    return e.value === value || Number(e.value) === Number(value) ? "" : `The field did not take "${value}". It is a ${e.type} field${{ date: ", written like 2027-01-31", time: ", written like 09:30", month: ", written like 2027-01", "datetime-local": ", written like 2027-01-31T09:30", color: ", written like #1f6fd1" }[e.type] ?? ""}.`;
  }
  function selectAll(id) {
    const e = get(id);
    if (!e) return "gone";
    let a = document.activeElement;
    while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
    if (a !== e && !holds(e, a) && !(a && isField(a))) e.focus();
    if (e.isContentEditable) getSelection().selectAllChildren(e);
    else e.select?.();
    return "";
  }
  const read = (id) => (get(id) ? valueOf(get(id)) : null);
  function scroll(id, direction) {
    let e = id === null ? null : get(id);
    if (id !== null && !e) return "gone";
    while (e && !(e.scrollHeight > e.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = parentOf(e);
    const by = { up: -0.8, down: 0.8 }[direction];
    const box = e ?? document.scrollingElement ?? document.documentElement;
    const height = e ? e.clientHeight : innerHeight;
    const from = box.scrollTop;
    box.scrollTo({ top: direction === "top" ? 0 : direction === "bottom" ? box.scrollHeight : from + height * by, behavior: "instant" });
    return Math.abs(box.scrollTop - from) < 2 ? "end" : "";
  }
  // Resolves when the page is loaded and has not changed for a moment, or after `max`.
  async function quiet(max) {
    const end = Date.now() + max;
    let changed = Date.now();
    const watch = new MutationObserver(() => (changed = Date.now()));
    watch.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    while (Date.now() < end && (document.readyState !== "complete" || Date.now() - changed < 250)) await wait(50);
    watch.disconnect();
    return document.readyState;
  }

  let marks = null;
  function mark(numbers) {
    unmark();
    marks = document.createElement("div");
    marks.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none";
    const root = marks.attachShadow({ mode: "closed" });
    for (const [id, n] of numbers) {
      const e = get(id);
      if (!e) continue;
      const r = target(e).getBoundingClientRect();
      if (r.width < 2 || r.bottom < 0 || r.top > innerHeight) continue;
      const tag = document.createElement("div");
      tag.textContent = n;
      tag.style.cssText = `position:absolute;left:${Math.max(0, r.left)}px;top:${Math.max(0, r.top - 4)}px;background:#ffe14a;color:#000;font:700 11px/14px system-ui;padding:0 3px;border:1px solid #000;border-radius:3px`;
      root.append(tag);
    }
    document.documentElement.append(marks);
  }
  function unmark() {
    marks?.remove();
    marks = null;
  }

  globalThis.__lane48 = { snapshot, info, point, frameAt, frame: (i) => frames[i], choose, setValue, selectAll, read, scroll, quiet, mark, unmark };
}
export const PAGE = `(${install})()`;
