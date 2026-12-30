//! The connections and their keys, who may use them and what is kept back:
//! `models.json`, beside the accounts.
//!
//! An entry that makes no sense here is passed over and stays in the file, and so
//! does every field this version does not know.

use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

use serde_json::{Map, Value, json};

use super::Refusal;
use super::kinds::Kind;
use crate::accounts::{errno_name, real_file, replace_private_file, short_text, with_file_lock};
use crate::common::AccountsError;
use crate::common::address::Address;
use crate::common::js::{number, parse_json, stringify_pretty};
use crate::common::util::{path_text, resolve_from_cwd};

pub const WINDOWS: [usize; 5] = [4096, 8192, 16384, 32768, 131_072];
pub const LONGEST_NAME: usize = 60;
const LONGEST_MODEL: usize = 200;
const USUAL_LIMIT: f64 = 300_000.0;
const USUAL_HOURS: f64 = 3.0;

/// What a model is used for: questions, pictures, recordings.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UseName {
    Answer,
    Look,
    Listen,
}

impl UseName {
    pub const ALL: [UseName; 3] = [UseName::Answer, UseName::Look, UseName::Listen];

    pub fn of(word: &str) -> Option<UseName> {
        UseName::ALL.into_iter().find(|name| name.word() == word)
    }

    pub fn word(self) -> &'static str {
        match self {
            UseName::Answer => "answer",
            UseName::Look => "look",
            UseName::Listen => "listen",
        }
    }

    /// For people.
    pub fn said(self) -> &'static str {
        match self {
            UseName::Answer => "answers",
            UseName::Look => "pictures",
            UseName::Listen => "recordings",
        }
    }
}

/// Where on another PC, and to which model, the owner allowed everything to be sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeptTo {
    pub ip: String,
    pub model: String,
}

#[derive(Clone, PartialEq, Eq)]
pub struct Connection {
    pub id: String,
    pub kind: Kind,
    pub name: String,
    pub key: Option<String>,
    pub added: Option<String>,
    /// Of a program at home.
    pub address: Option<Address>,
    /// How much it reads at once, in tokens.
    pub window: usize,
    pub kept_to: Option<KeptTo>,
}

impl Connection {
    /// `None` for an entry that makes no sense here.
    fn read(entry: &Value) -> Option<Connection> {
        let text = |name| entry.get(name).and_then(Value::as_str);
        let id = text("id").filter(|id| !id.is_empty())?.to_string();
        let kind = Kind::of(text("kind")?)?;
        let is_own = kind == Kind::Own;
        let address = text("address").filter(|_| is_own).and_then(|typed| Address::typed(typed).ok());
        let name = text("name").map(|name| short_text(name, LONGEST_NAME)).filter(|name| !name.is_empty());
        // Anything else would not even get into a request.
        let key = text("key").filter(|key| !key.is_empty() && key.bytes().all(|b| (0x21..=0x7e).contains(&b)));
        let kept = entry.get("keptTo").filter(|_| is_own);
        let kept = |name| kept.and_then(|kept| kept.get(name)).and_then(Value::as_str).map(str::to_string);
        Some(Connection {
            name: name.unwrap_or_else(|| usual_name(kind, address.as_ref())),
            key: key.map(str::to_string),
            added: text("added").map(str::to_string),
            window: entry.get("window").and_then(window_of).unwrap_or(WINDOWS[0]),
            kept_to: kept("ip").zip(kept("model")).map(|(ip, model)| KeptTo { ip, model }),
            id,
            kind,
            address,
        })
    }

    pub fn is_own(&self) -> bool {
        self.kind == Kind::Own
    }

    /// Its name for everybody else: the usual one of a program at home says where it
    /// is, and that is for the owner alone.
    pub fn name_for_others(&self) -> String {
        if self.name.starts_with(USUAL_NAME) { usual_name(self.kind, None) } else { self.name.clone() }
    }
}

/// One of the sizes there are to choose from.
pub fn window_of(typed: &Value) -> Option<usize> {
    let typed = number(typed.as_number()?);
    WINDOWS.into_iter().find(|window| *window as f64 == typed)
}

pub fn is_model(model: &str) -> bool {
    !model.is_empty() && model.chars().count() <= LONGEST_MODEL && !model.contains(char::is_control)
}

const USUAL_NAME: &str = "Program at ";

