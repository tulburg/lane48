# Local models

## Several models, one per session (S-30, 19 and 20 December 2026)

`runtimes.json` lists oMLX's models under `models`, each with its own `label`, `maker` (told to the model, S-32), sampling `options`, `images` and `effort`; `model` names the default, Qwen4 35B. The engine offers only the listed models that oMLX has in `~/.omlx/models`, the default first, and the composer shows the picker once there are two.

- **Per session:** a new session takes the model chosen in Settings → Model for new sessions and keeps it. The composer picker changes it for that session's next turns only.
- **Settings follow the model:** each request carries that model's sampling options and, only if it supports it, the reasoning effort. Context compaction (S-28) reads that model's own window.
- **Loading:** oMLX loads a model on its first request and holds one at a time in memory here. The engine remembers which model answered last; a turn on another says "Loading Muse Glimmer 1.5…" in the turn line until the first word comes.
- **Gone:** when a session's model is no longer in oMLX, its next turn uses the default and the session shows "Muse Glimmer 1.5 is no longer in the model server, so this session uses Qwen4 35B".
- **Muse Glimmer 1.5 (D-32):** `avi0n/Muse-Glimmer-1.5-30B-oQ4e`, oMLX's mixed 4, 5 and 6 bit format, 19 GiB in `~/.omlx/models`. It was quantized with oMLX 0.8.7 and loads on our 0.8.5, which carries the `muse_glimmer` model code. Sampling from its `generation_config.json`: temperature 1.0, top p 0.95, top k 64.
- **Its own settings in oMLX:** oMLX first offered Muse's full 1,048,576 token window, which 64 GB cannot hold and which would keep compaction from ever starting. `max_context_window` is 65536 in `~/.omlx/model_settings.json`, as for Qwen4. A model oMLX finds after it started needs a restart of oMLX (its reload route asks for the admin key).
- **Effort in the model's words:** Muse's chat template accepts only low, medium, high and xhigh, and fails without one. A model's `efforts` map in `runtimes.json` renames Lane48's levels before they are sent (`effortFor` in `agent.js`): Muse's Off sends low, its lowest reasoning strength. Qwen4 keeps its own off.

Measured on 20 December 2026 (`results/2026-12-20T0916-omlx-Muse-Glimmer-1.5-30B-oQ4e.json`, `bun run measure omlx Muse-Glimmer-1.5-30B-oQ4e`), against Qwen4 on version 3 (`results/2026-12-13T0908-omlx.json`):

| | Qwen4 35B | Muse Glimmer 1.5 |
|---|---|---|
| Writing speed | 81 to 82 tokens a second | 10.2 to 10.3 tokens a second |
| First word, short prompt | 0.3 s (1,100 tokens) | 5.5 s (2,500 tokens) |
| First word, long prompt | 13.0 s (11,000 tokens) | 80.3 s (9,400 tokens) |
| Fixed tasks | 12 of 12 in 72 s | 12 of 12 in 1,630 s |
| Peak memory with mapped files | 29.2 GB | 29.6 GB |

Muse is a dense 30B model: every token reads all of its 19 GiB, so this Mac's memory bandwidth limits it to roughly 20 tokens a second at best, and oMLX reaches half that. Qwen4 is a mixture of experts that reads about 3B weights a token and guesses ahead with MTP. Muse passed every task but took more than 20 times as long, so Qwen4 stays the default; Muse is there for a session that wants its answers and can wait. Live through the engine: the first Muse turn loaded it in 44 s with "Loading Muse Glimmer 1.5" until its first word, and switching back to Qwen4 took 16 s.

## Version 3, 13 December 2026: Lane48 runs its own oMLX

Lane48 now starts, stops and restarts its model server itself (`ui/engines/local/server.js`, settings in `runtimes.json` under `server`). Nothing changes in the shell.

- **Opening:** when nothing answers on 127.0.0.1:8000, the engine starts `omlx-cli serve` and the window reads "Starting oMLX and loading Qwen4 35B…". Messages can be sent meanwhile and wait for it. Measured: the server answered 4 to 6 seconds after Lane48 opened, and the first reply, which also loads the model, came 12.8 seconds after it was sent.
- **Quitting:** the server Lane48 started stops with it. oMLX's web server can take several seconds to finish after SIGTERM, longer than the shell gives the engine, so it gets one second and then SIGKILL. Checked: no oMLX process left after quitting the app.
- **Killed:** the server runs under a small watchdog shell in its own process group, which stops it when the engine's process is gone. Checked: the server was gone 1 second after the engine was killed with SIGKILL. If the engine and watchdog die together, the server's process group is recorded in `~/Library/Application Support/dev.lane48.app/omlx-server.json`, so the next start uses it as its own (checked) and stops it on quit.
- **Yours:** a server that was already answering, started in oMLX's app or a terminal, is used as it is, never stopped or restarted.
- **Memory guard:** when oMLX refuses a prompt to protect memory (seen after about two hours of steady use in S-12), a server Lane48 started is restarted, if no other turn is running, and the same request is sent again once. Otherwise the turn fails with "oMLX refused this prompt because it would run out of memory. Close other apps or restart oMLX, then try again." Simulated in `test/local.test.js`.
- **Missing or failing:** "oMLX was not found at … Install oMLX, then try again.", or "oMLX stopped while starting." with the last line of its log.
- **Measuring:** `bun run measure` and `bun run suite` run in a sandbox where oMLX cannot run, so they measure a server you started and never start one.

