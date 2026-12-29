import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { AppOut, ClbOut, DplOut, LangPOSIX, Pipe, RdrIn, RdrInOut, RdrOut, parseSync } from "sh-ast";
import { isInside, realPath } from "./paths.js";
import { profiles, sandbox as sharedSandbox, secretPaths, temporaryFolders } from "./sandbox.js";

export { sharedSandbox };

const SANDBOX = "/usr/bin/sandbox-exec";
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
// Sites are asked for by name while a command runs in the sandbox (S-33). These cannot use its proxy.
const DIRECT_NETWORK = new Set(["ssh", "scp", "sftp", "ping", "dig", "nslookup"]);
const SSH_ADDRESS = /^(?:ssh:\/\/|git\+ssh:\/\/|[\w.-]+@[\w.-]+:)/;
const SYSTEM = new Set(["sudo", "doas", "su", "diskutil", "dd", "fdisk", "gpt", "newfs", "mkfs", "mount", "umount", "launchctl", "shutdown", "reboot", "csrutil", "nvram", "softwareupdate", "dscl", "osascript"]);
const WRITES = new Set(["touch", "mkdir", "mkfifo", "rmdir", "rm", "chmod", "chown", "chgrp", "truncate", "tee"]);
const DESTRUCTIVE = new Set(["rm", "rmdir", "chmod", "chown", "chgrp", "truncate", "mv"]);
const GIT_NETWORK = new Set(["clone", "fetch", "pull", "push", "ls-remote"]);
const home = homedir();
const outsideSettings = /^\/(?:Library\/Launch(?:Agents|Daemons)|etc|private\/etc|System)(?:\/|$)/;
const sensitive = (path) => outsideSettings.test(path) || [...secretPaths, ...profiles].some((name) => isInside(path, name));
const refuse = (reason) => ({ action: "refuse", reason });
const ask = (reason) => ({ action: "ask", reason });
// Reading these needs no question: programs and settings that belong to macOS and its tools.
const systemFolders = ["/usr", "/bin", "/sbin", "/opt", "/Applications", "/Library", "/System", "/dev", "/private/etc"];
const short = (path) => (isInside(path, home) ? `~${path.slice(home.length)}` : path);
const sandbox = { action: "sandbox" };
const assignments = /^[a-zA-Z_]\w*=/;
const nextAfterOptions = (args) => args.indexOf("--") < 0 ? args.filter((arg) => !arg?.startsWith("-")) : args.slice(args.indexOf("--") + 1);

