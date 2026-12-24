//! A formula as a tree.
//!
//! ```text
//! or         and ( '||' and )*
//! and        equal ( '&&' equal )*
//! equal      compare ( ('==' | '!=') compare )*
//! compare    add ( ('>' | '<' | '>=' | '<=') add )*
//! add        multiply ( ('+' | '-') multiply )*
//! multiply   unary ( ('*' | '/' | '%') unary )*
//! unary      ('!' | '-') unary | postfix
//! postfix    primary ( '.' name | '.' name '(' list ')' | '[' or ']' )*
//! primary    number | text | pattern | true | false | null | name | name '(' list ')' | '(' or ')' | '[' list ']'
//!            | '{' ( (text | name) ':' or ),* '}'
//! ```
//!
//! What stands in a row (`a + b + c`, `a.b.c`) is one node and not a deep one, so
//! that only brackets make a tree deep, and those are counted.

use indexmap::IndexSet;

use crate::functions::{Function, Method};
use crate::lex::{Token, Unread, Word, tokens_of};
use crate::value::{MAX_DEPTH, Text, Value, trim};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Sign {
    Equal,
    Not,
    More,
    Less,
    MoreOrEqual,
    LessOrEqual,
    Plus,
    Minus,
    Times,
    Divided,
    Rest,
}

/// `value`, `index` and `acc` inside `filter`, `map` and `reduce`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Local {
    Value,
    Index,
    Acc,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Root {
    Note,
    File,
    This,
}

#[derive(Debug)]
pub(crate) enum Tree {
    Value(Value),
    List(Vec<Tree>),
    /// `{"name": value}`
    Object(Vec<(Text, Tree)>),
    Local(Local),
    /// A property of the note.
    Property(Text),
    Root(Root),
    Formula(Text),
    /// `this.name`
    Own(Text),
    Call(Function, Vec<Tree>),
    Steps(Box<Tree>, Vec<Step>),
    And(Vec<Tree>),
    Or(Vec<Tree>),
    Binary(Box<Tree>, Vec<(Sign, Tree)>),
    Not(Box<Tree>),
    Minus(Box<Tree>),
}

#[derive(Debug)]
pub(crate) enum Step {
    Field(Text),
    Method(Method, Vec<Tree>),
    Index(Tree),
}

const LEVELS: [&[(&str, Sign)]; 4] = [
    &[("==", Sign::Equal), ("!=", Sign::Not)],
    &[(">", Sign::More), ("<", Sign::Less), (">=", Sign::MoreOrEqual), ("<=", Sign::LessOrEqual)],
    &[("+", Sign::Plus), ("-", Sign::Minus)],
    &[("*", Sign::Times), ("/", Sign::Divided), ("%", Sign::Rest)],
];

const WHICH_FORMULA: &str = "Write which formula is meant, such as formula.price.";

pub(crate) fn parse(source: &str) -> Result<Tree, Unread> {
    if trim(source).is_empty() {
        return Err("There is no formula.".to_string());
    }
    let mut parser = Parser { source, tokens: tokens_of(source)?, at: 0, depth: 0, locals: Vec::new() };
    let tree = parser.either()?;
    match parser.next().word {
        Word::End => Ok(tree),
        _ => Err(parser.unexpected()),
    }
}

struct Parser<'a> {
    source: &'a str,
    tokens: Vec<Token>,
    at: usize,
    depth: usize,
    /// The names that mean something only here.
    locals: Vec<Local>,
}

