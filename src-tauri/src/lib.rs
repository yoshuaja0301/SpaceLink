//! The SpaceLink desktop app: the sync server (the `spacelink-server` crate)
//! running in process, the web app in a window, and a switch that shares this
//! PC's notes with other PCs. docs/rust-port/tauri.md is the spec; the app
//! follows its Option B (§5.1): the window shows the web app from the
//! loopback server, `http://127.0.0.1:<port>/#token=…`, and gets no IPC.
//!
//! - [`assistant`]: the notes as an AI assistant's memory, and the `mcp` command.
//! - [`config`]: the settings file.
//! - [`net`]: the addresses other PCs can use.
//! - [`links`]: the window's address, navigation policy and downloads.
//! - [`host`]: the server and the share listener, without any window.
//! - [`rules`]: what AI apps, and people and AIs on other PCs, may do.
//! - [`app`]: the Tauri glue.

pub mod app;
pub mod assistant;
pub mod config;
pub mod host;
pub mod links;
pub mod net;
pub mod rules;

pub use app::run;
