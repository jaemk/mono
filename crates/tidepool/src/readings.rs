//! The log of what was measured, an hour at a time (SIDE-3), and the api that has it (SIDE-4).

use axum::{
    extract::{Query, State as AxumState},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use jiff::Timestamp;
use jiff_sqlx::ToSqlx;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;

use crate::{
    sources::{Sea, Water, Weather},
    Resources, State,
};

const HOUR: i64 = 3600;
/// Measuring starts this long before the hour, so that there is time to try again.
const BEFORE: i64 = 8 * 60;
/// When something is still missing by then, the row is written without it.
const LAST_TRY: i64 = 3 * 60;
/// No row is written later than this before its hour, so whoever asks in the last minute of an
/// hour knows all there will ever be for the next one.
pub const DEADLINE: i64 = 90;
/// The version of the page's simulation that can follow the readings written now. Raise it when the
/// pool starts to live by something new in them: a page that is older would leave that out, and work
/// out another pool than everyone else.
pub const NEEDS: i32 = 1;
/// The most time asked for at once: a pool, and some.
const LONGEST: i64 = 45 * 24 * HOUR;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Reading {
    pub weather: Option<Weather>,
    pub water: Option<Water>,
    pub sea: Option<Sea>,
}

impl Reading {
    fn is_whole(&self) -> bool {
        self.weather.is_some() && self.water.is_some() && self.sea.is_some()
    }

    fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

fn next_hour(now: Timestamp) -> Timestamp {
    let hour = now.as_second().div_euclid(HOUR) + 1;
    Timestamp::from_second(hour * HOUR).expect("a time near now")
}

impl Resources {
    /// Measures what `reading` does not have yet.
    pub async fn measure(&self, reading: &mut Reading, now: Timestamp) {
        let Reading {
            weather,
            water,
            sea,
        } = std::mem::take(reading);
        let (weather, water, sea) = tokio::join!(
            async {
                match weather {
                    None => self.weather(now).await,
                    known => known,
                }
            },
            async {
                match water {
                    None => self.water(now).await,
                    known => known,
                }
            },
            async {
                match sea {
                    None => self.sea(now).await,
                    known => known,
                }
            },
        );
        *reading = Reading {
            weather,
            water,
            sea,
        };
    }

    /// Writes the row of an hour, unless there is one or it is too late for it. The database's
    /// clock decides, as it is the same for every machine.
    pub async fn keep(&self, starts: Timestamp, reading: &Reading) -> Result<bool, sqlx::Error> {
        let Reading {
            weather,
            water,
            sea,
        } = reading;
        let weather = weather.as_ref();
        let done = sqlx::query(
            "INSERT INTO readings (starts, weather_at, sky, air, wind, gust, wind_from, cloud,
                 humidity, pressure, water_at, water, sea_at, sea, predicted, needs)
             SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16
             WHERE clock_timestamp() < $1 - make_interval(secs => $17)
             ON CONFLICT (starts) DO NOTHING",
        )
        .bind(starts.to_sqlx())
        .bind(weather.map(|w| w.at.to_sqlx()))
        .bind(weather.and_then(|w| w.sky.clone()))
        .bind(weather.and_then(|w| w.air))
        .bind(weather.and_then(|w| w.wind))
        .bind(weather.and_then(|w| w.gust))
        .bind(weather.and_then(|w| w.wind_from))
        .bind(weather.and_then(|w| w.cloud))
        .bind(weather.and_then(|w| w.humidity))
        .bind(weather.and_then(|w| w.pressure))
        .bind(water.as_ref().map(|w| w.at.to_sqlx()))
        .bind(water.as_ref().map(|w| w.degrees))
        .bind(sea.as_ref().map(|s| s.at.to_sqlx()))
        .bind(sea.as_ref().map(|s| s.level))
        .bind(sea.as_ref().map(|s| s.predicted))
        .bind(NEEDS)
        .bind(DEADLINE as f64)
        .execute(&self.db)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    async fn has(&self, starts: Timestamp) -> Result<bool, sqlx::Error> {
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM readings WHERE starts = $1)")
            .bind(starts.to_sqlx())
            .fetch_one(&self.db)
            .await
    }

    /// Sees to the row of the next hour. Returns how many seconds later to look again.
    pub async fn tend(&self, reading: &mut Reading) -> i64 {
        let now = Timestamp::now();
        let starts = next_hour(now);
        let left = starts.as_second() - now.as_second();
        if left > BEFORE {
            *reading = Reading::default();
            return left - BEFORE;
        }
        if left <= DEADLINE {
            return left + 1;
        }
        if matches!(self.has(starts).await, Ok(true)) {
            return left + 1;
        }
        self.measure(reading, now).await;
        if !reading.is_whole() && left > LAST_TRY {
            return 45;
        }
        if reading.is_empty() {
            tracing::error!("tidepool: nothing was measured for {starts}");
            return 20;
        }
        match self.keep(starts, reading).await {
            // Another machine may have been first.
            Ok(_) => left + 1,
            Err(e) => {
                tracing::error!("tidepool could not keep a reading: {e}");
                20
            }
        }
    }
}

/// Keeps a reading for every hour, for as long as the machine runs. Two machines can do so at
/// once: the first row of an hour stays.
pub fn init(state: State) {
    tokio::spawn(async move {
        let mut reading = Reading::default();
        loop {
            let wait = state.tend(&mut reading).await.max(1);
            tokio::time::sleep(std::time::Duration::from_secs(wait as u64)).await;
        }
    });
}

#[derive(Deserialize)]
pub struct Span {
    /// Unix seconds, the last not included.
    from: i64,
    to: i64,
}

/// All that the pool goes by in some time, a pool or the same days of another year: the readings,
/// and the rules for the animals.
pub async fn inputs(AxumState(state): AxumState<State>, Query(span): Query<Span>) -> Response {
    let refused = |said: &str| (StatusCode::BAD_REQUEST, Json(json!({ "error": said })));
    let times = (
        Timestamp::from_second(span.from),
        Timestamp::from_second(span.to),
    );
    let (Ok(from), Ok(to)) = times else {
        return refused("from and to are unix seconds.").into_response();
    };
    if to < from || span.to - span.from > LONGEST {
        return refused("from and to are at most 45 days apart.").into_response();
    }
    let found = tokio::try_join!(
        sqlx::query(
            "SELECT starts, needs, weather_at, sky, air, wind, gust, wind_from, cloud, humidity, pressure,
                 water_at, water, sea_at, sea, predicted
             FROM readings WHERE starts >= $1 AND starts < $2 ORDER BY starts",
        )
        .bind(from.to_sqlx())
        .bind(to.to_sqlx())
        .fetch_all(&state.db),
        // the ones that already counted at the start too
        sqlx::query_scalar::<_, Value>(
            "SELECT rules || jsonb_build_object(
                 'needs', needs, 'from', extract(epoch FROM starts)::bigint)
             FROM rules
             WHERE starts < $2
                 AND starts >= coalesce(
                     (SELECT max(starts) FROM rules WHERE starts <= $1), '-infinity')
             ORDER BY starts",
        )
        .bind(from.to_sqlx())
        .bind(to.to_sqlx())
        .fetch_all(&state.db),
    );
    match found {
        Ok((rows, rules)) => {
            let readings: Vec<Value> = rows.iter().map(shown).collect();
            Json(json!({ "rules": rules, "readings": readings })).into_response()
        }
        Err(e) => {
            tracing::error!("tidepool: {e}");
            let said = json!({ "error": "Something went wrong here. Try again." });
            (StatusCode::INTERNAL_SERVER_ERROR, Json(said)).into_response()
        }
    }
}

