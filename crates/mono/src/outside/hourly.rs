//! The forecast hour by hour, from the grid weather.gov writes its forecasts
//! from. The hourly forecast it offers leaves out the clouds.

use super::{band, fetch, local};
use cached::proc_macro::cached;
use jiff::{tz::TimeZone, SignedDuration, Span, SpanRelativeTo, Timestamp};
use serde::{de::Error, Deserialize, Deserializer, Serialize};

const HOUR: SignedDuration = SignedDuration::from_hours(1);
/// The grid goes on for about eight days.
const MOST_HOURS: usize = 10 * 24;

#[derive(Deserialize)]
struct Response {
    properties: Layers,
}

/// In Celsius, km/h, degrees, and percent.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Layers {
    temperature: Layer,
    wind_speed: Layer,
    wind_direction: Layer,
    probability_of_precipitation: Layer,
    relative_humidity: Layer,
    sky_cover: Layer,
}

#[derive(Deserialize, Default)]
struct Layer {
    values: Vec<Stretch>,
}

/// One value, and the hours that it holds for.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stretch {
    #[serde(deserialize_with = "from_and_to")]
    valid_time: (Timestamp, Timestamp),
    value: Option<f64>,
}

/// A start and a length, like `2026-12-25T09:00:00+00:00/P1DT6H`.
fn from_and_to<'de, D: Deserializer<'de>>(d: D) -> Result<(Timestamp, Timestamp), D::Error> {
    let text = String::deserialize(d)?;
    let (from, length) = text
        .split_once('/')
        .ok_or_else(|| D::Error::custom("no length"))?;
    let from: Timestamp = from.parse().map_err(D::Error::custom)?;
    let to = length
        .parse::<Span>()
        .and_then(|s| s.to_duration(SpanRelativeTo::days_are_24_hours()))
        .and_then(|length| from.checked_add(length))
        .map_err(D::Error::custom)?;
    Ok((from, to))
}

impl Layer {
    fn at(&self, t: Timestamp) -> Option<f64> {
        self.values
            .iter()
            .find(|s| s.valid_time.0 <= t && t < s.valid_time.1)?
            .value
    }

    fn percent(&self, t: Timestamp) -> Option<i32> {
        self.at(t).map(|n| n.round() as i32)
    }
}

/// An hour's forecast, in the units the page has.
#[derive(Clone, Debug, PartialEq)]
pub struct Hour {
    pub start: Timestamp,
    pub temperature: i32,
    pub wind: Option<String>,
    pub precip: Option<i32>,
    pub humidity: Option<i32>,
    pub clouds: Option<i32>,
}

/// Where the wind is from and its speed in mph, like "WNW 13".
fn wind(degrees: Option<f64>, kmh: f64) -> String {
    const POINTS: [&str; 16] = [
        "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW",
        "NW", "NNW",
    ];
    let mph = (kmh / 1.609344).round() as i32;
    match degrees {
        _ if mph == 0 => "Calm".to_string(),
        Some(d) => {
            let point = (d / 22.5).round().rem_euclid(16.0) as usize;
            format!("{} {mph}", POINTS[point])
        }
        None => mph.to_string(),
    }
}

/// Every hour that has a temperature.
fn hours(layers: &Layers) -> Vec<Hour> {
    let temperatures = &layers.temperature.values;
    let (Some(first), Some(last)) = (temperatures.first(), temperatures.last()) else {
        return Vec::new();
    };
    std::iter::successors(Some(first.valid_time.0), |t| t.checked_add(HOUR).ok())
        .take_while(|t| *t < last.valid_time.1)
        .take(MOST_HOURS)
        .filter_map(|t| {
            Some(Hour {
                start: t,
                temperature: (layers.temperature.at(t)? * 1.8 + 32.0).round() as i32,
                wind: layers
                    .wind_speed
                    .at(t)
                    .map(|kmh| wind(layers.wind_direction.at(t), kmh)),
                precip: layers.probability_of_precipitation.percent(t),
                humidity: layers.relative_humidity.percent(t),
                clouds: layers.sky_cover.percent(t),
            })
        })
        .collect()
}

/// The last ones that worked, when the next can't be fetched.
#[cached(
    ttl_secs = 3600,
    max_size = 200,
    result_fallback = true,
    key = "String",
    convert = r#"{ url.to_string() }"#
)]
pub async fn get_hours_cached(url: &str) -> Result<Vec<Hour>, String> {
    let found: Response = fetch(url).await.map_err(|e| {
        let e = anyhow::Error::from(e);
        tracing::error!("failed to get the hourly weather: {e:#}");
        e.to_string()
    })?;
    Ok(hours(&found.properties))
}

/// Without the hours that are over.
pub fn without_past(mut hours: Vec<Hour>, now: Timestamp) -> Vec<Hour> {
    hours.retain(|h| h.start + HOUR > now);
    hours
}

/// An hour as the page lists it.
#[derive(Serialize, Debug)]
pub struct HourRow {
    pub time: String,
    pub temperature: i32,
    pub band: i32,
    pub wind: Option<String>,
    pub precip: Option<i32>,
    pub humidity: Option<i32>,
    pub clouds: Option<i32>,
}

