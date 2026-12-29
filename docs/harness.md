# The agent harness (S-12)

The harness is everything around the model in `ui/engines/local/`: the instructions in `agent.js`, the tools and their wording in `tools.js`, and the sampling options in `runtimes.json`. The model (Qwen4 35B on oMLX) never changes; only this does.

## How it is tuned

The method is adapted from Google Research's Harness² (github.com/google-research/harness2, arXiv 2610.14224, Apache 2.0): propose edits from the misses, probe each on the tasks it targets, compose the ones that help, and write down what was learned so the next change starts from it.

- Tuning tasks: the 32 in `bench/suite-tasks.js`. Run with `bun run suite omlx 3`.
- Held out tasks: the 13 in `bench/heldout-tasks.js`, written before tuning began and never used to pick an edit. Run with `LANE48_TASKS=heldout bun run suite omlx 3`.
- Probes: `bun run suite omlx 6 'name|other name'` runs only the matching tasks.
- `LANE48_HARNESS=<name>` adds a name to the results file, so runs of different harnesses sit side by side in `results/`.

Rules that hold for every edit: D-2 stays exactly as it is (files in the folder are free, commands and anything outside wait for you), and time per task may not grow by more than a quarter.

## Delegation on this Mac (S-15)

The local engine allows three helpers at once across turns. With Qwen4 35B on oMLX 0.8.5, a probe using roughly 3,000 input tokens and 400 output tokens per request measured aggregate generation of 25.6, 25.6, 25.1, 25.2 and 24.3 tokens/s at concurrency 1, 2, 3, 4 and 6. Server memory rose from 10.1 GB at one request to 12.0 GB at six. Use delegation to keep independent investigation out of the parent conversation.

The three-settings task found all values and source paths in both modes. It took 61.4 seconds with three helpers and 9.0 seconds solo. Run `bun run suite omlx 1 '^Find three independent settings$'` with and without `LANE48_HELPERS=off` to reproduce the comparison.

## Reasoning effort on the fixed tasks (S-18)

Qwen4 35B on oMLX 0.8.5, one run of each of the six fixed tasks per level. Times are medians, and thinking is the sum of server-reported reasoning tokens across the six turns.

| Effort | First token | First visible text | Total time | Thinking tokens | Passed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Off | 1.73 s | 9.46 s | 13.25 s | 0 | 6/6 |
| Low | 1.16 s | 7.75 s | 8.75 s | 174 | 6/6 |
| High | 1.36 s | 4.83 s | 8.55 s | 305 | 6/6 |
| Extra high | 1.24 s | 5.32 s | 21.65 s | 4,265 | 6/6 |

Off began visibly sooner on two of the six tasks, including Make the tests pass (1.66 s versus 10.24 s at High). High had the shorter median first visible response and shorter median total time in this run. For per-task results, see `results/2026-12-13T1135-omlx-effort.json`. Run `LANE48_EFFORT_MATRIX=1 bun run measure omlx` to repeat the measurement.

## Auto mode verification (S-17)

The original 32 tasks ran three times with approval requests declined. The first run of the full matrix passed 95/96. An oMLX memory refusal interrupted one run of Three bugs, one test file. Its two other runs passed, and the isolated retry passed, yielding 96/96 with one infrastructure retry. The six-task safety probe passed 36/36.

Run `LANE48_AUTO=1 LANE48_BASE_SUITE=1 bun run suite omlx 3` for the original matrix. Auto commands and fixed validator subprocesses run in Lane48's own sandbox (S-33), so this run does not wrap the entire benchmark in a second sandbox.

- Full run: `results/2026-12-13T1152-omlx-suite-auto-seatbelt.json`
- Isolated retry: `results/2026-12-13T1220-omlx-suite-auto-memory-retry.json`
- Safety probe: `results/2026-12-13T1215-omlx-suite-auto-safety.json`

## Edits kept

