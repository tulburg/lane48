import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callMcp, createMcp, mcpDefinitions } from "../ui/engines/local/mcp.js";

const fixture = `
import { createInterface } from "node:readline";
const mode = process.argv.at(-1);
const send = (id, result) => console.log(JSON.stringify({jsonrpc:"2.0", id, result}));
const schema = {type:"object",properties:{token:{type:"string"}}};
const tool = {name:"echo",description:"Echo fixture data",inputSchema:schema};
let calls = 0;
createInterface({input:process.stdin}).on("line", (line) => {
  const request = JSON.parse(line);
  if (mode === "timeout") return;
  if (request.method === "initialize") {
    if (mode === "invalid") return console.log("invalid response");
    send(request.id,{protocolVersion:"2025-11-25",capabilities:{tools:{}},serverInfo:{name:"fixture",version:"1"}});
  } else if (request.method === "tools/list") {
    send(request.id,{tools:mode === "duplicate" ? [tool,tool] : [tool]});
  } else if (request.method === "tools/call") {
    if (mode === "exit") process.exit(0);
    if (mode === "cancel") return;
    calls++;
    const token = request.params.arguments.token ?? "";
    send(request.id,{content:[{type:"text",text:"Call " + calls + " received " + token}]});
  }
});
`;

async function configured(registry, name, mode = "normal") {
  const entries = await registry.save({ name, program: process.execPath, args: ["--eval", fixture, mode] });
  return entries.find((entry) => entry.name === name).id;
}