/// The hours between two times, told in the spot's zone.
pub fn rows(hours: &[Hour], from: Timestamp, to: Timestamp, zone: &TimeZone) -> Vec<HourRow> {
    hours
        .iter()
        .filter(|h| from <= h.start && h.start < to)
        .map(|h| HourRow {
            time: local(h.start, zone, "%-I %p"),
            temperature: h.temperature,
            band: band(h.temperature),
            wind: h.wind.clone(),
            precip: h.precip,
            humidity: h.humidity,
            clouds: h.clouds,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn grid() -> Vec<Hour> {
        let found: Response = serde_json::from_value(json!({"properties": {
            "updateTime": "2026-12-25T15:10:38+00:00",
            "temperature": {"uom": "wmoUnit:degC", "values": [
                {"validTime": "2026-12-25T17:00:00+00:00/PT1H", "value": 5.555555555555555},
                {"validTime": "2026-12-25T18:00:00+00:00/PT2H", "value": -17.77777777777778},
                {"validTime": "2026-12-25T20:00:00+00:00/PT1H", "value": null},
                {"validTime": "2026-12-25T21:00:00+00:00/P1DT1H", "value": 0},
            ]},
            "windSpeed": {"uom": "wmoUnit:km_h-1", "values": [
                {"validTime": "2026-12-25T17:00:00+00:00/PT1H", "value": 20.372},
                {"validTime": "2026-12-25T18:00:00+00:00/PT1H", "value": 0},
            ]},
            "windDirection": {"values": [
                {"validTime": "2026-12-25T17:00:00+00:00/P1D", "value": 270},
            ]},
            "probabilityOfPrecipitation": {"values": [
                {"validTime": "2026-12-25T17:00:00+00:00/PT2H", "value": 6},
            ]},
            "relativeHumidity": {"values": [
                {"validTime": "2026-12-25T12:00:00+00:00/PT6H", "value": 82},
            ]},
            "skyCover": {"values": [
                {"validTime": "2026-12-25T17:00:00+00:00/PT1H", "value": 81.6},
            ]},
        }}))
        .unwrap();
        hours(&found.properties)
    }

    #[test]
    fn test_hours_are_read_from_the_grid() {
        let hours = grid();
        let first = Hour {
            start: "2026-12-25T17:00:00Z".parse().unwrap(),
            temperature: 42,
            wind: Some("W 13".to_string()),
            precip: Some(6),
            humidity: Some(82),
            clouds: Some(82),
        };
        assert_eq!(hours[0], first);
        let second = Hour {
            start: "2026-12-25T18:00:00Z".parse().unwrap(),
            temperature: 0,
            wind: Some("Calm".to_string()),
            precip: Some(6),
            humidity: None,
            clouds: None,
        };
        assert_eq!(hours[1], second);
        // two, then one without a temperature, then a day and an hour
        assert_eq!(hours.len(), 3 + 25);
        assert_eq!(hours[2].start.to_string(), "2026-12-25T19:00:00Z");
        assert_eq!(hours[3].start.to_string(), "2026-12-25T21:00:00Z");
        assert_eq!(hours[27].start.to_string(), "2026-12-26T21:00:00Z");
    }

    #[test]
    fn test_a_grid_without_layers_has_no_hours() {
        let read = |grid| {
            let found: Response = serde_json::from_value(grid).unwrap();
            hours(&found.properties)
        };
        assert!(read(json!({"properties": {}})).is_empty());
        assert!(read(json!({"properties": {"temperature": {"values": []}}})).is_empty());
    }

    #[test]
    fn test_a_grid_that_never_ends_is_cut_off() {
        let found: Response = serde_json::from_value(json!({"properties": {
            "temperature": {"values": [
                {"validTime": "2026-12-25T17:00:00+00:00/P9000D", "value": 5},
            ]},
        }}))
        .unwrap();
        assert_eq!(hours(&found.properties).len(), MOST_HOURS);
    }

    #[test]
    fn test_what_is_not_a_stretch() {
        for time in [
            "",
            "2026-12-25T17:00:00Z",
            "PT1H/PT1H",
            "2026-12-25T17:00:00Z/1",
        ] {
            let stretch = json!({"validTime": time, "value": 5});
            assert!(
                serde_json::from_value::<Stretch>(stretch).is_err(),
                "{time}"
            );
        }
    }

    #[test]
    fn test_wind_is_named_by_where_it_is_from() {
        assert_eq!(wind(Some(0.0), 16.0), "N 10");
        assert_eq!(wind(Some(11.0), 16.0), "N 10");
        assert_eq!(wind(Some(12.0), 16.0), "NNE 10");
        assert_eq!(wind(Some(230.0), 16.0), "SW 10");
        assert_eq!(wind(Some(349.0), 16.0), "N 10");
        assert_eq!(wind(Some(360.0), 16.0), "N 10");
        assert_eq!(wind(None, 16.0), "10");
        assert_eq!(wind(Some(90.0), 0.5), "Calm");
    }

    #[test]
    fn test_hours_that_are_over_are_left_out() {
        let left = |now: &str| without_past(grid(), now.parse().unwrap()).len();
        assert_eq!(left("2026-12-25T17:59:59Z"), 28);
        assert_eq!(left("2026-12-25T18:00:00Z"), 27);
        assert_eq!(left("2026-12-27T00:00:00Z"), 0);
    }

    #[test]
    fn test_rows_are_told_in_the_spots_zone() {
        let rows = |zone: &str| -> Vec<String> {
            let from = "2026-12-25T18:00:00Z".parse().unwrap();
            let to = "2026-12-25T21:00:00Z".parse().unwrap();
            super::rows(&grid(), from, to, &TimeZone::get(zone).unwrap())
                .into_iter()
                .map(|r| r.time)
                .collect()
        };
        assert_eq!(rows("America/New_York"), ["1 PM", "2 PM"]);
        assert_eq!(rows("Pacific/Guam"), ["4 AM", "5 AM"]);
    }
}
