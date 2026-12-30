# Lane48

A Mac app for running agentic sessions on local models. Sessions and their folders sit in a sidebar, the chat next to it. An agent reads and changes files in a session's folder, runs commands in a sandbox, and asks you before it leaves either.

This is early, personal software. It has only been run on one Mac (Apple M2 Max, 64 GB, macOS 27). It comes as source code to build yourself, with no models included.

## What it does

- **Sessions**, each tied to a folder, with search, attachments, queued messages and skills.
- **Auto mode**: safe commands run in [Anthropic's sandbox runtime](https://github.com/anthropics/sandbox-runtime), risky ones ask first, dangerous ones are refused. You can also have every command ask.
- **Background processes and helpers** you can watch and stop.
- **Long sessions**: earlier work is summarized before the model's context window fills up.
- **MCP servers**, web search and page reading.
- **Browser use** in your own Chrome, in tabs of its own. It asks once per site and again before every step with consequences. See `docs/browser.md`.
- **Schedules** that send a message at a time you choose, and **texting** a session from your phone through Messages.

## What you need

- A Mac with Apple silicon and enough memory for the model you choose. The default took about 29 GB at its peak here.
- [Rust](https://rustup.rs) 1.93 or newer and Xcode's command line tools.
- [Bun](https://bun.sh). It runs the engine as well as the tests.
- [oMLX](https://github.com/jundot/omlx) in your Applications folder. It serves the models. Tested with 0.8.5.
- At least one model. See below.
- Optional: [imsg](https://github.com/steipete/imsg), only for texting.
- Optional: Google Chrome, only for browser use. Choose Connect Chrome in a session's menu to load the extension.

## Add a model

Lane48 does not include or download models. Get one with oMLX, which keeps them in `~/.omlx/models`.

Lane48 offers only the models listed in `ui/engines/local/runtimes.json` that oMLX also has. The two listed are `mlx-community/Qwen4-35B-A3B-oQ4e-mtp`, the default, and `avi0n/Muse-Glimmer-1.5-30B-oQ4e`, both on Hugging Face. Their folder names in oMLX must match the names in that file.

To use another model, add it under `models` with its own label and sampling options, and set `model` to its name to make it the default. `docs/local-models.md` records how these two were set up and measured.

## Build and run

```bash
bun install --frozen-lockfile
```

```bash
./scripts/app.sh release
```

This builds `src-tauri/target/release/Lane48.app` and opens it. Lane48 starts oMLX by itself when it is not running. The app runs its engine from this folder, so keep the folder where it is.

`bun run test` runs the tests. No model is needed for them. The browser tests start a throwaway Chrome.

To look around without a model, set `"engine": "fake"` in `ui/settings.json` and build again. Then send `/run`, `/ask`, `/fail` or `/crash` to see an approval, a question, a failed turn or a stopped engine.

## Good to know

- Sessions are saved on your Mac in `~/Library/Application Support/dev.lane48.app/sessions`, one file each.
- The sandbox limits what commands can do. It is not a guarantee, so use a folder you have a backup of.
- Browser use with a local model makes mistakes. In the last full practice run it got 59 of 60 tasks right. Read each approval before you allow it, and do not rely on it where a wrong step would matter.
- A schedule that comes due while Lane48 is quit can fail when it opens again. Closing the window is fine.

## Where things are

- `ui/` is the window: plain HTML, CSS and JavaScript, with no build step.
- `ui/engines/` holds the engines, and `ui/settings.json` names the one in use. `docs/engine.md` describes the interface.
- `src-tauri/` is the native app around it.
- `extension/` is the small Chrome extension for browser use.
- `bench/` measures speed and runs the task suite against a model server.

Notes in the code and docs such as S-13 or D-6 point to the private board where the specs and decisions are kept. The raw records the docs name under `results/` are not included.

## License

MIT, see [LICENSE](LICENSE). Other people's work in this repository keeps its own license: RichText.md (MIT, `vendor/richtext.md`), rules adapted from OpenAI Codex (Apache 2.0, `vendor/codex-shell`) and the Geist fonts (SIL Open Font License 1.1, `ui/fonts`).
