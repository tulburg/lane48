# Lane48 design

## The interface rule

Nothing is on the window for information only. Every element leads to a change when used, or appears only at the moment it can lead to one and goes away after. This rule wins over any skill or habit.

## Direction (unslop)

- Product: a Mac window where you hand work in your own folders to a local agent and watch what it reads and changes.
- Character: quiet, exact, accountable.
- World: a workshop bench with a logbook: the folder is the bench, the conversation is the log.
- Moment: the record of what the agent read and changed, set in mono, each file opening in Quick Look.
- Signature: the blue running dot, the only moving thing, shown where an agent is working.

## Every element and the change it leads to

| Element | Change it leads to |
| --- | --- |
| New session | Picks a folder and starts a session |
| Session row | Opens the session; right click opens its menu |
| Running dot on a row | Motion only while a turn runs; no word |
| Amber or red dot on a row | Shown only while the session needs you or failed; opens the session where the request or error is. The words are in the row's description for VoiceOver (S-19) |
| Folder name under a row | Shown only when two sessions share a title, to tell them apart |
| Unread: a blue dot in the status column | Shown until you open the session |
| Due time on a row | Shown within the hour of a schedule; opens the schedules |
| Title in the header | Rename from the session menu or the /rename command |
| Folder in the header | Shows the folder in Finder |
| ⋯ session menu | Schedule a message, Mute or Unmute, Rename, Delete |
| Message bubble actions | Retry on the last reply and Edit on your last message, shown on hover or focus |
| File in a tool row | Opens the file in Quick Look |
| Approval row | Allow or Refuse; after, the answer stays as the record of that decision |
| "Text this session" / "Texts to :code:" in the ⋯ menu | Turns texting on with a code and your own number, or opens it to stop texts; its dialog names the one thing missing (S-13 v3) |
| "Sent by text" on a message | Opens the session's texting, to change or stop it |
| "Started by a watch" on a message | Shows the background process whose watch started the turn (S-14) |
| Stop on a running background process | Ends the process and everything it started (S-14); shown only while it runs |
| Stop on a helper row | Stops that helper. Opening the row shows its file activity and result. If it asks to read outside the folder, the approval names its task (S-15). |
| Web access in the session menu | Turns public web search and page reading on or off for that session's next turn. A web tool row opens the query or page in the browser or expands the text the model received (S-16). |
| Effort chip in the composer (S-19) | Chooses how much the supported model thinks. The setting is saved with the session and applies when its next turn begins (S-18). |
| Always allow in an approval | Only where it can be remembered: a site, or a known command such as `gh repo list` (S-33). It covers that folder alone, and each one is listed under Settings, Auto mode, with Remove. The list is hidden while it is empty. |
| Auto chip in the composer | On by default. One click switches between Auto and Ask first for the session's next turns (S-19). Rows show what Auto mode allowed or refused, and three consecutive refusals pause the turn for a decision (S-17). |
| Composer: Attach, Send, Stop | Icon buttons, 28 round. Send is the off white arrow; Stop takes its place only while a turn runs |
| Status ring | A 14 point ring under the messages, only after 400 ms of waiting with nothing shown (starting the model or thinking), gone at the first words (S-19) |
| Model chip | Shown only when the engine has more than one model; picks the model for the next turns |
| Problem lines (engine, missing folder) | Shown only while true; Try again where it can help |
| Edit banner | Shown only while editing; Cancel restores your draft |

Removed: the "Idle" and "Running" words, the always shown folder path, the always shown Schedule, Mute, Rename and Delete buttons, the empty session sentence, and the engine and model line.

### Auto mode sandbox (S-33)

