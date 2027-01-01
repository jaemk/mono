//! Dropping a bottle and previewing a drop (DRIFT-6, DRIFT-7).

use crate::{
    cells::{Snapshot, Unavailable},
    geo::{half, micro, norm_lon, rad, KM_PER_DEGREE},
    land::Land,
    limits::Purpose,
    steps,
    views::{problem as bad, Problem},
    water::{current_at, Need, Now},
    Resources,
};
use axum::http::StatusCode;
use ring::digest;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::PgExecutor;
use std::sync::OnceLock;

/// Bottles that a visitor may drop in a day, bottles at sea in all, and previews in an hour.
pub const DROPS_A_DAY: i64 = 3;
pub const AT_SEA: i64 = 400;
pub const PREVIEWS_AN_HOUR: i64 = 30;
/// A bottle is dropped at least this far from land, in km.
pub const OFFSHORE_KM: f64 = 3.0;
/// How far the nearest place that works is looked for, in km.
const SEARCH_KM: f64 = 300.0;
/// Places that are given a look at their water when one is suggested.
const CHECKS: usize = 4;

/// The colors of glass.
pub const GLASS: [&str; 4] = ["green", "amber", "blue", "clear"];

/// The words of the names, which the page picks from.
#[derive(Deserialize, Serialize)]
pub struct Words {
    first: Vec<String>,
    second: Vec<String>,
}

pub fn words() -> &'static Words {
    static WORDS: OnceLock<Words> = OnceLock::new();
    WORDS.get_or_init(|| {
        serde_json::from_str(include_str!("../data/words.json")).expect("data/words.json")
    })
}

/// Whether the name is a word of the first list, a space, and one of the second.
pub(crate) fn is_name(name: &str) -> bool {
    let has = |list: &[String], word: &str| list.iter().any(|w| w == word);
    name.split_once(' ')
        .is_some_and(|(a, b)| has(&words().first, a) && has(&words().second, b))
}

/// Degrees with 4 decimals, which is about 10 m.
fn four(x: f64) -> f64 {
    half(x * 1e4) / 1e4
}

pub fn parse_place(lat: Option<f64>, lon: Option<f64>) -> Result<(f64, f64), Problem> {
    match (lat, lon) {
        (Some(lat), Some(lon))
            if lat.is_finite() && lon.is_finite() && lat.abs() <= 90.0 && lon.abs() <= 180.0 =>
        {
            Ok((four(lat), norm_lon(four(lon))))
        }
        _ => Err(bad(
            StatusCode::BAD_REQUEST,
            "That is not a place on the map.",
        )),
    }
}

/// Held while a bottle is dropped.
const LOCK: i64 = 7_262_003;

/// What a visitor sends to drop a bottle.
#[derive(Deserialize)]
pub struct New {
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub glass: String,
    pub name: String,
}

fn wrong(e: sqlx::Error) -> Problem {
    tracing::error!("drift could not look at or drop a bottle: {e}");
    bad(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Something went wrong. Try again in a moment.",
    )
}

impl Resources {
    /// Who a visitor is, for the limits: a hash of the address (of its /64 for IPv6) and a salt that
    /// only the database knows. What is kept under it is deleted after a day.
    async fn visitor(&self, ip: &str) -> Result<Vec<u8>, Problem> {
        let salt: String = sqlx::query_scalar("SELECT value FROM salt")
            .fetch_one(&self.db)
            .await
            .map_err(wrong)?;
        let mut context = digest::Context::new(&digest::SHA256);
        context.update(salt.as_bytes());
        context.update(common::auth::limit_key(ip).as_bytes());
        Ok(context.finish().as_ref().to_vec())
    }

    async fn count(
        &self,
        db: impl PgExecutor<'_>,
        visitor: &[u8],
        kind: &str,
        secs: i64,
    ) -> Result<i64, Problem> {
        sqlx::query_scalar(
            "SELECT count(*) FROM drops WHERE visitor = $1 AND kind = $2
                AND at > to_timestamp($3::bigint)",
        )
        .bind(visitor)
        .bind(kind)
        .bind(self.now().as_second() - secs)
        .fetch_one(db)
        .await
        .map_err(wrong)
    }