impl Parser<'_> {
    fn next(&self) -> &Token {
        &self.tokens[self.at]
    }

    fn take(&mut self, sign: &str) -> bool {
        let is = matches!(self.next().word, Word::Sign(next) if next == sign);
        self.at += usize::from(is);
        is
    }

    fn written(&self, token: &Token) -> &str {
        &self.source[token.from..token.to]
    }

    fn unexpected(&self) -> Unread {
        if !matches!(self.next().word, Word::End) {
            return format!("\"{}\" is not expected here.", self.written(self.next()));
        }
        match self.at.checked_sub(1) {
            Some(last) => format!("Something is missing after \"{}\".", self.written(&self.tokens[last])),
            None => "There is no formula.".to_string(),
        }
    }

    fn close(&mut self, sign: &str) -> Result<(), Unread> {
        if self.take(sign) {
            return Ok(());
        }
        Err(format!("\"{sign}\" is missing after \"{}\".", self.written(&self.tokens[self.at - 1])))
    }

    fn deeper<T>(&mut self, read: impl FnOnce(&mut Self) -> Result<T, Unread>) -> Result<T, Unread> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err("This formula has too many brackets inside each other.".to_string());
        }
        let result = read(self)?;
        self.depth -= 1;
        Ok(result)
    }

    fn either(&mut self) -> Result<Tree, Unread> {
        self.deeper(|parser| {
            parser.joined("||", Tree::Or, |parser| parser.joined("&&", Tree::And, |parser| parser.binary(0)))
        })
    }

    fn joined(
        &mut self,
        sign: &str,
        make: fn(Vec<Tree>) -> Tree,
        read: impl Fn(&mut Self) -> Result<Tree, Unread>,
    ) -> Result<Tree, Unread> {
        let first = read(self)?;
        if !self.take(sign) {
            return Ok(first);
        }
        let mut items = vec![first, read(self)?];
        while self.take(sign) {
            items.push(read(self)?);
        }
        Ok(make(items))
    }

    fn binary(&mut self, level: usize) -> Result<Tree, Unread> {
        let Some(signs) = LEVELS.get(level) else { return self.unary() };
        let first = self.binary(level + 1)?;
        let mut rest = Vec::new();
        while let Some((_, sign)) = signs.iter().find(|(written, _)| self.take(written)) {
            rest.push((*sign, self.binary(level + 1)?));
        }
        Ok(if rest.is_empty() { first } else { Tree::Binary(Box::new(first), rest) })
    }

    fn unary(&mut self) -> Result<Tree, Unread> {
        if self.take("!") {
            return Ok(Tree::Not(Box::new(self.deeper(Self::unary)?)));
        }
        if self.take("-") {
            return Ok(Tree::Minus(Box::new(self.deeper(Self::unary)?)));
        }
        self.postfix()
    }

    fn postfix(&mut self) -> Result<Tree, Unread> {
        let mut first = self.primary()?;
        let mut steps = Vec::new();
        loop {
            let step = if self.take(".") {
                let Word::Name(name) = self.next().word.clone() else { return Err(self.unexpected()) };
                self.at += 1;
                if self.take("(") { self.method(&name)? } else { Step::Field(name.into()) }
            } else if self.take("[") {
                let of = self.either()?;
                self.close("]")?;
                Step::Index(of)
            } else {
                break;
            };
            match steps.is_empty().then(|| named(&first, &step)).transpose()?.flatten() {
                Some(direct) => first = direct,
                None => steps.push(step),
            }
        }
        if is_unnamed(&first) {
            return Err(WHICH_FORMULA.to_string());
        }
        Ok(if steps.is_empty() { first } else { Tree::Steps(Box::new(first), steps) })
    }

    fn primary(&mut self) -> Result<Tree, Unread> {
        let value = match &self.next().word {
            Word::Number(number) => Value::Number(*number),
            Word::Text(text) => Value::from(text.as_str()),
            Word::Pattern(pattern) => Value::Pattern(pattern.clone()),
            Word::Name(name) => {
                let name = name.clone();
                self.at += 1;
                return if self.take("(") { self.call(&name) } else { Ok(self.name(&name)) };
            }
            _ => {
                if self.take("(") {
                    let tree = self.either()?;
                    self.close(")")?;
                    return Ok(tree);
                }
                if self.take("[") {
                    return Ok(Tree::List(self.list("]", &[])?));
                }
                if self.take("{") {
                    return self.object();
                }
                return Err(self.unexpected());
            }
        };
        self.at += 1;
        Ok(Tree::Value(value))
    }

    fn object(&mut self) -> Result<Tree, Unread> {
        let mut entries = Vec::new();
        if self.take("}") {
            return Ok(Tree::Object(entries));
        }
        loop {
            let (Word::Text(name) | Word::Name(name)) = &self.next().word else { return Err(self.unexpected()) };
            let name = Text::from(name.as_str());
            self.at += 1;
            self.close(":")?;
            entries.push((name, self.either()?));
            if !self.take(",") {
                break;
            }
        }
        self.close("}")?;
        Ok(Tree::Object(entries))
    }

    fn name(&self, name: &str) -> Tree {
        let local = match name {
            "value" => Some(Local::Value),
            "index" => Some(Local::Index),
            "acc" => Some(Local::Acc),
            _ => None,
        };
        match (name, local) {
            ("true" | "false", _) => Tree::Value(Value::Bool(name == "true")),
            ("null", _) => Tree::Value(Value::Null),
            (_, Some(local)) if self.locals.contains(&local) => Tree::Local(local),
            ("note", _) => Tree::Root(Root::Note),
            ("file", _) => Tree::Root(Root::File),
            ("this", _) => Tree::Root(Root::This),
            // Which one follows; `named` reads it.
            ("formula", _) => Tree::Formula(Text::default()),
            _ => Tree::Property(name.into()),
        }
    }

    /// What stands in brackets, up to the one that closes them. In the first of them `added` have a meaning.
    fn list(&mut self, end: &str, added: &[Local]) -> Result<Vec<Tree>, Unread> {
        let mut items = Vec::new();
        if self.take(end) {
            return Ok(items);
        }
        let before = self.locals.len();
        self.locals.extend_from_slice(added);
        items.push(self.either()?);
        self.locals.truncate(before);
        while self.take(",") {
            items.push(self.either()?);
        }
        self.close(end)?;
        Ok(items)
    }

    fn call(&mut self, name: &str) -> Result<Tree, Unread> {
        let (function, needs) = Function::named(name).ok_or_else(|| unknown(name))?;
        let args = self.list(")", &[])?;
        enough(name, &args, needs)?;
        Ok(Tree::Call(function, args))
    }

    fn method(&mut self, name: &str) -> Result<Step, Unread> {
        let (method, needs) = Method::named(name).ok_or_else(|| unknown(name))?;
        let added: &[Local] = match method {
            Method::Filter | Method::Map => &[Local::Value, Local::Index],
            Method::Reduce => &[Local::Value, Local::Index, Local::Acc],
            _ => &[],
        };
        let args = self.list(")", added)?;
        enough(name, &args, needs)?;
        Ok(Step::Method(method, args))
    }
}

