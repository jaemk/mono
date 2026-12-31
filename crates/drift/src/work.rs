//! The hour's work (DRIFT-5): every bottle at sea is moved to the latest full hour, one hour at a
//! time, by whichever machine has the lock. Also forecasts, and thinning of old days.

use crate::{
    cells::Snapshot,
    land::Land,
    limits::Purpose,
    places,
    steps::{self, Hourly, FORMULA, STUCK_HOURS},
    Resources, State,
};
use sqlx::Row;
use std::time::Duration;

/// Held for the hour's work, so that two machines never move the same bottle.
const LOCK: i64 = 7_262_002;
/// What the work looks at again, and how often.
const EVERY: Duration = Duration::from_secs(60);

/// Hours of a forecast, after the one it begins at.
pub const FORECAST_HOURS: i64 = 168;
/// A day row older than this many days is thinned to every sixth hour.
const THIN_AFTER_DAYS: i64 = 92;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Done {
    /// Another machine has the lock.
    Busy,
    /// Bottles moved, in hours.
    Moved(usize),
}

struct Bottle {
    id: i32,
    hour: i64,
    lat: i32,
    lon: i32,
    calm: i32,
}

impl Resources {
    /// Moves every bottle at sea to the last full hour, if it can get the water for it.
    pub async fn work(&self) -> Done {
        let Ok(mut lock) = self.db.acquire().await else {
            return Done::Busy;
        };
        let got: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
            .bind(LOCK)
            .fetch_one(&mut *lock)
            .await
            .unwrap_or(false);
        if !got {
            return Done::Busy;
        }
        let moved = self.move_all().await;
        let _ = sqlx::query("SELECT pg_advisory_unlock($1)")
            .bind(LOCK)
            .execute(&mut *lock)
            .await;
        if moved > 0 {
            *self.sea.lock().unwrap() = None;
        }
        Done::Moved(moved)
    }

    async fn move_all(&self) -> usize {
        let now_hour = self.now().as_second().div_euclid(3600);
        let rows = sqlx::query(
            "SELECT id, hour, lat, lon, calm FROM bottles
             WHERE state = 'sea' AND hour < $1 ORDER BY id",
        )
        .bind(now_hour)
        .fetch_all(&self.db)
        .await;
        let rows = match rows {
            Ok(rows) => rows,
            Err(e) => {
                tracing::error!("drift could not list its bottles: {e}");
                return 0;
            }
        };
        let mut moved = 0;
        for row in rows {
            let mut bottle = Bottle {
                id: row.get("id"),
                hour: row.get("hour"),
                lat: row.get("lat"),
                lon: row.get("lon"),
                calm: row.get("calm"),
            };
            while bottle.hour < now_hour {
                match self.move_hour(&mut bottle).await {
                    Some(true) => moved += 1,
                    Some(false) => {
                        moved += 1;
                        break;
                    }
                    None => break,
                }
            }
        }
        moved
    }

    /// Moves one bottle one hour. Some(true) if it is still at sea, Some(false) if its trip ended,
    /// and None if it has to wait for water or another machine moved it.
    async fn move_hour(&self, bottle: &mut Bottle) -> Option<bool> {
        let land = Land::bundled();
        let is_land = |lat: f64, lon: f64| land.is_land(lat, lon);
        let mut snap = Snapshot::default();
        let out = loop {
            match steps::hourly(&snap, &is_land, bottle.lat, bottle.lon, bottle.hour) {
                Ok(out) => break out,
                Err(need) => {
                    let cell = self
                        .water(need.row, need.col, need.hour, Purpose::Steps)
                        .await
                        .ok()?;
                    snap.0.insert((need.row, need.col), cell);
                }
            }
        };
        let next = bottle.hour + 1;
        let stored = match out {
            Hourly::Moved(m) => self.store_moved(bottle, next, &m).await,
            Hourly::Ended(e) => self.store_ended(bottle, &e).await,
        }?;
        if stored {
            if let Hourly::Moved(m) = out {
                bottle.hour = next;
                bottle.lat = m.lat_u;
                bottle.lon = m.lon_u;
                bottle.calm = if m.calm { bottle.calm + 1 } else { 0 };
                return Some(bottle.calm < STUCK_HOURS as i32);
            }
            return Some(false);
        }
        None
    }

