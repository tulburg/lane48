//! Texts from your phone (S-13 v3). Lane48's own texting process (`texts_process.rs`) leaves each text
//! for a session's code in the inbox folder as `<code>-<id>.jsonl`: one line, `msg_id` and `text`. The
//! window takes them with `take_texts`, saves them in their sessions, then removes them with
//! `done_texts`.
//!
//! Spill wakes a session through the same folder (S-13 v2): `scripts/lane48-wake` writes
//! `<session>~<id>.wake`, taken with `take_wakes` and removed with `done_texts`, which tells the wake
//! command that the message is delivered.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

#[derive(serde::Serialize, Debug, PartialEq)]
pub struct Text {
    /// The file's name, given back to `done_texts`.
    name: String,
    code: String,
    id: u64,
    /// The message: JSON with `msg_id` and `text`.
    line: String,
}

pub fn valid_code(code: &str) -> bool {
    (2..=12).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

/// `<code>-<id>.jsonl`, as the texting process writes it.
fn parse(name: &str) -> Option<(String, u64)> {
    let (code, id) = name.strip_suffix(".jsonl")?.split_once('-')?;
    if !valid_code(code) || id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((code.to_string(), id.parse().ok()?))
}

/// A message from Spill for one session.
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct Wake {
    name: String,
    session: String,
    id: String,
    text: String,
}

const WAKE_LIMIT: usize = 20_000; // characters of one message

/// `<session>~<id>.wake`, as the wake command writes it.
fn parse_wake(name: &str) -> Option<(String, String)> {
    let (session, id) = name.strip_suffix(".wake")?.split_once('~')?;
    let plain = |s: &str| (1..=80).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    (plain(session) && plain(id)).then(|| (session.to_string(), id.to_string()))
}

/// Oldest first.
pub fn wakes(dir: &Path) -> Result<Vec<Wake>, String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e.to_string()),
    };
    let mut found = vec![];
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some((session, id)) = parse_wake(&name) else { continue };
        let Ok(body) = fs::read(entry.path()) else { continue };
        let text = String::from_utf8_lossy(&body).chars().take(WAKE_LIMIT).collect();
        let at = entry.metadata().and_then(|m| m.modified()).ok();
        found.push((at, Wake { name, session, id, text }));
    }
    found.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.name.cmp(&b.1.name)));
    Ok(found.into_iter().map(|(_, wake)| wake).collect())
}

pub fn take(dir: &Path) -> Result<Vec<Text>, String> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e.to_string()),
    };
    let mut texts = vec![];
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some((code, id)) = parse(&name) else { continue }; // also skips half written ".…" files
        let Ok(body) = fs::read_to_string(entry.path()) else { continue };
        if let Some(line) = body.lines().find(|l| !l.trim().is_empty()) {
            texts.push(Text { name, code, id, line: line.to_string() });
        }
    }
    texts.sort_by_key(|t| t.id);
    Ok(texts)
}

pub fn done(dir: &Path, names: &[String]) -> Result<(), String> {
    for name in names {
        if parse(name).is_none() && parse_wake(name).is_none() {
            return Err(format!("Not a text: {name}"));
        }
        match fs::remove_file(dir.join(name)) {
            Err(e) if e.kind() != ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
    }
    Ok(())
}

fn inbox(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("inbox"))
}

#[tauri::command(async)]
pub fn take_texts(app: AppHandle) -> Result<Vec<Text>, String> {
    // Only the installed app answers texts (S-4 v4): a development build shares its inbox and
    // would otherwise take texts meant for it.
    if cfg!(debug_assertions) {
        return Ok(Vec::new());
    }
    take(&inbox(&app)?)
}

#[tauri::command(async)]
pub fn take_wakes(app: AppHandle) -> Result<Vec<Wake>, String> {
    if cfg!(debug_assertions) {
        return Ok(Vec::new()); // as with texts, only the installed app answers
    }
    wakes(&inbox(&app)?)
}

/// This very app's bundle, so a wake never starts another build of Lane48 (they share a bundle id).
pub fn bundle() -> Option<PathBuf> {
    std::env::current_exe().ok()?.ancestors().find(|p| p.extension().is_some_and(|x| x == "app")).map(Path::to_path_buf)
}

#[tauri::command(async)]
pub fn done_texts(app: AppHandle, names: Vec<String>) -> Result<(), String> {
    done(&inbox(&app)?, &names)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_whole_texts_in_order_and_removes_only_texts() {
        let dir = std::env::temp_dir().join(format!("lane48-texts-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("notes-12.jsonl"), "{\"msg_id\":12,\"text\":\"second\"}\n").unwrap();
        fs::write(dir.join("notes-9.jsonl"), "{\"msg_id\":9,\"text\":\"first\"}\n").unwrap();
        fs::write(dir.join(".notes-13.123"), "half").unwrap();
        fs::write(dir.join("other.txt"), "x").unwrap();
        let texts = take(&dir).unwrap();
        assert_eq!(texts.iter().map(|t| t.id).collect::<Vec<_>>(), vec![9, 12]);
        assert_eq!(texts[0].code, "notes");
        done(&dir, &["notes-9.jsonl".into(), "notes-12.jsonl".into()]).unwrap();
        assert!(done(&dir, &["../other.txt".into()]).is_err());
        assert!(dir.join("other.txt").exists() && dir.join(".notes-13.123").exists());
        assert!(take(&dir).unwrap().is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn takes_messages_from_spill_apart_from_texts() {
        let dir = std::env::temp_dir().join(format!("lane48-wakes-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("ab-3~41-1.wake"), "Spill: the user acted\nS-1  answer").unwrap();
        fs::write(dir.join("notes-9.jsonl"), "{\"msg_id\":9}\n").unwrap();
        fs::write(dir.join(".ab-3~41-2.99"), "half").unwrap();
        let found = wakes(&dir).unwrap();
        assert_eq!(found, vec![Wake { name: "ab-3~41-1.wake".into(), session: "ab-3".into(), id: "41-1".into(), text: "Spill: the user acted\nS-1  answer".into() }]);
        assert_eq!(take(&dir).unwrap().len(), 1);
        assert_eq!(parse_wake("../x~1.wake"), None);
        assert!(done(&dir, &["../x~1.wake".into()]).is_err());
        done(&dir, &["ab-3~41-1.wake".into()]).unwrap();
        assert!(wakes(&dir).unwrap().is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn codes_are_plain() {
        assert!(valid_code("notes") && valid_code("s2"));
        assert!(!valid_code("N") && !valid_code("a-b") && !valid_code("toolongcode123"));
        assert_eq!(parse("ab-3.jsonl"), Some(("ab".into(), 3)));
        assert_eq!(parse("ab-x.jsonl"), None);
    }
}
