//! The files the AI apps on this PC keep of their sessions. They are only read.
//!
//! None of these formats is promised to stay as it is. So each line counts for
//! itself: one that is not understood is passed over, and a file of which nothing
//! is understood gives a session without turns, which the caller tells of.

use std::io::BufRead;

use chrono::{DateTime, Utc};
use serde_json::Value;

use crate::session::{App, CODEX, Session, time};

/// Each line that is JSON.
fn lines(input: impl BufRead) -> impl Iterator<Item = Value> {
    input.split(b'\n').map_while(Result::ok).filter_map(|line| serde_json::from_slice(&line).ok())
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value[key].as_str()
}

/// The text of a message: a string, or blocks of which some are text.
fn said(content: &Value) -> String {
    match content {
        Value::String(text) => text.trim().to_string(),
        Value::Array(blocks) => {
            let is_text = |block: &&Value| {
                matches!(block["type"].as_str(), None | Some("text" | "input_text" | "output_text" | "Text"))
            };
            let texts =
                blocks.iter().filter(is_text).filter_map(|block| block.as_str().or_else(|| text(block, "text")));
            texts.map(str::trim).filter(|text| !text.is_empty()).collect::<Vec<_>>().join("\n\n")
        }
        _ => String::new(),
    }
}

/// `text` without the blocks `<tag>…</tag>` that an app puts in by itself.
fn without(text: &str, tag: &str) -> String {
    let (open, close) = (format!("<{tag}>"), format!("</{tag}>"));
    let (mut out, mut rest) = (String::new(), text);
    while let Some((before, after)) = rest.split_once(&open) {
        out.push_str(before);
        rest = after.split_once(&close).map_or("", |(_, after)| after);
    }
    (out + rest).trim().to_string()
}

fn within<'a>(text: &'a str, tag: &str) -> Option<&'a str> {
    let after = text.split_once(&format!("<{tag}>"))?.1;
    Some(after.split_once(&format!("</{tag}>")).map_or(after, |(inside, _)| inside).trim())
}

/// The file a tool changes, by the names its argument has in the different apps.
fn changed_file(tool: &str, arguments: &Value) -> Option<String> {
    let writes = matches!(
        tool,
        "Edit"
            | "Write"
            | "MultiEdit"
            | "NotebookEdit"
            | "write_file"
            | "replace"
            | "edit_file"
            | "write_to_file"
            | "replace_file_content"
            | "multi_replace_file_content"
    );
    let names = ["file_path", "notebook_path", "TargetFile", "path"];
    let file = names.iter().filter(|_| writes).find_map(|name| text(arguments, name))?;
    // Antigravity writes each argument as JSON within the JSON.
    Some(serde_json::from_str::<String>(file).unwrap_or_else(|_| file.to_string()))
}

/// Claude Code, and Claude Cowork, which keeps the same lines in `audit.jsonl`.
pub fn claude(app: App, id: &str, input: impl BufRead) -> Session {
    let mut session = Session::new(app, id);
    let mut answer = String::new();
    let mut last = DateTime::<Utc>::default();
    for line in lines(input) {
        let at = time(text(&line, "timestamp").or_else(|| text(&line, "_audit_timestamp"))).unwrap_or(last);
        last = at;
        if session.folder.is_none() {
            session.folder = text(&line, "cwd").map(String::from);
        }
        let aside = line["isSidechain"] == true
            || line["isMeta"] == true
            || line["isCompactSummary"] == true
            || line["parent_tool_use_id"].is_string()
            // A branch of another session begins with a copy of it.
            || line["forkedFrom"].is_object();
        if aside {
            continue;
        }
        match text(&line, "type") {
            Some("custom-title") => session.title = text(&line, "customTitle").map(String::from).or(session.title),
            Some("ai-title") if session.title.is_none() => session.title = text(&line, "aiTitle").map(String::from),
            // What was typed while it was still at work.
            Some("attachment") if line["attachment"]["type"] == "queued_command" => {
                let more = typed(&said(&line["attachment"]["prompt"]));
                if let (Some(turn), Some(more)) = (session.now(), more) {
                    turn.asked = format!("{}\n\n{more}", turn.asked).trim().to_string();
                    turn.done = false;
                }
            }
            Some("user") => {
                let content = &line["message"]["content"];
                let is_result = |block: &Value| block["type"] == "tool_result";
                if content.as_array().is_some_and(|blocks| blocks.iter().any(is_result)) {
                    continue;
                }
                if let Some(asked) = typed(&said(content)) {
                    session.asked(at, asked);
                    answer.clear();
                }
            }
            Some("assistant") if line["isApiErrorMessage"] != true => {
                let message = &line["message"];
                // One answer comes in several lines, a block in each.
                let id = text(message, "id").unwrap_or_default();
                let goes_on = !id.is_empty() && id == answer;
                answer = id.to_string();
                let new = said(&message["content"]);
                let Some(turn) = session.now() else { continue };
                if !new.is_empty() {
                    turn.answered = if goes_on && !turn.answered.is_empty() && turn.answered != new {
                        format!("{}\n\n{new}", turn.answered)
                    } else {
                        new
                    };
                }
                for block in message["content"].as_array().into_iter().flatten() {
                    if block["type"] == "tool_use"
                        && let Some(file) = changed_file(text(block, "name").unwrap_or_default(), &block["input"])
                    {
                        turn.changed(&file);
                    }
                }
                turn.done = matches!(text(message, "stop_reason"), Some("end_turn" | "stop_sequence" | "max_tokens"));
            }
            _ => {}
        }
    }
    session
}

