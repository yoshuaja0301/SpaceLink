//! Password prompts for `--add-account` and `--set-password` (cli.md §5.6).

use std::io::{self, IsTerminal, Read, Write};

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
///
/// A paste arrives as one chunk, and a password manager's clipboard ends in a
/// newline. Read whole, that newline went into the password and the prompt then
/// waited for an Enter that had already come. So the chunk is walked key by key
/// and the entry ends at the first Enter; whatever follows is dropped, not
/// carried into the next prompt.
pub fn take_keys(typed: &mut String, chunk: &str) -> KeyOutcome {
    for key in chunk.chars() {
        match key {
            '\n' | '\r' | '\u{4}' => return KeyOutcome::Done,
            '\u{3}' => return KeyOutcome::Interrupted,
            // A code point, not a byte, so an emoji is not left half there.
            '\u{7f}' | '\u{8}' => {
                typed.pop();
            }
            other => typed.push(other),
        }
    }
    KeyOutcome::Typing
}

/// The message for a pipe that ran out before the last prompt was answered.
pub const INPUT_ENDED: &str =
    "The input ended before the password was confirmed. Pipe it in twice, once per prompt, or pass --password.";

/// The message for a pipe that is not UTF-8 (a shell writing Latin-1, say).
/// Read anyway, with the odd bytes replaced, it made an account whose password
/// nobody could ever type.
pub const NOT_UTF8: &str = "The password that was piped in is not UTF-8 text. Send it as UTF-8, or type it when asked.";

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
    /// `Err` is the message for an input that ended too soon or is not text. Ctrl-C at a terminal
    /// exits the process with 130.
    pub fn ask(&mut self, prompt: &str) -> Result<String, String> {
        write_stdout(prompt);
        if io::stdin().is_terminal() {
            return Ok(read_at_terminal());
        }
        let piped = match self.piped.take() {
            Some(lines) => Ok(lines),
            None => split_lines(read_all_stdin()),
        };
        write_stdout("\n");
        self.piped = Some(piped?);
        self.take_line()
    }

    /// The prompts as they would run over `input` piped in, for the tests.
    #[cfg(test)]
    fn over_pipe(input: &str) -> Self {
        PasswordPrompt { piped: Some(split_lines(input.into()).unwrap()), next: 0 }
    }

    /// The next piped line. None left, or only the empty tail after a final
    /// newline, means the pipe ended before this prompt: two prompts, one pipe
    /// with one line in it, must fail out loud rather than exit 0 with nothing
    /// made, which a script cannot tell from success.
    fn take_line(&mut self) -> Result<String, String> {
        let lines = self.piped.as_deref().unwrap_or_default();
        let line = lines.get(self.next).cloned();
        self.next += 1;
        let remaining = lines.len().saturating_sub(self.next);
        match line {
            None => Err(INPUT_ENDED.to_string()),
            Some(line) if line.is_empty() && remaining == 0 => Err(INPUT_ENDED.to_string()),
            Some(line) => Ok(line),
        }
    }
}

/// Everything on stdin, to its end. A read error (a closed descriptor) ends it
/// like an end of file does, so a stdin that is not there fails at the first
/// prompt with the usual message.
fn read_all_stdin() -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut stdin = io::stdin().lock();
    let mut buffer = [0u8; 8192];
    loop {
        match stdin.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => bytes.extend_from_slice(&buffer[..n]),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    bytes
}

/// `text.split(/\r?\n/)` over stdin read as UTF-8. A byte order mark stays, as
/// part of the first line.
fn split_lines(bytes: Vec<u8>) -> Result<Vec<String>, String> {
    let text = String::from_utf8(bytes).map_err(|_| NOT_UTF8.to_string())?;
    Ok(text.split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line).to_string()).collect())
}

