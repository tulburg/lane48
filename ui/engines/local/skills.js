import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_INSTRUCTIONS = 30_000;
const MAX_REFERENCE = 24_000;
const MAX_FILES = 400;
const MAX_BYTES = 16 * 1024 * 1024;
const MANIFEST = "metadata.json";
const isName = (name) => typeof name === "string" && name.length <= 64 && NAME.test(name);

function inside(root, target) {
  const part = relative(root, target);
  return part && part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part);
}

async function safeFile(root, path, limit) {
  const actual = await realpath(path);
  if (!inside(root, actual) || actual !== path) throw new Error("Skill files must stay inside the skill folder. Symbolic links are not supported.");
  const file = await open(actual, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error("The skill file is too large or is not a regular file.");
    const buffer = Buffer.allocUnsafe(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > stat.size) throw new Error("The skill file changed while being read.");
    return buffer.subarray(0, offset);
  } finally { await file.close(); }
}

function metadata(text) {
  const front = text.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!front) throw new Error("SKILL.md needs YAML front matter with a name and description.");
  let data;
  try { data = Bun.YAML.parse(front[1]); }
  catch { throw new Error("SKILL.md contains invalid YAML metadata."); }
  if (!isName(data?.name)) throw new Error("Skill names must use lowercase letters, digits and hyphens, up to 64 characters.");
  if (typeof data.description !== "string" || !data.description.trim() || data.description.trim().length > 1024) {
    throw new Error("SKILL.md needs a description of 1–1024 characters.");
  }
  const instructions = text.slice(front[0].length).trim();
  if (!instructions) throw new Error("SKILL.md needs instructions after the metadata.");
  return { name: data.name, description: data.description.trim(), instructions };
}

function referencePath(root, path) {
  if (typeof path !== "string" || !path || isAbsolute(path) || path.includes("\\") || path.includes("\0") || path.split("/").includes("..")) {
    throw new Error("References must point inside the installed skill folder.");
  }
  const target = resolve(root, path);
  if (!inside(root, target)) throw new Error("References must point inside the installed skill folder.");
  return target;
}

