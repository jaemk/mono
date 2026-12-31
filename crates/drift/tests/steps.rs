//! The steps in made up water against the trips pinned in `steps.json`, which the steps of
//! `bin/drift-steps.mjs` give as well, and the land against `land.json`.

use drift::{
    geo::{center_of, half},
    land::Land,
    steps::{trip, FORMULA},
    water::{Field, Look, Now},
};
use serde_json::Value;

const STEPS: &str = include_str!("steps.json");
const LAND: &str = include_str!("land.json");

struct Made(Value);

impl Field for Made {
    fn look(&self, row: i32, col: i32, hour: i64) -> Look {
        let spec = &self.0;
        let (clat, clon) = center_of(row, col);
        let num = |key: &str| spec[key].as_f64().unwrap_or(0.0);
        if let Some(only) = spec["only"].as_array() {
            let b: Vec<f64> = only.iter().map(|x| x.as_f64().unwrap()).collect();
            if !(clat >= b[0] && clon >= b[1] && clat < b[2] && clon < b[3]) {
                return Look::Missing;
            }
        }
        let wave = spec["wave"].as_i64().map(|w| w as i32);
        let (u, v) = match spec["kind"].as_str().unwrap() {
            "none" => return Look::Missing,
            "uniform" => (num("u"), num("v")),
            "circle" => (
                half(-num("k") * (clat - num("lat"))),
                half(num("k") * (clon - num("lon"))),
            ),
            "tide" => {
                let period = num("period");
                let phase = (hour as f64).rem_euclid(period);
                let factor = (2.0 * phase - (period - 1.0)) / (period - 1.0);
                (
                    num("drift_u") + half(num("u") * factor),
                    num("drift_v") + half(num("v") * factor),
                )
            }
            other => panic!("unknown water {other}"),
        };
        Look::At(Now { u, v, wave })
    }
}

fn micro(x: &Value) -> i32 {
    half(x.as_f64().unwrap() * 1e6) as i32
}

#[test]
fn every_trip_is_the_one_that_the_script_gives() {
    let file: Value = serde_json::from_str(STEPS).unwrap();
    assert_eq!(file["formula"], FORMULA);
    let vectors = file["vectors"].as_array().unwrap();
    assert!(vectors.len() >= 10);
    for vector in vectors {
        let name = vector["name"].as_str().unwrap();
        let boxes: Vec<Vec<f64>> = vector["land"]
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|b| {
                        b.as_array()
                            .unwrap()
                            .iter()
                            .map(|x| x.as_f64().unwrap())
                            .collect()
                    })
                    .collect()
            })
            .unwrap_or_default();
        let land = move |lat: f64, lon: f64| {
            boxes
                .iter()
                .any(|b| lat >= b[0] && lon >= b[1] && lat < b[2] && lon < b[3])
        };
        let start = &vector["start"];
        let out = trip(
            &Made(vector["water"].clone()),
            &land,
            micro(&start[0]),
            micro(&start[1]),
            vector["hour"].as_i64().unwrap(),
            vector["hours"].as_i64().unwrap(),
        )
        .unwrap();
        let track: Vec<(i64, i64)> = out
            .track
            .iter()
            .map(|(a, b)| (i64::from(*a), i64::from(*b)))
            .collect();
        let pinned: Vec<(i64, i64)> = vector["track"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| (p[0].as_i64().unwrap(), p[1].as_i64().unwrap()))
            .collect();
        assert_eq!(track, pinned, "{name}");
        assert_eq!(out.meters, vector["meters"].as_i64().unwrap(), "{name}");
        match (&out.ended, &vector["ended"]) {
            (None, Value::Null) => {}
            (Some(e), pinned) => {
                assert_eq!(
                    i64::from(e.lat_u),
                    pinned["latU"].as_i64().unwrap(),
                    "{name}"
                );
                assert_eq!(
                    i64::from(e.lon_u),
                    pinned["lonU"].as_i64().unwrap(),
                    "{name}"
                );
                assert_eq!(e.at, pinned["at"].as_i64().unwrap(), "{name}");
            }
            (None, pinned) => panic!("{name} did not end, but should: {pinned}"),
        }
        match (&out.last, &vector["last"]) {
            (Some(m), pinned) => {
                assert_eq!(m.u.map(i64::from), pinned["u"].as_i64(), "{name}");
                assert_eq!(m.v.map(i64::from), pinned["v"].as_i64(), "{name}");
                assert_eq!(m.wave.map(i64::from), pinned["wave"].as_i64(), "{name}");
            }
            (None, pinned) => assert!(pinned.is_null(), "{name}"),
        }
    }
}

#[test]
fn the_land_is_where_it_is_known_to_be() {
    let land = Land::bundled();
    let file: Value = serde_json::from_str(LAND).unwrap();
    for (key, want) in [("land", true), ("water", false)] {
        for p in file[key].as_array().unwrap() {
            let (lat, lon) = (p[0].as_f64().unwrap(), p[1].as_f64().unwrap());
            assert_eq!(land.is_land(lat, lon), want, "{}", p[2]);
        }
    }
}

#[test]
fn the_nearest_land_is_within_the_distances_that_are_known() {
    let land = Land::bundled();
    let file: Value = serde_json::from_str(LAND).unwrap();
    for n in file["near"].as_array().unwrap() {
        let found = land.nearest(
            n["lat"].as_f64().unwrap(),
            n["lon"].as_f64().unwrap(),
            n["max"].as_f64().unwrap(),
        );
        match n["least"].as_f64() {
            None => assert!(found.is_none(), "{}", n["what"]),
            Some(least) => {
                let km = found.unwrap_or_else(|| panic!("{}", n["what"])).km;
                assert!(
                    km >= least && km <= n["most"].as_f64().unwrap(),
                    "{}: {km}",
                    n["what"]
                );
            }
        }
    }
    // 8 km off Charlestown is further than 3 km from land, as a bottle is dropped at least.
    assert!(!land.within(41.28, -71.62, 3.0));
    assert!(land.within(41.28, -71.62, 15.0));
}
