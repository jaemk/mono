//! The U.S. Geological Survey's two gauges and the National Weather Service's station at Quonset.

use common::trace;
use jiff::{SignedDuration, Timestamp};
use serde::{de::DeserializeOwned, Deserialize};

use crate::Resources;

/// Moswansicut Stream, where the temperature is measured, and the Chipuxet River, where the flow
/// is.
pub const TEMP_GAUGE: &str = "USGS-01115170";
pub const FLOW_GAUGE: &str = "USGS-01117350";
pub const STATION: &str = "KOQU";

/// Most pages of an answer that are followed.
const PAGES: usize = 12;
/// A report of the weather that is older than this says little about the present.
const OLDEST_WEATHER: SignedDuration = SignedDuration::from_hours(3);
/// A reading of a gauge that is older than this counts as missing.
pub const OLDEST_READING: SignedDuration = SignedDuration::from_hours(6);

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Temp,
    Flow,
}

impl Kind {
    pub fn gauge(self) -> &'static str {
        match self {
            Kind::Temp => TEMP_GAUGE,
            Kind::Flow => FLOW_GAUGE,
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Kind::Temp => "00010",
            Kind::Flow => "00060",
        }
    }

    /// The only unit a value is taken in, and what it can be.
    fn unit(self) -> &'static str {
        match self {
            Kind::Temp => "degC",
            Kind::Flow => "ft^3/s",
        }
    }

    fn range(self) -> (f64, f64) {
        match self {
            Kind::Temp => (-1.0, 40.0),
            Kind::Flow => (0.0, 5000.0),
        }
    }
}

// ---------------------------------------------------------------------------
// The gauges
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct Items {
    #[serde(default)]
    features: Vec<Feature>,
    #[serde(default)]
    links: Vec<Link>,
}

#[derive(Deserialize)]
struct Feature {
    properties: Item,
}

#[derive(Deserialize)]
struct Link {
    rel: String,
    href: String,
}

#[derive(Deserialize)]
struct Item {
    #[serde(default)]
    time: String,
    #[serde(default)]
    value: Option<String>,
    #[serde(default)]
    unit_of_measure: Option<String>,
    #[serde(default)]
    parameter_code: Option<String>,
    #[serde(default)]
    monitoring_location_id: Option<String>,
}

impl Items {
    fn next(&self) -> Option<&str> {
        self.links
            .iter()
            .find(|l| l.rel == "next")
            .map(|l| l.href.as_str())
    }

    /// The items that are of the gauge and the measurement, in its unit, and could be right, with
    /// their time as the answer gives it.
    fn values(&self, kind: Kind) -> Vec<(&str, f64)> {
        let (low, high) = kind.range();
        self.features
            .iter()
            .map(|f| &f.properties)
            .filter(|i| i.monitoring_location_id.as_deref() == Some(kind.gauge()))
            .filter(|i| i.parameter_code.as_deref() == Some(kind.code()))
            .filter(|i| i.unit_of_measure.as_deref() == Some(kind.unit()))
            .filter_map(|i| {
                Some((
                    i.time.as_str(),
                    i.value.as_deref()?.trim().parse::<f64>().ok()?,
                ))
            })
            .filter(|(_, v)| v.is_finite() && *v >= low && *v <= high)
            .collect()
    }
}

/// The newest value that is not from the future and at most 6 hours old, with its time.
pub fn latest(answers: &[Items], kind: Kind, now: Timestamp) -> Option<(Timestamp, f64)> {
    answers
        .iter()
        .flat_map(|answer| answer.values(kind))
        .filter_map(|(time, value)| Some((time.parse::<Timestamp>().ok()?, value)))
        .filter(|(at, _)| *at <= now && now.duration_since(*at) <= OLDEST_READING)
        .max_by_key(|(at, _)| *at)
}

// ---------------------------------------------------------------------------
// The weather
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub struct Weather {
    /// Seconds since 1970 of the observation.
    pub at: i64,
    /// Percent of the sky that is covered.
    pub cloud: Option<i32>,
    /// `rain` or `snow` while it falls.
    pub precip: Option<&'static str>,
    pub sky: Option<String>,
    /// Kilometers an hour.
    pub wind: Option<i32>,
}

#[derive(Deserialize)]
pub struct Observations {
    #[serde(default)]
    features: Vec<ObservationFeature>,
}

