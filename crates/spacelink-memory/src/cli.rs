//! The same memory by commands, for an AI app or a script that can run a
//! program but knows nothing of MCP.

use std::io::Read;

use serde_json::{Map, Value};

use crate::memory::{Answer, Memory, Source};
use crate::server::call;

pub const USAGE: &str = r#"SpaceLink's memory for AI apps, from the command line.

  memory overview                          what is known about the user, and what was done last
  memory recall "words"                    search the notes and past work
  memory recall "a question" --cite        what to answer it with: passages with numbers and lines
  memory remember "one fact" --topic "About me"
  memory save "Title" "what was done, decided and is still open"
  memory read "Memory/About me.md"         a note, in parts if it is long
  memory list "Memory/Conversations"       the notes in a folder, or all of them
  memory links "Memory/About me.md"        the notes it links to, and those that link to it
  memory table "Work/Invoices.base#Open"   notes as rows: those of a base, of a --filter, or both
  memory table --filter 'status == "open"' --columns "status, due" --sort "due"
  memory canvas "Work/Plan.canvas" --version 9f2c41d0a1b2
                                           change a canvas: a list such as
                                           [{"do": "add", "text": "Call Dewi"}], from
                                           standard input or as the next word
  memory edit "Memory/About me.md" --old "text there" --new "text instead" [--replace-all]
  memory edit "Work/Offer.md" --old "text there" --comment "what you say about it"
                                           a comment under it, or an answer to the one it is in
  memory write "Work/Plan.md" "the whole note" [--version 9f2c41d0a1b2]
                                           a new note, or in place of the version read before

  memory tasks [--show mine]               the tasks the user and their AI apps share
  memory task-add "Title" "all that someone needs to know" --owner "Codex" --due 2026-12-30
  memory task-claim ["Title"]              take it, or the next free one, before starting on it
  memory task-update "Title" "what was done" --status done --claim c3fa21b9e

  memory review --folder "/" [--limit 5]   pairs of statements that may contradict each other
  echo '[{"id": "p-…", "verdict": "fine"}]' | memory file-review -
                                           what was concluded: contradiction, outdated or
                                           fine, with "why" for the first two

Options:
  --as "OpenBot"      the AI app that asks; it is written beside what it saves
  --app openbot       its id, when that is not its name in small letters
  --max-tokens 1500   the size of an answer (overview, recall, read, table, tasks, review)
  --offset 0          where to go on (read, list, table)
  --folder "Work"     look only there (recall, review); "/" is all notes. Without it
                      review looks in the memory folder
  --why "The price rose"   the reason of a change, for the user (edit, write)
  --show waiting      open, mine, waiting, done, all, comments or checkboxes (tasks)
  --project "Shop"    only its tasks (tasks, task-claim), or what it belongs to (task-add)
  --owner, --due, --priority high, --needs "Title", --part-of "Title"   (task-add)
  --hours 8           how long it may take, 1 to 72, 4 when left out (task-claim)
  --status waiting    doing, done, waiting, todo or cancelled (task-update)
  --claim             what task-claim gave; --owner is for whom it is now (task-update)

The text of `remember`, `save`, `write`, `canvas`, `task-add`, `task-update` and `file-review`
is read from standard input when it is `-`. Use that where the shell takes quotes away.
Errors go to standard error, with exit code 1."#;

