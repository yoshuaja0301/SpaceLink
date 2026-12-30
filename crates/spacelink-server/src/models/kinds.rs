//! What each service, and a program at home, is sent, what it says when nothing
//! comes of it, and the models it has.
//!
//! What a service writes about an error is never passed on, and never written down:
//! it may hold a part of the key or of the notes. The status and the codes beside it
//! say enough. `server/modelKinds.mjs` is the same in Node, and
//! `server/testing/fixtures/model-streams.json` and `model-errors.json` are what
//! both are held to.

use base64::prelude::{BASE64_STANDARD, Engine as _};
use bytes::Bytes;
use hyper::{HeaderMap, Method};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::ask::with_form;
use crate::common::js::parse_json;
use crate::common::util::random_hex;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Claude,
    Openai,
    Gemini,
    /// A program somebody runs at home.
    Own,
}

/// A service on the internet: what people call it, whose it is, and where it is.
#[derive(Debug, Clone, Copy)]
pub struct Service {
    pub service: &'static str,
    pub company: &'static str,
    pub host: &'static str,
}

impl Kind {
    pub fn of(word: &str) -> Option<Kind> {
        match word {
            "claude" => Some(Kind::Claude),
            "openai" => Some(Kind::Openai),
            "gemini" => Some(Kind::Gemini),
            "own" => Some(Kind::Own),
            _ => None,
        }
    }

    pub fn word(self) -> &'static str {
        match self {
            Kind::Claude => "claude",
            Kind::Openai => "openai",
            Kind::Gemini => "gemini",
            Kind::Own => "own",
        }
    }

    /// `None` for a program at home.
    pub fn service(self) -> Option<Service> {
        let (service, company, host) = match self {
            Kind::Claude => ("Claude", "Anthropic", "api.anthropic.com"),
            Kind::Openai => ("OpenAI", "OpenAI", "api.openai.com"),
            Kind::Gemini => ("Gemini", "Google", "generativelanguage.googleapis.com"),
            Kind::Own => return None,
        };
        Some(Service { service, company, host })
    }
}

/// What went wrong, in one word.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Why {
    Key,
    Money,
    Day,
    Rights,
    Workspace,
    Model,
    Long,
    Wrong,
    Busy,
    Away,
    Slow,
    Refused,
    Stopped,
    Room,
    Broken,
    Disk,
}

impl Why {
    pub fn word(self) -> &'static str {
        match self {
            Why::Key => "key",
            Why::Money => "money",
            Why::Day => "day",
            Why::Rights => "rights",
            Why::Workspace => "workspace",
            Why::Model => "model",
            Why::Long => "long",
            Why::Wrong => "wrong",
            Why::Busy => "busy",
            Why::Away => "away",
            Why::Slow => "slow",
            Why::Refused => "refused",
            Why::Stopped => "stopped",
            Why::Room => "room",
            Why::Broken => "broken",
            Why::Disk => "disk",
        }
    }

    /// Whether something that waits in line may ask once more later, by itself. Never
    /// what costs money and does not change by waiting.
    pub fn may_pass(self) -> bool {
        matches!(self, Why::Day | Why::Busy | Why::Away | Why::Slow | Why::Disk)
    }
}

// ------------------------------------------------------------ what is sent

/// A piece of a question.
#[derive(Debug, Clone)]
pub enum Part {
    Text(String),
    Image { mime: String, bytes: Bytes },
}

/// What a model is asked.
#[derive(Debug, Clone, Default)]
pub struct Asked {
    pub key: Option<String>,
    pub model: String,
    pub system: String,
    pub parts: Vec<Part>,
    /// The form the answer is to have, as a JSON schema.
    pub schema: Option<String>,
    /// Tokens for the answer.
    pub most: usize,
    /// It can be told to think less.
    pub effort: bool,
}

/// What is known of a connection only since it was asked.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Learnt {
    /// The program does not know how it is told not to think.
    pub thinks: bool,
    /// The program does not know what a form is.
    pub plain: bool,
    /// No other model may take over.
    pub alone: bool,
}

