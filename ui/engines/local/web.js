import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const SEARCH = "https://lite.duckduckgo.com/lite/";
const MAX_BYTES = 2_000_000;
const MAX_TEXT = 15_000;
const outside = new BlockList();
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [network, bits] of [["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],["169.254.0.0",16],["172.16.0.0",12],["192.0.0.0",24],["192.0.2.0",24],["192.88.99.0",24],["192.168.0.0",16],["198.18.0.0",15],["198.51.100.0",24],["203.0.113.0",24],["224.0.0.0",3]]) outside.addSubnet(network,bits);
for (const [network, bits] of [["2001::",23],["2001:db8::",32],["2002::",16],["3fff::",20]]) outside.addSubnet(network,bits,"ipv6");

export function publicAddress(address) {
  const family = isIP(address);
  return family === 4 ? !outside.check(address) : family === 6 && globalV6.check(address,"ipv6") && !outside.check(address,"ipv6");
}

export function webURL(address) {
  const url = new URL(address);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Use an HTTP or HTTPS address without credentials.");
  const name = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(name) ? !publicAddress(name) : !name.includes(".") || /(?:^|\.)(?:localhost|local|internal|home\.arpa)\.?$/i.test(name)) {
    throw new Error("Only public websites are available.");
  }
  url.hash = "";
  return url;
}

export function searchURL(query) {
  const url = new URL(SEARCH);
  url.searchParams.set("q", query);
  return url.href;
}

async function open(url, addresses, signal) {
  // Keep the hostname for TLS verification and pin the destination to the checked addresses.
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const pinned = addresses.map(({ address, family }) => family === 6 ? `[${address}]` : address).join(",");
  const resolve = isIP(url.hostname.replace(/^\[|\]$/g, "")) ? [] : ["--resolve", `${url.hostname}:${port}:${pinned}`];
  const process = Bun.spawn([
    "/usr/bin/curl", "--disable", "--silent", "--proxy", "", "--proto", "=http,https", "--globoff",
    "--max-time", "12", "--max-filesize", String(MAX_BYTES), "--user-agent", "Mozilla/5.0",
    "--header", "Accept: text/html, text/plain;q=0.9", "--write-out", "%{stderr}%{json}", ...resolve, "--", url.href,
  ], { stdin: "ignore", stdout: "pipe", stderr: "pipe", signal });
  const [body, metadata, exit] = await Promise.all([new Response(process.stdout).text(), new Response(process.stderr).json().catch(() => null), process.exited]);
  signal.throwIfAborted();
  if (exit === 63) throw new Error("The web page is too large to read.");
  if (exit || !metadata) throw new Error("The website could not be reached.");
  return { body, status: metadata.response_code, redirect: metadata.redirect_url, type: metadata.content_type };
}

export async function requestPage(address, parent, { resolve = lookup, send = open } = {}) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(15_000)]);
  for (let redirects = 0; redirects < 5; redirects++) {
    signal.throwIfAborted();
    const url = webURL(address);
    const name = url.hostname.replace(/^\[|\]$/g, "");
    const family = isIP(name);
    const addresses = family ? [{ address: name, family }] : await resolve(name, { all: true });
    if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) throw new Error("Only public websites are available.");
    signal.throwIfAborted();
    const { body, status, redirect, type: contentType } = await send(url, addresses, signal);
    if ([301, 302, 303, 307, 308].includes(status) && redirect) {
      address = new URL(redirect, url).href;
      continue;
    }
    if (status !== 200) throw new Error(`The website answered HTTP ${status}.`);
    const type = String(contentType ?? "").split(";")[0].trim().toLowerCase();
    if (!["text/html", "application/xhtml+xml", "text/plain"].includes(type)) throw new Error("This address did not return a readable web page.");
    return { address: url.href, type, body };
  }
  throw new Error("The page redirected too many times.");
}

const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };
const decode = (text) => text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, entity) => {
  if (!entity.startsWith("#")) return Object.hasOwn(entities, entity) ? entities[entity] : whole;
  const code = entity.slice(0, 2).toLowerCase() === "#x" ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});
const clean = (text) => decode(text).replace(/\s+/g, " ").trim();

export async function parseSearch(html) {
  const results = [];
  let title = [];
  let snippet = [];
  const read = (part) => ({ text(chunk) { part().push(chunk.text); } });
  const parser = new HTMLRewriter()
    .on("a.result-link", {
      element(el) {
        title = [];
        snippet = [];
        try {
          const link = new URL(decode(el.getAttribute("href") ?? ""), SEARCH);
          const target = link.hostname === "duckduckgo.com" && link.pathname === "/l/" ? link.searchParams.get("uddg") : link.href;
          results.push({ address: webURL(target).href, title, snippet });
        } catch { /* malformed search result */ }
      },
      ...read(() => title),
    })
    .on(".result-snippet", read(() => snippet));
  await parser.transform(new Response(html)).text();
  if (!results.length && html.includes("anomaly-modal")) throw new Error("DuckDuckGo temporarily blocked this search.");
  return results.map(({ address, title, snippet }) => ({ address, title: clean(title.join("")), snippet: clean(snippet.join("")).slice(0, 400) }))
    .filter((result) => result.title).slice(0, 8);
}

export async function pageText(html) {
  // Strip non-content first, then collect main text separately so a site's navigation is omitted.
  const blocks = "h1,h2,h3,h4,h5,h6,p,li,pre,blockquote,section,div,br,tr";
  const cleaned = await new HTMLRewriter().on("script,style,noscript,svg,nav,footer,aside,form,template,[hidden]", {
    element(el) { el.remove(); },
  }).on(blocks, { element(el) { el.before("\n"); el.after("\n"); } }).transform(new Response(html)).text();
  const body = [];
  const main = [];
  const parser = new HTMLRewriter()
    .onDocument({ text(chunk) { body.push(chunk.text); } })
    .on("main,article,[role=main]", { text(chunk) { main.push(chunk.text); } });
  await parser.transform(new Response(cleaned)).text();
  return (main.join("").trim() || body.join("")).split("\n").map(clean).filter(Boolean).join("\n");
}

export const web = {
  async search(query, signal) {
    const value = query.trim();
    if (!value || value.length > 300) throw new Error("Enter a search query of 1–300 characters.");
    const { body } = await requestPage(searchURL(value), signal);
    const results = await parseSearch(body);
    return results.length ? results.map((r) => `${r.title}\n${r.address}\n${r.snippet}`).join("\n\n") : "DuckDuckGo returned no results.";
  },
  async fetch(address, signal) {
    const page = await requestPage(address, signal);
    const text = page.type === "text/plain" ? page.body.trim() : await pageText(page.body);
    return `${page.address}\n\n${text ? text.slice(0, MAX_TEXT) : "This page did not contain readable text."}${text.length > MAX_TEXT ? "\n[Page text truncated.]" : ""}`;
  },
};