fn usual_name(kind: Kind, address: Option<&Address>) -> String {
    match kind.service() {
        Some(service) => service.service.to_string(),
        None => format!("{USUAL_NAME}{}", address.map_or("home", |address| &address.host)),
    }
}

/// The usual name, with a number behind it when somebody has it.
pub fn free_name(kind: Kind, address: Option<&Address>, taken: &[&str]) -> String {
    let name = usual_name(kind, address);
    let nth = |count: usize| if count == 1 { name.clone() } else { format!("{name} {count}") };
    (1..).map(nth).find(|free| !taken.contains(&free.as_str())).unwrap_or_default()
}

/// The model that is turned on for something.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Use {
    pub connection: String,
    pub model: String,
    /// It leaves the house.
    pub outside: bool,
    /// It can be told to think less.
    pub effort: bool,
}

impl Use {
    pub fn to_json(&self) -> Value {
        let Use { connection, model, outside, effort } = self;
        json!({ "connection": connection, "model": model, "outside": outside, "effort": effort })
    }
}

#[derive(Clone)]
pub struct Settings {
    pub connections: Vec<Connection>,
    /// In the order of [`UseName::ALL`].
    uses: [Option<Use>; 3],
    /// Not only the owner.
    pub everyone: bool,
    /// The folders that never leave. What is no list keeps everything.
    pub keep: Value,
    pub keep_hidden: bool,
    /// Tokens a day.
    pub limit: Option<f64>,
    /// Of recordings a day.
    pub hours: Option<f64>,
}

impl Settings {
    pub fn read(said: &Map<String, Value>) -> Settings {
        let mut connections: Vec<Connection> = Vec::new();
        for connection in
            said.get("connections").and_then(Value::as_array).into_iter().flatten().filter_map(Connection::read)
        {
            if !connections.iter().any(|known| known.id == connection.id) {
                connections.push(connection);
            }
        }
        let uses = UseName::ALL.map(|name| {
            let entry = said.get("uses")?.get(name.word())?;
            let id = entry.get("connection")?.as_str()?;
            let connection = connections.iter().find(|connection| connection.id == id)?;
            let is = |name| entry.get(name).and_then(Value::as_bool) == Some(true);
            Some(Use {
                connection: id.to_string(),
                model: entry.get("model")?.as_str().filter(|model| is_model(model))?.to_string(),
                outside: !connection.is_own() || is("outside"),
                effort: is("effort"),
            })
        });
        let most = |name: &str, usual: f64| match said.get(name) {
            Some(Value::Null) => None,
            Some(Value::Number(most)) if number(most) >= 0.0 => Some(number(most)),
            _ => Some(usual),
        };
        Settings {
            uses,
            connections,
            everyone: said.get("who").and_then(Value::as_str) == Some("everyone"),
            keep: said.get("keep").filter(|keep| !keep.is_null()).cloned().unwrap_or_else(|| json!([])),
            keep_hidden: said.get("keepHidden") != Some(&Value::Bool(false)),
            limit: most("limit", USUAL_LIMIT),
            hours: most("hours", USUAL_HOURS),
        }
    }

    pub fn of(&self, name: UseName) -> Option<&Use> {
        self.uses[name as usize].as_ref()
    }

    pub fn connection(&self, id: &str) -> Option<&Connection> {
        self.connections.iter().find(|connection| connection.id == id)
    }

    /// The model that is turned on for that, and where it is.
    pub fn used(&self, name: UseName) -> Option<(&Use, &Connection)> {
        let is = self.of(name)?;
        Some((is, self.connection(&is.connection)?))
    }

    pub fn sends_outside(&self) -> bool {
        self.uses.iter().flatten().any(|is| is.outside)
    }

    pub fn names(&self) -> Vec<&str> {
        self.connections.iter().map(|connection| connection.name.as_str()).collect()
    }
}

/// What a file that is not there counts as.
pub fn fresh() -> Map<String, Value> {
    let fresh = json!({
        "version": 1, "connections": [], "uses": { "answer": null, "look": null, "listen": null }, "who": "owner",
        "keep": [], "keepHidden": true, "limit": USUAL_LIMIT as u64, "hours": USUAL_HOURS as u64,
    });
    match fresh {
        Value::Object(fresh) => fresh,
        _ => Map::new(),
    }
}

