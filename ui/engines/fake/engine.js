// Scripted replies behind the real engine interface (docs/engine.md), for building and testing the
// shell without a model. It runs nothing and touches no files, and its replies say so.

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => (clearTimeout(timer), reject(new Error("Stopped")));
    const timer = setTimeout(() => (signal.removeEventListener("abort", stop), resolve()), ms);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}

export function createEngine({ wordMs = 45, toolMs = 600 } = {}) {
  let crashed = false;
  let news = () => {};
  let allowed = []; // what /site was told to always allow
  const stops = new Map(); // id of a simulated helper or background process -> how to stop it

  async function startTurn({ messages, signal, session, folder }, emit) {
    const text = messages.at(-1).text;
    const turn = crypto.randomUUID();
    const say = async (reply) => {
      for (const word of reply.match(/\S+\s*/g)) {
        await pause(wordMs, signal);
        emit({ type: "text", delta: word });
      }
    };
    const tool = async (id, kind, label) => {
      emit({ type: "tool", id: `${turn}-${id}`, kind, label, state: "running", note: "Simulated" });
      await pause(toolMs, signal);
      emit({ type: "tool", id: `${turn}-${id}`, kind, label, state: "done", note: "Simulated", output: `Simulated: nothing was ${kind === "command" ? "run" : kind === "read" ? "read from" : "written to"} ${label}.` });
    };

    if (text === "/ask") {
      await say("This is a simulated question. Which option should I take, the first or the second?");
      emit({ type: "waiting" });
    } else if (text === "/run") {
      await say("I would like to run a command. This is simulated, so nothing runs whatever you choose.");
      const allowed = (await new Promise((answer) => emit({ type: "approval", id: `${turn}-run`, kind: "command", label: "ls", answer }))) === true;
      if (allowed) await tool("run", "command", "ls");
      await say(allowed ? "You allowed it, so this is where its output would go." : "You refused it, so I would carry on without it.");
    } else if (text === "/site") {
      // S-33: a site a command wants to reach, which can be always allowed.
      await say("I would like to read the tide table. This is simulated, so nothing is reached.");
      const entry = { folder, kind: "sites", name: "api.tidesandcurrents.noaa.gov" };
      const said = await new Promise((answer) => emit({ type: "approval", id: `${turn}-site`, kind: "site", label: entry.name, reason: "Asked for by: curl https://api.tidesandcurrents.noaa.gov/tides.json", always: "Always covers this site for every command in this folder.", answer }));
      if (said?.always) allowed = [...allowed.filter((a) => a.folder !== folder), entry, { folder, kind: "commands", name: "gh repo list" }];
      await say(said?.always || said === true ? "You allowed it, so the command would go on." : "You refused it, so I would carry on without it.");
    } else if (text === "/question") {
      // S-25: a question docked on the composer; the answer comes back as text.
      await say("This is simulated. Before I go on, one choice from you.");
      const said = await new Promise((answer) => emit({ type: "approval", id: `${turn}-ask`, kind: "question", label: "How should the worker reach Redis?", options: ["Start a local Redis for this session", "Use REDIS_URL from .env", "Stop the worker for now"], answer }));
      await say(`You answered: ${said}. Nothing was changed, this is simulated.`);
    } else if (text === "/steps") {
      // S-25: a long turn, to see steps fold into one group with the failure kept out.
      for (const word of "Reading the worker and its tests first. ".match(/\S+\s*/g)) {
        await pause(wordMs, signal);
        emit({ type: "thinking", delta: word });
      }
      for (const [i, f] of ["src/worker/queue.js", "src/worker/options.js", ".env.example", "test/retry.test.js"].entries()) await tool(`r${i}`, "read", f);
      const id = `${turn}-edit`;
      emit({ type: "tool", id, kind: "change", label: "src/worker/options.js", state: "running", note: "Simulated" });
      await pause(toolMs, signal);
      emit({ type: "tool", id, kind: "change", label: "src/worker/options.js", state: "done", note: "Simulated", output: "Edited.", diff: "@@ 12\n export const options = {\n-  attempts: 3,\n+  attempts: Number(process.env.RETRY_LIMIT ?? 3),\n   backoff: { type: \"exponential\", delay: 2000 },\n };" });
      await tool("c1", "command", "bun install");
      emit({ type: "tool", id: `${turn}-test`, kind: "command", label: "bun test ./test/retry.test.js", state: "failed", note: "1 of 3 tests failed", output: "Exit code 1.\n(simulated)\n✓ reads RETRY_LIMIT\n✓ falls back to 3\n✗ old name RETRIES still works\n\n2 pass\n1 fail" });
      await say("The limit now reads RETRY_LIMIT and falls back to 3. One test still expects the old name. Nothing here was really run.");
    } else if (text === "/activity") {
      // S-20: a background process that keeps running and two helpers working at once.
      const bg = `${turn}-bg`;
      emit({ type: "tool", id: bg, kind: "background", label: "bun run worker", state: "running", note: bg, output: "(simulated)\nworker listening on :4317" });
      stops.set(bg, () => news({ background: { session, id: bg, state: "stopped", output: "(simulated)\nworker listening on :4317\nstopped" } }));
      const helper = async (n, task, files) => {
        const id = `${turn}-h${n}`;
        const stop = new AbortController();
        stops.set(id, () => stop.abort());
        const steps = [];
        emit({ type: "tool", id, kind: "helper", label: task, state: "running" });
        try {
          for (const f of files) {
            await pause(1800, AbortSignal.any([signal, stop.signal]));
            steps.push(`${f}: done`);
            emit({ type: "tool", id, kind: "helper", label: task, state: "running", output: steps.join("\n") });
          }
          emit({ type: "tool", id, kind: "helper", label: task, state: "done", output: [...steps, "Simulated: nothing was read."].join("\n") });
        } catch (e) {
          if (signal.aborted) throw e;
          emit({ type: "tool", id, kind: "helper", label: task, state: "failed", note: "Stopped", output: steps.join("\n") });
        }
      };
      await Promise.all([
        helper(1, "Find where backoff is set", ["src/worker/backoff.ts", "src/queue/options.ts", ".env.example", "src/worker/retry.ts"]),
        helper(2, "Find the retry limit for jobs", ["src/worker/config.ts", "src/worker/retry.ts", "test/retry.test.js", "README.md", "docs/jobs.md", "src/index.ts"]),
      ]);
      await say("Both helpers are back and the worker keeps running. All of this is simulated.");
    } else if (text === "/markdown") {
      for (const word of "The user wants to see how a reply in Markdown looks. ".match(/\S+\s*/g)) {
        await pause(wordMs, signal);
        emit({ type: "thinking", delta: word });
      }
      await say(
        "## A simulated reply\n\nIt has a list:\n\n- one item with `inline code`\n- a **bold** one and a [link](https://example.com)\n    1. a numbered item inside\n\n```js\nconst greet = (name) => `Hello, ${name}`;\nconsole.log(greet(\"you\"));\n```\n\nAnd HTML that must stay text: <img src=x onerror=alert(1)>\n",
      );
    } else if (text === "/fail") {
      await say("This turn is about to fail on purpose.");
      throw new Error("Simulated failure. Send another message to carry on.");
    } else if (text === "/crash") {
      await say("The engine is about to stop on purpose.");
      crashed = true;
      throw new Error("The engine stopped during this turn.");
    } else if (messages.at(-1).attachments?.length) {
      const names = messages.at(-1).attachments.map((a) => `${a.path} (${a.type})`).join(", ");
      await say(`No model is connected yet, so this reply is scripted. You attached ${names}.`);
    } else {
      await say("No model is connected yet, so this reply is scripted.\n\n");
      await tool("read", "read", "README.md");
      await tool("change", "change", "notes.txt");
      await say(
        "The steps above are simulated: nothing was read or changed in your folder. They show where an agent's work will appear.\n\nOther things to send: /markdown shows a formatted reply, /run asks for approval, /site asks to reach a site, /question asks you to choose, /steps shows a long turn, /activity starts helpers and a process, /ask waits for an answer, /fail fails a turn and /crash stops the engine.",
      );
    }
  }

  return {
    name: "Fake engine",
    // A simulated crash is reported once, then the engine counts as started again.
    async health() {
      if (!crashed) return { ok: true };
      crashed = false;
      return { ok: false, reason: "The fake engine stopped on purpose." };
    },
    models: async () => [{ id: "scripted", name: "Scripted replies", images: true }],
    // S-22: takes a moment, so the placeholder can be seen.
    title: async () => (await pause(toolMs * 3, new AbortController().signal), "Scripted title"),
    listen: (f) => (news = f),
    stopBackground: (id) => (stops.get(id)?.(), stops.delete(id)),
    stopHelper: (id) => (stops.get(id)?.(), stops.delete(id)),
    allowedSettings: async (action, entry) => (action === "remove" && (allowed = allowed.filter((a) => a.folder !== entry.folder || a.name !== entry.name)), allowed),
    startTurn,
  };
}
