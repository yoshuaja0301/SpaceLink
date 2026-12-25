//! Closing a window of the web app without losing what was typed in it last.
//!
//! The web app saves a moment after the last key. A browser tells a page that is
//! closed (`beforeunload`), and the web app then begins to save and asks for a
//! moment. A window of ours goes without a word to its page, so we say it.

use std::future::Future;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Manager as _, WebviewWindow};
use tauri_plugin_dialog::{DialogExt as _, MessageDialogButtons, MessageDialogResult};
use tokio::time::{Instant, sleep, timeout_at};

/// The longest a window waits for its page to have saved.
const PATIENCE: Duration = Duration::from_secs(3);
/// When the page is asked again, from the time before on; then always as at the end.
const AGAIN: [u64; 4] = [40, 100, 300, 800];
/// How long a page's word that it can go holds: somebody may type on in it.
const FRESH: Duration = Duration::from_millis(100);

/// `false` when something would be lost: exactly what a browser tells a page, and
/// how a page answers it. No other page than ours listens, and that may go.
const TELL: &str = "dispatchEvent(new Event('beforeunload', { cancelable: true }))";

/// Whether the page in `window` can go now. It begins to save when it cannot.
async fn may_go(window: WebviewWindow, end: Instant) -> bool {
    let (answer, answered) = tokio::sync::oneshot::channel();
    let answer = Mutex::new(Some(answer));
    let told = window.eval_with_callback(TELL, move |said| {
        if let Some(answer) = answer.lock().unwrap().take() {
            let _ = answer.send(said.trim() != "false");
        }
    });
    if told.is_err() {
        return true;
    }
    match timeout_at(end, answered).await {
        Ok(Ok(may_go)) => may_go,
        // One that says nothing is busy, maybe with a save, unless it was closed
        // meanwhile. Tauri gives no error for telling something to such a window.
        _ => window.get_webview_window(window.label()).is_none(),
    }
}

/// Waits until everything in `windows` is saved, but not for ever. Gives back
/// those of which something would be lost.
pub async fn unsaved(windows: Vec<WebviewWindow>) -> Vec<WebviewWindow> {
    all_may_go(windows, Instant::now() + PATIENCE, may_go).await
}

/// Asks all of `pages` until they may go together, at most until `end`. One that
/// was ready long before the last one is asked again. Gives back those that may not.
async fn all_may_go<T, A>(pages: Vec<T>, end: Instant, may_go: fn(T, Instant) -> A) -> Vec<T>
where
    T: Clone + Send + 'static,
    A: Future<Output = bool> + Send + 'static,
{
    let is_fresh = |ready: Option<Instant>| ready.is_some_and(|at| at.elapsed() < FRESH);
    let mut pages: Vec<(T, Option<Instant>)> = pages.into_iter().map(|page| (page, None)).collect();
    while !pages.iter().all(|(_, ready)| is_fresh(*ready)) {
        let asked = pages.into_iter().map(|(page, ready)| {
            tokio::spawn(async move {
                if is_fresh(ready) {
                    return (page, ready);
                }
                for nth in 0.. {
                    if may_go(page.clone(), end).await {
                        return (page, Some(Instant::now()));
                    }
                    let pause = Duration::from_millis(AGAIN[nth.min(AGAIN.len() - 1)]);
                    if Instant::now() + pause >= end {
                        break;
                    }
                    sleep(pause).await;
                }
                (page, None)
            })
        });
        let mut answers = Vec::new();
        for page in asked.collect::<Vec<_>>() {
            answers.extend(page.await.ok());
        }
        if answers.iter().any(|(_, ready)| ready.is_none()) {
            return answers.into_iter().filter(|(_, ready)| ready.is_none()).map(|(page, _)| page).collect();
        }
        pages = answers;
    }
    Vec::new()
}

/// Runs `go` once everything in `windows` is saved. What cannot be saved is shown,
/// and the person at the PC decides. `now` says what they are about to do, as in "quit".
pub fn after_saving(
    app: &AppHandle,
    windows: impl Fn(&AppHandle) -> Vec<WebviewWindow> + Send + 'static,
    now: &'static str,
    go: impl FnOnce(&AppHandle) + Send + 'static,
) {
    /// One question at a time: somebody may press the button again and again.
    static ASKING: AtomicBool = AtomicBool::new(false);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let left = unsaved(windows(&app)).await;
        let Some(window) = left.first() else { return go(&app) };
        if ASKING.swap(true, Ordering::SeqCst) {
            return;
        }
        for window in &left {
            let _ = window.unminimize();
            let _ = window.show();
        }
        let _ = window.set_focus();
        let anyway = format!("{}{} anyway", now[..1].to_uppercase(), &now[1..]);
        // The question may come while somebody types. Enter presses the first
        // button, so that one loses nothing. Escape and the cross are the last one.
        let buttons =
            MessageDialogButtons::YesNoCancelCustom("Try again".into(), anyway.clone(), "Keep it open".into());
        app.clone()
            .dialog()
            .message(format!(
                "SpaceLink could not save everything yet. If you {now} now, what you changed last may be lost."
            ))
            .title("SpaceLink")
            .parent(window)
            .buttons(buttons)
            .show_with_result(move |pressed| {
                ASKING.store(false, Ordering::SeqCst);
                match pressed {
                    MessageDialogResult::Custom(button) if button == anyway => go(&app),
                    MessageDialogResult::Custom(button) if button == "Try again" => {
                        after_saving(&app, windows, now, go);
                    }
                    _ => {}
                }
            });
    });
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::AtomicUsize;

    use super::*;

    /// A page that gives these answers, one after another, the first after `slow`.
    struct Page {
        slow: Duration,
        says: &'static [bool],
        asked: AtomicUsize,
    }

    fn page(slow: u64, says: &'static [bool]) -> Arc<Page> {
        Arc::new(Page { slow: Duration::from_millis(slow), says, asked: AtomicUsize::new(0) })
    }

    async fn ask(page: Arc<Page>, end: Instant) -> bool {
        let nth = page.asked.fetch_add(1, Ordering::SeqCst);
        if nth == 0 && timeout_at(end, sleep(page.slow)).await.is_err() {
            return false;
        }
        page.says[nth.min(page.says.len() - 1)]
    }

    #[tokio::test]
    async fn a_page_that_was_ready_is_asked_again_when_another_one_took_long() {
        // Typed in after its first answer, and saved after the second.
        let (typed_in, slow) = (page(0, &[true, false, true]), page(400, &[true]));
        let end = Instant::now() + Duration::from_secs(20);
        assert!(all_may_go(vec![typed_in.clone(), slow], end, ask).await.is_empty());
        assert!(typed_in.asked.load(Ordering::SeqCst) >= 3);
    }

    #[tokio::test]
    async fn only_the_pages_that_may_not_go_are_given_back() {
        let (ready, refuses, silent) = (page(0, &[true]), page(0, &[false]), page(60_000, &[true]));
        let end = Instant::now() + Duration::from_millis(500);
        let left = all_may_go(vec![ready, refuses.clone(), silent.clone()], end, ask).await;
        assert_eq!(left.len(), 2);
        assert!(Arc::ptr_eq(&left[0], &refuses) && Arc::ptr_eq(&left[1], &silent));
    }
}
