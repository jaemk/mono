//! Where the pools go on from: the states at the new moons and at every change of the simulation, which
//! are worked out here (CHK-14), and the api that has them (CHK-15, CHK-16).

use anyhow::{anyhow, Context};
use axum::{
    body::Bytes,
    extract::{Path, Query, State as AxumState},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cached::proc_macro::cached;
use common::db::DbPool;
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::{postgres::PgRow, Row};
use std::time::Duration;
use tidepool_sim::{
    chapter::Chapter,
    checkpoint::Checkpoint,
    place::{Place, PLACES},
    pool::Pool,
    readings::Reading,
    rules::{Rules, GENERAL, TRAITS},
    simulation::{Simulation, LOOK_BACK, VERSION},
    world::World,
};

use crate::{
    readings::{failed, is_time, rows, rules, shown, Span, DEADLINE, HOUR},
    Resources, State,
};

/// How long after the last reading of an hour could be written the states of that hour are worked out.
const MARGIN: i64 = 30;
/// A checkpoint is ordered at least two hours ahead, so looking this often finds it in time.
const LOOK_AGAIN: i64 = 30 * 60;
const TRY_AGAIN: i64 = 5 * 60;

/// A row without its state.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Entry {
    /// Unix seconds of a whole minute.
    pub from: i64,
    pub simulation: i32,
    pub needs: i32,
    pub how: String,
}

impl Entry {
    fn read(row: &PgRow) -> Self {
        Self {
            from: row.get("from"),
            simulation: row.get("simulation"),
            needs: row.get("needs"),
            how: row.get("how"),
        }
    }

    fn checkpoint(&self, place: &Place, state: Option<Bytes>) -> anyhow::Result<Checkpoint> {
        let (at, number) = (self.from.div_euclid(60), self.simulation as u32);
        let simulation = Simulation::numbered(number)
            .filter(|_| self.needs as u32 <= VERSION)
            .ok_or_else(|| anyhow!("this build is too old for simulation {number}"))?;
        let state = state.map(|bytes| World::load(place, &bytes));
        let state = state
            .transpose()
            .map_err(|why| anyhow!("the state at {} is broken: {why}", self.from))?;
        match (self.how.as_str(), state) {
            ("carried", state) => Ok(Checkpoint::carried(at, simulation, state)),
            ("given", Some(state)) => Ok(Checkpoint::given(at, simulation, state)),
            ("fresh", None) => Ok(Checkpoint::fresh(place, at, simulation)),
            (how, _) => Err(anyhow!("the {how} state at {} is not there", self.from)),
        }
    }
}

/// All that a pool is worked out from for some time.
struct Past {
    /// None when there is no state yet. The pool then begins with its first chapter.
    base: Option<Entry>,
    /// The checkpoints after it, in the order of their times.
    later: Vec<Entry>,
    rules: Vec<Value>,
    readings: Vec<PgRow>,
}

/// From the last state at or before a time in unix seconds up to another, which is not included.
async fn past(db: &DbPool, place: &Place, from: i64, to: i64) -> Result<Past, sqlx::Error> {
    let base = sqlx::query(
        "SELECT extract(epoch FROM starts)::bigint AS from, simulation, needs, how
         FROM checkpoints
         WHERE place = $1 AND starts <= to_timestamp($2) AND (state IS NOT NULL OR how = 'fresh')
         ORDER BY starts DESC LIMIT 1",
    )
    .bind(place.key)
    .bind(from as f64)
    .fetch_optional(db)
    .await?;
    let base = base.as_ref().map(Entry::read);
    let begins = Chapter::first(place).start * 60;
    let since = base.as_ref().map_or(begins, |base| base.from);
    let later = sqlx::query(
        "SELECT extract(epoch FROM starts)::bigint AS from, simulation, needs, how
         FROM checkpoints
         WHERE place = $1 AND starts > to_timestamp($2) AND starts < to_timestamp($3)
         ORDER BY starts",
    )
    .bind(place.key)
    .bind(since as f64)
    .bind(to as f64)
    .fetch_all(db);
    let (later, rules, readings) = tokio::try_join!(
        later,
        rules(db, place.key, since, to),
        rows(db, place.key, since - LOOK_BACK, to),
    )?;
    Ok(Past {
        base,
        later: later.iter().map(Entry::read).collect(),
        rules,
        readings,
    })
}

