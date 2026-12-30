//! A model's answer as it comes, piece by piece, and what somebody said in a
//! recording, written down. As in `server/modelKinds.mjs`, and held to the same
//! `server/testing/fixtures/model-streams.json`.

use serde::Serialize;
use serde_json::{Map, Value};

use super::kinds::{Kind, Why, truthy, word_of};
use crate::common::js::{is_js_whitespace, js_string_or_empty, js_trim, math_round, number, parse_json};

const LARGEST_EVENT: usize = 1024 * 1024;
const LARGEST_ANSWER: usize = 2 * 1024 * 1024;

/// A number of tokens; what is none counts nothing.
fn counted(said: Option<&Value>) -> u64 {
    match said {
        Some(Value::Number(said)) if number(said).is_finite() && number(said) > 0.0 => math_round(number(said)) as u64,
        _ => 0,
    }
}

/// How many tokens those are together, or `None` when no number was said at all: that
/// is not the same as none used.
fn sum_of<'a>(some: impl IntoIterator<Item = Option<&'a Value>>) -> Option<u64> {
    let said = some.into_iter().filter(|one| one.is_some_and(Value::is_number));
    said.map(counted).reduce(u64::saturating_add)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Heard {
    /// More of the answer.
    Text(String),
    /// All of it counts no more, and this model begins anew.
    Again(String),
}

/// How an answer came to its end.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct End {
    /// `None` when all went well.
    pub why: Option<Why>,
    /// Tokens, for all models that were asked; `None` when nothing was said of them.
    pub read: Option<u64>,
    pub written: Option<u64>,
    pub model: Option<String>,
    /// Another model than the one that was asked wrote it.
    pub other: Option<String>,
}

/// Of a program that thinks aloud: before that is known, its thoughts, and after them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Thinks {
    Before,
    In,
    After,
}

/// Reads the stream of an answer, whatever pieces it comes in.
#[derive(Debug)]
pub struct Reader {
    kind: Kind,
    /// The line that is not whole yet.
    line: Vec<u8>,
    data: Vec<String>,
    event_size: usize,
    size: usize,
    heard: Vec<Heard>,
    /// How it ended; `None` while it goes on.
    why: Option<Option<Why>>,
    /// What it says will be its end, before that comes.
    ending: Option<Option<Why>>,
    usage: Option<Map<String, Value>>,
    model: Option<String>,
    other: Option<String>,
    thinks: Thinks,
    held: String,
}

impl Reader {
    pub fn new(kind: Kind) -> Reader {
        Reader {
            kind,
            line: Vec::new(),
            data: Vec::new(),
            event_size: 0,
            size: 0,
            heard: Vec::new(),
            why: None,
            ending: None,
            usage: None,
            model: None,
            other: None,
            thinks: if kind == Kind::Own { Thinks::Before } else { Thinks::After },
            held: String::new(),
        }
    }

    /// Whether nothing that comes now can change it.
    pub fn is_over(&self) -> bool {
        self.why.is_some()
    }

    pub fn push(&mut self, mut piece: &[u8]) -> Vec<Heard> {
        while !self.is_over() {
            let end = piece.iter().position(|b| *b == b'\n');
            let some = &piece[..end.unwrap_or(piece.len())];
            self.event_size += some.len();
            if self.event_size > LARGEST_EVENT {
                self.why = Some(Some(Why::Broken));
                break;
            }
            self.line.extend_from_slice(some);
            let Some(end) = end else { break };
            piece = &piece[end + 1..];
            let line = std::mem::take(&mut self.line);
            let line = String::from_utf8_lossy(&line);
            self.read(line.strip_suffix('\r').unwrap_or(&line));
        }
        std::mem::take(&mut self.heard)
    }

    /// Nothing more comes.
    pub fn end(&mut self) -> End {
        // A program at home may leave out the very last line; the services do not.
        let ending = if self.kind == Kind::Own { self.ending } else { None };
        let why = *self.why.get_or_insert(ending.unwrap_or(Some(Why::Broken)));
        let (read, written) = self.tokens();
        End { why, read, written, model: self.model.clone(), other: self.other.clone() }
    }

