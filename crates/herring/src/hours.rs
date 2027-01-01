//! The log of what was measured, an hour at a time, and the api that has it (HERRING-18).

use axum::{
    extract::{rejection::QueryRejection, Path, Query, State as AxumState},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use jiff::{SignedDuration, Timestamp};
use jiff_sqlx::ToSqlx;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;

use crate::{
    sources::{Kind, Weather},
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
/// The years that can be asked for: from the first with measurements.
pub const FIRST_YEAR: i32 = 2026;
pub const LAST_YEAR: i32 = 9999;

/// What was measured for an hour, each with the time when it was.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Hour {
    pub temp: Option<(Timestamp, f64)>,
    pub flow: Option<(Timestamp, f64)>,
    pub weather: Option<Weather>,
}

impl Hour {
    fn is_whole(&self) -> bool {
        self.temp.is_some() && self.flow.is_some() && self.weather.is_some()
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
    /// Measures what `hour` does not have yet.
    pub async fn measure(&self, hour: &mut Hour, now: Timestamp) {
        let Hour {
            temp,
            flow,
            weather,
        } = std::mem::take(hour);
        let (temp, flow, weather) = tokio::join!(
            async {
                match temp {
                    None => self.reading(Kind::Temp, now).await,
                    known => known,
                }
            },
            async {
                match flow {
                    None => self.reading(Kind::Flow, now).await,
                    known => known,
                }
            },
            async {
                match weather {
                    None => self.weather(now).await,
                    known => known,
                }
            },
        );
        *hour = Hour {
            temp,
            flow,
            weather,
        };
    }

    /// Writes the row of an hour, unless there is one or it is too late for it. The database's
    /// clock decides, as it is the same for every machine.
    pub async fn keep(&self, starts: Timestamp, hour: &Hour) -> Result<bool, sqlx::Error> {
        let Hour {
            temp,
            flow,
            weather,
        } = hour;
        let weather_at = weather
            .as_ref()
            .and_then(|w| Timestamp::from_second(w.at).ok());
        let done = sqlx::query(
            "INSERT INTO hours (starts, temp_at, temp, flow_at, flow, weather_at, sky, cloud,
                 precip, wind)
             SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
             WHERE clock_timestamp() < $1 - make_interval(secs => $11)
             ON CONFLICT (starts) DO NOTHING",
        )
        .bind(starts.to_sqlx())
        .bind(temp.map(|(at, _)| at.to_sqlx()))
        .bind(temp.map(|(_, value)| value))
        .bind(flow.map(|(at, _)| at.to_sqlx()))
        .bind(flow.map(|(_, value)| value))
        .bind(weather_at.map(|at| at.to_sqlx()))
        .bind(weather.as_ref().and_then(|w| w.sky.clone()))
        .bind(weather.as_ref().and_then(|w| w.cloud))
        .bind(weather.as_ref().and_then(|w| w.precip))
        .bind(weather.as_ref().and_then(|w| w.wind))
        .bind(DEADLINE as f64)
        .execute(&self.db)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    async fn has(&self, starts: Timestamp) -> Result<bool, sqlx::Error> {
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM hours WHERE starts = $1)")
            .bind(starts.to_sqlx())
            .fetch_one(&self.db)
            .await
    }

    /// Sees to the row of the next hour. Returns how many seconds later to look again.
    pub async fn tend(&self, hour: &mut Hour) -> i64 {
        let now = Timestamp::now();
        let starts = next_hour(now);
        let left = starts.as_second() - now.as_second();
        if left > BEFORE {
            *hour = Hour::default();
            return left - BEFORE;
        }
        if left <= DEADLINE {
            return left + 1;
        }
        if matches!(self.has(starts).await, Ok(true)) {
            return left + 1;
        }
        self.measure(hour, now).await;
        if !hour.is_whole() && left > LAST_TRY {
            return 45;
        }
        if hour.is_empty() {
            tracing::error!("herring: nothing was measured for {starts}");
            return 20;
        }
        match self.keep(starts, hour).await {
            // Another machine may have been first.
            Ok(_) => left + 1,
            Err(e) => {
                tracing::error!("herring could not keep an hour: {e}");
                20
            }
        }
    }
}

/// Keeps a row for every hour, for as long as the machine runs. Two machines can do so at once: the
/// first row of an hour stays.
pub fn init(state: State) {
    common::trace::spawn(async move {
        let mut hour = Hour::default();
        loop {
            let wait = state.tend(&mut hour).await.max(1);
            tokio::time::sleep(std::time::Duration::from_secs(wait as u64)).await;
        }
    });
}

fn refused(said: &str) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": said }))).into_response()
}

