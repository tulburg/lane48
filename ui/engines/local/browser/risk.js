// What a browser step may do without you (S-34, D-50). Each rule returns { level, why }:
// "free" runs, "ask" waits for your answer every time, "refuse" is left to you. When none of the rules
// can tell what a button does, it asks.

const words = (list) => new RegExp(`(^|[^\\p{L}])(${list})(?=$|[^\\p{L}])`, "iu");
// Steps with consequences, in the languages of the sites most used here; anything unknown asks anyway.
const RISKY = words("send|submit|post|publish|share|repl(y|ies)|comment|tweet|buy|pay|order|purchase|check ?out|subscribe|unsubscribe|delete|remove|erase|discard|save|update|apply|confirm|sign ?up|register|create account|log ?out|sign ?out|transfer|book|reserve|donate|invite|follow|unfollow|block|report|deactivate|close account|cancel (my |your |this )?(subscription|order|booking|plan|account|membership)|upload|agree|merge|approve|install|authori[sz]e|allow|grant|enable|disable|revoke|reset|withdraw|bid|vote|like|request|sell|swap|connect|disconnect|archive|senden|kaufen|bezahlen|bestellen|löschen|speichern|abmelden|buchen|wyślij|kup|zapłać|usuń|zapisz|wyloguj|zamów|enviar|comprar|pagar|eliminar|excluir|guardar|salvar|envoyer|acheter|payer|supprimer|enregistrer");
const SAFE = /^(next|previous|prev|back|forward|(show|see|view|load|read|learn) (more|all|less|details?)|view\b.{0,40}|open( menu)?|close|cancel|dismiss|menu|main menu|search\b.{0,30}|find|(clear |reset |show |hide )?(all )?filters?( by\b.{0,20})?|apply filters?|sort\b.{0,24}|expand( all)?|collapse( all)?|(more )?details|(go to )?page \d+|\d{1,3}|today|got it|skip|zoom (in|out)|play|pause|mute|unmute|copy\b.{0,16}|add to (cart|basket|bag)|[<>‹›«»←→+−-]|(mon|tues|wednes|thurs|fri|satur|sun)day\b.{0,30}|(\d{1,2} )?(january|february|march|april|may|june|july|august|september|october|november|december)\b.{0,12}|(previous|next|prev) (month|year|week|day|page|slide))$/i;
const COOKIES = /^((only |use |allow |accept )?(strictly )?(necessary|essential|required)( cookies)?( only)?|only necessary|(reject|decline|refuse|deny)( all| non.?essential| optional)?( cookies)?|continue without accepting|manage( cookies| preferences| options)?|cookie settings)$/i;
const SETTINGS = /settings|preferences|account|notifications?|privacy|security|billing|einstellungen|konto|ustawienia/i;
const CHANGES = /[/?&=_-](delete|remove|log-?out|sign-?out|unsubscribe|confirm|approve|cancel|revoke|deactivate)([/?&=_.-]|$)/i;

const free = { level: "free" };
const ask = (why) => ({ level: "ask", why });
const refuse = (why) => ({ level: "refuse", why });

export const isSearch = (i) => {
  const texts = i.fields.filter((f) => /text|search|email|tel|url|number/.test(f.kind) || f.kind === "combobox");
  if (i.fields.some((f) => f.secret || /^(email|tel|file) field$/.test(f.kind))) return false;
  if (i.form?.search) return true;
  if (texts.length > 1) return false;
  if (texts.length === 1) return texts[0].kind === "search field" || /(^|\s)(q|query|search|s|keyword|term)(\s|$)/i.test(texts[0].key) || /\bsearch|^find\b|suche|szukaj|buscar|pesquisar|recherche/i.test(texts[0].name);
  return i.form?.method === "get" && i.fields.length > 0; // a filter made of menus and ticks
};