function checkLinks(root, text) {
  const links = text.matchAll(/\]\(\s*(?:<([^>]+)>|([^\s)]+))|^\s*\[[^\]\n]+\]:\s*(?:<([^>]+)>|([^\s]+))/gm);
  for (const match of links) {
    const url = match.slice(1).find(Boolean);
    if (!url || /^(?:https?:|mailto:|#)/i.test(url)) continue;
    if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(url)) throw new Error("Skill file links must point inside the skill folder.");
    const path = url.split(/[?#]/, 1)[0];
    try { referencePath(root, decodeURIComponent(path)); }
    catch { throw new Error("SKILL.md links to a file outside the skill folder."); }
  }
}

async function copySkill(source, destination) {
  let size = 0;
  let count = 0;
  async function copy(dir, out, depth) {
    if (depth > 24) throw new Error("The skill folder is nested too deeply.");
    await mkdir(out, { mode: 0o700 });
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (++count > MAX_FILES) throw new Error("The skill folder contains too many files.");
      const path = join(dir, entry.name);
      const target = join(out, entry.name);
      if (entry.isDirectory() && await realpath(path) === path) await copy(path, target, depth + 1);
      else if (entry.isFile()) {
        const bytes = await safeFile(source, path, MAX_BYTES - size);
        size += bytes.length;
        await writeFile(target, bytes, { mode: 0o600 });
      } else throw new Error("Only regular files and folders can be imported. Symbolic links are not supported.");
    }
  }
  await copy(source, destination, 0);
}

export function createSkills(root) {
  let changes = Promise.resolve();
  function change(action) {
    const next = changes.then(action);
    changes = next.catch(() => {});
    return next;
  }
  const folder = (name) => {
    if (!root || !isName(name)) throw new Error("Unknown installed skill.");
    return join(root, name);
  };
  async function info(name) {
    try { return JSON.parse(await readFile(join(folder(name), MANIFEST), "utf8")); }
    catch { throw new Error("This skill is no longer installed or its metadata could not be read."); }
  }
  async function list() {
    if (!root) return [];
    const entries = await readdir(root, { withFileTypes: true }).catch((e) => {
      if (e.code === "ENOENT") return [];
      throw e;
    });
    const skills = await Promise.all(entries.filter((entry) => entry.isDirectory() && isName(entry.name)).map((entry) => info(entry.name).catch(() => null)));
    return skills.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  }
  return {
    list,
    install({ path }) {
      return change(async () => {
        if (!root) throw new Error("Lane48's skill storage is unavailable.");
        let source;
        try {
          source = await realpath(path);
          if (!(await lstat(source)).isDirectory()) throw new Error();
        } catch { throw new Error("Choose a local skill folder containing SKILL.md."); }
        const managed = resolve(root);
        if (source === managed || inside(source, managed) || inside(managed, source)) {
          throw new Error("Choose a folder outside Lane48's managed skill storage.");
        }
        let text;
        try { text = (await safeFile(source, join(source, "SKILL.md"), MAX_INSTRUCTIONS)).toString("utf8"); }
        catch (e) {
          if (e.code === "ENOENT") throw new Error("The selected folder has no SKILL.md.");
          throw e;
        }
        const { name, description } = metadata(text);
        checkLinks(source, text);
        const destination = folder(name);
        if (await lstat(destination).then(() => true, (e) => {
          if (e.code === "ENOENT") return false;
          throw e;
        })) throw new Error(`The skill "${name}" is already installed.`);
        await mkdir(root, { recursive: true, mode: 0o700 });
        const staging = await mkdtemp(join(root, ".install-"));
        try {
          const content = join(staging, "files");
          await copySkill(source, content);
          const copied = (await readFile(join(content, "SKILL.md"))).toString("utf8");
          if (copied !== text) throw new Error("SKILL.md changed during import. Try again.");
          await writeFile(join(staging, MANIFEST), JSON.stringify({ name, description, source, enabled: true }), { mode: 0o600 });
          await rename(staging, destination);
        } finally { await rm(staging, { recursive: true, force: true }); }
        return list();
      });
    },
    enable({ name, enabled }) {
      return change(async () => {
        const entry = await info(name);
        const path = join(folder(name), MANIFEST);
        await writeFile(path + ".new", JSON.stringify({ ...entry, enabled: enabled === true }), { mode: 0o600 });
        await rename(path + ".new", path);
        return list();
      });
    },
    remove({ name }) {
      return change(async () => {
        const path = folder(name);
        const target = join(root, `.removed-${crypto.randomUUID()}`);
        await rename(path, target);
        await rm(target, { recursive: true, force: true });
        return list();
      });
    },
    async selected(name) {
      const entry = await info(name);
      if (!entry.enabled) throw new Error(`The skill "${name}" is disabled. Choose an enabled skill for this turn.`);
      const content = await realpath(join(folder(name), "files"));
      const text = (await safeFile(content, join(content, "SKILL.md"), MAX_INSTRUCTIONS)).toString("utf8");
      const { instructions } = metadata(text);
      return {
        name, instructions,
        async read(path) {
          const target = referencePath(content, path);
          try {
            const bytes = await safeFile(content, target, MAX_REFERENCE);
            const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
            if (text.includes("\0")) throw new Error();
            return text;
          } catch (e) {
            if (e.code === "ENOENT") throw new Error("That reference was not found in the installed skill.");
            throw new Error(`The skill reference "${basename(target)}" could not be read as a bounded text file inside the skill folder.`);
          }
        },
      };
    },
  };
}

export const SKILL_REFERENCE = {
  type: "function",
  function: {
    name: "read_skill_file",
    description: "Read a supporting text file from the selected skill using its relative path.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
};