    fn read(&mut self, line: &str) {
        if let Some(data) = line.strip_prefix("data:") {
            self.data.push(data.strip_prefix(' ').unwrap_or(data).to_string());
        }
        if !line.is_empty() {
            return;
        }
        let data = std::mem::take(&mut self.data).join("\n");
        self.event_size = 0;
        if data.is_empty() {
            return;
        }
        if data == "[DONE]" {
            if self.kind == Kind::Own {
                self.why = Some(self.ending.flatten());
            }
            return;
        }
        let Ok(event) = parse_json(&data) else {
            self.why = Some(Some(Why::Broken));
            return;
        };
        match self.kind {
            Kind::Claude => self.claude(&event),
            Kind::Openai => self.openai(&event),
            Kind::Gemini => self.gemini(&event),
            Kind::Own => self.own(&event),
        }
    }

    fn add(&mut self, text: Option<&Value>) {
        let Some(text) = text.and_then(Value::as_str).filter(|text| !text.is_empty()) else { return };
        self.size += text.len();
        if self.size > LARGEST_ANSWER {
            self.why = Some(Some(Why::Broken));
        } else if self.thinks == Thinks::After {
            self.heard.push(Heard::Text(text.to_string()));
        } else {
            self.think(text);
        }
    }

    /// Some programs write what they think before the answer, between two tags.
    fn think(&mut self, text: &str) {
        const OPEN: &str = "<think>";
        const CLOSE: &str = "</think>";
        if self.thinks == Thinks::Before {
            let is_blank = js_trim(text).is_empty() && self.held.ends_with(is_js_whitespace);
            self.held.push_str(text);
            if is_blank {
                return;
            }
            let begins = self.held.trim_start_matches(is_js_whitespace);
            if !begins.starts_with(OPEN) {
                if !OPEN.starts_with(begins) {
                    self.thinks = Thinks::After;
                    self.heard.push(Heard::Text(std::mem::take(&mut self.held)));
                }
                return;
            }
            self.thinks = Thinks::In;
        } else {
            self.held.push_str(text);
        }
        let Some(end) = self.held.find(CLOSE) else {
            // The tag can come in pieces; more than that need not be kept.
            let mut from = self.held.len().saturating_sub(CLOSE.len() - 1);
            while !self.held.is_char_boundary(from) {
                from += 1;
            }
            self.held.drain(..from);
            return;
        };
        self.thinks = Thinks::After;
        let rest = self.held.split_off(end + CLOSE.len());
        self.held = String::new();
        if !rest.is_empty() {
            self.heard.push(Heard::Text(rest));
        }
    }

    /// The last number of each kind counts, and what is not said again stays.
    fn uses(&mut self, usage: Option<&Value>) {
        let said = match usage {
            Some(Value::Object(said)) => said.clone(),
            Some(Value::Array(_)) => Map::new(),
            _ => return,
        };
        let said = said.into_iter().filter(|(_, value)| !value.is_null());
        self.usage.get_or_insert_default().extend(said);
    }

    /// Read, and written.
    fn tokens(&self) -> Tokens {
        let Some(usage) = &self.usage else { return (None, None) };
        let of = |name: &str| sum_of([usage.get(name)]);
        match self.kind {
            Kind::Openai => (of("input_tokens"), of("output_tokens")),
            Kind::Gemini => gemini_tokens(|name| usage.get(name)),
            Kind::Own => (of("prompt_tokens"), of("completion_tokens")),
            Kind::Claude => {
                // One entry for each model that was asked, those that declined too: all
                // are paid for.
                let whole = [Value::Object(usage.clone())];
                let all = usage.get("iterations").and_then(Value::as_array).filter(|all| !all.is_empty());
                let all = all.map_or(&whole[..], Vec::as_slice);
                let names = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"];
                let read = all.iter().flat_map(|one| names.map(|name| one.get(name)));
                (sum_of(read), sum_of(all.iter().map(|one| one.get("output_tokens"))))
            }
        }
    }

    fn is(&mut self, model: Option<&Value>) {
        if let Some(model) = model.and_then(Value::as_str).filter(|model| !model.is_empty()) {
            self.model = Some(model.to_string());
        }
    }