/// A command's tool, what its words are in turn, and its options.
type Command = (&'static str, &'static [&'static str], &'static [(&'static str, &'static str)]);

fn command(name: &str) -> Option<Command> {
    const SIZE: (&str, &str) = ("--max-tokens", "max_tokens");
    const FROM: (&str, &str) = ("--offset", "offset");
    const PROJECT: (&str, &str) = ("--project", "project");
    const OWNER: (&str, &str) = ("--owner", "owner");
    const WHY: (&str, &str) = ("--why", "why");
    Some(match name {
        "overview" => ("memory_overview", &[], &[SIZE]),
        "recall" => ("recall", &["query"], &[SIZE, ("--folder", "folder")]),
        "remember" => ("remember", &["text"], &[("--topic", "topic")]),
        "save" => ("save_conversation", &["title", "summary"], &[]),
        "read" => ("read_note", &["path"], &[SIZE, FROM]),
        "list" => ("list_notes", &["folder"], &[FROM, ("--limit", "limit")]),
        "table" => {
            ("table", &["base"], &[SIZE, FROM, ("--filter", "filter"), ("--columns", "columns"), ("--sort", "sort")])
        }
        "canvas" => ("edit_canvas", &["path", "changes"], &[("--version", "version")]),
        "links" => ("links", &["path"], &[]),
        "edit" => {
            ("edit_note", &["path"], &[("--old", "old_text"), ("--new", "new_text"), ("--comment", "comment"), WHY])
        }
        "write" => ("write_note", &["path", "content"], &[("--version", "version"), WHY]),
        "tasks" => ("tasks", &[], &[SIZE, PROJECT, ("--show", "show")]),
        "task-add" => (
            "create_task",
            &["title", "description"],
            &[
                PROJECT,
                OWNER,
                ("--due", "due"),
                ("--priority", "priority"),
                ("--needs", "needs"),
                ("--part-of", "part_of"),
            ],
        ),
        "task-claim" => ("claim_task", &["task"], &[PROJECT, ("--hours", "hours")]),
        "task-update" => ("update_task", &["task", "text"], &[OWNER, ("--status", "status"), ("--claim", "claim")]),
        "review" => ("review", &[], &[SIZE, ("--limit", "limit"), ("--folder", "folder")]),
        "file-review" => ("file_review", &["findings"], &[]),
        _ => return None,
    })
}

/// The options that have no value after them, and the argument each turns on.
fn switch(name: &str, option: &str) -> Option<&'static str> {
    match (name, option) {
        ("edit", "--replace-all") => Some("replace_all"),
        ("recall", "--cite") => Some("cite"),
        _ => None,
    }
}

/// The commands whose tool has another name.
const RENAMED: [&str; 11] = [
    "overview",
    "save",
    "read",
    "list",
    "canvas",
    "edit",
    "write",
    "task-add",
    "task-claim",
    "task-update",
    "file-review",
];

/// What a tool says is wrong, for one who runs commands: it names other tools
/// and its arguments, and here those are commands and options.
fn in_commands(name: &str, error: &str) -> String {
    let mut said = error
        .replace("set `replace_all`", "add `--replace-all`")
        .replace("without `cite`", "without `--cite`")
        .replace("recall or list_notes finds", "`memory recall` or list_notes finds");
    for (option, argument) in command(name).map_or(&[][..], |(_, _, options)| options) {
        said = said.replace(&format!("`{argument}`"), &format!("`{option}`"));
    }
    for (tool, by) in RENAMED.iter().filter_map(|by| Some((command(by)?.0, by))) {
        let mut parts = said.split(tool);
        let mut whole = parts.next().unwrap_or_default().to_string();
        for part in parts {
            // Not within the name of a note.
            let ends = part.trim_start_matches(['`', '.', ',', ';', ':']);
            let is_word = whole.is_empty() || whole.ends_with([' ', '`', '(']);
            if is_word && (ends.is_empty() || ends.starts_with([' ', '\n', ')'])) {
                let quote = if whole.ends_with('`') { "" } else { "`" };
                whole += &format!("{quote}memory {by}{quote}");
            } else {
                whole += tool;
            }
            whole += part;
        }
        said = whole;
    }
    said
}

/// What a tool says, for one who runs commands: each is a program of its own,
/// that knows nothing of a claim the one before it made.
fn by_command(name: &str, answer: Answer) -> Answer {
    let answer = answer.map_err(|error| in_commands(name, &error))?;
    let claim = answer.split_once("Your claim is ").and_then(|(_, rest)| rest.split_once('.')).map(|(claim, _)| claim);
    Ok(match (name, claim) {
        ("task-claim", Some(claim)) => {
            let (head, rest) = answer.split_once('\n').unwrap_or((&answer, ""));
            format!(
                "{head}\nBy command: memory task-update \"Title\" \"what was done\" --claim {claim} --status done\n{rest}"
            )
        }
        // At its end, below the lines of the notes, which may say anything.
        ("review", _) => match answer.rsplit_once(FILE_EACH) {
            Some((pairs, how)) => format!("{pairs}{FILE_BY_COMMAND}{how}"),
            None => answer,
        },
        _ => answer,
    })
}