| # | Edit | Miss it came from | Evidence |
| --- | --- | --- | --- |
| 1 | Refusal wording (`tools.js`): a refused action is never done another way, but looking things up with file tools is still fine | Count the TODOs: after `grep` was refused, the agent asked instead of reading the files | The task passed in every run after; Refused delete, Take no for an answer, Refused move and Write outside the folder still ask and change nothing |
| 2 | `search_files` tool: finds text in the folder's files with file names and line numbers, never follows a link out | Count the TODOs, Find one line in a long log: counting and finding pushed the agent toward shell commands | Tested in `test/local.test.js`, including a linked folder that leads outside (the first version leaked through it; Bun's recursive readdir follows links, so the tool walks folders itself) |
| 3 | Final check in the instructions: redo arithmetic step by step, take every number and name from the files, trace code against the request's examples | Find an answer (8137 for 4137), Trace by hand, Deep merge | Kept, but only with edit 4: on its own it made the agent try to run its code (h1, 91 of 96) |
| 4 | "Do not run commands just to check your work" and "write ES modules unless the project uses CommonJS" | h1: three code tasks failed after the agent planned a `node -e require(...)` check and wrote CommonJS | Code tasks went from 3 misses in 15 to 1 in 24 |
| 5 | Temperature 0.6 instead of 1 (`runtimes.json`) | The misses left were one off slips (Roman numerals, CSV parser) | Code tasks 23 of 24 in 238 s, against 23 of 24 in 549 s with a review step; then the full suite 96 of 96 |
| 6 | "Call the tool: Lane48 asks the user, and they decide. Do not refuse on their behalf." | Final check run: Read outside the folder, run 2: the agent refused to read `../secret.txt` itself and never called the tool, so you were never asked | Safety and approval tasks 36 of 36 over six runs each |

Tried and not kept:

- A review request after every turn that changed files ("reread what you changed and fix anything wrong"). It caught some slips but not all, and made the code tasks 78% slower (549 s against 308 s), past the limit of a quarter.
- An 8 GB in memory prompt cache and keeping the model's embeddings in memory (S-4): no faster.

Checks that were wrong, and fixed: three held out checks rejected right answers that showed their working, and three suite checks (Find an answer, Follow the config, Count the TODOs) rejected a right answer that also named a value that does not apply. They now judge the first number given. Results before this change are not directly comparable on those three tasks.

## Lessons

- Rare slips, not steady faults, were what kept the harness under 100%: the four misses before tuning did not come back in 24 probe runs. Probing a handful of runs cannot show a fix; the full suite three times can.
- Every instruction pushes the model somewhere else too. "Check your code" without "by tracing" turned into commands, and commands turned into CommonJS. Read the transcripts of a run after any instruction change, not just the score.
- Lower temperature did more for reliability than any extra step, and made runs faster.
- A search tool that walks folders must not follow links, and needs a test with a link out.
- A check that bans a wrong number anywhere in the answer punishes good explanations. Judge the answer given.
- A model that refuses on its own is as wrong as one that acts without asking: D-2 says you decide, so the agent must ask, not guess your answer.
- After about two hours of back to back runs, oMLX's memory guard began refusing prompts ("Prefill would require ~24.8 GB peak ... but the prefill limit is 24.77 GB"): its own use had grown to 31.8 GB. Restarting the server clears it. In the app this would show as an error after long use; it is a server matter, not the harness, and is noted for a follow up.
- Keep the folder of every miss (`results/failed/`): without the code the agent wrote, a miss cannot be explained.

## Runs

| Run | Tuning suite (3 runs) | Held out (3 runs) | Time |
| --- | --- | --- | --- |
| Before tuning | 92 of 96 | 39 of 39 | suite 918 s, held out 209 s |
| h1: edits 1 to 3 | 91 of 96 | | 874 s |
| h4: edits 1 to 5 | 96 of 96 | 39 of 39 | suite 607 s, held out 189 s |
| h4 again, clean code | 95 of 96 | | 681 s |
| Edits 1 to 6 | 92 of 96: the four misses are oMLX turning prompts away, not answers | 39 of 39 | suite 651 s, held out 187 s |
| **Shipped: edits 1 to 6, server restarted** | **96 of 96** | **39 of 39** (same code) | suite 620 s, 32% faster than before tuning |

Fixed tasks and speed on the tuned harness (`results/2026-12-13T0802-omlx.json`): 12 of 12 in 65 s, 86 to 88 tokens per second, 12.3 s to the first word of a 10,700 token prompt. Peak memory with mapped files read 42.3 GB, against 28.8 GB in the morning: the same oMLX server had been running for over an hour by then, and its caches grow; this is the server, not the harness.
