//! Passwords, keys and numbers of cards, left out of what is written down: every
//! connected AI app can read those notes, and what it reads goes to its company.
//!
//! It knows a key by its look or by the word before it. It cannot know a password
//! that stands in a sentence like any other word.

use std::sync::LazyLock;

use regex::{Captures, Regex};

pub const LEFT_OUT: &str = "[secret left out]";

/// Keys that are known by how they begin, and blocks that hold one.
static KEYS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|\z)",
        // Three parts of base64: a JSON web token.
        r"|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}",
        // OpenAI, Anthropic, Stripe, and others that do as they do.
        r"|\b(?:sk|rk|pk|whsec|sbp|sb_secret|vcp|re|slk)[-_][A-Za-z0-9_-]{16,}",
        r"|\b(?:gh[oprsu]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,})",
        r"|\b(?:npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|dop_v1_[a-f0-9]{20,}|shp[a-z]{2}_[A-Fa-f0-9]{20,})",
        r"|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b",
        r"|\bAIza[A-Za-z0-9_-]{30,}|\bya29\.[A-Za-z0-9_-]{20,}|\bGOCSPX-[A-Za-z0-9_-]{20,}",
        r"|\bxox[a-z]-[A-Za-z0-9-]{10,}|\btskey-[A-Za-z0-9-]{10,}",
        // Midtrans, and the token of a Telegram bot.
        r"|\b(?:SB-)?Mid-server-[A-Za-z0-9_-]{8,}|\b\d{8,10}:[A-Za-z0-9_-]{35}\b",
        r"|\bAGE-SECRET-KEY-[A-Z0-9]{20,}",
    ))
    .expect("the pattern is right")
});

/// `https://name:password@host`.
static IN_ADDRESS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(://[^\s/:@]*):[^\s/@]+@").expect("the pattern is right"));

/// `Authorization: Bearer …`.
static BEARER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\b((?:bearer|basic)\s+)[A-Za-z0-9._~+/=-]{12,}").expect("the pattern is right"));

/// A word for a secret, and what is said to be it, in English and Indonesian.
static NAMED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r#"(?i)((?:\b|_)(?:pass(?:word|wd|phrase|code)?|pwd|kata\s?sandi|sandi|pin|otp|kode\s(?:otp|verifikasi|masuk)"#,
        r#"|secret|token|(?:api|access|private|secret|server|client|auth)[\s_-]?key|kunci(?:\s(?:api|rahasia|akses))?)"#,
        r#"(?:[_-][a-z0-9]+)?["'`*]{0,3}\s{0,3}(?:(:=|=|:)|(?:is|adalah|nya|itu|saya|ku)\b(?:\s(?:is|adalah))?)\s{0,3}["'`*]{0,3})"#,
        r#"([^\s"'`,;<>]{4,})"#,
    ))
    .expect("the pattern is right")
});

/// Thirteen to nineteen digits, maybe in groups.
static DIGITS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b\d(?:[ -]?\d){12,18}\b").expect("the pattern is right"));

/// `text` without the secrets in it. `known` are those that are known word for
/// word, such as the access token of these notes.
pub fn hide(text: &str, known: &[String]) -> String {
    let mut text = text.to_string();
    for secret in known.iter().filter(|secret| secret.len() >= 8) {
        text = text.replace(secret.as_str(), LEFT_OUT);
    }
    let text = KEYS.replace_all(&text, LEFT_OUT);
    let text = IN_ADDRESS.replace_all(&text, format!("$1:{LEFT_OUT}@"));
    let text = BEARER.replace_all(&text, format!("$1{LEFT_OUT}"));
    let text = NAMED.replace_all(&text, |found: &Captures<'_>| {
        let (word, value) = (&found[1], &found[3]);
        if is_a_secret(word, found.get(2).is_some(), value) {
            format!("{word}{LEFT_OUT}")
        } else {
            found[0].to_string()
        }
    });
    DIGITS
        .replace_all(
            &text,
            |found: &Captures<'_>| if is_a_number(&found[0]) { LEFT_OUT.into() } else { found[0].to_string() },
        )
        .into_owned()
}

