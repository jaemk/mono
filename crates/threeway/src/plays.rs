//! What a player did with each day's puzzle (WAY-10).

use axum::{extract::State as AxumState, Json};
use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use sqlx::types::Json as Jsonb;
use std::collections::BTreeMap;

use crate::{accounts::Player, puzzles::started, service::Failed, State};

/// The most days sent at once, tries in one, tests in a try, and characters in a file.
const DAYS: usize = 100;
const TRIES: usize = 1000;
const TESTS: usize = 50;
const TEXT: usize = 20_000;

/// A day as the page keeps it.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Play {
    /// Each try, as a + or - for every test.
    #[serde(default)]
    tries: Vec<String>,
    /// The file as the player left it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(default)]
    done: bool,
    /// The day it was merged on, by number.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    on: Option<i32>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    gave_up: bool,
}

impl Play {
    fn sound(&self, number: i32, started: i32) -> bool {
        let sign = |try_: &String| try_.len() <= TESTS && try_.bytes().all(|b| b"+-".contains(&b));
        self.tries.len() <= TRIES
            && self.tries.iter().all(sign)
            // postgres has no NUL in a text
            && (self.text.as_ref()).is_none_or(|text| text.len() <= TEXT && !text.contains('\0'))
            && self.on.is_none_or(|on| (number..=started).contains(&on))
    }
}

type Plays = BTreeMap<i32, Play>;

#[derive(Serialize, sqlx::FromRow)]
struct Row {
    number: i32,
    tries: Vec<String>,
    text: Option<String>,
    done: bool,
    on_day: Option<i32>,
    gave_up: bool,
}

impl From<(i32, Play)> for Row {
    fn from((number, play): (i32, Play)) -> Self {
        Row {
            number,
            tries: play.tries,
            text: play.text,
            done: play.done,
            on_day: play.on,
            gave_up: play.gave_up,
        }
    }
}

impl From<Row> for (i32, Play) {
    fn from(row: Row) -> Self {
        let play = Play {
            tries: row.tries,
            text: row.text,
            done: row.done,
            on: row.on_day,
            gave_up: row.gave_up,
        };
        (row.number, play)
    }
}

pub async fn all(
    AxumState(state): AxumState<State>,
    player: Player,
) -> Result<Json<Plays>, Failed> {
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT number, tries, text, done, on_day, gave_up FROM plays WHERE player_id = $1",
    )
    .bind(player.id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows.into_iter().map(Into::into).collect()))
}

/// Keeps some plays, and answers with those days as they are kept now. A day that can't be played
/// yet, or not like that, is left out, so that it doesn't hold up the others.
pub async fn keep(
    AxumState(state): AxumState<State>,
    player: Player,
    Json(mut plays): Json<Plays>,
) -> Result<Json<Plays>, Failed> {
    let started = started(Timestamp::now());
    if plays.len() > DAYS {
        return Err(Failed::bad("Those are too many days at once."));
    }
    plays.retain(|&number, play| play.sound(number, started));
    let numbers: Vec<i32> = plays.keys().copied().collect();
    let sent: Vec<Row> = plays.into_iter().map(Into::into).collect();
    // The rule of `better` in the page's plays.js.
    sqlx::query(
        "INSERT INTO plays AS kept (player_id, number, tries, text, done, on_day, gave_up)
         SELECT $1, number, tries, text, done, on_day, gave_up
         FROM jsonb_to_recordset($2) AS sent (
             number integer, tries text[], text text, done boolean, on_day integer, gave_up boolean
         )
         JOIN puzzles USING (number) WHERE number <= $3
         ON CONFLICT (player_id, number) DO UPDATE
         SET tries = excluded.tries, text = excluded.text, done = excluded.done,
             on_day = excluded.on_day, gave_up = excluded.gave_up, updated_at = now()
         WHERE NOT kept.done
           AND (excluded.done OR cardinality(excluded.tries) >= cardinality(kept.tries))",
    )
    .bind(player.id)
    .bind(Jsonb(sent))
    .bind(started)
    .execute(&state.db)
    .await?;
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT number, tries, text, done, on_day, gave_up FROM plays
         WHERE player_id = $1 AND number = ANY($2)",
    )
    .bind(player.id)
    .bind(numbers)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows.into_iter().map(Into::into).collect()))
}
