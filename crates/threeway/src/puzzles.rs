//! The puzzles, one for each day (WAY-1 to WAY-5).

use axum::{
    extract::{Path, State as AxumState},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{types::Json as Jsonb, PgConnection};

use crate::{service::Failed, State};

pub const TOKEN_HEADER: &str = "x-threeway-token";

/// Midnight UTC of 2026-12-14, the day of puzzle 1, in unix seconds. The page has it too.
const FIRST_DAY: i64 = 1_797_206_400;
const DAY: i64 = 24 * 60 * 60;
/// How far ahead of UTC the first time zone to start a day is.
const EARLIEST: i64 = 14 * 60 * 60;

/// The most characters in any part of a puzzle.
const MOST: usize = 20_000;

/// The number of the day it is in UTC.
fn today(now: Timestamp) -> i32 {
    ((now.as_second() - FIRST_DAY).div_euclid(DAY) + 1) as i32
}

/// The last day that has started somewhere.
pub fn started(now: Timestamp) -> i32 {
    ((now.as_second() + EARLIEST - FIRST_DAY).div_euclid(DAY) + 1) as i32
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, sqlx::FromRow)]
pub struct Puzzle {
    pub number: i32,
    pub title: String,
    /// 1 to 3.
    pub level: i16,
    #[serde(flatten)]
    pub parts: Jsonb<Parts>,
}

/// What the page needs to play it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Parts {
    /// The two commit messages.
    says: Sides,
    /// The file as git left it.
    file: String,
    /// Each side's changes, line by line.
    ours: Vec<String>,
    theirs: Vec<String>,
    /// An answer.
    merged: String,
    tests: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Sides {
    ours: String,
    theirs: String,
}

impl Puzzle {
    /// Whether it could be a puzzle. threeway's own repository checks that it is a good one.
    fn sound(&self) -> bool {
        let parts = &self.parts.0;
        let texts = [
            &self.title,
            &parts.says.ours,
            &parts.says.theirs,
            &parts.file,
            &parts.merged,
            &parts.tests,
        ];
        let sides = [&parts.ours, &parts.theirs];
        self.number > 0
            && (1..=3).contains(&self.level)
            && (texts.iter()).all(|text| !text.is_empty() && text.len() <= MOST)
            && (sides.iter()).all(|s| s.iter().map(String::len).sum::<usize>() <= MOST)
    }
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Day {
    number: i32,
    title: String,
    level: i16,
}

pub async fn days(AxumState(state): AxumState<State>) -> Result<Json<Vec<Day>>, Failed> {
    let days = sqlx::query_as(
        "SELECT number, title, level FROM puzzles WHERE number <= $1 ORDER BY number",
    )
    .bind(started(Timestamp::now()))
    .fetch_all(&state.db)
    .await?;
    Ok(Json(days))
}

pub async fn puzzle(
    AxumState(state): AxumState<State>,
    Path(number): Path<i32>,
) -> Result<Json<Puzzle>, Failed> {
    if number > started(Timestamp::now()) {
        return Err(Failed::NotFound);
    }
    let found = sqlx::query_as("SELECT number, title, level, parts FROM puzzles WHERE number = $1")
        .bind(number)
        .fetch_optional(&state.db)
        .await?;
    found.map(Json).ok_or(Failed::NotFound)
}

/// The last day with a puzzle, and how many there are after today.
#[derive(Serialize)]
struct Stock {
    last: i32,
    left: i32,
}

async fn count(db: &mut PgConnection) -> Result<Stock, sqlx::Error> {
    let last: i32 = sqlx::query_scalar("SELECT coalesce(max(number), 0) FROM puzzles")
        .fetch_one(db)
        .await?;
    let left = (last - today(Timestamp::now())).max(0);
    Ok(Stock { last, left })
}

pub async fn stock(AxumState(state): AxumState<State>) -> Result<Response, Failed> {
    let mut db = state.db.acquire().await?;
    Ok(Json(count(&mut db).await?).into_response())
}

pub async fn add(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    body: String,
) -> Result<Response, Failed> {
    let given = headers.get(TOKEN_HEADER).and_then(|t| t.to_str().ok());
    if !state.config.may_write(given) {
        return Err(Failed::Refused(
            StatusCode::UNAUTHORIZED,
            "The write token is missing or wrong.".into(),
        ));
    }
    let refused = |status, said: String| Err(Failed::Refused(status, said));
    let puzzles: Vec<Puzzle> = match serde_json::from_str(&body) {
        Ok(puzzles) => puzzles,
        Err(e) => return refused(StatusCode::BAD_REQUEST, format!("Not puzzles: {e}")),
    };
    if let Some(bad) = puzzles.iter().find(|puzzle| !puzzle.sound()) {
        let said = format!("Puzzle {} has a part missing or too long.", bad.number);
        return refused(StatusCode::BAD_REQUEST, said);
    }

    let mut db = state.db.begin().await?;
    // One at a time, so that the check for gaps sees them all.
    sqlx::query("LOCK TABLE puzzles IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *db)
        .await?;
    let started = started(Timestamp::now());
    let (mut added, mut changed) = (0, 0);
    for puzzle in &puzzles {
        let before: Option<Puzzle> =
            sqlx::query_as("SELECT number, title, level, parts FROM puzzles WHERE number = $1")
                .bind(puzzle.number)
                .fetch_optional(&mut *db)
                .await?;
        match before {
            Some(before) if before == *puzzle => continue,
            Some(_) if puzzle.number <= started => {
                let said = format!("The day of puzzle {} has started.", puzzle.number);
                return refused(StatusCode::CONFLICT, said);
            }
            Some(_) => changed += 1,
            None => added += 1,
        }
        sqlx::query(
            "INSERT INTO puzzles (number, title, level, parts) VALUES ($1, $2, $3, $4)
             ON CONFLICT (number) DO UPDATE
             SET title = excluded.title, level = excluded.level, parts = excluded.parts",
        )
        .bind(puzzle.number)
        .bind(&puzzle.title)
        .bind(puzzle.level)
        .bind(&puzzle.parts)
        .execute(&mut *db)
        .await?;
    }
    let whole: bool = sqlx::query_scalar("SELECT count(*) = coalesce(max(number), 0) FROM puzzles")
        .fetch_one(&mut *db)
        .await?;
    if !whole {
        let said = "A day before the last one would have no puzzle.".into();
        return refused(StatusCode::CONFLICT, said);
    }
    let Stock { last, left } = count(&mut db).await?;
    db.commit().await?;
    tracing::info!(added, changed, last, left, "threeway puzzles");
    let said = json!({ "added": added, "changed": changed, "last": last, "left": left });
    Ok(Json(said).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_day_starts_first_where_the_clocks_are_most_ahead() {
        let at = |time: &str| time.parse::<Timestamp>().unwrap();
        assert_eq!(today(at("2026-12-14T00:00:00Z")), 1);
        assert_eq!(today(at("2026-12-13T23:59:59Z")), 0);
        assert_eq!(today(at("2026-12-26T12:00:00Z")), 13);
        assert_eq!(started(at("2026-12-26T09:59:59Z")), 13);
        assert_eq!(started(at("2026-12-26T10:00:00Z")), 14);
    }
}
