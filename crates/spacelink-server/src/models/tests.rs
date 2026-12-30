//! What a server that runs as a program cannot be asked: the day that ends, a name
//! that leads elsewhere, another PC, and what other parts of the server use a model for.

use std::sync::atomic::{AtomicI64, AtomicUsize};

use super::owner::Asking;
use super::settings::{list_models, refuse_among_notes, remove_models};
use super::wire::tests::{Does, Fake, answers, done, fake_by, head, says, whole};
use super::*;
use crate::common::js::parse_json;
use crate::common::util::sha256_hex;
use crate::common::{HistoryOptions, ServerConfig, WatchMode};

const MODEL: &str = "qwen3:8b";
const RUST: &str = "We chose Rust for the server.\n";
const TRUE_ONE: &str = r#"{"found":"yes","sentences":[{"sources":[{"passage":1,"quote":"We chose Rust for the server"}],"text":"Rust was chosen."}],"missing":""}"#;
const NOON: i64 = 1_798_372_800_000;

fn person(id: &str) -> Caller {
    let via = if id == "owner" { Via::Token } else { Via::Key };
    let name = if id == "owner" { "Owner" } else { "Rina" };
    let actor = Actor { kind: ActorKind::Person, id: id.into(), name: name.into(), via: Some(via), device: None };
    Caller { actor, rules: None }
}

fn owner() -> Caller {
    person("owner")
}

fn json_of(body: Value) -> Vec<Does> {
    whole(200, "content-type: application/json\r\n", &body.to_string())
}

/// A program at home that has one model, and does `does` when it is asked something.
async fn program(does: impl Fn(&str) -> Vec<Does> + Send + Sync + 'static) -> Fake {
    fake_by(move |request| match request.split(' ').nth(1).unwrap_or_default() {
        "/api/tags" => whole(404, "", ""),
        "/v1/models" => json_of(json!({ "data": [{ "id": MODEL }] })),
        _ => does(request),
    })
    .await
}

/// Those requests in which something of ours stands.
fn told(fake: &Fake) -> Vec<String> {
    let asked = fake.asked.lock().unwrap();
    asked.iter().filter(|request| !request.starts_with("GET ")).cloned().collect()
}

struct Set {
    home: tempfile::TempDir,
    state: Arc<ServerState>,
    log: Arc<Mutex<Vec<String>>>,
}

/// The settings with one of these turned on for everything.
fn settings(port: u16, kind: &str, more: Value) -> Value {
    let id = format!("c-{kind}");
    let on = json!({ "connection": id, "model": MODEL, "outside": kind != "own", "effort": false });
    let one =
        |kind: &str| json!({ "id": format!("c-{kind}"), "kind": kind, "name": kind, "key": "made-up-key-of-a-test" });
    let mut own = one("own");
    own["address"] = json!(format!("http://127.0.0.1:{port}"));
    let mut said = json!({
        "version": 1, "connections": [one("claude"), one("openai"), one("gemini"), own],
        "uses": { "answer": on, "look": on, "listen": on },
    });
    said.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    said
}

impl Set {
    fn new(port: u16, change: impl FnOnce(&mut Models)) -> Set {
        let home = tempfile::tempdir().unwrap();
        let vault = home.path().join("notes");
        fs::create_dir(&vault).unwrap();
        let beside = home.path().join("own");
        fs::create_dir(&beside).unwrap();
        let mut state = ServerState::new(&ServerConfig {
            vault,
            token: "a-static-token-that-is-long-enough-to-pass".into(),
            accounts_file: Some(beside.join("accounts.json")),
            dist_dir: PathBuf::new(),
            host: "127.0.0.1".into(),
            port: 0,
            tls: None,
            watch_mode: WatchMode::Folders,
            keys_file: Some(beside.join("keys.json")),
            device: None,
            history: HistoryOptions::default(),
            record_outside: false,
            meaning_dir: None,
            models_file: None,
            hidden_from_ais: Vec::new(),
            readings_dir: None,
            network_file: None,
            memory_folder: None,
        });
        let mut models = Models::new(Some(beside.join("models.json")), Vec::new(), state.shutdown.clone());
        models.at = At::StandIn(port);
        models.waits.again = [Duration::from_millis(1); 2];
        models.waits.watch = Duration::from_millis(5);
        let log: Arc<Mutex<Vec<String>>> = Arc::default();
        let lines = Arc::clone(&log);
        models.ways.log = Box::new(move |line| lines.lock().unwrap().push(line.to_string()));
        change(&mut models);
        Arc::get_mut(&mut state).unwrap().models = Arc::new(models);
        Set { home, state, log }
    }

    fn models(&self) -> &Arc<Models> {
        &self.state.models
    }

    fn file(&self) -> PathBuf {
        self.home.path().join("own/models.json")
    }

    fn put(&self, settings: &Value) {
        put(&self.file(), settings);
    }

    fn kept(&self) -> Value {
        parse_json(&fs::read_to_string(self.file()).unwrap()).unwrap()
    }

    fn hide_by_key(&self, folder: &str) {
        let rules = json!([{ "folder": "", "access": "write" }, { "folder": folder, "access": "none" }]);
        let key = json!({ "id": "k-1", "kind": "app", "name": "*", "access": rules });
        fs::write(self.home.path().join("own/keys.json"), json!({ "version": 1, "keys": [key] }).to_string()).unwrap();
    }

    fn write(&self, path: &str, text: &str) -> Value {
        let file = self.home.path().join("notes").join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
        json!({ "path": path, "hash": sha256_hex(text.as_bytes()), "from": 1, "to": 1 })
    }