/// What the user typed in Claude Code, without what the app adds to it.
fn typed(said: &str) -> Option<String> {
    let said = without(said, "system-reminder");
    if let Some(command) = within(&said, "command-name") {
        // `/clear` and the like are not work.
        let arguments = within(&said, "command-args").unwrap_or_default();
        return (!arguments.is_empty()).then(|| format!("{command} {arguments}"));
    }
    let by_the_app =
        ["<local-command", "<task-notification", "<bash-", "[Request interrupted", "Caveat: The messages below"];
    (!said.is_empty() && !by_the_app.iter().any(|start| said.starts_with(start))).then_some(said)
}

/// Codex: in a terminal, an editor and the ChatGPT desktop app. `None` for the
/// session of a helper that Codex started by itself.
pub fn codex(id: &str, input: impl BufRead) -> Option<Session> {
    let mut session = Session::new(CODEX, id);
    let mut last = DateTime::<Utc>::default();
    for line in lines(input) {
        let at = time(text(&line, "timestamp")).unwrap_or(last);
        last = at;
        let payload = &line["payload"];
        let kind = text(payload, "type").unwrap_or_default();
        match text(&line, "type") {
            Some("session_meta") => {
                if payload["source"]["subagent"] != Value::Null || payload["thread_source"] == "subagent" {
                    return None;
                }
                if let Some(id) = text(payload, "id") {
                    session.id = id.to_string();
                }
                session.folder = text(payload, "cwd").map(String::from).or(session.folder);
            }
            Some("response_item") if kind == "message" => match text(payload, "role") {
                Some("user") => {
                    if let Some(asked) = told_codex(&payload["content"]) {
                        session.asked(at, asked);
                    }
                }
                Some("assistant") => session.answered(&said(&payload["content"])),
                _ => {}
            },
            Some("response_item") if matches!(kind, "custom_tool_call" | "function_call" | "local_shell_call") => {
                let call = text(payload, "input").or_else(|| text(payload, "arguments")).unwrap_or_default();
                // Arguments are JSON within the JSON, with its line ends written out.
                let call = call.replace("\\n", "\n");
                let marks = ["*** Update File: ", "*** Add File: ", "*** Delete File: "];
                let files =
                    call.lines().filter_map(|line| marks.iter().find_map(|mark| line.trim().strip_prefix(mark)));
                if let Some(turn) = session.now() {
                    turn.done = false;
                    files.for_each(|file| turn.changed(file));
                }
            }
            Some("event_msg") if matches!(kind, "task_complete" | "turn_complete" | "turn_aborted") => {
                let whole = text(payload, "last_agent_message").unwrap_or_default();
                session.answered(whole);
                if let Some(turn) = session.now() {
                    turn.done = true;
                }
            }
            Some("event_msg") if kind == "patch_apply_end" => {
                if let (Some(turn), Some(files)) = (session.now(), payload["changes"].as_object()) {
                    files.keys().for_each(|file| turn.changed(file));
                }
            }
            _ => {}
        }
    }
    Some(session)
}

