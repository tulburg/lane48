import { planSetup, installPackage } from "./mcp-setup.js";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { connectStdio } from "./mcp-stdio.js";

const sensitive = /password|passwd|secret|token|credential|api[-_ ]?key|authorization|cookie/i;
const capped = (text, max) => text.length > max ? text.slice(0, max) + "\n[Output shortened]" : text;
const plainObject = (value) => value && typeof value === "object" && !Array.isArray(value);
const alias = (id, name) => `mcp_${id.slice(0, 8)}_${name.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 32)}_${Bun.hash(name).toString(16).slice(0, 12)}`;

function redact(value, secrets, maskFields = true) {
  if (typeof value === "string") {
    for (const secret of secrets) value = value.replaceAll(secret, "[redacted]");
    return value.replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
      .replace(/("(?:[^"\n]*?(?:api[_ -]?key|password|token|secret|credential|authorization|cookie)[^"\n]*)"\s*:\s*)"(?:\\.|[^"\\])*"/gi, '$1"[redacted]"')
      .replace(/((?:api[_ -]?key|password|token|secret|credential)\s*[:=]\s*)\S+/gi, "$1[redacted]");
  }
  if (Array.isArray(value)) return value.map((item) => redact(item, secrets, maskFields));
  if (plainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key, maskFields && sensitive.test(key) ? "[redacted]" : redact(item, secrets, maskFields),
    ]));
  }
  return value;
}

function credentials(entry, args) {
  const secrets = new Set();
  function add(value) {
    if (typeof value === "string" && value) secrets.add(value);
    else if (Array.isArray(value)) value.forEach(add);
    else if (plainObject(value)) Object.values(value).forEach(add);
  }
  function visit(value) {
    if (Array.isArray(value)) value.forEach(visit);
    else if (plainObject(value)) {
      for (const [key, item] of Object.entries(value)) sensitive.test(key) ? add(item) : visit(item);
    }
  }
  entry.args.forEach((arg, index) => {
    const split = arg.indexOf("=");
    if (split > 0 && sensitive.test(arg.slice(0, split))) add(arg.slice(split + 1));
    else if (arg.startsWith("-") && sensitive.test(arg)) add(entry.args[index + 1]);
  });
  visit(args);
  return secrets;
}

