//! The Tauri glue: windows, menus, tray, plugins and the settings window's
//! commands. Everything that can be tested without a window lives in
//! [`crate::config`], [`crate::host`], [`crate::links`], [`crate::net`] and [`crate::rules`];
//! this file only wires them to Tauri.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use spacelink_server::StartError;
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::webview::{
    DownloadEvent, NewWindowResponse, PageLoadEvent, PageLoadPayload, PermissionKind, PermissionResponse,
};
use tauri::{AppHandle, Manager, RunEvent, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_dialog::DialogExt as _;
use tauri_plugin_opener::OpenerExt as _;
use url::Url;

use crate::assistant::{self, Assistant, AssistantView};
use crate::config::{self, Config, History, Role};
use crate::host::{AiApp, Host, HostOptions, ShareError};
use crate::import::{Importing, Step};
use crate::leave;
use crate::links;
use crate::net::{self, ShareAddress};
use crate::recorder::{self, Recorders, Recording};
use crate::rules::{self, MadeKey, May, RulesView};

/// The window that shows the web app, from the loopback server.
const MAIN: &str = "main";
/// The others that show it, for one file each ("Open in new window"): `file-1`, `file-2`…
const FILE_WINDOWS: &str = "file-";
/// The bundled settings page (src-tauri/ui), the only window with IPC, but for `may_print`.
const SETTINGS: &str = "settings";
/// Given by the login item: start in the tray, without a window, when sharing or recording.
const HIDDEN_ARG: &str = "--hidden";
/// Open the settings window (also forwarded from a second launch).
const SETTINGS_ARG: &str = "--settings";
/// The longest quitting waits for the server to stop.
const EXIT_GRACE: Duration = Duration::from_secs(5);
/// The longest the server waits for an AI app that is saving ([`turn`]).
const TURN: Duration = Duration::from_secs(10);

/// What the app holds while it runs.
struct AppState {
    config_path: PathBuf,
    dist_dir: PathBuf,
    config: Mutex<Config>,
    /// `None` before a folder is chosen, or when the server could not start.
    host: tokio::sync::Mutex<Option<Host>>,
    /// The loopback port, read by the main window's navigation policy.
    port: Arc<AtomicU16>,
    /// Whether the share listener is on right now.
    sharing: AtomicBool,
    /// Whether a tray icon was made (GNOME may still not show it).
    tray: AtomicBool,
    /// Why sharing is not on although it was asked for.
    share_error: Mutex<Option<String>>,
    /// Why the server is not running.
    server_error: Mutex<Option<String>>,
    /// Something to tell the reader once (a broken settings file).
    notice: Mutex<Option<String>>,
    /// What writes down the work of AI apps.
    recording: Arc<Recorders>,
    /// The notes of another app, on their way in.
    importing: Arc<Importing>,
}

impl AppState {
    fn new(config_path: PathBuf, dist_dir: PathBuf, config: Config, notice: Option<String>) -> Self {
        AppState {
            config_path,
            dist_dir,
            config: Mutex::new(config),
            host: tokio::sync::Mutex::new(None),
            port: Arc::new(AtomicU16::new(0)),
            sharing: AtomicBool::new(false),
            tray: AtomicBool::new(false),
            share_error: Mutex::new(None),
            server_error: Mutex::new(None),
            notice: Mutex::new(notice),
            importing: Arc::default(),
            recording: Arc::default(),
        }
    }

    fn config(&self) -> Config {
        self.config.lock().unwrap().clone()
    }

    /// Changes the settings and writes them to disk. Returns the settings as
    /// they were before the change, so a caller can put a value back.
    fn update(&self, change: impl FnOnce(&mut Config)) -> Result<Config, String> {
        let mut config = self.config.lock().unwrap();
        let mut next = config.clone();
        change(&mut next);
        config::save(&self.config_path, &next).map_err(|error| {
            format!("SpaceLink could not save its settings in {} ({error}).", self.config_path.display())
        })?;
        Ok(std::mem::replace(&mut *config, next))
    }

    /// What the server is started with, for the notes in `vault`.
    fn host_options(&self, config: &Config, vault: PathBuf) -> HostOptions {
        HostOptions {
            vault,
            token: config.token.clone(),
            dist_dir: self.dist_dir.clone(),
            port: config.port,
            keys_file: Some(config::keys_file(&self.config_path)),
            models_file: Some(self.config_path.with_file_name("models.json")),
            hidden_from_ais: config.assistant.hidden.clone(),
            history: config.history.options(),
        }
    }

    fn set_share_error(&self, error: Option<String>) {
        *self.share_error.lock().unwrap() = error;
    }
}

/// The `spacelink://` links on their way to the web app, the oldest first, as the
/// fragments that [`links::app_fragment`] made of them. Before a folder is chosen
/// they wait for long, and each may hold somebody's text.
#[derive(Default)]
struct Pending(Mutex<Waiting>);

#[derive(Default)]
struct Waiting {
    fragments: Vec<String>,
    /// Whether the web app is there to hear it.
    loaded: bool,
}

/// A page can open as many as it likes. The web app asks about two of them, and
/// says that it left out the others.
const MOST_LINKS: usize = 10;

impl Pending {
    fn keep(&self, fragment: String) {
        let mut waiting = self.0.lock().unwrap();
        if waiting.fragments.len() < MOST_LINKS {
            waiting.fragments.push(fragment);
        }
    }

    fn set_loaded(&self, loaded: bool) {
        self.0.lock().unwrap().loaded = loaded;
    }

    /// The links, once, and only when there is a page to hear them.
    fn take(&self) -> Vec<String> {
        let mut waiting = self.0.lock().unwrap();
        if waiting.loaded { std::mem::take(&mut waiting.fragments) } else { Vec::new() }
    }
}

/// Starts the app. Never returns.
pub fn run() {
    let app = tauri::Builder::default()
        // Before `setup`: macOS may bring the link the app was started with earlier.
        .manage(Pending::default())
        // First, so a second launch is caught before anything binds a port or
        // watches the folder (docs/rust-port/tauri.md §6.1).
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| second_launch(app, &argv)))
        .plugin(tauri_plugin_autostart::Builder::new().args([HIDDEN_ARG]).build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            get_state,
            choose_folder,
            finish_setup,
            set_folder,
            set_role,
            set_share,
            set_start_at_login,
            set_assistant,
            seen_apps,
            set_app_rules,
            add_key,
            set_key_rules,
            remove_key,
            set_history_limits,
            new_token,
            open_main,
            choose_import,
            import_step,
            start_import,
            stop_import,
            open_import_report,
            set_recorder,
            recorder_state,
            bring_chats,
        ])
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main_or_settings(app),
            "settings" => open_settings(app),
            "quit" => quit(app),
            _ => {}
        })
        .setup(|app| {
            setup(app.handle())?;
            Ok(())
        })
        .build(context())
        .expect("SpaceLink could not start");

    app.run(|app, event| match event {
        RunEvent::Exit => shutdown(app),
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { has_visible_windows: false, .. } => show_main_or_settings(app),
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            let links: Vec<String> = urls.into_iter().map(String::from).collect();
            for link in &links {
                if let Some(link) = links::link_in(std::slice::from_ref(link)) {
                    open_link(app, link);
                }
            }
        }
        _ => {}
    });
}

fn context() -> tauri::Context {
    tauri::generate_context!()
}

fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    // Before any web view exists: it writes the window's address (with the
    // token) and the web app's storage into these with the default umask.
    // Tauri gives the web view app_local_data_dir on Linux and Windows.
    let path = app.path();
    for folder in [path.app_local_data_dir(), path.app_data_dir(), path.app_cache_dir(), path.app_config_dir()]
        .into_iter()
        .flatten()
    {
        if let Err(error) = config::make_private_folder(&folder) {
            eprintln!("SpaceLink: could not make {} private ({error}).", folder.display());
        }
    }
    let config_path = app.path().app_config_dir()?.join(config::FILE_NAME);
    let loaded = config::load(&config_path);
    if let Some(notice) = &loaded.notice {
        eprintln!("SpaceLink: {notice}");
    }
    let dist_dir = app.path().resource_dir()?.join("dist");
    app.manage(AppState::new(config_path, dist_dir, loaded.config, loaded.notice));
    let state = app.state::<AppState>();

    #[cfg(target_os = "macos")]
    app.set_menu(app_menu(app)?)?;
    match build_tray(app) {
        Ok(()) => state.tray.store(true, Ordering::SeqCst),
        Err(error) => eprintln!("SpaceLink: no tray icon ({error})."),
    }

    quit_on_signal(app);
    let settings = app.clone();
    state.recording.start(state.config_path.clone(), move || settings.state::<AppState>().config());

    let args: Vec<String> = std::env::args().collect();
    let link = links::link_in(&args);
    let hidden = link.is_none() && args.iter().any(|arg| arg == HIDDEN_ARG);
    let wants_settings = link.is_none() && args.iter().any(|arg| arg == SETTINGS_ARG);
    if let Some(fragment) = link.and_then(links::app_fragment) {
        // The window that is made below gets it once its page is there. Without
        // a folder it waits for one, and is gone when the app is closed.
        app.state::<Pending>().keep(fragment);
    }

    if state.config().vault.is_none() {
        // First run: the settings window is the welcome screen.
        open_settings(app);
        return Ok(());
    }
    tauri::async_runtime::block_on(start_host(app));
    let running = state.server_error.lock().unwrap().is_none();
    if running {
        let in_tray = hidden && stays(&state);
        show_main(app, !in_tray);
    }
    if wants_settings || !running || state.notice.lock().unwrap().is_some() {
        open_settings(app);
    }
    Ok(())
}

/// Starts the server for the saved folder, saves the port if it had to
/// change, and shares if sharing is on. Failures are kept for the settings
/// window to show.
async fn start_host(app: &AppHandle) {
    let state = app.state::<AppState>();
    let _turn = turn(&state, TURN).await;
    let config = state.config();
    let Some(vault) = config.vault.clone() else { return };
    let mut slot = state.host.lock().await;
    if let Some(mut old) = slot.take() {
        old.shutdown().await;
    }
    state.sharing.store(false, Ordering::SeqCst);
    let mut host = match Host::start(state.host_options(&config, vault)).await {
        Ok(host) => host,
        Err(error) => {
            *state.server_error.lock().unwrap() = Some(start_failure(&error));
            return;
        }
    };
    *state.server_error.lock().unwrap() = None;
    adopt_port(&state, host.port());
    if config.role == Role::Host && config.share.enabled {
        let _ = apply_share(&state, &mut host, config.share.port).await;
    }
    *slot = Some(host);
}

/// Waits for AI apps to finish the change they are making. While the app is
/// closed they save through servers of their own, and a server that starts,
/// stops or moves in the middle of that would be a second one writing. Has to
/// be taken before anything a call of theirs reads (the port, the folder, the
/// token) is saved. One that does not finish is not waited for forever.
async fn turn(state: &AppState, patience: Duration) -> Option<std::fs::File> {
    let lock = assistant::lock(&state.config_path);
    let taken = tokio::task::spawn_blocking(move || spacelink_memory::turn::take(&lock, patience)).await;
    taken.ok().and_then(Result::ok).flatten()
}

/// What the settings window says when the server could not start: a port
/// that could not be opened (the error has a system error kind) is not a
/// problem with the notes folder.
fn start_failure(error: &StartError) -> String {
    if error.kind.is_some() {
        format!(
            "SpaceLink could not start its server on this PC: {}. Another program may be using the port; \
             restart your PC, then open SpaceLink again.",
            error.message
        )
    } else {
        format!(
            "SpaceLink could not open your notes folder: {}. Choose another folder, or check that this one can be written.",
            error.message
        )
    }
}

/// Makes `port` the loopback port: the one the main window's address and its
/// navigation policy use, and the one saved for the next launch. Returns
/// whether it changed. The server may have had to move off the saved port
/// (it was taken), at launch or in a restart.
fn adopt_port(state: &AppState, port: u16) -> bool {
    let moved = state.port.swap(port, Ordering::SeqCst) != port;
    if port != state.config().port
        && let Err(error) = state.update(|c| c.port = port)
    {
        eprintln!("SpaceLink: {error}");
    }
    moved
}

/// What [`Host::restart`] gives back.
type Restarted = Result<Option<Result<SocketAddr, ShareError>>, StartError>;

/// Restarts the running server with `token` and `vault` (see
/// [`Host::restart`]), then adopts the port it ended up on: the new server,
/// or the old one brought back after a failure, can land on another port if
/// the old one was taken in between. Returns the restart's result and whether
/// the port moved; `None` when no server runs.
async fn restart_host(state: &AppState, token: String, vault: PathBuf) -> Option<(Restarted, bool)> {
    let mut slot = state.host.lock().await;
    let host = slot.as_mut()?;
    let restarted = host.restart(token, vault).await;
    let moved = adopt_port(state, host.port());
    Some((restarted, moved))
}

/// Shares on `port`, keeping the error for the settings window. A port that
/// cannot be used leaves sharing as it was (see [`Host::share`]).
async fn apply_share(state: &AppState, host: &mut Host, port: u16) -> Result<(), String> {
    let shared = host.share(port).await.map(|_| ()).map_err(|error| error.to_string());
    state.sharing.store(host.share_addr().is_some(), Ordering::SeqCst);
    state.set_share_error(shared.as_ref().err().cloned());
    shared
}

/// SIGTERM (a logout, `kill`) and SIGINT (Ctrl+C in a terminal) quit the way
/// the Quit menu item does, so the server is stopped cleanly. Windows sends
/// no such signals to a windowed app; it closes the windows instead.
fn quit_on_signal(app: &AppHandle) {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let (Ok(mut term), Ok(mut interrupt)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt()))
            else {
                return;
            };
            tokio::select! {
                _ = term.recv() => {}
                _ = interrupt.recv() => {}
            }
            // Nobody may be there to answer a question.
            let _ = leave::unsaved(app_windows(&app)).await;
            app.exit(0);
        });
    }
    #[cfg(not(unix))]
    let _ = app;
}

/// Quits, once everything in the windows is saved.
fn quit(app: &AppHandle) {
    leave::after_saving(app, app_windows, "quit", |app| app.exit(0));
}

/// Quitting: stop sharing, then the server, within a bound.
fn shutdown(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else { return };
    state.importing.stop();
    state.recording.stop();
    tauri::async_runtime::block_on(async {
        let _turn = turn(&state, EXIT_GRACE / 2).await;
        let _ = tokio::time::timeout(EXIT_GRACE, async {
            if let Some(host) = state.host.lock().await.as_mut() {
                host.shutdown().await;
            }
        })
        .await;
    });
}