    fn claude(&mut self, event: &Value) {
        match word(event.get("type")) {
            "message_start" => {
                let message = event.get("message");
                self.is(message.and_then(|message| message.get("model")));
                self.uses(message.and_then(|message| message.get("usage")));
            }
            "content_block_start" => {
                let Some(block) = event.get("content_block") else { return };
                match word(block.get("type")) {
                    "text" => self.add(block.get("text")),
                    "fallback" => {
                        self.is(block.get("to").and_then(|to| to.get("model")));
                        self.other = self.model.clone();
                        self.size = 0;
                        self.heard.push(Heard::Again(self.model.clone().unwrap_or_default()));
                    }
                    _ => {}
                }
            }
            "content_block_delta" => {
                let Some(delta) = event.get("delta") else { return };
                if word(delta.get("type")) == "text_delta" {
                    self.add(delta.get("text"));
                }
            }
            "message_delta" => {
                self.uses(event.get("usage"));
                let reason = event.get("delta").and_then(|delta| delta.get("stop_reason")).and_then(Value::as_str);
                self.ending = match reason {
                    None => self.ending,
                    Some("refusal") => Some(Some(Why::Refused)),
                    Some("max_tokens" | "model_context_window_exceeded") => Some(Some(Why::Room)),
                    Some("schema_enforcement_failed") => Some(Some(Why::Broken)),
                    Some(_) => Some(None),
                };
            }
            "message_stop" => {
                self.why = Some(self.ending.flatten());
                // Another one can have been asked from the start: then nothing but this
                // tells it.
                let all = self.usage.as_ref().and_then(|usage| usage.get("iterations")).and_then(Value::as_array);
                if all.is_some_and(|all| all.iter().any(|one| word(one.get("type")) == "fallback_message")) {
                    self.other = self.other.take().or_else(|| self.model.clone());
                }
            }
            "error" => self.why = Some(Some(word_of(event.get("error").and_then(|error| error.get("type"))))),
            _ => {}
        }
    }

    fn openai(&mut self, event: &Value) {
        let response = event.get("response");
        let of = |name: &str| response.and_then(|response| response.get(name));
        self.is(of("model"));
        self.uses(of("usage"));
        match word(event.get("type")) {
            "response.output_text.delta" => self.add(event.get("delta")),
            // Declining is no error there: it ends as if all were well.
            "response.refusal.delta" => self.ending = Some(Some(Why::Refused)),
            "response.completed" => self.why = Some(self.ending.flatten()),
            "response.incomplete" => {
                let reason = of("incomplete_details").and_then(|details| details.get("reason"));
                self.why = Some(Some(if word(reason) == "content_filter" { Why::Refused } else { Why::Room }));
            }
            "response.failed" => {
                self.why = Some(Some(word_of(of("error").and_then(|error| error.get("code")))));
            }
            "error" => self.why = Some(Some(word_of(event.get("code")))),
            _ => {}
        }
    }

    fn gemini(&mut self, event: &Value) {
        let interaction = event.get("interaction");
        let of = |name: &str| interaction.and_then(|interaction| interaction.get(name));
        self.is(of("model"));
        self.uses(of("usage"));
        match word(event.get("event_type")) {
            "step.delta" => {
                let delta = event.get("delta").filter(|delta| word(delta.get("type")) == "text");
                self.add(delta.and_then(|delta| delta.get("text")));
            }
            "error" => self.why = Some(Some(word_of(event.get("error").and_then(|error| error.get("code"))))),
            "interaction.completed" => self.why = Some(status_of(of("status"))),
            _ => {}
        }
    }

    fn own(&mut self, event: &Value) {
        if truthy(event.get("error")) {
            self.why = Some(Some(Why::Away));
            return;
        }
        self.is(event.get("model"));
        self.uses(event.get("usage"));
        let Some(choice) = event.get("choices").and_then(|choices| choices.get(0)) else { return };
        self.add(choice.get("delta").and_then(|delta| delta.get("content")));
        let reason = choice.get("finish_reason");
        if truthy(reason) {
            self.ending = Some(match word(reason) {
                "length" => Some(Why::Room),
                "content_filter" => Some(Why::Refused),
                _ => None,
            });
        }
    }
}

/// A text, or nothing.
fn word(value: Option<&Value>) -> &str {
    value.and_then(Value::as_str).unwrap_or_default()
}

fn status_of(status: Option<&Value>) -> Option<Why> {
    match word(status) {
        "completed" => None,
        "incomplete" => Some(Why::Room),
        _ => Some(Why::Broken),
    }
}

// ------------------------------------------------------------ a recording, written down

/// Times in milliseconds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Spoken {
    pub from: i64,
    pub to: i64,
    pub speaker: Option<String>,
    pub text: String,
}

/// What was said in a recording. The texts of the parts, one behind the other, are
/// the whole text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Written {
    pub text: String,
    pub language: Option<String>,
    pub parts: Vec<Spoken>,
    pub read: Option<u64>,
    pub written: Option<u64>,
}

