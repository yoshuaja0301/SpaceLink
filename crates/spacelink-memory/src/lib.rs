//! SpaceLink as an AI assistant's memory. The desktop app's `mcp` command runs
//! [`serve`]: a Model Context Protocol server over standard input and output,
//! which Claude Desktop, Claude Code, Codex, Gemini CLI, OpenClaw and others start by
//! themselves. Its `memory` command runs [`cli::run`], for what has no MCP.
//!
//! The notes stay plain Markdown in the reader's vault. An assistant finds
//! passages in them within a size it chooses, adds to a folder of its own, and
//! never saves over a version it has not read.

pub mod access;
mod app;
pub mod canvas;
pub mod cli;
mod client;
mod comments;
mod facts;
mod files;
mod filters;
mod front;
mod index;
mod local;
mod meaning;
mod memory;
mod prose;
mod recorded;
mod remarks;
mod review;
mod server;
mod table;
mod tasks;
mod text;
pub mod turn;
mod waiting;

pub use memory::{Memory, Place, Settings, Source};
pub use recorded::{Kept, Page};
pub use server::serve;
pub use table::Asked as TableAsked;
pub use tasks::NewTask;