const LEAVE = "is left to the user";
export function clickRisk(i) {
  if (i.captcha || /not a robot|captcha|verify you are human/i.test(i.name)) return refuse(`Proving to be human ${LEAVE}.`);
  if (i.kind === "file field") return refuse("Choosing a file to upload is not possible here.");
  if (i.download) return refuse("Downloading files is not possible here.");
  if (i.field && !i.submit && !/^(button|checkbox|radio|switch|clickable)$/.test(i.kind)) return free; // only puts the cursor there
  if (i.href) return (i.name.search(RISKY) === 0 && i.name.split(" ").length <= 4) || CHANGES.test(i.href.replace(/^https?:\/\/[^/]+/, "")) ? ask("This link may change something.") : free;
  if (i.submit) return isSearch(i) ? free : ask("This sends the form.");
  if (i.kind === "option" || i.kind === "tab" || i.kind === "treeitem" || i.kind === "menuitemradio") return RISKY.test(i.name) ? ask("This may change something.") : free;
  if (i.kind === "switch") return ask("This switch may take effect at once.");
  if (/^(checkbox|radio|menuitemcheckbox|menu)$/.test(i.kind)) return !i.form && !i.saves && SETTINGS.test(`${i.heading} ${i.url}`) ? ask("This setting may take effect at once.") : free;
  if (i.kind === "combobox" || i.kind === "slider") return free;
  if (i.cookie && COOKIES.test(i.name)) return free;
  if (SAFE.test(i.name)) return free;
  if (RISKY.test(i.name)) return ask("This step has consequences.");
  if (i.popup) return free; // opens a list or a section
  return ask(i.name ? "Lane48 cannot tell what this does." : "This button has no name, so Lane48 cannot tell what it does.");
}

export function keyRisk(key, i) {
  if (!["Enter", "Space"].includes(key) || !i) return free;
  if (key === "Space") return i.field ? free : clickRisk(i);
  if (!i.field) return clickRisk(i);
  if (i.kind === "search field" || i.role === "searchbox" || isSearch(i)) return free;
  if (i.form && !i.multiline) return ask("Enter sends the form.");
  return ask("Enter may send this.");
}

export function typeRisk(i, text) {
  if (i.secret) return refuse(`"${i.name}" takes a password, card number, code or other secret. That ${LEAVE}.`);
  if (cardNumber(text)) return refuse(`A card number ${LEAVE}.`);
  return free;
}

export function cardNumber(text) {
  for (const [found] of String(text).matchAll(/\d(?:[ -]?\d){12,18}/g)) {
    const digits = found.replace(/\D/g, "");
    let sum = 0;
    for (let k = 0; k < digits.length; k++) {
      let d = Number(digits.at(-1 - k));
      if (k % 2 && (d *= 2) > 9) d -= 9;
      sum += d;
    }
    if (sum % 10 === 0 && /^[3-6]/.test(digits) && !/^(\d)\1+$/.test(digits)) return true;
  }
  return false;
}

// Facts that must come from somewhere: email addresses, phone numbers, codes and amounts. Dates and
// times are left out, since they are often worked out from what you said.
export function facts(text) {
  const out = new Set();
  let rest = String(text).replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, (m) => (out.add(m.toLowerCase()), " | "));
  rest = rest.replace(/\b\d{4}-\d{2}(-\d{2})?(T\d{2}:\d{2})?\b|\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b|\b\d{1,2}:\d{2}\b/g, " | ");
  rest = rest.replace(/\+?\(?\d[\d ().\/-]{5,}\d/g, (m) => {
    const digits = m.replace(/\D/g, "");
    return digits.length >= 7 ? (out.add(digits), " ") : m;
  });
  rest = rest.replace(/\b(?=[\w-]*\d)(?=[\w-]*[a-z])[a-z0-9][\w-]{3,}[a-z0-9]\b/gi, (m) => (out.add(m.toLowerCase().replace(/[-_]/g, "")), " "));
  for (const [m] of rest.matchAll(/\d+(?:[.,]\d+)*/g)) {
    const digits = m.replace(/[.,](?=\d{3}(\D|$))/g, "").replace(",", ".").replace(/\.0+$/, "");
    if (digits.replace(/\D/g, "").length >= 3 || /[$€£¥₦]\s*$|\bzł/.test(rest)) out.add(digits);
  }
  return out;
}
// The facts in `text` that `known` does not hold. A phone number may come with or without its country code.
export function unknownFacts(text, known) {
  return [...facts(text)].filter((f) => !known.has(f) && !(/^\d{7,}$/.test(f) && [...known].some((k) => /^\d{7,}$/.test(k) && (k.endsWith(f.replace(/^0+/, "")) || f.endsWith(k.replace(/^0+/, ""))))));
}

export const siteOf = (url) => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.host.replace(/^www\./, "").toLowerCase() : null;
  } catch {
    return null;
  }
};