/// What programs at home call a language, by its two letters.
#[rustfmt::skip]
const LANGUAGES: [(&str, &str); 39] = [
    ("arabic", "ar"), ("bengali", "bn"), ("bulgarian", "bg"), ("chinese", "zh"), ("croatian", "hr"), ("czech", "cs"),
    ("danish", "da"), ("dutch", "nl"), ("english", "en"), ("finnish", "fi"), ("french", "fr"), ("german", "de"),
    ("greek", "el"), ("hebrew", "he"), ("hindi", "hi"), ("hungarian", "hu"), ("indonesian", "id"), ("italian", "it"),
    ("japanese", "ja"), ("javanese", "jv"), ("korean", "ko"), ("malay", "ms"), ("norwegian", "no"), ("persian", "fa"),
    ("polish", "pl"), ("portuguese", "pt"), ("romanian", "ro"), ("russian", "ru"), ("slovak", "sk"), ("spanish", "es"),
    ("sundanese", "su"), ("swedish", "sv"), ("tagalog", "tl"), ("tamil", "ta"), ("thai", "th"), ("turkish", "tr"),
    ("ukrainian", "uk"), ("urdu", "ur"), ("vietnamese", "vi"),
];

fn language_of(said: &str) -> Option<String> {
    let word = said.to_lowercase();
    if word.len() == 2 && word.bytes().all(|b| b.is_ascii_lowercase()) {
        return Some(word);
    }
    LANGUAGES.iter().find(|(name, _)| *name == word).map(|(_, letters)| letters.to_string())
}

/// `seconds`: how long the recording is.
pub fn written_down(kind: Kind, body: &Value, seconds: f64) -> Result<Written, Why> {
    let end = math_round(seconds * 1000.0);
    let as_one = |text: &str, language, (read, written)| {
        let whole = Spoken { from: 0, to: end, speaker: None, text: text.to_string() };
        let parts = if text.is_empty() { Vec::new() } else { vec![whole] };
        Written { text: text.to_string(), language, parts, read, written }
    };
    if kind == Kind::Gemini {
        return match status_of(body.get("status")) {
            Some(why) => Err(why),
            None => Ok(words_of(body, as_one)),
        };
    }
    let Some(text) = body.get("text").and_then(Value::as_str).map(js_trim) else { return Err(Why::Broken) };
    if kind == Kind::Openai {
        let language = match body.get("languages").and_then(Value::as_array).map(Vec::as_slice) {
            Some([only]) => language_of(word(only.get("code"))),
            _ => None,
        };
        let tokens = |name: &str| sum_of([body.get("usage").and_then(|usage| usage.get(name))]);
        return Ok(as_one(text, language, (tokens("input_tokens"), tokens("output_tokens"))));
    }
    let language = language_of(word(body.get("language")));
    let at = |time: Option<&Value>| {
        let seconds = match time {
            Some(Value::Number(time)) => number(time),
            Some(Value::String(time)) => js_trim(time).parse().unwrap_or(0.0),
            _ => 0.0,
        };
        math_round(if seconds.is_nan() { 0.0 } else { seconds * 1000.0 }).min(end)
    };
    let segments = body.get("segments").and_then(Value::as_array);
    let said = segments.into_iter().flatten().filter(|one| !js_trim(word(one.get("text"))).is_empty());
    let mut parts: Vec<Spoken> = said
        .map(|one| Spoken {
            from: at(one.get("start")),
            to: at(one.get("end")),
            speaker: None,
            text: word(one.get("text")).to_string(),
        })
        .collect();
    let Some(first) = parts.first_mut() else { return Ok(as_one(text, language, (None, None))) };
    first.text = first.text.trim_start_matches(is_js_whitespace).to_string();
    Ok(Written { text: text.to_string(), language, parts, read: None, written: None })
}

/// The number a text begins with, such as that of `1.250s`.
fn leading_number(text: &str) -> f64 {
    let end = text.find(|c: char| !c.is_ascii_digit() && c != '.').unwrap_or(text.len());
    text[..end].parse().unwrap_or(0.0)
}

/// Read, and written.
type Tokens = (Option<u64>, Option<u64>);

fn gemini_tokens<'a>(usage: impl Fn(&str) -> Option<&'a Value>) -> Tokens {
    let written = ["total_output_tokens", "total_thought_tokens"].map(&usage);
    (sum_of([usage("total_input_tokens")]), sum_of(written))
}

