//! Recording what the AI apps on this PC do: its settings, the thread that looks
//! through their files while the app runs, and the `record` command. What is read and
//! written is in the `spacelink-recorder` crate.

use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use spacelink_memory::{Memory, turn};
use spacelink_recorder::{Options, Places, Recorder, Report, exports, state_file};

use crate::assistant;
use crate::config::{self, Config};

/// The program's first argument for one look from the command line.
const RECORD: &str = "record";
const BRING: &str = "--bring";
/// How often the files are looked through. A look at files that did not change takes
/// next to nothing.
const EVERY: Duration = Duration::from_secs(30);
/// How long another look may take, by the command line or the app, before this one
/// gives up.
const PATIENCE: Duration = Duration::from_secs(60);
const MONTH: i64 = 30 * 24 * 60 * 60;

/// How far back.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum From {
    /// What is asked after it was turned on.
    #[default]
    Now,
    /// Also the thirty days before.
    Month,
    /// Also all that the apps still have.
    All,
}

/// The "Record" settings. Off until the reader turns it on.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Recording {
    pub enabled: bool,
    pub from: From,
    /// When it was turned on, in seconds since 1970.
    pub turned_on: i64,
    /// Folders in which work is not recorded.
    pub skip: Vec<String>,
}

impl Recording {
    /// As it is to be saved, `before` being what was. What was done while it was off is
    /// not recorded when it is turned on again, unless that is asked for.
    pub fn checked(mut self, before: &Recording) -> Recording {
        let is_new = self.enabled && !before.enabled;
        self.turned_on = if is_new { chrono::Utc::now().timestamp() } else { before.turned_on };
        self.skip =
            self.skip.iter().map(|folder| folder.trim().to_string()).filter(|folder| !folder.is_empty()).collect();
        self.skip.dedup();
        self
    }

    fn since(&self) -> chrono::DateTime<chrono::Utc> {
        let since = match self.from {
            From::Now => self.turned_on,
            From::Month => self.turned_on - MONTH,
            From::All => 0,
        };
        chrono::DateTime::from_timestamp(since, 0).unwrap_or_default()
    }
}

/// Whether there is something to do: it writes into the AI memory.
pub fn is_on(config: &Config) -> bool {
    config.recorder.enabled && config.assistant.enabled && config.vault.is_some()
}

/// What the settings window shows.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// Questions written down since the app was started, and when the last ones were.
    turns: usize,
    last: Option<String>,
    error: Option<String>,
    /// The apps whose files could not be understood.
    not_understood: Vec<String>,
    /// Chats that are being brought in: how many of how many.
    bringing: Option<(usize, usize)>,
    /// What became of the last ones.
    brought: Option<String>,
}

/// The recorder of the running app.
#[derive(Default)]
pub struct Recorders {
    status: Mutex<Status>,
    /// Held by whoever looks.
    at_work: Mutex<()>,
    stopped: AtomicBool,
    /// Set to have a look at once.
    asked: Mutex<bool>,
    bell: Condvar,
}