/// The file is there and nobody can tell what it says. Then no model is used.
fn unreadable(file: &Path) -> Refusal {
    let name = file.file_name().map(|name| path_text(Path::new(name))).unwrap_or_default();
    let folder = resolve_from_cwd(&path_text(file)).parent().map(path_text).unwrap_or_default();
    Refusal::new(409, format!("The file {name} cannot be read, so no AI model is used. It is in {folder}."))
}

/// What the file says, `None` when there is none. Blocking.
pub fn load(file: &Path) -> Result<Option<Map<String, Value>>, Refusal> {
    let bytes = match fs::read(file) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(unreadable(file)),
    };
    match parse_json(&String::from_utf8_lossy(&bytes)) {
        // One of a newer version may mean something else by the same words.
        Ok(Value::Object(said))
            if said.get("version").and_then(Value::as_number).is_some_and(|version| number(version) <= 1.0)
                && said.get("connections").is_some_and(Value::is_array) =>
        {
            Ok(Some(said))
        }
        _ => Err(unreadable(file)),
    }
}

/// What the file says, with what a new one has where it says nothing.
pub fn whole(before: Option<Map<String, Value>>) -> Map<String, Value> {
    let mut said = fresh();
    let uses = before.as_ref().and_then(|before| before.get("uses")).and_then(Value::as_object).cloned();
    said.extend(before.unwrap_or_default());
    let mut all = fresh().remove("uses").unwrap_or_default();
    if let Some(all) = all.as_object_mut() {
        all.extend(uses.unwrap_or_default());
    }
    said.insert("uses".into(), all);
    said
}

/// Only for whoever holds the file. Blocking.
pub fn save(file: &Path, said: Map<String, Value>) -> Result<(), AccountsError> {
    replace_private_file(file, &format!("{}\n", stringify_pretty(&Value::Object(said))))?;
    // This one was kept all the same.
    let _ = remove_left(file);
    Ok(())
}

/// What a server left beside the file that ended while it wrote it: the keys are in
/// there too.
fn left_beside(file: &Path) -> Result<Vec<PathBuf>, AccountsError> {
    let real = resolve_from_cwd(&path_text(&real_file(file)));
    let (Some(folder), Some(name)) = (real.parent(), real.file_name()) else { return Ok(Vec::new()) };
    let start = format!("{}.", name.to_string_lossy());
    let is_left = |name: &str| {
        let made = name.strip_prefix(&start).and_then(|rest| rest.strip_suffix(".tmp"));
        made.is_some_and(|made| made.len() == 12 && made.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
    };
    let entries = match fs::read_dir(folder) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries.map_err(|error| not_deleted(folder, &error))?,
    };
    let names = entries.flatten().map(|entry| entry.file_name());
    Ok(names.filter(|name| is_left(&name.to_string_lossy())).map(|name| folder.join(name)).collect())
}

fn not_deleted(path: &Path, error: &io::Error) -> AccountsError {
    AccountsError::new(format!("{} could not be deleted ({}).", path_text(path), errno_name(error)))
}

fn remove(file: &Path) -> Result<(), AccountsError> {
    match fs::remove_file(file) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(not_deleted(file, &error)),
        _ => Ok(()),
    }
}

/// Only for whoever holds the file: nobody writes one then.
fn remove_left(file: &Path) -> Result<(), AccountsError> {
    left_beside(file)?.iter().try_for_each(|one| remove(one))
}

/// Takes away what a server left that ended while it wrote the file. Blocking.
pub fn tidy(file: &Path) {
    if left_beside(file).is_ok_and(|left| !left.is_empty()) {
        let _ = with_file_lock(file, || remove_left(file));
    }
}

/// The entry of a connection as it stands in the file.
pub fn entry_of<'a>(said: &'a mut Map<String, Value>, id: &str) -> Option<&'a mut Map<String, Value>> {
    let entries = said.get_mut("connections")?.as_array_mut()?;
    entries.iter_mut().find(|entry| Connection::read(entry).is_some_and(|found| found.id == id))?.as_object_mut()
}

/// The word of the system for what went wrong, where there is one.
pub fn code_of(error: &AccountsError) -> &str {
    let code = error.message.split(':').next().unwrap_or_default();
    let is_one = code.starts_with('E') && code.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit());
    if is_one { code } else { "unknown" }
}

/* ------------------------------------------------------------ the commands */

pub const NONE_CONNECTED: &str = "No AI model is connected.";