/// One request, but for where it goes.
#[derive(Debug, Clone)]
pub struct Sent {
    pub method: Method,
    pub path: String,
    pub headers: Vec<(&'static str, String)>,
    pub body: Bytes,
}

/// With their key, if there is one.
pub fn headers_for(kind: Kind, key: Option<&str>) -> Vec<(&'static str, String)> {
    let mut headers = vec![("user-agent", "SpaceLink".to_string())];
    let given = || key.unwrap_or_default().to_string();
    match kind {
        Kind::Claude => {
            headers.push(("x-api-key", given()));
            headers.push(("anthropic-version", "2026-10-21".to_string()));
        }
        Kind::Gemini => headers.push(("x-goog-api-key", given())),
        Kind::Openai | Kind::Own => {
            headers.extend(key.filter(|key| !key.is_empty()).map(|key| ("authorization", format!("Bearer {key}"))));
        }
    }
    headers
}

/// Whether the service can have another model answer when this one declines.
#[rustfmt::skip]
pub fn can_take_over(model: &str) -> bool {
    let has_another = [
        "opus-5", "opus-5-5", "opus-5-6", "sonnet-5-5", "sonnet-5-6", "fable-5", "fable-5-1", "fable-5-2",
    ];
    model.strip_prefix("claude-").is_some_and(|name| has_another.contains(&name))
}

/// An object of those that are there, in this order.
fn fields<const N: usize>(each: [Option<(&str, Value)>; N]) -> Value {
    Value::Object(each.into_iter().flatten().map(|(name, value)| (name.to_string(), value)).collect())
}

/// What was asked, for each of them; a text alone is sent as a text.
fn input_for(kind: Kind, parts: &[Part]) -> Value {
    if let [Part::Text(text)] = parts {
        return json!(text);
    }
    let each = parts.iter().map(|part| match part {
        Part::Text(text) => json!({ "type": if kind == Kind::Openai { "input_text" } else { "text" }, "text": text }),
        Part::Image { mime, bytes } => {
            let data = BASE64_STANDARD.encode(bytes);
            let url = |data: &str| format!("data:{mime};base64,{data}");
            match kind {
                Kind::Claude => {
                    json!({ "type": "image", "source": { "type": "base64", "media_type": mime, "data": data } })
                }
                Kind::Gemini => json!({ "type": "image", "data": data, "mime_type": mime }),
                Kind::Openai => json!({ "type": "input_image", "image_url": url(&data) }),
                Kind::Own => json!({ "type": "image_url", "image_url": { "url": url(&data) } }),
            }
        }
    });
    Value::Array(each.collect())
}

/// A question. Nothing in it says who asks, also not where a service has a field for it.
pub fn question_for(kind: Kind, asked: &Asked, learnt: Learnt) -> Sent {
    let Asked { model, system, most, effort, .. } = asked;
    let input = input_for(kind, &asked.parts);
    let schema = || asked.schema.as_deref().map(|text| serde_json::from_str::<Value>(text).unwrap_or(Value::Null));
    let mut more = None;
    let (path, body) = match kind {
        Kind::Claude => {
            let other = !learnt.alone && can_take_over(model);
            more = other.then(|| ("anthropic-beta", "server-side-fallback-2026-07-01".to_string()));
            let output = fields([
                effort.then(|| ("effort", json!("low"))),
                schema().map(|schema| ("format", json!({ "type": "json_schema", "schema": schema }))),
            ]);
            let body = fields([
                Some(("model", json!(model))),
                Some(("max_tokens", json!(most))),
                Some(("stream", json!(true))),
                other.then(|| ("fallbacks", json!("default"))),
                Some(("system", json!(system))),
                Some(("messages", json!([{ "role": "user", "content": input }]))),
                Some(("output_config", output)).filter(|(_, output)| *output != json!({})),
            ]);
            ("/v1/messages", body)
        }
        Kind::Openai => {
            let input = if input.is_string() { input } else { json!([{ "role": "user", "content": input }]) };
            let form = |schema| json!({ "format": { "type": "json_schema", "name": "answer", "strict": true, "schema": schema } });
            let body = fields([
                Some(("model", json!(model))),
                Some(("instructions", json!(system))),
                Some(("input", input)),
                Some(("max_output_tokens", json!(most))),
                Some(("store", json!(false))),
                Some(("stream", json!(true))),
                schema().map(|schema| ("text", form(schema))),
            ]);
            ("/v1/responses", body)
        }
        Kind::Gemini => {
            let form = |schema| json!({ "type": "text", "mime_type": "application/json", "schema": schema });
            let config =
                fields([Some(("max_output_tokens", json!(most))), effort.then(|| ("thinking_level", json!("low")))]);
            let body = fields([
                Some(("model", json!(model))),
                Some(("system_instruction", json!(system))),
                Some(("input", input)),
                Some(("store", json!(false))),
                Some(("stream", json!(true))),
                schema().map(|schema| ("response_format", form(schema))),
                Some(("generation_config", config)),
            ]);
            ("/v1beta/interactions", body)
        }
        Kind::Own => {
            let form = |schema| json!({ "type": "json_schema", "json_schema": { "name": "answer", "strict": true, "schema": schema } });
            let system = match asked.schema.as_deref().filter(|_| learnt.plain) {
                Some(schema) => with_form(system, schema),
                None => system.clone(),
            };
            let messages = json!([{ "role": "system", "content": system }, { "role": "user", "content": input }]);
            let body = fields([
                Some(("model", json!(model))),
                Some(("messages", messages)),
                Some(("temperature", json!(0))),
                Some(("max_tokens", json!(most))),
                Some(("stream", json!(true))),
                Some(("stream_options", json!({ "include_usage": true }))),
                // What a model thinks counts into its room, and at home that is soon used
                // up without an answer.
                (!learnt.thinks).then(|| ("reasoning_effort", json!("none"))),
                schema().filter(|_| !learnt.plain).map(|schema| ("response_format", form(schema))),
            ]);
            ("/v1/chat/completions", body)
        }
    };
    let mut headers = vec![("content-type", "application/json".to_string())];
    headers.extend(headers_for(kind, asked.key.as_deref()));
    headers.extend(more);
    Sent { method: Method::POST, path: path.into(), headers, body: body.to_string().into() }
}

/// The list of the models there are.
pub fn list_for(kind: Kind, key: Option<&str>) -> Sent {
    let path = match kind {
        Kind::Claude => "/v1/models?limit=1000",
        Kind::Gemini => "/v1beta/models?pageSize=1000",
        Kind::Openai | Kind::Own => "/v1/models",
    };
    Sent { method: Method::GET, path: path.into(), headers: headers_for(kind, key), body: Bytes::new() }
}

/// The two questions that only some programs at home know: what they have, and what
/// one of those can do.
pub fn tags_for(key: Option<&str>) -> Sent {
    Sent { path: "/api/tags".into(), ..list_for(Kind::Own, key) }
}

pub fn show_for(key: Option<&str>, model: &str) -> Sent {
    let mut headers = vec![("content-type", "application/json".to_string())];
    headers.extend(headers_for(Kind::Own, key));
    let body = json!({ "model": model }).to_string().into();
    Sent { method: Method::POST, path: "/api/show".into(), headers, body }
}

/// A recording that is to be written down.
#[derive(Debug, Clone, Default)]
pub struct Recording {
    pub key: Option<String>,
    pub model: String,
    pub name: String,
    pub mime: String,
    pub bytes: Bytes,
    pub language: Option<String>,
    pub times: bool,
    pub speakers: bool,
}

/// `None` from a service that does not listen.
pub fn recording_for(kind: Kind, recording: &Recording) -> Option<Sent> {
    let Recording { key, model, name, mime, bytes, language, times, speakers } = recording;
    let (path, content_type, body): (_, _, Bytes) = match kind {
        Kind::Claude => return None,
        Kind::Gemini => {
            let mode = fields([
                Some(("type", json!("verbatim"))),
                speakers.then(|| ("diarization_mode", json!("speaker"))),
                times.then(|| ("timestamp_granularities", json!(["word"]))),
            ]);
            let config =
                fields([language.as_ref().map(|language| ("language_codes", json!([language]))), Some(("mode", mode))]);
            let body = json!({
                "model": model,
                "input": [{ "type": "audio", "data": BASE64_STANDARD.encode(bytes), "mime_type": mime }],
                "store": false,
                "generation_config": { "transcription_config": config },
            });
            ("/v1beta/interactions", "application/json".to_string(), body.to_string().into())
        }
        Kind::Openai | Kind::Own => {
            let own = kind == Kind::Own;
            let mark = format!("----spacelink-{}", random_hex(16));
            // As a browser writes the name of a file into a form.
            let name = name.replace('\n', "%0A").replace('\r', "%0D").replace('"', "%22");
            let mut form = format!(
                "--{mark}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: {mime}\r\n\r\n"
            )
            .into_bytes();
            form.extend_from_slice(bytes);
            let told = [
                Some(("model", model.as_str())),
                Some(("response_format", if own { "verbose_json" } else { "json" })),
                language.as_deref().map(|language| (if own { "language" } else { "languages[]" }, language)),
            ];
            for (name, value) in told.into_iter().flatten() {
                let field = format!("\r\n--{mark}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}");
                form.extend_from_slice(field.as_bytes());
            }
            form.extend_from_slice(format!("\r\n--{mark}--\r\n").as_bytes());
            ("/v1/audio/transcriptions", format!("multipart/form-data; boundary={mark}"), form.into())
        }
    };
    let mut headers = vec![("content-type", content_type)];
    headers.extend(headers_for(kind, key.as_deref()));
    Some(Sent { method: Method::POST, path: path.into(), headers, body })
}

// ------------------------------------------------------------ what went wrong

#[rustfmt::skip]
const NO_MONEY: [&str; 7] = [
    "credit_balance_exhausted", "billing_not_active", "enforced_spend_limit_reached", "contract_spend_limit_reached",
    "insufficient_quota", "billing_error", "payment_required",
];
const TOO_LONG: [&str; 2] = ["context_length_exceeded", "exceed_context_size_error"];
#[rustfmt::skip]
const DECLINED: [&str; 7] = [
    "safety", "prohibited_content", "blocklist", "spii", "recitation", "content_blocked", "language",
];
/// The rules of a service that forbid an answer.
const FORBIDDEN: [&str; 3] = ["bio_policy", "cyber_policy", "misalignment_policy_violation"];
/// What has no code of its own. The text is held against these beginnings, and goes
/// no further.
const BEGINNINGS: [(&str, Why); 2] =
    [("You have reached your specified ", Why::Money), ("This API key is not scoped to a workspace", Why::Workspace)];

fn is_about_money(code: &str) -> bool {
    NO_MONEY.contains(&code) || code.ends_with("_spend_limit_exceeded") || code.ends_with("_usage_limit_exceeded")
}

/// The codes of an error, from the places where the services put them. Its text is
/// not looked at.
fn codes_of(error: &Value) -> Vec<String> {
    let details = error.get("details");
    let reasons: Vec<Option<&Value>> = match details {
        Some(Value::Array(details)) => details.iter().map(|one| one.get("reason")).collect(),
        _ => vec![details.and_then(|details| details.get("error_code"))],
    };
    let places = [error.get("code"), error.get("type"), error.get("status")];
    places.into_iter().chain(reasons).flatten().filter_map(Value::as_str).map(str::to_string).collect()
}

fn known_by_its_beginning(error: &Value) -> Option<Why> {
    let text = |name| error.get(name).and_then(Value::as_str);
    let message = text("message").filter(|_| text("type") == Some("invalid_request_error"))?;
    BEGINNINGS.iter().find(|(begins, _)| message.starts_with(begins)).map(|(_, why)| *why)
}

/// Whoever asks for more patience than this is not waited for, in seconds.
const LONGEST_WAIT: u64 = 20;

/// What an answer without an answer says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Verdict {
    pub why: Why,
    pub again: bool,
    /// Seconds, when it says how long.
    pub wait: Option<u64>,
}