    async fn record(
        &self,
        db: impl PgExecutor<'_>,
        visitor: &[u8],
        kind: &str,
    ) -> Result<(), Problem> {
        sqlx::query(
            "INSERT INTO drops (visitor, kind, at) VALUES ($1, $2, to_timestamp($3::bigint))",
        )
        .bind(visitor)
        .bind(kind)
        .bind(self.now().as_second())
        .execute(db)
        .await
        .map_err(wrong)?;
        Ok(())
    }

    /// The current at a place now: Ok(None) where there is none, Err where the water cannot be had.
    async fn current_here(&self, lat: f64, lon: f64) -> Result<Option<Now>, Unavailable> {
        let hour = self.now().as_second().div_euclid(3600);
        let mut snap = Snapshot::default();
        loop {
            match current_at(&snap, lat, lon, hour, 0) {
                Ok(now) => return Ok(now),
                Err(Need { row, col, hour }) => {
                    let cell = self.water(row, col, hour, Purpose::Forecast).await?;
                    snap.0.insert((row, col), cell);
                }
            }
        }
    }

    /// A place near (lat, lon) in the water, away from land, with a current if `ask` allows to look.
    /// None if there is none within 300 km.
    async fn nearest_working(&self, lat: f64, lon: f64, ask: bool) -> Option<(f64, f64)> {
        let land = Land::bundled();
        let mut radii: Vec<f64> = (1..=20).map(f64::from).collect();
        radii.extend((1..=56).map(|i| 20.0 + f64::from(i) * 5.0));
        let mut checked = 0;
        for km in radii.into_iter().filter(|km| *km <= SEARCH_KM) {
            for k in 0..16 {
                let a = rad(f64::from(k) * 22.5);
                let la = four(lat + km * a.cos() / KM_PER_DEGREE);
                if la.abs() > 89.0 {
                    continue;
                }
                let lo = norm_lon(four(lon + km * a.sin() / (KM_PER_DEGREE * rad(la).cos())));
                if land.is_land(la, lo) || land.within(la, lo, OFFSHORE_KM) {
                    continue;
                }
                if !ask {
                    return Some((la, lo));
                }
                match self.current_here(la, lo).await {
                    Ok(Some(_)) | Err(_) => return Some((la, lo)),
                    Ok(None) => {
                        checked += 1;
                        if checked >= CHECKS {
                            return None;
                        }
                    }
                }
            }
        }
        None
    }

    /// Whether a bottle may be put at the place, and the current there if it can be had. Err has a
    /// sentence for the visitor. A visitor who looked at 30 places in the hour gets no more water:
    /// only the land is checked then.
    async fn fit(&self, lat: f64, lon: f64, visitor: &[u8]) -> Result<Option<Now>, Problem> {
        let looked = self.count(&self.db, visitor, "preview", 3600).await?;
        let ask = looked < PREVIEWS_AN_HOUR;
        if ask {
            self.record(&self.db, visitor, "preview").await?;
        }
        let land = Land::bundled();
        let why = if land.is_land(lat, lon) {
            "That place is on land."
        } else if land.within(lat, lon, OFFSHORE_KM) {
            "That place is less than 3 km from land."
        } else if !ask {
            return Ok(None);
        } else {
            match self.current_here(lat, lon).await {
                Ok(None) => "There is no current there.",
                Ok(now) => return Ok(now),
                Err(_) => return Ok(None),
            }
        };
        let near = self.nearest_working(lat, lon, ask).await;
        let then = if near.is_some() {
            "The nearest place that works is marked."
        } else {
            "There is no place that works nearby."
        };
        Err(Problem {
            status: StatusCode::UNPROCESSABLE_ENTITY,
            message: format!("{why} {then}"),
            suggest: near,
        })
    }