impl Recorders {
    pub fn status(&self) -> Status {
        self.status.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    fn tell(&self, change: impl FnOnce(&mut Status)) {
        change(&mut self.status.lock().unwrap_or_else(PoisonError::into_inner));
    }

    /// Looks as long as the app runs. `config` gives the settings as they are.
    pub fn start(self: &Arc<Self>, path: PathBuf, config: impl Fn() -> Config + Send + 'static) {
        let this = Arc::clone(self);
        std::thread::spawn(move || {
            while !this.stopped.load(Ordering::SeqCst) {
                let now = config();
                if is_on(&now) {
                    let _at_work = this.at_work.lock().unwrap_or_else(PoisonError::into_inner);
                    let done = look(&path, &now, &|| this.stopped.load(Ordering::SeqCst));
                    this.tell(|status| match done {
                        Ok(report) => {
                            status.error = None;
                            status.not_understood = report.not_understood;
                            if report.turns > 0 {
                                status.turns += report.turns;
                                status.last = Some(chrono::Local::now().format("%H:%M").to_string());
                            }
                        }
                        Err(error) => status.error = Some(error),
                    });
                } else {
                    this.tell(|status| status.error = None);
                }
                let asked = this.asked.lock().unwrap_or_else(PoisonError::into_inner);
                let (mut asked, _) =
                    this.bell.wait_timeout_while(asked, EVERY, |asked| !*asked).unwrap_or_else(PoisonError::into_inner);
                *asked = false;
            }
        });
    }

    /// Has a look at once, as when it was just turned on.
    pub fn wake(&self) {
        *self.asked.lock().unwrap_or_else(PoisonError::into_inner) = true;
        self.bell.notify_all();
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.wake();
    }

    /// Brings in the chats of an export, beside everything else. One at a time.
    pub fn bring(self: &Arc<Self>, path: PathBuf, config: Config, from: PathBuf) {
        let this = Arc::clone(self);
        let mut free = false;
        this.tell(|status| {
            free = status.bringing.is_none();
            if free {
                (status.bringing, status.brought) = (Some((0, 0)), None);
            }
        });
        if !free {
            return;
        }
        std::thread::spawn(move || {
            let _at_work = this.at_work.lock().unwrap_or_else(PoisonError::into_inner);
            let stopped = || this.stopped.load(Ordering::SeqCst);
            let done = bring(&path, &config, &from, &stopped, &mut |done, of| {
                this.tell(|status| status.bringing = Some((done, of)));
            });
            this.tell(|status| {
                status.bringing = None;
                status.brought = Some(done.unwrap_or_else(|error| error));
            });
        });
    }
}

/// The notes, as the AI apps have them: with the same folder, and the same limits as
/// an AI app that has none of its own.
fn memory(path: &Path) -> Memory {
    let path = path.to_path_buf();
    Memory::new(Box::new(move || assistant::settings(&path)))
        .set_up_as("recorder")
        .asked_by("SpaceLink recorder", || false)
        .in_one_session()
}

fn options(config: &Config) -> Options {
    Options {
        since: config.recorder.since(),
        skip: config.recorder.skip.clone(),
        // An AI that read them could open all notes.
        secrets: vec![config.token.clone(), config.assistant.token.clone()],
    }
}

/// So that the command and the app do not write the same down twice.
fn turn_of(path: &Path) -> Result<std::fs::File, String> {
    let lock = path.with_file_name("recorder.lock");
    turn::take(&lock, PATIENCE)
        .map_err(|error| format!("Could not begin to record ({error})."))?
        .ok_or_else(|| "SpaceLink is recording already. Try again in a moment.".into())
}

fn look(path: &Path, config: &Config, stopped: &dyn Fn() -> bool) -> Result<Report, String> {
    let _turn = turn_of(path)?;
    let home = dirs::home_dir().ok_or("This PC has no user folder.")?;
    let (memory, file) = (memory(path), state_file(path));
    Recorder::open(&memory, &file).pass(&Places::of(home, dirs::config_dir()), &options(config), stopped)
}

/// What was brought in, in a sentence.
fn bring(
    path: &Path,
    config: &Config,
    from: &Path,
    stopped: &dyn Fn() -> bool,
    told: &mut dyn FnMut(usize, usize),
) -> Result<String, String> {
    let chats = exports::read(from)?;
    let _turn = turn_of(path)?;
    let (memory, file) = (memory(path), state_file(path));
    // A skipped folder means nothing to a chat, and all of them are asked for.
    let options = Options { since: chrono::DateTime::default(), ..options(config) };
    let of = chats.len();
    let report = Recorder::open(&memory, &file).bring(&chats, &options, stopped, &mut |done| told(done, of))?;
    Ok(match report.turns {
        0 => format!("Nothing new: the {of} chats in it are in your notes already."),
        turns => format!("{turns} questions with their answers are in your notes now, from {of} chats."),
    })
}

/// Runs the `record` command, if `arguments` are one. Returns the exit code.
pub fn run(mut arguments: impl Iterator<Item = OsString>) -> Option<i32> {
    if arguments.next()? != RECORD {
        return None;
    }
    let done = (|| {
        let path = assistant::config_path()?;
        let config = config::peek(&path)?;
        let from = match (arguments.next(), arguments.next()) {
            (None, _) => None,
            (Some(word), Some(from)) if word == BRING => Some(PathBuf::from(from)),
            _ => {
                return Err(format!(
                    "`{RECORD}` looks once through what the AI apps did, and `{RECORD} {BRING} file.zip` brings in the chats of an export."
                ));
            }
        };
        if !config.assistant.enabled {
            return Err("The AI memory is turned off. Turn it on in the SpaceLink app: Settings, AI memory.".into());
        }
        if let Some(from) = from {
            return bring(&path, &config, &from, &|| false, &mut |_, _| ());
        }
        if !is_on(&config) {
            return Err("Recording is turned off. Turn it on in the SpaceLink app: Settings, Record AI work.".into());
        }
        let report = look(&path, &config, &|| false)?;
        let mut said = format!("{} questions written down.", report.turns);
        for note in &report.notes {
            said.push_str(&format!("\n{note}"));
        }
        for app in &report.not_understood {
            said.push_str(&format!("\nThe files of {app} could not be understood."));
        }
        Ok(said)
    })();
    Some(match done {
        Ok(text) => i32::from(writeln!(std::io::stdout(), "{text}").is_err()),
        Err(error) => {
            let _ = writeln!(std::io::stderr(), "SpaceLink: {error}");
            1
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_done_while_it_was_off_is_not_recorded() {
        let off = Recording { turned_on: 5, ..Recording::default() };
        let on =
            Recording { enabled: true, skip: vec![" Gaji ".into(), "".into()], ..Recording::default() }.checked(&off);
        assert!(on.turned_on > 1_700_000_000 && on.skip == ["Gaji"]);
        let same = Recording { enabled: true, turned_on: 0, from: From::Month, ..Recording::default() }.checked(&on);
        assert_eq!(same.turned_on, on.turned_on);
        assert_eq!(same.since().timestamp(), on.turned_on - MONTH);
        assert_eq!(Recording { from: From::All, ..same }.since().timestamp(), 0);
    }
}