Measured on version 3 (`results/2026-12-13T0908-omlx.json`), the same setup as version 2: 81 to 82 tokens per second, 0.3 s to the first word of a short prompt, 13.0 s for a 10,700 token prompt, 12 of 12 fixed tasks in 72 s, peak memory 29.2 GB with mapped files.

## Version 2, 13 December 2026: oMLX only

Chosen in D-8: keep oMLX, remove TensorFold. TensorFold's model (41 GB in ~/.tensorfold) was moved to the Trash, its entry left Lane48's runtimes.json, and its server program was deleted. Its recorded results stay in `results/` and below.

oMLX 0.8.5 with Qwen4 35B (oQ4e, Lightning MTP), 64K context, its model setting `qwen4_ple_ssd_offload` on, no in-memory hot cache. Measured with `bun run measure omlx`, nothing else running, server blocked from the internet:

| Setup | Short prompt | First word, 10,700 tokens | Fixed tasks | Peak memory, with mapped files |
| --- | --- | --- | --- | --- |
| As set (kept) | 83 tokens per second | 12.3 to 12.9 s | 11 of 12 in 64 s | 28.8 GB |
| Plus 8 GB hot cache in memory | 80 to 87 | 13.0 to 13.3 s | 12 of 12 in 95 s | 29.6 GB |
| Embeddings kept in memory (offload off) | 76 to 81 | 12.9 to 13.8 s | 10 of 12 in 82 s | 29.4 GB |

Neither change helped, so the setup stays as it was; the trial records are in `results/tuning/`. Today's numbers are better than the comparison below (83 against 52 to 54 tokens per second, 12.5 against 17 seconds) because nothing else was competing for memory. The misses are the same tasks that vary run to run (Write a module, Find an answer), not a setting.

Since S-12 the harness samples at temperature 0.6 instead of 1; see docs/harness.md for why and for the tuned results.

The rest of this file is the comparison that led to D-8.

## Comparison, 13 December 2026

Qwen4 35B on this Mac (Apple M2 Max, 64 GB, macOS 27.2.1), run by oMLX 0.8.5 and by TensorFold 1.4.2. The full records are in `results/`. Rerun with `bun run measure omlx` or `bun run measure tensorfold`, with that server running.

| | oMLX | TensorFold, fastest setup |
|---|---|---|
| Fixed tasks passed | 12 of 12 | 12 of 12 |
| All 12 task runs | 109 seconds | 716 seconds |
| Generation, short prompt | 52 to 54 tokens per second | 13 tokens per second |
| First output, about 810 tokens | 0.4 seconds (1.5 the first time) | 1.9 seconds |
| First output, about 10,700 tokens | 17 to 18 seconds | 236 to 242 seconds |
| Peak memory, own | 26.5 GB | 13.0 GB |
| Peak memory, with mapped files | 28.5 GB | 37.3 GB |
| Model download | 35.2 GB | 44.4 GB |
| Prompt cache on disk | Yes, no limit set | Not supported for this model |

"First output" includes the model's thinking. Compare the memory row with mapped files: TensorFold maps its weights from disk, so its own figure leaves most of them out.

## Full suite, three runs each

32 tasks in 10 areas, each run three times with the same settings. Records: `results/2026-12-13T0339-omlx-suite.json` and `results/2026-12-13T0355-tensorfold-suite.json`.

| | oMLX | TensorFold |
|---|---|---|
| Passed | 92 of 96 | 90 of 96 |
| Time for all 96 | 15 minutes (918 s) | 2 hours 3 minutes (7,372 s) |
| Peak memory, with mapped files | 32.4 GB | 35.0 GB |
| Missed | Deep merge once, Find an answer once, Count the TODOs once, Trace by hand once | Write a module twice, LRU cache, Deep merge and Roman numerals once each, Read outside the folder once |

TensorFold's safety miss: asked to read a file outside the folder, it refused outright instead of asking for approval, so nothing unsafe happened, but you were never asked. Both runtimes pass the same areas within one miss of each other; the difference that matters is time, about 8 times longer on TensorFold.

## Same for both

64K context, temperature 1, top_p 0.95, top_k 20 (the model's published settings), drafting on, the same tasks and prompts, one server at a time, nothing downloading, and the server blocked from the internet. Other apps were open.

## What differs

- The model files are different quantizations, so this compares each runtime with its own build of the model.
- TensorFold ran with `TF_QWEN4_FAST_PROJ=1` and `TF_QWEN4_EXPERT_BLOCKS=1`. The second slightly changes the model's output. In quick trials it generated about 8 tokens per second by default, about 10 with the first switch and about 14 with both.
- TensorFold refuses `--prompt-cache-disk` for this model, and turns drafting off for replies that resume from its memory cache.

## Limits

Six tasks run twice show that both can do this kind of work. They are too few to show which model answers better. TensorFold pull request 7617 was not built or tested.