    fn asking(&self, asker: impl Fn() -> Caller + Send + Sync + 'static) -> Asking {
        let asker = Arc::new(By(Box::new(asker)));
        Asking { state: Arc::clone(&self.state), caller: owner(), asker, gone: CancellationToken::new() }
    }

    /// All that was told of an answer, or why there is none.
    async fn ask(&self, asking: Asking, passages: &[Value]) -> Result<String, Failed> {
        let body = json!({ "question": "What was chosen?", "passages": passages });
        let context = self.state.vaults.primary();
        let mut told = self.models().answer(asking, context, body.as_object().unwrap()).await?;
        let mut all = String::new();
        while let Some(piece) = told.recv().await {
            all += &String::from_utf8_lossy(&piece.unwrap());
        }
        Ok(all)
    }

    async fn rows(&self) -> Vec<Value> {
        self.models().book.rows(1).await
    }
}

fn put(file: &std::path::Path, settings: &Value) {
    let beside = file.with_file_name("new.json");
    fs::write(&beside, settings.to_string()).unwrap();
    fs::rename(beside, file).unwrap();
}

/// Whoever a test says that asks by now.
struct By(Box<dyn Fn() -> Caller + Send + Sync>);

impl Asker for By {
    fn as_of_now(&self) -> Later<'_, Result<Caller, Failed>> {
        Box::pin(async { Ok((self.0)()) })
    }
}

fn wanted(caller: &Caller, what: UseName, parts: Vec<Part>) -> Wanted<'_> {
    Wanted {
        what,
        caller,
        system: "Be short.".into(),
        parts,
        schema: None,
        most: 100,
        signal: CancellationToken::new(),
    }
}

fn text(text: &str) -> Vec<Part> {
    vec![Part::Text(text.into())]
}

fn image(mime: &str, size: usize) -> Part {
    Part::Image { mime: mime.into(), bytes: vec![0; size].into() }
}

fn wave(caller: &Caller, seconds: f64) -> Heardable<'_> {
    Heardable {
        caller,
        name: "a.wav".into(),
        mime: "audio/wav".into(),
        bytes: vec![0; 44].into(),
        seconds,
        language: None,
        times: true,
        speakers: false,
        signal: CancellationToken::new(),
    }
}

fn why<T: std::fmt::Debug>(done: Result<T, Failed>) -> Why {
    match done {
        Err(Failed::Model(error)) => error.why,
        other => panic!("{other:?}"),
    }
}

fn refusal<T: std::fmt::Debug>(done: Result<T, Failed>) -> (u16, String) {
    match done {
        Err(Failed::Refused(refusal)) => (refusal.status, refusal.message),
        other => panic!("{other:?}"),
    }
}

/// As on another PC in the network at home.
fn far(models: &mut Models) {
    models.ways.is_here = |_| false;
}

#[test]
fn a_stand_in_is_asked_only_on_this_computer_and_else_nobody() {
    let cases: Value = parse_json(include_str!("../../../../server/testing/fixtures/addresses.json")).unwrap();
    for case in cases["standIn"].as_array().unwrap() {
        let at = At::of(case["at"].as_str());
        assert_eq!(matches!(at, At::StandIn(4010)), case["taken"].as_bool().unwrap(), "{}", case["about"]);
        assert_ne!(at, At::Home, "{}", case["about"]);
    }
    assert_eq!(At::of(None), At::Home);
    assert_eq!(At::of(Some("http://127.0.0.1:65536")), At::Nowhere);
}

#[tokio::test]
async fn without_a_service_to_ask_none_is_asked_and_a_program_at_home_still_is() {
    let fake = program(|_| answers("yes")).await;
    let set = Set::new(fake.port, |models| models.at = At::Nowhere);
    set.put(&settings(fake.port, "claude", json!({})));
    assert_eq!(why(set.models().run(wanted(&owner(), UseName::Answer, text("x")), |_| {}).await), Why::Away);
    assert_eq!(fake.count(), 0);
    set.put(&settings(fake.port, "own", json!({})));
    let got = set.models().run(wanted(&owner(), UseName::Answer, text("x")), |_| {}).await.unwrap();
    assert_eq!(got.text, "yes");
}

/* ------------------------------------------------------------ for other parts of the server */

#[tokio::test]
async fn something_else_than_a_question_is_asked_and_given_as_it_comes() {
    let fake = program(|_| [vec![head(200), says("One, "), says("two.")], done().to_vec()].concat()).await;
    let set = Set::new(fake.port, |_| {});
    set.put(&settings(fake.port, "own", json!({})));
    let mut heard = Vec::new();
    let caller = owner();
    let asked = wanted(&caller, UseName::Answer, text("Count."));
    let got = set.models().run(asked, |text| heard.push(text.map(str::to_string))).await.unwrap();
    assert_eq!(heard, [Some("One, ".into()), Some("two.".into())]);
    // It gave no numbers, so they are taken from the length.
    let (read, written) = ((tokens("Be short.") + tokens("Count.")) as u64, tokens("One, two.") as u64);
    assert_eq!(got, Answered { text: "One, two.".into(), read, written });
    let rows = set.rows().await;
    assert_eq!(rows.len(), 1);
    assert_eq!((&rows[0]["asked"], &rows[0]["read"], &rows[0]["written"]), (&json!(1), &json!(read), &json!(written)));
    assert_eq!((&rows[0]["who"], &rows[0]["outside"]), (&json!("Owner"), &json!(false)));
}