/// `password: hunter` is one; `the token is missing` and `token: string` are not.
fn is_a_secret(word: &str, assigned: bool, value: &str) -> bool {
    if value.starts_with("[secret")
        || value.starts_with("${")
        || value.starts_with("$(")
        || value.starts_with("process.env")
    {
        return false;
    }
    let value = value.trim_end_matches(['.', ')', ']', '}', '!', '?', ':']);
    let odd = value.chars().any(|c| c.is_ascii_digit()) || value.chars().any(|c| !c.is_alphanumeric());
    let word = word.to_lowercase();
    let is_password = ["pass", "pwd", "sandi", "pin"].iter().any(|name| word.contains(name));
    value.len() >= 4 && if assigned && is_password { value != "string" } else { odd && value.len() >= 4 }
}

/// The number of a card, by its check digit, or an identity number of sixteen digits.
fn is_a_number(text: &str) -> bool {
    let digits: Vec<u32> = text.chars().filter_map(|c| c.to_digit(10)).collect();
    if digits.len() == 16 {
        return true;
    }
    let sum: u32 = digits
        .iter()
        .rev()
        .enumerate()
        .map(|(nth, digit)| if nth % 2 == 0 { *digit } else { (digit * 2) / 10 + (digit * 2) % 10 })
        .sum();
    text.contains([' ', '-']) && sum.is_multiple_of(10)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secrets_are_left_out() {
        for (text, secret) in [
            ("Kunci: sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123", "sk-ant"),
            ("use ghp_abcdefghijklmnopqrstuvwxyz0123456789 now", "ghp_"),
            ("MIDTRANS=SB-Mid-server-AbCdEfGhIjKl", "AbCdEf"),
            ("-----BEGIN OPENSSH PRIVATE KEY-----\nabc\ndef\n-----END OPENSSH PRIVATE KEY-----", "abc"),
            ("-----BEGIN PRIVATE KEY-----\nabc cut off", "abc"),
            ("postgres://admin:rahasia1@db.local/x", "rahasia1"),
            ("curl -H 'Authorization: Bearer abcDEF123456789'", "abcDEF"),
            ("DB_PASSWORD=hunter", "hunter"),
            ("password: \"correct-horse\"", "correct"),
            ("password saya Rahasia123", "Rahasia123"),
            ("kata sandi: bukapintu", "bukapintu"),
            ("kata sandinya adalah Rahasia#1", "Rahasia#1"),
            ("PIN: 123456", "123456"),
            ("kode OTP adalah 883412", "883412"),
            ("\"api_key\": \"a1b2c3d4e5\"", "a1b2c3"),
            ("token = 9f8e7d6c5b", "9f8e7d"),
            ("bot 123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "AAHxx"),
            ("kartu 4111 1111 1111 1111", "4111"),
            ("NIK 3174012345678901", "31740"),
            ("the token of this PC is Zm9vYmFyYmF6cXV4", "Zm9v"),
        ] {
            let said = hide(text, &["Zm9vYmFyYmF6cXV4".into()]);
            assert!(!said.contains(secret) && said.contains(LEFT_OUT), "{text} -> {said}");
        }
    }

    #[test]
    fn other_words_stay() {
        for text in [
            "The token is missing.",
            "token: string",
            "Lupa kata sandi? Tekan tombolnya.",
            "password is wrong",
            "const key = process.env.API_KEY",
            "API_KEY=${API_KEY}",
            "NIP 198701012010011001",
            "Commit 0f406fed4d5a0bea3b9c107ab4d4173343da7571",
            "Rapat 2027-01-01 13:33, hubungi 0812-3456-7890",
            "http://127.0.0.1:4899/api",
            "Pin the version, and the secret is out.",
        ] {
            assert_eq!(hide(text, &[]), text);
        }
    }
}
