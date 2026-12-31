//! Open-Meteo's marine API, one cell of the grid at a time (DRIFT-2, DRIFT-3), and what is checked
//! of its answers.

use crate::{
    geo::{center_of, half, rad, wrap},
    water::MISSING,
    Resources,
};
use common::trace;
use serde_json::Value;

/// A request is one call as long as it has one place, at most 10 variables, and at most 14 days.
pub const MAX_DAYS: i64 = 14;
const VARIABLES: &str = "ocean_current_velocity,ocean_current_direction,wave_height";
/// The most that the model gives: a current of over 6 m/s or a wave of over 40 m is not believed.
const MAX_SPEED: f64 = 6.0;
const MAX_WAVE: f64 = 40.0;
/// How far from the middle of the cell asked for the place of the answer may be, in degrees.
const PLACE: f64 = 0.03;

/// What the API has for the hours of a cell, in the units of the database.
#[derive(Debug, Clone, PartialEq)]
pub struct Fetched {
    pub first: i64,
    pub u: Vec<i16>,
    pub v: Vec<i16>,
    pub wave: Vec<i16>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// The answer was 429.
    TooMany,
    /// Anything else: no answer, a status, or an answer that is not as it should be.
    Bad(String),
}

/// The days (whole days since 1970, both included) that a request for `hour` asks for, which are
/// never more than a call's worth. Usually yesterday and the next 8 days; the days since `hour` if
/// that is earlier.
pub fn window(now: i64, hour: i64) -> (i64, i64) {
    let today = now.div_euclid(86_400);
    let start = (today - 1).min(hour.div_euclid(24));
    let end = (today + 8).min(start + MAX_DAYS - 1);
    (start, end)
}

/// The address of a request for the cell and days.
pub fn request(base: &str, row: i32, col: i32, days: (i64, i64)) -> String {
    let (lat, lon) = center_of(row, col);
    let date = |day: i64| {
        jiff::Timestamp::from_second(day * 86_400)
            .map(|t| t.strftime("%Y-%m-%d").to_string())
            .unwrap_or_default()
    };
    format!(
        "{base}?latitude={lat:.4}&longitude={lon:.4}&hourly={VARIABLES}&start_date={}&end_date={}\
         &timezone=GMT&timeformat=unixtime&cell_selection=nearest",
        date(days.0),
        date(days.1)
    )
}

fn number(v: &Value) -> Result<Option<f64>, String> {
    match v {
        Value::Null => Ok(None),
        Value::Number(n) => n
            .as_f64()
            .filter(|x| x.is_finite())
            .map(Some)
            .ok_or_else(|| "a number is not one".to_string()),
        other => Err(format!("{other} is not a number")),
    }
}

fn series<'a>(hourly: &'a Value, name: &str, len: usize) -> Result<&'a Vec<Value>, String> {
    let a = hourly[name]
        .as_array()
        .ok_or_else(|| format!("{name} is missing"))?;
    if a.len() != len {
        return Err(format!("{name} has {} hours, and time {len}", a.len()));
    }
    Ok(a)
}

