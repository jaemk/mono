//! What the server may ask of Open-Meteo (DRIFT-3): every call is counted in the database before it
//! is sent, both machines together, and none is sent while a pause is on.

use crate::Resources;
use sqlx::Row;

/// Calls in a minute, an hour (60 minutes), a day (24 hours), and a month (30 days).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rates {
    pub minute: i64,
    pub hour: i64,
    pub day: i64,
    pub month: i64,
}

/// What the server stops at, which is well under what the terms allow (600, 5,000, 10,000, and
/// 300,000), as `outside` asks Open-Meteo from the same servers as well.
pub const ALL_MAX: Rates = Rates {
    minute: 200,
    hour: 2_000,
    day: 5_500,
    month: 180_000,
};

/// What forecasts and previews stop at.
pub const FORECASTS_MAX: Rates = Rates {
    minute: 100,
    hour: 1_000,
    day: 3_000,
    month: 90_000,
};

impl Rates {
    pub fn lowered(self, to: Rates) -> Rates {
        Rates {
            minute: self.minute.min(to.minute),
            hour: self.hour.min(to.hour),
            day: self.day.min(to.day),
            month: self.month.min(to.month),
        }
    }
}

/// What a call is for. Forecasts and previews have lower limits, so that the hourly steps always
/// have room.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Purpose {
    Steps,
    Forecast,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Denied {
    /// After an answer of 429, until this time (seconds).
    Paused(i64),
    /// One of the limits is reached.
    Limit,
}

/// Held while calls are counted, so that two machines cannot pass a limit together.
const LOCK: i64 = 7_262_001;

/// The first pause, in seconds. Each that follows without a good answer in between is twice as
/// long, up to a day.
pub const FIRST_PAUSE: i64 = 600;
pub const LONGEST_PAUSE: i64 = 86_400;