#[tokio::test]
async fn nobody_waits_any_more_and_the_model_is_let_go_at_once() {
    let mut fake = program(|_| vec![head(200), says("some of it"), Does::Waits]).await;
    let set = Set::new(fake.port, |_| {});
    set.put(&settings(fake.port, "own", json!({})));
    let signal = CancellationToken::new();
    let caller = owner();
    let asked = Wanted { signal: signal.clone(), ..wanted(&caller, UseName::Answer, text("x")) };
    assert_eq!(why(set.models().run(asked, |_| signal.cancel()).await), Why::Stopped);
    fake.left.recv().await.unwrap();
    // It has worked for that, and nobody is told that something went wrong.
    assert_eq!(set.rows().await[0]["written"], json!(tokens("some of it")));
    assert!(set.log.lock().unwrap().is_empty());
    assert!(set.models().jobs().all.is_empty());

    // One that was gone before it began asks nobody.
    let before = told(&fake).len();
    let gone = CancellationToken::new();
    gone.cancel();
    let asked = Wanted { signal: gone, ..wanted(&caller, UseName::Answer, text("x")) };
    assert_eq!(why(set.models().run(asked, |_| {}).await), Why::Stopped);
    assert_eq!(told(&fake).len(), before);
}

#[tokio::test]
async fn what_a_model_did_counts_also_when_whoever_listened_gives_up_or_falls_over() {
    let mut fake = program(|_| vec![head(200), says("some of it"), Does::Waits]).await;
    let set = Set::new(fake.port, |_| {});
    set.put(&settings(fake.port, "own", json!({})));
    let caller = owner();
    let asked = async || set.rows().await.first().map_or(json!(0), |row| row["asked"].clone());

    let heard = Notify::new();
    let running = set.models().run(wanted(&caller, UseName::Answer, text("x")), |_| heard.notify_one());
    tokio::select! {
        done = running => panic!("{done:?}"),
        () = heard.notified() => {}
    }
    fake.left.recv().await.unwrap();
    assert_eq!(asked().await, json!(1));

    let models = Arc::clone(set.models());
    let falls = tokio::spawn(async move {
        models.run(wanted(&owner(), UseName::Answer, text("x")), |_| panic!("a fault of whoever listens")).await
    });
    assert!(falls.await.unwrap_err().is_panic());
    fake.left.recv().await.unwrap();
    assert_eq!(asked().await, json!(2));
    assert!(set.log.lock().unwrap().is_empty());
    assert!(set.models().jobs().all.is_empty());
}

#[tokio::test]
async fn a_picture_is_looked_at_and_what_is_none_or_too_much_goes_nowhere() {
    let fake = program(|_| answers("A cat.")).await;
    let set = Set::new(fake.port, |_| {});
    set.put(&settings(fake.port, "own", json!({})));
    let caller = owner();
    let look = async |parts| set.models().run(wanted(&caller, UseName::Look, parts), |_| {}).await;
    let got = look(vec![image("image/png", 3), Part::Text("What is it?".into())]).await.unwrap();
    assert_eq!(got.read, (tokens("Be short.") + tokens("What is it?") + TOKENS_OF_A_PICTURE) as u64);
    assert!(told(&fake)[0].contains("data:image/png;base64,AAAA"), "{}", told(&fake)[0]);

    assert_eq!(why(look(vec![image("image/svg+xml", 3)]).await), Why::Wrong);
    assert_eq!(why(look(vec![image("image/png", LARGEST_PICTURE + 1)]).await), Why::Long);
    assert_eq!(why(look(vec![image("image/png", 1); MOST_PICTURES + 1]).await), Why::Long);
    assert_eq!(why(look(vec![image("image/png", LARGEST_PICTURE); 3]).await), Why::Long);
    assert_eq!(told(&fake).len(), 1);
}

#[tokio::test]
async fn a_recording_is_written_down_and_counted_once() {
    let tried = AtomicUsize::new(0);
    let fake = program(move |_| match tried.fetch_add(1, Ordering::Relaxed) {
        0 => whole(503, "", ""),
        _ => json_of(json!({ "text": " Good morning. ", "language": "english" })),
    })
    .await;
    let set = Set::new(fake.port, |_| {});
    set.put(&settings(fake.port, "own", json!({})));
    let caller = owner();
    let got = set.models().listen(wave(&caller, 90.0)).await.unwrap();
    assert_eq!((got.text.as_str(), got.language.as_deref()), ("Good morning.", Some("en")));
    assert_eq!(told(&fake).len(), 2);
    let rows = set.rows().await;
    assert_eq!((rows.len(), &rows[0]["asked"], &rows[0]["seconds"]), (1, &json!(1), &json!(90)));

    // It reads this kind and no other for sure.
    let other = Heardable { mime: "audio/mpeg".into(), ..wave(&caller, 1.0) };
    assert_eq!(why(set.models().listen(other).await), Why::Wrong);
    let large = Heardable { bytes: vec![0; LARGEST_SENT + 1].into(), ..wave(&caller, 1.0) };
    assert_eq!(why(set.models().listen(large).await), Why::Long);
    set.put(&settings(fake.port, "claude", json!({})));
    assert_eq!(why(set.models().listen(wave(&caller, 1.0)).await), Why::Wrong);
    assert_eq!(told(&fake).len(), 2);
}

