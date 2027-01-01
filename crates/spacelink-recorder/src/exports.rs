//! The chats of claude.ai, ChatGPT and Gemini, from the archive that each of them
//! gives of somebody's data. What is said in a browser or on a phone is kept by
//! those companies and not on this PC, so this is the way to it.

use std::collections::{BTreeMap, HashSet};
use std::fs::File;
use std::io::Read;
use std::path::Path;

use chrono::{DateTime, Local};
use serde_json::Value;

use crate::session::{CHATGPT, CLAUDE, GEMINI, Session, Turn, time};

const NO_CHATS: &str = "There are no chats in it that SpaceLink knows. Choose the .zip that claude.ai, ChatGPT or Google Takeout gave you, or the conversations.json or MyActivity.json in it.";
const AS_JSON: &str = "The Gemini activity in it is in HTML. In Google Takeout choose My Activity, then Multiple formats, and JSON for the activity records, and export again.";

/// The chats in an archive, or in a file that was in one.
pub fn read(path: &Path) -> Result<Vec<Session>, String> {
    let failed = |error: &dyn std::fmt::Display| format!("{} could not be read ({error}).", path.display());
    let mut file = File::open(path).map_err(|error| failed(&error))?;
    let is_zip = path.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("zip"));
    let (mut all, mut as_html) = (Vec::new(), false);
    if is_zip {
        let mut archive = zip::ZipArchive::new(file).map_err(|error| failed(&error))?;
        for nth in 0..archive.len() {
            let mut entry = archive.by_index(nth).map_err(|error| failed(&error))?;
            let Ok(path) = entry.name().map(|name| name.to_string()) else { continue };
            let name = path.rsplit('/').next().unwrap_or_default().to_lowercase();
            as_html |= name.ends_with(".html") && path.contains("Gemini");
            if may_hold_chats(&name) {
                let mut whole = Vec::new();
                entry.read_to_end(&mut whole).map_err(|error| failed(&error))?;
                all.extend(chats(&whole));
            }
        }
    } else {
        let mut whole = Vec::new();
        file.read_to_end(&mut whole).map_err(|error| failed(&error))?;
        all = chats(&whole);
    }
    all.retain(|session| !session.turns.is_empty());
    if all.is_empty() {
        return Err(if as_html { AS_JSON } else { NO_CHATS }.into());
    }
    Ok(all)
}

/// `conversations.json`, which a large archive has in several parts, and the
/// activity, whose name is in the user's language.
fn may_hold_chats(name: &str) -> bool {
    name.ends_with(".json")
        && ![
            "users.json",
            "user.json",
            "projects.json",
            "memories.json",
            "message_feedback.json",
            "shared_conversations.json",
        ]
        .contains(&name)
}

fn chats(whole: &[u8]) -> Vec<Session> {
    let Ok(Value::Array(entries)) = serde_json::from_slice::<Value>(whole) else { return Vec::new() };
    let Some(first) = entries.first() else { return Vec::new() };
    if first["chat_messages"].is_array() {
        entries.iter().map(claude).collect()
    } else if first["mapping"].is_object() {
        entries.iter().map(chatgpt).collect()
    } else if entries.iter().any(is_of_gemini) {
        gemini(&entries)
    } else {
        Vec::new()
    }
}

fn claude(chat: &Value) -> Session {
    let mut session = Session::new(CLAUDE, chat["uuid"].as_str().unwrap_or_default());
    session.title = chat["name"].as_str().filter(|name| !name.trim().is_empty()).map(String::from);
    let begun = time(chat["created_at"].as_str()).unwrap_or_default();
    for message in chat["chat_messages"].as_array().into_iter().flatten() {
        let blocks = message["content"].as_array().into_iter().flatten();
        let texts: Vec<&str> =
            blocks.filter(|block| block["type"] == "text").filter_map(|block| block["text"].as_str()).collect();
        let text =
            if texts.is_empty() { message["text"].as_str().unwrap_or_default().into() } else { texts.join("\n\n") };
        let text = text.trim();
        if message["sender"] == "human" {
            let names = ["attachments", "files"].iter().flat_map(|key| message[*key].as_array().into_iter().flatten());
            let names: Vec<&str> = names.filter_map(|file| file["file_name"].as_str()).collect();
            let with = if names.is_empty() { String::new() } else { format!("\n\n(With {})", names.join(", ")) };
            let asked = format!("{text}{with}").trim().to_string();
            session.asked(time(message["created_at"].as_str()).unwrap_or(begun), asked);
        } else {
            session.answered(text);
        }
    }
    finished(session)
}

