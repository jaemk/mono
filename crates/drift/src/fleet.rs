//! The fleet of 100 bottles that `bin/drift-fleet.mjs` worked out from January 1, 2022 on
//! (DRIFT-10). On the first start their trips go into the database, and the hour's work takes them
//! from there.

use crate::{land::Cursor, places, Resources};
use serde::Deserialize;
use sqlx::{QueryBuilder, Row};
use std::path::Path;

/// Held while the fleet is imported, so that two machines starting together do it once.
const LOCK: i64 = 7_262_004;
/// Rows of `days` that one statement puts in. The fleet has up to 180,000 of them, and a machine
/// can be 70 ms from the database.
const ROWS: usize = 2_000;

#[derive(Deserialize)]
struct File {
    formula: i16,
    bottles: Vec<Entry>,
}

/// A bottle of the fleet. Its track is `count` points in `tracks.bin`, as zigzag varint steps in
/// 1e-6 degrees from the one before (the first from 0, 0): one every 6 hours from `first_hour`
/// until `hourly_from`, and then one every hour, up to its last `hour`.
#[derive(Deserialize)]
struct Entry {
    id: i32,
    name: String,
    glass: String,
    dropped_at: i64,
    state: String,
    ended_at: Option<i64>,
    hour: i64,
    lat: i32,
    lon: i32,
    meters: i64,
    crest: Option<i32>,
    calm: i32,
    first_hour: i64,
    hourly_from: i64,
    count: usize,
}

struct Day {
    day: i32,
    first_hour: i64,
    spacing: i16,
    lat: Vec<i32>,
    lon: Vec<i32>,
}

/// The entries of the track grouped into the rows of `days`.
fn days_of(e: &Entry, points: &[(i32, i32)]) -> Vec<Day> {
    let six = ((e.hourly_from - e.first_hour) / 6).max(0) as usize;
    let mut days: Vec<Day> = Vec::new();
    for (i, p) in points.iter().enumerate() {
        let (hour, spacing) = if i < six {
            (e.first_hour + 6 * i as i64, 6)
        } else {
            (e.first_hour.max(e.hourly_from) + (i - six) as i64, 1)
        };
        let day = (hour / 24) as i32;
        match days.last_mut() {
            Some(d) if d.day == day => {
                d.lat.push(p.0);
                d.lon.push(p.1);
            }
            _ => days.push(Day {
                day,
                first_hour: hour,
                spacing,
                lat: vec![p.0],
                lon: vec![p.1],
            }),
        }
    }
    days
}

fn points_of(cursor: &mut Cursor, count: usize) -> Result<Vec<(i32, i32)>, String> {
    let (mut lat, mut lon) = (0i64, 0i64);
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        lat += cursor.signed()?;
        lon += cursor.signed()?;
        out.push((lat as i32, lon as i32));
    }
    Ok(out)
}