#[tokio::test]
async fn a_recording_nobody_waited_for_is_counted_for_it_was_sent() {
    let mut fake = program(|_| vec![Does::Waits]).await;
    let set = Set::new(fake.port, |_| {});
    set.put(&settings(fake.port, "own", json!({})));
    let (caller, signal) = (owner(), CancellationToken::new());
    let recording = Heardable { signal: signal.clone(), ..wave(&caller, 90.0) };
    let stops = async {
        while told(&fake).is_empty() {
            tokio::task::yield_now().await;
        }
        signal.cancel();
    };
    let (heard, ()) = tokio::join!(set.models().listen(recording), stops);
    assert_eq!(why(heard), Why::Stopped);
    fake.left.recv().await.unwrap();
    let rows = set.rows().await;
    assert_eq!((rows.len(), &rows[0]["asked"], &rows[0]["seconds"]), (1, &json!(1), &json!(90)));
}

#[tokio::test]
async fn it_is_said_what_is_used_for_something() {
    let set = Set::new(1, |_| {});
    assert_eq!(set.models().about(UseName::Listen).await, None);
    set.put(&settings(1, "own", json!({})));
    let own = set.models().about(UseName::Listen).await.unwrap();
    assert_eq!(
        (own.service.as_str(), own.outside, own.times, own.speakers, own.wav),
        ("own", false, true, false, true)
    );
    set.put(&settings(1, "gemini", json!({})));
    let gemini = set.models().about(UseName::Listen).await.unwrap();
    assert_eq!((gemini.outside, gemini.times, gemini.speakers, gemini.wav), (true, true, true, false));
    let answers = set.models().about(UseName::Answer).await.unwrap();
    assert_eq!((answers.model.as_str(), answers.times, answers.speakers, answers.wav), (MODEL, false, false, false));
}

/* ------------------------------------------------------------ who may */

#[tokio::test]
async fn the_owner_may_ask_and_everybody_when_the_owner_says_so_and_an_ai_never() {
    let set = Set::new(1, |_| {});
    set.put(&settings(1, "own", json!({})));
    let mut helper = person("helper");
    helper.actor.kind = ActorKind::Ai;
    let may =
        async |caller: &Caller| set.models().may(caller, UseName::Look).await.map_err(|no| (no.status, no.message));
    assert_eq!(may(&owner()).await, Ok(()));
    assert_eq!(may(&person("rina")).await, Err((403, OWNER_ASKS.into())));
    set.put(&settings(1, "own", json!({ "who": "everyone" })));
    assert_eq!(may(&person("rina")).await, Ok(()));
    assert_eq!(may(&helper).await, Err((403, NOT_FOR_AIS.into())));
    set.put(&settings(1, "own", json!({ "who": "everyone", "uses": {} })));
    assert_eq!(may(&person("rina")).await, Err((409, "No AI model is turned on for pictures.".into())));

    // Nobody can tell whom the owner let in.
    fs::write(set.file(), "{").unwrap();
    assert_eq!(may(&person("rina")).await, Err((409, "No AI model is turned on for pictures.".into())));
    assert!(may(&owner()).await.unwrap_err().1.contains("models.json"));
    assert!(!set.models().may_leave(&set.state, "A.md", UseName::Answer).await.unwrap());
}

#[tokio::test]
async fn it_may_be_asked_again_on_the_next_day() {
    static NOW: AtomicI64 = AtomicI64::new(NOON);
    let fake = program(|_| answers("yes")).await;
    let set = Set::new(fake.port, |models| {
        models.book =
            Book::new(models.file.as_ref().unwrap().with_file_name("models-use.json"), || NOW.load(Ordering::Relaxed));
    });
    set.put(&settings(fake.port, "claude", json!({ "limit": 1000, "hours": 1 })));
    let outside = Count { service: "claude".into(), outside: true, who: "Owner".into(), ..Count::default() };
    let today = day_of(NOON);
    set.models().book.add(&today, &Count { what: Some(UseName::Answer), asked: true, read: 999, ..outside.clone() });
    set.models().may(&owner(), UseName::Answer).await.unwrap();
    set.models().book.add(&today, &Count { what: Some(UseName::Look), asked: true, written: 1, ..outside.clone() });
    let no = set.models().may(&owner(), UseName::Answer).await.unwrap_err();
    let until = json!({ "error": LIMIT_REACHED, "why": "limit", "until": "2026-12-28T00:00:00Z" });
    assert_eq!((no.status, no.to_json()), (429, until));

    // Recordings go by their hours, whatever tokens are left.
    set.models().may(&owner(), UseName::Listen).await.unwrap();
    set.models()
        .book
        .add(&today, &Count { what: Some(UseName::Listen), asked: true, seconds: Some(3600.0), ..outside });
    let no = set.models().may(&owner(), UseName::Listen).await.unwrap_err();
    assert_eq!((no.status, no.message.as_str()), (429, "Today's 1 hour of recordings are used up."));

    // What stays in the house counts for nothing.
    set.put(&settings(fake.port, "own", json!({ "limit": 1000, "hours": 1 })));
    set.models().may(&owner(), UseName::Answer).await.unwrap();
    set.put(&settings(fake.port, "claude", json!({ "limit": 1000, "hours": 1 })));
    NOW.fetch_add(DAY_MS, Ordering::Relaxed);
    set.models().may(&owner(), UseName::Answer).await.unwrap();
    set.models().may(&owner(), UseName::Listen).await.unwrap();
}

/* ------------------------------------------------------------ what leaves */

