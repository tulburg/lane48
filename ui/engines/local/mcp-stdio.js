import { spawn } from "node:child_process";
import { homedir } from "node:os";

const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const LINE_LIMIT = 1024 * 1024;
const inherited = ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "USER"];

export function connectStdio(entry, { timeout = 8000, callTimeout = 30_000, onClose = () => {} } = {}) {
  const env = Object.fromEntries(inherited.filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
  const child = spawn(entry.program, entry.args, { cwd: entry.cwd ?? homedir(), env, stdio: ["pipe", "pipe", "ignore"], detached: true });
  const pending = new Map();
  let nextId = 0;
  let buffer = "";
  let ended;
  let reaped = false;
  const send = (message) => { if (!ended) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n"); };
  const terminate = (signal) => {
    if (!child.pid || reaped) return;
    try { process.kill(-child.pid, signal); } catch { /* the process group already stopped */ }
  };
  function close(reason = "Connection closed.") {
    if (ended) return;
    ended = new Error(reason);
    for (const request of pending.values()) request.finish(ended);
    child.stdin.end();
    terminate("SIGTERM");
    setTimeout(() => terminate("SIGKILL"), 400).unref();
    onClose(reason);
  }

  child.on("error", (e) => close(e.code === "ENOENT" ? "Program not found. Check its path." : "The program could not be started."));
  child.on("exit", () => { close("The server disconnected."); reaped = true; });
  child.stdin.on("error", () => close("The server disconnected."));
  child.stdout.on("error", () => close("The server disconnected."));
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while (!ended && (newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (Buffer.byteLength(line) > LINE_LIMIT) return close("The server response exceeded the size limit.");
      let message;
      try { message = JSON.parse(line); } catch { return close("Invalid MCP response. The program must write JSON-RPC to stdout."); }
      if (!message || message.jsonrpc !== "2.0") return close("Invalid MCP response.");
      if (typeof message.method === "string" && Object.hasOwn(message, "id")) {
        if (message.method === "ping") send({ id: message.id, result: {} });
        else send({ id: message.id, error: { code: -32601, message: "Client method unavailable" } });
        continue;
      }
      const request = pending.get(message.id);
      if (!request) continue;
      if (Object.hasOwn(message, "error") === Object.hasOwn(message, "result")) return close("Invalid MCP response.");
      request.finish(message.error ? new Error("The server rejected the MCP request.") : null, message.result);
    }
    if (!ended && Buffer.byteLength(buffer) > LINE_LIMIT) close("The server response exceeded the size limit.");
  });

  function request(method, params, { signal, ms = timeout } = {}) {
    if (ended) return Promise.reject(ended);
    if (signal?.aborted) return Promise.reject(new Error("MCP call canceled."));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const cancel = (reason) => {
        send({ method: "notifications/cancelled", params: { requestId: id, reason } });
        finish(new Error(reason));
      };
      const abort = () => cancel("MCP call canceled.");
      const timer = setTimeout(() => {
        if (method === "initialize") close("MCP initialization timed out.");
        else cancel(method === "tools/list" ? "MCP tool discovery timed out." : "MCP tool call timed out.");
      }, ms);
      function finish(error, result) {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        pending.delete(id);
        if (error) reject(error);
        else resolve(result);
      }
      pending.set(id, { finish });
      signal?.addEventListener("abort", abort, { once: true });
      send({ id, method, params });
    });
  }

  const ready = request("initialize", {
    protocolVersion: versions[0], capabilities: {}, clientInfo: { name: "Lane48", version: "0.1.0" },
  }).then((result) => {
    if (!versions.includes(result?.protocolVersion) || !result.capabilities || typeof result.capabilities !== "object" || typeof result.serverInfo?.name !== "string") {
      throw new Error("Invalid or unsupported MCP initialization response.");
    }
    send({ method: "notifications/initialized" });
    return Object.hasOwn(result.capabilities, "tools");
  }).catch((e) => { close(e.message); throw e; });

  return {
    close,
    async list() {
      if (!(await ready)) return [];
      const tools = new Map();
      const cursors = new Set();
      let cursor;
      do {
        const page = await request("tools/list", cursor ? { cursor } : {});
        if (!Array.isArray(page?.tools)) throw new Error("Invalid MCP tool list.");
        for (const tool of page.tools) {
          if (typeof tool?.name !== "string" || !tool.name || tool.name.length > 128 || tool.inputSchema?.type !== "object") {
            throw new Error("Invalid MCP tool definition.");
          }
          if (tools.has(tool.name)) throw new Error("The server listed duplicate tool names.");
          tools.set(tool.name, tool);
        }
        cursor = page.nextCursor;
        if (tools.size > 200 || (cursor !== undefined && (typeof cursor !== "string" || !cursor || cursors.has(cursor))) || cursors.size >= 19 && cursor) {
          throw new Error("The MCP tool list exceeded its limits or has invalid pagination.");
        }
        if (cursor) cursors.add(cursor);
      } while (cursor);
      return [...tools.values()];
    },
    async call(name, args, signal) {
      await ready;
      const result = await request("tools/call", { name, arguments: args }, { signal, ms: callTimeout });
      if (!Array.isArray(result?.content)) throw new Error("Invalid MCP tool result.");
      return result;
    },
  };
}
