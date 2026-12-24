//! What both servers have to answer is in `server/testing/fixtures/meaning/`,
//! which `make.mjs` there makes. The rest is about disks, addresses and people.

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::AtomicUsize;

use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};

use super::files::ModelFile;
use super::index::{Made, make, vector};
use super::*;
use crate::access::Rules;
use crate::common::Actor;

const FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../server/testing/fixtures/meaning");
const TABLE: &str = words::TABLE;
const TOKENIZER: &str = words::TOKENIZER;

// ---------------------------------------------------------------------------
// The cases of both servers
// ---------------------------------------------------------------------------

/// A text, or parts of one with how often each is there.
#[derive(Deserialize)]
#[serde(untagged)]
enum Text {
    Whole(String),
    Parts(Vec<(String, usize)>),
}

impl Text {
    fn whole(&self) -> String {
        match self {
            Text::Whole(text) => text.clone(),
            Text::Parts(parts) => parts.iter().map(|(text, times)| text.repeat(*times)).collect(),
        }
    }
}

#[derive(Deserialize)]
struct Cases {
    tokens: Vec<TokensCase>,
    pieces: Vec<PiecesCase>,
    vectors: Vec<VectorCase>,
    vaults: Vec<VaultCase>,
}

#[derive(Deserialize)]
struct TokensCase {
    about: String,
    text: Text,
    ids: Vec<u32>,
}

#[derive(Deserialize)]
struct PiecesCase {
    about: String,
    text: Text,
    pieces: Vec<PieceCase>,
}

#[derive(Deserialize)]
struct PieceCase {
    line: usize,
    heading: Text,
    text: Text,
}

#[derive(Deserialize)]
struct VectorCase {
    about: String,
    text: Text,
    heading: Text,
    path: Text,
    vector: Option<Vec<i8>>,
}

#[derive(Deserialize)]
struct VaultCase {
    notes: Vec<NoteCase>,
    searches: Vec<SearchCase>,
    related: Vec<RelatedCase>,
}

#[derive(Deserialize)]
struct NoteCase {
    path: String,
    text: Text,
}

#[derive(Deserialize)]
struct SearchCase {
    query: String,
    hits: Vec<HitCase>,
}

#[derive(Deserialize)]
struct RelatedCase {
    path: String,
    hits: Vec<HitCase>,
}

#[derive(Deserialize)]
struct HitCase {
    path: String,
    #[serde(default = "one")]
    line: u32,
    score: f64,
    bits: String,
}

fn one() -> u32 {
    1
}

fn cases() -> Cases {
    serde_json::from_str(&fs::read_to_string(format!("{FIXTURE}/cases.json")).unwrap()).unwrap()
}

fn tiny() -> Model {
    Model::open(Path::new(FIXTURE)).unwrap()
}

#[test]
fn a_text_has_the_words_node_finds() {
    let model = tiny();
    for case in cases().tokens {
        assert_eq!(model.tokens(&case.text.whole()), case.ids, "{}", case.about);
    }
}

#[test]
fn a_note_has_the_pieces_node_cuts() {
    for case in cases().pieces {
        let is: Vec<_> =
            pieces(&case.text.whole()).into_iter().map(|p| (p.line, p.heading.to_string(), p.text)).collect();
        let should: Vec<_> = case.pieces.iter().map(|p| (p.line, p.heading.whole(), p.text.whole())).collect();
        assert_eq!(is.len(), should.len(), "{}", case.about);
        for (is, should) in is.iter().zip(&should) {
            assert!(is == should, "{}: {is:.300?} instead of {should:.300?}", case.about);
        }
    }
}

#[test]
fn a_piece_has_the_numbers_node_gives() {
    let model = tiny();
    let sum = |text: &Text| model.sum(&text.whole()).unwrap();
    for case in cases().vectors {
        let is = vector(sum(&case.text).as_deref(), sum(&case.heading).as_deref(), sum(&case.path).as_deref());
        assert_eq!(is, case.vector, "{}", case.about);
    }
}

#[test]
fn a_vault_gives_the_hits_node_gives_to_the_last_bit() {
    let model = tiny();
    for case in cases().vaults {
        let mut index = index::Index::default();
        for note in case.notes {
            let what = match make(&model, &note.path, &note.text.whole(), &|| false).unwrap() {
                Made::Note(note) => index::What::Note(note),
                _ => index::What::Nothing,
            };
            index.notes.insert(note.path.into(), index::Held { hash: "h".into(), what });
        }
        let same = |is: Vec<Hit>, should: Vec<HitCase>, about: &str| {
            let is: Vec<_> =
                is.iter().map(|h| (h.path.as_str(), h.line, format!("{:016x}", h.score.to_bits()))).collect();
            let rounds: Vec<_> = should.iter().map(|h| (h.path.as_str(), h.line, h.bits.clone())).collect();
            assert_eq!(is, rounds, "{about}");
            for hit in &should {
                let score = f64::from_bits(u64::from_str_radix(&hit.bits, 16).unwrap());
                assert_eq!(rounded(score), number_to_string(hit.score), "{about}");
            }
        };
        for case in case.searches {
            let sum = model.sum(&case.query).unwrap();
            let hits = vector(sum.as_deref(), None, None).map(|q| index.search(&q, 1_000, |_| true));
            same(hits.unwrap_or_default(), case.hits, &case.query);
        }
        for case in case.related {
            same(index.related(&case.path, 1_000, |_| true), case.hits, &case.path);
        }
    }
}