fn second_launch(app: &AppHandle, argv: &[String]) {
    if let Some(link) = links::link_in(argv) {
        open_link(app, link);
    } else if argv.iter().any(|arg| arg == SETTINGS_ARG) {
        open_settings(app);
    } else {
        show_main_or_settings(app);
    }
}

/// Follows a `spacelink://` link, or only comes forward for one that cannot be
/// read. What it says goes in no log: it may be somebody's text.
fn open_link(app: &AppHandle, link: &str) {
    if let Some(fragment) = links::app_fragment(link) {
        app.state::<Pending>().keep(fragment);
    }
    if app.try_state::<AppState>().is_some() {
        show_main_or_settings(app);
        hand_over(app);
    }
}

/// Gives the waiting links to the web app, if it is there.
fn hand_over(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN) else { return };
    for fragment in app.state::<Pending>().take() {
        let _ = window.eval(links::hand_over_script(&fragment));
    }
}

// --- Windows -----------------------------------------------------------------

fn main_url(state: &AppState) -> Option<Url> {
    let config = state.config();
    let port = state.port.load(Ordering::SeqCst);
    if port == 0 {
        return None;
    }
    Url::parse(&links::main_url(config.role, port, &config.token)).ok()
}

/// Shows the main window, making it if needed. `visible: false` makes it in
/// the tray (loaded, not shown).
fn show_main(app: &AppHandle, visible: bool) {
    let state = app.state::<AppState>();
    let Some(url) = main_url(&state) else { return };
    if let Some(window) = app.get_webview_window(MAIN) {
        if visible {
            reveal(&window);
        }
        return;
    }
    match build_main(app, url, visible) {
        Ok(window) => {
            if visible {
                reveal(&window);
            }
        }
        Err(error) => eprintln!("SpaceLink: the window could not be opened ({error})."),
    }
}

fn show_main_or_settings(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.port.load(Ordering::SeqCst) == 0 {
        open_settings(app);
    } else {
        show_main(app, true);
    }
}

/// Loads the web app's address again in its windows (after a new token, folder
/// or role), so that it starts over with it.
fn reload_main(app: &AppHandle) {
    let Some(target) = main_url(&app.state::<AppState>()) else { return };
    if app.get_webview_window(MAIN).is_none() {
        show_main(app, true);
    } else {
        // A link that comes now is for the page that comes, not for the one that goes.
        app.state::<Pending>().set_loaded(false);
    }
    for window in app_windows(app) {
        load_again(app, &window, target.clone());
    }
}

fn load_again(app: &AppHandle, window: &WebviewWindow, target: Url) {
    let same = window.url().map(|current| links::same_document(&current, &target)).unwrap_or(false);
    if same {
        // Only the part after `#` differs: the browser would just scroll.
        let target = serde_json::to_string(target.as_str()).unwrap_or_default();
        let _ = window.eval(format!("location.replace({target}); location.reload();"));
    } else {
        allow_printing(app, &target);
        let _ = window.navigate(target);
    }
}

/// The windows that show the web app: the main one and those for one file.
fn app_windows(app: &AppHandle) -> Vec<WebviewWindow> {
    app.webview_windows().into_values().filter(|window| is_app_window(window.label())).collect()
}

fn is_app_window(label: &str) -> bool {
    label == MAIN || label.starts_with(FILE_WINDOWS)
}

fn reveal<R: Runtime>(window: &WebviewWindow<R>) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

/// Lets the web app print on macOS, where Tauri puts a call to itself in the place
/// of `window.print()` (tauri/src/webview/scripts/print.js): the web view there has
/// no printing of its own. That one command and no other, only for the windows
/// of the web app and only while they show this app's own address. Elsewhere it needs nothing.
#[cfg(any(target_os = "macos", test))]
fn may_print(port: u16) -> tauri::ipc::CapabilityBuilder {
    tauri::ipc::CapabilityBuilder::new(format!("print-{port}"))
        .local(false)
        .remote(format!("http://127.0.0.1:{port}"))
        .window(MAIN)
        .window(format!("{FILE_WINDOWS}*"))
        .permission("core:webview:allow-print")
}

/// Has to be done again when the port moved.
fn allow_printing(app: &AppHandle, url: &Url) {
    #[cfg(target_os = "macos")]
    if let Some(port) = url.port_or_known_default()
        && let Err(error) = app.add_capability(may_print(port))
    {
        eprintln!("SpaceLink: this window cannot print ({error}).");
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, url);
}

fn build_main(app: &AppHandle, url: Url, visible: bool) -> tauri::Result<WebviewWindow> {
    allow_printing(app, &url);
    let builder =
        app_window(app, MAIN, url)?.inner_size(1200.0, 800.0).visible(visible).on_page_load(|window, page| {
            let app = window.app_handle();
            // The script that hands it over waits for the app's own, which keeps
            // a link until somebody can follow it.
            let here = is_loaded(app, &page);
            app.state::<Pending>().set_loaded(here);
            if here {
                hand_over(app);
            }
        });
    let window = builder.build()?;
    when_closed(app, &window);
    Ok(window)
}

/// Whether the web app's page has come, and no other.
fn is_loaded(app: &AppHandle, page: &PageLoadPayload<'_>) -> bool {
    matches!(page.event(), PageLoadEvent::Finished)
        && main_url(&app.state::<AppState>()).is_some_and(|main| links::same_document(page.url(), &main))
}

/// What the web app asks a new window for: one of its files in a window of its own,
/// a file in the file manager, an AI app with a question, or a page for the browser. It is never given the
/// window: the web view would make one without the rules of ours.
fn asked_for(app: &AppHandle, url: &Url) {
    let port = app.state::<AppState>().port.load(Ordering::SeqCst);
    if links::asks_to_reveal(url) {
        reveal_file(app, url);
    } else if links::asks_an_ai(url) {
        open_ai_app(app, url);
    } else if let Some(fragment) = links::window_fragment(url, port) {
        let app = app.clone();
        // Not here: on Windows a window cannot be made while the web view waits for an answer.
        std::thread::spawn(move || {
            if let Err(error) = open_file_window(&app, fragment) {
                eprintln!("SpaceLink: the window could not be opened ({error}).");
            }
        });
    } else {
        open_outside(app, url);
    }
}

/// Another window with the web app, which starts as the main one does and is then
/// told which file it is for. It gets the token from here: what the page that asked
/// was given stays with that page.
fn open_file_window(app: &AppHandle, fragment: String) -> tauri::Result<()> {
    static MADE: AtomicUsize = AtomicUsize::new(0);
    let Some(url) = main_url(&app.state::<AppState>()) else { return Ok(()) };
    let label = format!("{FILE_WINDOWS}{}", MADE.fetch_add(1, Ordering::SeqCst) + 1);
    let waiting = Mutex::new(Some(fragment));
    let builder = app_window(app, &label, url)?.inner_size(1000.0, 800.0).on_page_load(move |window, page| {
        if is_loaded(window.app_handle(), &page)
            && let Some(fragment) = waiting.lock().unwrap().take()
        {
            let _ = window.eval(links::hand_over_script(&fragment));
        }
    });
    when_closed(app, &builder.build()?);
    Ok(())
}

