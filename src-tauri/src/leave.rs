//! Closing a window of the web app without losing what was typed in it last.
//!
//! The web app saves a moment after the last key. A browser tells a page that is
//! closed (`beforeunload`), and the web app then begins to save and asks for a
//! moment. A window of ours goes without a word to its page, so we say it.

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_dialog::{DialogExt as _, MessageDialogButtons};
use tokio::time::{Instant, sleep, timeout_at};

/// The longest a window waits for its page to have saved.
const PATIENCE: Duration = Duration::from_secs(3);
/// When the page is asked again, from the time before on; then always as at the end.
const AGAIN: [u64; 4] = [40, 100, 300, 800];

/// `false` when something would be lost: exactly what a browser tells a page, and
/// how a page answers it. No other page than ours listens, and that may go.
const TELL: &str = "dispatchEvent(new Event('beforeunload', { cancelable: true }))";

/// Whether the page in `window` can go now. It begins to save when it cannot.
async fn may_go(window: &WebviewWindow, end: Instant) -> bool {
    let (answer, answered) = tokio::sync::oneshot::channel();
    let answer = Mutex::new(Some(answer));
    let told = window.eval_with_callback(TELL, move |said| {
        if let Some(answer) = answer.lock().unwrap().take() {
            let _ = answer.send(said.trim() != "false");
        }
    });
    // One that cannot be told is gone. One that says nothing is busy, maybe with a save.
    told.is_err() || matches!(timeout_at(end, answered).await, Ok(Ok(true)))
}

/// Waits until everything in `windows` is saved, but not for ever. Gives back
/// those of which something would be lost.
pub async fn unsaved(windows: Vec<WebviewWindow>) -> Vec<WebviewWindow> {
    let end = Instant::now() + PATIENCE;
    let asked = windows.into_iter().map(|window| {
        tauri::async_runtime::spawn(async move {
            for nth in 0.. {
                if may_go(&window, end).await {
                    return None;
                }
                let pause = Duration::from_millis(AGAIN[nth.min(AGAIN.len() - 1)]);
                if Instant::now() + pause >= end {
                    break;
                }
                sleep(pause).await;
            }
            Some(window)
        })
    });
    let mut left = Vec::new();
    for window in asked.collect::<Vec<_>>() {
        left.extend(window.await.ok().flatten());
    }
    left
}

/// Runs `go` once everything in `windows` is saved. What cannot be saved is shown,
/// and the person at the PC decides. `now` says what they are about to do, as in "quit".
pub fn after_saving(
    app: &AppHandle,
    windows: Vec<WebviewWindow>,
    now: &'static str,
    go: impl FnOnce(&AppHandle) + Send + 'static,
) {
    /// One question at a time: somebody may press the button again and again.
    static ASKING: AtomicBool = AtomicBool::new(false);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let left = unsaved(windows).await;
        let Some(window) = left.first() else { return go(&app) };
        if ASKING.swap(true, Ordering::SeqCst) {
            return;
        }
        for window in &left {
            let _ = window.unminimize();
            let _ = window.show();
        }
        let _ = window.set_focus();
        let capital = format!("{}{}", now[..1].to_uppercase(), &now[1..]);
        app.clone()
            .dialog()
            .message(format!(
                "SpaceLink could not save everything yet. If you {now} now, what you changed last may be lost."
            ))
            .title("SpaceLink")
            .parent(window)
            .buttons(MessageDialogButtons::OkCancelCustom(format!("{capital} anyway"), "Keep it open".into()))
            .show(move |is_sure| {
                ASKING.store(false, Ordering::SeqCst);
                if is_sure {
                    go(&app);
                }
            });
    });
}