/// Checks an answer for the cell (row, col) that asked for the days `days`, and makes the hours
/// of it. Units, the place of the cell, times without gaps, and possible numbers are checked.
pub fn parse(body: &Value, row: i32, col: i32, days: (i64, i64)) -> Result<Fetched, String> {
    let (clat, clon) = center_of(row, col);
    let at = |name: &str| body[name].as_f64().ok_or_else(|| format!("no {name}"));
    let (lat, lon) = (at("latitude")?, at("longitude")?);
    if (lat - clat).abs() > PLACE || wrap(lon - clon).abs() > PLACE {
        return Err(format!(
            "the cell is at {lat}, {lon}, and not {clat}, {clon}"
        ));
    }
    let units = &body["hourly_units"];
    let velocity = units["ocean_current_velocity"].as_str().unwrap_or("");
    if velocity != "km/h" && velocity != "m/s" {
        return Err(format!("the unit of the current is {velocity:?}"));
    }
    if units["ocean_current_direction"].as_str() != Some("\u{b0}") {
        return Err("the unit of the direction is not degrees".into());
    }
    if units["wave_height"].as_str() != Some("m") {
        return Err("the unit of the waves is not meters".into());
    }
    let hourly = &body["hourly"];
    let time = hourly["time"].as_array().ok_or("no time")?;
    let most = ((days.1 - days.0 + 1) * 24) as usize;
    if time.is_empty() || time.len() > most {
        return Err(format!("{} hours for {most} asked for", time.len()));
    }
    let first_second = time[0].as_i64().ok_or("a time is not a number")?;
    if first_second != days.0 * 86_400 {
        return Err(format!(
            "it begins at {first_second}, not {}",
            days.0 * 86_400
        ));
    }
    for (i, t) in time.iter().enumerate() {
        if t.as_i64() != Some(first_second + i as i64 * 3600) {
            return Err(format!("the times have a gap at hour {i}"));
        }
    }
    let speed = series(hourly, "ocean_current_velocity", time.len())?;
    let direction = series(hourly, "ocean_current_direction", time.len())?;
    let waves = series(hourly, "wave_height", time.len())?;
    let to_ms = if velocity == "km/h" { 3.6 } else { 1.0 };
    let n = time.len();
    let mut out = Fetched {
        first: first_second / 3600,
        u: vec![MISSING; n],
        v: vec![MISSING; n],
        wave: vec![MISSING; n],
    };
    for i in 0..n {
        if let (Some(s), Some(d)) = (number(&speed[i])?, number(&direction[i])?) {
            let s = s / to_ms;
            if !(0.0..=MAX_SPEED).contains(&s) || !(0.0..=360.0).contains(&d) {
                return Err(format!("a current of {s} m/s towards {d} is not possible"));
            }
            out.u[i] = half(s * rad(d).sin() * 1000.0) as i16;
            out.v[i] = half(s * rad(d).cos() * 1000.0) as i16;
        }
        if let Some(w) = number(&waves[i])? {
            if !(0.0..=MAX_WAVE).contains(&w) {
                return Err(format!("a wave of {w} m is not possible"));
            }
            out.wave[i] = half(w * 100.0) as i16;
        }
    }
    Ok(out)
}

/// Why there was no answer, without the place that was asked for.
fn failed(e: reqwest::Error) -> Failure {
    Failure::Bad(e.without_url().to_string())
}

impl Resources {
    /// One call: the hours of the cell for the days. Counting it and the pauses are the caller's.
    pub(crate) async fn marine(
        &self,
        row: i32,
        col: i32,
        days: (i64, i64),
    ) -> Result<Fetched, Failure> {
        let url = request(&self.config.marine_url, row, col, days);
        let call = async {
            let answer = self.http.get(url).send().await.map_err(failed)?;
            let status = answer.status();
            if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
                return Err(Failure::TooMany);
            }
            if !status.is_success() {
                return Err(Failure::Bad(format!("the status was {status}")));
            }
            answer.json::<Value>().await.map_err(failed)
        };
        let body = trace::upstream(&trace::host(&self.config.marine_url), call).await?;
        parse(&body, row, col, days).map_err(Failure::Bad)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const DAY: i64 = 20_000;

    fn answer(row: i32, col: i32, hours: usize) -> Value {
        let (lat, lon) = center_of(row, col);
        let times: Vec<i64> = (0..hours as i64).map(|h| DAY * 86_400 + h * 3600).collect();
        json!({
            "latitude": lat, "longitude": lon,
            "hourly_units": {
                "time": "unixtime", "ocean_current_velocity": "km/h",
                "ocean_current_direction": "\u{b0}", "wave_height": "m"
            },
            "hourly": {
                "time": times,
                "ocean_current_velocity": vec![3.6; hours],
                "ocean_current_direction": vec![90.0; hours],
                "wave_height": vec![2.5; hours],
            }
        })
    }