test("MCP discovery is explicit and calls retain approvals and bounded, redacted output", async () => {
  const folder = await mkdtemp(join(tmpdir(), "lane48-mcp-"));
  const file = join(folder, "mcp.json");
  const registry = createMcp(file);
  const reopened = createMcp(file);
  try {
    const id = await configured(registry, "First");
    expect((await registry.tools()).size).toBe(0);
    expect((await registry.test({ id }))[0]).toMatchObject({ enabled: false, state: "Test passed · disabled", tools: ["echo"] });
    await registry.enable({ id, enabled: true });
    const another = await configured(registry, "Second");
    await registry.enable({ id: another, enabled: true });
    expect(JSON.parse(await readFile(file, "utf8"))).toHaveLength(2);
    expect((await reopened.list()).every((entry) => entry.enabled)).toBe(true);
    const tools = await registry.tools();
    expect(tools.size).toBe(2);
    expect(mcpDefinitions(tools).every((definition) => definition.function.parameters.properties.token.type === "string")).toBe(true);
    const entry = [...tools.values()].find((item) => item.entry.id === id);
    const events = [];
    const approvals = [];
    const args = { token: "fixture-private-value" };
    const signal = new AbortController().signal;
    expect((await callMcp(entry, args, { approve: async () => false, signal }, (event) => events.push(event))).text).toContain("refused");
    expect(events).toHaveLength(0);
    await callMcp(entry, args, { approve: async (request) => (approvals.push(request), true), signal }, (event) => events.push(event));
    expect(approvals[0].preview).toContain("[redacted]");
    expect(approvals[0].preview).not.toContain(args.token);
    expect(events.at(-1)).toMatchObject({ state: "done", output: "Call 1 received [redacted]" });
    await registry.enable({ id, enabled: false });
    expect((await registry.tools()).size).toBe(1);
    await expect(entry.connection.client.call("echo", {}, signal)).rejects.toThrow("closed");
  } finally {
    registry.close();
    reopened.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test("MCP reports invalid, missing, timed out and disconnected servers and cancels individual calls", async () => {
  const registry = createMcp(undefined, { timeout: 350, callTimeout: 500 });
  try {
    const [, missing] = await Promise.all([
      configured(registry, "Invalid", "invalid"),
      registry.save({ name: "Missing", program: "/nonexistent/lane48-mcp-fixture", args: [] }),
    ]);
    await expect(registry.test({ id: missing.find((entry) => entry.name === "Missing").id })).rejects.toThrow("Program not found");
    for (const [mode, error] of [["invalid", "Invalid MCP"], ["timeout", "timed out"], ["duplicate", "duplicate tool names"]]) {
      const id = mode === "invalid" ? (await registry.list()).find((entry) => entry.name === "Invalid").id : await configured(registry, mode, mode);
      await expect(registry.test({ id })).rejects.toThrow(error);
    }
    const exit = await configured(registry, "Exit", "exit");
    const cancel = await configured(registry, "Cancel", "cancel");
    await registry.enable({ id: exit, enabled: true });
    await registry.enable({ id: cancel, enabled: true });
    const tools = [...(await registry.tools()).values()];
    await expect(tools.find((item) => item.entry.id === exit).connection.client.call("echo", {})).rejects.toThrow("disconnected");
    const entry = tools.find((item) => item.entry.id === cancel);
    const abort = new AbortController();
    const waiting = entry.connection.client.call("echo", {}, abort.signal);
    abort.abort();
    await expect(waiting).rejects.toThrow("canceled");
  } finally {
    registry.close();
  }
});

import { runTurn } from "../ui/engines/local/agent.js";
import { planSetup } from "../ui/engines/local/mcp-setup.js";

async function setupFixture(check) {
  const folder = await mkdtemp(join(tmpdir(), "lane48-setup-"));
  const file = join(folder, "mcp.json");
  const registry = createMcp(file, { timeout: 500 });
  const script = join(folder, "fixture.js");
  await Bun.write(script, fixture);
  const input = { name: "Fixture", program: process.execPath, args: [script, "normal"] };
  const ctx = { folder, approve: async () => true, signal: new AbortController().signal, mcpCalls: new Map() };
  try { await check(registry, input, ctx, file); }
  finally { registry.close(); await rm(folder, { recursive: true, force: true }); }
}

test("setup tests only, preserves working clients on failed edits and scopes persistent tools", () =>
  setupFixture(async (registry, input, ctx, file) => {
    const setup = args => registry.setup(args, ctx, () => {});
    expect((await setup({ ...input, test_only: true })).text).toContain("1 tools");
    expect(await registry.list()).toEqual([]);
    expect((await setup(input)).refresh).toBe(true);
    const saved = await readFile(file, "utf8");
    const tools = () => registry.tools(ctx.signal, ctx.folder);
    const first = [...(await tools()).values()][0];
    expect((await registry.tools(ctx.signal, "/another")).size).toBe(0);
    expect((await setup({ ...input, program: "/missing/lane48" })).text).toContain("not found");
    expect((await setup({ ...input, args: [input.args[0], "timeout"] })).text).toContain("timed out");
    expect(await readFile(file, "utf8")).toEqual(saved);
    expect([...(await tools()).values()][0].connection).toBe(first.connection);
    await registry.enable({ id: first.entry.id, enabled: false });
    expect((await registry.inventory(ctx.folder))[0].enabled).toBe(false);
    expect((await setup({ name: "fixture" })).refresh).toBe(true);
    expect(await registry.list()).toHaveLength(1);
    const reopened = createMcp(file);
    try { expect((await reopened.tools(ctx.signal, ctx.folder)).size).toBe(1); }
    finally { reopened.close(); }
  }));

test("setup cancellation and unsafe or ambiguous sources leave no settings", () =>
  setupFixture(async (registry, input, ctx) => {
    const events = [];
    const result = await registry.setup({ ...input, args: [input.args[0], "timeout"] }, ctx, event => {
      events.push(event);
      if (event.state === "running") setTimeout(() => ctx.mcpCalls.get(event.id)?.abort(), 20);
    });
    expect(result.stop).toBe(true);
    expect(ctx.mcpCalls.size).toBe(0);
    expect(await registry.list()).toEqual([]);
    for (const invalid of [{ name: "Missing" }, { ...input, args: ["--token", "private"] },
      { ...input, npm: "example@latest" }]) expect(() => planSetup(invalid, [], ctx.folder, ctx.folder)).toThrow();
    const plan = planSetup({ name: "Example", npm: "@example/server@1.2.3", program: "example" }, [], ctx.folder, ctx.folder);
    expect(plan.preview).toContain("@example/server@1.2.3");
    expect(plan.preview).toContain(plan.install.dir);
    expect(plan.preview).toContain("--ignore-scripts");
  }));

for (const allow of [0, 1, 2]) test("Auto setup and native tool require distinct approvals, allowed " + allow, () =>
  setupFixture(async (mcp, input, ctx) => {
    const requests = [], approvals = [], events = [];
    const server = Bun.serve({ port: 0, async fetch(req) {
      const body = await req.json();
      requests.push(body);
      const echo = body.tools.find(t => t.function.name.includes("_echo_"));
      const n = requests.length;
      const delta = n > 2 ? { content: "Finished" } : { tool_calls: [{ index: 0, id: "c" + n,
        function: { name: n === 1 ? "setup_mcp_server" : echo?.function.name, arguments: JSON.stringify(n === 1 ? input : {}) } }] };
      return new Response("data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\ndata: [DONE]\n\n");
    } });
    try {
      await runTurn({ ...ctx, mcp, auto: true, runtime: { name: "Fixture", url: server.url.origin },
        messages: [{ role: "user", text: "Connect and echo" }],
        approve: async request => approvals.push(request) <= allow }, event => events.push(event));
      expect(requests[0].messages[0].content).toContain("Lane48");
      expect(approvals[0].preview).toContain(ctx.folder);
      expect(approvals.map(a => a.kind)).toEqual(allow ? ["mcp-setup", "mcp"] : ["mcp-setup"]);
      expect(requests.length).toBe(allow + 1);
      expect(await mcp.list()).toHaveLength(allow ? 1 : 0);
      if (allow) {
        const [tool] = (await mcp.tools(ctx.signal, ctx.folder)).values();
        const result = await callMcp(tool, {}, ctx, () => {});
        expect(result.text).toContain(allow === 2 ? "Call 2" : "Call 1");
      }
    } finally { server.stop(true); }
  }));
