// No console window behind the app on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Before Tauri: an assistant app starts this with pipes, often where there
    // is no display, and while the app itself runs.
    if let Some(code) = spacelink_desktop::assistant::run(std::env::args_os().skip(1)) {
        std::process::exit(code);
    }
    if let Some(code) = spacelink_desktop::import::run(std::env::args_os().skip(1)) {
        std::process::exit(code);
    }
    if let Some(code) = spacelink_desktop::recorder::run(std::env::args_os().skip(1)) {
        std::process::exit(code);
    }
    spacelink_desktop::run()
}