fn chatgpt(chat: &Value) -> Session {
    let id = chat["conversation_id"].as_str().or_else(|| chat["id"].as_str()).unwrap_or_default();
    let mut session = Session::new(CHATGPT, id);
    session.title = chat["title"].as_str().filter(|title| !title.trim().is_empty()).map(String::from);
    let seconds = |value: &Value| value.as_f64().and_then(|at| DateTime::from_timestamp(at as i64, 0));
    let begun = seconds(&chat["create_time"]).unwrap_or_default();
    // A chat is a tree: what was asked anew is a branch. The way back from its end
    // is the chat as the user saw it last.
    let (mut way, mut seen) = (Vec::new(), HashSet::new());
    let mut at = chat["current_node"].as_str();
    while let Some(node) = at.filter(|node| seen.insert(node.to_string())) {
        way.push(&chat["mapping"][node]["message"]);
        at = chat["mapping"][node]["parent"].as_str();
    }
    for message in way.into_iter().rev() {
        if message["metadata"]["is_visually_hidden_from_conversation"] == true {
            continue;
        }
        let kind = message["content"]["content_type"].as_str().unwrap_or_default();
        if !matches!(kind, "text" | "multimodal_text") {
            continue;
        }
        let parts = message["content"]["parts"].as_array().into_iter().flatten();
        let text = parts.filter_map(Value::as_str).collect::<Vec<_>>().join("\n\n");
        match message["author"]["role"].as_str() {
            Some("user") if !text.trim().is_empty() => {
                session.asked(seconds(&message["create_time"]).unwrap_or(begun), text.trim().to_string());
            }
            // To a tool it says other things than to the user.
            Some("assistant") if matches!(message["recipient"].as_str(), None | Some("all")) => session.answered(&text),
            _ => {}
        }
    }
    finished(session)
}

fn finished(mut session: Session) -> Session {
    session.turns.retain(|turn| !turn.asked.is_empty() || !turn.answered.is_empty());
    session.turns.iter_mut().for_each(|turn| turn.done = true);
    session
}

fn is_of_gemini(entry: &Value) -> bool {
    let says = |value: &Value| value.as_str().is_some_and(|text| text.contains("Gemini"));
    says(&entry["header"]) || entry["products"].as_array().is_some_and(|products| products.iter().any(says))
}

/// Google keeps a line for each question. Which chat it was in it says at most in an
/// address, so those without one are put together by day.
fn gemini(entries: &[Value]) -> Vec<Session> {
    let mut all: BTreeMap<String, Session> = BTreeMap::new();
    for entry in entries.iter().filter(|entry| is_of_gemini(entry)) {
        let Some(at) = time(entry["time"].as_str()) else { continue };
        let Some((asked, answered)) = question(entry) else { continue };
        let chat = entry["titleUrl"].as_str().and_then(|url| url.split_once("/app/"));
        let chat = chat.map(|(_, id)| id.trim_start_matches("c/").split(['?', '#', '/']).next().unwrap_or_default());
        let id = match chat.filter(|id| !id.is_empty()) {
            Some(id) => id.to_string(),
            None => at.with_timezone(&Local).format("day-%Y-%m-%d").to_string(),
        };
        let session = all.entry(id.clone()).or_insert_with(|| Session::new(GEMINI, &id));
        session.turns.push(Turn { at, asked, answered, files: Vec::new(), done: true });
    }
    let mut all: Vec<Session> = all.into_values().collect();
    for session in &mut all {
        session.turns.sort_by_key(|turn| turn.at);
        if session.id.starts_with("day-") {
            session.title = Some("Gemini".into());
        }
    }
    all
}

fn question(entry: &Value) -> Option<(String, String)> {
    let detail = |name: &str| {
        let mut all = entry["details"].as_array().into_iter().flatten();
        all.find(|detail| detail["name"] == name)
            .and_then(|detail| detail["value"].as_str())
            .map(|text| text.trim().to_string())
    };
    if let Some(asked) = detail("Request") {
        return Some((asked, detail("Response").unwrap_or_default()));
    }
    let answers = entry["safeHtmlItem"].as_array().into_iter().flatten();
    let answer: Vec<String> = answers.filter_map(|item| item["html"].as_str()).map(plain).collect();
    let title = entry["title"].as_str()?.trim();
    // "Prompted …" in the user's language: with an answer, or with that word, it is a question.
    let asked = ["Prompted ", "Said ", "Asked "].iter().find_map(|word| title.strip_prefix(word));
    match (asked, answer.is_empty()) {
        (Some(asked), _) => Some((asked.to_string(), answer.join("\n\n"))),
        (None, false) => Some((title.to_string(), answer.join("\n\n"))),
        (None, true) => None,
    }
}

