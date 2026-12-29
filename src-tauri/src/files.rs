//! The files in a session's folder, for the composer's `@` list. Links are not followed and
//! nothing outside the folder is listed (D-2), and no file is opened.

use std::fs;
use std::path::Path;

const MAX_ENTRIES: usize = 5000;
const MAX_DEPTH: usize = 8;
const SKIP: [&str; 3] = ["node_modules", "target", "__pycache__"];

fn walk(root: &Path) -> Vec<String> {
    let mut out = vec![];
    let mut stack = vec![(root.to_path_buf(), String::new(), 0)];
    while let Some((dir, prefix, depth)) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        let mut names: Vec<_> = entries.flatten().collect();
        names.sort_by_key(|e| e.file_name());
        for entry in names {
            if out.len() >= MAX_ENTRIES {
                return out;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || SKIP.contains(&name.as_str()) {
                continue;
            }
            // file_type does not follow links, so a link is never entered or listed.
            let Ok(kind) = entry.file_type() else { continue };
            let path = format!("{prefix}{name}");
            if kind.is_dir() {
                out.push(format!("{path}/"));
                if depth + 1 < MAX_DEPTH {
                    stack.push((entry.path(), format!("{path}/"), depth + 1));
                }
            } else if kind.is_file() {
                out.push(path);
            }
        }
    }
    out
}

#[tauri::command(async)]
pub fn list_files(folder: String) -> Result<Vec<String>, String> {
    let root = Path::new(&folder);
    if !root.is_dir() {
        return Err(format!("{folder} is not a folder."));
    }
    Ok(walk(root))
}

/// Shows a session's folder in Finder.
#[tauri::command(async)]
pub fn reveal(folder: String) -> Result<(), String> {
    if !Path::new(&folder).is_dir() {
        return Err(format!("{folder} was not found."));
    }
    std::process::Command::new("/usr/bin/open")
        .arg(&folder)
        .status()
        .map_err(|e| format!("Finder could not open {folder}. {e}"))
        .map(|_| ())
}

/// Only web and mail links open, and never inside the app window (S-6).
fn openable(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:"))
        && !url.chars().any(|c| c.is_control() || c.is_whitespace())
}

/// Opens a link from a message in the default browser or mail app.
#[tauri::command(async)]
pub fn open_link(url: String) -> Result<(), String> {
    if !openable(&url) {
        return Err(format!("{url} is not a web or mail link, so it was not opened."));
    }
    std::process::Command::new("/usr/bin/open")
        .arg(&url)
        .status()
        .map_err(|e| format!("{url} could not be opened. {e}"))
        .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_and_mail_links_open() {
        for ok in ["https://example.com/a?b=c", "http://x.y", "MAILTO:a@b.c"] {
            assert!(openable(ok), "{ok}");
        }
        for bad in ["javascript:alert(1)", "file:///etc/passwd", "/Applications/Calculator.app", "-a Calculator", "https://x.y\n-a", "https://a b", "tauri://localhost"] {
            assert!(!openable(bad), "{bad}");
        }
    }

    #[test]
    fn lists_files_and_folders_without_hidden_skipped_or_linked() {
        let root = std::env::temp_dir().join(format!("lane48-files-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("src/deep")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::create_dir_all(root.join("node_modules/x")).unwrap();
        fs::write(root.join("README.md"), "").unwrap();
        fs::write(root.join("src/deep/a.js"), "").unwrap();
        fs::write(root.join(".git/HEAD"), "").unwrap();
        fs::write(root.join("node_modules/x/i.js"), "").unwrap();
        let outside = std::env::temp_dir().join(format!("lane48-files-out-{}", std::process::id()));
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("secret.txt"), "").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("shared")).unwrap();

        let mut got = walk(&root);
        got.sort();
        assert_eq!(got, vec!["README.md", "src/", "src/deep/", "src/deep/a.js"]);
        fs::remove_dir_all(&root).unwrap();
        fs::remove_dir_all(&outside).unwrap();
    }
}
