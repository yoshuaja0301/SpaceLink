//! What comes, what it is called here, and what that does to the links of the notes
//! that are here already. Nothing is written yet.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use spacelink_server::common::rules::fold_name;

use crate::links::{Doubt, Links, decoded, is_picture};
use crate::names::{Taken, allowed, composed};
use crate::obsidian::{self, Vault};
use crate::resolve::{Files, Id, Wanted, folder_of, is_note, name_of, without_md};
use crate::scan::{Left, Scan, Source, read, scan};
use crate::text::{self, Way};
use crate::{Counts, Refusal, Target, base, canvas, front};

/// The report has this name, unless a link of the notes that are here would find it.
const REPORT: &str = "Import report.md";

/// How often names are given anew: each time, one that is in the way of an old link
/// gets the next number.
const ROUNDS: usize = 20;

/// A link in the notes that were here before.
struct Old {
    from: usize,
    target: String,
    picture: bool,
}

/// The vault as it is before anything comes.
#[derive(Default)]
struct Here {
    paths: Vec<(String, Vec<String>)>,
    links: Vec<Old>,
}

pub(crate) struct Plan {
    /// The folder they come from.
    pub(crate) root: PathBuf,
    pub(crate) files: Vec<Source>,
    pub(crate) folders: Vec<(String, Left)>,
    pub(crate) links: Links,
    /// The report's place, whole from the top.
    pub(crate) report: String,
    pub(crate) counts: Counts,
    /// The notes with something only Obsidian or a plugin draws, by what that is.
    pub(crate) drawn: BTreeMap<String, Vec<usize>>,
    /// Notes with links that open Obsidian.
    pub(crate) opens_obsidian: Vec<usize>,
    /// Notes that are not in UTF-8, so that nobody can tell their links.
    pub(crate) odd: HashSet<usize>,
    /// Links that were here before and led nowhere, or lead to something new now.
    pub(crate) old_astray: Vec<Doubt>,
    /// A name that is there twice: the new note, and the one that was here.
    pub(crate) twice: Vec<(String, String)>,
    /// Those with another name than they had, by why.
    pub(crate) renamed: Vec<(usize, Renamed)>,
    /// How the other names of the notes that came are kept, for a new list of files.
    aliases: Vec<Vec<String>>,
    here: Vec<(String, Vec<String>)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Renamed {
    /// It had something in it that Windows does not allow.
    Forbidden,
    /// There is another one of that name beside it.
    Beside,
    /// A link in the notes that were here would find it.
    InTheWay,
}

/// Where the notes go: the folder asked for, or the first that is free.
pub(crate) fn destination(here: &[String], into: Option<&str>, date: &str) -> Result<String, Refusal> {
    let folded: Vec<String> = here.iter().map(|path| fold_name(path)).collect();
    let is_free = |path: &str| {
        let path = fold_name(path);
        let inside = format!("{path}/");
        !folded.iter().any(|known| *known == path || known.starts_with(&inside))
    };
    let Some(into) = into else {
        let first = format!("Imported/Obsidian {date}");
        let more = (2..).map(|number| format!("{first} {number}"));
        return Ok(std::iter::once(first.clone()).chain(more).find(|path| is_free(path)).unwrap_or(first));
    };
    // A Mac types `é` as two characters.
    let into = composed(into.trim()).replace('\\', "/");
    let into = into.trim_matches('/');
    let wrong = |part: &str| {
        part != allowed(part)
            || part.contains(['#', '^', '[', ']'])
            || spacelink_server::common::rules::is_hidden(part)
            || spacelink_server::common::rules::is_skipped(part, false)
    };
    let top = into.split('/').next().unwrap_or_default();
    if into.is_empty() || into.split('/').any(wrong) || spacelink_server::common::rules::is_skipped(top, true) {
        return Err(Refusal(format!(
            "\"{into}\" cannot be the name of a folder here. Choose one without . at the start and without any of < > : \" | ? * # ^ [ ]"
        )));
    }
    if !is_free(into) {
        return Err(Refusal(format!(
            "The folder \"{into}\" is there already and has files in it. Choose another name."
        )));
    }
    Ok(into.to_string())
}

/// Whether one of the two folders is the other, or in it, with every link in the
/// file system followed. In doubt they are not: a folder that is gone holds nothing.
fn touch(a: &Path, b: &Path) -> bool {
    let (Ok(a), Ok(b)) = (std::fs::canonicalize(a), std::fs::canonicalize(b)) else { return false };
    a.starts_with(&b) || b.starts_with(&a) || holds(&a, &b) || holds(&b, &a)
}

/// Whether `inner` is `outer` or in it by another way than its path says: the same
/// folder of a disk may be there twice, under two names.
#[cfg(unix)]
fn holds(outer: &Path, inner: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let which = |path: &Path| std::fs::metadata(path).ok().map(|info| (info.dev(), info.ino()));
    let outer = which(outer);
    outer.is_some() && inner.ancestors().any(|folder| which(folder) == outer)
}

#[cfg(not(unix))]
fn holds(_: &Path, _: &Path) -> bool {
    false
}

pub(crate) fn plan(
    folder: &Path,
    notes: &Path,
    target: &dyn Target,
    into: Option<&str>,
    date: &str,
    stop: &dyn Fn() -> bool,
) -> Result<Plan, Refusal> {
    if !folder.is_dir() {
        return Err(Refusal("This folder is not there. Choose another.".into()));
    }
    if touch(folder, notes) {
        return Err(Refusal("This folder holds your SpaceLink notes or is in them. Choose another.".into()));
    }
    let Scan { files, folders } = scan(folder, stop)?;
    if !files.iter().any(|file| file.left.is_none() && is_note(&file.path)) {
        return Err(Refusal(
            "There are no notes in this folder. Choose the folder you open in Obsidian, with the notes in it.".into(),
        ));
    }
    let paths = target.files().map_err(Refusal)?;
    let into = destination(&paths, into, date)?;

    let mut plan = Plan {
        root: folder.to_path_buf(),
        links: Links {
            paths: files.iter().map(|file| file.path.clone()).collect(),
            before: Vault::default(),
            before_here: Files::default(),
            exact: files.iter().enumerate().map(|(i, file)| (file.path.clone(), i)).collect(),
            after: Files::default(),
            becomes: Vec::new(),
            folders: HashMap::new(),
            into,
        },
        counts: Counts {
            has_settings: obsidian::is_one(folder),
            part_of: obsidian::part_of(folder),
            ..Counts::default()
        },
        aliases: vec![Vec::new(); files.len()],
        files,
        folders,
        report: String::new(),
        drawn: BTreeMap::new(),
        opens_obsidian: Vec::new(),
        odd: HashSet::new(),
        old_astray: Vec::new(),
        twice: Vec::new(),
        renamed: Vec::new(),
        here: Vec::new(),
    };
    plan.read_notes(stop)?;
    let here = Here::read(target, &paths, stop)?;
    plan.name(here);
    plan.count();
    Ok(plan)
}

impl Plan {
    /// The other names of each note, and what in it only plugins draw.
    fn read_notes(&mut self, stop: &dyn Fn() -> bool) -> Result<(), Refusal> {
        for i in 0..self.files.len() {
            if stop() {
                return Err(Refusal::stopped());
            }
            let file = &mut self.files[i];
            if file.left.is_none() && is_note(&file.path) {
                match read(&file.file) {
                    Err(left) => file.left = Some(left),
                    Ok(bytes) => match std::str::from_utf8(&bytes) {
                        Err(_) => _ = self.odd.insert(i),
                        Ok(text) => {
                            let front = front::read(text);
                            for what in obsidian::drawn_by_plugins(&front.names, text) {
                                let notes = self.drawn.entry(what).or_default();
                                if notes.last() != Some(&i) {
                                    notes.push(i);
                                }
                            }
                            if obsidian::opens_obsidian(text) > 0 {
                                self.opens_obsidian.push(i);
                            }
                            self.aliases[i] = front.aliases;
                        }
                    },
                }
            }
            // Those that do not come too: a link to one led there.
            self.links.before.add(&self.files[i].path);
            self.links.before_here.add(&self.files[i].path, &self.aliases[i]);
        }
        Ok(())
    }

