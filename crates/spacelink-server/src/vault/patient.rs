//! Asking the history of a folder, without waiting for it for good.
//!
//! It works on the disk with a lock of its own held. A network drive that was
//! mounted anew can leave one such call without an answer for ever, and then
//! nobody gets that lock again. A save would wait for it with the file's own
//! lock held, and so would every save of that file after it.

use std::sync::atomic::{AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::Duration;

use crate::history::{History, Working};

/// How long somebody's typing waits for its history. The disk has just taken the
/// text itself, so it is awake, and this is some milliseconds.
pub(super) const TYPING_WAITS: Duration = Duration::from_millis(if cfg!(test) { 500 } else { 3_000 });
/// How long whoever cannot do without an answer waits for it.
pub(super) const OTHERS_WAIT: Duration = Duration::from_millis(if cfg!(test) { 1_000 } else { 10_000 });

const WAITED_FOR: u8 = 0;
const ANSWERED: u8 = 1;
const GIVEN_UP: u8 = 2;

/// Why there is no answer.
pub(super) enum Unanswered<T> {
    /// It did not come in time. It may still.
    Late(mpsc::Receiver<T>),
    /// None will come, with a code for why.
    Never(&'static str),
}

impl<T> Unanswered<T> {
    pub fn code(&self) -> &'static str {
        match self {
            Unanswered::Late(_) => "ETIMEDOUT",
            Unanswered::Never(code) => code,
        }
    }
}

/// A history, and how many of the questions put to it were given up on and
/// still have no answer.
#[derive(Clone)]
pub(crate) struct Patient {
    history: Arc<History>,
    days: u32,
    overdue: Arc<AtomicUsize>,
}

impl Patient {
    /// `days` is what the history was told to keep.
    pub fn new(history: History, days: u32) -> Patient {
        Patient { history: Arc::new(history), days, overdue: Arc::default() }
    }

    pub fn history(&self) -> &Arc<History> {
        &self.history
    }

    /// Asks, and waits at most `most`. While an earlier question has no answer
    /// this one is not put: it would wait for the same lock.
    pub(super) fn ask<T: Send + 'static>(
        &self,
        most: Duration,
        question: impl FnOnce(&History) -> T + Send + 'static,
    ) -> Result<T, Unanswered<T>> {
        if self.overdue.load(Ordering::Acquire) > 0 {
            return Err(Unanswered::Never("ETIMEDOUT"));
        }
        self.ask_all_the_same(most, question)
    }

    /// [`Self::ask`] for what has to be done, whenever that is.
    pub(super) fn ask_all_the_same<T: Send + 'static>(
        &self,
        most: Duration,
        question: impl FnOnce(&History) -> T + Send + 'static,
    ) -> Result<T, Unanswered<T>> {
        let (sender, answer) = mpsc::sync_channel(1);
        let turn = Turn { state: Arc::default(), overdue: Arc::clone(&self.overdue) };
        let (state, history) = (Arc::clone(&turn.state), Arc::clone(&self.history));
        let asked = thread::Builder::new().name("ask history".into()).spawn(move || {
            // Dropped after the answer went out, and after a panic.
            let _turn = turn;
            let _ = sender.send(question(&history));
        });
        if asked.is_err() {
            return Err(Unanswered::Never("EAGAIN"));
        }
        match answer.recv_timeout(most) {
            Ok(answer) => Ok(answer),
            // It panicked, and has said so.
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(Unanswered::Never("unknown")),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.overdue.fetch_add(1, Ordering::AcqRel);
                if state.swap(GIVEN_UP, Ordering::AcqRel) == ANSWERED {
                    self.overdue.fetch_sub(1, Ordering::AcqRel);
                    return answer.recv().map_err(|_| Unanswered::Never("unknown"));
                }
                Err(Unanswered::Late(answer))
            }
        }
    }

    /// Closes it, which writes down what it still has in memory. Blocks, but not
    /// for good.
    pub fn close(&self) {
        let _ = self.ask_all_the_same(TYPING_WAITS, History::close);
    }

    pub(super) fn working(&self) -> Working {
        self.ask(TYPING_WAITS, History::working).unwrap_or_else(|unanswered| {
            let code = unanswered.code();
            let problem = format!("History cannot be kept ({code}). Notes are saved as usual; AI changes are refused.");
            Working { working: false, days: self.days, problem: Some(problem), older: false }
        })
    }
}

/// One question: whether somebody still waits for the answer.
struct Turn {
    state: Arc<AtomicU8>,
    overdue: Arc<AtomicUsize>,
}

impl Drop for Turn {
    fn drop(&mut self) {
        if self.state.swap(ANSWERED, Ordering::AcqRel) == GIVEN_UP {
            self.overdue.fetch_sub(1, Ordering::AcqRel);
        }
    }
}

const _: () = assert!(WAITED_FOR == 0, "what an AtomicU8 begins as");
