// A stand-in for `imsg rpc`: the folder in its argument holds the "Messages" it reads and sends.
//   messages.jsonl   every message there is; new lines are passed on as they arrive
//   sent.jsonl       what it was asked to send
//   mode             "ok" (default), "uncertain", "error", "hang" or "noaccess"
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";

const dir = process.argv[2];
const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");
const lines = (name) => read(name).split("\n").filter(Boolean).map((l) => JSON.parse(l));
const mode = () => read("mode").trim() || "ok";
const say = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);

createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    const reply = (result) => say({ id, result });
    if (method === "status") reply({ database: { ready: mode() !== "noaccess" } });
    else if (method === "chats.list") reply({ chats: [{ id: 1 }] });
    else if (method === "messages.history") reply({ messages: lines("messages.jsonl").slice(-1) });
    else if (method === "chats.get") reply({ chat: { service: params.chat_id === 2 ? "SMS" : "iMessage" } });
    else if (method === "watch.subscribe") {
      let since = params.since_rowid;
      reply({ subscription: 1 });
      setInterval(() => {
        for (const m of lines("messages.jsonl").filter((m) => m.id > since)) {
          since = m.id;
          say({ method: "message", params: { subscription: 1, message: m } });
        }
      }, 20);
    } else if (method === "send") {
      appendFileSync(join(dir, "sent.jsonl"), `${JSON.stringify(params)}\n`);
      const n = lines("sent.jsonl").length;
      if (mode() === "hang") return;
      if (mode() === "uncertain") return say({ id, error: { code: -32001, message: "delivery may have completed", data: { retry_safe: false } } });
      if (mode() === "error") return say({ id, error: { code: -32003, message: "Not authorized to send Apple events to Messages. (-1743)" } });
      // As Messages does, the sent text shows up with its own id.
      appendFileSync(join(dir, "messages.jsonl"), `${JSON.stringify({ id: 10_000 + n, guid: `OUT-${n}`, is_from_me: true, chat_id: 1, text: params.text })}\n`);
      reply({ ok: true });
    }
  })
  .on("close", () => process.exit(0));
