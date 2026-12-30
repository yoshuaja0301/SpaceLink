//! What the models were used for: `models-use.json`, beside the settings.
//!
//! `{"version":1,"days":{"2026-09-01":[{connection, service, outside, use, who, asked,
//! read, written, seconds}, …]}}`. What is new is put to what the file says by then, so
//! two servers of one person both count in it.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde_json::{Map, Value, json};
use tokio::time::Instant;

use super::settings::{UseName, whole_or_not};
use crate::accounts::{FileStamp, in_turn, replace_private_file, with_file_lock};
use crate::common::AccountsError;
use crate::common::js::{number, parse_json, stringify_pretty};
use crate::common::util::iso_date_prefix;

const DAY_MS: i64 = 86_400_000;
pub const DAYS_KEPT: i64 = 62;
const DAYS_IN_AVERAGE: i64 = 31;
/// What a question comes to before there was one: with it the limit is said in questions.
const USUAL_TOKENS: f64 = 6500.0;
/// How long at least between two times the file is written.
const EVERY: Duration = Duration::from_secs(5);

/// What tells one row from another.
const FOR_THE_FILE: [&str; 5] = ["connection", "service", "outside", "use", "who"];
const FOR_THE_OWNER: [&str; 4] = ["service", "outside", "use", "who"];

/// What was used on one day, by one person through one connection.
type Row = Map<String, Value>;
type Days = BTreeMap<String, Vec<Row>>;

/// What one question, picture or recording came to.
#[derive(Debug, Clone, Default)]
pub struct Count {
    pub connection: String,
    pub service: String,
    pub outside: bool,
    pub what: Option<UseName>,
    pub who: String,
    pub asked: bool,
    pub read: u64,
    pub written: u64,
    pub seconds: Option<f64>,
}

impl Count {
    fn to_row(&self) -> Row {
        let what = self.what.map_or("", UseName::word);
        let row = json!({
            "connection": self.connection, "service": self.service, "outside": self.outside, "use": what, "who": self.who,
            "asked": u8::from(self.asked), "read": self.read, "written": self.written,
        });
        let mut row = match row {
            Value::Object(row) => row,
            _ => Row::new(),
        };
        if let Some(seconds) = self.seconds {
            row.insert("seconds".into(), whole_or_not(seconds));
        }
        row
    }
}

pub fn day_of(time: i64) -> String {
    iso_date_prefix(time as f64)
}

/// A number of a row; anything else counts nothing.
fn amount(row: &Row, name: &str) -> f64 {
    row.get(name).and_then(Value::as_number).map(number).filter(|amount| *amount > 0.0).unwrap_or(0.0)
}

/// Puts a row to those that are the same but for the numbers.
fn add_to(rows: &mut Vec<Row>, row: &Row, same: &[&str]) {
    let Some(found) = rows.iter_mut().find(|one| same.iter().all(|field| one.get(*field) == row.get(*field))) else {
        rows.push(row.clone());
        return;
    };
    for name in ["asked", "read", "written", "seconds"] {
        if name != "seconds" || row.contains_key(name) {
            let sum = amount(found, name) + amount(row, name);
            found.insert(name.into(), whole_or_not(sum));
        }
    }
}

struct Read {
    stamp: Option<FileStamp>,
    days: Days,
}

#[derive(Default)]
struct News {
    /// What the file does not have yet.
    days: Days,
    written_at: Option<Instant>,
    /// Somebody writes it down soon.
    is_waited_for: bool,
}

pub struct Book(Arc<Pages>);

struct Pages {
    file: PathBuf,
    now: fn() -> i64,
    news: Mutex<News>,
    /// One after the other: read in the middle of writing, a row would count twice.
    read: Arc<tokio::sync::Mutex<Read>>,
}

