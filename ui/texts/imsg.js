// A client for `imsg rpc` (S-13 v3): JSON-RPC 2.0, one object a line. imsg reads new messages and
// sends replies; nothing here reads the Messages database itself.
import { existsSync } from "node:fs";
import { join } from "node:path";

const PLACES = ["/opt/homebrew/opt/imsg/libexec/imsg", "/usr/local/opt/imsg/libexec/imsg"]; // the program, not its wrapper script

// The command that starts imsg with its own permissions, or null when it is not installed.
export function imsgCommand() {
  if (process.env.LANE48_IMSG) return JSON.parse(process.env.LANE48_IMSG); // tests use a stand-in
  const program = PLACES.find(existsSync);
  return program ? [process.execPath, join(import.meta.dir, "disclaim.js"), program, "rpc"] : null;
}

export class ImsgError extends Error {
  constructor({ code, message, data }) {
    super(`${message ?? "imsg failed"}`);
    this.code = code;
    this.detail = typeof data === "string" ? data : (data?.detail ?? "");
    // Only these leave it open whether a text went out; it must then never be sent again.
    this.uncertain = code === -32001 || code === -1 || data?.retry_safe === false;
  }
}

export function startImsg(command, { onMessage, onOverflow, onExit }) {
  const child = Bun.spawn(command, { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const waiting = new Map();
  let next = 0;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    for (const w of waiting.values()) w.reject(new ImsgError({ code: -1, message: "imsg stopped" }));
    waiting.clear();
    onExit();
  };
  (async () => {
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of child.stdout) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop();
      for (const line of lines) {
        let m;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m.id != null && ("result" in m || "error" in m)) {
          const w = waiting.get(m.id);
          waiting.delete(m.id);
          if (m.error) w?.reject(new ImsgError(m.error));
          else w?.resolve(m.result);
        } else if (m.method === "message") onMessage(m.params?.message ?? {});
        else if (m.method === "watch.overflow") onOverflow(Number(m.params?.resume_after_rowid) || 0);
      }
    }
  })().catch(() => {}).finally(end);
  return {
    call(method, params = {}, seconds = 30) {
      if (ended) return Promise.reject(new ImsgError({ code: -2, message: "imsg is not running" }));
      const id = ++next;
      return new Promise((resolve, reject) => {
        const late = setTimeout(() => {
          waiting.delete(id);
          reject(new ImsgError({ code: -1, message: `imsg gave no answer in ${seconds} s` }));
        }, seconds * 1000);
        waiting.set(id, {
          resolve: (r) => (clearTimeout(late), resolve(r)),
          reject: (e) => (clearTimeout(late), reject(e)),
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
        child.stdin.flush();
      });
    },
    close() {
      ended = true;
      child.kill();
    },
  };
}