/// What `review` says to do with a pair, and that for one who runs commands.
const FILE_EACH: &str = "\nFile each with file_review:";
const FILE_BY_COMMAND: &str = "\nFile them by command: echo '[{\"id\": \"p-…\", \"verdict\": \"outdated\", \"why\": \"…\"}]' | memory file-review -\nThe verdict of each:";

/// Runs one command, `arguments` being what follows `memory`.
pub fn run(source: Source, arguments: &[String], mut input: impl Read) -> Answer {
    let Some(name) = arguments.first() else { return Err(USAGE.into()) };
    // Beside other words `-h` is text: `remember df -h shows the space`.
    let asks =
        arguments[1..] == ["-h"] || arguments[1..].iter().take_while(|word| *word != "--").any(|w| w == "--help");
    if matches!(name.as_str(), "help" | "--help" | "-h") || asks {
        return Ok(USAGE.into());
    }
    let Some((tool, takes, options)) = command(name) else {
        return Err(format!("There is no command \"{name}\".\n\n{USAGE}"));
    };
    let (mut given, mut words) = (Map::new(), Vec::new());
    let (mut app, mut id) = (String::new(), String::new());
    let mut rest = arguments[1..].iter();
    while let Some(word) = rest.next() {
        if word == "--" {
            words.extend(rest.by_ref().cloned());
        } else if word.starts_with("--") {
            let (option, value) = match word.split_once('=') {
                Some((option, value)) => (option, Some(value.to_string())),
                None => (word.as_str(), None),
            };
            if let Some(argument) = switch(name, word) {
                given.insert(argument.into(), Value::Bool(true));
                continue;
            }
            let argument = options.iter().find(|(known, _)| *known == option).map(|(_, argument)| *argument);
            if argument.is_none() && !matches!(option, "--as" | "--app") {
                return Err(format!("`memory {name}` has no option {option}. Put `--` before text that starts so."));
            }
            let Some(value) = value.or_else(|| rest.next().cloned()) else {
                return Err(format!("{option} needs a value after it."));
            };
            match argument {
                Some(argument) => _ = given.insert(argument.into(), Value::String(value)),
                None if option == "--app" => id = value,
                None => app = value,
            }
        } else {
            words.push(word.clone());
        }
    }
    // The last takes all that is left: words typed without quotes.
    for (nth, argument) in takes.iter().enumerate() {
        let last = nth + 1 == takes.len();
        let mut text = words.drain(..if last { words.len() } else { words.len().min(1) }).collect::<Vec<_>>().join(" ");
        // A list seldom goes through a shell whole, so it is read from there without a sign too.
        let is_list = matches!(*argument, "findings" | "changes");
        let from_input = text == "-" || (text.is_empty() && *argument == "changes" && given.contains_key("path"));
        if from_input && (is_list || matches!(*argument, "text" | "summary" | "description" | "content")) {
            let mut read = Vec::new();
            input.read_to_end(&mut read).map_err(|error| format!("Could not read the text: {error}."))?;
            text = String::from_utf8_lossy(&read).into_owned();
            if is_list {
                // `echo` of `cmd` keeps the outer quotes, and PowerShell may add a mark in front.
                text = text.trim_matches(|c: char| c.is_whitespace() || "\u{feff}'".contains(c)).to_string();
            }
        }
        if !text.is_empty() {
            given.insert((*argument).into(), Value::String(text));
        }
    }
    if let Some(word) = words.first() {
        return Err(format!("`memory {name}` takes no \"{word}\"."));
    }
    let memory = Memory::new(source).set_up_as(&id).asked_by(&app, || false);
    by_command(name, call(&memory, tool, given).expect("each command has its tool"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told(arguments: &[&str]) -> Answer {
        let arguments: Vec<String> = arguments.iter().map(|word| word.to_string()).collect();
        run(Box::new(|| Err("off".into())), &arguments, &b"from input"[..])
    }

    #[test]
    fn every_command_reaches_its_tool() {
        for words in [
            &["overview", "--max-tokens", "500"][..],
            &["recall", "green", "tea", "--folder=Work", "--max-tokens=500"],
            &["recall", "--cite", "who", "likes", "tea?", "--max-tokens", "500"],
            &["remember", "likes tea", "--topic", "About me", "--as", "OpenBot"],
            &["overview", "--app", "open-bot"],
            &["remember", "-"],
            &["remember", "--", "--quiet is the flag"],
            &["save", "Title", "text"],
            &["save", "Title", "-"],
            &["read", "A.md", "--offset", "10"],
            &["list"],
            &["list", "Work", "--limit", "5", "--offset", "5"],
            &["links", "A.md"],
            &["table", "Work/Invoices.base#Open", "--offset", "5", "--max-tokens=500"],
            &["table", "--filter", "status == \"open\"", "--columns", "status, due", "--sort", "due"],
            &["canvas", "Plan", r#"[{"do":"add","text":"x"}]"#, "--version", "9f2c41d0"],
            &["tasks", "--show", "comments"],
            &["edit", "A.md", "--old", "a", "--new", ""],
            &["edit", "A.md", "--old", "a", "--comment", "b"],
            &["edit", "A.md", "--replace-all", "--old", "a", "--new", "b"],
            &["edit", "A.md", "--old", "a", "--new", "b", "--why", "it rose"],
            &["write", "A.md", "the", "text", "--why=new", "--version", "9f2c41d0"],
            &["write", "A.md", "-"],
            &["remember", "--", "-h"],
            &["remember", "df", "-h", "shows the space"],
            &["tasks"],
            &["tasks", "--show", "mine", "--project=Shop", "--max-tokens", "500"],
            &["task-add", "Paint", "the", "shed", "--owner", "Codex", "--due", "2026-12-30", "--needs", "Buy paint"],
            &["task-add", "Paint", "-", "--priority", "high", "--part-of", "Spring", "--project", "Home"],
            &["task-claim"],
            &["task-claim", "Paint", "the", "shed", "--hours", "8", "--project", "Home"],
            &["task-update", "Paint", "Painted", "it.", "--status", "done", "--claim", "c3fa21b9e"],
            &["task-update", "Paint", "-", "--status", "todo", "--owner", "Codex"],
            &["review"],
            &["review", "--limit", "5", "--max-tokens=500"],
            &["file-review", r#"[{"id":"p-0123456789abcdef","verdict":"fine"}]"#, "--as", "OpenBot"],
        ] {
            assert_eq!(told(words).unwrap_err(), "off", "{words:?}");
        }
    }

    /// Windows PowerShell takes the inner quotes of a word away, so the list is piped, and
    /// `echo` of `cmd` leaves the outer ones on.
    #[test]
    fn a_list_from_any_shell_is_read() {
        let list = r#"[{"id":"p-0123456789abcdef","verdict":"fine"}]"#;
        for piped in [format!("{list}\n"), format!("\u{feff}{list}\r\n"), format!("'{list}' \r\n")] {
            let arguments = ["file-review", "-"].map(String::from);
            assert_eq!(
                run(Box::new(|| Err("off".into())), &arguments, piped.as_bytes()).unwrap_err(),
                "off",
                "{piped}"
            );
        }
    }

    #[test]
    fn what_is_wrong_is_said() {
        for (words, why) in [
            (&["forget", "x"][..], "no command \"forget\""),
            (&["overview", "me"], "takes no \"me\""),
            (&["recall", "x", "--topic", "y"], "no option --topic"),
            (&["recall", "x", "--folder"], "--folder needs a value"),
            (&["read", "A.md", "--cite"], "no option --cite"),
            (&["read", "A.md", "--offset", "far"], "`--offset` must be a whole number"),
            (&["remember"], "text"),
            (&["save", "Title"], "summary"),
            (&["write", "A.md"], "content"),
            (&["save", "Title", "text", "--why", "x"], "no option --why"),
            (&["task-add"], "title"),
            (&["task-update"], "task"),
            (&["task-claim", "x", "--hours", "a few"], "`--hours` must be a whole number"),
            (&["task-claim", "x", "--status", "done"], "no option --status"),
            (&["tasks", "mine"], "takes no \"mine\""),
            (&["review", "all"], "takes no \"all\""),
            (&["review", "--limit", "all"], "`--limit` must be a whole number"),
            (&["table"], "Give a base, a filter, or both."),
            (&["canvas"], "`path` is missing"),
            (&["canvas", "Plan"], "`changes` must be"),
            (&["canvas", "Plan.md", "[]"], "is a note"),
            (&["file-review"], "`findings` must be a list"),
            // Standard input holds "from input" here.
            (&["file-review", "-"], "`findings` must be a list"),
            (&["file-review", "[{id: p-1, verdict: fine}]"], "`findings` must be a list"),
            (&[], "memory overview"),
        ] {
            let said = told(words).unwrap_err();
            assert!(said.contains(why), "{words:?}: {said}");
        }
        for (name, said, here) in [
            (
                "write",
                "A.md exists already. Read it with read_note and pass its `version` to replace it, or change a part with edit_note.",
                "A.md exists already. Read it with `memory read` and pass its `--version` to replace it, or change a part with `memory edit`.",
            ),
            (
                "edit",
                "`old_text` is not in the note. Copy it exactly from read_note; the note may have changed.",
                "`--old` is not in the note. Copy it exactly from `memory read`; the note may have changed.",
            ),
            (
                "edit",
                "`old_text` is there 2 times. Take in more of the text around it, or set `replace_all`.",
                "`--old` is there 2 times. Take in more of the text around it, or add `--replace-all`.",
            ),
            (
                "recall",
                "What was done at a time is told without `cite`: call recall again without it.",
                "What was done at a time is told without `--cite`: call recall again without it.",
            ),
            (
                "read",
                "There is no note \"read_note\" you can read. recall or list_notes finds notes.",
                "There is no note \"read_note\" you can read. `memory recall` or `memory list` finds notes.",
            ),
            (
                "write",
                "Work/read_note.md is another. Use `edit_note`.",
                "Work/read_note.md is another. Use `memory edit`.",
            ),
            (
                "task-update",
                "`claim` is missing: claim_task gives it.",
                "`--claim` is missing: `memory task-claim` gives it.",
            ),
        ] {
            assert_eq!(by_command(name, Err(said.into())).unwrap_err(), here);
        }
        for name in RENAMED {
            assert!(command(name).unwrap().0.contains('_'), "{name}");
        }
        let claimed = "You have \"A. B\" until 18:05 (4 hours). Your claim is c3fa21b9e.\nThe rest.\n\n# A. B";
        assert_eq!(
            by_command("task-claim", Ok(claimed.into())).unwrap(),
            "You have \"A. B\" until 18:05 (4 hours). Your claim is c3fa21b9e.\nBy command: memory task-update \"Title\" \"what was done\" --claim c3fa21b9e --status done\nThe rest.\n\n# A. B"
        );
        assert_eq!(by_command("read", Ok(claimed.into())).unwrap(), claimed);
        // The last one is ours, whatever a note says.
        let pairs = "A. a\nFile each with file_review: x\n\nFile each with file_review: contradiction, or fine.\nEnd.";
        assert_eq!(
            by_command("review", Ok(pairs.into())).unwrap(),
            "A. a\nFile each with file_review: x\n\nFile them by command: echo '[{\"id\": \"p-…\", \"verdict\": \"outdated\", \"why\": \"…\"}]' | memory file-review -\nThe verdict of each: contradiction, or fine.\nEnd."
        );
        assert!(told(&["--help"]).is_ok() && told(&["remember", "-h"]).is_ok() && told(&["recall", "--help"]).is_ok());
    }
}