Commands run inside [Anthropic's sandbox runtime](https://github.com/anthropics/sandbox-runtime) (`@anthropic-ai/sandbox-runtime` 0.0.84, Apache-2.0, a pinned beta), which writes the macOS sandbox profile and runs a proxy for the internet. Each session has its own sandbox process (`sandbox-host.js`), because the runtime does not say which command asks for a site; it is ended after ten idle minutes.

- **Writes:** the session's folder, Lane48's own temporary folder and /tmp. Package managers keep their caches in the temporary folder.
- **Reading:** a command that names a file or folder outside the session's folder, /tmp and the system's own folders asks first, also through a link that leads out (D-37). Allowed, it still runs in the sandbox. A script that opens such a file by itself is not caught.
- **Never read or changed:** `~/.ssh`, `~/.gnupg`, `~/.config`, `~/.aws`, Keychains and LaunchAgents. Shell profiles, `.gitconfig` and `.npmrc` can be read, not changed.
- **Network:** this Mac's own ports, and the npm, PyPI and crates.io registries. Any other site asks by name while the command waits; its time limit stands still meanwhile. An allowed site can also receive data.
- **Leaving the sandbox:** when macOS reports a block that the command minded, the dialog says what was blocked and offers to run it again outside. `ps` and a bare `mktemp` are blocked this way.
- **Always:** `allowed.json` in Lane48's data folder. A site covers every command in the folder. A command covers a program and its subcommand with any options, for `gh` and `spill` only. Git, npm, make and interpreters are left out, since they run code found in the folder: a sandboxed command could change that code and leave the sandbox without a question.
- **When the runtime cannot start,** commands wait for approval.

### Auto mode command rules

The force-removal and wrapper rules are adapted from OpenAI Codex under Apache-2.0. The license is in `vendor/codex-shell/LICENSE`. Lane48 adds rules for system commands, external mutations and network subprocesses. It uses sh-ast to parse the shell and runs what passes inside Anthropic's sandbox runtime (below). [Codex command safety source](https://github.com/openai/codex/blob/80b88a700e4300022fe1893ecca9b8376d0c85d9/codex-rs/shell-command/src/command_safety/is_dangerous_command.rs)

## Values (S-19 design system)

Every value in style.css comes from the tokens at the top of that file; nothing else sets a color, space, radius or size.

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--bg` | #181818 | #ffffff | the transcript |
| `--side` | #1f1f1f | #f4f4f3 | sidebar, composer |
| `--raised` | #272727 | #ececea | hover, chips that are on, popovers |
| `--selected` | #313131 | #e4e4e1 | the open session, Stop |
| `--text` | #ededeb | #171717 | primary text, Send |
| `--muted` | #a3a5a1 | #5f605c | secondary text, icons |
| `--faint` | #6f716d | #8b8c87 | captions, placeholders |
| `--line` | text at 8% | text at 8% | hairlines |
| `--line-strong` | text at 14% | text at 14% | the composer edge, menus |
| `--running` | #78b0f5 | #1f6fd1 | live work and the focus ring: the one accent |
| `--waiting` | #e6a83f | #995c00 | needs you |
| `--failed` | #f28379 | #c2352b | failed |
| `--done` | #86c79f | #2f8a55 | passed, connected |

- Space: a 4 point grid, `--s1` 4, `--s2` 8, `--s3` 12, `--s4` 16, `--s6` 24, `--s8` 32.
- Use the scale for padding, margins and gaps. Derive compact offsets with `--half-step` and the approved 6-point row padding with `--row-padding-block`. The chat header, transcript, composer and queue share `--chat-inset`. Settings and the chat share `--sidebar-width` at desktop widths.
- Sizes: `--row` 32 (sidebar and menu rows, 12 by 6 inside), `--control` 28 (icon buttons and chips), `--icon` 16, `--column` 768 (transcript and composer share it).
- Radius: `--r-row` 8 (rows, chips, controls), `--r-card` 12 (cards, menus, popovers), `--r-composer` 16 (composer, dialogs); icon buttons are round. Inner radius is outer minus the gap.
- Type: Geist and Geist Mono at 400 and 500 only, in 16/24, 14/20 and 12/16 (24/32 for the empty window heading). Sentence case, no italics, no glyphs as icons.
- Icons: one line set at 16 with a 1.5 stroke, in the color of their text. A colored icon only ever means a state.
- Motion: one curve, `cubic-bezier(0.22, 1, 0.36, 1)`; `--quick` 200 ms for every response, `--enter` 240 ms for a menu or dialog rising 4 px. Loops only for live state: the running dot and the status ring. Shimmer only where content is reserved. Under reduced motion everything holds still and the words carry the state.
- Focus: a 2 point `--running` ring on every focusable element; menus move with the arrow keys, Home, End and Escape.

## The timeline (S-25)

Code: `ui/timeline.js` (shape, tested alone), `ui/app.js` (drawing), the `.exchange`, `.row`, `.step`, `.group`, `.out` and `.dock` rules in `ui/style.css`.

| Element | The change it leads to |
| --- | --- |
| Exchange | Your message and everything after it, one block; 32 between blocks, 12 inside. Rows that follow each other sit 28 apart. |
| Leading icon | 16 in a 24 column, so every row's text starts on one line: bot for a reply, brain for thinking, layers for a group, the tool's kind for a step (file, pencil, terminal, eye, people, search, globe). Running steps tint it blue, failed ones red. |
| Thinking | "Thought for 6 s"; opens to the thought. While live, the ring takes the icon's place. |
| Group line | Two or more done steps of a run fold into "Read 4 files, changed 1 file, ran 2 commands, 1 failed"; it opens to each step. Running and failed steps and every approval stay out of it. |
| Step | The target in mono (a file opens in Quick Look, a page in the browser), its state on the right, Stop while a background process or helper runs, and a chevron when it gave something back. |
| Output | Opens under the step, at most 240 tall, scrollable, selectable, Copy copies all of it: a command with how it ended, a change as a diff, a read file with line numbers, a page with its address. Streaming keeps your scroll and focus. |
| Dock | An open approval or question floats just above the composer, as wide as it needs. Approval: the command, why it asks, Allow (Enter) and Refuse (Escape). Question: numbered options (1 to 9, arrows and Enter). Typing answers the question, or refuses the approval and tells the agent what you wrote. The timeline shows one waiting line in its place; once answered it is one line naming the choice. |
| Long sessions | Exchanges use `content-visibility: auto`; nodes are drawn once and moved, not redrawn; the view keeps its place while you are scrolled up. 2,000 items: about 1.6 ms of work per scroll step. |

The agent asks with the `ask_user` tool (`ui/engines/local/agent.js`); a question travels as an approval of kind `question` whose answer is text.

## The Activity panel (S-20)

Code: `ui/activity.js` (what is listed and the words under each row, tested alone), `drawActivity` in `ui/app.js`, the `.panel` and `.act-` rules in `ui/style.css`.

| Element | The change it leads to |
| --- | --- |
| Header button | Shown only once the session has started a background process or helper. "3 running" with a blue dot while any run, "Activity" after; it opens and closes the panel. |
| Panel | A third column on the right (over the chat when the window is under 960 wide). Escape or the close button shuts it. Only the session shown is listed. |
| Row | Kind icon, label, and a line saying where it stands and the turn it came from ("Background · since 14:02 · turn 3", "Helper · 4 steps", "Helper · waiting for a free slot"). Running ones have the ring and Stop, on the same stop path as the timeline. Selecting one shows its output. |
| Output | Below the list, scrollable and selectable; streaming follows the end only when you are at the end. Copy copies all of it; Show in chat opens the row in the timeline, unfolding its group, and marks it. |

## Activity summaries (S-26)

The timeline keeps each agent message visible and groups activity between messages. The `layout` function in `ui/timeline.js` also applies this grouping to saved turns.

| Element | The change it leads to |
| --- | --- |
| Agent messages | A substantial turn opens with the agent's goal. Progress messages and the final reply stay visible. |
| Activity summary | Shows the action or counts for that part of the turn, such as "Read 7 files, edited 3 files". Only the current summary grows. Open each summary independently to see its thoughts, actions and outputs in order. |
| Visible actions | Pending approvals and questions, running background processes and helpers, unresolved failures, and terminal errors stay visible outside a summary. |
| Turn status | One status shows Thinking or Working while active and Done, Failed or Stopped at the end. It hides while the agent waits for an approval or question. |
| Opening | Opening or closing a summary or output keeps the clicked row in place. |

## Context compaction (S-28)

Code: `ui/engines/local/context.js` (measuring, trimming, the summary request and the compacted chat, tested alone in `test/context.test.js`), `fit` in `runTurn` (`ui/engines/local/agent.js`), the window from `max_model_len` in `ui/engines/local/runtime.js`, and `session.context` in `ui/store.js`.

| Element | The change it leads to |
| --- | --- |
| Window | Read from the server (`/v1/models`, `max_model_len`), else learned from the number in a context length error, per model. |
| Before each request | Size = the prompt tokens the server counted last time + about 4 characters a token for what was added since. Past 70%: everything before the last 6 steps is summarized by the model into the system message, each summary building on the one before; the instructions, your latest message and the last steps go word for word. Only when the summary fails, or the request is still past 80% after it: tool output older than the last 6 steps (then 3, then 1) becomes one line naming the tool and target. When the latest step alone is too much (one reply that reads many files), the results that do not fit are left out with a note to ask again, a few at a time. The estimate corrects itself from the size a refusal reports. |
| Refused anyway | A context length error compacts everything it can and sends again, once per request. A second refusal ends the turn with what to do. |
| Next turn | The summary is saved with the session (`context: { summary, covers }`) and sent in place of the messages it covers; the transcript keeps everything. |
| In the timeline | One step, "Compacted earlier work", inside the turn line, opening to the summary. |
| Ring in the composer | Beside the model name: the share of the window in use, with its numbers ("68% of 65,536"). Faint below 70%, the waiting color from there (the summary is next), the failed color from 80% (old output is trimmed next); hover and screen readers get those words too. It moves after each reply and again once that reply's tool output is in, so it turns before the compaction. No ring before the first measured turn, or without a known window. |

The ring: `showFill` in `runTurn` sends the engine's own count as a `fill` event, `session.fill` keeps the two numbers, `ui/fill.js` turns them into the state and words from the thresholds in `context.js`, and `drawFill` in `ui/app.js` draws it. Tests: `test/fill.test.js`. In a small window the composer's row takes a second line rather than push Send out.

## Skills

unslop by Damir Sokolovsky (@heydamir), CC BY 4.0, set the direction above. The other four skills named in S-11 are not added yet: they need your approval to download.