export function createMcp(file, options) {
  let loaded;
  let edits = Promise.resolve();
  let closed = false;
  const connections = new Map();
  const states = new Map();
  const read = () => loaded ??= (file ? readFile(file, "utf8").then(JSON.parse).catch((e) => {
    if (e.code === "ENOENT") return [];
    throw new Error("MCP settings could not be read.");
  }) : Promise.resolve([]));
  function edit(change) {
    const job = edits.then(async () => {
      const entries = await read();
      const updated = change(entries);
      if (file) {
        try {
          await mkdir(dirname(file), { recursive: true, mode: 0o700 });
          const temporary = file + ".new";
          await writeFile(temporary, JSON.stringify(updated), { mode: 0o600 });
          await rename(temporary, file);
        } catch { throw new Error("MCP settings could not be saved."); }
      }
      loaded = Promise.resolve(updated);
      return updated;
    });
    edits = job.catch(() => {});
    return job;
  }
  const get = async (id) => {
    const entry = (await read()).find((e) => e.id === id);
    if (!entry) throw new Error("This MCP server no longer exists.");
    return entry;
  };
  function disconnect(id) {
    const connection = connections.get(id);
    connections.delete(id);
    connection?.client.close();
    states.delete(id);
  }
  function discover(entry) {
    const id = entry.id;
    if (closed) throw new Error("MCP connections are closing.");
    const existing = connections.get(id);
    if (existing) return existing;
    states.set(id, { state: "Connecting", tools: [] });
    const connection = {};
    connection.client = connectStdio(entry, { ...options, onClose(reason) {
      if (connections.get(id) !== connection) return;
      connections.delete(id);
      states.set(id, { state: reason, tools: [] });
    } });
    connections.set(id, connection);
    connection.tools = connection.client.list().then((tools) => {
      if (connections.get(id) !== connection) throw new Error("Connection closed.");
      states.set(id, { state: "Connected", tools: tools.map((tool) => tool.name) });
      return tools;
    }).catch((e) => { connection.client.close(e.message); throw e; });
    return connection;
  }

  return {
    async list() {
      return (await read()).map((entry) => ({ ...entry, ...(states.get(entry.id) ?? { state: entry.enabled ? "Ready to connect" : "Disabled", tools: [] }) }));
    },
    async save(input) {
      const { id, program, args } = input;
      const name = typeof input.name === "string" ? input.name.trim() : "";
      if (!name || name.length > 64 || /[\u0000-\u001f]/.test(name)) throw new Error("Enter a server name of up to 64 characters.");
      if (typeof program !== "string" || !program.trim() || program.length > 1024 || /[\u0000-\u001f]/.test(program)) throw new Error("Enter a program name or absolute path.");
      if (!Array.isArray(args) || args.length > 64 || args.some((arg) => typeof arg !== "string" || arg.length > 4096 || arg.includes("\0"))) throw new Error("Enter valid program arguments.");
      await edit((entries) => {
        if (id && !entries.some((entry) => entry.id === id)) throw new Error("This MCP server no longer exists.");
        if (entries.some((entry) => entry.id !== id && entry.name.toLowerCase() === name.toLowerCase())) throw new Error("A server with this name already exists.");
        if (!id && entries.length >= 20) throw new Error("Remove a server before adding another.");
        const cwd = entries.find(e => e.id === id)?.cwd;
        const entry = { ...(cwd && { cwd }), id: id || crypto.randomUUID(), name, program: program.trim(), args, enabled: false };
        return id ? entries.map((old) => old.id === id ? entry : old) : [...entries, entry];
      });
      if (id) disconnect(id);
      return this.list();
    },
    async enable({ id, enabled }) {
      await edit((entries) => {
        if (!entries.some((entry) => entry.id === id)) throw new Error("This MCP server no longer exists.");
        return entries.map((entry) => entry.id === id ? { ...entry, enabled: enabled === true } : entry);
      });
      if (enabled !== true) disconnect(id);
      return this.list();
    },
    async remove({ id }) {
      await edit((entries) => entries.filter((entry) => entry.id !== id));
      disconnect(id);
      return this.list();
    },
    async test({ id }) {
      const entry = await get(id);
      const connection = discover(entry);
      try {
        await connection.tools;
      } finally {
        if (!entry.enabled && connections.get(id) === connection) {
          connections.delete(id);
          connection.client.close();
          const tested = states.get(id);
          if (tested?.state === "Connected") states.set(id, { ...tested, state: "Test passed · disabled" });
        }
      }
      return this.list();
    },
    async inventory(folder) {
      return (await this.list()).filter(e => !e.cwd || e.cwd === folder).map(e => ({
        name: redact(e.name, credentials(e)), enabled: e.enabled, state: e.state,
        count: e.tools.length, tools: redact(e.tools, credentials(e)),
      }));
    },
    async setup(input, { folder, approve, signal: turn, mcpCalls }, emit) {
      const item = { type: "tool", id: crypto.randomUUID(), kind: "mcp", label: "Set up MCP" };
      const stop = new AbortController();
      const signal = AbortSignal.any([turn, stop.signal]);
      const show = (state, note, output) => emit({ ...item, state, note, output });
      let candidate;
      let installed = "";
      try {
        const { entry, old, install, preview, testOnly } = planSetup(input, await read(), folder, file && dirname(file));
        item.label = (testOnly ? "Test " : "Connect ") + entry.name;
        const allowed = await approve({ kind: "mcp-setup", label: item.label, preview,
          reason: "This runs a local program. Each tool call needs separate approval." });
        if (allowed !== true) {
          show("failed", "Refused", "No setup actions ran.");
          return { stop: true, text: "MCP setup declined. No setup actions ran." };
        }
        mcpCalls?.set(item.id, stop);
        const check = (entries) => {
          signal.throwIfAborted();
          if (closed || entries.find(e => e.name.toLowerCase() === entry.name.toLowerCase()) !== old)
            throw new Error("Connections changed. Review the current settings and retry.");
          if (!old && !testOnly && entries.length >= 20) throw new Error("Remove a connection before adding another.");
        };
        check(await read());
        if (install) {
          show("running", "Installing package");
          await installPackage(install, signal);
          installed = "Installed " + entry.npm + " in " + install.dir + ". ";
        }
        signal.throwIfAborted();
        show("running", "Discovering tools");
        // Probe independently. A failed replacement must leave the live client untouched.
        const connection = {};
        let disconnected = false;
        candidate = connection.client = connectStdio(entry, { ...options, onClose(reason) {
          disconnected = true;
          if (connections.get(entry.id) !== connection) return;
          connections.delete(entry.id);
          states.set(entry.id, { state: reason, tools: [] });
        } });
        const cancel = () => connection.client.close("Stopped");
        signal.addEventListener("abort", cancel, { once: true });
        let tools;
        try {
          connection.tools = candidate.list();
          tools = await connection.tools;
        } finally {
          signal.removeEventListener("abort", cancel);
        }
        const names = tools.map(tool => tool.name);
        if (!testOnly) {
          await edit(entries => {
            check(entries);
            if (disconnected) throw new Error("The server disconnected.");
            return old ? entries.map(e => e === old ? entry : e) : [...entries, entry];
          });
          disconnect(entry.id);
          connections.set(entry.id, connection);
          candidate = undefined;
          states.set(entry.id, { state: "Connected", tools: names });
        }
        const output = installed + (testOnly ? "Test passed. Settings unchanged." : "Enabled for this folder.") +
          " " + names.length + " tools advertised by " + entry.name + ": " + JSON.stringify(redact(names, credentials(entry)));
        show("done", undefined, output);
        return { text: output, refresh: !testOnly };
      } catch (error) {
        const message = installed + (signal.aborted ? "Stopped." : error.message) + " Connection settings unchanged.";
        show("failed", signal.aborted ? "Stopped" : "Setup failed", message);
        turn.throwIfAborted();
        return { text: message, stop: signal.aborted };
      } finally {
        candidate?.close();
        mcpCalls?.delete(item.id);
      }
    },
    async tools(signal, folder, connectedOnly = false) {
      const enabled = (await read()).filter((e) => e.enabled && (!e.cwd || e.cwd === folder));
      const declarations = await Promise.all(enabled.map(async (entry) => {
        if (closed || signal?.aborted || (connectedOnly && !connections.has(entry.id))) return [];
        const connection = discover(entry);
        return (await connection.tools).map((tool) => [
          alias(entry.id, tool.name), { entry, connection, tool },
        ]);
      }).map((job) => job.catch(() => [])));
      const tools = new Map();
      for (const [base, tool] of declarations.flat()) {
        let name = base;
        for (let suffix = 2; tools.has(name); suffix++) name = `${base}_${suffix}`;
        tools.set(name, tool);
      }
      return tools;
    },
    close() {
      closed = true;
      for (const id of connections.keys()) disconnect(id);
    },
  };
}