impl Resources {
    /// Puts the fleet in the database if it is not there. Returns how many bottles it added.
    pub async fn import_fleet(&self) -> Result<usize, String> {
        let dir = Path::new(&self.config.fleet_dir);
        let Ok(text) = std::fs::read_to_string(dir.join("fleet.json")) else {
            return Ok(0);
        };
        let file: File = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        let bytes = std::fs::read(dir.join("tracks.bin")).map_err(|e| e.to_string())?;
        let mut tx = self.db.begin().await.map_err(|e| e.to_string())?;
        sqlx::query("SELECT pg_advisory_xact_lock($1)")
            .bind(LOCK)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        let have: i64 = sqlx::query("SELECT count(*) AS n FROM bottles WHERE fleet")
            .fetch_one(&mut *tx)
            .await
            .map_err(|e| e.to_string())?
            .get("n");
        if have > 0 {
            return Ok(0);
        }
        let mut cursor = Cursor::new(&bytes);
        for e in &file.bottles {
            let points = points_of(&mut cursor, e.count)?;
            let Some(first) = points.first() else {
                continue;
            };
            let place = e
                .ended_at
                .and_then(|_| places::describe(f64::from(e.lat) / 1e6, f64::from(e.lon) / 1e6));
            sqlx::query(
                "INSERT INTO bottles (id, name, glass, dropped_at, dropped_lat, dropped_lon, state,
                    ended_at, end_place, hour, lat, lon, meters, crest, calm, fleet)
                 VALUES ($1, $2, $3, to_timestamp($4::bigint), $5, $6, $7,
                    to_timestamp($8::bigint), $9, $10, $11, $12, $13, $14, $15, true)",
            )
            .bind(e.id)
            .bind(&e.name)
            .bind(&e.glass)
            .bind(e.dropped_at)
            .bind(first.0)
            .bind(first.1)
            .bind(&e.state)
            .bind(e.ended_at)
            .bind(place)
            .bind(e.hour)
            .bind(e.lat)
            .bind(e.lon)
            .bind(e.meters)
            .bind(e.crest)
            .bind(e.calm)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
            for days in days_of(e, &points).chunks(ROWS) {
                let mut insert = QueryBuilder::new(
                    "INSERT INTO days (bottle, day, first_hour, spacing, formula, lat, lon, u, v, wave) ",
                );
                insert.push_values(days, |mut row, d| {
                    let none = vec![i16::MIN; d.lat.len()];
                    row.push_bind(e.id)
                        .push_bind(d.day)
                        .push_bind(d.first_hour)
                        .push_bind(d.spacing)
                        .push_bind(file.formula)
                        .push_bind(d.lat.clone())
                        .push_bind(d.lon.clone())
                        .push_bind(none.clone())
                        .push_bind(none.clone())
                        .push_bind(none);
                });
                insert
                    .build()
                    .execute(&mut *tx)
                    .await
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().await.map_err(|e| e.to_string())?;
        Ok(file.bottles.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn entry(first_hour: i64, hourly_from: i64, count: usize) -> Entry {
        Entry {
            id: 1,
            name: String::new(),
            glass: "green".into(),
            dropped_at: 0,
            state: "sea".into(),
            ended_at: None,
            hour: 0,
            lat: 0,
            lon: 0,
            meters: 0,
            crest: None,
            calm: 0,
            first_hour,
            hourly_from,
            count,
        }
    }

    #[test]
    fn a_track_is_six_hourly_until_the_last_day_and_hourly_after() {
        // 2 days at 4 entries a day, then 3 hours
        let e = entry(48, 96, 11);
        let points: Vec<(i32, i32)> = (0..11).map(|i| (i, -i)).collect();
        let days = days_of(&e, &points);
        let shape: Vec<(i32, i64, i16, usize)> = days
            .iter()
            .map(|d| (d.day, d.first_hour, d.spacing, d.lat.len()))
            .collect();
        assert_eq!(shape, [(2, 48, 6, 4), (3, 72, 6, 4), (4, 96, 1, 3)]);
    }

    #[test]
    fn the_fleet_of_the_repository_is_100_whole_trips() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("fleet");
        let text = std::fs::read_to_string(dir.join("fleet.json")).unwrap();
        let file: File = serde_json::from_str(&text).unwrap();
        let bytes = std::fs::read(dir.join("tracks.bin")).unwrap();
        assert_eq!(i32::from(file.formula), crate::steps::FORMULA);
        let ids: Vec<i32> = file.bottles.iter().map(|e| e.id).collect();
        assert_eq!(ids, (1..=100).collect::<Vec<i32>>());
        let names: HashSet<&str> = file.bottles.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names.len(), 100, "no name is there twice");

        // midnight of January 1, 2022, UTC
        let start = 1_640_995_200;
        let last = file.bottles.iter().map(|e| e.hour).max().unwrap();
        let mut cursor = Cursor::new(&bytes);
        for e in &file.bottles {
            let points = points_of(&mut cursor, e.count).unwrap();
            let what = format!("{} {}", e.id, e.name);
            assert!(crate::drops::is_name(&e.name), "{what}");
            assert!(crate::drops::GLASS.contains(&e.glass.as_str()), "{what}");
            assert_eq!(
                (e.dropped_at, e.first_hour),
                (start, start / 3600),
                "{what}"
            );

            // the days follow each other up to the hour of the bottle
            let days = days_of(e, &points);
            assert!(days.windows(2).all(|d| d[1].day == d[0].day + 1), "{what}");
            let end = days.last().unwrap();
            let end_hour = end.first_hour + i64::from(end.spacing) * (end.lat.len() as i64 - 1);
            assert_eq!(end_hour, e.hour, "{what}");

            // no water is faster than 4 m/s for 6 hours, and the trip is as long as is written
            let km = |a: &(i32, i32), b: &(i32, i32)| {
                let deg = |v: i32| f64::from(v) / 1e6;
                crate::geo::distance_km(deg(a.0), deg(a.1), deg(b.0), deg(b.1))
            };
            let legs: Vec<f64> = points.windows(2).map(|p| km(&p[0], &p[1])).collect();
            assert!(legs.iter().all(|km| *km < 87.0), "{what}");
            // one that washed ashore did so within the 6 hours after its last point
            let rest = km(points.last().unwrap(), &(e.lat, e.lon));
            assert!(
                rest < if e.state == "sea" { 0.001 } else { 87.0 },
                "{what}: {rest} km"
            );
            let path = legs.iter().sum::<f64>() + rest;
            let whole = e.meters as f64 / 1000.0;
            assert!(
                path <= whole * 1.01 && path > whole * 0.7,
                "{what}: {path} of {whole} km"
            );

            match e.state.as_str() {
                "sea" => assert_eq!((e.ended_at, e.hour), (None, last), "{what}"),
                "ashore" => {
                    let ended = e.ended_at.expect("the time it ended");
                    assert!(
                        (e.hour * 3600..=(e.hour + 6) * 3600).contains(&ended),
                        "{what}"
                    );
                    let (lat, lon) = (f64::from(e.lat) / 1e6, f64::from(e.lon) / 1e6);
                    let land = crate::land::Land::bundled();
                    assert!(land.within(lat, lon, 5.0), "{what} is on a coast");
                }
                other => panic!("{what} is {other}"),
            }
        }
        assert!(cursor.varint().is_err(), "nothing is left over");
    }
}