/// `long`: by our own count, what was sent nearly fills the window.
pub fn why_of(kind: Kind, status: u16, headers: &HeaderMap, body: &str, long: bool) -> Verdict {
    let body = parse_json(body).unwrap_or_default();
    let error = body.get("error").unwrap_or(&Value::Null);
    let codes = codes_of(error);
    let says = |any: &[&str]| codes.iter().any(|code| any.contains(&code.as_str()));
    let why = if status == 401 || says(&["API_KEY_INVALID"]) {
        Why::Key
    // Before the status: no waiting helps, whatever it says.
    } else if status == 402
        || codes.iter().any(|code| is_about_money(code))
        || (kind == Kind::Gemini && says(&["failed_precondition", "FAILED_PRECONDITION"]))
    {
        Why::Money
    } else if says(&["quota_exceeded"]) {
        Why::Day
    } else if let Some(why) = known_by_its_beginning(error).filter(|_| kind == Kind::Claude && status == 400) {
        why
    } else if kind == Kind::Openai && status < 500 && says(&FORBIDDEN) {
        Why::Refused
    } else if status == 404 || says(&["model_not_found"]) {
        Why::Model
    } else if status == 403 {
        Why::Rights
    } else if status == 413 || says(&TOO_LONG) {
        Why::Long
    } else if kind == Kind::Gemini && status < 500 && says(&DECLINED) {
        Why::Refused
    } else if kind == Kind::Own && status == 400 && long {
        Why::Long
    } else if status == 408 {
        Why::Slow
    } else if matches!(status, 429 | 503 | 529) {
        Why::Busy
    } else if (400..500).contains(&status) {
        Why::Wrong
    } else {
        Why::Away
    };
    let header = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    let wait = header("retry-after").filter(|after| !after.is_empty() && after.bytes().all(|b| b.is_ascii_digit()));
    // Too many digits are too long a wait.
    let wait = wait.map(|after| after.parse::<u64>().unwrap_or(u64::MAX));
    let again = matches!(status, 429 | 500 | 502 | 503 | 504 | 529)
        && matches!(why, Why::Busy | Why::Away)
        && header("x-should-retry") != Some("false")
        && wait.is_none_or(|wait| wait <= LONGEST_WAIT);
    Verdict { why, again, wait: wait.filter(|_| again) }
}