/// Selects a file of this PC's notes in the file manager. It is never opened.
fn reveal_file(app: &AppHandle, url: &Url) {
    // A PC that uses the notes of another one has nothing to show.
    let found = keeps_notes(&app.state::<AppState>()).ok().and_then(|(_, vault)| links::revealed(&vault, url));
    let app = app.clone();
    std::thread::spawn(move || {
        let said = match found.map(|path| app.opener().reveal_item_in_dir(path)) {
            Some(Ok(())) => return,
            Some(Err(error)) => {
                eprintln!("SpaceLink: the file manager could not be asked ({error}).");
                "SpaceLink could not reach a file manager on this PC."
            }
            None => "SpaceLink could not find this file in your notes folder. It may have been moved or removed.",
        };
        app.dialog().message(said).title("SpaceLink").show(|_| {});
    });
}

/// Opens an AI app of this PC with the question ready in it. It is not sent: whoever
/// asks sees it there first.
fn open_ai_app(app: &AppHandle, url: &Url) {
    let Some(address) = links::ai_address(url) else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(error) = app.opener().open_url(address, None::<&str>) {
            eprintln!("SpaceLink: the AI app could not be opened ({error}).");
            let said = "SpaceLink could not open this AI app. It may not be installed on this PC.";
            app.dialog().message(said).title("SpaceLink").show(|_| {});
        }
    });
}

/// A window for the web app, with all it may and may not do. The same for each.
fn app_window<'a>(
    app: &'a AppHandle,
    label: &str,
    url: Url,
) -> tauri::Result<WebviewWindowBuilder<'a, tauri::Wry, AppHandle>> {
    let state = app.state::<AppState>();
    let port = Arc::clone(&state.port);
    let navigating = app.clone();
    let opening = app.clone();
    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .title("SpaceLink")
        .min_inner_size(480.0, 360.0)
        .on_navigation(move |url| {
            if links::stays_in_window(url, port.load(Ordering::SeqCst)) {
                return true;
            }
            open_outside(&navigating, url);
            false
        })
        .on_new_window(move |url, _features| {
            asked_for(&opening, &url);
            NewWindowResponse::Deny
        })
        .on_permission_request(|webview, kind| match kind {
            // The app asks when "Record" is pressed; the system may ask as well.
            PermissionKind::Microphone => {
                let port = webview.state::<AppState>().port.load(Ordering::SeqCst);
                match webview.url() {
                    Ok(page) if links::may_record(&page, port) => PermissionResponse::Allow,
                    _ => PermissionResponse::Deny,
                }
            }
            _ => PermissionResponse::Default,
        })
        .on_download(|webview, event| match event {
            DownloadEvent::Requested { destination, .. } => {
                if let Ok(downloads) = webview.path().download_dir() {
                    let _ = std::fs::create_dir_all(&downloads);
                    *destination = links::download_destination(&downloads, destination);
                }
                true
            }
            DownloadEvent::Finished { path, success, .. } => {
                match (success, path) {
                    (true, Some(path)) => eprintln!("SpaceLink: saved {}", path.display()),
                    (true, None) => {}
                    (false, _) => eprintln!("SpaceLink: a download failed."),
                }
                true
            }
            _ => true,
        });
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.menu(window_menu(app)?);
    }
    Ok(builder)
}

/// What closing a window of the web app does.
#[derive(Debug, PartialEq)]
enum Closing {
    /// It goes, and the app stays.
    Close,
    /// It is kept, unseen.
    Hide,
    Quit,
}

/// The main window is kept while there is something to come back for: links from
/// other programs go there, and so does the tray.
fn on_close(is_main: bool, others_shown: bool, in_background: bool) -> Closing {
    match (others_shown || in_background, is_main) {
        (false, _) => Closing::Quit,
        (true, true) => Closing::Hide,
        (true, false) => Closing::Close,
    }
}

/// Whether the app goes on in the tray without a window.
fn stays(state: &AppState) -> bool {
    let needed = state.sharing.load(Ordering::SeqCst) || recorder::is_on(&state.config());
    needed && state.tray.load(Ordering::SeqCst)
}

fn when_closed(app: &AppHandle, window: &WebviewWindow) {
    let app = app.clone();
    let label = window.label().to_string();
    window.on_window_event(move |event| {
        let WindowEvent::CloseRequested { api, .. } = event else { return };
        let state = app.state::<AppState>();
        // Other PCs depend on this one while it shares: keep running in the
        // tray, if there is one to come back from.
        // And what AI apps do is recorded only while it runs.
        let in_background = stays(&state);
        let others_shown =
            app_windows(&app).iter().any(|other| other.label() != label && other.is_visible().unwrap_or(false));
        match on_close(label == MAIN, others_shown, in_background) {
            Closing::Close => {
                api.prevent_close();
                let (this, label) = (label.clone(), label.clone());
                let window = move |app: &AppHandle| app.get_webview_window(&this).into_iter().collect();
                leave::after_saving(&app, window, "close this window", move |app| {
                    let Some(window) = app.get_webview_window(&label) else { return };
                    // The others may have been closed while this one was saved: the
                    // app must not go on with nothing to be seen.
                    let _ = window.hide();
                    let is_last = !app_windows(app).iter().any(|other| other.is_visible().unwrap_or(false));
                    if is_last && !in_background {
                        quit(app);
                    } else {
                        let _ = window.destroy();
                    }
                });
            }
            Closing::Hide => {
                api.prevent_close();
                if let Some(window) = app.get_webview_window(&label) {
                    let _ = window.hide();
                }
            }
            Closing::Quit => {
                api.prevent_close();
                quit(&app);
            }
        }
    });
}

/// Opens `url` in the default browser, if it is a web or mail link.
fn open_outside(app: &AppHandle, url: &Url) {
    if links::may_open_outside(url)
        && let Err(error) = app.opener().open_url(url.as_str(), None::<&str>)
    {
        eprintln!("SpaceLink: could not open {url} ({error}).");
    }
}

fn open_settings(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(SETTINGS) {
        reveal(&window);
        return;
    }
    let first_run = app.state::<AppState>().config().vault.is_none();
    let title = if first_run { "Welcome to SpaceLink" } else { "SpaceLink settings" };
    let built = WebviewWindowBuilder::new(app, SETTINGS, WebviewUrl::App("index.html".into()))
        .title(title)
        .inner_size(600.0, 720.0)
        .min_inner_size(420.0, 480.0)
        .build();
    match built {
        Ok(window) => reveal(&window),
        Err(error) => eprintln!("SpaceLink: the settings window could not be opened ({error})."),
    }
}

// --- Menus and tray ----------------------------------------------------------

fn settings_item(app: &AppHandle) -> tauri::Result<tauri::menu::MenuItem<tauri::Wry>> {
    MenuItemBuilder::with_id("settings", "Settings…").accelerator("CmdOrCtrl+,").build(app)
}

/// The main window's menu on Windows and Linux: File → Settings…, Quit.
#[cfg(not(target_os = "macos"))]
fn window_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let quit = MenuItemBuilder::with_id("quit", "Quit").accelerator("CmdOrCtrl+Q").build(app)?;
    let file = SubmenuBuilder::new(app, "File").item(&settings_item(app)?).separator().item(&quit).build()?;
    MenuBuilder::new(app).item(&file).build()
}

