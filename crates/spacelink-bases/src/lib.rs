//! The bases of SpaceLink for programs that are not the app: a `.base` file
//! read, its formulas and filters run, a view worked out.
//!
//! The app has its own, in `src/core/bases/`. Both must give the same answers,
//! and are held to it by the same examples: `conformance.json` for the language
//! and `query-cases.json` for whole views, both beside the app's.
//!
//! Nothing here reads a disk, a clock or a network. The files, the time and the
//! chance come from the caller (`Vault`, `Moment`).

mod asked;
mod dates;
mod eval;
mod facts;
mod file;
mod functions;
mod lex;
mod links;
mod parse;
mod paths;
mod query;
mod regexp;
mod source;
mod summaries;
mod value;
mod yaml;

pub use asked::{asked, explained, properties_in};
pub use dates::Zone;
pub use eval::work_out;
pub use facts::{Facts, Moment, Vault};
pub use file::{Base, Filter, Named, NotRead, Sort, View, read_base};
pub use links::{is_relative, join_from, path_in, plain_address, whole_paths};
pub use query::{Failed, Group, TAKES_TOO_LONG, Table, longest, run};
pub use regexp::Pattern;
pub use source::{Written, created, links_of, properties_of};
pub use value::{Date, Duration, Kind, Link, List, Object, Text, Value, compare_values, number_text, shown};