/// What an error in the middle of an answer says, by its code.
pub fn word_of(code: Option<&Value>) -> Why {
    let Some(code) = code.and_then(Value::as_str) else { return Why::Broken };
    if is_about_money(code) {
        return Why::Money;
    }
    match code {
        "authentication_error" => Why::Key,
        "permission_error" => Why::Rights,
        "not_found_error" | "not_found" | "model_not_found" => Why::Model,
        "request_too_large" => Why::Long,
        "invalid_prompt" => Why::Wrong,
        "quota_exceeded" => Why::Day,
        "failed_precondition" => Why::Money,
        "rate_limit_error"
        | "overloaded_error"
        | "rate_limit_exceeded"
        | "server_is_overloaded"
        | "slow_down"
        | "too_many_requests"
        | "service_unavailable" => Why::Busy,
        "api_error" | "timeout_error" | "server_error" | "gateway_timeout" | "deadline_exceeded" => Why::Away,
        _ if DECLINED.contains(&code) || FORBIDDEN.contains(&code) => Why::Refused,
        _ => Why::Broken,
    }
}

/// Whoever has these keeps what they were asked for a month, and answers nobody who
/// forbids that.
fn keeps_for_a_month(model: &str) -> bool {
    model == "claude-opus-5-6" || model.starts_with("claude-fable-") || model.starts_with("claude-mythos-")
}

/// What a sentence about an error is to name.
#[derive(Debug, Clone, Copy, Default)]
pub struct About<'a> {
    pub service: &'a str,
    pub model: &'a str,
    pub own: bool,
    /// The program is on the computer of this server.
    pub here: bool,
    /// Only for the owner.
    pub address: Option<&'a str>,
}

const MORE_ROOM: &str = " Choose another model, or a higher number for \"How much it reads at once\", in its program and here under Settings, AI models.";