/// The application menu on macOS: SpaceLink → Settings… (Cmd+,), and the Edit
/// menu that makes Cmd+C, Cmd+V and friends work in the web view.
#[cfg(target_os = "macos")]
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let spacelink = SubmenuBuilder::new(app, "SpaceLink")
        .item(&PredefinedMenuItem::about(app, None, None)?)
        .separator()
        .item(&settings_item(app)?)
        .separator()
        .item(&PredefinedMenuItem::hide(app, None)?)
        .item(&PredefinedMenuItem::hide_others(app, None)?)
        .item(&PredefinedMenuItem::show_all(app, None)?)
        .separator()
        .item(&MenuItemBuilder::with_id("quit", "Quit SpaceLink").accelerator("Cmd+Q").build(app)?)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&PredefinedMenuItem::undo(app, None)?)
        .item(&PredefinedMenuItem::redo(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, None)?)
        .item(&PredefinedMenuItem::copy(app, None)?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&PredefinedMenuItem::select_all(app, None)?)
        .build()?;
    let window = SubmenuBuilder::new(app, "Window")
        .item(&PredefinedMenuItem::minimize(app, None)?)
        .item(&PredefinedMenuItem::close_window(app, None)?)
        .build()?;
    MenuBuilder::new(app).items(&[&spacelink, &edit, &window]).build()
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = MenuBuilder::new(app)
        .item(&MenuItemBuilder::with_id("open", "Open SpaceLink").build(app)?)
        .item(&MenuItemBuilder::with_id("settings", "Settings…").build(app)?)
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&MenuItemBuilder::with_id("quit", "Quit").build(app)?)
        .build()?;
    let mut tray = TrayIconBuilder::with_id("spacelink").tooltip("SpaceLink").menu(&menu);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

// --- The settings window's commands -------------------------------------------

/// What the settings window shows.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SettingsView {
    first_run: bool,
    vault: Option<String>,
    suggested_vault: String,
    role: Role,
    share: ShareView,
    assistant: AssistantView,
    recorder: RecorderView,
    /// Who may do what: on the PC that keeps the notes, where the rules are.
    rules: Option<RulesView>,
    history: History,
    start_at_login: bool,
    notice: Option<String>,
    server_error: Option<String>,
    tray: bool,
    mac: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ShareView {
    /// The switch.
    enabled: bool,
    port: u16,
    /// Whether other PCs can connect right now.
    active: bool,
    error: Option<String>,
    addresses: Vec<ShareAddress>,
    /// Shown, with a Copy button, only while sharing is on.
    token: Option<String>,
}

async fn view(app: &AppHandle) -> SettingsView {
    let state = app.state::<AppState>();
    let rules = match keeps_notes(&state) {
        Ok((file, vault)) => Some(rules::view(&file, &vault).await),
        Err(_) => None,
    };
    let config = state.config();
    let active = state.sharing.load(Ordering::SeqCst);
    let start_at_login = app.autolaunch().is_enabled().unwrap_or(config.start_at_login);
    SettingsView {
        first_run: config.vault.is_none(),
        vault: config.vault.as_ref().map(|v| v.display().to_string()),
        suggested_vault: suggested_vault(app).display().to_string(),
        role: config.role,
        share: ShareView {
            enabled: config.share.enabled,
            port: config.share.port,
            active,
            error: state.share_error.lock().unwrap().clone(),
            addresses: if active { net::this_pc_addresses(config.share.port) } else { Vec::new() },
            token: if config.role == Role::Host && config.share.enabled { Some(config.token.clone()) } else { None },
        },
        assistant: assistant::view(&config),
        recorder: RecorderView { settings: config.recorder.clone(), status: state.recording.status() },
        rules,
        history: config.history,
        start_at_login,
        notice: state.notice.lock().unwrap().clone(),
        server_error: state.server_error.lock().unwrap().clone(),
        tray: state.tray.load(Ordering::SeqCst),
        mac: cfg!(target_os = "macos"),
    }
}

/// Documents/SpaceLink, or ~/Documents/SpaceLink where the system names no
/// documents folder.
fn suggested_vault(app: &AppHandle) -> PathBuf {
    let documents = app
        .path()
        .document_dir()
        .ok()
        .or_else(|| app.path().home_dir().ok().map(|home| home.join("Documents")))
        .unwrap_or_else(|| PathBuf::from("Documents"));
    documents.join("SpaceLink")
}

/// Makes `folder` if it is missing; it must be a full path to a folder.
fn ready_folder(folder: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(folder.trim());
    if !path.is_absolute() {
        return Err("Choose a folder with its full path.".into());
    }
    std::fs::create_dir_all(&path)
        .map_err(|error| format!("SpaceLink could not make {} ({error}).", path.display()))?;
    if !path.is_dir() {
        return Err(format!("{} is not a folder.", path.display()));
    }
    Ok(path)
}

/// The keys file and the notes folder, on the PC that keeps the notes: rules are
/// about these notes, and on another PC they are its own.
fn keeps_notes(state: &AppState) -> Result<(PathBuf, PathBuf), String> {
    match state.config() {
        Config { role: Role::Host, vault: Some(vault), .. } => Ok((config::keys_file(&state.config_path), vault)),
        _ => Err("This can only be set on the PC that keeps the notes.".into()),
    }
}

#[tauri::command]
async fn get_state(app: AppHandle) -> SettingsView {
    view(&app).await
}

/// The notice about a broken settings file stays until a folder is chosen.
fn clear_notice(state: &AppState) {
    *state.notice.lock().unwrap() = None;
}

#[tauri::command]
async fn choose_folder(app: AppHandle) -> Option<String> {
    let state = app.state::<AppState>();
    let start = state.config().vault.unwrap_or_else(|| suggested_vault(&app));
    let start = start.parent().filter(|p| p.is_dir()).map(Path::to_path_buf).unwrap_or(start);
    let mut dialog = app.dialog().file().set_title("Choose your notes folder").set_directory(start);
    if let Some(window) = app.get_webview_window(SETTINGS) {
        dialog = dialog.set_parent(&window);
    }
    dialog.blocking_pick_folder().and_then(|picked| picked.into_path().ok()).map(|p| p.display().to_string())
}

#[tauri::command]
async fn finish_setup(app: AppHandle, vault: String, role: Role) -> Result<SettingsView, String> {
    let folder = ready_folder(&vault)?;
    let state = app.state::<AppState>();
    state.update(|c| {
        c.vault = Some(folder);
        c.role = role;
    })?;
    start_host(&app).await;
    if let Some(error) = state.server_error.lock().unwrap().clone() {
        return Err(error);
    }
    clear_notice(&state);
    show_main(&app, true);
    if role == Role::Host
        && let Some(window) = app.get_webview_window(SETTINGS)
    {
        let _ = window.close();
    }
    Ok(view(&app).await)
}

#[tauri::command]
async fn set_folder(app: AppHandle, vault: String) -> Result<SettingsView, String> {
    let folder = ready_folder(&vault)?;
    let state = app.state::<AppState>();
    let turn = turn(&state, TURN).await;
    let before = state.update(|c| c.vault = Some(folder.clone()))?;
    match restart_host(&state, before.token.clone(), folder.clone()).await {
        Some((Err(error), moved)) => {
            // The old server is back; so are the old settings.
            let _ = state.update(|c| c.vault = before.vault.clone());
            if moved {
                reload_main(&app);
            }
            return Err(format!("SpaceLink could not open {}: {}", folder.display(), error.message));
        }
        Some((Ok(share), _)) => after_restart(&state, share),
        None => {
            drop(turn);
            start_host(&app).await;
            if let Some(error) = state.server_error.lock().unwrap().clone() {
                return Err(error);
            }
        }
    }
    clear_notice(&state);
    reload_main(&app);
    Ok(view(&app).await)
}