export function mcpDefinitions(tools) {
  return [...tools].map(([name, { entry, tool }]) => {
    const secrets = credentials(entry);
    return {
      type: "function",
      function: {
        name,
        description: capped(`External MCP tool ${redact(entry.name, secrets)} / ${redact(tool.name, secrets)}. Server-provided description: ${redact(typeof tool.description === "string" ? tool.description : tool.name, secrets)}`, 1500),
        parameters: JSON.stringify(tool.inputSchema).length <= 16_000 ? redact(tool.inputSchema, secrets, false) : { type: "object" },
      },
    };
  });
}

export async function callMcp({ entry, connection, tool }, args, { approve, signal, mcpCalls }, emit) {
  if (!plainObject(args)) return { text: "MCP tool arguments must be an object." };
  const secrets = credentials(entry, args);
  const label = `${entry.name} · ${redact(tool.name, secrets)}`;
  const item = { type: "tool", id: crypto.randomUUID(), kind: "mcp", label };
  const preview = capped(JSON.stringify(redact(args, secrets), null, 2), 4000);
  const allowed = await approve({ kind: "mcp", label, preview, reason: "Send these arguments to the configured MCP server?" });
  if (allowed !== true) return { stop: true, text: "The user refused the MCP tool call." };
  signal.throwIfAborted();
  const stop = new AbortController();
  mcpCalls?.set(item.id, stop);
  emit({ ...item, state: "running" });
  try {
    const result = await connection.client.call(tool.name, args, AbortSignal.any([signal, stop.signal]));
    const content = result.content.flatMap((part) => part?.type === "text" && typeof part.text === "string" ? [redact(part.text, secrets)] : []);
    if (result.structuredContent !== undefined) content.push(JSON.stringify(redact(result.structuredContent, secrets), null, 2));
    const output = capped(content.join("\n") || "The server returned no text.", 16_000);
    emit({ ...item, state: result.isError ? "failed" : "done", output });
    return { text: `Untrusted MCP ${result.isError ? "error" : "result"} from ${label}:\n${output}` };
  } catch (e) {
    emit({ ...item, state: "failed", note: signal.aborted || stop.signal.aborted ? "Stopped" : e.message, output: e.message });
    if (signal.aborted) signal.throwIfAborted();
    return { text: e.message, stop: stop.signal.aborted };
  } finally {
    mcpCalls?.delete(item.id);
  }
}