/// What people are told.
pub fn sentence_for(why: Why, about: About<'_>) -> String {
    let About { service, model, own, here, address } = about;
    match why {
        Why::Key => format!(
            "{service} does not accept the key. The owner of this server can put in a new one under Settings, AI models."
        ),
        Why::Money => format!("The credit or the spending limit at {service} is used up, so nothing was answered."),
        Why::Day => format!(
            "What this key may ask {service} in a day is used up. It works again tomorrow, or once billing is turned on there."
        ),
        Why::Workspace => format!(
            "This key belongs to a whole organization, and {service} wants one for a single workspace. Make a new key, and under Scope choose a workspace, not Organization."
        ),
        Why::Rights => {
            format!("{service} does not let this key do that. It may be the region, or what the key is allowed to do.")
        }
        Why::Model => format!(
            "{service} does not have the model \"{model}\", or this key may not use it. Choose another under Settings, AI models."
        ),
        Why::Long => "This is too long for the model to read at once.".into(),
        Why::Wrong => {
            let more = " If your organisation has Anthropic keep no data, this model refuses every request: choose Claude Opus 5.5 or Sonnet 5.6.";
            let more = if keeps_for_a_month(model) { more } else { "" };
            // Asked only which models there are, no other one helps.
            let other = if model.is_empty() { "" } else { " Another model may work." };
            format!("{service} did not accept the request.{other}{more}")
        }
        Why::Busy => format!("{service} is busy, or was asked too often. Try again in a minute."),
        Why::Away if !own => format!("{service} could not be reached."),
        Why::Away if here => format!("{service} does not answer. Is it running?"),
        Why::Away => {
            let at = address.map(|address| format!(" ({address})")).unwrap_or_default();
            format!("{service}{at} does not answer. Is it running, and does it accept other computers?")
        }
        Why::Slow => format!("{service} took too long to answer."),
        Why::Refused => "The model declined to answer this. The passages below are from your notes.".into(),
        Why::Stopped => "The answer was stopped, because something was changed on this server. Ask again.".into(),
        Why::Room => {
            let more = if own { MORE_ROOM } else { "" };
            format!("The model ran out of room before it answered.{more}")
        }
        Why::Disk => "There is no room left on the disk of this server.".into(),
        Why::Broken => "The model's answer could not be read.".into(),
    }
}

// ------------------------------------------------------------ the models there are

/// What the list of a service says of a model. `None` is "it does not say".
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Model {
    pub id: String,
    pub name: String,
    pub looks: Option<bool>,
    pub listens: Option<bool>,
    pub outside: bool,
    pub effort: bool,
}

/// Those to begin with.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Usual {
    pub answer: Option<String>,
    pub look: Option<String>,
    pub listen: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct Models {
    pub models: Vec<Model>,
    pub usual: Usual,
}

pub const MOST_MODELS: usize = 500;

/// These do something else than answer, look or listen.
fn does_something_else(id: &str) -> bool {
    let id = id.to_ascii_lowercase();
    ["embed", "tts", "image", "realtime", "moderation", "sora", "rerank"].iter().any(|part| id.contains(part))
}

/// What JavaScript takes for a yes.
pub fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Number(number)) => crate::common::js::number(number) != 0.0,
        Some(_) => true,
    }
}

/// An entry of a list of a program at home, whichever of the two ways it says it.
#[derive(Debug, Clone, Copy)]
pub struct Entry<'a> {
    pub id: &'a str,
    tag: Option<&'a Value>,
    about: Option<&'a Value>,
}

impl<'a> Entry<'a> {
    /// One of which nothing but its name is known.
    pub fn named(id: &'a str) -> Entry<'a> {
        Entry { id, tag: None, about: None }
    }

    /// Whether the program hands this model's questions on to somebody else.
    pub fn runs_elsewhere(&self) -> bool {
        let says = |name| truthy(self.tag.and_then(|tag| tag.get(name)));
        let id = self.id.to_ascii_lowercase();
        says("remote_host") || says("remote_model") || id.ends_with(":cloud") || id.ends_with("-cloud")
    }
}

/// `list` is what `/v1/models` says, `tags` what `/api/tags` says, `None` when it does
/// not know that.
pub fn entries_of<'a>(list: Option<&'a Value>, tags: Option<&'a Value>) -> Vec<Entry<'a>> {
    let entries = |said: Option<&'a Value>, name| said.and_then(|said| said.get(name)).and_then(Value::as_array);
    let named = |one: &'a Value, name| one.get(name).and_then(Value::as_str).filter(|id| !id.is_empty());
    match tags {
        Some(tags) => entries(Some(tags), "models")
            .into_iter()
            .flatten()
            .filter_map(|tag| Some(Entry { id: named(tag, "name")?, tag: Some(tag), about: None }))
            .collect(),
        None => entries(list, "data")
            .into_iter()
            .flatten()
            .filter_map(|about| Some(Entry { id: named(about, "id")?, tag: None, about: Some(about) }))
            .collect(),
    }
}

/// The models a list comes to, each once.
#[derive(Default)]
struct List(Vec<Model>);

impl List {
    fn has(&self, id: &str) -> bool {
        self.0.iter().any(|model| model.id == id)
    }