/// What the page's `knows` and `rule` do: rules count whole or not at all.
fn as_rules(place: &Place, set: &Value) -> Option<(i64, Rules)> {
    fn numbers<const N: usize>(names: &[&str; N], from: &Value) -> Option<[f64; N]> {
        let from = from.as_object().filter(|from| from.len() == N)?;
        let mut all = [0.0; N];
        for (number, name) in all.iter_mut().zip(names) {
            *number = from.get(*name)?.as_f64()?;
        }
        Some(all)
    }
    let needs = u32::try_from(set["needs"].as_i64()?).ok()?;
    let theirs = set["kinds"].as_object()?;
    if needs > VERSION || theirs.len() != place.kinds.len() {
        return None;
    }
    let mut rules = Rules::first(place);
    rules.needs = needs;
    rules.general = numbers(&GENERAL, &set["general"])?;
    for kind in place.kinds {
        rules.kinds[*kind as usize] = numbers(&TRAITS, theirs.get(&kind.key())?)?;
    }
    Some((set["from"].as_i64()?, rules))
}

fn as_reading(row: &PgRow) -> Reading {
    let number = |name: &str| row.get::<Option<i32>, _>(name);
    Reading {
        from: row
            .get::<jiff_sqlx::Timestamp, _>("starts")
            .to_jiff()
            .as_second(),
        water: number("water"),
        wind: number("wind"),
        cloud: number("cloud"),
        surge: number("sea")
            .zip(number("predicted"))
            .map(|(sea, tide)| sea - tide),
        waves: number("waves"),
    }
}

/// When all that decides the state of a unix minute is known, in unix seconds: once no row can be
/// written any more for the hour it is in (SIDE-3). Rules and checkpoints are known before that.
pub fn due(minute: i64) -> i64 {
    (minute * 60).div_euclid(HOUR) * HOUR - DEADLINE + MARGIN
}

enum Missing {
    /// The start of a chapter.
    Row(i64),
    /// The state of a row that was ordered.
    State(i64),
}

impl Resources {
    /// The first checkpoint after a unix minute that has no state yet, and that the pool of `now`, in unix
    /// seconds, or a later one still needs. There always is one: the start of another chapter. In a new
    /// place that is the first chapter.
    async fn missing(&self, place: &Place, after: i64, now: i64) -> Result<Missing, sqlx::Error> {
        let known: Vec<(i64, bool)> = sqlx::query_as(
            "SELECT extract(epoch FROM starts)::bigint / 60, how <> 'carried' OR state IS NOT NULL
             FROM checkpoints WHERE place = $1 ORDER BY starts",
        )
        .bind(place.key)
        .fetch_all(&self.db)
        .await?;
        let base = known.iter().rfind(|(at, done)| *done && at * 60 <= now);
        let after = base.map_or(after, |(at, _)| after.max(*at));
        let mut chapter = Chapter::first(place);
        while chapter.start <= after || known.iter().any(|(at, _)| *at == chapter.start) {
            chapter = chapter.next(place);
        }
        let ordered = known.iter().find(|(at, done)| !done && *at > after);
        Ok(match ordered.map(|(at, _)| *at) {
            Some(at) if at < chapter.start => Missing::State(at),
            _ => Missing::Row(chapter.start),
        })
    }