// ---------------------------------------------------------------------------
// A server with a vault, the tiny model, and somebody to fetch it from
// ---------------------------------------------------------------------------

struct Server {
    folder: tempfile::TempDir,
    context: Arc<VaultContext>,
    meaning: Meaning,
}

fn manifest() -> Manifest {
    let text = fs::read_to_string(format!("{FIXTURE}/manifest.json")).unwrap();
    Manifest { loopback: true, ..Manifest::read(&text).unwrap() }
}

fn owner() -> Caller {
    let (kind, via) = (ActorKind::Person, Some(Via::Token));
    Caller { actor: Actor { kind, id: "owner".into(), name: "Owner".into(), via, device: None }, rules: None }
}

/// Somebody with an account from whom a folder is hidden.
fn guest(hidden: &str) -> Caller {
    let actor = Actor { id: "7".into(), via: Some(Via::Account), ..owner().actor };
    Caller { actor, rules: Rules::read(&json!([{ "folder": hidden, "access": "none" }])) }
}

impl Server {
    fn new(manifest: Manifest) -> Server {
        let folder = tempfile::tempdir().unwrap();
        fs::create_dir(folder.path().join("vault")).unwrap();
        let context = VaultContext::new(folder.path().join("vault"));
        let meaning = Meaning::with(Some(Home::of(&folder.path().join("models"), manifest)));
        Server { folder, context, meaning }
    }

    fn with_model() -> Server {
        let server = Server::new(manifest());
        server.put_model();
        server
    }

    fn model(&self) -> PathBuf {
        self.folder.path().join("models/tiny-8")
    }

    fn put_model(&self) {
        fs::create_dir_all(self.model()).unwrap();
        for name in [TABLE, TOKENIZER] {
            fs::copy(format!("{FIXTURE}/{name}"), self.model().join(name)).unwrap();
        }
    }

    fn write(&self, path: &str, text: &str) {
        let file = self.context.root().join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
        self.meaning.changed(&self.context);
    }

    async fn ask(&self, caller: &Caller, method: Method, address: &str, body: &str) -> (u16, Value) {
        let (pathname, query) = address.split_once('?').unwrap_or((address, ""));
        let query: Vec<_> = url::form_urlencoded::parse(query.as_bytes()).into_owned().collect();
        let question = Question { method: &method, pathname, query: &query, body: body.as_bytes() };
        let answer = self.meaning.handle(question, &self.context, caller).await.unwrap();
        (answer.status, serde_json::from_str(&answer.json).unwrap())
    }

    async fn get(&self, caller: &Caller, address: &str) -> (u16, Value) {
        self.ask(caller, Method::GET, address, "").await
    }

    async fn turn(&self, on: bool) -> (u16, Value) {
        self.ask(&owner(), Method::POST, "/api/meaning", &json!({ "on": on }).to_string()).await
    }

    /// The paths of the hits, and whether they are complete.
    async fn found(&self, caller: &Caller, address: &str) -> (bool, Vec<String>) {
        let (status, answer) = self.get(caller, address).await;
        assert_eq!(status, 200, "{answer}");
        let paths = answer["hits"].as_array().unwrap().iter().map(|hit| hit["path"].as_str().unwrap().to_string());
        (answer["complete"].as_bool().unwrap(), paths.collect())
    }

    /// From here on an update of the index is under way that does not end.
    async fn hang(&self) {
        let look = self.meaning.engine.at_the_gate(|engine, home| engine.look(home));
        let Some(Found::Open(open)) = look.await else { panic!("no model") };
        open.vault(&self.context).hang();
    }

