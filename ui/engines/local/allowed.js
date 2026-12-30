// What you chose to always allow in a folder (S-33): sites its commands may reach, and commands that
// may run outside the sandbox, and sites the browser may work on (S-34). Kept in allowed.json as
// { folder: { sites: [], commands: [], browser: [] } }.

import { readFileSync, renameSync, writeFileSync } from "node:fs";

const KINDS = ["sites", "commands", "browser"];

export function createAllowed(path) {
  let folders = {};
  try {
    const saved = JSON.parse(readFileSync(path, "utf8"));
    for (const [folder, kept] of Object.entries(saved))
      folders[folder] = Object.fromEntries(KINDS.map((kind) => [kind, (Array.isArray(kept?.[kind]) ? kept[kind] : []).filter((name) => typeof name === "string")]));
  } catch {} // none yet, or unreadable: nothing is allowed, so everything asks again

  function save(next) {
    if (path) {
      writeFileSync(`${path}.new`, JSON.stringify(next, null, 2), { mode: 0o600 });
      renameSync(`${path}.new`, path);
    }
    folders = next;
  }
  const kindOf = (kind) => {
    if (!KINDS.includes(kind)) throw new Error(`There is no list called ${kind}.`);
    return kind;
  };
  const has = (folder, kind, name) => Object.hasOwn(folders, folder) && folders[folder][kindOf(kind)].includes(name);

  return {
    has,
    add(folder, kind, name) {
      if (has(folder, kind, name)) return;
      const next = structuredClone(folders);
      next[folder] ??= Object.fromEntries(KINDS.map((k) => [k, []]));
      next[folder][kind].push(name);
      save(next);
    },
    remove({ folder, kind, name }) {
      if (has(folder, kind, name)) {
        const next = structuredClone(folders);
        next[folder][kind] = next[folder][kind].filter((n) => n !== name);
        if (KINDS.every((k) => !next[folder][k].length)) delete next[folder];
        save(next);
      }
      return this.list();
    },
    // One entry per line in Settings.
    list: () => Object.entries(folders).flatMap(([folder, kept]) => KINDS.flatMap((kind) => kept[kind].map((name) => ({ folder, kind, name })))),
  };
}
