//! Profiles, and who sees them (PLUME-5, PLUME-8, PLUME-9).

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use common::db::DbPool;
use serde::Deserialize;
use serde_json::Value;
use sqlx::PgConnection;
use std::collections::BTreeSet;

pub const MAX_NAME_CHARS: usize = 40;
pub const MAX_BIO_CHARS: usize = 1_000;
pub const MAX_REGION_CHARS: usize = 60;
pub const MAX_INTERESTS: usize = 10;
pub const LEVELS: [&str; 7] = ["A1", "A2", "B1", "B2", "C1", "C2", "native"];

/// What an interest may be. The catalogs have a word for each, as `interest.<name>`.
pub const INTERESTS: [&str; 20] = [
    "animals",
    "art",
    "books",
    "cooking",
    "cycling",
    "film",
    "games",
    "gardening",
    "hiking",
    "history",
    "languages",
    "music",
    "nature",
    "news",
    "photography",
    "science",
    "sewing",
    "sport",
    "theatre",
    "travel",
];

/// Text of one line, trimmed: `empty` if there is none, `long` if it has over `most` characters.
pub fn one_line(raw: &str, most: usize, empty: &'static str, long: &'static str) -> Result<String> {
    let text = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let text = text.replace(|c: char| c.is_control() || turns_text(c), "");
    if text.chars().all(|c| c.is_whitespace() || unseen(c)) {
        return Err(ApiError::invalid(empty));
    }
    if text.chars().count() > most {
        return Err(ApiError::invalid(long));
    }
    Ok(text)
}