    /// Asks until the state is another one than `than`.
    async fn state_after(&self, than: &str) -> Value {
        for _ in 0..2_000 {
            let (status, state) = self.get(&owner(), "/api/meaning").await;
            assert_eq!(status, 200, "{state}");
            if state["state"] != than {
                return state;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("still {than}");
    }
}

fn error(sentence: &str) -> Value {
    json!({ "error": sentence })
}

/// Answers each request with what `answer` makes of its head, and hangs up.
/// Gives where it is, and the heads that came.
fn serve(answer: impl Fn(usize, &str, &mut TcpStream) + Send + 'static) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let heads = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&heads);
    std::thread::spawn(move || {
        for (at, stream) in listener.incoming().enumerate() {
            let mut stream = stream.unwrap();
            let mut head = String::new();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            while !head.ends_with("\r\n\r\n") && reader.read_line(&mut head).unwrap_or(0) > 0 {}
            seen.lock().unwrap().push(head.clone());
            answer(at, &head, &mut stream);
        }
    });
    (address, heads)
}

fn reply(to: &mut TcpStream, status: &str, headers: &str, body: &[u8]) {
    // Whoever has had enough hangs up, and that is what some of these are about.
    let _ = write!(to, "HTTP/1.1 {status}\r\nconnection: close\r\n{headers}\r\n").and_then(|()| to.write_all(body));
}

fn file_asked_for(head: &str) -> Vec<u8> {
    let name = head.split(' ').nth(1).unwrap().trim_start_matches('/');
    fs::read(format!("{FIXTURE}/{name}")).unwrap()
}

fn from_byte(head: &str) -> usize {
    let range = head.lines().find_map(|line| line.to_lowercase().strip_prefix("range: bytes=").map(str::to_string));
    range.map_or(0, |range| range.trim_end_matches('-').parse().unwrap())
}

/// As somebody well-behaved does.
fn send_file(head: &str, to: &mut TcpStream) {
    let (body, from) = (file_asked_for(head), from_byte(head));
    if from == 0 {
        return reply(to, "200 OK", &format!("content-length: {}\r\n", body.len()), &body);
    }
    let range = format!("content-range: bytes {from}-{}/{}\r\n", body.len() - 1, body.len());
    reply(to, "206 Partial Content", &range, &body[from..]);
}

fn from(address: &str) -> Manifest {
    let mut manifest = manifest();
    for file in &mut manifest.files {
        file.url = format!("{address}/{}", file.name);
    }
    manifest
}

const NOT_FETCHED: &str =
    "The model could not be fetched from huggingface.co. Check the internet connection and try again.";
const NOT_EXPECTED: &str = "What arrived is not the expected model, so it was thrown away. Try again.";

// ---------------------------------------------------------------------------
// Getting it
// ---------------------------------------------------------------------------

#[tokio::test]
async fn it_is_fetched_when_the_owner_says_so_and_deleted_too() {
    let (address, heads) = serve(|_, head, to| send_file(head, to));
    let server = Server::new(from(&address));
    server.write("Secret name.md", "Mobil rusak");
    let off = json!({ "state": "off", "model": "tiny-8", "licence": "MIT", "from": "huggingface.co", "bytes": 3070,
        "mayChange": true });
    assert_eq!(server.get(&owner(), "/api/meaning").await, (200, off.clone()));
    let is_off = (409, error("Search by meaning is off on this server."));
    assert_eq!(server.get(&owner(), "/api/meaning/search?q=mobil").await, is_off);
    assert!(heads.lock().unwrap().is_empty(), "nobody asked for it yet");

    let (status, state) = server.turn(true).await;
    assert_eq!((status, state["state"].as_str()), (202, Some("downloading")), "{state}");
    assert!(state["received"].is_number());
    server.state_after("downloading").await;
    assert_eq!(server.found(&owner(), "/api/meaning/search?q=mobil").await, (true, vec!["Secret name.md".into()]));
    let (_, state) = server.get(&owner(), "/api/meaning").await;
    assert_eq!((&state["state"], &state["indexed"], &state["total"]), (&json!("ready"), &json!(1), &json!(1)));
    let mut there: Vec<_> = fs::read_dir(server.model()).unwrap().map(|file| file.unwrap().file_name()).collect();
    there.sort();
    assert_eq!(there, [TABLE, TOKENIZER], "no lock and no part of a file is left");
    assert_eq!(server.turn(true).await.0, 200, "it is there already");

    let told = heads.lock().unwrap().join("\n").to_lowercase();
    assert_eq!(told.matches("get /").count(), 2);
    assert!(told.contains("user-agent: spacelink\r\n") && told.contains("accept-encoding: identity\r\n"), "{told}");
    assert!(!told.contains("secret") && !told.contains("cookie") && !told.contains("authorization"), "{told}");

    assert_eq!(server.turn(false).await, (200, off));
    assert_eq!(fs::read_dir(server.folder.path().join("models")).unwrap().count(), 0);
    assert_eq!(server.get(&owner(), "/api/meaning/search?q=mobil").await, is_off);
    assert_eq!(server.turn(false).await.0, 200, "off is off");
}

/// Fetches from `answer`, and gives the outcome, the heads and the folder.
fn fetched(
    answer: impl Fn(usize, &str, &mut TcpStream) + Send + 'static,
) -> (Result<(), Problem>, Vec<String>, tempfile::TempDir) {
    let folder = tempfile::tempdir().unwrap();
    let (address, heads) = serve(answer);
    let outcome = fetch::fetch(folder.path(), &from(&address), &AtomicU64::new(0), &CancellationToken::new());
    let heads = heads.lock().unwrap().clone();
    (outcome, heads, folder)
}

fn is_whole(folder: &Path) -> bool {
    files::open(folder, &manifest()).is_ok()
}

#[test]
fn a_download_that_breaks_off_goes_on_where_it_was() {
    let (outcome, heads, folder) = fetched(|at, head, to| match at {
        0 => reply(to, "200 OK", "content-length: 779\r\n", &file_asked_for(head)[..300]),
        1 => reply(to, "206 Partial Content", "content-range: bytes 300-778/779\r\n", &file_asked_for(head)[300..500]),
        _ => send_file(head, to),
    });
    assert_eq!(outcome, Ok(()));
    assert_eq!(heads.iter().map(|head| from_byte(head)).collect::<Vec<_>>(), [0, 300, 500, 0]);
    assert!(is_whole(folder.path()));
}

#[test]
fn a_part_that_does_not_fit_is_begun_anew() {
    for (status, headers) in [
        ("206 Partial Content", "content-range: bytes 0-778/779\r\n"),
        ("206 Partial Content", ""),
        ("416 Range Not Satisfiable", "content-length: 0\r\n"),
    ] {
        let (outcome, heads, folder) = fetched(move |at, head, to| match at {
            0 => reply(to, "200 OK", "content-length: 779\r\n", &file_asked_for(head)[..300]),
            1 => reply(to, status, headers, b"????"),
            _ => send_file(head, to),
        });
        assert_eq!(outcome, Ok(()), "{status} {headers}");
        assert_eq!(heads.iter().map(|head| from_byte(head)).collect::<Vec<_>>(), [0, 300, 0, 0]);
        assert!(is_whole(folder.path()));
    }
    // Whoever knows nothing of parts sends all of it again.
    let (outcome, ..) = fetched(|at, head, to| {
        let body = file_asked_for(head);
        reply(to, "200 OK", "", if at == 0 { &body[..300] } else { &body });
    });
    assert_eq!(outcome, Ok(()));
}

#[test]
fn it_is_given_up_after_five_tries() {
    let (outcome, heads, folder) = fetched(|_, _, _| ());
    assert_eq!(outcome, Err(Problem::new(NOT_FETCHED)));
    assert_eq!(heads.len(), 5);
    assert!(!folder.path().join("lock").exists());

    // One that says nothing at all counts as well.
    let folder = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let silent = from(&format!("http://{}", listener.local_addr().unwrap()));
    let began = std::time::Instant::now();
    let outcome = fetch::fetch(folder.path(), &silent, &AtomicU64::new(0), &CancellationToken::new());
    assert_eq!(outcome, Err(Problem::new(NOT_FETCHED)));
    assert!(began.elapsed() < Duration::from_secs(10));
}

#[test]
fn what_is_not_the_model_is_thrown_away() {
    let (wrong, _, folder) = fetched(|_, head, to| {
        let mut body = file_asked_for(head);
        body[400] ^= 1;
        reply(to, "200 OK", "", &body);
    });
    assert_eq!(wrong, Err(Problem::new(NOT_EXPECTED)));
    assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 0);

    let (endless, _, folder) = fetched(|_, _, to| {
        let _ = write!(to, "HTTP/1.1 200 OK\r\n\r\n");
        while to.write_all(&[0; 4096]).is_ok() {}
    });
    assert_eq!(endless, Err(Problem::new(NOT_EXPECTED)));
    assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 0);
}

