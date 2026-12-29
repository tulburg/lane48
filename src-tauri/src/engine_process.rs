//! The shell's one hook for engines: start an engine's own process and pass lines to and from it.
//! The process is `ui/engines/<name>/process.js`, run with Bun. What the lines say is between the
//! engine's two halves; nothing here knows about models.
//!
//! Lane48 never runs without its engine (S-4 v4): the shell starts the engine named in
//! settings.json the moment Lane48 starts, before and whether or not the window is open, and
//! starts it again if it ever ends while Lane48 is running. The engine keeps its model server up.

use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

const ENGINES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../ui/engines");

#[derive(Default)]
pub struct Running {
    now: Mutex<Option<Process>>,
    quitting: AtomicBool, // Lane48 is quitting: an engine that ends is not started again
}

struct Process {
    id: u32,
    name: String,
    child: Child,
    input: ChildStdin,
}

impl Process {
    // Closing its input tells the process to finish; it is killed if it does not.
    fn end(self) {
        let Process { mut child, input, .. } = self;
        drop(input);
        std::thread::spawn(move || {
            for _ in 0..20 {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            let _ = child.kill();
            let _ = child.wait();
        });
    }
}

#[derive(Clone, serde::Serialize)]
struct Line {
    process: u32,
    line: Option<String>, // None: the process has ended
}

fn script(name: &str) -> Result<PathBuf, String> {
    let plain = !name.is_empty() && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    let path = PathBuf::from(ENGINES).join(name).join("process.js");
    if !plain || !path.is_file() {
        return Err(format!("The engine \"{name}\" has no process to start."));
    }
    Ok(path)
}

// An app opened from the Dock does not get the terminal's PATH, so the usual places are tried too.
pub fn bun() -> Result<PathBuf, String> {
    let home = std::env::var("HOME").unwrap_or_default();
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .chain([PathBuf::from(home).join(".bun/bin"), "/opt/homebrew/bin".into(), "/usr/local/bin".into()])
        .map(|dir| dir.join("bun"))
        .find(|p| p.is_file())
        .ok_or_else(|| "Bun was not found. Install it from bun.sh.".into())
}

// Starts the engine's process, ending the one before it, and returns its id. When it ends while
// Lane48 runs (it crashed or was killed), it is started again, so the window always has one.
fn spawn(app: &AppHandle, name: &str) -> Result<u32, String> {
    let script = script(name)?;
    let bun = bun()?;
    // Finder launches lack the interactive shell's PATH. Keep its existing order and add
    // common locations so approved commands and sandboxed commands see the same tools.
    let path = std::env::var_os("PATH").unwrap_or_default();
    let path = std::env::join_paths(
        std::env::split_paths(&path)
            .filter(|dir| !dir.as_os_str().is_empty())
            .chain(bun.parent().map(PathBuf::from))
            .chain(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].map(PathBuf::from)),
    )
    .map_err(|error| error.to_string())?;
    let mut command = Command::new(bun);
    // The app a wake command starts when Lane48 is quit (S-13 v2). A development build takes no wakes.
    command.env_remove("LANE48_APP");
    if let Some(bundle) = crate::texts::bundle().filter(|_| !cfg!(debug_assertions)) {
        command.env("LANE48_APP", bundle);
    }
    let mut child = command
        .arg(&script)
        .env("PATH", path)
        .env("LANE48_DATA_DIR", app.path().app_data_dir().map_err(|e| e.to_string())?)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let id = child.id();
    let input = child.stdin.take().ok_or("no input")?;
    let output = child.stdout.take().ok_or("no output")?;
    let (app2, name2) = (app.clone(), name.to_string());
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let _ = app2.emit("engine-line", Line { process: id, line: Some(line) });
        }
        let _ = app2.emit("engine-line", Line { process: id, line: None });
        let running = app2.state::<Running>();
        let ended = {
            let mut now = running.now.lock().unwrap();
            if now.as_ref().is_some_and(|p| p.id == id) { now.take() } else { None } // None: it was replaced
        };
        if let Some(p) = ended {
            p.end();
            std::thread::sleep(Duration::from_secs(2)); // a process that cannot start is not hammered
            if !running.quitting.load(Ordering::SeqCst) && running.now.lock().unwrap().is_none() {
                let _ = spawn(&app2, &name2);
            }
        }
    });
    let before = app.state::<Running>().now.lock().unwrap().replace(Process { id, name: name.into(), child, input });
    if let Some(p) = before {
        p.end();
    }
    Ok(id)
}

/// The engine's process for the window: the one already running when it is this engine (started at
/// launch, or again after a crash), otherwise a new one.
#[tauri::command(async)]
pub fn engine_start(app: AppHandle, running: State<Running>, name: String) -> Result<u32, String> {
    let adopted = match running.now.lock().unwrap().as_mut() {
        Some(p) if p.name == name => matches!(p.child.try_wait(), Ok(None)).then_some(p.id),
        _ => None,
    };
    match adopted {
        Some(id) => Ok(id),
        None => spawn(&app, &name),
    }
}

// The engine settings.json names: { "engine": "local" }.
fn configured() -> Option<String> {
    let text = std::fs::read_to_string(PathBuf::from(ENGINES).join("../settings.json")).ok()?;
    engine_in(&text)
}

// The value of "engine", read without a JSON library; script() refuses anything but a plain name.
fn engine_in(text: &str) -> Option<String> {
    let after = text.split_once("\"engine\"")?.1.trim_start().strip_prefix(':')?.trim_start().strip_prefix('"')?;
    Some(after.split_once('"')?.0.to_string())
}

/// Starts the configured engine as Lane48 starts, so its model server is on its way before any
/// window, text or schedule needs it.
pub fn start_at_launch(app: &AppHandle) {
    if let Some(name) = configured() {
        let _ = spawn(app, &name);
    }
}

/// Lane48 is quitting: the engine is let go and not started again.
pub fn quitting(app: &AppHandle) {
    let running = app.state::<Running>();
    running.quitting.store(true, Ordering::SeqCst);
    let ended = running.now.lock().unwrap().take();
    if let Some(p) = ended {
        p.end();
    }
}

#[tauri::command(async)]
pub fn engine_send(running: State<Running>, process: u32, line: String) -> Result<(), String> {
    match running.now.lock().unwrap().as_mut() {
        Some(p) if p.id == process => writeln!(p.input, "{}", line.replace('\n', " ")).map_err(|e| e.to_string()),
        _ => Err("The engine's process is not running.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_engine_with_a_process_can_start() {
        for name in ["", "fake", "missing", "../local", "local/../local", "/bin"] {
            assert!(script(name).is_err(), "{name}");
        }
        assert!(script("local").is_ok());
    }

    #[test]
    fn settings_name_an_engine_with_a_process() {
        let name = configured().expect("settings.json names an engine");
        assert!(script(&name).is_ok(), "{name}");
        assert_eq!(engine_in(r#"{ "engine" : "fake" }"#).as_deref(), Some("fake"));
        assert_eq!(engine_in(r#"{ "other": "x" }"#), None);
    }
}