fn words_of(body: &Value, as_one: impl Fn(&str, Option<String>, Tokens) -> Written) -> Written {
    let list = |of: &Value, name: &str| of.get(name).and_then(Value::as_array).cloned().unwrap_or_default();
    let content: Vec<Value> = list(body, "steps").iter().flat_map(|step| list(step, "content")).collect();
    let content: Vec<Value> = content.into_iter().filter(|one| word(one.get("type")) == "text").collect();
    let text: String = content.iter().map(|one| word(one.get("text"))).collect();
    let text = js_trim(&text);
    let tokens = gemini_tokens(|name| body.get("usage")?.get(name));
    // Each word, and where the text goes on behind it.
    let mut behind = 0;
    let mut words: Vec<(Value, usize)> = Vec::new();
    for said in content.iter().flat_map(|one| list(one, "annotations")) {
        let its = word(said.get("text"));
        if word(said.get("type")) != "word_info" || its.is_empty() {
            continue;
        }
        let Some(found) = text[behind..].find(its).map(|at| behind + at) else { continue };
        // The blank before a word is its own; other signs there belong to the word
        // before.
        let from = text[behind..found].trim_end_matches(is_js_whitespace).len() + behind;
        behind = found + its.len();
        let from = if words.is_empty() { 0 } else { from };
        words.push((said, from));
    }
    if words.is_empty() {
        return as_one(text, None, tokens);
    }
    let mut languages: Vec<(String, usize)> = Vec::new();
    for (said, _) in &words {
        let code = js_string_or_empty(said.get("language_code"));
        let Some(language) = language_of(code.split('-').next().unwrap_or_default()) else { continue };
        match languages.iter_mut().find(|(known, _)| *known == language) {
            Some((_, times)) => *times += 1,
            None => languages.push((language, 1)),
        }
    }
    languages.sort_by_key(|(_, times)| std::cmp::Reverse(*times));
    let at = |time: Option<&Value>| math_round(leading_number(&js_string_or_empty(time)) * 1000.0);
    let parts = words.iter().enumerate().map(|(i, (said, from))| Spoken {
        from: at(said.get("start_offset")),
        to: at(said.get("end_offset")),
        speaker: said.get("speaker").and_then(Value::as_str).map(str::to_string),
        text: text[*from..words.get(i + 1).map_or(text.len(), |(_, next)| *next)].to_string(),
    });
    Written {
        text: text.to_string(),
        language: languages.into_iter().next().map(|(language, _)| language),
        parts: parts.collect(),
        read: tokens.0,
        written: tokens.1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn cases(name: &str) -> Vec<Value> {
        let text = include_str!("../../../../server/testing/fixtures/model-streams.json");
        serde_json::from_str::<Value>(text).unwrap()[name].as_array().unwrap().clone()
    }

    /// What came of an answer in these pieces, as the cases say it, and who took over.
    fn through<'a>(kind: Kind, pieces: impl Iterator<Item = &'a [u8]>) -> (Value, Option<String>) {
        let mut reader = Reader::new(kind);
        let (mut text, mut dropped) = (String::new(), String::new());
        for piece in pieces {
            for heard in reader.push(piece) {
                match heard {
                    Heard::Text(more) => text.push_str(&more),
                    Heard::Again(_) => dropped.push_str(&std::mem::take(&mut text)),
                }
            }
        }
        let end = reader.end();
        if end.why == Some(Why::Refused) {
            dropped.push_str(&std::mem::take(&mut text));
        }
        let mut gives =
            json!({ "text": text, "why": end.why, "read": end.read, "written": end.written, "model": end.model });
        if !dropped.is_empty() {
            gives["dropped"] = json!(dropped);
        }
        (gives, end.other)
    }

    fn bytes_of(sent: &Value) -> Vec<u8> {
        let one = |one: &Value| match one.as_str() {
            Some(text) => text.to_string(),
            None => one["of"].as_str().unwrap().repeat(one["times"].as_u64().unwrap() as usize),
        };
        sent.as_array().unwrap().iter().map(one).collect::<String>().into_bytes()
    }

    #[test]
    fn an_answer_is_read_the_same_wherever_it_is_cut() {
        for case in cases("answers") {
            let kind = Kind::of(case["kind"].as_str().unwrap()).unwrap();
            let all = bytes_of(&case["sent"]);
            let check = |pieces: &mut dyn Iterator<Item = &[u8]>, how: &str| {
                let (mut gives, _) = through(kind, pieces);
                if case["gives"]["text"].is_null() {
                    gives["text"] = Value::Null;
                }
                assert_eq!(gives, case["gives"], "{}, {how}", case["about"]);
            };
            if case["sent"].as_array().unwrap().iter().any(Value::is_object) {
                check(&mut all.chunks(64 * 1024), "in pieces");
                continue;
            }
            check(&mut [&all[..]].into_iter(), "whole");
            check(&mut all.chunks(1), "byte by byte");
            for at in (1..all.len()).step_by(7) {
                check(&mut [&all[..at], &all[at..]].into_iter(), "in two");
            }
        }
    }

    #[test]
    fn another_model_is_named_only_when_one_took_over() {
        let mut took_over = 0;
        for case in cases("answers").iter().filter(|case| case["kind"] == "claude") {
            let (_, other) = through(Kind::Claude, [&bytes_of(&case["sent"])[..]].into_iter());
            if let Some(other) = other {
                took_over += 1;
                assert_eq!(json!(other), case["gives"]["model"], "{}", case["about"]);
            }
            assert!(case["about"] != "as it is meant to be" || took_over == 0);
        }
        assert!(took_over >= 3, "{took_over}");
    }

    #[test]
    fn what_is_no_number_and_no_event_counts_nothing() {
        let mut reader = Reader::new(Kind::Claude);
        for event in [
            json!(null),
            json!(7),
            json!([]),
            json!({ "type": "message_start" }),
            json!({ "type": "content_block_delta", "delta": { "type": "text_delta", "text": 7 } }),
            json!({ "type": "message_delta", "usage": { "input_tokens": "many", "output_tokens": -4 } }),
            json!({ "type": "constructor" }),
            json!({ "type": "message_stop" }),
        ] {
            assert!(!reader.is_over());
            assert_eq!(reader.push(format!("data: {event}\n\n").as_bytes()), []);
        }
        assert!(reader.is_over());
        assert_eq!(reader.end(), End { read: None, written: Some(0), ..End::default() });
    }

    #[test]
    fn nothing_said_about_its_length_is_not_nothing_used() {
        for (kind, usage, wanted) in [
            (Kind::Claude, json!({}), (None, None)),
            (Kind::Claude, json!({ "output_tokens": 0 }), (None, Some(0))),
            (Kind::Claude, json!({ "iterations": [{}] }), (None, None)),
            (Kind::Own, json!({ "prompt_tokens": 0, "completion_tokens": 3 }), (Some(0), Some(3))),
            (Kind::Own, json!({}), (None, None)),
        ] {
            let event = match kind {
                Kind::Own => json!({ "choices": [], "usage": usage }),
                _ => json!({ "type": "message_delta", "usage": usage }),
            };
            let mut reader = Reader::new(kind);
            reader.push(format!("data: {event}\n\n").as_bytes());
            let End { read, written, .. } = reader.end();
            assert_eq!((read, written), wanted, "{event}");
        }
    }

    #[test]
    fn little_is_kept_of_what_a_program_only_thinks() {
        let mut reader = Reader::new(Kind::Own);
        let mut say = |content: &str| {
            let heard = reader
                .push(format!("data: {}\n\n", json!({ "choices": [{ "delta": { "content": content } }] })).as_bytes());
            (heard, reader.held.len())
        };
        say("<think>");
        for _ in 0..1000 {
            let (heard, held) = say("hm, tapi menurutku €… ");
            assert!(heard.is_empty() && held <= "</think>".len());
        }
        say("</thi");
        assert_eq!(say("nk>yes").0, [Heard::Text("yes".into())]);
    }

    #[test]
    fn a_recording_is_written_down() {
        for case in cases("listening") {
            let kind = Kind::of(case["kind"].as_str().unwrap()).unwrap();
            let is = written_down(kind, &case["body"], case["seconds"].as_f64().unwrap());
            let gives = match &is {
                Ok(written) => {
                    let mut gives = json!(written);
                    gives["why"] = Value::Null;
                    let parts: String = written.parts.iter().map(|part| part.text.as_str()).collect();
                    assert!(parts.is_empty() || parts == written.text, "{}", case["about"]);
                    gives
                }
                Err(why) => json!({ "why": why }),
            };
            assert_eq!(gives, case["gives"], "{}", case["about"]);
        }
    }
}