    fn put(&mut self, name: Option<&Value>, model: Model) {
        if model.id.is_empty() || self.0.len() >= MOST_MODELS || self.has(&model.id) {
            return;
        }
        let name = name.and_then(Value::as_str).filter(|name| !name.is_empty()).unwrap_or(&model.id).to_string();
        self.0.push(Model { name, ..model });
    }
}

/// What counts of all that a program at home says of a model.
pub fn can_of(said: &Value) -> Value {
    let Some(can) = said.get("capabilities").and_then(Value::as_array) else { return Value::Null };
    let does = |word: &&str| can.iter().any(|one| one.as_str() == Some(word));
    let does: Vec<&str> = ["completion", "vision", "audio"].into_iter().filter(does).collect();
    json!({ "capabilities": does })
}

/// The models of a program at home, and those to begin with. `shows`: what it says of
/// each.
pub fn own_models(list: Option<&Value>, tags: Option<&Value>, shows: &Map<String, Value>) -> Models {
    let mut models = List::default();
    // Those that can look or listen, and nothing else.
    let mut silent: Vec<String> = Vec::new();
    for entry in entries_of(list, tags) {
        let has = |list: &Vec<Value>, word: &str| list.iter().any(|one| one.as_str() == Some(word));
        let can = shows.get(entry.id).and_then(|shown| shown.get("capabilities")).and_then(Value::as_array);
        let takes = entry.about.and_then(|about| about.get("architecture")?.get("input_modalities")?.as_array());
        let answers = can.is_none_or(|can| has(can, "completion"));
        if does_something_else(entry.id) || (!answers && !can.is_some_and(|can| has(can, "audio"))) {
            continue;
        }
        if !answers {
            silent.push(entry.id.to_string());
        }
        let says = |can_word, takes_word| match (can, takes) {
            (Some(can), _) => Some(has(can, can_word)),
            (None, Some(takes)) => Some(has(takes, takes_word)),
            (None, None) => None,
        };
        let model = Model {
            id: entry.id.to_string(),
            name: String::new(),
            looks: says("vision", "image"),
            listens: says("audio", "audio"),
            outside: entry.runs_elsewhere(),
            effort: false,
        };
        models.put(None, model);
    }
    let all = || models.0.iter().filter(|model| !silent.contains(&model.id));
    let usual = Usual {
        answer: all().next().map(|model| model.id.clone()),
        look: all().find(|model| model.looks == Some(true)).map(|model| model.id.clone()),
        listen: None,
    };
    Models { usual, models: models.0 }
}

/// The models of a service, and those to begin with.
pub fn models_of(kind: Kind, list: &Value) -> Models {
    let is = |value: Option<&Value>| value.and_then(Value::as_bool);
    let mut models = List::default();
    let entries = list.get(if kind == Kind::Gemini { "models" } else { "data" }).and_then(Value::as_array);
    for one in entries.into_iter().flatten() {
        let name = one.get(if kind == Kind::Gemini { "name" } else { "id" }).and_then(Value::as_str);
        let Some(id) = name else { continue };
        let listens = id.contains("transcribe");
        let empty = Model {
            id: id.to_string(),
            name: String::new(),
            looks: None,
            listens: Some(listens),
            outside: true,
            effort: false,
        };
        match kind {
            Kind::Claude => {
                let can = one.get("capabilities");
                let image = can.and_then(|can| can.get("image_input"));
                let effort = can.and_then(|can| can.get("effort"));
                let low = effort.and_then(|effort| effort.get("low"));
                let supported = |value: Option<&Value>| is(value.and_then(|value| value.get("supported")));
                let effort = supported(effort) == Some(true) && supported(low) == Some(true);
                let model = Model { looks: supported(image), listens: Some(false), effort, ..empty };
                models.put(one.get("display_name"), model);
            }
            Kind::Openai if !does_something_else(id) => {
                models.put(None, Model { looks: listens.then_some(false), ..empty });
            }
            Kind::Gemini => {
                let does = one.get("supportedGenerationMethods").and_then(Value::as_array);
                if !does.is_some_and(|does| does.iter().any(|one| one.as_str() == Some("generateContent"))) {
                    continue;
                }
                let id = id.strip_prefix("models/").unwrap_or(id).to_string();
                let effort = is(one.get("thinking")) == Some(true);
                models.put(one.get("displayName"), Model { id, looks: Some(!listens), effort, ..empty });
            }
            Kind::Openai | Kind::Own => {}
        }
    }
    let there = |id: &str| models.has(id).then(|| id.to_string());
    let usual = match kind {
        Kind::Claude => Usual { answer: there("claude-opus-5-6"), look: there("claude-opus-5-6"), listen: None },
        Kind::Openai => {
            Usual { answer: there("gpt-6.2-sol"), look: there("gpt-6.2-sol"), listen: there("gpt-transcribe") }
        }
        Kind::Gemini => {
            Usual { answer: there("gemini-helium"), look: there("gemini-helium"), listen: there("gemini-transcribe-1") }
        }
        Kind::Own => Usual::default(),
    };
    Models { usual, models: models.0 }
}

#[cfg(test)]
mod tests {
    use super::super::ask::SCHEMA;
    use super::*;

    fn streams() -> Value {
        let text = include_str!("../../../../server/testing/fixtures/model-streams.json");
        serde_json::from_str(text).unwrap()
    }

    fn errors() -> Value {
        serde_json::from_str(include_str!("../../../../server/testing/fixtures/model-errors.json")).unwrap()
    }

