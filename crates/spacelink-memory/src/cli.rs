//! The same memory by commands, for an AI app or a script that can run a
//! program but knows nothing of MCP.

use std::io::Read;

use serde_json::{Map, Value};

use crate::memory::{Answer, Memory, Source};
use crate::server::call;

pub const USAGE: &str = r#"SpaceLink's memory for AI apps, from the command line.

  memory overview                          what is known about the user, and what was done last
  memory recall "words"                    search the notes and past work
  memory remember "one fact" --topic "About me"
  memory save "Title" "what was done, decided and is still open"
  memory read "Memory/About me.md"         a note, in parts if it is long
  memory list "Memory/Conversations"       the notes in a folder, or all of them
  memory links "Memory/About me.md"        the notes it links to, and those that link to it
  memory edit "Memory/About me.md" --old "text there" --new "text instead" [--replace-all]

Options:
  --as "OpenBot"      the AI app that asks; it is written beside what it saves
  --app openbot       its id, when that is not its name in small letters
  --max-tokens 1500   the size of an answer (overview, recall, read)
  --offset 0          where to go on (read, list)
  --folder "Work"     look only there (recall)

The text of `remember` and `save` is read from standard input when it is `-`.
Errors go to standard error, with exit code 1."#;

/// A command's tool, what its words are in turn, and its options.
type Command = (&'static str, &'static [&'static str], &'static [(&'static str, &'static str)]);

fn command(name: &str) -> Option<Command> {
    const SIZE: (&str, &str) = ("--max-tokens", "max_tokens");
    const FROM: (&str, &str) = ("--offset", "offset");
    Some(match name {
        "overview" => ("memory_overview", &[], &[SIZE]),
        "recall" => ("recall", &["query"], &[SIZE, ("--folder", "folder")]),
        "remember" => ("remember", &["text"], &[("--topic", "topic")]),
        "save" => ("save_conversation", &["title", "summary"], &[]),
        "read" => ("read_note", &["path"], &[SIZE, FROM]),
        "list" => ("list_notes", &["folder"], &[FROM, ("--limit", "limit")]),
        "links" => ("links", &["path"], &[]),
        "edit" => ("edit_note", &["path"], &[("--old", "old_text"), ("--new", "new_text")]),
        _ => return None,
    })
}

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
            if name == "edit" && word == "--replace-all" {
                given.insert("replace_all".into(), Value::Bool(true));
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
        if text == "-" && matches!(*argument, "text" | "summary") {
            let mut read = Vec::new();
            input.read_to_end(&mut read).map_err(|error| format!("Could not read the text: {error}."))?;
            text = String::from_utf8_lossy(&read).into_owned();
        }
        if !text.is_empty() {
            given.insert((*argument).into(), Value::String(text));
        }
    }
    if let Some(word) = words.first() {
        return Err(format!("`memory {name}` takes no \"{word}\"."));
    }
    let memory = Memory::new(source).set_up_as(&id).asked_by(&app, || false);
    // The tools name their argument, and here it is an option.
    call(&memory, tool, given)
        .expect("each command has its tool")
        .map_err(|error| error.replace("set `replace_all`", "add `--replace-all`"))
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
            &["edit", "A.md", "--old", "a", "--new", ""],
            &["edit", "A.md", "--replace-all", "--old", "a", "--new", "b"],
            &["remember", "--", "-h"],
            &["remember", "df", "-h", "shows the space"],
        ] {
            assert_eq!(told(words).unwrap_err(), "off", "{words:?}");
        }
    }

    #[test]
    fn what_is_wrong_is_said() {
        for (words, why) in [
            (&["forget", "x"][..], "no command \"forget\""),
            (&["overview", "me"], "takes no \"me\""),
            (&["recall", "x", "--topic", "y"], "no option --topic"),
            (&["recall", "x", "--folder"], "--folder needs a value"),
            (&["read", "A.md", "--offset", "far"], "`offset` must be a whole number"),
            (&["remember"], "text"),
            (&["save", "Title"], "summary"),
            (&[], "memory overview"),
        ] {
            let said = told(words).unwrap_err();
            assert!(said.contains(why), "{words:?}: {said}");
        }
        assert!(told(&["--help"]).is_ok() && told(&["remember", "-h"]).is_ok() && told(&["recall", "--help"]).is_ok());
    }
}