#[derive(Deserialize)]
struct ObservationFeature {
    properties: Observation,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Observation {
    timestamp: Timestamp,
    #[serde(default)]
    text_description: Option<String>,
    wind_speed: Option<Measure>,
    #[serde(default)]
    cloud_layers: Option<Vec<Layer>>,
}

#[derive(Deserialize)]
struct Measure {
    value: Option<f64>,
    #[serde(rename = "unitCode")]
    unit: Option<String>,
}

#[derive(Deserialize)]
struct Layer {
    amount: String,
}

/// The middle of what each word stands for.
fn covered(layers: &[Layer]) -> Option<i32> {
    layers
        .iter()
        .filter_map(|l| match l.amount.as_str() {
            "CLR" | "SKC" => Some(0),
            "FEW" => Some(19),
            "SCT" => Some(44),
            "BKN" => Some(75),
            "OVC" | "VV" => Some(100),
            _ => None,
        })
        .max()
}

fn precipitation(text: &str) -> Option<&'static str> {
    let text = text.to_lowercase();
    if ["snow", "sleet", "flurries", "ice pellets"]
        .iter()
        .any(|w| text.contains(w))
    {
        Some("snow")
    } else if ["rain", "drizzle", "showers", "thunderstorm"]
        .iter()
        .any(|w| text.contains(w))
    {
        Some("rain")
    } else {
        None
    }
}