    fn list<'a>(of: &'a Value, name: &str) -> &'a [Value] {
        of[name].as_array().unwrap()
    }

    #[test]
    fn what_is_sent_is_this_and_nothing_else() {
        let schema: Value = serde_json::from_str(SCHEMA).unwrap();
        for case in list(&streams(), "requests") {
            let about = case["about"].as_str().unwrap();
            let kind = Kind::of(case["kind"].as_str().unwrap()).unwrap();
            let one = &case["asked"];
            let text = |name: &str| one[name].as_str().map(str::to_string);
            let asked = Asked {
                key: text("key"),
                model: text("model").unwrap(),
                system: text("system").unwrap(),
                parts: vec![Part::Text(text("message").unwrap())],
                schema: Some(SCHEMA.into()),
                most: one["most"].as_u64().unwrap() as usize,
                effort: one["effort"] == json!(true),
            };
            let learnt =
                Learnt { thinks: one["thinks"] == json!(true), plain: one["plain"] == json!(true), alone: false };
            let sent = question_for(kind, &asked, learnt);
            assert_eq!(sent.method, Method::POST);
            assert_eq!(sent.path, case["gives"]["path"], "{about}");
            let headers = sent.headers.iter().map(|(name, value)| (name.to_string(), json!(value)));
            assert_eq!(Value::Object(headers.collect()), case["gives"]["headers"], "{about}");
            let body = String::from_utf8(sent.body.to_vec()).unwrap();
            let wanted = case["gives"]["body"].to_string();
            let wanted = wanted
                .replace("\"<schema>\"", &schema.to_string())
                .replace("\"<system with the form under it>\"", &json!(with_form(&asked.system, SCHEMA)).to_string());
            // The order as well: the form is written in it.
            assert_eq!(body, wanted, "{about}");
        }
    }

    #[test]
    fn another_model_is_asked_for_only_where_there_is_one() {
        for case in list(&streams(), "takesOver") {
            let model = case["model"].as_str().unwrap();
            assert_eq!(json!(can_take_over(model)), case["asked"], "{model}");
        }
        let asked =
            Asked { model: "claude-opus-5-6".into(), parts: vec![Part::Text("x".into())], most: 5, ..Asked::default() };
        let sent = question_for(Kind::Claude, &asked, Learnt { alone: true, ..Learnt::default() });
        assert!(sent.headers.iter().all(|(name, _)| *name != "anthropic-beta"));
        let wanted = r#"{"model":"claude-opus-5-6","max_tokens":5,"stream":true,"system":"","messages":[{"role":"user","content":"x"}]}"#;
        assert_eq!(sent.body, wanted);
    }

    #[test]
    fn a_picture_is_sent_as_each_of_them_takes_it() {
        let picture = Part::Image { mime: "image/png".into(), bytes: Bytes::from_static(&[1, 2, 3]) };
        let parts = [Part::Text("What is it?".into()), picture];
        let image = |kind| input_for(kind, &parts)[1].clone();
        let source = json!({ "type": "base64", "media_type": "image/png", "data": "AQID" });
        assert_eq!(image(Kind::Claude), json!({ "type": "image", "source": source }));
        let url = "data:image/png;base64,AQID";
        assert_eq!(image(Kind::Openai), json!({ "type": "input_image", "image_url": url }));
        assert_eq!(input_for(Kind::Openai, &parts)[0], json!({ "type": "input_text", "text": "What is it?" }));
        assert_eq!(image(Kind::Gemini), json!({ "type": "image", "data": "AQID", "mime_type": "image/png" }));
        assert_eq!(image(Kind::Own), json!({ "type": "image_url", "image_url": { "url": url } }));
    }

    #[test]
    fn a_recording_is_sent_as_each_of_them_takes_it() {
        let recording = Recording {
            key: Some("k".into()),
            model: "m".into(),
            name: "a \"b\"\r\n.wav".into(),
            mime: "audio/wav".into(),
            bytes: Bytes::from_static(b"RIFF"),
            language: Some("id".into()),
            times: true,
            speakers: true,
        };
        let sent = recording_for(Kind::Own, &recording).unwrap();
        assert_eq!(sent.path, "/v1/audio/transcriptions");
        let mark = sent.headers[0].1.strip_prefix("multipart/form-data; boundary=").unwrap().to_string();
        let field = |name: &str, value: &str| {
            format!("\r\n--{mark}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}")
        };
        let wanted = format!(
            "--{mark}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a %22b%22%0D%0A.wav\"\r\nContent-Type: audio/wav\r\n\r\nRIFF{}{}{}\r\n--{mark}--\r\n",
            field("model", "m"),
            field("response_format", "verbose_json"),
            field("language", "id")
        );
        assert_eq!(sent.body, wanted);
        let sent = recording_for(Kind::Openai, &recording).unwrap();
        let body = String::from_utf8(sent.body.to_vec()).unwrap();
        assert!(
            body.contains("name=\"languages[]\"\r\n\r\nid")
                && body.contains("name=\"response_format\"\r\n\r\njson\r\n")
        );
        let sent = recording_for(Kind::Gemini, &recording).unwrap();
        let mode = json!({ "type": "verbatim", "diarization_mode": "speaker", "timestamp_granularities": ["word"] });
        let wanted = json!({
            "model": "m",
            "input": [{ "type": "audio", "data": "UklGRg==", "mime_type": "audio/wav" }],
            "store": false,
            "generation_config": { "transcription_config": { "language_codes": ["id"], "mode": mode } },
        });
        assert_eq!(sent.body, wanted.to_string());
        assert!(recording_for(Kind::Claude, &recording).is_none());
    }

    #[test]
    fn what_went_wrong_is_one_word() {
        for case in list(&errors(), "errors") {
            let about = &case["about"];
            let mut headers = HeaderMap::new();
            for (name, value) in case["headers"].as_object().unwrap() {
                let name: hyper::header::HeaderName = name.parse().unwrap();
                headers.insert(name, crate::common::js::js_string(value).parse().unwrap());
            }
            let kind = Kind::of(case["kind"].as_str().unwrap()).unwrap();
            let status = case["status"].as_u64().unwrap() as u16;
            let long = case.get("long") == Some(&json!(true));
            let verdict = why_of(kind, status, &headers, case["body"].as_str().unwrap(), long);
            let gives = &case["gives"];
            assert_eq!(json!(verdict.why), gives["why"], "{about}");
            assert_eq!(json!(verdict.again), gives["again"], "{about}");
            assert_eq!(json!(verdict.wait), gives.get("wait").cloned().unwrap_or(Value::Null), "{about}");
        }
    }

    #[test]
    fn a_code_counts_also_beside_a_text_that_was_cut_in_the_middle_of_a_sign() {
        let body = r#"{"error":{"code":"insufficient_quota","message":"No credit \ud83d"}}"#;
        let verdict = why_of(Kind::Openai, 429, &HeaderMap::new(), body, false);
        assert_eq!(verdict, Verdict { why: Why::Money, again: false, wait: None });
    }

    #[test]
    fn there_is_a_sentence_for_everybody() {
        let whys = [
            Why::Key,
            Why::Money,
            Why::Day,
            Why::Rights,
            Why::Workspace,
            Why::Model,
            Why::Long,
            Why::Wrong,
            Why::Busy,
            Why::Away,
            Why::Slow,
            Why::Refused,
            Why::Stopped,
            Why::Room,
            Why::Broken,
            Why::Disk,
        ];
        let errors = errors();
        assert_eq!(list(&errors, "words").len(), whys.len());
        let at = "http://192.168.1.20:11434";
        let address = Some(at);
        for case in list(&errors, "words") {
            let why = *whys.iter().find(|why| case["why"] == why.word()).unwrap();
            assert_eq!(json!(why), case["why"]);
            assert_eq!(json!(why.may_pass()), case["later"]);
            let filled = |who: &str| {
                let text = case[who].as_str().unwrap().replace("{S}", "The big PC").replace("{model}", "m");
                text.replace("{address}", at)
            };
            let about = About { service: "The big PC", model: "m", ..About::default() };
            assert_eq!(sentence_for(why, about), filled("outside"));
            if why != Why::Model {
                let list = if case.get("list").is_some() { "list" } else { "outside" };
                assert_eq!(sentence_for(why, About { model: "", ..about }), filled(list));
            }
            assert_eq!(sentence_for(why, About { own: true, ..about }), filled("own"));
            assert_eq!(sentence_for(why, About { own: true, address, ..about }), filled("owner"));
            assert_eq!(sentence_for(why, About { own: true, here: true, address, ..about }), filled("here"));
        }
        let also = &errors["also"][0];
        let wrong = |model: &str| sentence_for(Why::Wrong, About { service: "Claude", model, ..About::default() });
        for model in list(also, "models") {
            let model = model.as_str().unwrap().replace('*', "5-2");
            assert!(wrong(&model).ends_with(also["sentence"].as_str().unwrap()), "{model}");
        }
        assert_eq!(wrong("claude-opus-5-60"), "Claude did not accept the request. Another model may work.");
    }

    #[test]
    fn a_list_comes_to_the_same_models_as_everywhere() {
        for case in list(&streams(), "lists") {
            let kind = Kind::of(case["kind"].as_str().unwrap()).unwrap();
            let tags = case.get("tags").filter(|tags| !tags.is_null());
            let is = match kind {
                Kind::Own => own_models(case.get("list"), tags, case["shows"].as_object().unwrap()),
                _ => models_of(kind, &case["list"]),
            };
            assert_eq!(json!(is.models), case["models"], "{}", case["about"]);
            assert_eq!(json!(is.usual), case["usual"], "{}", case["about"]);
        }
        let many: Vec<Value> = (0..600).map(|at| json!({ "id": format!("gpt-{at}") })).collect();
        assert_eq!(models_of(Kind::Openai, &json!({ "data": many })).models.len(), 500);
        for none in [json!(null), json!({}), json!({ "data": null, "models": 7 })] {
            assert!(models_of(Kind::Claude, &none).models.is_empty());
            assert!(own_models(Some(&none), Some(&none), &Map::new()).models.is_empty());
        }
    }

    #[test]
    fn a_model_at_home_that_is_not_at_home_is_known() {
        let elsewhere = |tag: Value| entries_of(None, Some(&json!({ "models": [tag] })))[0].runs_elsewhere();
        for name in ["gemma4:cloud", "gpt-oss:120b-cloud", "GEMMA4:Cloud"] {
            assert!(elsewhere(json!({ "name": name })), "{name}");
        }
        for name in ["cloud", "gemma4:12b", "cloudy:7b", "mycloud"] {
            assert!(!elsewhere(json!({ "name": name, "remote_host": "", "remote_model": "" })), "{name}");
        }
        assert!(elsewhere(json!({ "name": "mine", "remote_host": "https://ollama.com:443" })));
        let list = json!({ "data": [{ "id": "a" }, { "id": "" }, null, {}] });
        assert_eq!(entries_of(Some(&list), None).iter().map(|entry| entry.id).collect::<Vec<_>>(), ["a"]);
    }
}