fn after_restart(state: &AppState, share: Option<Result<SocketAddr, ShareError>>) {
    match share {
        Some(Ok(_)) => {
            state.sharing.store(true, Ordering::SeqCst);
            state.set_share_error(None);
        }
        Some(Err(error)) => {
            state.sharing.store(false, Ordering::SeqCst);
            state.set_share_error(Some(error.to_string()));
        }
        None => {}
    }
}

#[tauri::command]
async fn set_role(app: AppHandle, role: Role) -> Result<SettingsView, String> {
    let state = app.state::<AppState>();
    state.update(|c| {
        c.role = role;
        if role == Role::Client {
            c.share.enabled = false;
        }
    })?;
    if role == Role::Client {
        if let Some(host) = state.host.lock().await.as_mut() {
            host.stop_sharing().await;
        }
        state.sharing.store(false, Ordering::SeqCst);
        state.set_share_error(None);
    }
    reload_main(&app);
    Ok(view(&app).await)
}

/// The "AI memory" settings. A blank token keeps the one that is saved, which
/// the settings window is never given.
#[tauri::command]
async fn set_assistant(app: AppHandle, assistant: Assistant) -> Result<SettingsView, String> {
    let state = app.state::<AppState>();
    let config = state.config();
    let vault = config.vault.as_deref().filter(|_| config.role == Role::Host);
    let assistant = assistant.checked(vault)?.keeping_token(&config.assistant);
    state.update(|c| c.assistant = assistant)?;
    hide_from_ais(&state).await;
    Ok(view(&app).await)
}

/// Tells the server which folders are hidden from AIs, as the settings have it by now:
/// of two changes at once the last one counts, whichever is told first.
async fn hide_from_ais(state: &AppState) {
    if let Some(host) = state.host.lock().await.as_mut() {
        host.hide_from_ais(state.config().assistant.hidden);
    }
}

/// The AI apps that changed a note lately, or suggested to. Their names cannot all be
/// known beforehand: an app may call itself anything.
#[tauri::command]
async fn seen_apps(app: AppHandle) -> Vec<AiApp> {
    let state = app.state::<AppState>();
    if keeps_notes(&state).is_err() {
        return Vec::new();
    }
    // Asked without holding on to the host: a history can take its time.
    let server = state.host.lock().await.as_ref().map(Host::server);
    match server {
        Some(server) => crate::host::ai_apps(&server).await,
        None => Vec::new(),
    }
}

/// What an AI app on this PC may do; with no `may`, the same as any other app.
#[tauri::command]
async fn set_app_rules(app: AppHandle, id: String, name: String, may: Option<May>) -> Result<SettingsView, String> {
    let (file, vault) = keeps_notes(&app.state::<AppState>())?;
    rules::set_app(&file, &vault, &id, &name, may).await?;
    Ok(view(&app).await)
}

/// The key that was made, and the settings with it in the list.
#[derive(Debug, Serialize)]
struct Made {
    made: MadeKey,
    state: SettingsView,
}

#[tauri::command]
async fn add_key(app: AppHandle, ai: bool, name: String, may: May) -> Result<Made, String> {
    let (file, vault) = keeps_notes(&app.state::<AppState>())?;
    let made = rules::add_key(&file, &vault, ai, &name, may).await?;
    Ok(Made { made, state: view(&app).await })
}

#[tauri::command]
async fn set_key_rules(app: AppHandle, id: String, may: May) -> Result<SettingsView, String> {
    let (file, vault) = keeps_notes(&app.state::<AppState>())?;
    rules::set_key(&file, &vault, &id, may).await?;
    Ok(view(&app).await)
}

#[tauri::command]
async fn remove_key(app: AppHandle, id: String) -> Result<SettingsView, String> {
    let (file, _) = keeps_notes(&app.state::<AppState>())?;
    rules::remove_key(&file, &id).await?;
    Ok(view(&app).await)
}

#[tauri::command]
async fn set_history_limits(app: AppHandle, days: u32, megabytes: u32) -> Result<SettingsView, String> {
    let moved = change_history(&app.state::<AppState>(), History { days, megabytes }).await;
    if let Ok(true) | Err((_, true)) = moved {
        reload_main(&app);
    }
    moved.map_err(|(error, _)| error)?;
    Ok(view(&app).await)
}

/// How long old versions are kept. The server is told when it starts, so it is
/// started anew; everybody comes back with the token they have. Returns whether
/// its port moved, beside an error too.
async fn change_history(state: &AppState, history: History) -> Result<bool, (String, bool)> {
    let history = history.checked().map_err(|error| (error, false))?;
    if history == state.config().history {
        return Ok(false);
    }
    let _turn = turn(state, TURN).await;
    let before = state.update(|c| c.history = history).map_err(|error| (error, false))?;
    let mut slot = state.host.lock().await;
    let Some(host) = slot.as_mut() else { return Ok(false) };
    let restarted = host.keep_history(history.options()).await;
    let moved = adopt_port(state, host.port());
    match restarted {
        Ok(share) => {
            after_restart(state, share);
            Ok(moved)
        }
        Err(error) => {
            let _ = state.update(|c| c.history = before.history);
            Err((format!("SpaceLink could not restart to change this: {}", error.message), moved))
        }
    }
}

#[tauri::command]
async fn set_share(app: AppHandle, enabled: bool, port: u16) -> Result<SettingsView, String> {
    change_share(&app.state::<AppState>(), enabled, port).await?;
    Ok(view(&app).await)
}

/// The share switch and port. A port that cannot be used is refused without
/// saving it, and sharing stays as it was, so a mistyped port never cuts the
/// other PCs off, now or at the next launch.
async fn change_share(state: &AppState, enabled: bool, port: u16) -> Result<(), String> {
    if port == 0 {
        return Err("Choose a port from 1 to 65535.".into());
    }
    if enabled && state.config().role != Role::Host {
        return Err("Only the PC that keeps the notes can share them.".into());
    }
    let before = state.update(|c| c.share = config::Share { enabled, port })?;
    let mut slot = state.host.lock().await;
    let Some(host) = slot.as_mut() else {
        return Ok(());
    };
    if enabled {
        if let Err(error) = apply_share(state, host, port).await {
            let _ = state.update(|c| c.share = before.share);
            if state.sharing.load(Ordering::SeqCst) {
                state.set_share_error(None);
            }
            return Err(error);
        }
    } else {
        host.stop_sharing().await;
        state.sharing.store(false, Ordering::SeqCst);
        state.set_share_error(None);
    }
    Ok(())
}

#[tauri::command]
async fn set_start_at_login(app: AppHandle, enabled: bool) -> Result<SettingsView, String> {
    let autolaunch = app.autolaunch();
    let result = if enabled { autolaunch.enable() } else { autolaunch.disable() };
    result.map_err(|error| format!("SpaceLink could not change whether it starts when you sign in ({error})."))?;
    app.state::<AppState>().update(|c| c.start_at_login = enabled)?;
    Ok(view(&app).await)
}