/// Reads one password at a terminal: raw mode, no echo, each chunk folded
/// through [`take_keys`]. Ctrl-C leaves raw mode, ends the line and exits 130,
/// since in raw mode it is a key and not a signal.
fn read_at_terminal() -> String {
    // If raw mode cannot be entered the keys are still read, only echoed.
    let raw = crossterm::terminal::enable_raw_mode().is_ok();
    let mut typed = String::new();
    let mut decoder = Utf8Chunks::default();
    let mut stdin = io::stdin().lock();
    let mut buffer = [0u8; 1024];
    let outcome = loop {
        match stdin.read(&mut buffer) {
            // The terminal went away: whatever was typed is the answer, as when
            // Node's stream ends without an Enter it simply never resolves; a
            // definite answer is kinder than a hang.
            Ok(0) => break KeyOutcome::Done,
            Ok(n) => {
                let chunk = decoder.decode(&buffer[..n]);
                match take_keys(&mut typed, &chunk) {
                    KeyOutcome::Typing => continue,
                    done => break done,
                }
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => break KeyOutcome::Done,
        }
    };
    if raw {
        let _ = crossterm::terminal::disable_raw_mode();
    }
    write_stdout("\n");
    if outcome == KeyOutcome::Interrupted {
        std::process::exit(130);
    }
    typed
}

/// Node's `setEncoding('utf8')` for a stream read in pieces: a character split
/// across two reads is held until it is whole, and bytes that can never be
/// UTF-8 become U+FFFD.
#[derive(Debug, Default)]
struct Utf8Chunks {
    pending: Vec<u8>,
}

impl Utf8Chunks {
    fn decode(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        let mut out = String::new();
        let mut rest: &[u8] = &self.pending;
        loop {
            match std::str::from_utf8(rest) {
                Ok(text) => {
                    out.push_str(text);
                    rest = &[];
                    break;
                }
                Err(error) => {
                    let (valid, after) = rest.split_at(error.valid_up_to());
                    out.push_str(std::str::from_utf8(valid).unwrap_or_default());
                    match error.error_len() {
                        Some(bad) => {
                            out.push('\u{FFFD}');
                            rest = &after[bad..];
                        }
                        // An incomplete character at the end: wait for the rest.
                        None => {
                            rest = after;
                            break;
                        }
                    }
                }
            }
        }
        self.pending = rest.to_vec();
        out
    }
}

/// Writes to stdout at once. A stdout that is gone is not this prompt's problem.
fn write_stdout(text: &str) {
    let mut out = io::stdout().lock();
    let _ = out.write_all(text.as_bytes());
    let _ = out.flush();
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Folds chunks the way the raw-mode prompt does, stopping at the first that ends it.
    fn typed(chunks: &[&str]) -> (String, KeyOutcome) {
        let mut text = String::new();
        let mut outcome = KeyOutcome::Typing;
        for chunk in chunks {
            outcome = take_keys(&mut text, chunk);
            if outcome != KeyOutcome::Typing {
                break;
            }
        }
        (text, outcome)
    }

    #[test]
    fn reads_a_paste_ending_in_a_newline_as_the_password_and_enter() {
        assert_eq!(typed(&["a long enough password\n"]), ("a long enough password".into(), KeyOutcome::Done));
        assert_eq!(typed(&["a long enough password\r\n"]), ("a long enough password".into(), KeyOutcome::Done));
    }

    #[test]
    fn reads_keystrokes_one_at_a_time() {
        assert_eq!(typed(&["p", "a", "s", "s", "\r"]), ("pass".into(), KeyOutcome::Done));
        assert_eq!(typed(&["p", "a"]).1, KeyOutcome::Typing);
    }

    #[test]
    fn drops_what_comes_after_the_enter() {
        assert_eq!(typed(&["first\nsecond\n"]).0, "first");
    }

    #[test]
    fn backspace_removes_one_code_point_even_an_emoji() {
        assert_eq!(typed(&["pas", "s", "\u{7f}", "\r"]).0, "pas");
        assert_eq!(typed(&["pass🔑", "\u{7f}", "\r"]).0, "pass");
        assert_eq!(typed(&["\u{7f}", "\r"]).0, "");
        assert_eq!(typed(&["ab\u{8}c\r"]).0, "ac");
    }

    #[test]
    fn ends_on_ctrl_d_and_reports_ctrl_c_without_either_in_the_password() {
        assert_eq!(typed(&["pass", "\u{4}"]), ("pass".into(), KeyOutcome::Done));
        assert_eq!(typed(&["pass", "\u{3}"]), ("pass".into(), KeyOutcome::Interrupted));
        assert_eq!(typed(&["pa\u{3}ss\n"]), ("pa".into(), KeyOutcome::Interrupted));
    }

    #[test]
    fn keeps_escape_sequences_as_typed() {
        // An arrow key is not interpreted; it lands in the password as Node's does.
        assert_eq!(typed(&["a\u{1b}[Db\r"]).0, "a\u{1b}[Db");
    }

    #[test]
    fn a_pipe_answers_one_line_per_prompt() {
        let mut prompt = PasswordPrompt::over_pipe("pw\npw\n");
        assert_eq!(prompt.take_line(), Ok("pw".to_string()));
        assert_eq!(prompt.take_line(), Ok("pw".to_string()));
        assert_eq!(prompt.take_line(), Err(INPUT_ENDED.to_string()));
    }

    #[test]
    fn a_pipe_with_one_line_fails_at_the_second_prompt() {
        let mut prompt = PasswordPrompt::over_pipe("pw\n");
        assert_eq!(prompt.take_line(), Ok("pw".to_string()));
        assert_eq!(prompt.take_line(), Err(INPUT_ENDED.to_string()));
    }

    #[test]
    fn an_empty_pipe_fails_at_the_first_prompt() {
        assert_eq!(PasswordPrompt::over_pipe("").take_line(), Err(INPUT_ENDED.to_string()));
        // A lone newline is one empty answer, then the end.
        let mut lone = PasswordPrompt::over_pipe("\n");
        assert_eq!(lone.take_line(), Ok(String::new()));
        assert_eq!(lone.take_line(), Err(INPUT_ENDED.to_string()));
    }

    #[test]
    fn a_pipe_splits_on_crlf_and_lf_and_keeps_a_last_line_without_newline() {
        let mut prompt = PasswordPrompt::over_pipe("one\r\ntwo\r\r\nthree");
        assert_eq!(prompt.take_line(), Ok("one".to_string()));
        assert_eq!(prompt.take_line(), Ok("two\r".to_string()));
        assert_eq!(prompt.take_line(), Ok("three".to_string()));
        assert_eq!(prompt.take_line(), Err(INPUT_ENDED.to_string()));
    }

    #[test]
    fn an_empty_line_in_the_middle_is_an_answer() {
        // Only the empty tail after the last newline means "ended".
        let mut prompt = PasswordPrompt::over_pipe("\n\nx");
        assert_eq!(prompt.take_line(), Ok(String::new()));
        assert_eq!(prompt.take_line(), Ok(String::new()));
        assert_eq!(prompt.take_line(), Ok("x".to_string()));
    }

    #[test]
    fn a_piped_password_is_read_as_utf8() {
        let mut prompt = PasswordPrompt::over_pipe("café\n\u{FEFF}x\n");
        assert_eq!(prompt.take_line(), Ok("café".to_string()));
        assert_eq!(prompt.take_line(), Ok("\u{FEFF}x".to_string()));
        // Latin-1: refused, not guessed at.
        assert_eq!(split_lines(b"caf\xe9 au lait\ncaf\xe9 au lait\n".to_vec()), Err(NOT_UTF8.to_string()));
    }

    #[test]
    fn a_character_split_across_reads_is_held_until_whole() {
        let mut decoder = Utf8Chunks::default();
        let key = "🔑".as_bytes();
        assert_eq!(decoder.decode(&key[..1]), "");
        assert_eq!(decoder.decode(&key[1..3]), "");
        assert_eq!(decoder.decode(&key[3..]), "🔑");
        assert_eq!(decoder.decode(b"a\xffb"), "a\u{FFFD}b");
        assert_eq!(decoder.decode(b"\xc3"), "");
        assert_eq!(decoder.decode(b"\xa9!"), "é!");
    }
}