/// The year, when it is one of those that have rows.
fn parse_year(text: &str) -> Option<i32> {
    let year: i32 = text.parse().ok()?;
    (year.to_string() == text && (FIRST_YEAR..=LAST_YEAR).contains(&year)).then_some(year)
}

/// How a year's answer may be cached: for good when the year ended (UTC) more than a day ago, as
/// no row is added to it then.
pub fn cache_of(year: i32, now: Timestamp) -> &'static str {
    let closed = i16::try_from(year)
        .ok()
        .and_then(|year| {
            jiff::civil::date(year, 12, 31)
                .at(0, 0, 0, 0)
                .in_tz("UTC")
                .ok()
        })
        .and_then(|end| {
            end.timestamp()
                .checked_add(SignedDuration::from_hours(48))
                .ok()
        })
        .is_some_and(|closed| closed < now);
    if closed {
        "public, max-age=31536000, immutable"
    } else {
        "no-store"
    }
}

/// Which rows of a year to return.
#[derive(Deserialize)]
pub struct Wanted {
    /// Only the rows of later hours than this one (since 1970), for a page that has the others.
    after: Option<u32>,
}

/// The rows of a year (UTC), and the times of the latest measurements among them.
pub async fn year(
    AxumState(state): AxumState<State>,
    Path(year): Path<String>,
    wanted: Result<Query<Wanted>, QueryRejection>,
) -> Response {
    let Some(year) = parse_year(&year) else {
        return refused(&format!(
            "The year is a number from {FIRST_YEAR} to {LAST_YEAR}."
        ));
    };
    let Ok(Query(Wanted { after })) = wanted else {
        return refused("after is the number of an hour since 1970.");
    };
    let rows = sqlx::query(
        "SELECT (extract(epoch FROM starts) / 3600)::bigint AS hour, temp, flow, sky, cloud,
             precip, wind, extract(epoch FROM temp_at)::bigint AS temp_at,
             extract(epoch FROM flow_at)::bigint AS flow_at,
             extract(epoch FROM weather_at)::bigint AS weather_at
         FROM hours
         WHERE starts >= make_timestamptz($1, 1, 1, 0, 0, 0, 'UTC')
             AND starts < make_timestamptz($1 + 1, 1, 1, 0, 0, 0, 'UTC')
             AND ($2::bigint IS NULL OR extract(epoch FROM starts) > $2 * 3600)
         ORDER BY starts",
    )
    .bind(year)
    .bind(after.map(i64::from))
    .fetch_all(&state.db)
    .await;
    let rows = match rows {
        Ok(rows) => rows,
        Err(e) => {
            tracing::error!("herring: {e}");
            let said = json!({ "error": "Something went wrong here. Try again." });
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(said)).into_response();
        }
    };
    let newest = |name: &str| {
        rows.iter()
            .filter_map(|r| r.get::<Option<i64>, _>(name))
            .max()
    };
    let latest = json!({
        "temp": newest("temp_at"),
        "flow": newest("flow_at"),
        "weather": newest("weather_at"),
    });
    let hours: Vec<Value> = rows
        .iter()
        .map(|row| {
            json!([
                row.get::<i64, _>("hour"),
                row.get::<Option<f64>, _>("temp"),
                row.get::<Option<f64>, _>("flow"),
                row.get::<Option<String>, _>("sky"),
                row.get::<Option<i32>, _>("cloud"),
                row.get::<Option<String>, _>("precip"),
                row.get::<Option<i32>, _>("wind"),
            ])
        })
        .collect();
    let mut response = Json(json!({ "hours": hours, "latest": latest })).into_response();
    let cache = cache_of(year, Timestamp::now());
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    response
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

    #[test]
    fn only_the_years_with_rows_are_asked_for() {
        assert_eq!(parse_year("2026"), Some(2026));
        assert_eq!(parse_year("9999"), Some(9999));
        for text in ["2025", "10000", "0", "-2026", "02027", "2027.0", "x", ""] {
            assert_eq!(parse_year(text), None, "{text}");
        }
    }

    #[test]
    fn a_year_that_is_over_is_cached_for_good_after_a_day() {
        let at = |time: &str| cache_of(2026, time.parse().unwrap());
        assert_eq!(at("2026-12-30T12:00:00Z"), "no-store");
        assert_eq!(at("2027-01-01T12:00:00Z"), "no-store");
        assert_eq!(at("2027-01-02T00:00:00Z"), "no-store");
        assert_eq!(
            at("2027-01-02T00:00:01Z"),
            "public, max-age=31536000, immutable"
        );
        assert_eq!(
            cache_of(9999, "2026-12-30T12:00:00Z".parse().unwrap()),
            "no-store"
        );
    }
}