    /// Some(true) when it was stored, Some(false) when another machine got there first.
    async fn store_moved(&self, b: &Bottle, next: i64, m: &steps::Moved) -> Option<bool> {
        let calm = if m.calm { b.calm + 1 } else { 0 };
        let stuck = i64::from(calm) >= STUCK_HOURS;
        let end_place = stuck.then(|| {
            places::describe(f64::from(m.lat_u) / 1e6, f64::from(m.lon_u) / 1e6)
                .unwrap_or_else(|| "in open water".to_string())
        });
        let result = async {
            let mut tx = self.db.begin().await?;
            let changed = sqlx::query(
                "UPDATE bottles SET hour = $2, lat = $3, lon = $4, meters = meters + $5,
                    crest = GREATEST(crest, $6), calm = $7,
                    state = CASE WHEN $8 THEN 'stuck' ELSE state END,
                    ended_at = CASE WHEN $8 THEN to_timestamp($2::bigint * 3600) END,
                    end_place = $9
                 WHERE id = $1 AND hour = $2 - 1 AND state = 'sea'",
            )
            .bind(b.id)
            .bind(next)
            .bind(m.lat_u)
            .bind(m.lon_u)
            .bind(m.meters.round() as i64)
            .bind(m.wave)
            .bind(calm)
            .bind(stuck)
            .bind(end_place)
            .execute(&mut *tx)
            .await?
            .rows_affected();
            if changed == 0 {
                return Ok(false);
            }
            append(&mut tx, b.id, next, m).await?;
            tx.commit().await?;
            Ok::<_, sqlx::Error>(true)
        }
        .await;
        match result {
            Ok(done) => Some(done),
            Err(e) => {
                tracing::error!("drift could not store hour {next} of bottle {}: {e}", b.id);
                None
            }
        }
    }

    async fn store_ended(&self, b: &Bottle, e: &steps::Ended) -> Option<bool> {
        let place = places::describe(f64::from(e.lat_u) / 1e6, f64::from(e.lon_u) / 1e6)
            .unwrap_or_else(|| "on a shore".to_string());
        let changed = sqlx::query(
            "UPDATE bottles SET state = 'ashore', ended_at = to_timestamp($2::bigint),
                end_place = $3, lat = $4, lon = $5, meters = meters + $6
             WHERE id = $1 AND hour = $7 AND state = 'sea'",
        )
        .bind(b.id)
        .bind(e.at)
        .bind(place)
        .bind(e.lat_u)
        .bind(e.lon_u)
        .bind(e.meters.round() as i64)
        .bind(b.hour)
        .execute(&self.db)
        .await;
        match changed {
            Ok(r) => Some(r.rows_affected() == 1),
            Err(err) => {
                tracing::error!("drift could not end bottle {}: {err}", b.id);
                None
            }
        }
    }

    /// Thins the days older than three months, and deletes what is not needed any more.
    pub async fn upkeep(&self) {
        let today = self.now().as_second().div_euclid(86_400);
        let queries = [
            "UPDATE days d SET spacing = 6, first_hour = ((d.first_hour + 5) / 6) * 6,
                lat = ARRAY(SELECT d.lat[i] FROM generate_series(1, cardinality(d.lat)) i
                    WHERE (d.first_hour + i - 1) % 6 = 0 ORDER BY i),
                lon = ARRAY(SELECT d.lon[i] FROM generate_series(1, cardinality(d.lon)) i
                    WHERE (d.first_hour + i - 1) % 6 = 0 ORDER BY i),
                u = ARRAY(SELECT d.u[i] FROM generate_series(1, cardinality(d.u)) i
                    WHERE (d.first_hour + i - 1) % 6 = 0 ORDER BY i),
                v = ARRAY(SELECT d.v[i] FROM generate_series(1, cardinality(d.v)) i
                    WHERE (d.first_hour + i - 1) % 6 = 0 ORDER BY i),
                wave = ARRAY(SELECT d.wave[i] FROM generate_series(1, cardinality(d.wave)) i
                    WHERE (d.first_hour + i - 1) % 6 = 0 ORDER BY i)
             WHERE d.spacing = 1 AND d.day < $1::int
                AND ((d.first_hour + 5) / 6) * 6 <= d.first_hour + cardinality(d.lat) - 1",
            "DELETE FROM cells WHERE fetched_at < to_timestamp($1::bigint) - interval '2 days'",
            "DELETE FROM calls WHERE minute < to_timestamp($1::bigint) - interval '32 days'",
            "DELETE FROM drops WHERE at < to_timestamp($1::bigint) - interval '1 day'",
        ];
        for (i, sql) in queries.into_iter().enumerate() {
            let value = if i == 0 {
                today - THIN_AFTER_DAYS
            } else {
                self.now().as_second()
            };
            let done = sqlx::query(sql).bind(value).execute(&self.db).await;
            if let Err(e) = done {
                tracing::error!("drift upkeep: {e}");
            }
        }
    }

