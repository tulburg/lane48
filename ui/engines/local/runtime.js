// The model server in use, from runtimes.json. Each one speaks the OpenAI chat API on this Mac.

import { createServer } from "./server.js";

// One server keeper per runtime for the life of this process (S-4 v3).
const servers = new Map();
export const serverFor = (name, r, options) => {
  if (!servers.has(name)) servers.set(name, createServer({ ...r, use: name }, options));
  return servers.get(name);
};
export const allServers = () => [...servers.values()];

export async function runtimes() {
  return JSON.parse(await Bun.file(new URL("./runtimes.json", import.meta.url)).text());
}

// A runtime serves several models (S-30). `model` is its default; `models` holds each one's own
// label, maker (who made it, told to the model, S-32), sampling options, image and effort support, and `efforts`, Lane48's effort levels in the
// model's own words where they differ (Muse Glimmer has no off, so off sends its lowest). A runtime written before S-30 keeps them at
// its top level, which reads as a list of one.
export function modelsOf(r) {
  if (r.models) return r.models;
  const { label, maker, options, settings, images, effort, efforts } = r;
  return { [r.model]: { label, maker, options, settings, images, effort, efforts } };
}

// The runtime as one model sees it: its fields at the top level, as agent.js and the bench read them.
export function withModel(r, id) {
  const all = modelsOf(r);
  const chosen = Object.hasOwn(all, id ?? "") ? id : r.model;
  const { models, ...base } = r;
  return { ...base, ...all[chosen], model: chosen, defaultModel: r.model };
}

// The models to offer, the default first: the configured ones among `have`, the ids the server
// lists. With `have` null (the server cannot be asked) or none of them there, the default alone.
export function offered(r, have) {
  const ids = Object.keys(modelsOf(r)).sort((a, b) => (b === r.model) - (a === r.model));
  const there = have ? ids.filter((id) => have.has(id)) : [];
  return there.length ? there : [r.model];
}

// Context windows as the server reports them (oMLX: max_model_len), asked once per model (S-28).
const windows = new Map();

// `options.model` picks one of the runtime's models; any other value means its default.
export async function runtime(name, options) {
  const { use, ...all } = await runtimes();
  const named = all[name ?? use];
  if (!named) throw new Error(`runtimes.json has no runtime "${name ?? use}".`);
  const r = withModel(named, options?.model);
  // { manage: false }: use a server that is already running, never start one (the bench does this).
  const server = serverFor(name ?? use, options?.manage === false ? { ...r, server: undefined } : r, options);
  const served = async (timeout) => {
    const res = await fetch(`${r.url}/models`, { signal: AbortSignal.timeout(timeout) });
    if (!res.ok) throw new Error(`${r.name} answered ${res.status}.`);
    return (await res.json()).data ?? [];
  };
  const contextWindow = async () => {
    const key = `${name ?? use}/${r.model}`;
    if (windows.has(key)) return windows.get(key);
    const m = (await served(3000)).find((x) => x.id === r.model);
    const window = Number(m?.max_model_len ?? m?.context_length ?? m?.max_context_length) || null;
    windows.set(key, window);
    return window;
  };
  const describe = (id) => {
    const m = withModel(named, id);
    return { id, name: `${m.label} on ${r.name}`, label: m.label, images: m.images === true, web: true, effort: m.effort === true, auto: process.platform === "darwin", default: id === named.model };
  };
  return {
    ...r,
    server,
    window: contextWindow,
    // The configured models the server has, the default first. While the server cannot be asked,
    // the default alone, so the window can show what will answer once it is up.
    async models() {
      let have = null;
      try {
        have = new Set((await served(5000)).map((m) => m.id));
      } catch {}
      return offered(named, have).map(describe);
    },
    // Starts the server when nothing answers; "starting" tells the window to send when it is up.
    async health() {
      try {
        if ((await server.ensure()) === "starting") return { ok: false, starting: true, reason: `Starting ${r.name} and loading ${r.label}…` };
      } catch (e) {
        return { ok: false, reason: e.message };
      }
      let ids;
      try {
        ids = (await served(5000)).map((m) => m.id);
      } catch {
        return { ok: false, reason: `${r.name} is not running. ${r.start}` };
      }
      return ids.includes(r.model) ? { ok: true } : { ok: false, reason: `${r.name} does not have the model ${r.model}.` };
    },
  };
}
