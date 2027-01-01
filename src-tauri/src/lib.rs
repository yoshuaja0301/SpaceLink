//! The SpaceLink desktop app: the sync server (the `spacelink-server` crate)
//! running in process, the web app in a window, and a switch that shares this
//! PC's notes with other PCs. docs/rust-port/tauri.md is the spec; the app
//! follows its Option B (§5.1): the window shows the web app from the
//! loopback server, `http://127.0.0.1:<port>/#token=…`, and gets no IPC,
//! but for the one command that prints on macOS.
//!
//! - [`assistant`]: the notes as an AI assistant's memory, and the `mcp` command.
//! - [`config`]: the settings file.
//! - [`net`]: the addresses other PCs can use.
//! - [`leave`]: closing a window without losing what was typed last.
//! - [`links`]: the window's address, navigation policy and downloads.
//! - [`host`]: the server and the share listener, without any window.
//! - [`import`]: bringing in the notes of another app, and the `import` command.
//! - [`recorder`]: writing down what AI apps did, and the `record` command.
//! - [`rules`]: what AI apps, and people and AIs on other PCs, may do.
//! - [`app`]: the Tauri glue.

pub mod app;
pub mod assistant;
pub mod config;
pub mod host;
pub mod import;
pub mod leave;
pub mod links;
pub mod net;
pub mod recorder;
pub mod rules;

pub use app::run;
