//! What a `.base` file says: its filters, formulas and views.
//!
//! What cannot be read in it is left out and said (`warnings`), except where the
//! rest would then show files that somebody meant to keep out.

use std::fmt;

use indexmap::IndexMap;

use crate::value::{Object, Text, Value, number_text};
use crate::yaml::{Node, Unread, What, read};

const MAX_BYTES: usize = 1_048_576;
const MAX_VIEWS: usize = 100;
const MAX_FORMULAS: usize = 200;
const MAX_FILTER_DEPTH: usize = 20;

/// Entries by name, in their order.
pub type Named<V> = IndexMap<Text, V>;

/// Why a text is no base. The line is counted from 1.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotRead {
    pub line: Option<usize>,
    pub message: String,
}

impl fmt::Display for NotRead {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.line {
            Some(line) => write!(f, "Line {line}: {}", self.message),
            None => f.write_str(&self.message),
        }
    }
}

impl std::error::Error for NotRead {}

#[derive(Debug, Clone)]
pub enum Filter {
    Text(Text),
    And(Vec<Filter>),
    Or(Vec<Filter>),
    /// None of them.
    Not(Vec<Filter>),
}

/// An order by one property.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sort {
    pub property: Text,
    pub descending: bool,
}

/// A view. Properties go by their id everywhere: `note.status`, `file.name`, `formula.price`.
#[derive(Debug, Clone)]
pub struct View {
    /// `table`, `list`, `cards`, `kanban`, `spacelink-calendar`, or one that is not known here.
    pub kind: Text,
    pub name: Text,
    pub filters: Option<Filter>,
    pub group_by: Option<Sort>,
    pub group_order: Option<Vec<Option<Text>>>,
    /// The properties that are shown.
    pub order: Vec<Text>,
    pub sort: Vec<Sort>,
    pub limit: Option<usize>,
    pub summaries: Named<Text>,
    /// Every other key, as read.
    pub extra: Object,
}

#[derive(Debug, Clone, Default)]
pub struct Base {
    pub filters: Option<Filter>,
    pub formulas: Named<Text>,
    /// What a property is called on the screen, where the base says so.
    pub display_names: Named<Text>,
    pub summaries: Named<Text>,
    /// One at least when it was read from a file.
    pub views: Vec<View>,
    /// What was left out of the file, and why.
    pub warnings: Vec<String>,
}

impl View {
    /// What a base without views shows.
    pub fn table() -> View {
        View {
            kind: "table".into(),
            name: "Table".into(),
            filters: None,
            group_by: None,
            group_order: None,
            order: vec!["file.name".into()],
            sort: Vec::new(),
            limit: None,
            summaries: Named::new(),
            extra: Object::default(),
        }
    }
}

impl Base {
    /// The place of a view by its name; as somebody types it when no other is called so exactly.
    pub fn view_called(&self, name: &str) -> Option<usize> {
        let small = name.trim().to_lowercase();
        let exactly = self.views.iter().position(|view| view.name.as_str() == name);
        exactly.or_else(|| self.views.iter().position(|view| view.name.trim().to_lowercase() == small))
    }
}

/// `status` is `note.status`.
pub(crate) fn id_of(name: &Text) -> Text {
    let whole = ["note.", "file.", "formula."].iter().any(|kind| name.len() > kind.len() && name.starts_with(kind));
    // A line break behind the point makes it no name of that kind.
    let whole = whole && !name.split_once('.').is_some_and(|(_, rest)| rest.starts_with(is_line_break));
    if whole { name.clone() } else { format!("note.{name}").into() }
}

fn is_line_break(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// Reads the text of a `.base` file.
pub fn read_base(text: &str) -> Result<Base, NotRead> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let base = if text.len() > MAX_BYTES {
        Err(Unread::new(1, "This base is larger than 1 MB. SpaceLink reads up to 1 MB."))
    } else {
        read(text).and_then(|root| Reader::default().base(root))
    };
    base.map_err(|Unread { line, message }| NotRead { line: Some(line), message })
}

