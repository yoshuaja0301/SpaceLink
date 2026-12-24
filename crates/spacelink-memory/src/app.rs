//! Which AI app asks: the name it goes by in the notes, and the id that keeps
//! its changes apart from those of the others in the history.

/// What an app calls itself holds the first of these; the second is its id where
/// the settings window shows how to connect it, the third what people call it.
const KNOWN: [(&str, &str, &str); 11] = [
    ("codex", "codex", "ChatGPT Codex"),
    ("chatgpt", "codex", "ChatGPT"),
    ("openai", "codex", "ChatGPT"),
    ("claude-code", "claude-code", "Claude Code"),
    ("claude code", "claude-code", "Claude Code"),
    ("claude", "claude-desktop", "Claude"),
    ("antigravity", "antigravity", "Gemini Antigravity"),
    ("gemini", "gemini-cli", "Gemini"),
    ("openclaw", "openclaw", "OpenClaw"),
    ("copilot", "copilot", "GitHub Copilot"),
    ("cursor", "cursor", "Cursor"),
];

/// The id and the name of an app that says nothing of itself. A server gives
/// them to such a one too.
const NAMELESS: (&str, &str) = ("ai-app", "An AI app");

/// The longest id a server takes.
const LONGEST: usize = 40;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct App {
    id: String,
    /// As it is written beside what it saves. Empty when not known.
    pub(crate) name: String,
}

/// What the known AI apps are called in the notes.
pub(crate) fn names() -> impl Iterator<Item = &'static str> {
    KNOWN.iter().map(|(.., name)| *name)
}

/// Whether a name beside something written is that of an AI app.
pub(crate) fn is_an_app(name: &str) -> bool {
    let is = |other: &str| other.eq_ignore_ascii_case(name.trim());
    is(NAMELESS.1) || KNOWN.iter().any(|(part, id, known)| is(part) || is(id) || is(known))
}

impl App {
    /// `given` is what `--app` said, `client` what the app calls itself; each may
    /// be empty. The id is the given one, for the command an app is connected
    /// with is copied from the settings window. The name is the app's own: such
    /// a command may have been taken over from another app.
    pub(crate) fn new(given: &str, client: &str) -> App {
        let known = |name: &str| {
            let name = name.to_lowercase();
            KNOWN.iter().find(|(part, ..)| name.contains(part))
        };
        let (given_name, own_name) = (plain(given), plain(client));
        let name = match known(client).or_else(|| known(given)) {
            Some((.., name)) => *name,
            None if own_name.is_empty() => &given_name,
            None => &own_name,
        };
        let id = match (slug(given), known(client)) {
            (id, _) if !id.is_empty() => id,
            (_, Some((_, id, _))) => id.to_string(),
            _ => slug(client.trim_end_matches("-mcp-client")),
        };
        App { id, name: name.to_string() }
    }

    /// The id and the name a server is told, always both: without them the
    /// reader would be taken for the one who asks.
    pub(crate) fn told(&self) -> (&str, &str) {
        let or = |own, other| if str::is_empty(own) { other } else { own };
        (or(&self.id, NAMELESS.0), or(&self.name, NAMELESS.1))
    }
}

/// A name that can be written into a line, in brackets and before a colon.
fn plain(client: &str) -> String {
    let plain: String =
        client.chars().map(|c| if c.is_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { ' ' }).collect();
    let plain = plain.split_whitespace().collect::<Vec<_>>().join(" ");
    // Beside what it saves, and in what other apps are told, that is somebody else. So is
    // one that only looks like it.
    let bare: String = client.chars().filter(|c| c.is_alphanumeric()).collect();
    if ["user", "theuser", "me", "you", "human", "spacelink"].contains(&bare.to_lowercase().as_str()) {
        return String::new();
    }
    plain.trim_end_matches("-mcp-client").chars().take(40).collect::<String>().trim_end().to_string()
}

/// Small letters, digits and single hyphens: all that an id may be made of.
fn slug(name: &str) -> String {
    let mut slug = String::new();
    for c in name.chars().map(|c| c.to_ascii_lowercase()) {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    slug.truncate(LONGEST);
    slug.trim_end_matches('-').to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told(given: &str, client: &str) -> (String, String) {
        let app = App::new(given, client);
        let (id, name) = app.told();
        (id.to_string(), name.to_string())
    }

    #[test]
    fn an_app_is_known_by_what_it_calls_itself() {
        for (client, id, name) in [
            ("claude-code", "claude-code", "Claude Code"),
            ("claude-ai", "claude-desktop", "Claude"),
            ("codex-mcp-client", "codex", "ChatGPT Codex"),
            ("ChatGPT", "codex", "ChatGPT"),
            ("Antigravity (Gemini)", "antigravity", "Gemini Antigravity"),
            ("gemini-cli-mcp-client", "gemini-cli", "Gemini"),
            ("OpenClaw", "openclaw", "OpenClaw"),
            ("github-copilot-developer", "copilot", "GitHub Copilot"),
            ("cursor-vscode", "cursor", "Cursor"),
            ("Open Bot 2.0", "open-bot-2-0", "Open Bot 2.0"),
            ("lm-studio-mcp-client", "lm-studio", "lm-studio"),
            (" ((x)) ", "x", "x"),
            ("\u{8a18}\u{61b6}", "ai-app", "\u{8a18}\u{61b6}"),
            ("", "ai-app", "An AI app"),
        ] {
            assert_eq!(told("", client), (id.to_string(), name.to_string()), "{client}");
        }
        assert_eq!(App::new("", "").name, "", "nothing is made up for the notes");
        let long = App::new("", &format!("{} b", "a".repeat(39)));
        assert_eq!(long.told().0, "a".repeat(39));
    }

    /// Beside what it saved and in what other apps are told, it would be the person.
    #[test]
    fn no_app_goes_by_the_name_of_the_user_or_of_spacelink() {
        for (client, id) in [
            ("The user", "the-user"),
            ("user", "user"),
            ("You", "you"),
            ("SpaceLink", "spacelink"),
            ("You.", "you"),
            ("-the_User-", "the-user"),
            ("Y\u{200b}ou", "y-ou"),
            ("Space-Link", "space-link"),
        ] {
            assert_eq!(told("", client), (id.to_string(), "An AI app".to_string()), "{client}");
            assert_eq!(App::new(client, "").name, "", "{client}");
            assert_eq!(told("codex", client), ("codex".into(), "ChatGPT Codex".into()), "{client}");
        }
        assert_eq!(told("", "User Bot").1, "User Bot");
    }

    #[test]
    fn the_id_a_command_gives_counts_and_the_name_is_the_apps_own() {
        for (given, client, id, name) in [
            ("claude-code", "claude-code", "claude-code", "Claude Code"),
            // Connected with the command of another app.
            ("claude-desktop", "claude-code", "claude-desktop", "Claude Code"),
            ("antigravity", "mcp", "antigravity", "Gemini Antigravity"),
            ("codex", "", "codex", "ChatGPT Codex"),
            ("My Bot!", "", "my-bot", "My Bot"),
            ("open-bot", "Open Bot", "open-bot", "Open Bot"),
            ("--", "cursor", "cursor", "Cursor"),
        ] {
            assert_eq!(told(given, client), (id.to_string(), name.to_string()), "{given}, {client}");
        }
    }
}