/// What `--models` says. Blocking.
pub fn list_models(file: Option<&Path>) -> Result<String, String> {
    let said = file.map(load).transpose().map_err(|refusal| refusal.message)?.flatten();
    let settings = Settings::read(&said.unwrap_or_else(fresh));
    let Some(file) = file.filter(|_| !settings.connections.is_empty()) else { return Ok(NONE_CONNECTED.to_string()) };
    let mut lines = vec![format!("AI models in {}", path_text(file)), String::new()];
    for Connection { kind, name, key, added, address, .. } in &settings.connections {
        let mut line = format!("{name} ({})", kind.word());
        if let Some(added) = added.as_deref().filter(|added| !added.is_empty()) {
            line += &format!(", since {}", short_text(added, 10));
        }
        if let Some(address) = address {
            line += &format!(", at {address}");
        }
        if key.is_some() {
            line += ", with a key";
        }
        lines.push(line);
    }
    lines.push(String::new());
    for name in UseName::ALL {
        let used = settings.used(name).map(|(is, connection)| format!("{} of {}", is.model, connection.name));
        lines.push(format!("{}: {}", name.said(), used.as_deref().unwrap_or("off")));
    }
    let who = if settings.everyone { "everybody with an account" } else { "only the owner" };
    lines.push(format!("Who may ask: {who}"));
    Ok(lines.join("\n"))
}

/// What `--remove-models` does. A file nobody can read is taken away too: there may be
/// keys in it. Blocking.
pub fn remove_models(file: Option<&Path>) -> Result<String, String> {
    let Some(file) = file else { return Ok(NONE_CONNECTED.to_string()) };
    let is_there = !fs::metadata(file).is_err_and(|error| error.kind() == io::ErrorKind::NotFound);
    let has_left = !left_beside(file).map_err(|error| error.message)?.is_empty();
    if !is_there && !has_left {
        return Ok(NONE_CONNECTED.to_string());
    }
    let is_empty = !has_left
        && load(file).is_ok_and(|said| {
            said.is_none_or(|said| said.get("connections").and_then(Value::as_array).is_none_or(Vec::is_empty))
        });
    let remove_all = || {
        remove_left(file)?;
        // A link is only the way there.
        remove(&real_file(file))?;
        remove(file)
    };
    with_file_lock(file, remove_all).map_err(|error| error.message)?;
    Ok(if is_empty {
        NONE_CONNECTED.to_string()
    } else {
        "No AI model is connected any more. The keys were deleted from this computer. To make them worthless, delete them at the service too.".to_string()
    })
}

/// Where a file is or would be, with links followed as far as there is anything.
pub fn real_of(path: &Path) -> PathBuf {
    if let Ok(real) = fs::canonicalize(path) {
        return real;
    }
    match (path.parent(), path.file_name()) {
        (Some(above), Some(name)) => real_of(above).join(name),
        _ => path.to_path_buf(),
    }
}

/// Whether a file lies among the notes of a folder. No vault knows what is hidden
/// there.
pub fn is_among(folder: &Path, file: &Path) -> bool {
    let is_hidden = |part: Component| part.as_os_str().to_string_lossy().starts_with('.');
    let way = file.strip_prefix(folder);
    way.is_ok_and(|way| way.components().next().is_some() && !way.components().any(is_hidden))
}

/// Refuses files with keys that lie among notes: whoever comes into that vault could
/// fetch them, and notes are copied to other devices and into every backup.
///
/// One in a hidden folder does not lie among them, as no vault knows those. That is
/// where they are for everybody whose vault is their whole home folder, and a server
/// that no longer starts would keep them from notes it has always given them. Blocking.
pub fn refuse_among_notes(files: &[PathBuf], vaults: &[PathBuf]) -> Result<(), String> {
    let folders: Vec<PathBuf> = vaults.iter().map(|vault| real_of(&resolve_from_cwd(&path_text(vault)))).collect();
    for file in files {
        let real = real_of(&resolve_from_cwd(&path_text(file)));
        if folders.iter().any(|folder| is_among(folder, &real)) {
            let name = file.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
            return Err(format!(
                "{name} must not lie in a notes folder, where others could read it. Choose another folder for the notes, or keep the accounts elsewhere with --accounts."
            ));
        }
    }
    Ok(())
}

/// A number as it stands in an answer and in a file: whole when it is.
pub fn whole_or_not(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() < 1e15 { Value::from(value as i64) } else { Value::from(value) }
}