/// A new token: every other PC is signed out and must be given the new one.
/// The server restarts (on the same port unless it was taken meanwhile), and
/// the main window is handed the new token.
#[tauri::command]
async fn new_token(app: AppHandle) -> Result<SettingsView, String> {
    let state = app.state::<AppState>();
    let token = config::new_token();
    let _turn = turn(&state, TURN).await;
    let before = state.update(|c| c.token = token.clone())?;
    let restarted = match before.vault.clone() {
        Some(vault) => restart_host(&state, token, vault).await,
        None => None,
    };
    match restarted {
        Some((Err(error), moved)) => {
            let _ = state.update(|c| c.token = before.token.clone());
            if moved {
                reload_main(&app);
            }
            Err(format!("SpaceLink could not restart with the new token: {}", error.message))
        }
        Some((Ok(share), _)) => {
            after_restart(&state, share);
            reload_main(&app);
            Ok(view(&app).await)
        }
        None => Ok(view(&app).await),
    }
}

#[tauri::command]
fn open_main(app: AppHandle) {
    show_main_or_settings(&app);
}

/// Asks for the folder of another app and begins to look through it. Nothing is
/// copied before [`start_import`].
#[tauri::command]
async fn choose_import(app: AppHandle) -> Result<Step, String> {
    let state = app.state::<AppState>();
    keeps_notes(&state)?;
    let mut dialog = app.dialog().file().set_title("Choose your Obsidian folder");
    if let Some(window) = app.get_webview_window(SETTINGS) {
        dialog = dialog.set_parent(&window);
    }
    if let Some(from) = dialog.blocking_pick_folder().and_then(|picked| picked.into_path().ok()) {
        state.importing.look(state.config_path.clone(), from);
    }
    Ok(state.importing.step())
}

#[tauri::command]
fn import_step(app: AppHandle) -> Step {
    app.state::<AppState>().importing.step()
}

#[tauri::command]
fn start_import(app: AppHandle) -> Result<Step, String> {
    let state = app.state::<AppState>();
    keeps_notes(&state)?;
    state.importing.start(state.config_path.clone());
    Ok(state.importing.step())
}

#[tauri::command]
fn stop_import(app: AppHandle) -> Step {
    let state = app.state::<AppState>();
    state.importing.stop();
    state.importing.step()
}

/// Shows the report in the main window, as a link to it would.
#[tauri::command]
fn open_import_report(app: AppHandle) {
    let Some(report) = app.state::<AppState>().importing.report() else { return };
    let path = percent_encoding::utf8_percent_encode(&report, percent_encoding::NON_ALPHANUMERIC);
    open_link(&app, &format!("spacelink://open?path={path}"));
}

/// The settings of the recorder, and how it goes.
#[derive(Debug, Serialize)]
struct RecorderView {
    #[serde(flatten)]
    settings: Recording,
    #[serde(flatten)]
    status: recorder::Status,
}

#[tauri::command]
async fn set_recorder(app: AppHandle, recorder: Recording) -> Result<SettingsView, String> {
    let state = app.state::<AppState>();
    state.update(|c| c.recorder = recorder.checked(&c.recorder))?;
    state.recording.wake();
    Ok(view(&app).await)
}

#[tauri::command]
fn recorder_state(app: AppHandle) -> recorder::Status {
    app.state::<AppState>().recording.status()
}

