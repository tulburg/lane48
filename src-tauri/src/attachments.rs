//! Files attached to a message (S-7). A file from outside the session's folder is copied into
//! `.lane48/attachments` inside it, so the agent may read it without asking (D-2). Everything
//! here stays inside the session's folder, with links resolved.

use serde::Serialize;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub const MAX_BYTES: u64 = 20 * 1024 * 1024;
const STORE: &str = ".lane48/attachments";

#[derive(Serialize, Debug, PartialEq)]
pub struct Attached {
    pub name: String,
    /// A MIME type: image/png, text/plain, application/octet-stream and so on.
    #[serde(rename = "type")]
    pub kind: String,
    /// Relative to the session's folder.
    pub path: String,
    pub size: u64,
    /// True when Lane48 made the copy, so removing the chip may delete it.
    pub copied: bool,
}

fn root(folder: &str) -> Result<PathBuf, String> {
    fs::canonicalize(folder).map_err(|_| format!("The folder {folder} was not found."))
}

fn too_big(size: u64) -> String {
    format!("it is over 20 MB ({:.1} MB)", size as f64 / 1_048_576.0)
}

fn image_type(name: &str) -> Option<&'static str> {
    let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        _ => return None,
    })
}

/// Text if the start of the file is UTF-8 with no NUL byte.
fn kind_of(path: &Path, name: &str) -> String {
    if let Some(t) = image_type(name) {
        return t.into();
    }
    let mut head = vec![0; 8192];
    let n = fs::File::open(path).and_then(|mut f| f.read(&mut head)).unwrap_or(0);
    head.truncate(n);
    let text = !head.contains(&0)
        && match std::str::from_utf8(&head) {
            Ok(_) => true,
            Err(e) => e.error_len().is_none() && n == 8192, // cut in the middle of a character
        };
    if text { "text/plain" } else { "application/octet-stream" }.into()
}

/// A name in the store that is not taken yet: "shot.png", then "shot 2.png" and so on.
fn free_name(dir: &Path, name: &str) -> PathBuf {
    let clean: String = name.chars().map(|c| if c == '/' || c == '\0' || c == ':' { '_' } else { c }).collect();
    let clean = if clean.trim().is_empty() || clean.starts_with('.') { format!("file{clean}") } else { clean };
    let p = Path::new(&clean);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("file").to_string();
    let ext = p.extension().and_then(|s| s.to_str()).map(|e| format!(".{e}")).unwrap_or_default();
    let mut n = 1;
    loop {
        let candidate = dir.join(if n == 1 { format!("{stem}{ext}") } else { format!("{stem} {n}{ext}") });
        if !candidate.exists() {
            return candidate;
        }
        n += 1;
    }
}

fn store(root: &Path) -> Result<PathBuf, String> {
    let dir = root.join(STORE);
    fs::create_dir_all(&dir).map_err(|e| format!("The attachments folder could not be made. {e}"))?;
    let real = fs::canonicalize(&dir).map_err(|e| e.to_string())?;
    if !real.starts_with(root) {
        return Err("The attachments folder leads outside the session's folder.".into());
    }
    // Copies are the user's to keep, not the project's to commit.
    let ignore = root.join(".lane48/.gitignore");
    if !ignore.exists() {
        let _ = fs::write(ignore, "*\n");
    }
    Ok(real)
}

fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).unwrap_or(path).to_string_lossy().into_owned()
}