impl Pages {
    fn news(&self) -> MutexGuard<'_, News> {
        self.news.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// What the file says, whole. Blocking.
    fn load(&self) -> Map<String, Value> {
        let nothing = || Map::from_iter([("version".to_string(), json!(1)), ("days".to_string(), json!({}))]);
        let text = match fs::read(&self.file) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            Err(error) if error.kind() == io::ErrorKind::NotFound => return nothing(),
            Err(_) => String::new(),
        };
        let is_newer = |said: &Map<String, Value>| {
            said.get("version").and_then(Value::as_number).is_some_and(|version| number(version) > 1.0)
        };
        match parse_json(&text) {
            Ok(Value::Object(said)) if said.get("days").is_some_and(Value::is_object) && !is_newer(&said) => said,
            _ => {
                // Kept, for whoever can still make something of it.
                let _ = fs::rename(&self.file, self.file.with_file_name("models-use.broken.json"));
                nothing()
            }
        }
    }

    /// Reads the file again when it is another one. Blocking.
    fn look(&self, read: &mut Read) {
        let stamp = fs::metadata(&self.file).ok().map(|info| FileStamp::of(&info));
        if stamp.is_none() || stamp != read.stamp {
            let said = self.load();
            let is_day = |day: &str| {
                let bytes = day.as_bytes();
                let is_line = |at: usize| at == 4 || at == 7;
                bytes.len() == 10
                    && bytes.iter().enumerate().all(|(at, b)| if is_line(at) { *b == b'-' } else { b.is_ascii_digit() })
            };
            let is_row = |row: &&Row| row.get("use").and_then(Value::as_str).and_then(UseName::of).is_some();
            let rows = |rows: &Value| -> Option<Vec<Row>> {
                Some(rows.as_array()?.iter().filter_map(Value::as_object).filter(is_row).cloned().collect())
            };
            let days = said.get("days").and_then(Value::as_object).into_iter().flatten();
            let days = days.filter(|(day, _)| is_day(day));
            read.days = days.filter_map(|(day, list)| Some((day.clone(), rows(list)?))).collect();
            read.stamp = stamp;
        }
    }

    /// Blocking. The caller has the turn.
    fn write(&self) -> Result<(), AccountsError> {
        if self.news().days.is_empty() {
            return Ok(());
        }
        with_file_lock(&self.file, || {
            let mut said = self.load();
            let taken = std::mem::take(&mut self.news().days);
            let mut days = match said.remove("days") {
                Some(Value::Object(days)) => days,
                _ => Map::new(),
            };
            for (day, news) in &taken {
                let there = days.entry(day.clone()).or_insert_with(|| json!([]));
                let mut rows = match there.take() {
                    Value::Array(rows) => rows,
                    _ => Vec::new(),
                };
                for row in news {
                    // What is no row stays where it is.
                    let same = rows.iter_mut().filter_map(Value::as_object_mut);
                    match same
                        .into_iter()
                        .find(|one| FOR_THE_FILE.iter().all(|field| one.get(*field) == row.get(*field)))
                    {
                        Some(found) => {
                            let mut one = vec![std::mem::take(found)];
                            add_to(&mut one, row, &FOR_THE_FILE);
                            *found = one.pop().unwrap_or_default();
                        }
                        None => rows.push(Value::Object(row.clone())),
                    }
                }
                *there = Value::Array(rows);
            }
            let oldest = day_of((self.now)() - (DAYS_KEPT - 1) * DAY_MS);
            let mut kept: Vec<(String, Value)> = days.into_iter().filter(|(day, _)| *day >= oldest).collect();
            kept.sort_by(|(a, _), (b, _)| a.cmp(b));
            said.insert("days".into(), Value::Object(kept.into_iter().collect()));
            replace_private_file(&self.file, &format!("{}\n", stringify_pretty(&Value::Object(said)))).inspect_err(
                |_| {
                    let mut news = self.news();
                    for (day, rows) in taken {
                        let there = news.days.entry(day).or_default();
                        rows.iter().for_each(|row| add_to(there, row, &FOR_THE_FILE));
                    }
                },
            )
        })
    }

    async fn written(self: Arc<Self>) -> Result<(), AccountsError> {
        let turn = Arc::clone(&self.read).lock_owned().await;
        let file = self.file.clone();
        in_turn(&file, move |_| {
            let _turn = turn;
            self.write()
        })
        .await
    }
}

impl Book {
    pub fn new(file: PathBuf, now: fn() -> i64) -> Book {
        let read = Read { stamp: None, days: Days::new() };
        Book(Arc::new(Pages { file, now, news: Mutex::default(), read: Arc::new(tokio::sync::Mutex::new(read)) }))
    }

    pub fn now(&self) -> i64 {
        (self.0.now)()
    }

