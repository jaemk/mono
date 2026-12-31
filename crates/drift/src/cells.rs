//! The water of the cells (DRIFT-3): `Resources::water` looks in memory, then in the database, and
//! only then asks the API, if the limits and the pause allow.

use crate::{
    limits::{Denied, Purpose},
    marine::{self, Failure},
    water::{CellData, Field, Look},
    Resources,
};
use sqlx::Row;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::sync::Semaphore;

/// Requests to the API at the same time, on each machine.
const AT_ONCE: usize = 2;
/// After an answer that is not as it should be, the cell is not asked for again for this long.
const RETRY_SECS: i64 = 3600;
/// What was asked for is used for a day, and then asked for again: the forecast of its later hours
/// is new by then.
const USED_SECS: i64 = 86_400;

/// The row and column of a cell.
type Key = (i32, i32);
type Flight = Arc<tokio::sync::Mutex<()>>;

pub struct Store {
    /// The cells and when they were asked for, as seconds.
    memory: Mutex<HashMap<Key, (i64, Arc<CellData>)>>,
    /// Held while a cell is asked for.
    flights: Mutex<HashMap<Key, Flight>>,
    /// Cells that failed, and until when they are not asked for.
    later: Mutex<HashMap<Key, i64>>,
    api: Semaphore,
}

impl Default for Store {
    fn default() -> Self {
        Self {
            memory: Mutex::default(),
            flights: Mutex::default(),
            later: Mutex::default(),
            api: Semaphore::new(AT_ONCE),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unavailable {
    /// The limits or a pause do not allow a call now.
    Limited,
    /// The API did not give it, or nothing is asked of it.
    Missing,
}

/// A cell has what a step needs at `hour` when it has that hour and the next.
fn covers(cell: &CellData, hour: i64) -> bool {
    cell.first <= hour && hour + 1 < cell.end()
}

/// Cells that were loaded, as a field.
#[derive(Default)]
pub struct Snapshot(pub HashMap<(i32, i32), Arc<CellData>>);

impl Field for Snapshot {
    fn look(&self, row: i32, col: i32, hour: i64) -> Look {
        match self.0.get(&(row, col)) {
            Some(cell) if covers(cell, hour) => cell.look(hour),
            _ => Look::Unknown,
        }
    }
}

impl Resources {
    /// The cell with the hour in it, and the next.
    pub async fn water(
        &self,
        row: i32,
        col: i32,
        hour: i64,
        purpose: Purpose,
    ) -> Result<Arc<CellData>, Unavailable> {
        let key = (row, col);
        if let Some(cell) = self.in_memory(key, hour) {
            return Ok(cell);
        }
        let flight = {
            let mut flights = self.store.flights.lock().unwrap();
            // those that nobody holds any more
            flights.retain(|_, f| Arc::strong_count(f) > 1);
            flights.entry(key).or_default().clone()
        };
        let _one_at_a_time = flight.lock().await;
        if let Some(cell) = self.in_memory(key, hour) {
            return Ok(cell);
        }
        if let Some((at, cell)) = self.read_db(key, hour).await {
            return Ok(self.remember(at, cell));
        }
        let now = self.now().as_second();
        if self.config.marine_url.is_empty()
            || self
                .store
                .later
                .lock()
                .unwrap()
                .get(&key)
                .is_some_and(|t| *t > now)
        {
            return Err(Unavailable::Missing);
        }
        let _slot = self
            .store
            .api
            .acquire()
            .await
            .map_err(|_| Unavailable::Missing)?;
        match self.take_call(purpose).await {
            Ok(()) => {}
            Err(Denied::Paused(_) | Denied::Limit) => return Err(Unavailable::Limited),
        }
        let days = marine::window(now, hour);
        match self.marine(row, col, days).await {
            Ok(fetched) => {
                self.end_pause_streak().await;
                let cell = CellData {
                    row,
                    col,
                    first: fetched.first,
                    u: fetched.u,
                    v: fetched.v,
                    wave: fetched.wave,
                };
                self.save(&cell).await;
                if covers(&cell, hour) {
                    Ok(self.remember(now, cell))
                } else {
                    self.not_before(key, now);
                    Err(Unavailable::Missing)
                }
            }
            Err(Failure::TooMany) => {
                let until = self.start_pause().await;
                tracing::warn!("drift: open-meteo answered 429, paused until {until}");
                Err(Unavailable::Limited)
            }
            Err(Failure::Bad(why)) => {
                tracing::warn!("drift: cell {row},{col}: {why}");
                self.not_before(key, now);
                Err(Unavailable::Missing)
            }
        }
    }

    /// The cell is not asked for again for an hour.
    fn not_before(&self, key: Key, now: i64) {
        let mut later = self.store.later.lock().unwrap();
        later.retain(|_, t| *t > now);
        later.insert(key, now + RETRY_SECS);
    }

    fn in_memory(&self, key: Key, hour: i64) -> Option<Arc<CellData>> {
        let (at, cell) = self.store.memory.lock().unwrap().get(&key)?.clone();
        (self.now().as_second() - at < USED_SECS && covers(&cell, hour)).then_some(cell)
    }

    /// Keeps a cell that was asked for at `at` in memory, and lets go of those older than a day.
    fn remember(&self, at: i64, cell: CellData) -> Arc<CellData> {
        let cell = Arc::new(cell);
        let now = self.now().as_second();
        let mut memory = self.store.memory.lock().unwrap();
        memory.retain(|_, (at, _)| now - *at < USED_SECS);
        memory.insert((cell.row, cell.col), (at, cell.clone()));
        cell
    }

    async fn read_db(&self, key: Key, hour: i64) -> Option<(i64, CellData)> {
        let row = sqlx::query(
            "SELECT extract(epoch FROM fetched_at)::bigint AS at, first_hour, u, v, wave FROM cells
             WHERE row = $1 AND col = $2 AND fetched_at > to_timestamp($3::bigint)",
        )
        .bind(key.0)
        .bind(key.1)
        .bind(self.now().as_second() - USED_SECS)
        .fetch_optional(&self.db)
        .await
        .map_err(|e| tracing::error!("drift could not read a cell: {e}"))
        .ok()??;
        let cell = CellData {
            row: key.0,
            col: key.1,
            first: row.get("first_hour"),
            u: row.get("u"),
            v: row.get("v"),
            wave: row.get("wave"),
        };
        covers(&cell, hour).then(|| (row.get("at"), cell))
    }

    async fn save(&self, cell: &CellData) {
        let saved = sqlx::query(
            "INSERT INTO cells (row, col, fetched_at, first_hour, u, v, wave)
             VALUES ($1, $2, to_timestamp($3::bigint), $4, $5, $6, $7)
             ON CONFLICT (row, col) DO UPDATE SET fetched_at = EXCLUDED.fetched_at,
                first_hour = EXCLUDED.first_hour, u = EXCLUDED.u, v = EXCLUDED.v,
                wave = EXCLUDED.wave",
        )
        .bind(cell.row)
        .bind(cell.col)
        .bind(self.now().as_second())
        .bind(cell.first)
        .bind(&cell.u)
        .bind(&cell.v)
        .bind(&cell.wave)
        .execute(&self.db)
        .await;
        if let Err(e) = saved {
            tracing::error!("drift could not keep a cell: {e}");
        }
    }
}
