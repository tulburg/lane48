# The engine interface

The shell (everything in `ui/` outside `ui/engines/`) reaches the model setup only through this interface. An engine can be deleted and rebuilt without changing the shell.

`ui/settings.json` names the engine: `{ "engine": "fake" }` loads `ui/engines/fake/engine.js`. If it is missing or broken, the shell still opens, shows past sessions and says why it cannot run a turn.

## What an engine exports

`createEngine({ startProcess })` returns, or resolves to, an object with:

| Member | What it does |
|---|---|
| `name` | Shown in the window and saved with each turn. |
| `health()` | Resolves to `{ ok: true }` or `{ ok: false, reason }`. The reason is shown to the user. `{ ok: false, starting: true, reason }` means the model is on its way: the window keeps checking every two seconds, and a message sent meanwhile waits for it instead of failing. |
| `models()` | Resolves to a list of `{ id, name, label, images, effort, default }`, the default first. Each session keeps the model it was created with, the one chosen in Settings for new sessions, and can change it in the composer; a model no longer listed falls back to the default (S-30). `images` is true when the model reads images; the shell then lets images be sent, and otherwise says so before sending. |
| `title({ model, messages })` | Optional (S-22). Resolves to a short title for the conversation, or null. Lane48 asks after a new session's first finished reply, up to three times until it gets one, and keeps the first line of the first message otherwise. The local engine sends one small request with no tools and a 40 second limit, and skips it while a turn uses another model. |
| `watch(f)` | Optional. Calls `f` whenever the engine's model server changes state on its own (it crashed, came back, or cannot start), so the window checks `health()` again at once instead of finding out at the next message. The local engine's process checks its server every 5 seconds from the moment Lane48 starts, restarts it when it stops answering, and sends `{ health }` lines unasked (S-4 v4). |
| `listen(f)`, `stopBackground(id)`, `sessionGone(session)` | Optional (S-14). `f` gets `{ background }` when a background process starts or ends (`{ session, id, command, state, code, output }`, state `running`, `done`, `failed` or `stopped`) and `{ watch }` when a watch fires (`{ session, id, message }`): the window updates the process's row, and runs a turn in that session with the message. `stopBackground` stops one process and what it started; `sessionGone` stops all of a deleted session's. Background processes stop when Lane48 quits. |
| `startTurn(input, emit)` | Runs one turn. Resolves when it ends, rejects if it fails. The error's message is shown to the user. |
| `stopHelper(id)` | Optional (S-15). Stops one queued or running helper. Stopping the parent turn cancels all of its helpers. |

`input` holds:

- `folder`: the session's working directory.
- `session`: the session's id, so background processes started in the turn belong to it (S-14).
- `model`: the id of the model to use: the session's own, or the default when the engine no longer offers it.
- `web`: optional boolean from the session setting. The local engine registers the web tools when this is true. Its model descriptor advertises `web: true` so the shell shows the setting.
- `effort`: optional session setting, one of `off`, `low`, `high`, `xhigh`. Models that advertise `effort: true` receive the choice. The local Qwen4 runtime sends it as `reasoning_effort`, defaults to High, and suppresses thinking rows at Off. Helpers inherit Off and otherwise use Low.
- `browser`: optional session setting. When true, the turn may use Chrome (docs/browser.md). `watchBrowser(f)` tells the window `{ connected, loaded, dir }`.
- `auto`: optional session setting. When true, the local engine checks shell commands before running them in a macOS sandbox. The workspace and a private temporary directory are writable. Network access is blocked. Known dangerous commands are refused and operations outside the sandbox wait for approval. Command rows carry `auto: "allowed"` or `auto: "refused"`. Three consecutive refusals produce an `auto-pause` approval.
- `messages`: the conversation so far as `{ role, text, attachments? }`, `user` or `assistant`, ending with the new message. `attachments` lists files sent with a user message as `{ name, type, path }`: `type` is a MIME type (`image/png`, `text/plain`, `inode/directory` for a folder, `application/octet-stream` when unknown) and `path` is relative to `folder`. Files from outside the folder were already copied into `.lane48/attachments`, so every path is inside it. An engine that cannot use an attachment says so in its reply or with an error.
- `signal`: an `AbortSignal`. When it aborts, the user pressed Stop: end all work for the turn. Anything emitted afterwards is dropped.

