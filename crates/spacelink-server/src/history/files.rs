//! The folder a history is kept in, its texts, and the names of its entries.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use bytes::Bytes;
use flate2::Compression;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;

use super::{Entry, MAX_KEPT_BYTES};
use crate::common::rules::{is_hidden, is_skipped};
use crate::common::util::{random_hex, sha256_hex};

pub(super) const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// What such a file begins with: see [`temporary`].
pub(super) const TEMPORARY: &str = ".tmp-";
/// Nothing packed is shorter. What a power cut left of a text is written again
/// when that comes by.
const SHORTEST: u64 = 20;

/// `<vault>/.spacelink/history`, and the PC whose files are written there.
#[derive(Debug)]
pub(super) struct Folder {
    root: PathBuf,
    pub history: PathBuf,
    pub device: String,
    /// Whether it was there before.
    had: AtomicBool,
}

impl Folder {
    pub fn new(root: PathBuf, device: String) -> Folder {
        Folder { history: root.join(".spacelink").join("history"), root, device, had: AtomicBool::new(false) }
    }

    /// Makes what is missing of it, but never the folder of notes itself: that
    /// may be on a drive that has gone. Nothing is written through a link.
    pub fn ready(&self) -> io::Result<()> {
        let above = self.root.join(".spacelink");
        // Where a drive was unmounted an empty folder is left. A history begun
        // there would say that every note had been deleted.
        if self.had.load(Ordering::Relaxed)
            && fs::symlink_metadata(&above).is_err()
            && fs::read_dir(&self.root)?.next().is_none()
        {
            return Err(io::ErrorKind::NotFound.into());
        }
        own_folder(&above)?;
        own_folder(&self.history)?;
        own_folder(&self.history.join("texts"))?;
        // It holds the text of every note, and git would keep that for good.
        ignored_by_git(&self.history);
        self.had.store(true, Ordering::Relaxed);
        Ok(())
    }

    /// Whether there is one to read. Nothing is read through a link either.
    pub fn is_there(&self) -> bool {
        let is_folder = |folder: &Path| fs::symlink_metadata(folder).is_ok_and(|info| info.is_dir());
        is_folder(&self.root.join(".spacelink")) && is_folder(&self.history)
    }

    /// Whether a file can be made in it.
    pub fn probe(&self) -> io::Result<()> {
        self.ready()?;
        let file = temporary(&self.history);
        private(OpenOptions::new().write(true).create_new(true)).open(&file)?;
        fs::remove_file(&file)
    }

    pub fn known_file(&self, device: &str) -> PathBuf {
        self.history.join(format!("known.{device}.json"))
    }

    pub fn lock_file(&self) -> PathBuf {
        self.history.join(format!("watch.{}.lock", self.device))
    }

    /// Adds a line to the log of the month the entry is of. It goes out in one
    /// write, with a line break before it too, so that half a line of a process
    /// that was killed costs only itself.
    pub fn append(&self, entry: &Entry, sync: bool) -> io::Result<()> {
        let name = format!("{}.{}.ndjson", month_of(entry.time), self.device);
        let line = format!("\n{}\n", serde_json::to_string(entry)?);
        let mut file = private(OpenOptions::new().append(true).create(true)).open(self.history.join(name))?;
        file.write_all(line.as_bytes())?;
        if sync { file.sync_data() } else { Ok(()) }
    }

    /// Writes a file of the history in one piece.
    pub fn replace(&self, file: &Path, content: &[u8]) -> io::Result<()> {
        let temporary = temporary(&self.history);
        write_new(&temporary, content, true)
            .and_then(|()| fs::rename(&temporary, file))
            .inspect_err(|_| drop(fs::remove_file(&temporary)))
    }

    /// Where the text of this hash is kept. A log may have come from anywhere,
    /// so what stands there for a hash is not taken for the name of a file as it is.
    pub fn text_file(&self, hash: &str) -> Option<PathBuf> {
        is_hash(hash).then(|| self.history.join("texts").join(&hash[..2]).join(format!("{hash}.gz")))
    }

    pub fn has_text(&self, hash: &str) -> bool {
        self.text_file(hash).is_some_and(|file| fs::metadata(file).is_ok_and(|info| info.len() >= SHORTEST))
    }