    /// Gives every file its name here. A link of the notes that were here has to lead
    /// where it led: a file that would take one over gets a number behind its name.
    fn name(&mut self, here: Here) {
        let into = self.links.into.clone();
        let mut taken = Taken::default();
        let mut names: Vec<Option<String>> = Vec::with_capacity(self.files.len());
        // The report first, so that it has its name whatever else comes.
        taken.folder(&into);
        self.report = taken.file(&format!("{into}/{REPORT}"));
        for (i, source) in self.files.iter().enumerate() {
            let mut now = into.clone();
            let mut was = String::new();
            for part in folder_of(&source.path).split('/').filter(|part| !part.is_empty()) {
                was = if was.is_empty() { part.to_string() } else { format!("{was}/{part}") };
                now = match self.links.folders.get(&was) {
                    Some(known) => known.clone(),
                    None => {
                        let folder = taken.folder(&format!("{now}/{}", allowed(part)));
                        self.links.folders.insert(was.clone(), folder.clone());
                        folder
                    }
                };
            }
            if source.left.is_some() {
                names.push(None);
                continue;
            }
            let wanted = format!("{now}/{}", allowed(name_of(&source.path)));
            let name = taken.file(&wanted);
            if name != wanted {
                self.renamed.push((i, Renamed::Beside));
            } else if name_of(&name) != name_of(&source.path) {
                self.renamed.push((i, Renamed::Forbidden));
            }
            names.push(Some(name));
        }

        let mut before = Files::default();
        here.paths.iter().for_each(|(path, aliases)| _ = before.add(path, aliases));
        let old = here.paths.len() as Id;
        let wanted = |link: &Old| if link.picture { Wanted::Picture } else { Wanted::Any };
        let led: Vec<Option<Id>> = here
            .links
            .iter()
            .map(|link| before.lead(&link.target, &here.paths[link.from].0, wanted(link)).map(|led| led.to))
            .collect();
        for round in 0.. {
            self.index(&here.paths, &names);
            // By their number in the new list, which starts with those that were here.
            let mut in_the_way = HashSet::new();
            self.old_astray.clear();
            for (link, was) in here.links.iter().zip(&led) {
                let from = &here.paths[link.from].0;
                let Some(now) = self.links.after.lead(&link.target, from, wanted(link)) else { continue };
                let new = [Some(now.to), now.rival].into_iter().flatten().find(|id| *id >= old);
                match (was, new) {
                    (_, None) => {}
                    // Another name of a note stays: it is in its text.
                    (Some(_), Some(id)) if !now.by_alias && round < ROUNDS => _ = in_the_way.insert(id),
                    (_, Some(id)) => self.old_astray.push(Doubt {
                        at: from.clone(),
                        link: link.target.clone(),
                        to: self.links.after.path(id).to_string(),
                    }),
                }
            }
            if in_the_way.is_empty() {
                break;
            }
            if in_the_way.contains(&old) {
                self.report = taken.file(&self.report);
            }
            for (i, name) in names.iter_mut().enumerate() {
                let is_one = self.links.becomes[i].is_some_and(|id| in_the_way.contains(&id));
                if let Some(name) = name.as_mut().filter(|_| is_one) {
                    // From the name it came with: `Plan 3.md`, not `Plan 2 2.md`.
                    let plain = format!("{}/{}", folder_of(name), allowed(name_of(&self.files[i].path)));
                    *name = taken.file(&plain);
                    self.renamed.retain(|(known, _)| *known != i);
                    self.renamed.push((i, Renamed::InTheWay));
                }
            }
        }
        self.renamed.sort_by_key(|(i, _)| *i);
        self.here = here.paths;
    }