/// Nothing of it reaches whoever waits, so only hanging up ends it.
#[test]
fn an_answer_that_never_comes_to_the_point_is_not_listened_to_for_ever() {
    let ended = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&ended);
    let (outcome, _, _folder) = fetched(move |_, _, to| {
        let _ = write!(to, "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n0\r\n");
        while to.write_all(b"a: b\r\n").is_ok() {
            std::thread::sleep(Duration::from_millis(1));
        }
        count.fetch_add(1, Ordering::Relaxed);
    });
    assert_eq!(outcome, Err(Problem::new(NOT_FETCHED)));
    let until = std::time::Instant::now() + Duration::from_secs(5);
    while ended.load(Ordering::Relaxed) < 5 && std::time::Instant::now() < until {
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(ended.load(Ordering::Relaxed), 5);
}

#[test]
fn another_answer_ends_it_at_once() {
    for status in [204, 401, 404, 500] {
        let (outcome, heads, _) = fetched(move |_, _, to| reply(to, &format!("{status} Oh"), "", b""));
        let sentence = format!("huggingface.co answered {status} instead of the model.");
        assert_eq!((outcome, heads.len()), (Err(Problem::new(sentence)), 1));
    }
}

#[test]
fn it_is_sent_on_five_times_and_only_to_where_it_may_go() {
    let hops = |most: usize| {
        fetched(move |at, head, to| {
            if head.starts_with("GET /model") && at < most {
                return reply(to, "302 Found", &format!("location: /{TABLE}?{at}\r\ncontent-length: 0\r\n"), b"");
            }
            let bare = head.replacen(&format!("?{}", at.saturating_sub(1)), "", 1);
            send_file(&bare, to);
        })
    };
    let (outcome, heads, _) = hops(5);
    assert_eq!((outcome, heads.len()), (Ok(()), 7));
    let (outcome, heads, _) = hops(6);
    assert_eq!((outcome, heads.len()), (Err(Problem::new("huggingface.co answered 302 instead of the model.")), 6));

    let (other, reached) = serve(|_, _, _| ());
    for to in
        [&other.replace("127.0.0.1", "localhost"), &other.replace("http", "ftp"), "file:///etc/passwd", "http://[::1"]
    {
        let to = to.to_string();
        let (outcome, heads, _) =
            fetched(move |_, _, stream| reply(stream, "307 Go", &format!("location: {to}\r\n"), b""));
        let sentence = "huggingface.co answered 307 instead of the model.";
        assert_eq!((outcome, heads.len()), (Err(Problem::new(sentence)), 1));
    }
    assert!(reached.lock().unwrap().is_empty());

    // Outside of tests not even this PC is asked without encryption.
    let folder = tempfile::tempdir().unwrap();
    let strict = Manifest { loopback: false, ..from(&other) };
    let outcome = fetch::fetch(folder.path(), &strict, &AtomicU64::new(0), &CancellationToken::new());
    assert_eq!(outcome, Err(Problem::new(NOT_FETCHED)));
    assert!(reached.lock().unwrap().is_empty());
}