    /// Keeps a text, and gives the room it took: none for one that is there
    /// already, which only gets a new date, so that the sweep leaves it alone.
    pub fn keep_text(&self, hash: &str, body: &[u8], now: i64, sync: bool) -> io::Result<u64> {
        let Some(file) = self.text_file(hash) else { return Err(io::ErrorKind::InvalidInput.into()) };
        if renew(&file, now) {
            return Ok(0);
        }
        let packed = pack(body)?;
        let folder = file.parent().unwrap_or(&self.history);
        let temporary = temporary(folder);
        let written = match write_new(&temporary, &packed, sync) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                own_folder(folder)?;
                write_new(&temporary, &packed, sync)
            }
            other => other,
        };
        written
            .and_then(|()| fs::rename(&temporary, &file))
            .inspect_err(|_| drop(fs::remove_file(&temporary)))
            .map(|()| packed.len() as u64)
    }

    /// The text of this hash, if it is kept and whole.
    pub fn text(&self, hash: &str) -> Option<Bytes> {
        let mut body = Vec::new();
        let file = File::open(self.text_file(hash)?).ok()?;
        // No further than a text may be long: a file from elsewhere could unpack to anything.
        GzDecoder::new(file).take(MAX_KEPT_BYTES + 1).read_to_end(&mut body).ok()?;
        (sha256_hex(&body) == hash).then(|| body.into())
    }

    /// Takes a text away, unless it was used again since `before`. Another
    /// process may be using it at this very moment. So it is moved aside first:
    /// whoever looks for it from then on writes it anew, and whoever found it
    /// before has given it a new date, which is seen here.
    pub fn drop_text(&self, file: &Path, before: i64) -> bool {
        let aside = temporary(file.parent().unwrap_or(&self.history));
        if modified(file).is_none_or(|at| at > before) {
            return false;
        }
        if fs::rename(file, &aside).is_err() {
            return false;
        }
        if modified(&aside).is_none_or(|at| at > before) {
            let _ = fs::rename(&aside, file);
            return false;
        }
        fs::remove_file(&aside).is_ok()
    }

    /// Takes a text away, unless `wanted` says at the last look that it is
    /// needed after all: whoever comes later finds it gone and writes it anew.
    pub fn drop_text_unless(&self, file: &Path, wanted: impl FnOnce() -> io::Result<bool>) -> io::Result<()> {
        let aside = temporary(file.parent().unwrap_or(&self.history));
        match fs::rename(file, &aside) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            moved => moved?,
        }
        match wanted() {
            Ok(false) => fs::remove_file(&aside),
            // Also when that cannot be told.
            Ok(true) => fs::rename(&aside, file),
            Err(error) => fs::rename(&aside, file).and(Err(error)),
        }
    }

    /// A file of the vault by its path in a log, `None` for one that is not in it.
    pub fn vault_file(&self, path: &str) -> Option<PathBuf> {
        if !is_vault_path(path) {
            return None;
        }
        let mut file = self.root.clone();
        for name in path.split('/') {
            file.push(name);
            if fs::symlink_metadata(&file).is_ok_and(|info| info.file_type().is_symlink()) {
                return None;
            }
        }
        Some(file)
    }

    /// What a file of the vault says now, if its hash is `hash`.
    pub fn present(&self, path: &str, hash: &str) -> Option<Bytes> {
        let file = self.vault_file(path)?;
        let info = fs::metadata(&file).ok()?;
        if !info.is_file() || info.len() > MAX_KEPT_BYTES {
            return None;
        }
        let body = fs::read(file).ok()?;
        (sha256_hex(&body) == hash).then(|| body.into())
    }
}

/// Whether a file of the vault can have this path, as a listing has it.
pub(super) fn is_vault_path(path: &str) -> bool {
    path.split('/').enumerate().all(|(index, name)| {
        let plain = Path::new(name).components().eq([std::path::Component::Normal(name.as_ref())]);
        plain && !is_hidden(name) && !is_skipped(name, index == 0)
    })
}

/// The name of a file that is not finished, or on its way out. The sweep of either
/// server takes away what a process that was killed left of them.
pub(super) fn temporary(folder: &Path) -> PathBuf {
    folder.join(format!("{TEMPORARY}{}", random_hex(8)))
}

/// A folder only its owner may open. One that is a link, or no folder, is refused.
pub(super) fn own_folder(folder: &Path) -> io::Result<()> {
    let missing = match fs::symlink_metadata(folder) {
        Ok(info) if info.is_dir() => return Ok(()),
        Ok(_) => return Err(io::ErrorKind::NotADirectory.into()),
        Err(error) => error,
    };
    if missing.kind() != io::ErrorKind::NotFound {
        return Err(missing);
    }
    #[allow(unused_mut)]
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    match builder.create(folder) {
        // Another process was faster.
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            if fs::symlink_metadata(folder)?.is_dir() {
                Ok(())
            } else {
                Err(io::ErrorKind::NotADirectory.into())
            }
        }
        made => made,
    }
}

pub(super) fn ignored_by_git(folder: &Path) {
    let ignore = folder.join(".gitignore");
    if fs::symlink_metadata(&ignore).is_err()
        && let Ok(mut file) = private(OpenOptions::new().write(true).create_new(true)).open(&ignore)
    {
        let _ = file.write_all(b"*\n");
    }
}

/// Opens a file for nobody but its owner, where it is made.
pub(super) fn private(options: &mut OpenOptions) -> &mut OpenOptions {
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(options, 0o600);
    options
}

pub(super) fn write_new(file: &Path, content: &[u8], sync: bool) -> io::Result<()> {
    let mut file = private(OpenOptions::new().write(true).create_new(true)).open(file)?;
    file.write_all(content)?;
    if sync { file.sync_all() } else { Ok(()) }
}