function word(node, quoted = false) {
  const parts = [];
  for (const part of node?.Parts ?? []) {
    if (part.Type === "Lit") parts.push(part.Value.replace(quoted ? /\\([\\`"$\n])/g : /\\([\s\S])/g, (_, c) => c === "\n" ? "" : c));
    else if (part.Type === "SglQuoted") parts.push(part.Value);
    else if (part.Type === "DblQuoted") parts.push(word(part, true));
    else if (part.Type === "ParamExp" && part.Param?.Value === "HOME" && !part.Exp && !part.Index && !part.Repl && !part.Slice && !part.Length && !part.Excl) parts.push(home);
    else parts.push(null);
  }
  return parts.includes(null) ? null : parts.join("");
}

// Ported in part from OpenAI Codex's POSIX command safety rules, Apache-2.0.
// Force flags are checked only before the end-of-options marker. Environment assignments are
// stripped before inspecting the executable. Lane48 uses the full shell AST for nested commands.
const forcesRemoval = (args) => {
  for (const token of args) {
    if (token === "--") break;
    if (token === "--force" || /^-[^-]*f/.test(token ?? "")) return true;
  }
  return false;
};

function command(node) {
  let args = (node?.Args ?? []).map((arg) => word(arg));
  while (args.length && ["env", "command", "exec", "nohup", "time", "builtin"].includes(basename(args[0] ?? ""))) {
    const wrapper = basename(args[0]);
    args = args.slice(1);
    if (wrapper === "env") {
      while (args[0] === "-i" || args[0] === "--ignore-environment" || assignments.test(args[0] ?? "")) args.shift();
    }
    if (args[0] === "--") args.shift();
    else if (args[0]?.startsWith("-")) return [null];
  }
  return args;
}

function pipeline(node) {
  return node?.Type === "BinaryCmd" && node.Op === Pipe ? [...pipeline(node.X.Cmd), ...pipeline(node.Y.Cmd)] : [basename(command(node)[0] ?? "")];
}

export async function inspectCommand(source, folder, temps, depth = 0) {
  if (depth > 8 || source.length > 50_000) return ask("The shell command is too complex to check.");
  let tree;
  try { tree = parseSync(source, { Variant: LangPOSIX }); }
  catch { return ask("The shell syntax could not be checked."); }
  const nodes = [tree];
  let decision = sandbox;
  const writePath = async (target, destructive = false) => {
    if (target === null || target.includes("*") || target.includes("?")) return sandbox; // the OS checks expanded destinations
    if (!target || target === "/dev/null") return sandbox;
    const expanded = target === "~" ? home : target.startsWith("~/") ? resolve(home, target.slice(2)) : target;
    const absolute = await realPath(expanded, folder);
    if (sensitive(absolute)) return refuse("Changing system settings or private configuration needs you at the Mac.");
    if ([folder, ...temps].some((root) => isInside(absolute, root))) return sandbox;
    return destructive ? refuse("This command would change something outside the session folder and temporary folders.") : ask("This command needs to write outside the sandbox.");
  };
  // A file or folder the command names outside its own (S-33, D-37), also through a link that leads
  // out. Allowing it lets the command read there (`reads`): it still runs in the sandbox.
  const readPath = async (target) => {
    if (!target || target.includes("://")) return sandbox;
    const real = await realPath(target === "~" ? home : target.startsWith("~/") ? resolve(home, target.slice(2)) : target, folder).catch(() => null);
    if (!real || !existsSync(real) || [folder, ...temps, ...systemFolders].some((root) => isInside(real, root))) return sandbox;
    return { ...ask(`It names ${short(real)}, which is outside this session's folder.`), reads: true };
  };
  const retain = (result) => { if (result.action !== "sandbox" && !(result.reads && decision.action === "ask")) decision = result; };
  while (nodes.length) {
    const node = nodes.pop();
    if (node.Type === "BinaryCmd" && node.Op === Pipe) {
      const chain = pipeline(node);
      if (chain.some((exe) => ["curl", "wget", "fetch"].includes(exe)) && chain.some((exe) => SHELLS.has(exe) || ["python", "python3", "perl", "ruby", "node", "bun"].includes(exe))) return refuse("Downloaded content cannot be piped into an interpreter in Auto mode.");
    }
    if (node.Type === "Redirect" && [RdrOut, AppOut, RdrInOut, ClbOut].includes(node.Op)) {
      const result = await writePath(word(node.Word));
      if (result.action === "refuse") return result;
      retain(result);
    }
    if (node.Type === "Redirect" && node.Op === RdrIn) retain(await readPath(word(node.Word)));
    if (node.Type === "CallExpr") {
      const [executable, ...args] = command(node);
      const name = basename(executable ?? "");
      if (!["echo", "printf"].includes(name)) for (const arg of args) retain(await readPath(arg?.startsWith("-") ? arg.split("=").slice(1).join("=") : arg));
      if (executable === null) retain(ask("The command name could not be determined."));
      if (SYSTEM.has(name) || name === "defaults" && args[0] !== "read") return refuse("System and administrator commands need you at the Mac.");
      if (name === "rm" && forcesRemoval(args)) return refuse("Force removal is refused in Auto mode.");
      if (DESTRUCTIVE.has(name) && args.some((arg) => arg === null)) retain(ask("Auto mode cannot determine what this command changes."));
      const gitCommand = name === "git" ? args.find((arg) => ["push", "config", ...GIT_NETWORK].includes(arg)) : undefined;
      if (gitCommand === "push" && args.some((arg) => /^(?:--force(?:-with-lease|-if-includes)?(?:=|$)|-[^-]*f|\+)/.test(arg ?? ""))) return refuse("Force pushes are refused in Auto mode.");
      if (gitCommand === "config" && args.some((arg) => ["--global", "--system", "--file", "-f"].includes(arg)) && !args.some((arg) => ["--get", "--list", "--get-all", "-l"].includes(arg))) return refuse("Changing Git configuration outside the session needs you at the Mac.");
      if (DIRECT_NETWORK.has(name) || GIT_NETWORK.has(gitCommand) && args.some((arg) => SSH_ADDRESS.test(arg ?? ""))) retain(ask("This command needs network access outside the sandbox."));
      if (gitCommand === "push" || ["npm", "bun", "pnpm", "yarn", "cargo"].includes(name) && args[0] === "publish") retain(ask("This command publishes your work."));
      if (["eval", ".", "source", "xargs"].includes(name)) retain(ask("Auto mode cannot inspect the command this would execute."));
      if (SHELLS.has(name) && args.some((arg) => /^-[^-]*c/.test(arg ?? ""))) {
        const script = args[args.findIndex((arg) => /^-[^-]*c/.test(arg ?? "")) + 1];
        const result = typeof script === "string" ? await inspectCommand(script, folder, temps, depth + 1) : ask("Auto mode could not inspect the nested shell command.");
        if (result.action === "refuse") return result;
        retain(result);
      } else if (SHELLS.has(name) && args.length) {
        retain(ask("Auto mode cannot inspect the shell input for this command."));
      }
      if (name === "trap" && args[0]) {
        const result = await inspectCommand(args[0], folder, temps, depth + 1);
        if (result.action === "refuse") return result;
        retain(result);
      }
      const operands = nextAfterOptions(args);
      const destinations = WRITES.has(name) || name === "mv" ? operands : ["cp", "ln", "install"].includes(name) ? operands.slice(-1) : [];
      for (const path of destinations) {
        const result = await writePath(path, DESTRUCTIVE.has(name));
        if (result.action === "refuse") return result;
        retain(result);
      }
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) nodes.push(...child.filter((item) => item?.Type));
      else if (child?.Type) nodes.push(child);
    }
  }
  return decision;
}

// Programs whose first words name what they do, and how many words that takes. "Always" covers those
// words with any options after them (D-35). Left out on purpose: git, npm, make, interpreters and
// anything else that runs code found in the folder, because a sandboxed command could change that
// code and so leave the sandbox without a question. They ask each time.
const SUBCOMMANDS = { gh: 2, spill: 2 };
const NEVER_ALWAYS = new Set(["gh api", "gh alias", "gh extension", "gh codespace", "gh config", "gh auth", "gh secret", "gh ssh-key", "gh gpg-key", "gh pr", "gh workflow", "gh run"]);
const DELETES = /^(delete|remove|rm|destroy|purge|transfer|archive|edit|rename|sync)$/;
// Beside such a program, these only look, print or move the shell.
const LOOKS = { cd: () => true, pwd: () => true, ls: () => true, echo: () => true, true: () => true, head: optionsOnly, tail: optionsOnly, wc: optionsOnly };
function optionsOnly(args) {
  return args.every((arg) => /^(-|\d+$)/.test(arg));
}

// The name under which `source` can be always allowed in `folder`, such as "gh repo list", or null.
export function rememberable(source, folder) {
  let tree;
  try { tree = parseSync(source, { Variant: LangPOSIX }); }
  catch { return null; }
  const nodes = [tree];
  const names = new Set();
  while (nodes.length) {
    const node = nodes.pop();
    if (node.Type === "Redirect" && !(word(node.Word) === "/dev/null" || node.Op === DplOut)) return null;
    if (node.Type === "Stmt" && (node.Background || node.Coprocess)) return null;
    if (node.Type === "CallExpr") {
      const args = (node.Args ?? []).map((arg) => word(arg));
      if (node.Assigns?.length || args.includes(null) || !args.length) return null;
      const [typed, ...rest] = args;
      const name = basename(typed);
      if (typed === name && Object.hasOwn(LOOKS, name)) {
        if (!LOOKS[name](rest)) return null;
        continue;
      }
      if (!Object.hasOwn(SUBCOMMANDS, name)) return null;
      const program = Bun.which(typed.startsWith("~/") ? resolve(home, typed.slice(2)) : typed, { cwd: folder });
      if (!program || [folder, "/tmp", "/private/tmp"].some((root) => isInside(program, root))) return null;
      const words = rest.slice(0, SUBCOMMANDS[name]);
      if (words.length < SUBCOMMANDS[name] || !words.every((w) => /^[a-z][a-z-]*$/.test(w))) return null;
      if (NEVER_ALWAYS.has(`${name} ${words[0]}`) || words.some((w) => DELETES.test(w))) return null;
      names.add([name, ...words].join(" "));
      continue; // its words are plain text, checked above
    }
    if (!["File", "Stmt", "BinaryCmd", "CallExpr", "Redirect", "Word", "Lit"].includes(node.Type)) return null;
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) nodes.push(...child.filter((item) => item?.Type));
      else if (child?.Type) nodes.push(child);
    }
  }
  return names.size === 1 ? [...names][0] : null;
}

// What to do with a command: "refuse" it, "ask" first, run it in the "sandbox", or run it "outside"
// because you always allow it in this folder (`allowed`, see allowed.js). A refusal always wins.
export async function planCommand(command, folder, allowed = null) {
  if (process.platform !== "darwin" || !existsSync(SANDBOX)) return ask("The macOS sandbox is unavailable.");
  const decision = await inspectCommand(command, folder, await temporaryFolders());
  if (decision.action === "refuse") return decision;
  const name = allowed && rememberable(command, folder);
  if (name && allowed.has(folder, "commands", name)) return { action: "outside" };
  return decision;
}
