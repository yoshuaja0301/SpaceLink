//! The copying. Every file is written only where there is none, the report first:
//! whoever gets to write it has the folder, so two at once never share one.

use std::borrow::Cow;
use std::collections::HashSet;

use crate::links::Outcome;
use crate::names::Taken;
use crate::plan::{Plan, Renamed};
use crate::report::{self, Ended, Told};
use crate::resolve::is_note;
use crate::scan::{Left, read};
use crate::{NotPut, Put, Refusal, Target};

/// How often another name is tried for one file, before it is left out.
const TRIES: usize = 50;

pub(crate) fn copy(
    mut plan: Plan,
    called: &str,
    date: &str,
    target: &dyn Target,
    progress: &dyn Fn(usize, usize),
    stop: &dyn Fn() -> bool,
) -> Result<Ended, Refusal> {
    let all = plan.counts.files();
    let into = plan.links.into.clone();
    let taken =
        || Refusal(format!("Something else was just put into the folder \"{into}\". Nothing was copied. Look again."));
    let begun = report::begun(called, date, all);
    let version = match target.put(&plan.report, begun.as_bytes()) {
        // Word for word the same is another import that began this very moment.
        Ok(Put { version, new: true }) => version,
        Ok(_) | Err(NotPut::Taken) => return Err(taken()),
        Err(NotPut::Refused(why) | NotPut::Over(why)) => return Err(Refusal(format!("{why} Nothing was copied."))),
    };

    let mut told = Told::default();
    // Notes last: what they show is there when they come.
    let mut order: Vec<usize> = (0..plan.files.len()).filter(|i| plan.links.becomes[*i].is_some()).collect();
    order.sort_by_key(|i| is_note(&plan.files[*i].path));
    let mut names: Option<Taken> = None;
    let mut linked = HashSet::new();
    let mut why = None;
    progress(0, all);
    for (nth, i) in order.into_iter().enumerate() {
        if stop() {
            why = Some("You stopped it.".to_string());
            break;
        }
        match one(&mut plan, i, target, &mut names, &linked, &mut told) {
            Ok(Some(used)) => {
                linked.extend(used);
                told.copied += 1;
            }
            Ok(None) => {}
            Err(over) => {
                why = Some(over);
                break;
            }
        }
        progress(nth + 1, all);
    }

    let text = report::ended(&plan, &told, called, date, all, why.as_deref());
    let mut at = plan.report.clone();
    let written = match target.renew(&at, &version, text.as_bytes()) {
        // Somebody wrote in it meanwhile. That stays, and this comes beside it.
        Err(NotPut::Taken) => {
            at = free_names(&plan, &mut names).file(&at);
            target.put(&at, text.as_bytes())
        }
        written => written,
    };
    Ok(Ended {
        into,
        copied: told.copied,
        of: all,
        stopped: why,
        report: at,
        report_written: written.is_ok(),
        changed: told.changed.len(),
        doubts: told.astray.len() + told.lost.len() + plan.old_astray.len(),
    })
}

/// Copies the file `i`. Gives the files its links lead to, `None` when it does not
/// come, and why nothing more can when that is so.
fn one(
    plan: &mut Plan,
    i: usize,
    target: &dyn Target,
    names: &mut Option<Taken>,
    linked: &HashSet<usize>,
    told: &mut Told,
) -> Result<Option<HashSet<usize>>, String> {
    let bytes = match read(&plan.files[i].file) {
        Ok(bytes) => bytes,
        // A disk that was unplugged: the others will not be there either.
        Err(_) if !plan.root.is_dir() => return Err("The Obsidian folder is not there any more.".into()),
        Err(left) => {
            leave(plan, i, left, linked, told);
            return Ok(None);
        }
    };
    for _ in 0..TRIES {
        let mut out = Outcome::default();
        let now = converted(plan, i, &bytes, &mut out);
        let path = plan.links.path_now(i);
        match target.put(&path, &now) {
            Ok(_) => told.take(&path, out, matches!(now, Cow::Owned(_))),
            Err(NotPut::Taken) => {
                // Taken since the look. Those written already say the old name.
                if linked.contains(&i) {
                    told.moved.push(path.clone());
                }
                let name = free_names(plan, names).file(&path);
                plan.renamed.retain(|(known, _)| *known != i);
                plan.renamed.push((i, Renamed::Beside));
                plan.rename(i, Some(name));
                continue;
            }
            Err(NotPut::Refused(why)) => {
                leave(plan, i, Left::Refused(why), linked, told);
                return Ok(None);
            }
            Err(NotPut::Over(why)) => return Err(why),
        }
        return Ok(told.used.take());
    }
    leave(plan, i, Left::Refused("Its name was always taken.".into()), linked, told);
    Ok(None)
}

fn leave(plan: &mut Plan, i: usize, left: Left, linked: &HashSet<usize>, told: &mut Told) {
    if linked.contains(&i) {
        told.moved.push(plan.links.path_now(i));
    }
    plan.files[i].left = Some(left);
    plan.rename(i, None);
}

/// Every name that is planned for something.
fn free_names<'n>(plan: &Plan, names: &'n mut Option<Taken>) -> &'n mut Taken {
    names.get_or_insert_with(|| {
        let mut taken = Taken::default();
        taken.file(&plan.report);
        (0..plan.files.len()).filter(|i| plan.links.becomes[*i].is_some()).for_each(|i| {
            taken.file(&plan.links.path_now(i));
        });
        taken
    })
}

/// The bytes as they have to be here: the very same ones, unless a link in them would
/// lead to something else.
fn converted<'b>(plan: &Plan, i: usize, bytes: &'b [u8], out: &mut Outcome) -> Cow<'b, [u8]> {
    let kind = plan.files[i].path.rsplit_once('.').map(|(_, kind)| kind.to_ascii_lowercase()).unwrap_or_default();
    if !matches!(kind.as_str(), "md" | "canvas" | "base") {
        return Cow::Borrowed(bytes);
    }
    let Ok(text) = std::str::from_utf8(bytes) else { return Cow::Borrowed(bytes) };
    let text = match kind.as_str() {
        "md" => plan.links.note(i, text, out),
        "base" => plan.links.base(i, text, out),
        // One the app cannot read either stays as it is.
        _ => plan.links.canvas(i, text, out).unwrap_or(Cow::Borrowed(text)),
    };
    match text {
        Cow::Borrowed(text) => Cow::Borrowed(text.as_bytes()),
        Cow::Owned(text) => Cow::Owned(text.into_bytes()),
    }
}
