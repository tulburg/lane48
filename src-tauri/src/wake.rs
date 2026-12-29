//! Waking the Mac for a schedule (S-9, D-6). macOS power schedules need an administrator, so the
//! first time you allow it, a narrow sudo rule is installed with your password: it lets Lane48 run
//! `pmset schedule wake` and `pmset schedule cancel wake`, and nothing else.

use std::process::Command;

const RULE_FILE: &str = "/etc/sudoers.d/lane48";

/// pmset's date format, "MM/dd/yy HH:mm:ss", checked so nothing else reaches the command.
pub fn valid_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 17
        && b.iter().enumerate().all(|(i, c)| match i {
            2 | 5 => *c == b'/',
            8 => *c == b' ',
            11 | 14 => *c == b':',
            _ => c.is_ascii_digit(),
        })
}

pub fn valid_user(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

pub fn rule(user: &str) -> String {
    format!("{user} ALL=(root) NOPASSWD: /usr/bin/pmset schedule wake *, /usr/bin/pmset schedule cancel wake *\n")
}

fn sudo_pmset(args: &[&str]) -> bool {
    Command::new("/usr/bin/sudo").arg("-n").arg("/usr/bin/pmset").args(args).output().map(|o| o.status.success()).unwrap_or(false)
}

/// True when the rule is in place, so wakes can be set without a password.
#[tauri::command(async)]
pub fn wake_ready() -> bool {
    Command::new("/usr/bin/sudo")
        .args(["-n", "-l", "/usr/bin/pmset", "schedule", "wake", "01/01/30 00:00:00"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// Asks for the administrator password in macOS's own dialog and installs the rule. The rule is
/// checked with visudo first, so a broken file can never reach /etc/sudoers.d.
#[tauri::command(async)]
pub fn wake_setup() -> Result<(), String> {
    let user = std::env::var("USER").unwrap_or_default();
    if !valid_user(&user) {
        return Err("Your user name could not be read.".into());
    }
    let temp = std::env::temp_dir().join(format!("lane48-sudoers-{}", std::process::id()));
    std::fs::write(&temp, rule(&user)).map_err(|e| e.to_string())?;
    let path = temp.to_string_lossy().replace('\'', "");
    let script = format!(
        "do shell script \"/usr/sbin/visudo -cf '{path}' && /usr/bin/install -m 0440 -o root -g wheel '{path}' {RULE_FILE}\" with administrator privileges with prompt \"Lane48 wants to wake this Mac for scheduled sessions.\""
    );
    let out = Command::new("/usr/bin/osascript").arg("-e").arg(script).output().map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&temp);
    if out.status.success() {
        Ok(())
    } else if String::from_utf8_lossy(&out.stderr).contains("-128") {
        Err("Cancelled. Schedules still run while the Mac is awake.".into())
    } else {
        Err(format!("Waking could not be allowed. {}", String::from_utf8_lossy(&out.stderr).trim()))
    }
}

#[tauri::command(async)]
pub fn wake_at(date: String) -> Result<(), String> {
    if !valid_date(&date) {
        return Err(format!("{date} is not a pmset date."));
    }
    if sudo_pmset(&["schedule", "wake", &date]) { Ok(()) } else { Err("The wake could not be set.".into()) }
}

#[tauri::command(async)]
pub fn wake_cancel(date: String) -> Result<(), String> {
    if !valid_date(&date) {
        return Err(format!("{date} is not a pmset date."));
    }
    sudo_pmset(&["schedule", "cancel", "wake", &date]);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_dates_and_plain_user_names_get_through() {
        assert!(valid_date("12/14/26 08:59:00"));
        for bad in ["12/14/26 08:59", "12/14/26 08:59:00; rm -rf /", "aa/bb/cc dd:ee:ff", "12-14-26 08:59:00"] {
            assert!(!valid_date(bad), "{bad}");
        }
        assert!(valid_user("tulburg") && valid_user("first.last-2"));
        for bad in ["", "a b", "x\nALL", "root,ALL"] {
            assert!(!valid_user(bad), "{bad:?}");
        }
        assert_eq!(rule("me"), "me ALL=(root) NOPASSWD: /usr/bin/pmset schedule wake *, /usr/bin/pmset schedule cancel wake *\n");
    }
}