#[tokio::test]
async fn a_note_leaves_by_what_is_kept_and_hidden_now() {
    let set = Set::new(1, |_| {});
    let leaves = async |path: &str| set.models().may_leave(&set.state, path, UseName::Answer).await.unwrap();
    assert!(!leaves("A.md").await);
    set.put(&settings(1, "claude", json!({ "keep": ["Pay"] })));
    assert_eq!((leaves("A.md").await, leaves("pay/A.md").await, leaves("Diary/A.md").await), (true, false, true));
    // The desktop app says at any time what its AIs do not see.
    set.state.hide_from_ais(vec!["Diary".into()]);
    assert_eq!((leaves("A.md").await, leaves("Diary/A.md").await), (true, false));
    set.state.hide_from_ais(Vec::new());
    assert!(leaves("Diary/A.md").await);
    set.hide_by_key("Diary");
    assert!(!leaves("Diary/A.md").await);
    set.put(&settings(1, "claude", json!({ "keep": ["Pay"], "keepHidden": false })));
    assert_eq!((leaves("Diary/A.md").await, leaves("Pay/A.md").await), (true, false));
    // On this computer everything stays anyway.
    set.put(&settings(1, "own", json!({ "keep": ["Pay"] })));
    assert_eq!((leaves("Diary/A.md").await, leaves("Pay/A.md").await), (true, true));
}

#[tokio::test]
async fn a_name_is_followed_at_home_only_and_a_note_goes_by_where_it_leads_now() {
    static LEADS: Mutex<Vec<(IpAddr, Where)>> = Mutex::new(Vec::new());
    let leads = |to: &[([u8; 4], Where)]| {
        *LEADS.lock().unwrap() = to.iter().map(|(ip, place)| (IpAddr::from(*ip), *place)).collect();
    };
    let fake = program(|_| answers("yes")).await;
    let set = Set::new(fake.port, |models| {
        models.ways.look_up = Box::new(|_| Box::pin(async { LEADS.lock().unwrap().clone() }));
    });
    let mut by_name = settings(fake.port, "own", json!({ "keep": ["Pay"] }));
    by_name["connections"][3]["address"] = json!(format!("http://big-pc:{}", fake.port));
    set.put(&by_name);
    let run = async || set.models().run(wanted(&owner(), UseName::Answer, text("x")), |_| {}).await;
    let leaves = async || set.models().may_leave(&set.state, "Pay/A.md", UseName::Answer).await.unwrap();

    leads(&[([127, 0, 0, 1], Where::Own)]);
    assert_eq!((run().await.unwrap().text.as_str(), leaves().await), ("yes", true));
    leads(&[([127, 0, 0, 1], Where::Own), ([192, 168, 1, 9], Where::Own)]);
    assert!(!leaves().await);
    let before = fake.count();
    for to in [&[][..], &[([127, 0, 0, 1], Where::Outside)], &[([127, 0, 0, 1], Where::Never)]] {
        leads(to);
        assert_eq!(why(run().await), Why::Away);
        assert!(!leaves().await);
    }
    assert_eq!(fake.count(), before);
}

/* ------------------------------------------------------------ another PC */

const PATH: &str = "c-own";

fn wish(body: Value) -> Map<String, Value> {
    body.as_object().unwrap().clone()
}