/// The latest observation that is not too old, with the cloud cover of the latest that has any.
pub fn weather_of(answer: &Observations, now: Timestamp) -> Option<Weather> {
    let mut all: Vec<&Observation> = answer
        .features
        .iter()
        .map(|f| &f.properties)
        .filter(|o| o.timestamp <= now && now.duration_since(o.timestamp) < OLDEST_WEATHER)
        .collect();
    all.sort_by_key(|o| std::cmp::Reverse(o.timestamp));
    let latest = all.first()?;
    let sky = latest
        .text_description
        .clone()
        .filter(|text| !text.is_empty());
    let wind = latest.wind_speed.as_ref().and_then(|m| {
        let unit = m.unit.as_deref()?.rsplit(':').next()?;
        let value = m.value?;
        (unit == "km_h-1" && (0.0..=300.0).contains(&value)).then(|| value.round() as i32)
    });
    Some(Weather {
        at: latest.timestamp.as_second(),
        cloud: all
            .iter()
            .find_map(|o| covered(o.cloud_layers.as_deref().unwrap_or_default())),
        precip: sky.as_deref().and_then(precipitation),
        sky,
        wind,
    })
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

impl Resources {
    async fn fetch<T: DeserializeOwned>(&self, url: &str) -> Option<T> {
        let answer = async {
            let response = self.http.get(url).send().await?.error_for_status()?;
            response.json::<T>().await
        };
        trace::upstream(&trace::host(url), answer)
            .await
            .inspect_err(|e| tracing::warn!("herring: {e}"))
            .ok()
    }

    /// The pages of an answer. What was got before a failure is kept.
    async fn pages(&self, first: String) -> Option<Vec<Items>> {
        let mut all = Vec::new();
        let mut url = Some(first);
        while let Some(next) = url.take() {
            if all.len() == PAGES {
                break;
            }
            let Some(items) = self.fetch::<Items>(&next).await else {
                break;
            };
            url = items.next().map(str::to_string);
            all.push(items);
        }
        (!all.is_empty()).then_some(all)
    }

    /// The reading of a gauge that is the latest at `now`, or none when it does not answer or has
    /// nothing that is fresh.
    pub async fn reading(&self, kind: Kind, now: Timestamp) -> Option<(Timestamp, f64)> {
        let since = now - OLDEST_READING;
        let url = format!(
            "{}/collections/continuous/items?monitoring_location_id={}&parameter_code={}\
             &datetime={}/..&limit=1000&skipGeometry=true&f=json",
            self.config.usgs_url,
            kind.gauge(),
            kind.code(),
            since.strftime("%Y-%m-%dT%H:%M:%SZ")
        );
        latest(&self.pages(url).await?, kind, now)
    }

    /// The latest report of the station that is not too old.
    pub async fn weather(&self, now: Timestamp) -> Option<Weather> {
        let url = format!(
            "{}/stations/{STATION}/observations?limit=12",
            self.config.weather_url
        );
        weather_of(&self.fetch::<Observations>(&url).await?, now)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn parse<T: DeserializeOwned>(text: &str) -> T {
        serde_json::from_str(text).unwrap()
    }

    fn item(gauge: &str, code: &str, time: &str, value: &str, unit: &str) -> serde_json::Value {
        json!({ "properties": {
            "monitoring_location_id": gauge, "parameter_code": code, "time": time,
            "value": value, "unit_of_measure": unit,
        }})
    }

    fn items(features: Vec<serde_json::Value>) -> Items {
        serde_json::from_value(json!({ "features": features, "links": [] })).unwrap()
    }

    #[test]
    fn recorded_continuous_answer() {
        let answer: Items = parse(include_str!("../tests/continuous.json"));
        let at = |time: &str| time.parse::<Timestamp>().unwrap();
        let flow = |now: &str| latest(std::slice::from_ref(&answer), Kind::Flow, at(now));
        // A temperature, a wrong unit, and a time after now are left out.
        assert_eq!(
            flow("2026-12-29T01:00:00Z"),
            Some((at("2026-12-29T00:40:00Z"), 147.0))
        );
        assert_eq!(
            flow("2026-12-29T07:30:00Z"),
            Some((at("2026-12-29T01:30:00Z"), 150.0))
        );
        // Over 6 hours old.
        assert_eq!(flow("2026-12-29T07:31:00Z"), None);
        let temp = latest(
            std::slice::from_ref(&answer),
            Kind::Temp,
            at("2026-12-29T06:10:00Z"),
        );
        assert_eq!(temp, Some((at("2026-12-29T00:10:00Z"), 6.8)));
        assert_eq!(flow("2026-12-28T23:00:00Z"), None);
    }

    #[test]
    fn the_newest_of_several_pages_is_taken_whatever_the_order() {
        let now: Timestamp = "2026-12-30T12:00:00Z".parse().unwrap();
        let temp = |time: &str, value: &str| item(TEMP_GAUGE, "00010", time, value, "degC");
        let pages = [
            items(vec![temp("2026-12-30T11:45:00Z", "6.2")]),
            items(vec![
                temp("2026-12-30T11:00:00Z", "6.0"),
                temp("2026-12-30T11:30:00Z", "6.1"),
            ]),
        ];
        assert_eq!(latest(&pages, Kind::Temp, now).map(|(_, v)| v), Some(6.2));
        assert_eq!(latest(&[], Kind::Temp, now), None);
    }

    #[test]
    fn a_next_page_is_followed() {
        let answer: Items = parse(
            r#"{"features": [], "links": [{"rel": "self", "href": "a"}, {"rel": "next", "href": "https://example.test/next"}]}"#,
        );
        assert_eq!(answer.next(), Some("https://example.test/next"));
    }

    #[test]
    fn values_that_cannot_be_right_are_dropped() {
        let now: Timestamp = "2026-12-30T12:00:00Z".parse().unwrap();
        let time = "2026-12-30T11:00:00Z";
        let good = |value: &str| item(TEMP_GAUGE, "00010", time, value, "degC");
        let temp = |answer: serde_json::Value| latest(&[items(vec![answer])], Kind::Temp, now);
        assert_eq!(temp(good("6.5")).map(|(_, v)| v), Some(6.5));
        for wrong in [
            good("44"),
            good("-2"),
            good(""),
            good("NaN"),
            item(TEMP_GAUGE, "00010", time, "40", "degF"),
            item(TEMP_GAUGE, "00060", time, "5", "degC"),
            item(FLOW_GAUGE, "00010", time, "5", "degC"),
            item(TEMP_GAUGE, "00010", "x", "5", "degC"),
        ] {
            assert_eq!(temp(wrong.clone()), None, "{wrong}");
        }
        let flow = items(vec![item(FLOW_GAUGE, "00060", time, "5001", "ft^3/s")]);
        assert_eq!(latest(&[flow], Kind::Flow, now), None);
    }

    #[test]
    fn recorded_observations() {
        let answer: Observations = parse(include_str!("../tests/observations.json"));
        let now: Timestamp = "2026-12-29T17:10:00Z".parse().unwrap();
        let weather = weather_of(&answer, now).unwrap();
        assert_eq!(
            weather.at,
            "2026-12-29T16:56:00Z"
                .parse::<Timestamp>()
                .unwrap()
                .as_second()
        );
        assert_eq!(weather.cloud, Some(100));
        assert_eq!(weather.precip, Some("snow"));
        assert_eq!(weather.sky.as_deref(), Some("Light Snow"));
        assert_eq!(weather.wind, Some(19));
        // Too old, and from the future.
        assert_eq!(
            weather_of(&answer, now + SignedDuration::from_hours(4)),
            None
        );
        assert_eq!(
            weather_of(&answer, now - SignedDuration::from_hours(2)),
            None
        );
    }

    #[test]
    fn broken_answers_give_nothing() {
        for text in [
            "{}",
            r#"{"features": []}"#,
            r#"{"features": [{"properties": {}}]}"#,
        ] {
            let Ok(answer) = serde_json::from_str::<Observations>(text) else {
                continue;
            };
            assert_eq!(weather_of(&answer, Timestamp::now()), None);
        }
        assert!(serde_json::from_str::<Items>("<html>").is_err());
        let empty: Items = parse("{}");
        assert!(empty.values(Kind::Temp).is_empty());
    }
}