    /// With what is not in the file yet.
    async fn days(&self) -> Days {
        let pages = Arc::clone(&self.0);
        let mut read = Arc::clone(&pages.read).lock_owned().await;
        let days = tokio::task::spawn_blocking(move || {
            pages.look(&mut read);
            let mut all = read.days.clone();
            for (day, rows) in &pages.news().days {
                let there = all.entry(day.clone()).or_default();
                rows.iter().for_each(|row| add_to(there, row, &FOR_THE_FILE));
            }
            all
        });
        days.await.unwrap_or_default()
    }

    /// Counts what began on that day.
    pub fn add(&self, day: &str, count: &Count) {
        if !count.asked && count.read + count.written == 0 && count.seconds.unwrap_or(0.0) == 0.0 {
            return;
        }
        let wait = {
            let mut news = self.0.news();
            add_to(news.days.entry(day.to_string()).or_default(), &count.to_row(), &FOR_THE_FILE);
            if std::mem::replace(&mut news.is_waited_for, true) {
                return;
            }
            news.written_at.map_or(Duration::ZERO, |at| EVERY.saturating_sub(at.elapsed()))
        };
        // Without anybody to wait, it is written down at the end.
        let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
        let pages = Arc::clone(&self.0);
        runtime.spawn(async move {
            tokio::time::sleep(wait).await;
            {
                let mut news = pages.news();
                news.is_waited_for = false;
                news.written_at = Some(Instant::now());
            }
            // A disk that is full now may not be so later: with the next one that is
            // counted it is tried again.
            let _ = pages.written().await;
        });
    }

    /// Today, outside: tokens, and seconds of recordings.
    pub async fn today(&self) -> (f64, f64) {
        let (mut used, mut heard) = (0.0, 0.0);
        let days = self.days().await;
        for row in days.get(&day_of(self.now())).into_iter().flatten() {
            if row.get("outside") != Some(&Value::Bool(true)) {
                continue;
            }
            if row.get("use").and_then(Value::as_str) == Some(UseName::Listen.word()) {
                heard += amount(row, "seconds");
            } else {
                used += amount(row, "read") + amount(row, "written");
            }
        }
        (used, heard)
    }

    /// What a question comes to, in tokens.
    pub async fn average(&self) -> f64 {
        let oldest = day_of(self.now() - (DAYS_IN_AVERAGE - 1) * DAY_MS);
        let (mut asked, mut used) = (0.0, 0.0);
        for row in self.days().await.range(oldest..).flat_map(|(_, rows)| rows) {
            let is_answer = row.get("use").and_then(Value::as_str) == Some(UseName::Answer.word());
            if is_answer && row.get("outside") == Some(&Value::Bool(true)) {
                asked += amount(row, "asked");
                used += amount(row, "read") + amount(row, "written");
            }
        }
        if asked == 0.0 { USUAL_TOKENS } else { (used / asked).round() }
    }

    /// For the owner, of so many days, the newest first.
    pub async fn rows(&self, count: i64) -> Vec<Value> {
        let (newest, oldest) = (day_of(self.now()), day_of(self.now() - (count - 1) * DAY_MS));
        let mut found = Vec::new();
        for (day, all) in self.days().await.range(oldest..=newest).rev() {
            let mut rows = Vec::new();
            all.iter().for_each(|row| add_to(&mut rows, row, &FOR_THE_OWNER));
            for row in &rows {
                let mut said = Map::from_iter([("day".to_string(), Value::from(day.as_str()))]);
                for name in FOR_THE_OWNER.into_iter().chain(["asked", "read", "written"]) {
                    if let Some(value) = row.get(name) {
                        said.insert(name.into(), value.clone());
                    }
                }
                if row.get("use").and_then(Value::as_str) == Some(UseName::Listen.word()) {
                    said.insert("seconds".into(), whole_or_not(amount(row, "seconds")));
                }
                found.push(Value::Object(said));
            }
        }
        found
    }