    /// The list of all files, old and new, that the links go by.
    fn index(&mut self, here: &[(String, Vec<String>)], names: &[Option<String>]) {
        let mut after = Files::default();
        here.iter().for_each(|(path, aliases)| _ = after.add(path, aliases));
        after.add(&self.report, &[]);
        self.links.becomes =
            names.iter().zip(&self.aliases).map(|(name, aliases)| Some(after.add(name.as_ref()?, aliases))).collect();
        self.links.after = after;
    }

    /// The file `i` has to have another name, or does not come: seen only now.
    pub(crate) fn rename(&mut self, i: usize, name: Option<String>) {
        if name.is_none() {
            // There may be thousands of these, and the numbers of the others stay.
            if let Some(id) = self.links.becomes[i].take() {
                self.links.after.remove(id, &self.aliases[i]);
            }
            return;
        }
        let mut names: Vec<Option<String>> =
            self.links.becomes.iter().map(|id| id.map(|id| self.links.after.path(id).to_string())).collect();
        names[i] = name;
        let here = std::mem::take(&mut self.here);
        self.index(&here, &names);
        self.here = here;
    }

    fn count(&mut self) {
        let old: HashMap<String, &str> =
            self.here.iter().filter(|(path, _)| is_note(path)).map(|(path, _)| (called(path), path.as_str())).collect();
        let mut examples = Vec::new();
        for i in 0..self.files.len() {
            if self.links.becomes[i].is_none() {
                continue;
            }
            let path = self.links.path_now(i);
            if is_note(&path) {
                if let Some(there) = old.get(&called(&path)) {
                    self.twice.push((path.clone(), there.to_string()));
                }
                // What a person knows it by, also when it got a number here.
                if old.contains_key(&called(&self.files[i].path)) {
                    examples.push(without_md(name_of(&self.files[i].path)).to_string());
                }
            }
        }
        let counts = &mut self.counts;
        counts.same_names = examples.len();
        counts.same_name = examples.into_iter().next();
        for source in &self.files {
            match (&source.left, source.path.rsplit_once('.').map(|(_, kind)| kind.to_ascii_lowercase()).as_deref()) {
                (Some(Left::TooLarge), _) => counts.too_large += 1,
                (Some(Left::Link), _) => counts.links += 1,
                (Some(Left::ByName), _) => counts.by_name += 1,
                (Some(_), _) => counts.unreadable += 1,
                (None, Some("md")) => counts.notes += 1,
                (None, Some("canvas")) => counts.canvases += 1,
                (None, Some("base")) => counts.bases += 1,
                (None, _) => counts.others += 1,
            }
            if source.left.is_none() {
                counts.bytes += source.bytes;
            }
        }
        for (_, left) in &self.folders {
            match left {
                Left::ByName => counts.by_name += 1,
                Left::Link => counts.links += 1,
                _ => counts.unreadable += 1,
            }
        }
        counts.renamed = self.renamed.len();
        counts.drawn = self.drawn.values().flatten().collect::<HashSet<_>>().len();
    }
}

/// The name a link has for a note.
fn called(path: &str) -> String {
    without_md(name_of(path)).to_lowercase()
}

impl Here {
    fn read(target: &dyn Target, paths: &[String], stop: &dyn Fn() -> bool) -> Result<Here, Refusal> {
        let mut here = Here::default();
        let mut known = HashSet::new();
        target
            .notes(&mut |path, text| {
                let from = here.paths.len();
                here.paths.push((path.to_string(), front::read(text).aliases));
                known.insert(path.to_string());
                here.links_of_note(from, text);
            })
            .map_err(Refusal)?;
        for path in paths {
            if known.contains(path) {
                continue;
            }
            if stop() {
                return Err(Refusal::stopped());
            }
            let from = here.paths.len();
            here.paths.push((path.clone(), Vec::new()));
            let is_canvas = path.to_lowercase().ends_with(".canvas");
            if !is_canvas && !path.to_lowercase().ends_with(".base") {
                continue;
            }
            // One that went a moment ago has no links any more.
            let Some(bytes) = target.read(path).map_err(Refusal)? else { continue };
            let Ok(text) = std::str::from_utf8(&bytes) else { continue };
            if !is_canvas {
                here.links_of_base(from, text);
                continue;
            }
            for (_, part) in canvas::parts(text).unwrap_or_default() {
                // The path of a card is whole, and what comes is never at one that is taken.
                if let canvas::Part::Text(text) = part {
                    here.links_of_note(from, &text);
                }
            }
        }
        Ok(here)
    }