    pub async fn preview(&self, lat: f64, lon: f64, ip: &str) -> Result<Value, Problem> {
        let visitor = self.visitor(ip).await?;
        let now = self.fit(lat, lon, &visitor).await?;
        let current = now.map(|n| json!({"u": n.u / 1000.0, "v": n.v / 1000.0}));
        Ok(json!({"lat": lat, "lon": lon, "current": current}))
    }

    /// Puts a new bottle in the sea. Returns its id.
    pub async fn drop_bottle(&self, new: &New, ip: &str) -> Result<Value, Problem> {
        let (lat, lon) = parse_place(new.lat, new.lon)?;
        if !GLASS.contains(&new.glass.as_str()) || !is_name(&new.name) {
            return Err(bad(
                StatusCode::BAD_REQUEST,
                "Choose a glass and a name from the lists.",
            ));
        }
        let visitor = self.visitor(ip).await?;
        // looked at before the place, which can cost a call, and again when nobody else drops one
        self.may_drop(&self.db, &visitor).await?;
        self.fit(lat, lon, &visitor).await?;
        let now = self.now().as_second();
        let hour = now.div_euclid(3600);
        let (lat_u, lon_u) = (micro(lat), micro(lon));
        let mut tx = self.db.begin().await.map_err(wrong)?;
        // one at a time, so that two drops cannot pass a limit together
        sqlx::query("SELECT pg_advisory_xact_lock($1)")
            .bind(LOCK)
            .execute(&mut *tx)
            .await
            .map_err(wrong)?;
        self.may_drop(&mut *tx, &visitor).await?;
        let at_sea: i64 = sqlx::query_scalar("SELECT count(*) FROM bottles WHERE state = 'sea'")
            .fetch_one(&mut *tx)
            .await
            .map_err(wrong)?;
        if at_sea >= AT_SEA {
            return Err(bad(
                StatusCode::SERVICE_UNAVAILABLE,
                "The sea is full of bottles for now. Try again later.",
            ));
        }
        let id: i32 = sqlx::query_scalar(
            "INSERT INTO bottles (name, glass, dropped_at, dropped_lat, dropped_lon, hour, lat, lon)
             VALUES ($1, $2, to_timestamp($3::bigint), $4, $5, $6, $4, $5) RETURNING id",
        )
        .bind(&new.name)
        .bind(&new.glass)
        .bind(now)
        .bind(lat_u)
        .bind(lon_u)
        .bind(hour)
        .fetch_one(&mut *tx)
        .await
        .map_err(wrong)?;
        sqlx::query(
            "INSERT INTO days (bottle, day, first_hour, spacing, formula, lat, lon, u, v, wave)
             VALUES ($1, $2, $3, 1, $4, ARRAY[$5], ARRAY[$6], ARRAY[$7::smallint],
                ARRAY[$7::smallint], ARRAY[$7::smallint])",
        )
        .bind(id)
        .bind((hour / 24) as i32)
        .bind(hour)
        .bind(steps::FORMULA as i16)
        .bind(lat_u)
        .bind(lon_u)
        .bind(i16::MIN)
        .execute(&mut *tx)
        .await
        .map_err(wrong)?;
        self.record(&mut *tx, &visitor, "drop").await?;
        tx.commit().await.map_err(wrong)?;
        *self.sea.lock().unwrap() = None;
        Ok(json!({"id": id}))
    }

    async fn may_drop(&self, db: impl PgExecutor<'_>, visitor: &[u8]) -> Result<(), Problem> {
        if self.count(db, visitor, "drop", 86_400).await? >= DROPS_A_DAY {
            return Err(bad(
                StatusCode::TOO_MANY_REQUESTS,
                "You can drop 3 bottles a day. Come back tomorrow for more.",
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_two_words_of_the_lists() {
        assert!(is_name("Patient Lantern"));
        for name in [
            "",
            "Patient",
            "Lantern Patient",
            "Patient  Lantern",
            "patient lantern",
            "Patient Lantern ",
            "Patient Robert",
        ] {
            assert!(!is_name(name), "{name:?}");
        }
        assert_eq!((words().first.len(), words().second.len()), (64, 64));
    }
}