/// The text of a piece of HTML, with its paragraphs and list items.
fn plain(html: &str) -> String {
    let (mut out, mut rest) = (String::new(), html);
    while let Some((before, after)) = rest.split_once('<') {
        out.push_str(before);
        let Some((tag, after)) = after.split_once('>') else {
            rest = "";
            break;
        };
        let name = tag.trim_start_matches('/').split([' ', '/']).next().unwrap_or_default().to_lowercase();
        match (name.as_str(), tag.starts_with('/')) {
            ("br", _) | ("tr" | "li", true) => out.push('\n'),
            ("li", false) => out.push_str("- "),
            ("p" | "div" | "ul" | "ol" | "table" | "pre" | "h1" | "h2" | "h3" | "h4", true) => out.push_str("\n\n"),
            _ => {}
        }
        rest = after;
    }
    out.push_str(rest);
    for (code, sign) in
        [("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&nbsp;", " "), ("&amp;", "&")]
    {
        out = out.replace(code, sign);
    }
    let mut lines: Vec<&str> = Vec::new();
    for line in out.lines().map(str::trim_end) {
        if !(line.is_empty() && lines.last().is_none_or(|last| last.is_empty())) {
            lines.push(line);
        }
    }
    lines.join("\n").trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read_json(json: &str) -> Vec<Session> {
        chats(json.as_bytes())
    }

    #[test]
    fn a_chat_of_claude_ai() {
        let all = read_json(
            r#"[{"uuid":"u1","name":"Resep","created_at":"2026-12-30T01:00:00Z","chat_messages":[
            {"sender":"human","text":"Resep rendang?","content":[{"type":"text","text":"Resep rendang?"}],"created_at":"2026-12-30T01:00:01.5Z","files":[{"file_name":"foto.jpg"}]},
            {"sender":"assistant","text":"x","content":[{"type":"thinking","thinking":"hm"},{"type":"text","text":"Santan dulu."},{"type":"tool_use","name":"web","input":{}},{"type":"text","text":"Lalu daging."}],"created_at":"2026-12-30T01:00:09Z"}]}]"#,
        );
        assert_eq!((all.len(), all[0].title.as_deref(), all[0].id.as_str()), (1, Some("Resep"), "u1"));
        assert_eq!(all[0].turns[0].asked, "Resep rendang?\n\n(With foto.jpg)");
        assert_eq!(all[0].turns[0].answered, "Santan dulu.\n\nLalu daging.");
    }

    #[test]
    fn a_chat_of_chatgpt_as_it_was_seen_last() {
        let all = read_json(
            r#"[{"conversation_id":"c1","title":"Cuti","create_time":1798700000.1,"current_node":"d","mapping":{
            "r":{"parent":null,"message":null},
            "s":{"parent":"r","message":{"author":{"role":"system"},"content":{"content_type":"text","parts":[""]}}},
            "a":{"parent":"s","message":{"author":{"role":"user"},"create_time":1798700001.0,"content":{"content_type":"multimodal_text","parts":[{"content_type":"image_asset_pointer"},"Buat surat cuti"]}}},
            "old":{"parent":"a","message":{"author":{"role":"assistant"},"recipient":"all","content":{"content_type":"text","parts":["Lama"]}}},
            "b":{"parent":"a","message":{"author":{"role":"assistant"},"recipient":"web.run","content":{"content_type":"code","text":"x"}}},
            "c":{"parent":"b","message":{"author":{"role":"tool"},"content":{"content_type":"text","parts":["hasil"]}}},
            "d":{"parent":"c","message":{"author":{"role":"assistant"},"recipient":"all","content":{"content_type":"text","parts":["Ini suratnya."]}}}}}]"#,
        );
        assert_eq!(all[0].turns.len(), 1);
        assert_eq!(
            (all[0].turns[0].asked.as_str(), all[0].turns[0].answered.as_str()),
            ("Buat surat cuti", "Ini suratnya.")
        );
    }

    #[test]
    fn what_google_keeps_of_gemini() {
        let all = read_json(
            r#"[{"header":"Gemini Apps","title":"Prompted apa itu kompos?","time":"2026-12-30T03:00:00.123Z","products":["Gemini Apps"],"safeHtmlItem":[{"html":"<p>Daun &amp; sisa:</p><ul><li>daun</li><li>sisa</li></ul>"}]},
            {"header":"Gemini Apps","title":"Gave feedback","time":"2026-12-30T03:01:00Z"},
            {"header":"Gemini","title":"Used Gemini Apps","titleUrl":"https://gemini.google.com/app/c/abc?x=1","time":"2026-12-29T03:00:00Z","details":[{"name":"Request","value":"Halo"},{"name":"Response","value":"Hai"}]},
            {"header":"YouTube","title":"Watched x","time":"2026-12-29T03:00:00Z"}]"#,
        );
        assert_eq!(all.len(), 2);
        assert_eq!((all[0].id.as_str(), all[0].turns[0].answered.as_str()), ("abc", "Hai"));
        assert_eq!(all[1].turns[0].asked, "apa itu kompos?");
        assert_eq!(all[1].turns[0].answered, "Daun & sisa:\n\n- daun\n- sisa");
        assert!(read_json("[]").is_empty() && read_json(r#"[{"a":1}]"#).is_empty() && read_json("{").is_empty());
    }
}
