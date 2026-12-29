import { mkdir, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, sep } from "node:path";

export const MCP_ACTIONS = [
  { type: "function", function: {
    name: "list_mcp_servers",
    description: "Inspect Lane48 connections, state and advertised tools for this project without starting anything.",
    parameters: { type: "object", properties: {} },
  } },
  { type: "function", function: {
    name: "setup_mcp_server",
    description: "Ask for approval to install or reuse a local MCP server, test discovery, then save and enable for this project. For saved servers pass only name. Spill is not an MCP server: use its spill command (spill code) instead. Ask the user about unclear sources. Never pass secrets.",
    parameters: { type: "object", required: ["name"], additionalProperties: false, properties: {
      name: { type: "string" },
      program: { type: "string", description: "Executable on PATH or absolute path. With npm, the package binary name." },
      npm: { type: "string", description: "Optional exact package@version on npm. Omit for installed programs." },
      args: { type: "array", items: { type: "string" }, description: "Literal launch arguments." },
      test_only: { type: "boolean", description: "Discover only without saving or enabling." },
    } },
  } },
];

const binary = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const pinned = /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)@(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?)$/;
const clean = value => typeof value === "string" && value.length <= 4096 &&
  !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|bearer\s|(?:password|passwd|secret|token|credential|api[-_ ]?key|authorization|cookie)\b|:\/\/[^/]*@/i.test(value);

export function planSetup(input, entries, folder, root) {
  const { name, npm, test_only = false } = input;
  if (Object.keys(input).some(k => !Object.hasOwn(MCP_ACTIONS[1].function.parameters.properties, k)) ||
      !clean(name) || !name.trim() || name.length > 64 || typeof test_only !== "boolean" || !isAbsolute(folder))
    throw new Error("Check the server name and setup fields. Use Settings for credentials.");
  const old = entries.find(e => e.name.toLowerCase() === name.trim().toLowerCase());
  if (old?.cwd && old.cwd !== folder) throw new Error("That name belongs to another project. Choose a different name.");
  const args = input.args ?? (input.program || npm ? [] : old?.args ?? []);
  let program = input.program ?? old?.program;
  if (!program) throw new Error("Ask the user for an installed executable or exact npm package version and binary.");
  if (!clean(program) || program.length > 1024 || !Array.isArray(args) || args.length > 64 || !args.every(clean))
    throw new Error("Use literal launch arguments without secrets. Manage credentials in Settings.");
  let install;
  if (npm !== undefined) {
    const match = typeof npm === "string" && npm.length <= 240 && pinned.exec(npm);
    if (!match || !binary.test(program) || !root) throw new Error("Specify an exact npm package@version and binary name.");
    const dir = join(root, "mcp-packages", crypto.randomUUID());
    install = { dir, packageName: match[1], version: match[2], bin: program,
      command: [process.execPath, "add", "--ignore-scripts", "--registry=https://registry.npmjs.org", npm] };
    program = join(dir, "node_modules", ".bin", program);
    if (old?.npm === npm && old.bin === input.program && Bun.which(old.program)) {
      program = old.program;
      install = undefined;
    }
  } else {
    if (!isAbsolute(program) && !binary.test(program)) throw new Error("Use a program name or absolute path.");
    program = Bun.which(program) ?? program;
    if (!isAbsolute(program)) throw new Error("Program not found. Check the path or ask for an exact package version.");
  }
  const entry = { id: old?.id ?? crypto.randomUUID(), name: name.trim(), program, args: [...args], enabled: true, cwd: folder };
  if (npm) Object.assign(entry, { npm, bin: input.program });
  else if (old?.npm && old.program === program) Object.assign(entry, { npm: old.npm, bin: old.bin });
  const preview = [
    ...(install ? ["Install from npm in " + install.dir, JSON.stringify(install.command)] : ["Reuse " + (entry.npm || program)]),
    "Launch " + JSON.stringify([program, ...args]),
    "Working folder " + JSON.stringify(folder),
    "Test initialization and list tools only.",
    test_only ? "Leave Connections unchanged." :
      (old ? "Replace " + old.name : "Save " + entry.name) + " in Settings → Connections and enable for this folder, including future sessions.",
  ].join("\n");
  return { entry, old, install, preview, testOnly: test_only };
}

export async function installPackage({ dir, command, packageName, version, bin }, signal) {
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(join(dir, "package.json"), '{"private":true}', { flag: "wx" });
    signal.throwIfAborted();
    const child = Bun.spawn(command, { cwd: dir, stdin: "ignore", stdout: "ignore", stderr: "ignore",
      env: { HOME: dir, PATH: process.env.PATH, TMPDIR: process.env.TMPDIR } });
    const cancel = () => child.kill("SIGKILL");
    const timer = setTimeout(cancel, 90000);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      if (await child.exited !== 0) throw new Error();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
    const base = join(dir, "node_modules", packageName);
    const manifest = await Bun.file(join(base, "package.json")).json();
    const executable = await realpath(join(dir, "node_modules", ".bin", bin));
    if (manifest.name !== packageName || manifest.version !== version || !executable.startsWith(await realpath(base) + sep))
      throw new Error();
  } catch {
    throw new Error("Package installation or binary verification failed. Check the source, version and binary before retrying.");
  }
}
