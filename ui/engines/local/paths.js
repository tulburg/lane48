// Where a path really leads, with every symbolic link and ".." followed. Unlike realpath, the end
// of the path need not exist yet, and a link to something missing is followed too.

import { lstat, readlink } from "node:fs/promises";
import { dirname, join, sep } from "node:path";

export async function realPath(path, from = "/") {
  const split = (p) => p.split(sep).filter((part) => part && part !== ".");
  // Not normalised first: "link/.." means the parent of where the link leads.
  const left = path.startsWith("/") ? split(path) : [...split(from), ...split(path)];
  let at = "/";
  let links = 0;
  while (left.length) {
    const part = left.shift();
    if (part === "..") {
      at = dirname(at);
      continue;
    }
    const next = join(at, part);
    let info = null;
    try {
      info = await lstat(next);
    } catch (e) {
      if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
    }
    if (!info?.isSymbolicLink()) {
      at = next;
      continue;
    }
    if (++links > 40) throw new Error(`Too many symbolic links in ${path}`);
    const target = await readlink(next);
    if (target.startsWith("/")) at = "/";
    left.unshift(...split(target));
  }
  return at;
}

export const isInside = (path, folder) => path === folder || path.startsWith(folder === "/" ? "/" : folder + sep);
