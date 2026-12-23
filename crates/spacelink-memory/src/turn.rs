//! One at a time. Two servers on the same folder, the app's and an
//! assistant's own, each keep only their own writes in order, so there may
//! never be two that write. Who changes a note, or starts or stops the app's
//! server, holds the lock file meanwhile.

use std::fs::{self, File, TryLockError};
use std::io;
use std::path::Path;
use std::time::{Duration, Instant};

/// Waits for the others, at most `patience`: `None` when that was not enough.
/// The turn ends when the file is dropped, and with the program that holds it.
pub fn take(lock: &Path, patience: Duration) -> io::Result<Option<File>> {
    take_unless(lock, patience, &|| false)
}

/// [`take`], given up as soon as `stopped`.
pub fn take_unless(lock: &Path, patience: Duration, stopped: &dyn Fn() -> bool) -> io::Result<Option<File>> {
    if let Some(folder) = lock.parent() {
        fs::create_dir_all(folder)?;
    }
    let file = File::options().create(true).truncate(false).write(true).open(lock)?;
    let until = Instant::now() + patience;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(Some(file)),
            Err(TryLockError::Error(error)) => return Err(error),
            Err(TryLockError::WouldBlock) if Instant::now() >= until || stopped() => return Ok(None),
            Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(5)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_turn_is_waited_for_and_not_for_ever() {
        let folder = tempfile::tempdir().unwrap();
        let lock = folder.path().join("new/turn.lock");
        let first = take(&lock, Duration::ZERO).unwrap().expect("free");
        assert!(take(&lock, Duration::from_millis(30)).unwrap().is_none());
        std::thread::scope(|scope| {
            let next = scope.spawn(|| take(&lock, Duration::from_secs(20)).unwrap().is_some());
            drop(first);
            assert!(next.join().unwrap());
        });
    }
}