/// `String(value)` of JavaScript, which is what a name or a formula becomes there.
fn text_of(node: &Node) -> Text {
    match &node.what {
        What::Plain(Value::Text(text)) => text.clone(),
        What::Plain(Value::Number(number)) => number_text(*number).into(),
        What::Plain(Value::Bool(yes)) => yes.to_string().into(),
        What::Plain(_) => "null".into(),
        What::Names(_) => "[object Object]".into(),
        What::List(items) => {
            let mut text = String::new();
            for (i, item) in items.iter().enumerate() {
                // One long text can be repeated a hundred times. No name is as long as that.
                if text.len() > MAX_BYTES {
                    break;
                }
                if i > 0 {
                    text.push(',');
                }
                if !is_nothing(item) {
                    text.push_str(&text_of(item));
                }
            }
            text.into()
        }
    }
}

fn is_nothing(node: &Node) -> bool {
    matches!(node.what, What::Plain(Value::Null))
}

/// A name that is not empty.
fn as_name(node: &Node) -> Option<&Text> {
    if let What::Plain(Value::Text(text)) = &node.what { Some(text).filter(|text| !text.is_empty()) } else { None }
}

/// The value under a key, unless it is nothing.
fn under<'n>(entries: &'n [(Text, Node)], key: &str) -> Option<&'n Node> {
    entries.iter().find(|(name, _)| name.as_str() == key).map(|(_, node)| node).filter(|node| !is_nothing(node))
}

/// `{ property, direction }`, or only the name of the property.
fn sort_of(node: &Node) -> Option<Sort> {
    if let What::Names(entries) = &node.what {
        let property = id_of(as_name(under(entries, "property")?)?);
        let direction = under(entries, "direction").map(text_of).unwrap_or_default();
        return Some(Sort { property, descending: direction.to_uppercase() == "DESC" });
    }
    as_name(node).map(|name| Sort { property: id_of(name), descending: false })
}

fn name_for(kind: &str) -> Text {
    match kind {
        "table" => "Table".into(),
        "list" => "List".into(),
        "cards" => "Cards".into(),
        "kanban" => "Board".into(),
        "spacelink-calendar" => "Calendar".into(),
        _ => {
            let mut letters = kind.chars();
            letters
                .next()
                .map_or("View".into(), |first| Text::from(first.to_uppercase().collect::<String>() + letters.as_str()))
        }
    }
}

const VIEW_KEYS: [&str; 10] =
    ["type", "name", "filters", "groupBy", "groupOrder", "order", "sort", "limit", "summaries", "columnSize"];

/// What `text_entries` makes of a name.
type NameOf = fn(&Text) -> Text;

#[derive(Default)]
struct Reader {
    warnings: Vec<String>,
}

impl Reader {
    fn warn(&mut self, text: String) {
        if !self.warnings.contains(&text) {
            self.warnings.push(text);
        }
    }