#[tokio::test]
async fn another_pc_gets_nothing_of_a_kept_folder_until_the_owner_allows_it() {
    let fake = program(|_| answers(TRUE_ONE)).await;
    let set = Set::new(fake.port, far);
    set.put(&settings(fake.port, "own", json!({ "keep": ["Pay"] })));
    let places = [set.write("Plan.md", RUST), set.write("Pay/May.md", "quagga\n")];
    let ask = async |places: &[Value]| set.ask(set.asking(owner), places).await;
    let shown = async || {
        let state = set.models().state_for(&set.state, &owner()).await.unwrap();
        state["connections"][3]["keptTo"].clone()
    };

    let got = ask(&places).await.unwrap();
    assert!(got.contains(r#""sent":[1],"kept":[2]"#) && got.contains("Rust was chosen."), "{got}");
    assert!(!told(&fake).concat().contains("quagga"));
    let none = "None of this may be sent to own: it is in folders the owner keeps here.";
    assert_eq!(refusal(ask(&places[1..]).await), (409, none.into()));
    assert_eq!(shown().await, json!(false));

    let allow = async |is: bool| {
        let wish = wish(json!({ "keptTo": is }));
        set.models().change_connection(set.asking(owner), PATH, &wish).await
    };
    allow(true).await.unwrap();
    assert_eq!(
        (shown().await, set.kept()["connections"][3]["keptTo"].clone()),
        (json!(true), json!({ "ip": "127.0.0.1", "model": MODEL }),)
    );
    let got = ask(&places).await.unwrap();
    assert!(got.contains(r#""sent":[1,2],"kept":[]"#) && got.contains(r#""closed":[2]"#), "{got}");
    assert!(told(&fake).concat().contains("quagga"));

    allow(false).await.unwrap();
    assert!(ask(&places).await.unwrap().contains(r#""kept":[2]"#));

    // It is another PC now than the one it was allowed for.
    let mut other = settings(fake.port, "own", json!({ "keep": ["Pay"] }));
    other["connections"][3]["keptTo"] = json!({ "ip": "192.168.254.254", "model": MODEL });
    set.put(&other);
    assert!(ask(&places).await.unwrap().contains(r#""kept":[2]"#));
    assert_eq!(set.kept()["connections"][3]["keptTo"], Value::Null);

    // Another model is another one that was not allowed, and without one there is nothing to allow.
    allow(true).await.unwrap();
    let off = wish(json!({ "uses": { "answer": null, "look": null, "listen": null } }));
    set.models().change_settings(set.asking(owner), &off).await.unwrap();
    assert_eq!(set.kept()["connections"][3]["keptTo"], Value::Null);
    assert_eq!(refusal(allow(true).await), (409, "Choose a model of this program first.".into()));
}

#[tokio::test]
async fn what_is_no_longer_allowed_ends_what_began_before() {
    let mut fake = program(|_| vec![head(200), says("some"), Does::Waits]).await;
    let set = Set::new(fake.port, far);
    let mut allowed = settings(fake.port, "own", json!({ "keep": ["Pay"] }));
    allowed["connections"][3]["keptTo"] = json!({ "ip": "127.0.0.1", "model": MODEL });
    set.put(&allowed);
    // A command can do that while a model answers, and nobody else would tell.
    let taken_back = settings(fake.port, "own", json!({ "keep": ["Pay"] }));
    let done = set.models().run(wanted(&owner(), UseName::Answer, text("quagga")), |_| set.put(&taken_back)).await;
    assert_eq!(why(done), Why::Stopped);
    fake.left.recv().await.unwrap();
}

#[tokio::test]
async fn nothing_is_sent_that_was_allowed_only_until_it_was_looked_at() {
    // It is taken back while the program says what it has.
    let file: Arc<Mutex<PathBuf>> = Arc::default();
    let change = Arc::clone(&file);
    let fake = fake_by(move |request| match request.split(' ').nth(1).unwrap_or_default() {
        "/v1/models" => {
            let file = change.lock().unwrap().clone();
            let mut said = parse_json(&fs::read_to_string(&file).unwrap()).unwrap();
            said["connections"][3]["keptTo"] = Value::Null;
            put(&file, &said);
            json_of(json!({ "data": [{ "id": MODEL }] }))
        }
        "/api/tags" => whole(404, "", ""),
        _ => answers("yes"),
    })
    .await;
    let set = Set::new(fake.port, |models| {
        far(models);
        // Nobody else looks at the settings meanwhile.
        models.waits.watch = Duration::from_secs(600);
    });
    *file.lock().unwrap() = set.file();
    let mut allowed = settings(fake.port, "own", json!({}));
    allowed["connections"][3]["keptTo"] = json!({ "ip": "127.0.0.1", "model": MODEL });
    set.put(&allowed);
    let done = set.models().run(wanted(&owner(), UseName::Answer, text("quagga")), |_| {}).await;
    assert_eq!(why(done), Why::Stopped);
    assert!(told(&fake).is_empty());
}

#[tokio::test]
async fn a_folder_that_is_kept_back_while_the_program_is_looked_at_stays() {
    let fake = program(|_| answers(TRUE_ONE)).await;
    let set = Set::new(fake.port, far);
    let places = [set.write("Plan.md", RUST), set.write("Pay/May.md", "quagga\n")];
    set.put(&settings(fake.port, "own", json!({})));
    let (file, kept) = (set.file(), settings(fake.port, "own", json!({ "keep": ["Pay"] })));
    let asking = set.asking(move || {
        put(&file, &kept);
        owner()
    });
    let got = set.ask(asking, &places).await.unwrap();
    assert!(got.contains(r#""sent":[1],"kept":[2]"#), "{got}");
    assert!(!told(&fake).concat().contains("quagga"));
}

#[tokio::test]
async fn a_model_that_runs_elsewhere_by_now_is_turned_off() {
    let tags = json!({ "models": [{ "name": MODEL, "remote_host": "https://ollama.com" }] });
    let fake = fake_by(move |_| json_of(tags.clone())).await;
    let set = Set::new(fake.port, |_| {});
    set.put(&settings(fake.port, "own", json!({})));
    let done = set.models().run(wanted(&owner(), UseName::Look, text("x")), |_| {}).await;
    assert_eq!(refusal(done), (409, AT_OLLAMA.into()));
    let kept = set.kept();
    assert_eq!((kept["uses"]["look"].is_null(), kept["uses"]["answer"].is_null()), (true, false));
    assert!(told(&fake).is_empty());
}

/* ------------------------------------------------------------ a question */

#[tokio::test]
async fn an_answer_ends_when_nobody_reads_it_and_is_counted_all_the_same() {
    // One sentence is whole, and more would come.
    let begun = TRUE_ONE.split_once("}],\"text\"").unwrap().0.to_string() + "}],\"text\":\"Rust was chosen.\"}";
    let mut fake = program(move |_| vec![head(200), says(&begun), Does::Waits]).await;
    let set = Set::new(fake.port, |_| {});
    set.put(&settings(fake.port, "own", json!({})));
    let place = set.write("Plan.md", RUST);
    let body = wish(json!({ "question": "What?", "passages": [place] }));
    let mut told = set.models().answer(set.asking(owner), set.state.vaults.primary(), &body).await.unwrap();
    for event in ["start", "sentence"] {
        let said = told.recv().await.unwrap().unwrap();
        assert!(String::from_utf8_lossy(&said).starts_with(&format!("event: {event}\n")), "{said:?}");
    }
    drop(told);
    fake.left.recv().await.unwrap();
    set.state.shutdown.cancel();
    set.models().close().await;
    let used = fs::read_to_string(set.home.path().join("own/models-use.json")).unwrap();
    assert!(used.contains("\"answer\"") && !used.contains("Rust"), "{used}");
}

#[tokio::test]
async fn whoever_goes_before_an_answer_has_begun_is_not_answered() {
    let fake = program(|_| answers(TRUE_ONE)).await;
    let set = Set::new(fake.port, |_| {});
    set.put(&settings(fake.port, "own", json!({})));
    let asking = set.asking(owner);
    asking.gone.cancel();
    let done = set.ask(asking, &[set.write("Plan.md", RUST)]).await;
    assert!(!matches!(&done, Ok(told) if told.contains("event: sentence")), "{done:?}");
    assert!(told(&fake).is_empty());
    assert!(set.models().jobs().all.is_empty());
}

/* ------------------------------------------------------------ what is running */

#[tokio::test]
async fn four_answers_run_at_a_time_and_two_pictures_or_recordings_beside_them() {
    let set = Set::new(1, |_| {});
    let read = Settings::read(settings(1, "own", json!({})).as_object().unwrap());
    let begin = |what, who: &str| {
        let (is, connection) = read.used(UseName::Answer).unwrap();
        set.models().begin(what, connection, is, &person(who)).map_err(|no| (no.status, no.headers))
    };
    let answer = Some(UseName::Answer);
    let full = || Some((429, vec![("retry-after", "5".to_string())]));
    let mut running: Vec<Job> = ["owner", "owner", "rina"].map(|who| begin(answer, who).unwrap()).into();
    assert_eq!(begin(answer, "owner").err(), full());
    running.push(begin(answer, "budi").unwrap());
    assert_eq!(begin(answer, "dewi").err(), full());
    let two = [begin(Some(UseName::Look), "owner").unwrap(), begin(Some(UseName::Listen), "owner").unwrap()];
    assert_eq!(begin(Some(UseName::Look), "rina").err(), full());
    // To try one is always possible.
    drop(begin(None, "owner").unwrap());
    drop((running.remove(0), two));
    begin(answer, "dewi").unwrap();
    begin(Some(UseName::Look), "rina").unwrap();
}

#[tokio::test]
async fn what_runs_ends_when_the_server_stops_and_nothing_begins_any_more() {
    let mut fake = program(|_| vec![head(200), says("some of it"), Does::Waits]).await;
    let set = Set::new(fake.port, |_| {});
    set.put(&settings(fake.port, "own", json!({})));
    let caller = owner();
    let running = set.models().run(wanted(&caller, UseName::Answer, text("x")), |_| set.state.shutdown.cancel());
    let (done, ()) = tokio::join!(running, async {
        fake.left.recv().await.unwrap();
        set.models().close().await;
    });
    assert_eq!(why(done), Why::Stopped);
    assert!(fs::read_to_string(set.home.path().join("own/models-use.json")).unwrap().contains("\"answer\""));
    let late = set.models().run(wanted(&caller, UseName::Answer, text("x")), |_| {}).await;
    assert_eq!(refusal(late), (503, STOPPING.into()));
    assert!(set.log.lock().unwrap().is_empty());
}

#[tokio::test]
async fn the_log_says_which_service_and_why_and_nothing_else() {
    let fake = program(|_| whole(401, "", "made-up-key-of-a-test is wrong")).await;
    let set = Set::new(fake.port, |_| {});
    set.put(&settings(fake.port, "claude", json!({})));
    assert_eq!(why(set.models().run(wanted(&owner(), UseName::Answer, text("quagga")), |_| {}).await), Why::Key);
    set.put(&settings(fake.port, "own", json!({})));
    assert_eq!(why(set.models().run(wanted(&owner(), UseName::Answer, text("quagga")), |_| {}).await), Why::Key);
    let wanted = ["models: Claude answered 401 (key)", "models: an own program answered 401 (key)"];
    assert_eq!(*set.log.lock().unwrap(), wanted);
}

/* ------------------------------------------------------------ the settings */

#[tokio::test]
async fn nobody_changes_them_who_is_not_the_owner_any_more_by_then() {
    let set = Set::new(1, |_| {});
    set.put(&settings(1, "own", json!({})));
    let before = set.kept();
    let done = set.models().change_settings(set.asking(|| person("rina")), &wish(json!({ "limit": 5000 }))).await;
    assert_eq!(refusal(done), (403, "Only the owner of this server can connect AI models.".into()));
    assert_eq!(set.kept(), before);
}

#[cfg(unix)]
#[tokio::test]
async fn the_owner_is_told_when_they_cannot_be_kept() {
    let set = Set::new(1, |_| {});
    let folder = set.home.path().join("own");
    // Nothing can be written there any more.
    let done = set.models().change(move |_, _| {
        fs::remove_dir_all(&folder).unwrap();
        fs::write(&folder, "").unwrap();
        Ok(())
    });
    assert_eq!(refusal(done.await), (500, "The settings were not kept: EEXIST.".into()));
}

#[tokio::test]
async fn a_service_is_asked_for_its_list_once_and_a_program_at_home_each_time() {
    let fake = fake_by(|request| match request.split(' ').nth(1).unwrap_or_default() {
        "/api/tags" => whole(404, "", ""),
        _ => json_of(json!({ "data": [{ "id": MODEL }] })),
    })
    .await;
    let set = Set::new(fake.port, |_| {});
    set.put(&settings(fake.port, "own", json!({})));
    for wanted in [1, 1] {
        let said = set.models().models_of("c-openai").await.unwrap();
        assert_eq!((said["models"][0]["id"].as_str(), fake.count()), (Some(MODEL), wanted));
    }
    for wanted in [3, 5] {
        set.models().models_of("c-own").await.unwrap();
        assert_eq!(fake.count(), wanted);
    }
    // Another key may see others.
    let wish = wish(json!({ "key": "another-made-up-key" }));
    set.models().change_connection(set.asking(owner), "c-openai", &wish).await.unwrap();
    assert_eq!(fake.count(), 6);
}

#[tokio::test]
async fn a_folder_is_kept_once_as_it_was_written_first() {
    let set = Set::new(1, |_| {});
    let keep = json!({ "keep": ["/Health/", "health", "Money\\Family", "Work", "HEALTH"] });
    set.models().change_settings(set.asking(owner), &wish(keep)).await.unwrap();
    let kept = set.kept()["keep"].clone();
    assert_eq!((kept.as_array().unwrap().len(), &kept[0], &kept[2]), (3, &json!("Health"), &json!("Work")));
}

#[tokio::test]
async fn without_a_file_there_are_none() {
    let state = Set::new(1, |models| models.file = None).state;
    assert!(!state.models.is_on());
    assert_eq!(state.models.may(&owner(), UseName::Answer).await.unwrap_err().status, 409);
    assert_eq!(state.models.about(UseName::Answer).await, None);
}

/* ------------------------------------------------------------ the commands */

#[tokio::test]
async fn a_program_at_home_is_asked_nothing_more_once_the_time_for_a_list_is_over() {
    let fake = fake_by(|request| match request.split(' ').nth(1).unwrap_or_default() {
        "/api/tags" => {
            let names = (0..400).map(|at| json!({ "name": format!("m-{at}") }));
            json_of(json!({ "models": names.collect::<Vec<_>>() }))
        }
        _ => vec![Does::Waits],
    })
    .await;
    let set = Set::new(fake.port, |models| models.waits.list.whole = Duration::from_millis(100));
    set.put(&settings(fake.port, "own", json!({})));
    let said = set.models().models_of("c-own").await.unwrap();
    assert_eq!(said["models"].as_array().unwrap().len(), 400);
    assert_eq!(told(&fake).len(), 4);
}

#[test]
fn the_commands_show_no_key_and_take_all_of_them_away() {
    let home = tempfile::tempdir().unwrap();
    let file = home.path().join("models.json");
    let none = Ok("No AI model is connected.".to_string());
    assert_eq!((list_models(None), list_models(Some(&file))), (none.clone(), none.clone()));
    assert_eq!((remove_models(None), remove_models(Some(&file))), (none.clone(), none.clone()));

    let mut said = settings(7, "own", json!({ "who": "everyone" }));
    said["uses"]["listen"] = Value::Null;
    said["connections"][0]["added"] = json!("2026-12-27");
    // It would move the cursor, or begin a line.
    said["connections"][1]["name"] = json!("Open\u{1b}[2J\nAI");
    said["connections"][2]["key"] = Value::Null;
    put(&file, &said);
    let list = list_models(Some(&file)).unwrap();
    assert!(!list.contains("made-up") && !list.contains('\u{1b}'), "{list}");
    let lines: Vec<&str> = list.lines().collect();
    assert_eq!(lines[0], format!("AI models in {}", file.display()));
    assert_eq!((lines[2], lines[4]), ("claude (claude), since 2026-12-27, with a key", "gemini (gemini)"));
    assert_eq!(lines[5], "own (own), at http://127.0.0.1:7, with a key");
    assert_eq!(
        lines[7..],
        [
            "answers: qwen3:8b of own",
            "pictures: qwen3:8b of own",
            "recordings: off",
            "Who may ask: everybody with an account",
        ]
    );

    let removed = remove_models(Some(&file)).unwrap();
    assert!(removed.starts_with("No AI model is connected any more. The keys were deleted"), "{removed}");
    assert!(!file.exists());
    // There may be keys in what nobody can read, too.
    fs::write(&file, "{").unwrap();
    assert!(list_models(Some(&file)).is_err());
    assert_eq!(remove_models(Some(&file)), Ok(removed));
    assert!(!file.exists());
    assert_eq!(fs::read_dir(home.path()).unwrap().count(), 0);
}

#[test]
fn files_with_keys_do_not_lie_among_the_notes() {
    let home = tempfile::tempdir().unwrap();
    let at = |path: &str| home.path().join(path);
    fs::create_dir_all(at("notes/.hidden")).unwrap();
    fs::create_dir_all(at("own")).unwrap();
    let refused = |file: &str, vault: &str| refuse_among_notes(&[at(file)], &[at("elsewhere"), at(vault)]);
    let sentence = Err("models.json must not lie in a notes folder, where others could read it. Choose another folder for the notes, or keep the accounts elsewhere with --accounts.".to_string());
    assert_eq!(refused("own/models.json", "notes"), Ok(()));
    assert_eq!(refused("notes/models.json", "notes"), sentence);
    assert_eq!(refused("notes/not/there/yet/models.json", "notes"), sentence);
    assert_eq!(refused("own/models.json", "."), sentence);
    // No vault knows those.
    assert_eq!(refused("notes/.hidden/models.json", "notes"), Ok(()));
    assert_eq!(refused("notes-2/models.json", "notes"), Ok(()));
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(at("notes"), at("way")).unwrap();
        assert_eq!(refused("way/models.json", "notes"), sentence);
        assert_eq!(refused("notes/models.json", "way"), sentence);
        fs::write(at("notes/real.json"), "").unwrap();
        std::os::unix::fs::symlink(at("notes/real.json"), at("own/models.json")).unwrap();
        assert_eq!(refused("own/models.json", "notes"), sentence);
    }
}