    /// The state at a unix minute, and the checkpoint before it.
    async fn work_out(
        &self,
        place: &'static Place,
        minute: i64,
    ) -> anyhow::Result<(Vec<u8>, Option<Entry>)> {
        let chapter = Chapter::at(place, minute * 60);
        let Past {
            base,
            later,
            rules,
            readings,
        } = past(&self.db, place, chapter.start * 60, minute * 60).await?;
        let mut checkpoints = Vec::new();
        for entry in base.iter().chain(&later) {
            // Those that were carried since are worked out on the way.
            let needed =
                entry.how == "given" || (entry.how == "carried" && base.as_ref() == Some(entry));
            let state = if needed {
                let state = saved(&self.db, place.key, entry.from).await;
                Some(state.map_err(|e| anyhow!("no state at {}: {e:?}", entry.from))?)
            } else {
                None
            };
            checkpoints.push(entry.checkpoint(place, state)?);
        }
        let rules: Option<Vec<_>> = rules.iter().map(|set| as_rules(place, set)).collect();
        let rules = rules.context("this build does not know what the rules are about")?;
        let readings: Vec<Reading> = readings.iter().map(as_reading).collect();
        let last = later.last().or(base.as_ref()).cloned();
        let has_base = base.is_some();
        let run = move || {
            let mut checkpoints = checkpoints.into_iter();
            let mut pool = if has_base {
                Pool::from(place, chapter, checkpoints.next()?)?
            } else {
                Pool::from_the_first(place, minute * 60)
            };
            for checkpoint in checkpoints {
                pool.plan(checkpoint);
            }
            for (from, set) in rules {
                pool.rule(from, set);
            }
            for reading in readings {
                pool.read(reading);
            }
            pool.go((minute - chapter.start) as u32, u32::MAX);
            Some(pool.world.save(place))
        };
        let state = tokio::task::spawn_blocking(run).await?;
        Ok((state.context("the pool can't start at its base")?, last))
    }

    /// Works out every state of a place that can be known at a time in unix seconds, in their order.
    /// Returns when the next one can be.
    pub async fn settle(&self, place: &'static Place, now: i64) -> anyhow::Result<i64> {
        let mut after = i64::MIN;
        loop {
            let missing = self.missing(place, after, now).await?;
            let (Missing::Row(minute) | Missing::State(minute)) = missing;
            if now < due(minute) {
                return Ok(due(minute));
            }
            let (state, before) = self.work_out(place, minute).await?;
            if let Err(why) = World::load(place, &state) {
                // No page could read it either. Those after it start at an earlier one, and may be fine.
                tracing::error!(
                    "tidepool: {} can't go on from minute {minute}: {why}",
                    place.key
                );
                after = minute;
                continue;
            }
            let query = sqlx::query(match missing {
                Missing::State(_) => {
                    "UPDATE checkpoints SET state = $3
                     WHERE place = $1 AND starts = to_timestamp($2) AND state IS NULL"
                }
                Missing::Row(_) => {
                    "INSERT INTO checkpoints (place, starts, state, simulation, needs, how, note)
                     VALUES ($1, to_timestamp($2), $3, $4, $5, 'carried', $6)
                     ON CONFLICT (place, starts) DO NOTHING"
                }
            });
            let query = query
                .bind(place.key)
                .bind((minute * 60) as f64)
                .bind(&state);
            let query = match missing {
                Missing::State(_) => query,
                // It goes on by the simulation there was.
                Missing::Row(_) => query
                    .bind(
                        before
                            .as_ref()
                            .map_or(place.began_by.number() as i32, |entry| entry.simulation),
                    )
                    .bind(
                        before
                            .as_ref()
                            .map_or(place.needs as i32, |entry| entry.needs),
                    )
                    .bind(if minute == Chapter::first(place).start {
                        "the pool began"
                    } else {
                        "new moon"
                    }),
            };
            let done = query.execute(&self.db).await?;
            tracing::info!("tidepool: worked out {} at minute {minute}", place.key);
            if done.rows_affected() == 0 {
                // Another machine was first, and has to have come to the same.
                let theirs = saved(&self.db, place.key, minute * 60).await;
                if theirs.as_ref().ok().map(|bytes| &bytes[..]) != Some(&state[..]) {
                    tracing::error!(
                        "tidepool: two machines differ about {} at minute {minute}",
                        place.key
                    );
                }
            }
        }
    }

    async fn settle_all(&self) -> i64 {
        // The database's clock, as for the readings.
        let now =
            sqlx::query_scalar::<_, i64>("SELECT extract(epoch FROM clock_timestamp())::bigint");
        let now = match now.fetch_one(&self.db).await {
            Ok(now) => now,
            Err(e) => {
                tracing::error!("tidepool could not look for checkpoints: {e}");
                return TRY_AGAIN;
            }
        };
        let mut wait = LOOK_AGAIN;
        for place in PLACES {
            match self.settle(place, now).await {
                Ok(next) => wait = wait.min(next - now),
                Err(e) => {
                    tracing::error!("tidepool could not work out {}: {e:#}", place.key);
                    wait = wait.min(TRY_AGAIN);
                }
            }
        }
        wait
    }
}