    #[test]
    fn a_request_is_one_place_three_variables_and_at_most_14_days() {
        let now = DAY * 86_400 + 5 * 3600;
        let (start, end) = window(now, DAY * 24 + 5);
        assert_eq!((start, end), (DAY - 1, DAY + 8));
        let url = request("http://x/v1/marine", 1455, 1299, (start, end));
        assert!(url.contains("latitude=41.2500&longitude=-71.7500"), "{url}");
        assert_eq!(url.matches("latitude").count(), 1);
        assert!(url.contains("hourly=ocean_current_velocity,ocean_current_direction,wave_height"));
        assert!(
            url.contains("start_date=2024-10-03&end_date=2024-10-12"),
            "{url}"
        );
        for hour in [0, DAY * 24 - 100_000, DAY * 24, DAY * 24 + 400] {
            let (s, e) = window(now, hour);
            assert!(e - s < MAX_DAYS, "{hour}: {s} {e}");
            assert!(s <= hour.div_euclid(24).max(s));
        }
        // a bottle that is a month behind asks from there, and not for more than a call's worth
        let (s, e) = window(now, (DAY - 30) * 24);
        assert_eq!((s, e - s + 1), (DAY - 30, MAX_DAYS));
    }

    #[test]
    fn an_answer_in_km_per_h_towards_the_east_is_a_current_to_the_east() {
        let fetched = parse(&answer(1455, 1299, 48), 1455, 1299, (DAY, DAY + 1)).unwrap();
        assert_eq!(fetched.first, DAY * 24);
        assert_eq!(fetched.u.len(), 48);
        assert_eq!((fetched.u[0], fetched.v[0]), (1000, 0));
        assert_eq!(fetched.wave[0], 250);
    }

    #[test]
    fn nulls_are_hours_without_a_value() {
        let mut a = answer(1455, 1299, 24);
        a["hourly"]["ocean_current_velocity"][3] = Value::Null;
        a["hourly"]["wave_height"][4] = Value::Null;
        let f = parse(&a, 1455, 1299, (DAY, DAY)).unwrap();
        assert_eq!((f.u[3], f.v[3], f.wave[3]), (MISSING, MISSING, 250));
        assert_eq!((f.u[4], f.wave[4]), (1000, MISSING));
    }

    #[test]
    fn what_is_not_as_it_should_be_is_an_error() {
        let ok = answer(1455, 1299, 24);
        let day = (DAY, DAY);
        let changed = |f: &dyn Fn(&mut Value)| {
            let mut a = ok.clone();
            f(&mut a);
            parse(&a, 1455, 1299, day)
        };
        assert!(parse(&ok, 1455, 1299, day).is_ok());
        assert!(
            changed(&|a| a["hourly_units"]["ocean_current_velocity"] = json!("knots")).is_err()
        );
        assert!(changed(&|a| a["hourly_units"]["ocean_current_direction"] = json!("rad")).is_err());
        assert!(changed(&|a| a["hourly_units"]["wave_height"] = json!("ft")).is_err());
        assert!(changed(&|a| a["latitude"] = json!(41.5)).is_err());
        assert!(changed(&|a| a["longitude"] = json!(-71.0)).is_err());
        assert!(changed(&|a| a["hourly"]["time"][5] = json!(1)).is_err());
        assert!(changed(&|a| a["hourly"]["time"][0] = json!((DAY + 1) * 86_400)).is_err());
        assert!(changed(&|a| a["hourly"]["time"] = json!([])).is_err());
        assert!(changed(&|a| a["hourly"]["ocean_current_velocity"][2] = json!(22.0)).is_err());
        assert!(changed(&|a| a["hourly"]["ocean_current_velocity"][2] = json!(-1.0)).is_err());
        assert!(changed(&|a| a["hourly"]["ocean_current_direction"][2] = json!(361.0)).is_err());
        assert!(changed(&|a| a["hourly"]["wave_height"][2] = json!(41.0)).is_err());
        assert!(changed(&|a| a["hourly"]["wave_height"][2] = json!("high")).is_err());
        assert!(changed(&|a| a["hourly"]["wave_height"] = json!([1.0])).is_err());
        assert!(changed(&|a| {
            a["hourly"]["time"] =
                json!((0..72).map(|h| DAY * 86_400 + h * 3600).collect::<Vec<_>>())
        })
        .is_err());
    }
}
