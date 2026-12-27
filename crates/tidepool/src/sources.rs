//! What is measured now: the weather at Westerly airport, 6 miles west of the pond, and the sea at
//! the tide gauge in Montauk, 24 miles southwest. No gauge in the pond has published data.

use jiff::{civil::DateTime, tz::TimeZone, SignedDuration, Timestamp};
use serde::{de::DeserializeOwned, Deserialize};

use crate::Resources;

const AIRPORT: &str = "KWST";
const GAUGE: &str = "8510560";
/// What was measured before that says little about the present.
const OLDEST: SignedDuration = SignedDuration::from_hours(3);
/// How many of the gauge's levels, 6 minutes apart, are taken together. A single one is off by a
/// few centimeters when there are waves.
const LEVELS: usize = 5;

#[derive(Clone, Debug, PartialEq)]
pub struct Weather {
    pub at: Timestamp,
    pub sky: Option<String>,
    /// 0.1 C
    pub air: Option<i32>,
    /// 0.1 km/h
    pub wind: Option<i32>,
    pub gust: Option<i32>,
    /// Degrees.
    pub wind_from: Option<i32>,
    /// Percent.
    pub cloud: Option<i32>,
    pub humidity: Option<i32>,
    /// 0.1 hPa
    pub pressure: Option<i32>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Water {
    pub at: Timestamp,
    /// 0.1 C
    pub degrees: i32,
}

/// In millimeters above mean lower low water.
#[derive(Clone, Debug, PartialEq)]
pub struct Sea {
    pub at: Timestamp,
    pub level: i32,
    pub predicted: i32,
}

// ---------------------------------------------------------------------------
// The National Weather Service
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct Observations {
    features: Vec<Feature>,
}

#[derive(Deserialize)]
struct Feature {
    properties: Observation,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Observation {
    timestamp: Timestamp,
    #[serde(default)]
    text_description: Option<String>,
    temperature: Option<Measure>,
    wind_speed: Option<Measure>,
    wind_gust: Option<Measure>,
    wind_direction: Option<Measure>,
    relative_humidity: Option<Measure>,
    sea_level_pressure: Option<Measure>,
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

/// `times` a measure as a whole number, if it is of the unit asked for and could be right.
fn whole(measure: &Option<Measure>, unit: &str, times: f64, range: (i32, i32)) -> Option<i32> {
    let measure = measure.as_ref()?;
    if measure.unit.as_deref()?.rsplit(':').next()? != unit {
        return None;
    }
    let value = (measure.value? * times).round();
    let fits = value >= range.0.into() && value <= range.1.into();
    fits.then_some(value as i32)
}

/// The middle of what each word stands for, in eighths of the sky.
fn covered(layers: &[Layer]) -> Option<i32> {
    let share = |layer: &Layer| match layer.amount.as_str() {
        "CLR" | "SKC" => Some(0),
        "FEW" => Some(19),
        "SCT" => Some(44),
        "BKN" => Some(75),
        "OVC" | "VV" => Some(100),
        _ => None,
    };
    layers.iter().filter_map(share).max()
}

/// The latest of each, as one of them can be missing from an observation.
fn weather_of(all: Observations, now: Timestamp) -> Option<Weather> {
    let mut all: Vec<Observation> = all.features.into_iter().map(|f| f.properties).collect();
    all.retain(|o| o.timestamp <= now && now.duration_since(o.timestamp) < OLDEST);
    all.sort_by_key(|o| std::cmp::Reverse(o.timestamp));
    let wind = |o: &Observation| whole(&o.wind_speed, "km_h-1", 10.0, (0, 3000));
    let air = |o: &Observation| whole(&o.temperature, "degC", 10.0, (-500, 500));
    let main = all.iter().find(|o| wind(o).is_some() || air(o).is_some())?;
    let sky = |o: &Observation| o.text_description.clone().filter(|text| !text.is_empty());
    Some(Weather {
        at: main.timestamp,
        sky: all.iter().find_map(sky),
        air: all.iter().find_map(air),
        wind: all.iter().find_map(wind),
        gust: whole(&main.wind_gust, "km_h-1", 10.0, (0, 4000)),
        wind_from: whole(&main.wind_direction, "degree_(angle)", 1.0, (0, 360)),
        cloud: all
            .iter()
            .find_map(|o| covered(o.cloud_layers.as_deref().unwrap_or_default())),
        humidity: all
            .iter()
            .find_map(|o| whole(&o.relative_humidity, "percent", 1.0, (0, 100))),
        pressure: all
            .iter()
            .find_map(|o| whole(&o.sea_level_pressure, "Pa", 0.1, (8500, 11000))),
    })
}

// ---------------------------------------------------------------------------
// The tide gauge
// ---------------------------------------------------------------------------

/// The gauge sends an `error` instead when it has nothing.
#[derive(Default, Deserialize)]
struct Series {
    #[serde(default, alias = "predictions")]
    data: Vec<Point>,
}

#[derive(Deserialize)]
struct Point {
    t: String,
    v: String,
}

impl Series {
    /// What was measured, `times` as much as a whole number, with the latest first.
    fn latest(&self, times: f64, range: (i32, i32), now: Timestamp) -> Vec<(Timestamp, i32)> {
        let read = |point: &Point| {
            let time = DateTime::strptime("%Y-%m-%d %H:%M", &point.t).ok()?;
            let at = time.to_zoned_datetime(TimeZone::UTC).ok()?.timestamp();
            let value = (point.v.parse::<f64>().ok()? * times).round();
            let fits = value >= range.0.into() && value <= range.1.into();
            let fresh = at <= now && now.duration_since(at) < OLDEST;
            (fits && fresh).then_some((at, value as i32))
        };
        let mut all: Vec<_> = self.data.iter().filter_map(read).collect();
        all.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
        all
    }
}

/// The two series at the same times.
fn sea_of(levels: &Series, predictions: &Series, now: Timestamp) -> Option<Sea> {
    let range = (-5000, 10_000);
    let predicted = predictions.latest(1000.0, range, now);
    let both: Vec<(Timestamp, i32, i32)> = levels
        .latest(1000.0, range, now)
        .into_iter()
        .filter_map(|(at, level)| {
            let (_, tide) = predicted.iter().find(|(t, _)| *t == at)?;
            Some((at, level, *tide))
        })
        .take(LEVELS)
        .collect();
    let (at, _, predicted) = *both.first()?;
    let above: i32 = both.iter().map(|(_, level, tide)| level - tide).sum();
    Some(Sea {
        at,
        level: predicted + above / both.len() as i32,
        predicted,
    })
}

impl Resources {
    async fn fetch<T: DeserializeOwned>(&self, url: &str) -> Option<T> {
        let answer = async {
            let response = self.http.get(url).send().await?.error_for_status()?;
            response.json::<T>().await
        };
        answer
            .await
            .inspect_err(|e| tracing::warn!("tidepool: {e}"))
            .ok()
    }

    async fn series(&self, product: &str) -> Option<Series> {
        let url = format!(
            "{}?station={GAUGE}&product={product}&range=3&datum=MLLW&units=metric\
             &time_zone=gmt&format=json",
            self.config.gauge_url
        );
        self.fetch(&url).await
    }

    pub async fn weather(&self, now: Timestamp) -> Option<Weather> {
        let url = format!(
            "{}/stations/{AIRPORT}/observations?limit=12",
            self.config.weather_url
        );
        weather_of(self.fetch(&url).await?, now)
    }

    pub async fn water(&self, now: Timestamp) -> Option<Water> {
        let all = self.series("water_temperature").await?;
        let (at, degrees) = *all.latest(10.0, (-50, 400), now).first()?;
        Some(Water { at, degrees })
    }

    pub async fn sea(&self, now: Timestamp) -> Option<Sea> {
        let (levels, predictions) =
            tokio::join!(self.series("water_level"), self.series("predictions"));
        sea_of(&levels?, &predictions?, now)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json, Value};

    fn now() -> Timestamp {
        "2026-12-27T01:50:00Z".parse().unwrap()
    }

    fn observation(at: &str, air: Value, wind: Value, layers: Value) -> Value {
        json!({ "properties": {
            "timestamp": format!("2026-12-{at}:00+00:00"),
            "textDescription": if layers == json!([]) { "" } else { "Mostly Cloudy" },
            "temperature": { "unitCode": "wmoUnit:degC", "value": air },
            "windSpeed": { "unitCode": "wmoUnit:km_h-1", "value": wind },
            "windGust": { "unitCode": "wmoUnit:km_h-1", "value": null },
            "windDirection": { "unitCode": "wmoUnit:degree_(angle)", "value": 240 },
            "relativeHumidity": { "unitCode": "wmoUnit:percent", "value": 57.65 },
            "seaLevelPressure": { "unitCode": "wmoUnit:Pa", "value": 102670 },
            "cloudLayers": layers,
        }})
    }

    fn weather(features: Vec<Value>) -> Option<Weather> {
        weather_of(from_value(json!({ "features": features })).unwrap(), now())
    }

    #[test]
    fn the_latest_of_each_is_taken() {
        let layers = json!([{ "amount": "FEW" }, { "amount": "BKN" }]);
        let read = weather(vec![
            observation("27T01:35", json!(null), json!(null), json!([])),
            observation("27T00:53", json!(7.2), json!(11.16), json!([])),
            observation("26T23:53", json!(6.7), json!(9), layers.clone()),
        ])
        .unwrap();
        assert_eq!(read.at, "2026-12-27T00:53:00Z".parse().unwrap());
        assert_eq!((read.air, read.wind), (Some(72), Some(112)));
        assert_eq!(read.sky.as_deref(), Some("Mostly Cloudy"));
        assert_eq!((read.cloud, read.gust), (Some(75), None));
        assert_eq!((read.humidity, read.pressure), (Some(58), Some(10267)));
        assert_eq!(read.wind_from, Some(240));

        let old = observation("26T22:40", json!(5), json!(5), layers);
        assert_eq!(weather(vec![old]), None);
        assert_eq!(weather(vec![]), None);
    }

    #[test]
    fn what_cannot_be_right_is_left_out() {
        let layers = json!([{ "amount": "???" }]);
        let mut odd = observation("27T00:53", json!(712), json!(20), layers);
        odd["properties"]["windSpeed"]["unitCode"] = json!("wmoUnit:m_s-1");
        assert_eq!(weather(vec![odd.clone()]), None);
        odd["properties"]["temperature"]["value"] = json!(-3.12);
        let read = weather(vec![odd]).unwrap();
        assert_eq!((read.air, read.wind, read.cloud), (Some(-31), None, None));
    }

    fn series(name: &str, points: &[(&str, &str)]) -> Series {
        let points: Vec<_> = points
            .iter()
            .map(|(t, v)| json!({ "t": format!("2026-12-{t}"), "v": v }))
            .collect();
        from_value(json!({ name: points })).unwrap()
    }

    #[test]
    fn the_sea_is_compared_with_the_tide_at_the_same_times() {
        let levels = series(
            "data",
            &[
                ("27 01:30", "0.322"),
                ("27 01:36", "0.332"),
                ("27 01:42", "0.340"),
                ("27 01:48", ""),
            ],
        );
        let tide = series(
            "predictions",
            &[
                ("27 01:36", "0.424"),
                ("27 01:42", "0.443"),
                ("27 01:48", "0.461"),
            ],
        );
        let sea = sea_of(&levels, &tide, now()).unwrap();
        assert_eq!(sea.at, "2026-12-27T01:42:00Z".parse().unwrap());
        // 92 and 103 mm below.
        assert_eq!((sea.level, sea.predicted), (346, 443));
        assert_eq!(sea_of(&levels, &Series::default(), now()), None);
        let none: Series = from_value(json!({ "error": { "message": "No data" } })).unwrap();
        assert_eq!(sea_of(&none, &tide, now()), None);
    }
}
