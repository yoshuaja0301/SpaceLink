//! The meaning engine of this server, as a program of its own: for
//! `server/testing/meaningUnderTest.mjs`, which says what it is for.
//! `server/testing/meaningHost.mjs` is the same around the Node engine.
//!
//! `cargo build -p spacelink-server --example meaning_host`

use std::convert::Infallible;
use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use http_body_util::{BodyExt, Full};
use hyper::body::{Bytes, Incoming};
use hyper::service::service_fn;
use hyper::{Request, Response};
use hyper_util::rt::TokioIo;
use serde_json::{Value, json};
use spacelink_server::access::{Caller, Rules};
use spacelink_server::feed::VaultContext;
use spacelink_server::meaning::{Meaning, Model, Question, get_meaning, pieces, remove_meaning};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args[..] {
        ["--serve", vault, dir] => serve(vault.into(), dir.into()),
        ["--ask", folder] => ask(Path::new(folder)),
        ["--get-meaning", dir] => say(get_meaning(dir.into())),
        ["--remove-meaning", dir] => say(remove_meaning(dir.into())),
        _ => panic!("--serve <vault> <dir> | --ask <model folder> | --get-meaning <dir> | --remove-meaning <dir>"),
    }
}

/// A line of JSON for a line of JSON, about single texts.
fn ask(folder: &Path) {
    let model = Model::open(folder).unwrap_or_else(|error| panic!("{error}"));
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    for line in std::io::stdin().lock().lines() {
        let question: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let answer = match question["tokens"].as_str() {
            Some(text) => json!(model.tokens(text)),
            None => pieces(question["note"].as_str().unwrap())
                .iter()
                .map(|piece| json!([piece.line, &*piece.heading, &*piece.text]))
                .collect(),
        };
        writeln!(out, "{answer}").unwrap();
    }
}

fn say(answer: Result<String, String>) {
    match answer {
        Ok(sentence) => println!("{sentence}"),
        Err(sentence) => {
            eprintln!("{sentence}");
            std::process::exit(1);
        }
    }
}

/// One vault folder with nothing but `/api/meaning*` and `/api/health`, for
/// whoever `x-test-caller` names.
#[tokio::main]
async fn serve(vault: PathBuf, dir: PathBuf) {
    let context = VaultContext::new(vault);
    let meaning = Arc::new(Meaning::new(Some(dir)));
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    println!("{}", json!({ "spacelink": "ready", "url": format!("http://127.0.0.1:{port}/"), "port": port }));

    let (gone, mut over) = tokio::sync::oneshot::channel();
    // The leash the server itself has: whoever started this has gone.
    std::thread::spawn(move || {
        let _ = std::io::stdin().read_to_end(&mut Vec::new());
        let _ = gone.send(());
    });
    loop {
        let stream = tokio::select! {
            accepted = listener.accept() => accepted.unwrap().0,
            _ = &mut over => break,
        };
        let (context, meaning) = (Arc::clone(&context), Arc::clone(&meaning));
        tokio::spawn(async move {
            let service = service_fn(move |request| answer(request, Arc::clone(&context), Arc::clone(&meaning)));
            // Whoever hangs up in the middle is no fault of this program.
            let _ = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(stream), service).await;
        });
    }
    meaning.close();
    std::process::exit(0);
}

async fn answer(
    request: Request<Incoming>,
    context: Arc<VaultContext>,
    meaning: Arc<Meaning>,
) -> Result<Response<Full<Bytes>>, Infallible> {
    let (parts, body) = request.into_parts();
    let pathname = parts.uri.path();
    let reply = |status: u16, json: String| {
        Ok(Response::builder()
            .status(status)
            .header("content-type", "application/json")
            .body(Full::new(Bytes::from(json)))
            .unwrap())
    };
    if pathname == "/api/health" {
        return reply(200, json!({ "ok": true }).to_string());
    }
    let body = match body.collect().await {
        Ok(body) => body.to_bytes(),
        Err(error) => return reply(400, json!({ "error": error.to_string() }).to_string()),
    };
    let query: Vec<(String, String)> =
        url::form_urlencoded::parse(parts.uri.query().unwrap_or("").as_bytes()).into_owned().collect();
    let caller: Value = serde_json::from_str(parts.headers["x-test-caller"].to_str().unwrap()).unwrap();
    let caller = Caller {
        actor: serde_json::from_value(caller["actor"].clone()).unwrap(),
        rules: Rules::read(&caller["rules"]),
    };
    let question = Question { method: &parts.method, pathname, query: &query, body: &body };
    match meaning.handle(question, &context, &caller).await {
        Some(answer) => reply(answer.status, answer.json),
        None => reply(404, json!({ "error": format!("No such endpoint: {} {pathname}", parts.method) }).to_string()),
    }
}