    /// Makes the forecast of a bottle at sea again when it is a day old, if the water for it can be
    /// had now.
    pub async fn forecast(&self, id: i32) {
        let lock = self
            .forecasting
            .lock()
            .unwrap()
            .entry(id)
            .or_default()
            .clone();
        let _one = lock.lock().await;
        let now = self.now().as_second();
        let row = sqlx::query(
            "SELECT b.hour, b.lat, b.lon,
                (SELECT extract(epoch FROM made_at)::bigint FROM forecasts f WHERE f.bottle = b.id)
                    AS made
             FROM bottles b WHERE b.id = $1 AND b.state = 'sea'",
        )
        .bind(id)
        .fetch_optional(&self.db)
        .await;
        let Ok(Some(row)) = row else { return };
        if row
            .get::<Option<i64>, _>("made")
            .is_some_and(|m| now - m < 86_400)
        {
            return;
        }
        let (hour, lat, lon): (i64, i32, i32) = (row.get("hour"), row.get("lat"), row.get("lon"));
        let land = Land::bundled();
        let is_land = |la: f64, lo: f64| land.is_land(la, lo);
        let mut snap = Snapshot::default();
        let trip = loop {
            match steps::trip(&snap, &is_land, lat, lon, hour, FORECAST_HOURS) {
                Ok(trip) => break trip,
                Err(need) => match self
                    .water(need.row, need.col, need.hour, Purpose::Forecast)
                    .await
                {
                    Ok(cell) => {
                        snap.0.insert((need.row, need.col), cell);
                    }
                    Err(_) => return,
                },
            }
        };
        let lats: Vec<i32> = trip.track.iter().map(|p| p.0).collect();
        let lons: Vec<i32> = trip.track.iter().map(|p| p.1).collect();
        let saved = sqlx::query(
            "INSERT INTO forecasts (bottle, made_at, first_hour, formula, ashore, lat, lon)
             VALUES ($1, to_timestamp($2::bigint), $3, $4, $5, $6, $7)
             ON CONFLICT (bottle) DO UPDATE SET made_at = EXCLUDED.made_at,
                first_hour = EXCLUDED.first_hour, formula = EXCLUDED.formula,
                ashore = EXCLUDED.ashore, lat = EXCLUDED.lat, lon = EXCLUDED.lon",
        )
        .bind(id)
        .bind(now)
        .bind(hour)
        .bind(FORMULA as i16)
        .bind(trip.ended.is_some())
        .bind(&lats)
        .bind(&lons)
        .execute(&self.db)
        .await;
        if let Err(e) = saved {
            tracing::error!("drift could not keep a forecast: {e}");
        }
    }
}

/// Adds the entry of `hour` to the end of the bottle's days.
async fn append(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    id: i32,
    hour: i64,
    m: &steps::Moved,
) -> Result<(), sqlx::Error> {
    let day = (hour / 24) as i32;
    let value = |x: Option<i32>| x.map_or(i16::MIN, |x| x as i16);
    let added = sqlx::query(
        "UPDATE days SET lat = lat || $3, lon = lon || $4, u = u || $5::smallint,
            v = v || $6::smallint, wave = wave || $7::smallint
         WHERE bottle = $1 AND day = $2 AND spacing = 1 AND first_hour + cardinality(lat) = $8",
    )
    .bind(id)
    .bind(day)
    .bind(m.lat_u)
    .bind(m.lon_u)
    .bind(value(m.u))
    .bind(value(m.v))
    .bind(value(m.wave))
    .bind(hour)
    .execute(&mut **tx)
    .await?
    .rows_affected();
    if added == 1 {
        return Ok(());
    }
    // the first entry of a day
    sqlx::query(
        "INSERT INTO days (bottle, day, first_hour, spacing, formula, lat, lon, u, v, wave)
         VALUES ($1, $2, $8, 1, $9, ARRAY[$3], ARRAY[$4], ARRAY[$5::smallint],
            ARRAY[$6::smallint], ARRAY[$7::smallint])",
    )
    .bind(id)
    .bind(day)
    .bind(m.lat_u)
    .bind(m.lon_u)
    .bind(value(m.u))
    .bind(value(m.v))
    .bind(value(m.wave))
    .bind(hour)
    .bind(FORMULA as i16)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Runs the hour's work once a minute, and the upkeep once an hour.
pub fn run(state: State) {
    common::trace::spawn(async move {
        let mut tick = 0u64;
        loop {
            let done = state.work().await;
            if done != Done::Busy && tick.is_multiple_of(60) {
                state.upkeep().await;
            }
            tick += 1;
            tokio::time::sleep(EVERY).await;
        }
    });
}
