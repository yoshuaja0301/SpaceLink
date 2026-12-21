//! `spacelink-server`: the sync server as a program, a drop-in for
//! `node server/index.mjs` (docs/rust-port/cli.md). Everything happens in
//! `config::run_cli`, so the Tauri app and this binary share every line of it
//! they can.
//!
//! Owner: **cli**.

fn main() {
    std::process::exit(spacelink_server::config::run_cli(std::env::args_os().collect()));
}
