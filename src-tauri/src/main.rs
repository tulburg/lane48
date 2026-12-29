#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod attachments;
mod engine_process;
mod files;
mod notify;
mod sessions;
mod texts;
mod texts_process;
mod wake;

use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, RunEvent, WindowEvent};

fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// The menu bar part (S-9, D-6): Lane48 keeps running with the window closed, so schedules fire.
fn menu_bar(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Lane48", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Lane48", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &PredefinedMenuItem::separator(app)?, &quit])?;
    TrayIconBuilder::with_id("lane48")
        .icon(Image::new(include_bytes!("../icons/tray.rgba"), 44, 44))
        .icon_as_template(true)
        .tooltip("Lane48")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(engine_process::Running::default())
        .manage(texts_process::Texting::default())
        .setup(|app| {
            notify::init(app.handle().clone());
            menu_bar(app.handle())?;
            engine_process::start_at_launch(app.handle()); // never without its model (S-4 v4)
            Ok(())
        })
        // Closing the window hides it; Quit (Cmd+Q or the menu bar) ends Lane48.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            sessions::load_sessions,
            sessions::save_session,
            sessions::delete_session,
            sessions::folder_exists,
            files::list_files,
            files::reveal,
            files::open_link,
            attachments::attach_path,
            attachments::save_attachment,
            attachments::read_attachment,
            attachments::quick_look,
            attachments::remove_attachment,
            notify::notify,
            notify::clear_notifications,
            notify::notification_state,
            texts::take_texts,
            texts::take_wakes,
            texts::done_texts,
            texts_process::texts_start,
            texts_process::texts_line,
            texts_process::texts_stop,
            texts_process::open_at_login,
            notify::open_notification_settings,
            wake::wake_ready,
            wake::wake_setup,
            wake::wake_at,
            wake::wake_cancel,
            engine_process::engine_start,
            engine_process::engine_send
        ])
        .build(tauri::generate_context!())
        .expect("Lane48 could not start")
        .run(|app, event| {
            // Clicking the Dock icon brings the hidden window back.
            if let RunEvent::Reopen { .. } = event {
                show(app);
            }
            if let RunEvent::Exit = event {
                engine_process::quitting(app);
                texts_process::stop(app);
            }
        });
}
