// The settings window's commands get permissions of their own (allow-<command>),
// so a window can call them only when a capability grants them. Only
// capabilities/settings.json does, for the "settings" window; the main window,
// which shows the web app from http://127.0.0.1, gets no IPC at all.
const COMMANDS: &[&str] = &[
    "get_state",
    "choose_folder",
    "finish_setup",
    "set_folder",
    "set_role",
    "set_share",
    "set_start_at_login",
    "set_assistant",
    "seen_apps",
    "set_app_rules",
    "add_key",
    "set_key_rules",
    "remove_key",
    "set_history_limits",
    "new_token",
    "open_main",
    "choose_import",
    "import_step",
    "start_import",
    "stop_import",
    "open_import_report",
    "set_recorder",
    "recorder_state",
    "bring_chats",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("tauri-build failed");
}