/// Whether a character changes the direction of the text after it, also of what isn't the name.
fn turns_text(c: char) -> bool {
    matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// Whether a character takes no space, which is fine inside a name but is none by itself.
fn unseen(c: char) -> bool {
    matches!(c, '\u{ad}' | '\u{200b}'..='\u{200f}' | '\u{2060}'..='\u{2064}' | '\u{feff}'
        | '\u{3164}' | '\u{2800}' | '\u{fe00}'..='\u{fe0f}')
}

/// Text of any number of lines without what can't be seen, trimmed at both ends: `long` if it has
/// over `most` characters.
pub fn lines(raw: &str, most: usize, long: &'static str) -> Result<String> {
    let text = clean(raw);
    let text = text.trim();
    match text.chars().count() > most {
        true => Err(ApiError::invalid(long)),
        false => Ok(text.to_string()),
    }
}

/// `raw` with one kind of line end, and without control characters.
pub fn clean(raw: &str) -> String {
    raw.replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\t', " ")
        .replace(|c: char| c.is_control() && c != '\n', "")
}

pub fn validate_name(raw: &str) -> Result<String> {
    one_line(raw, MAX_NAME_CHARS, "name_empty", "name_long")
}

#[derive(Deserialize)]
pub struct Language {
    pub language: String,
    pub level: String,
}

#[derive(Deserialize)]
pub struct Profile {
    pub name: String,
    #[serde(default)]
    pub bio: String,
    #[serde(default)]
    pub interests: Vec<String>,
    /// An ISO 3166 code, or none.
    pub country: Option<String>,
    #[serde(default)]
    pub region: String,
    #[serde(default)]
    pub languages: Vec<Language>,
}

pub async fn save(db: &DbPool, me: &Me, profile: Profile) -> Result<()> {
    let name = validate_name(&profile.name)?;
    let bio = lines(&profile.bio, MAX_BIO_CHARS, "bio_long")?;
    let interests: BTreeSet<&str> = profile.interests.iter().map(String::as_str).collect();
    if interests.len() > MAX_INTERESTS || !interests.iter().all(|i| INTERESTS.contains(i)) {
        return Err(ApiError::invalid("interests"));
    }
    let country = profile.country.filter(|c| !c.is_empty());
    let is_code = |c: &String| c.len() == 2 && c.chars().all(|c| c.is_ascii_uppercase());
    if !country.as_ref().is_none_or(is_code) {
        return Err(ApiError::invalid("country"));
    }
    let region = lines(&profile.region, MAX_REGION_CHARS, "region_long")?.replace('\n', " ");
    let known: Vec<String> = sqlx::query_scalar("SELECT code FROM languages")
        .fetch_all(db)
        .await?;
    let mut languages = BTreeSet::new();
    for l in &profile.languages {
        let (known, level) = (known.contains(&l.language), LEVELS.contains(&&*l.level));
        if !known || !level || !languages.insert(&l.language) {
            return Err(ApiError::invalid("languages"));
        }
    }
    let mut tx = db.begin().await?;
    sqlx::query(
        "UPDATE members SET name = $2, bio = $3, interests = $4, country = $5, region = $6
         WHERE id = $1",
    )
    .bind(me.id)
    .bind(&name)
    .bind(&bio)
    .bind(interests.into_iter().collect::<Vec<_>>())
    .bind(&country)
    // a region of nowhere says nothing
    .bind(country.as_ref().map_or("", |_| region.as_str()))
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM member_languages WHERE member_id = $1")
        .bind(me.id)
        .execute(&mut *tx)
        .await?;
    for l in &profile.languages {
        sqlx::query(
            "INSERT INTO member_languages (member_id, language, level) VALUES ($1, $2, $3)",
        )
        .bind(me.id)
        .bind(&l.language)
        .bind(&l.level)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// The profile of `member`, whoever asks.
pub async fn of(conn: &mut PgConnection, member: i64) -> Result<Value> {
    let profile: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id', m.id, 'name', m.name, 'bio', m.bio,
             'interests', to_jsonb(m.interests), 'country', m.country, 'region', m.region,
             'languages', coalesce((
                 SELECT jsonb_agg(jsonb_build_object('language', l.language, 'level', l.level)
                     ORDER BY l.language)
                 FROM member_languages l WHERE l.member_id = m.id), '[]'))
         FROM members m WHERE m.id = $1",
    )
    .bind(member)
    .fetch_optional(&mut *conn)
    .await?;
    profile.ok_or(ApiError::not_found())
}

/// Refuse, as if there were nobody, unless `me` shares a group or a thread with `member` and neither
/// blocked the other (PLUME-9). Whoever manages a group they share sees them in any case
/// (PLUME-31).
pub async fn check_visible(conn: &mut PgConnection, me: i64, member: i64) -> Result<()> {
    let visible: bool = sqlx::query_scalar(
        "SELECT EXISTS (
             SELECT 1 FROM memberships mine JOIN memberships theirs USING (group_id)
             WHERE mine.member_id = $1 AND theirs.member_id = $2 AND mine.role <> 'member')
         OR (NOT EXISTS (
                 SELECT 1 FROM blocks WHERE (member_id = $1 AND blocked_id = $2)
                     OR (member_id = $2 AND blocked_id = $1))
             AND (EXISTS (
                     SELECT 1 FROM memberships mine JOIN memberships theirs USING (group_id)
                     WHERE mine.member_id = $1 AND theirs.member_id = $2)
                 OR EXISTS (
                     SELECT 1 FROM threads
                     WHERE a_id = least($1, $2) AND b_id = greatest($1, $2))))",
    )
    .bind(me)
    .bind(member)
    .fetch_one(&mut *conn)
    .await?;
    match visible && me != member {
        true => Ok(()),
        false => Err(ApiError::not_found()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_one_line() {
        assert_eq!(validate_name("  Ana\n  Lucia ").unwrap(), "Ana Lucia");
        assert_eq!(validate_name(" \n").unwrap_err().code, "name_empty");
        assert_eq!(
            validate_name(&"a".repeat(41)).unwrap_err().code,
            "name_long"
        );
        assert!(validate_name(&"\u{e9}".repeat(40)).is_ok());
        for nothing in ["\u{7}", "\u{200b}", "\u{202e}", "\u{3164} \u{feff}"] {
            assert_eq!(validate_name(nothing).unwrap_err().code, "name_empty");
        }
        assert_eq!(validate_name("A\u{202e}na\u{7}").unwrap(), "Ana");
    }

    #[test]
    fn text_keeps_its_lines_and_loses_what_is_not_seen() {
        assert_eq!(lines("a\r\nb\rc\u{7}\td ", 9, "x").unwrap(), "a\nb\nc d");
        assert_eq!(lines("abc", 2, "bio_long").unwrap_err().code, "bio_long");
    }

    #[test]
    fn every_interest_and_level_has_a_word() {
        for locale in crate::words::LOCALES {
            for interest in INTERESTS {
                let key = format!("interest.{interest}");
                assert_ne!(crate::words::say(locale, &key, &[]), key);
            }
            for level in LEVELS {
                let key = format!("level.{level}");
                assert_ne!(crate::words::say(locale, &key, &[]), key);
            }
        }
    }
}