fn unknown(name: &str) -> Unread {
    format!("Unknown function \"{name}\".")
}

fn enough(name: &str, args: &[Tree], needs: usize) -> Result<(), Unread> {
    if args.len() >= needs {
        return Ok(());
    }
    let what = if needs == 1 { "a value".to_string() } else { format!("{needs} values") };
    Err(format!("\"{name}\" needs {what} in its brackets."))
}

fn is_unnamed(tree: &Tree) -> bool {
    matches!(tree, Tree::Formula(name) if name.is_empty())
}

/// `note.x`, `note["x"]`, `formula.x` and `this.x` name one thing; as such they are known before they run.
fn named(first: &Tree, step: &Step) -> Result<Option<Tree>, Unread> {
    let name = match step {
        Step::Field(name) | Step::Index(Tree::Value(Value::Text(name))) => Some(name.clone()),
        _ => None,
    };
    if is_unnamed(first) {
        // Worked out only while running, it could lead round in a circle.
        return match name {
            Some(name) if !name.is_empty() => Ok(Some(Tree::Formula(name))),
            _ => Err(WHICH_FORMULA.to_string()),
        };
    }
    Ok(match (first, name) {
        (Tree::Root(Root::Note), Some(name)) => Some(Tree::Property(name)),
        (Tree::Root(Root::This), Some(name)) => Some(Tree::Own(name)),
        _ => None,
    })
}

/// The formulas a tree asks for.
pub(crate) fn formulas_in(tree: &Tree, found: &mut IndexSet<Text>) {
    let mut all = |trees: &[Tree]| trees.iter().for_each(|one| formulas_in(one, found));
    match tree {
        Tree::Formula(name) => {
            found.insert(name.clone());
        }
        Tree::List(items) | Tree::And(items) | Tree::Or(items) | Tree::Call(_, items) => all(items),
        Tree::Object(entries) => entries.iter().for_each(|(_, item)| formulas_in(item, found)),
        Tree::Not(of) | Tree::Minus(of) => formulas_in(of, found),
        Tree::Binary(first, rest) => {
            formulas_in(first, found);
            rest.iter().for_each(|(_, right)| formulas_in(right, found));
        }
        Tree::Steps(first, steps) => {
            formulas_in(first, found);
            for step in steps {
                match step {
                    Step::Method(_, args) => args.iter().for_each(|one| formulas_in(one, found)),
                    Step::Index(of) => formulas_in(of, found),
                    Step::Field(_) => {}
                }
            }
        }
        Tree::Value(_) | Tree::Local(_) | Tree::Property(_) | Tree::Root(_) | Tree::Own(_) => {}
    }
}
