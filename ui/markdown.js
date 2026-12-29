// Messages drawn from Markdown with the composer's own parser (RichText.md), so a message looks
// the same before and after it is sent (S-6). Everything is built as elements and text nodes:
// nothing in a message is ever read as HTML, so it can never run.

import { LIST_TYPES, numberLines, parseInline, parseMarkdown } from "./vendor/richtext.js";

// Only these open, and only in the default browser.
export const openable = (href) => /^(https?:\/\/|mailto:)/i.test(href.trim());

// The message as blocks: one per line, except that consecutive code lines in the same language
// make one code block. Blank lines at either end are dropped.
export function blocks(md) {
  const lines = parseMarkdown(md.trim());
  const nums = numberLines(lines);
  const out = [];
  lines.forEach((l, i) => {
    const last = out.at(-1);
    if (l.type === "code") {
      if (last?.type === "code" && last.lang === l.lang && lines[i - 1]?.type === "code") last.lines.push(l.text);
      else out.push({ type: "code", lang: l.lang, lines: [l.text] });
      return;
    }
    const block = { type: l.type, inline: l.type === "hr" ? [] : inline(parseInline(l.text)) };
    if (LIST_TYPES.has(l.type)) block.indent = l.indent ?? 0;
    if (l.type === "ol") block.n = nums[i];
    if (l.type === "task") block.checked = l.checked;
    out.push(block);
  });
  return out.map((b) => (b.type === "code" ? { type: "code", lang: b.lang, text: b.lines.join("\n") } : b));
}

// A link that may not open keeps its words and loses its target.
function inline(tokens) {
  return tokens.map((t) => {
    if (typeof t === "string" || t.tag === "code") return t;
    if (t.tag === "a" && !openable(t.href)) return { tag: "span", kids: inline(t.kids) };
    return { ...t, kids: inline(t.kids) };
  });
}

function appendInline(doc, parent, tokens) {
  for (const t of tokens) {
    if (typeof t === "string") parent.append(doc.createTextNode(t));
    else if (t.tag === "code") {
      const c = doc.createElement("code");
      c.textContent = t.text;
      parent.append(c);
    } else {
      const e = doc.createElement(t.tag);
      if (t.tag === "a") {
        e.href = t.href;
        e.title = t.href;
      }
      appendInline(doc, e, t.kids);
      parent.append(e);
    }
  }
}

// The message as elements styled like the composer's lines. `copy(text, button)` is called by a
// code block's Copy button.
export function drawMarkdown(md, doc, copy) {
  const frag = doc.createDocumentFragment();
  for (const b of blocks(md)) {
    if (b.type === "code") {
      const box = doc.createElement("div");
      box.className = "codeblock";
      const head = doc.createElement("div");
      head.className = "codehead caption-5";
      const lang = doc.createElement("span");
      lang.textContent = b.lang ?? "";
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "copycode caption-4";
      button.textContent = "Copy";
      button.setAttribute("aria-label", b.lang ? `Copy the ${b.lang} code` : "Copy the code");
      button.addEventListener("click", () => copy(b.text, button));
      head.append(lang, button);
      const pre = doc.createElement("pre");
      const code = doc.createElement("code");
      code.textContent = b.text;
      pre.append(code);
      box.append(head, pre);
      frag.append(box);
      continue;
    }
    const line = doc.createElement("div");
    line.className = "rt-line";
    line.dataset.type = b.type;
    if (b.indent !== undefined) {
      line.dataset.indent = String(b.indent);
      line.style.setProperty("--rt-indent", String(b.indent));
    }
    if (b.n !== undefined) line.dataset.n = String(b.n);
    if (b.checked) line.dataset.checked = "";
    appendInline(doc, line, b.inline);
    frag.append(line);
  }
  return frag;
}
