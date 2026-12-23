//! Search by meaning.
//!
//! Only the names and shapes so far, and what they say of a server that has no
//! such search. Nothing calls this yet. `server/meaning.mjs` is the same in Node.

use std::path::PathBuf;
use std::sync::Arc;

use hyper::Method;

use crate::access::Caller;
use crate::feed::VaultContext;

/// What is asked. `pathname` is as the routes compare it, `query` is decoded,
/// and `body` is all of it.
#[derive(Debug, Clone, Copy)]
pub struct Question<'a> {
    pub method: &'a Method,
    pub pathname: &'a str,
    pub query: &'a [(String, String)],
    pub body: &'a [u8],
}

/// A status and the JSON that goes with it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    pub status: u16,
    pub json: String,
}

/// The model, and the index of each vault it was asked about.
#[derive(Debug)]
pub struct Meaning {}

impl Meaning {
    /// `dir` is where the model lives; `None` turns the search off.
    pub fn new(_dir: Option<PathBuf>) -> Meaning {
        Meaning {}
    }

    /// `None` for a request that is not about this, or that it has no answer for:
    /// the server then says what it says of any endpoint it does not have.
    pub async fn handle(
        &self,
        _question: Question<'_>,
        _context: &Arc<VaultContext>,
        _caller: &Caller,
    ) -> Option<Answer> {
        None
    }

    /// Stops what is still under way.
    pub fn close(&self) {}
}