## Running outside the window

An engine that needs files or commands puts them in `ui/engines/<name>/process.js`. `startProcess(onLine, onEnd)` runs it with Bun and resolves to a function that sends it one line. `onLine` gets each line it prints, and `onEnd` is called when it ends. Its input closes when the app quits, and it must then stop everything and exit.

## Events

| Event | Meaning |
|---|---|
| `{ type: "text", delta }` | The next part of the reply. |
| `{ type: "thinking", delta }` | The next part of the model's thinking, when it shows any. Folded away in the window and never sent back as part of the conversation. |
| `{ type: "tool", id, kind, label, state, note, output }` | Tool activity. `kind` is `read`, `change` or `command`; `state` is `running`, `done` or `failed`. Send the same `id` again to update it. `note` is optional. `output` is optional: what the tool gave back, shown when the tool row is opened. |
| `{ type: "approval", id, kind, label, answer, helper? }` | A request for approval. `helper` is the task when it came from a delegated read. `answer(allowed)` is called once with `true` or `false`. |
| `{ type: "approval-lapsed", id }` | The work that requested approval was stopped. Close the pending request. |
| `{ type: "loading", label }` | The model server is loading this turn's model, because another one answered last (S-30). `label: null` when the model first answers. The turn line says "Loading Muse Glimmer 1.5…" meanwhile. Not saved. |
| `{ type: "model-gone", model, now }` | Sent by the shell, not the engine: the session's model is no longer offered, so `now` answers. The session switches to the default and shows one note. |
| `{ type: "waiting" }` | The reply ends with a question, so the session waits for the user. |
| `{ type: "error", message }` | The turn failed. |

## What an engine may do without asking

Decided in D-2. An engine may read and change files inside the session's folder freely. It must ask for approval, and wait for the answer, before it runs any command or touches anything outside the folder. Check the real path, with symbolic links and `..` resolved.

The shell shows requests but cannot see what an engine does, so keeping this rule is the engine's job.

What an engine starts never inherits another agent's identity or credentials (S-32). The local engine removes variables named `CLAUDE*`, `ANTHROPIC*`, `OPENAI*`, `CODEX*`, `OPENCODE*` or ending in `_TOKEN`, `_API_KEY` or `_SECRET` from its own environment when it starts (`ui/engines/local/env.js`), and commands, background jobs and the model server it starts get the same clean copy. MCP servers already get only `PATH`, `HOME`, `LANG`, `LC_ALL`, `TMPDIR` and `USER`. `scripts/app.sh` opens Lane48 without those variables, so a build started from an agent's session runs as one opened from the Dock.

The local engine tells the model which model it is and who made it, from the model's `label` and `maker` in `runtimes.json`: "You run on Qwen4 35B (Qwen4-35B-A3B-oQ4e-mtp), a model made by Alibaba's Qwen team, served by oMLX on this Mac", and to give exactly that name rather than one remembered from training. Without it, Qwen4 said its model was made by Anthropic; with only the label it still called itself Qwen 3.5 Max.

The local engine's `run_subagent` tool uses the parent's model and folder with fresh context. Helpers can list, search and read files. They share three execution slots across the engine and wait for approval before reading outside the folder. Each helper reports a `kind: "helper"` row with its task, steps and result.

The local agent starts substantial work with a message describing the goal. The first text delta of a later agent message may carry `newMessage: true`, so adjacent messages remain separate even if no new tool row appeared between them.

The local agent can optionally call `write_todos` when a checklist would help. Each call supplies the current list of `{ task, status }` entries with statuses `pending`, `in_progress`, or `completed`. A valid call emits `{ type: "tool", kind: "todos", id, todos }` using the same ID for the turn. Keep descriptions consistent as statuses change. The session saves the latest checklist and a timeline entry for each newly completed task.

The local engine's `search_web` and `fetch_page` tools accept a public query or public HTTP(S) URL. Search uses DuckDuckGo Lite. Requests carry no cookies, credentials, referrer, session data or file attachments. Each redirect is checked and DNS is pinned to public addresses for the outgoing request. The tool passes page text to the model as untrusted data and emits `kind: "search-web"` or `kind: "page"` with a browser `link` and expandable `output`. Web access is saved per session and applies when a turn starts.