fn told_codex(content: &Value) -> Option<String> {
    // Each block by itself: what Codex adds can stand beside what was typed.
    let blocks = content.as_array().cloned().unwrap_or_else(|| vec![content.clone()]);
    let by_the_app = |text: &String| {
        text.is_empty()
            || text.starts_with("# AGENTS.md instructions")
            || (text.starts_with('<') && text.ends_with('>') && {
                let tag: String =
                    text[1..].chars().take_while(|c| c.is_ascii_alphanumeric() || "_- ".contains(*c)).collect();
                [
                    "environment",
                    "user_instructions",
                    "permissions",
                    "turn_aborted",
                    "skill",
                    "INSTRUCTIONS",
                    "subagent",
                    "apps_",
                    "plugins_",
                    "recommended_",
                    "collaboration",
                ]
                .iter()
                .any(|start| tag.starts_with(start))
            })
    };
    let typed: Vec<String> = blocks
        .iter()
        .map(|block| said(&Value::Array(vec![block.clone()])))
        .filter(|text| !by_the_app(text))
        .map(|text| match text.split_once("## My request for Codex:") {
            Some((_, asked)) => asked.trim().to_string(),
            None => text,
        })
        .filter(|text| !text.is_empty())
        .collect();
    (!typed.is_empty()).then(|| typed.join("\n\n"))
}

/// Gemini CLI: a line for each message, or, in older versions, one file of JSON.
pub fn gemini(app: App, id: &str, mut input: impl BufRead) -> Option<Session> {
    let mut whole = Vec::new();
    input.read_to_end(&mut whole).ok()?;
    let mut session = Session::new(app, id);
    let messages = match serde_json::from_slice::<Value>(&whole) {
        Ok(mut one) if one["messages"].is_array() => {
            let messages = one["messages"].take();
            let mut all = vec![one];
            all.extend(messages.as_array().cloned().unwrap_or_default());
            all
        }
        _ => lines(whole.as_slice()).collect(),
    };
    // A message is written again when more of it is known.
    let mut latest: Vec<Value> = Vec::new();
    for message in messages {
        if let Some(id) = text(&message, "sessionId") {
            if message["kind"] == "subagent" {
                return None;
            }
            session.id = id.to_string();
        }
        if let Some(back) = text(&message, "$rewindTo") {
            if let Some(at) = latest.iter().position(|one| one["id"] == back) {
                latest.truncate(at);
            }
            continue;
        }
        if text(&message, "type").is_none() {
            continue;
        }
        match latest.iter_mut().find(|one| one["id"] == message["id"] && one["id"].is_string()) {
            Some(before) => *before = message,
            None => latest.push(message),
        }
    }
    let mut last = DateTime::<Utc>::default();
    for message in latest {
        let at = time(text(&message, "timestamp")).unwrap_or(last);
        last = at;
        match text(&message, "type") {
            Some("user") => {
                let asked = without(&said(&message["content"]), "session_context");
                if !asked.is_empty() {
                    session.asked(at, asked);
                }
            }
            Some("gemini") => {
                session.answered(&said(&message["content"]));
                let calls = message["toolCalls"].as_array().cloned().unwrap_or_default();
                if let Some(turn) = session.now() {
                    turn.done = calls.is_empty();
                    for call in calls {
                        if let Some(file) = changed_file(text(&call, "name").unwrap_or_default(), &call["args"]) {
                            turn.changed(&file);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    Some(session)
}

/// Antigravity: the app, the editor and the terminal.
pub fn antigravity(app: App, id: &str, input: impl BufRead) -> Session {
    let mut session = Session::new(app, id);
    let mut last = DateTime::<Utc>::default();
    let mut asked_at = None;
    for line in lines(input) {
        let at = time(text(&line, "created_at")).unwrap_or(last);
        last = at;
        match text(&line, "type") {
            Some("USER_INPUT") if line["source"] != "SYSTEM" => {
                let step = line["step_index"].as_i64();
                let content = said(&line["content"]);
                let asked = match within(&content, "USER_REQUEST") {
                    Some(asked) => asked.to_string(),
                    // What the app tells its model by itself comes as if it were typed.
                    None if content.starts_with('<') => continue,
                    None => content,
                };
                if !asked.is_empty() && (step.is_none() || step != asked_at) {
                    asked_at = step;
                    session.asked(at, asked);
                }
            }
            Some("PLANNER_RESPONSE") if line["status"] != "RUNNING" => {
                session.answered(&said(&line["content"]));
                let calls = line["tool_calls"].as_array().cloned().unwrap_or_default();
                for call in &calls {
                    let (tool, arguments) = (text(call, "name").unwrap_or_default(), &call["args"]);
                    if session.folder.is_none()
                        && let Some(folder) = text(arguments, "Cwd")
                    {
                        session.folder = Some(serde_json::from_str(folder).unwrap_or_else(|_| folder.to_string()));
                    }
                    if let (Some(file), Some(turn)) = (changed_file(tool, arguments), session.now()) {
                        turn.changed(&file);
                    }
                }
                if let Some(turn) = session.now() {
                    turn.done = calls.is_empty();
                }
            }
            _ => {}
        }
    }
    session
}