    fn links_of_note(&mut self, from: usize, text: &str) {
        let (front, body) = front::split(text);
        let start = self.links.len();
        for part in text[front].split("[[").skip(1) {
            if let Some((inner, _)) = part.split_once("]]") {
                self.add(from, inner);
            }
        }
        let text = &text[body..];
        for place in text::places(text) {
            let inner = &text[place.inner];
            match place.way {
                Way::Wiki | Way::Embed => self.add(from, inner),
                Way::Url | Way::Picture => self.add(from, &decoded(inner.split('#').next().unwrap_or_default())),
            }
        }
        // Many notes say the same name over and over.
        let mut seen = HashSet::new();
        let new = self.links.split_off(start);
        self.links.extend(new.into_iter().filter(|link| seen.insert((link.target.clone(), link.picture))));
    }

    fn links_of_base(&mut self, from: usize, text: &str) {
        for name in base::parts(text).found {
            if matches!(name.names, base::Names::File | base::Names::Link) {
                self.add(from, &name.read(text));
            }
        }
    }

    fn add(&mut self, from: usize, written: &str) {
        let target = written.split('|').next().unwrap_or_default().trim().to_string();
        if target.is_empty() || target.starts_with('#') || target.contains("://") {
            return;
        }
        if is_picture(&target) {
            let shown = target.split('#').next().unwrap_or_default().trim().to_string();
            self.links.push(Old { from, target: shown, picture: true });
        }
        self.links.push(Old { from, target, picture: false });
    }
}