#[tokio::test]
async fn turning_it_off_stops_a_download() {
    let (address, _) = serve(|_, _, to| {
        reply(to, "200 OK", "content-length: 779\r\n", &[7; 100]);
        std::thread::sleep(Duration::from_secs(20));
    });
    let server = Server::new(from(&address));
    assert_eq!(server.turn(true).await.0, 202);
    for _ in 0..200 {
        if server.get(&owner(), "/api/meaning").await.1["received"] == 100 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let (_, state) = server.get(&owner(), "/api/meaning").await;
    assert_eq!((&state["state"], &state["received"]), (&json!("downloading"), &json!(100)));
    let began = Instant::now();
    let (status, state) = server.turn(false).await;
    assert_eq!((status, &state["state"]), (200, &json!("off")));
    assert!(began.elapsed() < Duration::from_secs(2));
    assert!(!server.model().exists());
}

#[test]
fn only_one_fetches_and_whoever_has_gone_does_not_count() {
    let (address, heads) = serve(|_, head, to| send_file(head, to));
    let folder = tempfile::tempdir().unwrap();
    let lock = folder.path().join("lock");
    let fetch = || fetch::fetch(folder.path(), &from(&address), &AtomicU64::new(0), &CancellationToken::new());
    let busy = Err(Problem::new("The model is already being fetched."));
    let put = |holder: Value, age: Duration| {
        fs::write(&lock, holder.to_string()).unwrap();
        let at = std::time::SystemTime::now() - age;
        fs::File::options().write(true).open(&lock).unwrap().set_modified(at).unwrap();
    };
    let now = Duration::ZERO;
    let elsewhere = json!({ "pid": 1, "host": "another-pc", "id": "x" });

    put(elsewhere.clone(), now);
    assert_eq!(fetch(), busy);
    fs::write(&lock, "").unwrap();
    assert_eq!(fetch(), busy, "whoever made it may be about to write it");
    assert!(heads.lock().unwrap().is_empty());

    put(elsewhere.clone(), Duration::from_secs(50));
    assert_eq!(fetch(), busy);
    put(elsewhere, Duration::from_secs(70));
    assert_eq!(fetch(), Ok(()));
    assert!(!lock.exists());

    // As a container that was started again finds it.
    fs::remove_file(folder.path().join(TABLE)).unwrap();
    put(json!({ "pid": std::process::id(), "host": fetch::host_name(), "id": "from before" }), now);
    assert_eq!(fetch(), Ok(()));

    #[cfg(unix)]
    {
        let mut gone = std::process::Command::new("true").spawn().unwrap();
        gone.wait().unwrap();
        fs::remove_file(folder.path().join(TABLE)).unwrap();
        put(json!({ "pid": gone.id(), "host": fetch::host_name(), "id": "x" }), now);
        assert_eq!(fetch(), Ok(()));
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_folder_that_refuses_is_named_to_the_owner_alone() {
    let (address, _) = serve(|_, head, to| send_file(head, to));
    let server = Server::new(from(&address));
    // A file where the folder should be: not even root may make one there.
    fs::write(server.folder.path().join("models"), "").unwrap();
    assert_eq!(server.turn(true).await.0, 202);
    let state = server.state_after("downloading").await;
    let folder = server.model();
    let sentence = format!("The model could not be saved in {} (ENOTDIR).", folder.display());
    assert_eq!((&state["state"], &state["error"]), (&json!("failed"), &json!(sentence)));
    let (_, state) = server.get(&guest("Private"), "/api/meaning").await;
    assert_eq!(state["error"], "The model could not be saved (ENOTDIR).");
    let (status, answer) = server.get(&guest("Private"), "/api/meaning/search?q=x").await;
    let sentence = "Search by meaning is not working: The model could not be saved (ENOTDIR).";
    assert_eq!((status, answer), (503, error(sentence)));
}

// ---------------------------------------------------------------------------
// The files
// ---------------------------------------------------------------------------

#[tokio::test]
async fn damaged_files_are_not_used_until_there_are_others() {
    let server = Server::with_model();
    let table = server.model().join(TABLE);
    let mut bytes = fs::read(&table).unwrap();
    bytes[300] ^= 1;
    fs::write(&table, &bytes).unwrap();
    let failed =
        "Search by meaning is not working: The model's files are damaged. Turn search by meaning off and on again.";
    for _ in 0..2 {
        assert_eq!(server.get(&owner(), "/api/meaning/search?q=x").await, (503, error(failed)));
    }
    // Put there by hand.
    fs::remove_file(&table).unwrap();
    assert_eq!(server.get(&owner(), "/api/meaning").await.1["state"], "off");
    server.put_model();
    assert_eq!(server.found(&owner(), "/api/meaning/search?q=x").await, (true, vec![]));
    fs::remove_file(&table).unwrap();
    assert_eq!(server.get(&owner(), "/api/meaning/search?q=x").await.0, 409, "deleted by another program");
}

#[test]
fn a_model_that_was_made_up_is_refused() {
    let folder = tempfile::tempdir().unwrap();
    let words = fs::read(format!("{FIXTURE}/{TOKENIZER}")).unwrap();
    let table = fs::read(format!("{FIXTURE}/{TABLE}")).unwrap();
    let opened = |words: &[u8], table: &[u8]| {
        fs::write(folder.path().join(TOKENIZER), words).unwrap();
        fs::write(folder.path().join(TABLE), table).unwrap();
        Model::open(folder.path())
    };
    assert!(opened(&words, &table).is_ok());
    assert!(opened(b"{}", &table).is_err());
    assert!(opened(b"\xff", &table).is_err());
    assert!(opened(&words, b"").is_err());
    assert!(opened(&words, &table[..table.len() - 1]).is_err());
    assert!(opened(&words, &[&u64::MAX.to_le_bytes()[..], &table[8..]].concat()).is_err());
    let with_header = |header: Value| {
        let header = header.to_string();
        [&(header.len() as u64).to_le_bytes()[..], header.as_bytes(), &[1; 600]].concat()
    };
    for (dtype, shape, at) in [
        ("F32", json!([75, 8]), 0u64),
        ("I8", json!([75, 0]), 0),
        ("I8", json!([3, 8]), 0),
        ("I8", json!([u64::MAX, 8]), 0),
        ("I8", json!([1u64 << 61, 1u64 << 61]), 0),
        ("I8", json!([75, 8]), u64::MAX),
        ("I8", json!([75]), 0),
    ] {
        let header = json!({ "embeddings": { "dtype": dtype, "shape": shape, "data_offsets": [at, 600] } });
        assert!(opened(&words, &with_header(header.clone())).is_err(), "{header}");
    }
}

#[test]
fn a_list_of_files_leads_nowhere_else() {
    let text = fs::read_to_string(format!("{FIXTURE}/manifest.json")).unwrap();
    assert!(Manifest::read(&text).is_ok());
    for id in ["", "..", "../x", "/etc", "a/b", "a\\b", "C:", ".hidden"] {
        assert!(Manifest::read(&text.replace("tiny-8", &id.replace('\\', "\\\\"))).is_err(), "{id}");
    }
    assert!(Manifest::read(&text.replace(TOKENIZER, "../x")).is_err());
    let ModelFile { bytes, url, .. } = &Manifest::built_in().files[0];
    assert!(*bytes == 64_000_088 && url.starts_with("https://"));
}

#[test]
fn a_row_is_not_read_once_the_model_was_let_go_of() {
    let model = tiny();
    assert!(model.sum("mobil").unwrap().is_some());
    model.close();
    assert!(model.sum("mobil").is_ok(), "that one is known");
    assert!(model.sum("rusak").is_err());
}

// ---------------------------------------------------------------------------
// The answers
// ---------------------------------------------------------------------------

#[tokio::test]
async fn what_is_asked_wrongly_is_told_so() {
    let server = Server::with_model();
    server.write("a.md", "Mobil");
    let say = "Say what to look for, as ?q=...";
    let limit = "limit must be a whole number from 1 to 200.";
    for (address, status, sentence) in [
        ("search", 400, say),
        ("search?q=%20%0A%C2%A0", 400, say),
        ("search?q=x&limit=", 400, limit),
        ("search?q=x&limit=0", 400, limit),
        ("search?q=x&limit=201", 400, limit),
        ("search?q=x&limit=+1", 400, limit),
        ("search?q=x&limit=1.0", 400, limit),
        ("search?q=x&limit=99999999999999999999", 400, limit),
        ("related?path=photo.png", 400, "\"photo.png\" is not a note."),
        ("related?path=b.md", 404, "\"b.md\" is not in the vault."),
    ] {
        let answer = server.get(&owner(), &format!("/api/meaning/{address}")).await;
        assert_eq!(answer, (status, error(sentence)), "{address}");
    }
    for path in ["", "../a.md", "/etc/passwd.md", "a%00.md"] {
        assert_eq!(server.get(&owner(), &format!("/api/meaning/related?path={path}")).await.0, 400, "{path}");
    }
    let sentence = "Send {\"on\":true} or {\"on\":false}.";
    let long = format!("{{\"on\":true,\"x\":\"{}\"}}", "x".repeat(1_000));
    for body in ["", "null", "[true]", "{\"on\":1}", "{\"on\":\"true\"}", &"[".repeat(900), &long] {
        assert_eq!(server.ask(&owner(), Method::POST, "/api/meaning", body).await, (400, error(sentence)), "{body}");
    }
    let nothing = Question { method: &Method::DELETE, pathname: "/api/meaning", query: &[], body: b"" };
    assert!(server.meaning.handle(nothing, &server.context, &owner()).await.is_none());
}

#[tokio::test]
async fn only_the_owner_turns_it_on_or_off() {
    let server = Server::with_model();
    let refused = (403, error("Only the owner of this server can turn search by meaning on or off."));
    let someone =
        |kind, id: &str, via| Caller { actor: Actor { kind, id: id.into(), via, ..owner().actor }, rules: None };
    for caller in [
        guest("Private"),
        someone(ActorKind::Ai, "owner", Some(Via::Token)),
        someone(ActorKind::Person, "owner", None),
        someone(ActorKind::Person, "7", Some(Via::Account)),
    ] {
        for body in ["{\"on\":false}", "nonsense"] {
            assert_eq!(server.ask(&caller, Method::POST, "/api/meaning", body).await, refused);
        }
        assert_eq!(server.get(&caller, "/api/meaning").await.1["mayChange"], false);
    }
    assert!(server.model().exists());

    let without = Meaning::new(None);
    let body = b"{\"on\":true}";
    let question = Question { method: &Method::POST, pathname: "/api/meaning", query: &[], body };
    assert_eq!(without.handle(question, &server.context, &owner()).await.unwrap().status, 403);
}

#[tokio::test]
async fn a_hidden_note_is_as_if_it_were_not_there() {
    let server = Server::with_model();
    for (path, text) in [("Private/x.md", "mobil rusak"), ("a.md", "mobil servis"), ("b.md", "kunci rumah")] {
        server.write(path, text);
    }
    let guest = guest("Private");
    let (complete, all) = server.found(&owner(), "/api/meaning/search?q=mobil%20rusak").await;
    assert_eq!((complete, all[0].as_str(), all.len()), (true, "Private/x.md", 3));
    // It takes nobody's place among the first.
    let (_, first) = server.found(&guest, "/api/meaning/search?q=mobil%20rusak&limit=1").await;
    assert_eq!(first, [all[1].clone()]);
    let (_, related) = server.found(&guest, "/api/meaning/related?path=a.md").await;
    assert_eq!(related, ["b.md"]);
    let gone = (404, error("\"Private/x.md\" is not in the vault."));
    assert_eq!(server.get(&guest, "/api/meaning/related?path=Private/x.md").await, gone);
    let (_, state) = server.get(&guest, "/api/meaning").await;
    assert!(state["state"] == "ready" && state.get("total").is_none() && state.get("indexed").is_none(), "{state}");
}

#[tokio::test]
async fn a_hidden_note_is_told_by_nothing_while_the_vault_is_being_read() {
    let server = Server::with_model();
    server.write("a.md", "mobil");
    server.write("Private/x.md", "mobil");
    server.hang().await;
    let guest = guest("Private");
    for path in ["Private/x.md", "Private/none.md", "none.md", "a.md"] {
        let began = Instant::now();
        let answer = server.found(&guest, &format!("/api/meaning/related?path={path}")).await;
        assert_eq!(answer, (false, vec![]), "{path}");
        assert!(began.elapsed() > Duration::from_millis(1_800), "{path}");
    }
}

/// On a drive that does not answer each look would keep a thread for good.
#[tokio::test]
async fn the_folder_is_not_looked_at_again_while_the_vault_is_being_read() {
    let server = Server::with_model();
    server.hang().await;
    fs::remove_dir(server.context.root()).unwrap();
    let (status, state) = server.get(&owner(), "/api/meaning").await;
    assert_eq!((status, &state["state"]), (200, &json!("building")));
}

#[tokio::test]
async fn it_follows_the_notes() {
    let server = Server::with_model();
    let mobil = "/api/meaning/search?q=mobil";
    assert_eq!(server.found(&owner(), mobil).await, (true, vec![]));
    server.write("a.md", "Mobil");
    assert_eq!(server.found(&owner(), mobil).await, (true, vec!["a.md".into()]));
    let hash = hex::encode(Sha256::digest("Mobil"));
    assert_eq!(server.get(&owner(), mobil).await.1["hits"][0]["hash"], json!(hash));
    fs::rename(server.context.root().join("a.md"), server.context.root().join("b.md")).unwrap();
    server.meaning.changed(&server.context);
    assert_eq!(server.found(&owner(), mobil).await, (true, vec!["b.md".into()]));
    // Another program tells nobody.
    fs::write(server.context.root().join("c.md"), "Mobil").unwrap();
    tokio::time::sleep(Duration::from_millis(2_100)).await;
    assert_eq!(server.found(&owner(), mobil).await.1.len(), 2);
}

#[tokio::test]
async fn a_vault_that_has_gone_is_said_to_be_and_comes_back() {
    let server = Server::with_model();
    server.write("a.md", "Mobil");
    let (vault, away) = (server.context.root().to_path_buf(), server.folder.path().join("away"));
    let mobil = "/api/meaning/search?q=mobil";
    server.found(&owner(), mobil).await;
    fs::rename(&vault, &away).unwrap();
    server.meaning.changed(&server.context);
    assert_eq!(server.get(&owner(), mobil).await.0, 503);
    assert_eq!(server.get(&owner(), "/api/meaning").await.0, 503);
    fs::rename(&away, &vault).unwrap();
    assert_eq!(server.found(&owner(), mobil).await, (true, vec!["a.md".into()]));
}

#[tokio::test]
async fn what_there_is_no_room_for_is_left_out_and_said_to_be() {
    let server = Server::with_model();
    let blocks = |times: usize| "mobil\n\n".repeat(times);
    let set_age = |path: &str, seconds: u64| {
        let at = std::time::SystemTime::now() - Duration::from_secs(seconds);
        fs::File::options().write(true).open(server.context.root().join(path)).unwrap().set_modified(at).unwrap();
    };
    for (path, times, age) in [("new.md", 999, 10), ("Big/middle.md", 1_002, 20), ("old.md", 999, 30)] {
        server.write(path, &blocks(times));
        set_age(path, age);
    }
    let mobil = "/api/meaning/search?q=mobil";
    assert_eq!(server.found(&owner(), mobil).await, (false, vec!["new.md".into(), "old.md".into()]));
    assert!(server.found(&guest("Big"), mobil).await.0, "nothing of theirs is missing");
    assert_eq!(server.found(&owner(), "/api/meaning/related?path=Big/middle.md").await, (false, vec![]));

    // Changed, it is the one that stays.
    set_age("Big/middle.md", 0);
    server.write("tiny.md", "mobil");
    let (complete, mut found) = server.found(&owner(), mobil).await;
    found.sort();
    assert_eq!((complete, found), (false, vec!["Big/middle.md".into(), "tiny.md".into()]));
    // And with room again everything is there.
    server.write("Big/middle.md", "mobil");
    assert_eq!(server.found(&owner(), mobil).await.1.len(), 4);
}

#[tokio::test]
async fn after_it_was_closed_nothing_begins() {
    let server = Server::with_model();
    server.write("a.md", "Mobil");
    server.found(&owner(), "/api/meaning/search?q=mobil").await;
    server.meaning.close();
    let stopping = (503, error("Search by meaning is not working: the server is stopping."));
    assert_eq!(server.get(&owner(), "/api/meaning/search?q=mobil").await, stopping);
    assert_eq!(server.turn(true).await, stopping);
    assert_eq!(server.turn(false).await, stopping);
    assert!(server.model().exists());
}

#[tokio::test]
async fn many_ask_and_it_is_read_once() {
    let server = Arc::new(Server::with_model());
    for at in 0..300 {
        server.write(&format!("{at}.md"), "mobil rusak");
    }
    let wrong = Arc::new(AtomicUsize::new(0));
    let asking: Vec<_> = (0..40)
        .map(|_| {
            let (server, wrong) = (Arc::clone(&server), Arc::clone(&wrong));
            tokio::spawn(async move {
                if server.found(&owner(), "/api/meaning/search?q=mobil&limit=200").await.1.len() != 200 {
                    wrong.fetch_add(1, Ordering::Relaxed);
                }
            })
        })
        .collect();
    for one in asking {
        one.await.unwrap();
    }
    assert_eq!(wrong.load(Ordering::Relaxed), 0);
}

/// What takes for ever when some step looks at all the rest again.
#[test]
fn a_note_made_to_take_long_does_not() {
    let model = tiny();
    let most = pieces::LONGEST_NOTE;
    let of = |part: &str| part.repeat(most / part.len() + 1);
    let began = std::time::Instant::now();
    for (about, text) in [
        ("addresses", of("https://a ")),
        ("addresses that end at once", of("http://")),
        ("one line", of("x ")),
        ("one word", of("x")),
        ("a heading of spaces and signs", format!("# {}", of("# "))),
        ("a long heading over many blocks", format!("# {}\n{}", "mobil ".repeat(90_000), "a\n\n".repeat(150_000))),
        ("one mark on another", of("\u{301}\u{316}")),
        ("whole words that nearly are", of("日")),
        ("line ends", of("\n")),
        ("fences", of("```\n")),
        ("nothing but zeros", of("\0")),
    ] {
        make(&model, "a.md", &text, &|| false).unwrap();
        assert!(began.elapsed() < Duration::from_secs(60), "{about}");
    }
}
