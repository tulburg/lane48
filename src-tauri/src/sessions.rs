//! Session files: one JSON file per session. The shell owns what is in them; this only stores text,
//! so nothing here depends on an engine.

use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

fn file(dir: &Path, id: &str) -> Result<PathBuf, String> {
    let plain = !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if !plain {
        return Err(format!("Not a session id: {id}"));
    }
    Ok(dir.join(format!("{id}.json")))
}

fn load(dir: &Path) -> Result<Vec<String>, String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e.to_string()),
    };
    let mut all = vec![];
    for entry in entries {
        let path = entry.map_err(|e| e.to_string())?.path();
        if path.extension().is_some_and(|x| x == "json") {
            all.push(fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?);
        }
    }
    Ok(all)
}

// Written beside the old file and then moved over it, so a crash never leaves half a session.
fn save(dir: &Path, id: &str, text: &str) -> Result<(), String> {
    let path = file(dir, id)?;
    let part = path.with_extension("part");
    let write = || {
        fs::create_dir_all(dir)?;
        let mut f = fs::File::create(&part)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        fs::rename(&part, &path)
    };
    write().map_err(|e: std::io::Error| e.to_string())
}

fn delete(dir: &Path, id: &str) -> Result<(), String> {
    match fs::remove_file(file(dir, id)?) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("sessions"))
}

#[tauri::command(async)]
pub fn load_sessions(app: AppHandle) -> Result<Vec<String>, String> {
    load(&dir(&app)?)
}

#[tauri::command(async)]
pub fn save_session(app: AppHandle, id: String, text: String) -> Result<(), String> {
    save(&dir(&app)?, &id, &text)
}

#[tauri::command(async)]
pub fn delete_session(app: AppHandle, id: String) -> Result<(), String> {
    delete(&dir(&app)?, &id)
}

#[tauri::command(async)]
pub fn folder_exists(path: String) -> bool {
    Path::new(&path).is_dir()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lane48-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn saves_replaces_loads_and_deletes() {
        let dir = temp("sessions");
        assert!(load(&dir).unwrap().is_empty());
        save(&dir, "a-1", "one").unwrap();
        save(&dir, "a-1", "two").unwrap();
        assert_eq!(load(&dir).unwrap(), ["two"]);
        delete(&dir, "a-1").unwrap();
        delete(&dir, "a-1").unwrap();
        assert!(load(&dir).unwrap().is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_id_cannot_leave_the_sessions_folder() {
        for id in ["", "../x", "a/b", "/etc/x", "a.b"] {
            assert!(file(Path::new("/s"), id).is_err(), "{id}");
        }
    }
}