/// Asks for the archive that claude.ai, ChatGPT or Google gave of somebody's chats, and
/// begins to bring them in.
#[tauri::command]
async fn bring_chats(app: AppHandle) -> Result<recorder::Status, String> {
    let state = app.state::<AppState>();
    if !state.config().assistant.enabled {
        return Err("Turn on AI memory first.".into());
    }
    let mut dialog = app.dialog().file().set_title("Choose the export").add_filter("Exports", &["zip", "json"]);
    if let Some(window) = app.get_webview_window(SETTINGS) {
        dialog = dialog.set_parent(&window);
    }
    if let Some(from) = dialog.blocking_pick_file().and_then(|picked| picked.into_path().ok()) {
        state.recording.bring(state.config_path.clone(), state.config(), from);
    }
    Ok(state.recording.status())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_apps_windows_may_print_and_nothing_else() {
        use tauri::ipc::Origin;
        let mut context = context();
        context.runtime_authority_mut().add_capability(may_print(4898)).unwrap();
        let page = |address: &str| Origin::Remote { url: Url::parse(address).unwrap() };
        let mut may = |command: &str, window: &str, from: Origin| {
            context.runtime_authority_mut().resolve_access(command, window, window, &from).is_some()
        };
        let print = "plugin:webview|print";
        for address in
            ["http://127.0.0.1:4898/", "http://127.0.0.1:4898/#token=a", "http://127.0.0.1:4898/?a=1#/Plan.md"]
        {
            assert!(may(print, MAIN, page(address)), "{address}");
            assert!(may(print, "file-12", page(address)), "{address}");
        }
        for address in [
            "http://127.0.0.1:4899/",
            "http://127.0.0.1/",
            "https://127.0.0.1:4898/",
            "http://localhost:4898/",
            "http://127.0.0.1.example.com:4898/",
            "http://example.com:4898/",
            "http://127.0.0.1:4898@example.com/",
        ] {
            assert!(!may(print, MAIN, page(address)), "{address}");
            assert!(!may(print, "file-1", page(address)), "{address}");
        }
        let here = || page("http://127.0.0.1:4898/");
        assert!(!may(print, SETTINGS, here()));
        assert!(!may(print, MAIN, Origin::Local));
        for command in [
            "get_state",
            "new_token",
            "set_folder",
            "plugin:webview|create_webview_window",
            "plugin:webview|webview_close",
            "plugin:webview|clear_all_browsing_data",
            "plugin:webview|internal_toggle_devtools",
            "plugin:window|close",
            "plugin:event|listen",
            "plugin:path|resolve_directory",
            "plugin:dialog|open",
            "plugin:opener|open_path",
            "plugin:opener|open_url",
            "plugin:autostart|enable",
        ] {
            assert!(!may(command, MAIN, here()), "{command}");
            assert!(!may(command, "file-1", here()), "{command}");
        }
    }

    #[test]
    fn the_app_ends_with_its_last_window() {
        for (is_main, others_shown, in_background, does) in [
            (true, false, false, Closing::Quit),
            (true, false, true, Closing::Hide),
            // A file is still open: links and the tray go on finding the main window.
            (true, true, false, Closing::Hide),
            (true, true, true, Closing::Hide),
            // The main one was closed before, so nobody could get back to it.
            (false, false, false, Closing::Quit),
            (false, false, true, Closing::Close),
            (false, true, false, Closing::Close),
            (false, true, true, Closing::Close),
        ] {
            assert_eq!(
                on_close(is_main, others_shown, in_background),
                does,
                "{is_main} {others_shown} {in_background}"
            );
        }
        assert!(is_app_window(MAIN) && is_app_window("file-3") && !is_app_window(SETTINGS));
    }

    fn state_in(folder: &Path) -> AppState {
        let mut config = Config::fresh();
        config.vault = Some(folder.join("Notes"));
        config.port = 0;
        let path = folder.join(config::FILE_NAME);
        config::save(&path, &config).unwrap();
        AppState::new(path, folder.join("dist"), config, None)
    }

    #[test]
    fn an_update_hands_back_the_settings_from_before_it() {
        let folder = tempfile::tempdir().unwrap();
        let state = state_in(folder.path());
        let first = state.config().token;
        let before = state.update(|c| c.token = "n".repeat(43)).unwrap();
        assert_eq!(before.token, first, "the old token, so a failed restart can put it back");
        assert_eq!(state.config().token, "n".repeat(43));
        // Putting it back reaches the file too.
        state.update(|c| c.token = before.token.clone()).unwrap();
        assert_eq!(config::load(&state.config_path).config.token, first);
    }

    /// Starts the host for `state` the way `start_host` does, without a window.
    async fn start(state: &AppState) {
        let config = state.config();
        let options = state.host_options(&config, config.vault.clone().unwrap());
        let host = Host::start(options).await.unwrap();
        adopt_port(state, host.port());
        *state.host.lock().await = Some(host);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_restart_that_lands_on_another_port_takes_the_window_with_it() {
        use std::sync::atomic::AtomicBool;
        let folder = tempfile::tempdir().unwrap();
        let state = state_in(folder.path());
        start(&state).await;
        let vault = state.config().vault.unwrap();
        // Another program takes the loopback port while the server restarts.
        // It has to win a race with the restart, so try a few times.
        let mut taken = None;
        for _ in 0..20 {
            let old = state.port.load(Ordering::SeqCst);
            let stop = Arc::new(AtomicBool::new(false));
            let grabber = {
                let stop = Arc::clone(&stop);
                std::thread::spawn(move || {
                    while !stop.load(Ordering::SeqCst) {
                        if let Ok(listener) = std::net::TcpListener::bind(("127.0.0.1", old)) {
                            return Some(listener);
                        }
                    }
                    None
                })
            };
            let token = config::new_token();
            state.update(|c| c.token = token.clone()).unwrap();
            let (restarted, moved) = restart_host(&state, token, vault.clone()).await.unwrap();
            assert_eq!(restarted, Ok(None));
            stop.store(true, Ordering::SeqCst);
            let listener = grabber.join().unwrap();
            let now = state.host.lock().await.as_ref().unwrap().port();
            if now != old {
                assert!(listener.is_some(), "the port moved although nothing took it");
                assert!(moved);
                taken = Some((old, now, listener));
                break;
            }
        }
        let (old, now, _listener) = taken.expect("the other program never won the race");
        assert_eq!(state.port.load(Ordering::SeqCst), now, "the navigation policy follows the server");
        assert_eq!(state.config().port, now, "the next launch asks for the new port");
        assert_eq!(config::load(&state.config_path).config.port, now);
        let url = main_url(&state).unwrap();
        assert_eq!(url.port(), Some(now), "the window goes to the new server, not to whatever holds {old}: {url}");
        assert_eq!(url.as_str(), links::main_url(Role::Host, now, &state.config().token));
        state.host.lock().await.as_mut().unwrap().shutdown().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_share_port_that_cannot_be_used_is_not_saved_and_sharing_stays_on() {
        let folder = tempfile::tempdir().unwrap();
        let state = state_in(folder.path());
        start(&state).await;
        let free = std::net::TcpListener::bind("0.0.0.0:0").unwrap().local_addr().unwrap().port();
        change_share(&state, true, free).await.unwrap();
        assert!(state.sharing.load(Ordering::SeqCst));
        let taken = std::net::TcpListener::bind("0.0.0.0:0").unwrap();
        let taken_port = taken.local_addr().unwrap().port();
        let error = change_share(&state, true, taken_port).await.unwrap_err();
        assert!(error.starts_with(&format!("Port {taken_port} is already in use")), "{error}");
        let working = config::Share { enabled: true, port: free };
        assert_eq!(state.config().share, working);
        assert_eq!(config::load(&state.config_path).config.share, working, "the next launch shares as before");
        assert!(state.sharing.load(Ordering::SeqCst));
        assert_eq!(*state.share_error.lock().unwrap(), None);
        let host = state.host.lock().await;
        assert_eq!(host.as_ref().unwrap().share_addr().map(|addr| addr.port()), Some(free));
        drop(host);
        state.host.lock().await.as_mut().unwrap().shutdown().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn other_limits_of_the_history_reach_the_server_and_the_file_and_sharing_goes_on() {
        let folder = tempfile::tempdir().unwrap();
        let state = state_in(folder.path());
        start(&state).await;
        let free = std::net::TcpListener::bind("0.0.0.0:0").unwrap().local_addr().unwrap().port();
        change_share(&state, true, free).await.unwrap();
        let (port, token) = (state.config().port, state.config().token);
        for (days, megabytes) in [(0, 1000), (3651, 1000), (90, 9), (90, 100_001)] {
            let (error, _) = change_history(&state, History { days, megabytes }).await.unwrap_err();
            assert!(error.starts_with("Choose from "), "{error}");
        }
        assert_eq!(state.config().history, History::default());
        let wanted = History { days: 400, megabytes: 20 };
        assert!(!change_history(&state, wanted).await.unwrap(), "the window's address stays");
        assert_eq!(config::load(&state.config_path).config.history, wanted);
        assert_eq!((state.config().port, state.config().token), (port, token), "nobody is signed out");
        assert!(state.sharing.load(Ordering::SeqCst));
        let mut slot = state.host.lock().await;
        let host = slot.as_mut().unwrap();
        assert!(host.share_addr().is_some());
        assert_eq!(host.history(), wanted.options());
        host.shutdown().await;
    }

    #[test]
    fn a_link_waits_for_the_page_and_is_handed_over_once() {
        let pending = Pending::default();
        pending.keep("#/daily".into());
        assert!(pending.take().is_empty(), "no page yet");
        pending.keep("#/safe".into());
        pending.set_loaded(true);
        assert_eq!(pending.take(), ["#/daily", "#/safe"], "a second one takes no place from the first");
        assert!(pending.take().is_empty(), "once");
        // One that comes while the page is loaded anew is for the next page.
        pending.set_loaded(false);
        pending.keep("#/daily".into());
        assert!(pending.take().is_empty());
        pending.set_loaded(true);
        assert_eq!(pending.take(), ["#/daily"]);
        for _ in 0..50 {
            pending.keep("#/daily".into());
        }
        assert_eq!(pending.take().len(), MOST_LINKS);
    }

    #[test]
    fn a_link_never_starts_what_ai_apps_start() {
        for link in ["spacelink://mcp", "spacelink://memory", "SPACELINK://mcp"] {
            assert_eq!(assistant::run([std::ffi::OsString::from(link)].into_iter()), None, "{link}");
        }
    }

    #[test]
    fn rules_are_for_the_pc_that_keeps_the_notes() {
        let folder = tempfile::tempdir().unwrap();
        let state = state_in(folder.path());
        assert_eq!(keeps_notes(&state).unwrap(), (folder.path().join("keys.json"), folder.path().join("Notes")));
        state.update(|c| c.role = Role::Client).unwrap();
        // Nor is there a file to show in the file manager.
        keeps_notes(&state).unwrap_err();
    }

    #[test]
    fn a_port_that_cannot_be_opened_is_not_blamed_on_the_folder() {
        let listen = StartError::io(
            "could not listen on 127.0.0.1:4898 (permission denied)",
            &std::io::Error::from(std::io::ErrorKind::PermissionDenied),
        );
        let said = start_failure(&listen);
        assert!(said.contains("could not listen on 127.0.0.1:4898"), "{said}");
        assert!(!said.contains("folder"), "{said}");
        let folder = start_failure(&StartError::new("could not make the vault folder /x (not a directory)"));
        assert!(folder.starts_with("SpaceLink could not open your notes folder"), "{folder}");
    }
}
