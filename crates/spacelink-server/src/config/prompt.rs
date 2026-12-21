//! Password prompts for `--add-account` and `--set-password` (cli.md §5.4).

/// What one chunk of typed keys did to the password being typed (`takeKeys`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyOutcome {
    /// Still typing.
    Typing,
    /// Enter, Return or Ctrl-D: the password is complete; the rest of the chunk
    /// was dropped.
    Done,
    /// Ctrl-C: leave raw mode, write `\n`, exit 130.
    Interrupted,
}

/// `takeKeys(typed, chunk)` (IX:1579-1597): folds `chunk` into `typed` code point
/// by code point. Backspace and DEL remove the last code point; everything else
/// is appended as it is, escape sequences included.
pub fn take_keys(typed: &mut String, chunk: &str) -> KeyOutcome {
    let _ = (typed, chunk);
    todo!("cli: cli.md §5.4")
}

/// The prompts of one run. Piped input is read whole at the first prompt and
/// shared by every later one (`pipedLines`, IX:1611).
#[derive(Debug, Default)]
pub struct PasswordPrompt {
    piped: Option<Vec<String>>,
    next: usize,
}

impl PasswordPrompt {
    pub fn new() -> Self {
        PasswordPrompt::default()
    }

    /// `askPassword(prompt)` (IX:1614-1659): writes `prompt` to stdout, then reads
    /// a line from a pipe, or keys in raw mode from a terminal (crossterm). Blocking.
    /// `Err` is the message for an input that ended too soon. Ctrl-C at a terminal
    /// exits the process with 130.
    pub fn ask(&mut self, prompt: &str) -> Result<String, String> {
        let _ = (prompt, &self.piped, self.next);
        todo!("cli: cli.md §5.4")
    }
}