impl Resources {
    /// Counts a call before it is sent, unless it would pass a limit or a pause is on.
    pub async fn take_call(&self, purpose: Purpose) -> Result<(), Denied> {
        let now = self.now().as_second();
        let mut tx = self.db.begin().await.map_err(|e| db_down(&e))?;
        sqlx::query("SELECT pg_advisory_xact_lock($1)")
            .bind(LOCK)
            .execute(&mut *tx)
            .await
            .map_err(|e| db_down(&e))?;
        let until: i64 = sqlx::query_scalar("SELECT extract(epoch FROM until)::bigint FROM pause")
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| db_down(&e))?;
        if until > now {
            return Err(Denied::Paused(until));
        }
        let (steps, forecasts) = match purpose {
            Purpose::Steps => (1i32, 0i32),
            Purpose::Forecast => (0, 1),
        };
        let (all, fore) = (self.config.all, self.config.forecasts);
        let granted = sqlx::query(
            "WITH t AS (SELECT date_trunc('minute', to_timestamp($1::bigint), 'UTC') AS m),
                  s AS (
                SELECT
                    COALESCE(SUM(steps + forecasts) FILTER (WHERE minute = t.m), 0) AS a_min,
                    COALESCE(SUM(steps + forecasts)
                        FILTER (WHERE minute > t.m - interval '1 hour'), 0) AS a_hour,
                    COALESCE(SUM(steps + forecasts)
                        FILTER (WHERE minute > t.m - interval '1 day'), 0) AS a_day,
                    COALESCE(SUM(steps + forecasts), 0) AS a_month,
                    COALESCE(SUM(forecasts) FILTER (WHERE minute = t.m), 0) AS f_min,
                    COALESCE(SUM(forecasts)
                        FILTER (WHERE minute > t.m - interval '1 hour'), 0) AS f_hour,
                    COALESCE(SUM(forecasts)
                        FILTER (WHERE minute > t.m - interval '1 day'), 0) AS f_day,
                    COALESCE(SUM(forecasts), 0) AS f_month
                FROM calls, t
                WHERE minute > t.m - interval '30 days' AND minute <= t.m)
             INSERT INTO calls (minute, steps, forecasts)
             SELECT t.m, $2, $3 FROM t, s
             WHERE s.a_min < $4 AND s.a_hour < $5 AND s.a_day < $6 AND s.a_month < $7
                AND ($3 = 0 OR (s.f_min < $8 AND s.f_hour < $9 AND s.f_day < $10
                    AND s.f_month < $11))
             ON CONFLICT (minute) DO UPDATE SET steps = calls.steps + EXCLUDED.steps,
                forecasts = calls.forecasts + EXCLUDED.forecasts",
        )
        .bind(now)
        .bind(steps)
        .bind(forecasts)
        .bind(all.minute)
        .bind(all.hour)
        .bind(all.day)
        .bind(all.month)
        .bind(fore.minute)
        .bind(fore.hour)
        .bind(fore.day)
        .bind(fore.month)
        .execute(&mut *tx)
        .await
        .map_err(|e| db_down(&e))?
        .rows_affected();
        tx.commit().await.map_err(|e| db_down(&e))?;
        if granted == 1 {
            Ok(())
        } else {
            Err(Denied::Limit)
        }
    }

    /// Stops all calls after an answer of 429. Returns until when (seconds).
    pub async fn start_pause(&self) -> i64 {
        let now = self.now().as_second();
        let row = sqlx::query(
            "UPDATE pause SET until = to_timestamp($1::bigint + next_secs),
                 next_secs = LEAST(next_secs * 2, $2::int)
             WHERE until <= to_timestamp($1::bigint)
             RETURNING extract(epoch FROM until)::bigint AS until",
        )
        .bind(now)
        .bind(LONGEST_PAUSE as i32)
        .fetch_optional(&self.db)
        .await;
        match row {
            Ok(Some(row)) => row.get("until"),
            Ok(None) => self.paused_until().await.unwrap_or(now),
            Err(e) => {
                tracing::error!("drift could not pause: {e}");
                now + FIRST_PAUSE
            }
        }
    }

    /// After an answer that was fine, the next pause begins with the first again.
    pub async fn end_pause_streak(&self) {
        let now = self.now().as_second();
        let done = sqlx::query(
            "UPDATE pause SET next_secs = $2::int
             WHERE next_secs <> $2::int AND until <= to_timestamp($1::bigint)",
        )
        .bind(now)
        .bind(FIRST_PAUSE as i32)
        .execute(&self.db)
        .await;
        if let Err(e) = done {
            tracing::error!("drift could not reset its pause: {e}");
        }
    }

    pub async fn paused_until(&self) -> Option<i64> {
        sqlx::query_scalar("SELECT extract(epoch FROM until)::bigint FROM pause")
            .fetch_one(&self.db)
            .await
            .ok()
    }
}

fn db_down(e: &sqlx::Error) -> Denied {
    tracing::error!("drift could not count a call: {e}");
    // Nothing is sent that is not counted.
    Denied::Limit
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_limits_are_under_the_terms_and_only_lowered() {
        // the terms: 600, 5,000, 10,000, and 300,000
        const { assert!(ALL_MAX.minute < 600 && ALL_MAX.hour < 5_000) };
        const { assert!(ALL_MAX.day < 10_000 && ALL_MAX.month < 300_000) };
        // `outside` takes 3,000 a day at the most: 8,500 a day and 273,000 a month together
        assert_eq!(ALL_MAX.day + 3_000, 8_500);
        assert_eq!(ALL_MAX.month + 3_000 * 31, 273_000);
        for (f, a) in [
            (FORECASTS_MAX.minute, ALL_MAX.minute),
            (FORECASTS_MAX.hour, ALL_MAX.hour),
            (FORECASTS_MAX.day, ALL_MAX.day),
            (FORECASTS_MAX.month, ALL_MAX.month),
        ] {
            assert!(f < a);
        }
        let lowered = ALL_MAX.lowered(Rates {
            minute: 5,
            hour: 10_000,
            day: 1,
            month: 9,
        });
        assert_eq!(
            lowered,
            Rates {
                minute: 5,
                hour: 2_000,
                day: 1,
                month: 9
            }
        );
    }
}
