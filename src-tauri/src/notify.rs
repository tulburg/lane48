//! macOS notifications for sessions that finish or need you (S-8). An approval can be answered from
//! the notification; clicking one opens its session. The window decides when to notify: this only
//! posts them and reports what was clicked as a "notification" event.

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Clicked {
    pub session: String,
    pub approval: Option<String>,
    /// "open", "allow" or "deny".
    pub action: String,
}

/// A request's identifier carries its session and, for an approval, the approval's id.
pub fn identifier(session: &str, approval: Option<&str>) -> String {
    match approval {
        Some(a) => format!("{session}\n{a}"),
        None => session.to_string(),
    }
}

pub fn clicked(identifier: &str, action: &str) -> Clicked {
    let (session, approval) = match identifier.split_once('\n') {
        Some((s, a)) => (s.to_string(), Some(a.to_string())),
        None => (identifier.to_string(), None),
    };
    let action = match action {
        "allow" | "deny" if approval.is_some() => action,
        _ => "open",
    };
    Clicked { session, approval, action: action.into() }
}

fn report(app: &AppHandle, c: Clicked) {
    if c.action == "open" {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
    }
    let _ = app.emit("notification", c);
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2::{define_class, msg_send, AnyThread, DefinedClass};
    use objc2_foundation::{NSArray, NSError, NSObject, NSObjectProtocol, NSSet, NSString};
    use objc2_user_notifications::*;

    pub struct Ivars {
        app: AppHandle,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[ivars = Ivars]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(&self, _c: &UNUserNotificationCenter, _n: &UNNotification, done: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
                done.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(&self, _c: &UNUserNotificationCenter, response: &UNNotificationResponse, done: &block2::DynBlock<dyn Fn()>) {
                let id = response.notification().request().identifier().to_string();
                let action = response.actionIdentifier().to_string();
                report(&self.ivars().app, clicked(&id, &action));
                done.call(());
            }
        }
    );

    /// Only an app bundle may use the notification center; a bare binary would crash.
    fn bundled() -> bool {
        std::env::current_exe().map(|p| p.to_string_lossy().contains(".app/Contents/MacOS/")).unwrap_or(false)
    }

    pub fn init(app: AppHandle) {
        if !bundled() {
            return;
        }
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let delegate: Retained<Delegate> = {
            let this = Delegate::alloc().set_ivars(Ivars { app });
            unsafe { msg_send![super(this), init] }
        };
        center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        std::mem::forget(delegate); // the center holds it weakly; it lives as long as the app

        let allow = UNNotificationAction::actionWithIdentifier_title_options(&NSString::from_str("allow"), &NSString::from_str("Allow"), UNNotificationActionOptions::empty());
        let deny = UNNotificationAction::actionWithIdentifier_title_options(&NSString::from_str("deny"), &NSString::from_str("Deny"), UNNotificationActionOptions::Destructive);
        let category = UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
            &NSString::from_str("approval"),
            &NSArray::from_retained_slice(&[allow, deny]),
            &NSArray::new(),
            UNNotificationCategoryOptions::empty(),
        );
        center.setNotificationCategories(&NSSet::from_retained_slice(&[category]));
        // macOS asks the user once; their answer is kept in System Settings.
        let asked = RcBlock::new(|_granted: objc2::runtime::Bool, _error: *mut NSError| {});
        center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound | UNAuthorizationOptions::Badge, &asked);
    }

    pub fn post(session: &str, title: &str, body: &str, approval: Option<&str>) -> Result<(), String> {
        if !bundled() {
            return Err("Notifications need Lane48 to run as an app.".into());
        }
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str(body));
        content.setThreadIdentifier(&NSString::from_str(session));
        content.setSound(Some(&UNNotificationSound::defaultSound()));
        if approval.is_some() {
            content.setCategoryIdentifier(&NSString::from_str("approval"));
        }
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&identifier(session, approval)), &content, None);
        UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&request, None);
        Ok(())
    }

    /// What System Settings says about Lane48's notifications: "on", "off" or "ask" (not decided).
    pub fn state() -> &'static str {
        if !bundled() {
            return "off";
        }
        let (send, got) = std::sync::mpsc::channel();
        let read = RcBlock::new(move |settings: std::ptr::NonNull<UNNotificationSettings>| {
            let status = unsafe { settings.as_ref() }.authorizationStatus();
            let _ = send.send(status);
        });
        UNUserNotificationCenter::currentNotificationCenter().getNotificationSettingsWithCompletionHandler(&read);
        match got.recv_timeout(std::time::Duration::from_secs(2)) {
            Ok(UNAuthorizationStatus::Denied) => "off",
            Ok(UNAuthorizationStatus::NotDetermined) => "ask",
            Ok(_) => "on",
            Err(_) => "ask",
        }
    }

    /// Takes away a session's notifications once you have seen the session.
    pub fn clear(ids: &[String]) {
        if !bundled() {
            return;
        }
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let names: Vec<Retained<NSString>> = ids.iter().map(|s| NSString::from_str(s)).collect();
        center.removeDeliveredNotificationsWithIdentifiers(&NSArray::from_retained_slice(&names));
    }
}

pub fn init(app: AppHandle) {
    #[cfg(target_os = "macos")]
    mac::init(app);
}

#[tauri::command]
pub fn notify(session: String, title: String, body: String, approval: Option<String>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return mac::post(&session, &title, &body, approval.as_deref());
    #[cfg(not(target_os = "macos"))]
    Err("Notifications are only made on macOS.".into())
}

/// Whether macOS lets Lane48 notify: "on", "off" (turned off in System Settings) or "ask".
#[tauri::command(async)]
pub fn notification_state() -> String {
    #[cfg(target_os = "macos")]
    return mac::state().into();
    #[cfg(not(target_os = "macos"))]
    "off".into()
}

/// Opens Lane48's page in System Settings > Notifications, where only you can turn them on.
#[tauri::command(async)]
pub fn open_notification_settings(app: AppHandle) -> Result<(), String> {
    let id = &app.config().identifier;
    std::process::Command::new("/usr/bin/open")
        .arg(format!("x-apple.systempreferences:com.apple.Notifications-Settings.extension?id={id}"))
        .status()
        .map_err(|e| format!("System Settings could not be opened. {e}"))
        .map(|_| ())
}

/// Removes what was delivered for these identifiers (a session id, or `session\napproval`).
#[tauri::command]
pub fn clear_notifications(ids: Vec<String>) {
    #[cfg(target_os = "macos")]
    mac::clear(&ids);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identifiers_carry_the_session_and_approval_and_only_approvals_take_answers() {
        assert_eq!(clicked(&identifier("s1", Some("a9")), "allow"), Clicked { session: "s1".into(), approval: Some("a9".into()), action: "allow".into() });
        assert_eq!(clicked(&identifier("s1", Some("a9")), "deny").action, "deny");
        assert_eq!(clicked(&identifier("s1", Some("a9")), "com.apple.UNNotificationDefaultActionIdentifier").action, "open");
        assert_eq!(clicked(&identifier("s1", None), "allow"), Clicked { session: "s1".into(), approval: None, action: "open".into() });
    }
}
