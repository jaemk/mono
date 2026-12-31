//! The steps of a bottle in the currents (DRIFT-4). Pure: no clock and no network. The same as
//! `bin/drift-steps.mjs`, and `tests/steps.json` is read by both.

use crate::{
    geo::{deg, half, micro, norm_lon, rad, wrap, wrap_micro, RADIUS_KM},
    water::{current_at, Field, Need},
};

/// Stored with each hour, so that what an earlier hour came to is never worked out again with
/// another formula.
pub const FORMULA: i32 = 1;
/// Seconds.
pub const STEP: i64 = 600;
pub const STEPS_PER_HOUR: i64 = 6;
/// The bottle is looked for on land every so many meters along a step.
pub const PIECE_M: f64 = 200.0;
/// Hours without a current, in a row, after which a bottle is stuck.
pub const STUCK_HOURS: i64 = 168;

/// Where land is: latitude, longitude in degrees.
pub type Land<'a> = &'a dyn Fn(f64, f64) -> bool;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StepOut {
    pub lat: f64,
    pub lon: f64,
    pub meters: f64,
    pub calm: bool,
    /// Seconds into the step at which it ran ashore.
    pub landed: Option<i64>,
}

/// One step of `STEP` seconds from (lat, lon), `rem` seconds after `hour`.
pub fn step(
    field: &dyn Field,
    land: Land,
    lat: f64,
    lon: f64,
    hour: i64,
    rem: i64,
) -> Result<StepOut, Need> {
    let Some(now) = current_at(field, lat, lon, hour, rem)? else {
        return Ok(StepOut {
            lat,
            lon,
            meters: 0.0,
            calm: true,
            landed: None,
        });
    };
    let east = (now.u / 1000.0) * STEP as f64;
    let north = (now.v / 1000.0) * STEP as f64;
    let d = (east * east + north * north).sqrt();
    if d == 0.0 {
        return Ok(StepOut {
            lat,
            lon,
            meters: 0.0,
            calm: false,
            landed: None,
        });
    }
    let theta = east.atan2(north);
    let delta = d / (RADIUS_KM * 1000.0);
    let phi = rad(lat);
    let lat2 = (phi.sin() * delta.cos() + phi.cos() * delta.sin() * theta.cos()).asin();
    let lon2 = rad(lon)
        + (theta.sin() * delta.sin() * phi.cos()).atan2(delta.cos() - phi.sin() * lat2.sin());
    let to_lat = deg(lat2);
    let to_lon = norm_lon(deg(lon2));
    let pieces = (d / PIECE_M).ceil() as i64;
    let dlon = wrap(to_lon - lon);
    let point = |i: i64| {
        if i == pieces {
            (to_lat, to_lon)
        } else {
            let f = i as f64 / pieces as f64;
            (lat + (to_lat - lat) * f, norm_lon(lon + dlon * f))
        }
    };
    for i in 1..=pieces {
        let (plat, plon) = point(i);
        if land(plat, plon) {
            let (qlat, qlon) = if i == 1 { (lat, lon) } else { point(i - 1) };
            return Ok(StepOut {
                lat: qlat,
                lon: qlon,
                meters: (d * (i - 1) as f64) / pieces as f64,
                calm: false,
                landed: Some((STEP * (i - 1)) / pieces),
            });
        }
    }
    Ok(StepOut {
        lat: to_lat,
        lon: to_lon,
        meters: d,
        calm: false,
        landed: None,
    })
}

/// A bottle that was moved to the full hour.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Moved {
    pub lat_u: i32,
    pub lon_u: i32,
    pub meters: f64,
    /// No current for any of the steps.
    pub calm: bool,
    /// The current there at the full hour, in whole mm/s, and the waves in cm.
    pub u: Option<i32>,
    pub v: Option<i32>,
    pub wave: Option<i32>,
}

/// A bottle that ran ashore.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Ended {
    pub lat_u: i32,
    pub lon_u: i32,
    /// Seconds since 1970.
    pub at: i64,
    pub meters: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Hourly {
    Moved(Moved),
    Ended(Ended),
}

/// The hour `hour` to `hour + 1` for a bottle at (lat_u, lon_u), in whole 1e-6 degrees.
pub fn hourly(
    field: &dyn Field,
    land: Land,
    lat_u: i32,
    lon_u: i32,
    hour: i64,
) -> Result<Hourly, Need> {
    let (mut lat, mut lon) = (f64::from(lat_u) / 1e6, f64::from(lon_u) / 1e6);
    let mut meters = 0.0;
    let mut calm = true;
    for k in 0..STEPS_PER_HOUR {
        let s = step(field, land, lat, lon, hour, k * STEP)?;
        meters += s.meters;
        if let Some(at) = s.landed {
            return Ok(Hourly::Ended(Ended {
                lat_u: micro(s.lat),
                lon_u: wrap_micro(micro(s.lon)),
                at: hour * 3600 + k * STEP + at,
                meters,
            }));
        }
        calm = calm && s.calm;
        (lat, lon) = (s.lat, s.lon);
    }
    let (to_lat, to_lon) = (micro(lat), wrap_micro(micro(lon)));
    let there = current_at(
        field,
        f64::from(to_lat) / 1e6,
        f64::from(to_lon) / 1e6,
        hour + 1,
        0,
    )?;
    Ok(Hourly::Moved(Moved {
        lat_u: to_lat,
        lon_u: to_lon,
        meters,
        calm,
        u: there.map(|n| half(n.u) as i32),
        v: there.map(|n| half(n.v) as i32),
        wave: there.and_then(|n| n.wave),
    }))
}

/// A trip of up to `hours` hours.
#[derive(Debug, Clone, PartialEq)]
pub struct Trip {
    pub track: Vec<(i32, i32)>,
    pub meters: i64,
    pub ended: Option<Ended>,
    pub last: Option<Moved>,
}

pub fn trip(
    field: &dyn Field,
    land: Land,
    mut lat_u: i32,
    mut lon_u: i32,
    hour: i64,
    hours: i64,
) -> Result<Trip, Need> {
    let mut track = vec![(lat_u, lon_u)];
    let mut meters = 0.0;
    let (mut ended, mut last) = (None, None);
    for i in 0..hours {
        match hourly(field, land, lat_u, lon_u, hour + i)? {
            Hourly::Ended(e) => {
                meters += e.meters;
                ended = Some(e);
                break;
            }
            Hourly::Moved(m) => {
                meters += m.meters;
                (lat_u, lon_u) = (m.lat_u, m.lon_u);
                track.push((lat_u, lon_u));
                last = Some(m);
            }
        }
    }
    Ok(Trip {
        track,
        meters: half(meters) as i64,
        ended,
        last,
    })
}