/// A row without what is missing in it.
fn shown(row: &sqlx::postgres::PgRow) -> Value {
    let time = |name: &str| {
        let at: Option<jiff_sqlx::Timestamp> = row.get(name);
        at.map(|at| at.to_jiff().as_second())
    };
    let number = |name: &str| row.get::<Option<i32>, _>(name);
    let mut all = json!({
        "from": time("starts"),
        "needs": number("needs"),
        "weatherAt": time("weather_at"),
        "sky": row.get::<Option<String>, _>("sky"),
        "air": number("air"),
        "wind": number("wind"),
        "gust": number("gust"),
        "windFrom": number("wind_from"),
        "cloud": number("cloud"),
        "humidity": number("humidity"),
        "pressure": number("pressure"),
        "waterAt": time("water_at"),
        "water": number("water"),
        "seaAt": time("sea_at"),
        "surge": number("sea").zip(number("predicted")).map(|(sea, tide)| sea - tide),
    });
    if let Some(all) = all.as_object_mut() {
        all.retain(|_, value| !value.is_null());
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_next_hour_is_never_the_present_one() {
        for (now, next) in [
            ("2026-12-27T01:00:00Z", "2026-12-27T02:00:00Z"),
            ("2026-12-27T01:59:59Z", "2026-12-27T02:00:00Z"),
            ("2026-12-31T23:10:00Z", "2027-01-01T00:00:00Z"),
        ] {
            assert_eq!(next_hour(now.parse().unwrap()), next.parse().unwrap());
        }
    }
}
