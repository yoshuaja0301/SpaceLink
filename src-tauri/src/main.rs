// No console window behind the app on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Before Tauri: an assistant app starts this with pipes, often where there
    // is no display, and while the app itself runs.
    if std::env::args_os().nth(1).is_some_and(|arg| arg == spacelink_desktop::assistant::COMMAND) {
        std::process::exit(spacelink_desktop::assistant::run());
    }
    spacelink_desktop::run()
}