/// Fills in the states for as long as the machine runs.
pub fn init(state: State) {
    common::trace::spawn(async move {
        loop {
            let wait = state.settle_all().await.max(1);
            tokio::time::sleep(Duration::from_secs(wait as u64)).await;
        }
    });
}

/// All that a page needs for some time in a pool: the checkpoint to start at, and what comes after it.
pub async fn pool(AxumState(state): AxumState<State>, Query(span): Query<Span>) -> Response {
    let key = match span.check() {
        Ok(site) => site.key,
        Err(refused) => return refused,
    };
    let Some(place) = PLACES.into_iter().find(|place| place.key == key) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match past(&state.db, place, span.from, span.to).await {
        Ok(past) => {
            let readings: Vec<Value> = past.readings.iter().map(shown).collect();
            Json(json!({
                "base": past.base,
                "checkpoints": past.later,
                "rules": past.rules,
                "readings": readings,
            }))
            .into_response()
        }
        Err(e) => failed(e),
    }
}

#[derive(Clone, Debug)]
pub enum NoState {
    Unknown,
    Failed(String),
}

/// A state never changes. Those that are asked for at the same time wait for the same answer, and one
/// that is not there yet is looked for again.
#[cached(
    max_size = 40,
    sync_writes = "by_key",
    key = "(String, i64)",
    convert = r#"{ (place.to_string(), from) }"#
)]
async fn saved(db: &DbPool, place: &str, from: i64) -> Result<Bytes, NoState> {
    let state: Option<Option<Vec<u8>>> = sqlx::query_scalar(
        "SELECT state FROM checkpoints WHERE place = $1 AND starts = to_timestamp($2)",
    )
    .bind(place)
    .bind(from as f64)
    .fetch_optional(db)
    .await
    .map_err(|e| NoState::Failed(e.to_string()))?;
    state.flatten().map(Bytes::from).ok_or(NoState::Unknown)
}

/// The state of a checkpoint, by its place and unix seconds.
pub async fn state(
    AxumState(state): AxumState<State>,
    Path((place, from)): Path<(String, i64)>,
) -> Response {
    // Anything can be in a path, also what the database can't read.
    let Some(place) = PLACES.into_iter().find(|known| known.key == place) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !is_time(from) {
        return StatusCode::NOT_FOUND.into_response();
    }
    match saved(&state.db, place.key, from).await {
        Ok(bytes) => {
            let headers = [
                (header::CONTENT_TYPE, "application/octet-stream"),
                (header::CACHE_CONTROL, "public, max-age=31536000, immutable"),
            ];
            (headers, bytes).into_response()
        }
        Err(NoState::Unknown) => StatusCode::NOT_FOUND.into_response(),
        Err(NoState::Failed(e)) => failed(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_are_read_as_the_page_does() {
        for place in PLACES {
            let mut set: Value = serde_json::from_str(&Rules::first(place).json(place)).unwrap();
            set["from"] = json!(3600);
            let read = as_rules(place, &set);
            assert_eq!(read, Some((3600, Rules::first(place))), "{}", place.key);

            let name = place.kinds[0].key();
            let broken = |change: fn(&mut Value, &str)| {
                let mut set = set.clone();
                change(&mut set, &name);
                as_rules(place, &set).is_none()
            };
            assert!(broken(|set, _| set["needs"] = json!(VERSION + 1)));
            assert!(broken(|set, _| set["general"]["wet"] = json!(1)));
            assert!(broken(|set, name| set["kinds"][name]["room"] = json!("2")));
            assert!(broken(|set, _| set["kinds"]["unicorn"] = json!({})));
            assert!(broken(|set, name| {
                set["kinds"].as_object_mut().unwrap().remove(name);
            }));
        }
    }

    #[test]
    fn a_state_waits_for_the_readings_of_its_hour() {
        let hour = 1_798_300_800;
        for (minute, from) in [(0, 0), (1, 0), (59, 0), (60, 1), (-1, -1)] {
            assert_eq!(due(hour / 60 + minute), hour + from * HOUR - 60, "{minute}");
        }
    }
}