/// Gives a text that is there the date of now. False when it is not there, or no
/// longer, or is what a power cut left of one.
fn renew(file: &Path, now: i64) -> bool {
    let touch = || -> io::Result<bool> {
        let open = OpenOptions::new().write(true).open(file)?;
        if open.metadata()?.len() < SHORTEST {
            return Ok(false);
        }
        open.set_modified(at(now))?;
        // It may have been moved aside in between: see `drop_text`.
        Ok(fs::metadata(file).is_ok())
    };
    touch().unwrap_or(false)
}

fn pack(body: &[u8]) -> io::Result<Vec<u8>> {
    // The better level costs a big picture a quarter of a second, and wins nothing on it.
    let level = if body.len() > 1024 * 1024 { Compression::fast() } else { Compression::default() };
    let mut encoder = GzEncoder::new(Vec::with_capacity(body.len() / 2 + 64), level);
    encoder.write_all(body)?;
    encoder.finish()
}

pub(super) fn is_hash(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub(super) fn at(ms: i64) -> SystemTime {
    UNIX_EPOCH + Duration::from_millis(ms.max(0) as u64)
}

/// When a file was last written, in milliseconds.
pub(super) fn modified(file: &Path) -> Option<i64> {
    let at = fs::symlink_metadata(file).ok()?.modified().ok()?;
    Some(at.duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis() as i64))
}

/* ------------------------------------------------------------------ *
 * Names by time
 * ------------------------------------------------------------------ */

/// The ids of this process: milliseconds in base 36, and eight random digits.
/// Each is higher than the one before, also when the clock was set back.
#[derive(Debug, Default)]
pub(super) struct Ids {
    last: (i64, u32),
}

impl Ids {
    /// Every id from now on is higher than this one, which another PC made.
    pub fn follow(&mut self, id: &str) {
        let suffix = id.split_once('-').and_then(|(_, suffix)| u32::from_str_radix(suffix, 16).ok());
        if let (Some(time), Some(suffix)) = (time_of(id), suffix) {
            self.last = self.last.max((time, suffix));
        }
    }

    pub fn next(&mut self, now: i64) -> (String, i64) {
        let random = |bytes: usize| u32::from_str_radix(&random_hex(bytes), 16).unwrap_or(0);
        let (last, suffix) = self.last;
        self.last = if now > last {
            (now, random(4))
        } else {
            match suffix.checked_add(1 + random(2)) {
                Some(suffix) => (last, suffix),
                None => (last + 1, random(4)),
            }
        };
        let (time, suffix) = self.last;
        (format!("{}-{suffix:08x}", base36(time)), time)
    }
}

fn base36(mut ms: i64) -> String {
    let mut digits = [b'0'; 9];
    for digit in digits.iter_mut().rev() {
        *digit = b"0123456789abcdefghijklmnopqrstuvwxyz"[(ms % 36).unsigned_abs() as usize];
        ms /= 36;
    }
    digits.iter().map(|&digit| digit as char).collect()
}

/// The time an id was made at, or `None` for what is no id.
pub(super) fn time_of(id: &str) -> Option<i64> {
    let (time, suffix) = id.split_once('-')?;
    let digits = |text: &str, length: usize, last: u8| {
        text.len() == length && text.bytes().all(|b| b.is_ascii_digit() || (b'a'..=last).contains(&b))
    };
    if !digits(time, 9, b'z') || !digits(suffix, 8, b'f') {
        return None;
    }
    i64::from_str_radix(time, 36).ok()
}

/// The UTC month of a time, as the logs are named: `2026-12`.
pub(super) fn month_of(ms: i64) -> String {
    let (year, month) = civil(ms.div_euclid(DAY_MS));
    format!("{year:04}-{month:02}")
}

/// When a month of that form began, and when the next did.
pub(super) fn span_of(month: &str) -> Option<(i64, i64)> {
    let (year, number) = month.split_once('-')?;
    if year.len() != 4 || number.len() != 2 || !month.bytes().all(|b| b.is_ascii_digit() || b == b'-') {
        return None;
    }
    let (year, number): (i64, i64) = (year.parse().ok()?, number.parse().ok()?);
    if !(1..=12).contains(&number) {
        return None;
    }
    let next = if number == 12 { (year + 1, 1) } else { (year, number + 1) };
    Some((first_day(year, number) * DAY_MS, first_day(next.0, next.1) * DAY_MS))
}

/// The year and month a day since 1970 falls in, counted in eras of 400 years
/// that begin with a March, so that the leap day comes last in a year.
fn civil(days: i64) -> (i64, i64) {
    let days = days + 719_468;
    let era = days.div_euclid(146_097);
    let day = days.rem_euclid(146_097);
    let year = (day - day / 1460 + day / 36_524 - day / 146_096) / 365;
    let march = (5 * (day - (365 * year + year / 4 - year / 100)) + 2) / 153;
    let month = if march < 10 { march + 3 } else { march - 9 };
    (year + era * 400 + i64::from(month <= 2), month)
}

/// The day since 1970 a month begins with.
fn first_day(year: i64, month: i64) -> i64 {
    let year = year - i64::from(month <= 2);
    let march = (month + 9) % 12;
    let of_era = year.rem_euclid(400);
    year.div_euclid(400) * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + (153 * march + 2) / 5 - 719_468
}