fn name_of(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

pub fn attach(folder: &str, source: &str) -> Result<Attached, String> {
    let root = root(folder)?;
    let real = fs::canonicalize(source).map_err(|_| "it was not found".to_string())?;
    let info = fs::metadata(&real).map_err(|e| e.to_string())?;
    if info.is_dir() {
        if real.starts_with(&root) && real != root {
            let path = relative(&root, &real);
            return Ok(Attached { name: format!("{}/", name_of(&real)), kind: "inode/directory".into(), path: format!("{path}/"), size: 0, copied: false });
        }
        return Err("it is a folder outside the session's folder. Attach the files in it instead".into());
    }
    if info.len() > MAX_BYTES {
        return Err(too_big(info.len()));
    }
    let name = name_of(&real);
    if real.starts_with(&root) {
        return Ok(Attached { kind: kind_of(&real, &name), path: relative(&root, &real), name, size: info.len(), copied: false });
    }
    let target = free_name(&store(&root)?, &name);
    fs::copy(&real, &target).map_err(|e| format!("it could not be copied. {e}"))?;
    Ok(Attached { kind: kind_of(&target, &name), path: relative(&root, &target), name: name_of(&target), size: info.len(), copied: true })
}

pub fn save(folder: &str, name: &str, bytes: &[u8]) -> Result<Attached, String> {
    if bytes.len() as u64 > MAX_BYTES {
        return Err(too_big(bytes.len() as u64));
    }
    let root = root(folder)?;
    let target = free_name(&store(&root)?, name);
    fs::write(&target, bytes).map_err(|e| format!("it could not be saved. {e}"))?;
    let name = name_of(&target);
    Ok(Attached { kind: kind_of(&target, &name), path: relative(&root, &target), name, size: bytes.len() as u64, copied: true })
}

/// The real path of an attachment, which must be inside the session's folder.
fn inside(folder: &str, path: &str) -> Result<PathBuf, String> {
    let root = root(folder)?;
    let real = fs::canonicalize(root.join(path)).map_err(|_| format!("{path} is no longer there."))?;
    if !real.starts_with(&root) {
        return Err(format!("{path} is outside the session's folder."));
    }
    Ok(real)
}

#[tauri::command(async)]
pub fn attach_path(folder: String, source: String) -> Result<Attached, String> {
    attach(&folder, &source)
}

/// Pasted files have no path, only bytes. The name comes in a header, URI encoded.
#[tauri::command(async)]
pub fn save_attachment(request: tauri::ipc::Request) -> Result<Attached, String> {
    let header = |key: &str| -> Result<String, String> {
        let raw = request.headers().get(key).and_then(|v| v.to_str().ok()).ok_or(format!("No {key} was given."))?;
        Ok(percent_decode(raw))
    };
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("No file was given.".into()) };
    save(&header("folder")?, &header("name")?, bytes)
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Some(v) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The bytes of an image, for its preview.
#[tauri::command(async)]
pub fn read_attachment(folder: String, path: String) -> Result<tauri::ipc::Response, String> {
    let real = inside(&folder, &path)?;
    let size = fs::metadata(&real).map_err(|e| e.to_string())?.len();
    if size > MAX_BYTES {
        return Err(format!("{path} is over 20 MB."));
    }
    Ok(tauri::ipc::Response::new(fs::read(real).map_err(|e| e.to_string())?))
}

#[tauri::command(async)]
pub fn quick_look(folder: String, path: String) -> Result<(), String> {
    let real = inside(&folder, &path)?;
    Command::new("/usr/bin/qlmanage")
        .arg("-p")
        .arg(real)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Quick Look could not open {path}. {e}"))
}

/// Deletes a copy Lane48 made, when its chip is removed before sending. Nothing else.
#[tauri::command(async)]
pub fn remove_attachment(folder: String, path: String) -> Result<(), String> {
    let root = root(&folder)?;
    let real = inside(&folder, &path)?;
    let store = fs::canonicalize(root.join(STORE)).map_err(|e| e.to_string())?;
    if real.parent() != Some(store.as_path()) || !real.is_file() {
        return Err(format!("{path} is not a copy Lane48 made."));
    }
    fs::remove_file(real).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("lane48-attach-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        fs::canonicalize(p).unwrap()
    }

    #[test]
    fn inside_files_are_referenced_and_outside_files_copied() {
        let root = temp("root");
        let out = temp("out");
        fs::write(root.join("notes.md"), "# hi").unwrap();
        fs::write(out.join("shot.png"), [137, 80, 78, 71, 0]).unwrap();
        fs::write(out.join("log.txt"), "line").unwrap();
        fs::write(out.join("blob.bin"), [0, 1, 2]).unwrap();
        let f = root.to_str().unwrap();

        let a = attach(f, root.join("notes.md").to_str().unwrap()).unwrap();
        assert_eq!((a.path.as_str(), a.kind.as_str(), a.copied), ("notes.md", "text/plain", false));

        let b = attach(f, out.join("shot.png").to_str().unwrap()).unwrap();
        assert_eq!((b.path.as_str(), b.kind.as_str(), b.copied), (".lane48/attachments/shot.png", "image/png", true));
        let again = attach(f, out.join("shot.png").to_str().unwrap()).unwrap();
        assert_eq!(again.path, ".lane48/attachments/shot 2.png");
        assert_eq!(fs::read_to_string(root.join(".lane48/.gitignore")).unwrap(), "*\n");

        assert_eq!(attach(f, out.join("log.txt").to_str().unwrap()).unwrap().kind, "text/plain");
        assert_eq!(attach(f, out.join("blob.bin").to_str().unwrap()).unwrap().kind, "application/octet-stream");
        assert!(attach(f, out.to_str().unwrap()).unwrap_err().contains("folder outside"));

        // Removing deletes only Lane48's own copies.
        remove_attachment(f.into(), b.path.clone()).unwrap();
        assert!(!root.join(&b.path).exists());
        assert!(remove_attachment(f.into(), "notes.md".into()).is_err());
        assert!(root.join("notes.md").exists());
        fs::remove_dir_all(&root).unwrap();
        fs::remove_dir_all(&out).unwrap();
    }

    #[test]
    fn limits_and_paths_outside_are_refused() {
        let root = temp("limits");
        let f = root.to_str().unwrap();
        let big = root.join("big.bin");
        fs::File::create(&big).unwrap().set_len(MAX_BYTES + 1).unwrap();
        assert!(attach(f, big.to_str().unwrap()).unwrap_err().starts_with("it is over 20 MB"));
        assert!(save(f, "big.bin", &vec![0; MAX_BYTES as usize + 1]).is_err());
        let pasted = save(f, "../../escape.png", b"x").unwrap();
        assert_eq!(pasted.path, ".lane48/attachments/file.._.._escape.png");
        assert!(inside(f, "../").is_err());
        assert!(read_attachment(f.into(), "/etc/hosts".into()).is_err());
        assert_eq!(percent_decode("a%20b%C3%A9.png"), "a bé.png");
        fs::remove_dir_all(&root).unwrap();
    }
}
