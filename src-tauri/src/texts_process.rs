//! Lane48's own texting process (S-13 v3): `ui/texts/process.js`, run with Bun. It receives and sends
//! the texts. It runs while the window asks for it (a session has texting on, or its dialog is open),
//! and is started again when it ends by itself. What its lines say is between it and the window.

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

const SCRIPT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../ui/texts/process.js");

#[derive(Default)]
pub struct Texting(Mutex<Now>);

#[derive(Default)]
struct Now {
    wanted: bool,
    process: Option<(Child, ChildStdin)>,
}

fn spawn(app: &AppHandle, now: &mut Now) -> Result<(), String> {
    let mut child = Command::new(crate::engine_process::bun()?)
        .arg(SCRIPT)
        .env("LANE48_DATA_DIR", app.path().app_data_dir().map_err(|e| e.to_string())?)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let id = child.id();
    let input = child.stdin.take().ok_or("no input")?;
    let output = child.stdout.take().ok_or("no output")?;
    now.process = Some((child, input));
    let app = app.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let _ = app.emit("texts-line", line);
        }
        let texting = app.state::<Texting>();
        let ended = {
            let mut now = texting.0.lock().unwrap();
            if now.process.as_ref().is_some_and(|(c, _)| c.id() == id) { now.process.take() } else { None } // None: it was stopped
        };
        let Some((mut child, input)) = ended else { return };
        drop(input);
        let _ = child.kill();
        let _ = child.wait();
        loop {
            std::thread::sleep(Duration::from_secs(2)); // a process that cannot start is not hammered
            let mut now = texting.0.lock().unwrap();
            if !now.wanted || now.process.is_some() || spawn(&app, &mut now).is_ok() {
                return;
            }
        }
    });
    Ok(())
}

/// Starts it, or keeps the one that runs.
#[tauri::command(async)]
pub fn texts_start(app: AppHandle, texting: State<Texting>) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err("Texting works only in the installed Lane48 app, not a development build.".into());
    }
    let mut now = texting.0.lock().unwrap();
    now.wanted = true;
    if now.process.is_some() { Ok(()) } else { spawn(&app, &mut now) }
}

#[tauri::command(async)]
pub fn texts_line(texting: State<Texting>, line: String) -> Result<(), String> {
    match texting.0.lock().unwrap().process.as_mut() {
        Some((_, input)) => writeln!(input, "{}", line.replace('\n', " ")).map_err(|e| e.to_string()),
        None => Err("Texting is starting.".into()),
    }
}

/// Closing its input ends it; what it was told before that is done first.
pub fn stop(app: &AppHandle) {
    let texting = app.state::<Texting>();
    let ended = {
        let mut now = texting.0.lock().unwrap();
        now.wanted = false;
        now.process.take()
    };
    if let Some((mut child, input)) = ended {
        drop(input);
        std::thread::spawn(move || {
            for _ in 0..30 {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            let _ = child.kill();
            let _ = child.wait();
        });
    }
}

#[tauri::command(async)]
pub fn texts_stop(app: AppHandle) {
    stop(&app);
}

/// Opens this Lane48 hidden at login, so texts are answered after a restart (req 16).
fn login_item(app: &Path) -> String {
    let path = app.to_string_lossy().replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>dev.lane48.app.login</string>
  <key>ProgramArguments</key>
  <array><string>/usr/bin/open</string><string>-g</string><string>-j</string><string>{path}</string></array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
"#
    )
}

/// Turns opening at login on or off, or only says whether it is on.
#[tauri::command(async)]
pub fn open_at_login(on: Option<bool>) -> Result<bool, String> {
    let home = std::env::var_os("HOME").ok_or("no home folder")?;
    let folder = PathBuf::from(home).join("Library/LaunchAgents");
    let file = folder.join("dev.lane48.app.login.plist");
    match on {
        Some(true) => {
            let app = crate::texts::bundle().filter(|_| !cfg!(debug_assertions)).ok_or("Only the installed Lane48 app can open at login.")?;
            fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
            fs::write(&file, login_item(&app)).map_err(|e| e.to_string())?;
        }
        Some(false) if file.exists() => fs::remove_file(&file).map_err(|e| e.to_string())?,
        _ => {}
    }
    Ok(file.exists())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_login_item_names_this_app_and_opens_it_hidden() {
        let text = login_item(Path::new("/Apps/A & B/Lane48.app"));
        assert!(text.contains("<string>/Apps/A &amp; B/Lane48.app</string>") && text.contains("<string>-j</string>"));
        assert!(Path::new(SCRIPT).is_file());
    }
}