    /// Writes down what is left.
    pub async fn close(&self) {
        let _ = Arc::clone(&self.0).written().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Noon of 1 September 2026.
    fn now() -> i64 {
        1_788_264_000_000
    }

    fn count(who: &str, read: u64, written: u64) -> Count {
        Count {
            connection: "c-1".into(),
            service: "Claude".into(),
            outside: true,
            what: Some(UseName::Answer),
            who: who.into(),
            asked: true,
            read,
            written,
            seconds: None,
        }
    }

    fn kept(file: &std::path::Path) -> Value {
        parse_json(&fs::read_to_string(file).unwrap()).unwrap()
    }

    #[tokio::test]
    async fn two_servers_of_one_person_count_in_one_book() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("models-use.json");
        let books = [Book::new(file.clone(), now), Book::new(file.clone(), now)];
        let today = day_of(now());
        for (book, read) in books.iter().zip([100, 1000]) {
            book.add(&today, &count("Owner", read, 1));
            book.add(&today, &count("Owner", read, 1));
            book.add(&today, &Count { what: Some(UseName::Listen), seconds: Some(90.5), ..count("Owner", 0, 0) });
        }
        for book in &books {
            book.close().await;
        }
        for book in &books {
            assert_eq!(book.today().await, (2204.0, 181.0));
            assert_eq!(book.average().await, 551.0);
        }
        let rows = &kept(&file)["days"][&today];
        assert_eq!(rows.as_array().unwrap().len(), 2, "{rows}");
        assert_eq!(rows[0]["asked"], json!(4));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }

    #[tokio::test]
    async fn what_is_not_known_stays_and_what_is_old_goes() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("models-use.json");
        let (today, yesterday) = (day_of(now()), day_of(now() - DAY_MS));
        let [last, gone] = [DAYS_KEPT - 1, DAYS_KEPT].map(|days| day_of(now() - days * DAY_MS));
        let row = json!([{ "connection": "c-1", "service": "Claude", "outside": true, "use": "answer", "who": "Owner", "asked": 1, "read": 5, "written": 5, "new": 1 }]);
        let old = json!({ "version": 1, "more": true, "days": { today.clone(): [7, { "use": "smell" }], yesterday.clone(): row, last.clone(): row, gone: row } });
        fs::write(&file, old.to_string()).unwrap();
        let book = Book::new(file.clone(), now);
        book.add(&today, &count("Owner", 10, 1));
        book.add(&yesterday, &count("Owner", 10, 1));
        assert_eq!(book.today().await.0, 11.0);
        book.close().await;
        let said = kept(&file);
        assert_eq!(said["more"], json!(true));
        let days: Vec<&String> = said["days"].as_object().unwrap().keys().collect();
        assert_eq!(days, [&last, &yesterday, &today]);
        assert_eq!(said["days"][&today].as_array().unwrap()[..2], [json!(7), json!({ "use": "smell" })]);
        assert_eq!(said["days"][&yesterday][0]["new"], json!(1));
        assert_eq!(said["days"][&yesterday][0]["read"], json!(15));
        // The newest day first, without which connection it was.
        let rows = book.rows(2).await;
        assert_eq!(rows.iter().map(|row| row["day"].as_str().unwrap()).collect::<Vec<_>>(), [&today, &yesterday]);
        assert_eq!(
            rows[1],
            json!({ "day": yesterday, "service": "Claude", "outside": true, "use": "answer", "who": "Owner", "asked": 2, "read": 15, "written": 6 })
        );
    }

    #[tokio::test]
    async fn a_book_nobody_can_read_is_kept_and_a_new_one_begun() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("models-use.json");
        fs::write(&file, "{").unwrap();
        let book = Book::new(file.clone(), now);
        assert_eq!(book.today().await, (0.0, 0.0));
        assert_eq!(book.average().await, USUAL_TOKENS);
        assert_eq!(fs::read_to_string(folder.path().join("models-use.broken.json")).unwrap(), "{");
        book.add(&day_of(now()), &Count { asked: false, ..count("Owner", 0, 0) });
        book.close().await;
        assert!(!file.exists(), "nothing was used, and something was written down");
    }

    #[tokio::test]
    async fn what_could_not_be_written_down_is_not_forgotten() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("models-use.json");
        let book = Book::new(file.clone(), now);
        // Nothing can be put in the place of a folder that has something in it.
        fs::create_dir_all(file.join("in the way")).unwrap();
        fs::write(file.with_file_name("models-use.broken.json"), "x").unwrap();
        book.add(&day_of(now()), &count("Owner", 10, 1));
        book.close().await;
        assert_eq!(book.today().await.0, 11.0);
        if file.is_dir() {
            fs::remove_dir_all(&file).unwrap();
        }
        book.close().await;
        assert_eq!(kept(&file)["days"][&day_of(now())][0]["read"], json!(10));
    }
}
