// The link to the Lane48 extension in Chrome (S-34): a socket on this Mac that only the extension can
// use. Both sides prove they know a key that Lane48 wrote into the extension's own folder.

import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE = fileURLToPath(new URL("../../../../extension/", import.meta.url));
const hmac = (key, words) => createHmac("sha256", key).update(words).digest("hex");
const same = (a, b) => typeof a === "string" && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Copies the extension to `dir`, the folder you load in Chrome, with its port and key. The key stays
// the same across updates, so loading it once is enough.
export async function prepare(dir, source = SOURCE) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const files = [];
  for (const name of (await readdir(source)).sort()) if (!name.startsWith(".")) files.push([name, await readFile(join(source, name), "utf8")]);
  const version = createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 16);
  for (const [name, text] of files) await writeFile(join(dir, name), text.replace('BUILD = "development"', `BUILD = "${version}"`));
  const file = join(dir, "link.json");
  let link = await readFile(file, "utf8").then(JSON.parse).catch(() => null);
  if (!(Number.isInteger(link?.port) && typeof link.key === "string" && link.key.length === 64)) {
    link = { port: randomInt(20_000, 48_000), key: randomBytes(32).toString("hex") };
    await writeFile(`${file}.new`, JSON.stringify(link), { mode: 0o600 });
    await rename(`${file}.new`, file);
  }
  return { ...link, version };
}

export function createLink({ port, key, version }, onEvent = () => {}) {
  let renewed = false; // an older copy is told to load the new files once, then taken as it is
  let live = null; // the extension's socket, once proved
  let next = 1;
  let closed = false;
  let server = null;
  let retry;
  const asks = new Map(); // id -> { resolve, reject, timer }
  const waiting = new Set();

  function drop(ws) {
    if (live !== ws) return;
    live = null;
    for (const ask of asks.values()) clearTimeout(ask.timer), ask.reject(new Error("Chrome disconnected."));
    asks.clear();
    onEvent({ event: "gone" });
  }

  const start = () => {
    if (closed) return;
    try {
      server = Bun.serve({
        hostname: "127.0.0.1",
        port,
        fetch(request, s) {
          // Websites can reach this port but cannot claim to be an extension; nothing is answered to them.
          if (!/^chrome-extension:\/\/[a-p]{32}$/.test(request.headers.get("origin") ?? "") || new URL(request.url).pathname !== "/lane48") return new Response(null, { status: 403 });
          return s.upgrade(request, { data: {} }) ? undefined : new Response(null, { status: 400 });
        },
        websocket: {
          maxPayloadLength: 32 * 1024 * 1024,
          open(ws) {
            ws.data.timer = setTimeout(() => ws.data.proved || ws.close(), 5000);
          },
          message(ws, data) {
            let m;
            try { m = JSON.parse(data); } catch { return ws.close(); }
            if (!ws.data.nonce) {
              if (typeof m.hello !== "string" || m.hello.length !== 64) return ws.close();
              Object.assign(ws.data, { nonce: randomBytes(32).toString("hex"), theirs: m.hello, version: m.version });
              return void ws.send(JSON.stringify({ nonce: ws.data.nonce, proof: hmac(key, `lane48 ${m.hello} ${ws.data.nonce}`) }));
            }
            if (!ws.data.proved) {
              if (!same(m.proof, hmac(key, `extension ${ws.data.nonce} ${ws.data.theirs}`))) return ws.close();
              clearTimeout(ws.data.timer);
              ws.data.proved = true;
              if (ws.data.version !== version && !renewed) return (renewed = true), void ws.send('{"reload":true}');
              const old = live;
              live = ws;
              old?.close();
              onEvent({ event: "here", tabs: Array.isArray(m.tabs) ? m.tabs : [] });
              for (const f of waiting) f();
              return;
            }
            if (ws !== live || m.beat) return;
            if (m.event) return onEvent(m);
            const ask = asks.get(m.id);
            if (!ask) return;
            asks.delete(m.id);
            clearTimeout(ask.timer);
            m.error !== undefined ? ask.reject(new Error(m.error)) : ask.resolve(m.value);
          },
          close(ws) {
            clearTimeout(ws.data.timer);
            drop(ws);
          },
        },
      });
    } catch {
      retry = setTimeout(start, 3000); // an older Lane48 is still closing
    }
  };
  start();

  return {
    get connected() { return live !== null; },
    send(message, ms = 15_000) {
      if (!live) return Promise.reject(new Error("Chrome is not connected."));
      const id = next++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => asks.delete(id) && reject(new Error("Chrome did not answer in time.")), ms);
        asks.set(id, { resolve, reject, timer });
        live.send(JSON.stringify({ ...message, id }));
      });
    },
    // Resolves to whether the extension is there within `ms`.
    wait(ms, signal) {
      if (live) return Promise.resolve(true);
      return new Promise((resolve) => {
        const end = () => {
          clearTimeout(timer);
          waiting.delete(end);
          signal?.removeEventListener("abort", end);
          resolve(live !== null);
        };
        const timer = setTimeout(end, ms);
        waiting.add(end);
        signal?.addEventListener("abort", end, { once: true });
      });
    },
    close() {
      closed = true;
      clearTimeout(retry);
      server?.stop(true);
    },
  };
}
