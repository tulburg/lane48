// One session's sandbox (S-33), in a process of its own: Anthropic's sandbox runtime keeps one proxy
// and one site callback for a whole process, and the callback does not say which command is asking.
// With a process for each session, a question about a site always reaches the right one.
//
// It never runs a command. It turns one into the sandboxed argv that the engine then starts.
//
// Reads JSON lines:  { start: { sites } } first, { wrap: id, command, allowWrite, denyWrite, denyRead },
//                    { answer: id, allowed }, { report: id }
// Writes JSON lines: { ready: true } or { failed }, { wrapped: id, argv, env | error },
//                    { ask: id, host, port }, { reported: id, lines }

import { createInterface } from "node:readline";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const asks = new Map(); // id -> the runtime's waiting answer
let next = 1;
let sites = [];

const askSite = ({ host, port }) =>
  new Promise((resolve) => {
    const id = next++;
    asks.set(id, resolve);
    write({ ask: id, host, port });
  });

const config = ({ allowWrite = [], denyWrite = [], denyRead = [] } = {}) => ({
  network: { allowedDomains: sites, deniedDomains: [], allowLocalBinding: true, allowMachLookup: ["com.apple.TrustEvaluationAgent"] },
  filesystem: { denyRead, allowWrite, denyWrite, allowGitConfig: true },
  enableWeakerNetworkIsolation: true, // Go programs check certificates through trustd, and curl through the agent above
});

async function start(options) {
  sites = options.sites;
  if (!SandboxManager.isSupportedPlatform()) throw new Error("This Mac is not supported.");
  await SandboxManager.initialize(config(), askSite, true);
}

async function wrap(m) {
  const { argv, env } = await SandboxManager.wrapWithSandboxArgv(m.command, "/bin/sh", config(m), undefined, undefined, { commandId: m.wrap });
  // Only what the runtime adds: the engine decides the rest of a command's environment.
  return { argv, env: Object.fromEntries(Object.entries(env ?? {}).filter(([name, value]) => process.env[name] !== value)) };
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.start) start(m.start).then(() => write({ ready: true }), (e) => write({ failed: e.message }));
  else if (m.wrap) wrap(m).then((made) => write({ wrapped: m.wrap, ...made }), (e) => write({ wrapped: m.wrap, error: e.message }));
  else if (m.answer) {
    asks.get(m.answer)?.(m.allowed === true ? true : { allow: false, reason: "not approved in Lane48" });
    asks.delete(m.answer);
  } else if (m.report) {
    write({ reported: m.report, lines: SandboxManager.getSandboxViolationStore().getViolationsForCommand(m.report).map((v) => v.line) });
  }
});
// The engine has gone, or no longer needs this session's sandbox.
lines.on("close", async () => {
  await Promise.race([SandboxManager.reset().catch(() => {}), new Promise((r) => setTimeout(r, 1000))]);
  process.exit(0);
});