    /// The entries under a key, or none, said when something else is there.
    fn entries<'n>(&mut self, node: Option<&'n Node>, what: &str) -> Vec<&'n (Text, Node)> {
        match node.map(|node| &node.what) {
            None => Vec::new(),
            Some(What::Names(entries)) => in_order(entries),
            Some(_) => {
                self.warn(format!("{what} cannot be read, so nothing there is used."));
                Vec::new()
            }
        }
    }

    fn list<'n>(&mut self, node: Option<&'n Node>, what: &str) -> &'n [Node] {
        match node.map(|node| &node.what) {
            None => &[],
            Some(What::List(items)) => items,
            Some(_) => {
                self.warn(format!("{what} is not a list and is not used."));
                &[]
            }
        }
    }

    fn texts(&mut self, node: Option<&Node>, what: &str, name_of: NameOf) -> Named<Text> {
        let mut texts = Named::new();
        for (name, node) in self.entries(node, what) {
            if matches!(node.what, What::Plain(Value::Text(_) | Value::Number(_) | Value::Bool(_))) {
                texts.insert(name_of(name), text_of(node));
            } else {
                let what = what.replacen(char::is_uppercase, &what[..1].to_lowercase(), 1);
                self.warn(format!("\"{name}\" in {what} is not a text and is not used."));
            }
        }
        texts
    }

    fn base(mut self, root: Option<Node>) -> Result<Base, Unread> {
        let root = root.filter(|root| !is_nothing(root));
        let entries: &[(Text, Node)] = match root.as_ref().map(|root| &root.what) {
            None => &[],
            Some(What::Names(entries)) => entries,
            Some(_) => {
                let message = "This is not a base: it has no \"views\", \"filters\" or \"formulas\".";
                return Err(Unread::new(1, message));
            }
        };

        let formulas = self.texts(under(entries, "formulas"), "The formulas", Text::clone);
        if formulas.len() > MAX_FORMULAS {
            let line = under(entries, "formulas").map_or(1, |node| node.line);
            let count = formulas.len();
            let message = format!("This base has {count} formulas. SpaceLink reads up to {MAX_FORMULAS}.");
            return Err(Unread::new(line, message));
        }
        let mut display_names = Named::new();
        for (name, settings) in self.entries(under(entries, "properties"), "The properties") {
            let shown = if let What::Names(settings) = &settings.what { under(settings, "displayName") } else { None };
            // The later of `status` and `note.status` counts, also when it has no name.
            match shown {
                Some(shown) => display_names.insert(id_of(name), text_of(shown)),
                None => display_names.shift_remove(&id_of(name)),
            };
        }

        let raw_views = self.list(under(entries, "views"), "The list of views");
        if raw_views.len() > MAX_VIEWS {
            let line = under(entries, "views").map_or(1, |node| node.line);
            let count = raw_views.len();
            return Err(Unread::new(line, format!("This base has {count} views. SpaceLink reads up to {MAX_VIEWS}.")));
        }
        let inside = under(entries, "views").and_then(|node| node.repeated.then_some(node.line));
        let mut views = Vec::with_capacity(raw_views.len());
        for raw in raw_views {
            if let What::Names(entries) = &raw.what {
                views.push(self.view(entries, inside.or(raw.repeated.then_some(raw.line)))?);
            } else {
                self.warn("A view without anything in it is not shown.".to_string());
            }
        }
        if views.is_empty() {
            views.push(View::table());
        }
        let summaries = self.texts(under(entries, "summaries"), "The summaries", Text::clone);
        let filters = match under(entries, "filters") {
            Some(node) => self.filter(node, None, 0)?,
            None => None,
        };
        Ok(Base { filters, formulas, display_names, summaries, views, warnings: self.warnings })
    }

    /// `at`: the line where all of this is repeated, if it stands elsewhere.
    fn view(&mut self, entries: &[(Text, Node)], at: Option<usize>) -> Result<View, Unread> {
        let kind = under(entries, "type").and_then(as_name).cloned().unwrap_or_else(|| "table".into());
        let name = under(entries, "name").map_or_else(|| name_for(&kind), text_of);
        let of = |key: &str| format!("The \"{key}\" of the view \"{name}\"");

        let order = match under(entries, "order") {
            None => vec!["file.name".into()],
            some => self.list(some, &of("order")).iter().filter_map(as_name).map(id_of).collect(),
        };
        let mut sort = Vec::new();
        for item in self.list(under(entries, "sort"), &of("sort")) {
            match sort_of(item) {
                Some(one) => sort.push(one),
                None => self.warn(format!("{} has a part without a property. It is not used.", of("sort"))),
            }
        }
        let summaries = self.texts(under(entries, "summaries"), &of("summaries"), id_of);
        let filters = match under(entries, "filters") {
            Some(node) => self.filter(node, at, 0)?,
            None => None,
        };
        let mut group_by = None;
        if let Some(node) = under(entries, "groupBy") {
            group_by = sort_of(node);
            if group_by.is_none() {
                self.warn(format!("{} names no property and is not used.", of("groupBy")));
            }
        }
        let mut group_order = None;
        if let Some(node) = under(entries, "groupOrder") {
            if let What::List(keys) = &node.what {
                group_order = Some(keys.iter().map(|key| (!is_nothing(key)).then(|| text_of(key))).collect());
            } else {
                self.warn(format!("{} is not a list and is not used.", of("groupOrder")));
            }
        }
        let mut limit = None;
        if let Some(node) = under(entries, "limit") {
            match node.what {
                What::Plain(Value::Number(count)) if count > 0.0 && count.is_finite() && count.fract() == 0.0 => {
                    limit = Some(count as usize);
                }
                _ => self.warn(format!("{} is not a whole number above 0 and is not used.", of("limit"))),
            }
        }
        // The widths mean nothing here. But what is wrong with them is told as the app tells it.
        self.entries(under(entries, "columnSize"), &of("columnSize"));
        let extra = entries.iter().filter(|(key, _)| !VIEW_KEYS.contains(&key.as_str()));
        let extra = extra.map(|(key, node)| (key.clone(), node.value())).collect();
        Ok(View { kind, name, filters, group_by, group_order, order, sort, limit, summaries, extra })
    }

    fn filter(&mut self, node: &Node, at: Option<usize>, depth: usize) -> Result<Option<Filter>, Unread> {
        let line = at.unwrap_or(node.line);
        let entries = match &node.what {
            What::Plain(Value::Null) => return Ok(None),
            What::Plain(_) => return Ok(Some(Filter::Text(text_of(node)))),
            _ if depth >= MAX_FILTER_DEPTH => {
                let most = format!("SpaceLink reads up to {MAX_FILTER_DEPTH} levels.");
                return Err(Unread::new(line, format!("The filters of this base are too deep. {most}")));
            }
            What::List(_) => return Err(Unread::new(line, "A filter must be a text, \"and\", \"or\" or \"not\".")),
            What::Names(entries) => entries,
        };
        let at = at.or(node.repeated.then_some(node.line));
        let mut groups = Vec::new();
        for (kind, items) in in_order(entries) {
            let make = match kind.as_str() {
                "and" => Filter::And,
                "or" => Filter::Or,
                "not" => Filter::Not,
                // Left out, it would show files that somebody meant to keep out.
                _ => {
                    let kinds = "A filter is a text, \"and\", \"or\" or \"not\".";
                    let message = format!("\"{kind}\" is not a kind of filter. {kinds}");
                    return Err(Unread::new(at.unwrap_or(items.line), message));
                }
            };
            let inside = at.or(items.repeated.then_some(items.line));
            let (items, inside) = match &items.what {
                What::Plain(Value::Null) => (&[][..], at),
                What::List(items) => (&items[..], inside),
                _ => (std::slice::from_ref(items), at),
            };
            let mut filters = Vec::with_capacity(items.len());
            for item in items {
                match self.filter(item, inside, depth + 1)? {
                    Some(filter) => filters.push(filter),
                    None => self.warn("A filter without a text is not used.".to_string()),
                }
            }
            groups.push(make(filters));
        }
        if groups.len() > 1 {
            self.warn(
                "A filter has more than one of \"and\", \"or\" and \"not\". All of them must be true.".to_string(),
            );
            return Ok(Some(Filter::And(groups)));
        }
        Ok(groups.pop())
    }
}

/// The entries as JavaScript lists them.
fn in_order(entries: &[(Text, Node)]) -> Vec<&(Text, Node)> {
    let ordered: IndexMap<Text, usize> = entries.iter().enumerate().map(|(i, (name, _))| (name.clone(), i)).collect();
    crate::value::in_order(ordered).into_values().map(|i| &entries[i]).collect()
}
