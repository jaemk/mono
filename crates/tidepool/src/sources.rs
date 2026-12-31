//! What is measured now around each place that has a pool: the weather at an airport, the sea at a
//! tide gauge, and on the open coast the waves at a buoy.

use common::trace;
use jiff::{civil::DateTime, tz::TimeZone, SignedDuration, Timestamp};
use serde::{de::DeserializeOwned, Deserialize};
use tidepool_sim::{place::PLACES, tide::Tide};

use crate::{
    britain::{Levels, Report},
    Resources,
};

/// By who has its reports.
#[derive(Debug)]
pub(crate) enum Airport {
    /// The National Weather Service.
    Nws(&'static str),
    /// The Aviation Weather Center, for those outside of America.
    Awc(&'static str),
}

/// By who has its levels.
#[derive(Debug)]
pub(crate) enum Gauge {
    /// NOAA, which also has the temperature of the water there and a prediction of the tide.
    Noaa(&'static str),
    /// The Environment Agency of England, which has levels alone.
    Agency(&'static str),
}

/// By who has its data.
#[derive(Debug)]
pub(crate) enum Buoy {
    /// The National Data Buoy Center.
    Ndbc(&'static str),
    /// The Northeastern Regional Association of Coastal Ocean Observing Systems, for those of the
    /// University of Maine. The NDBC has these too, but not which way their waves come from.
    Neracoos(&'static str),
    /// The coastal monitoring programmes of England, whose buoys measure the water too.
    Coastal(&'static str),
}

use Airport::{Awc, Nws};
use Buoy::{Coastal, Ndbc, Neracoos};
use Gauge::{Agency, Noaa};

#[derive(Debug)]
pub struct Site {
    /// As in `PLACES` of tidepool-sim.
    pub key: &'static str,
    airport: Airport,
    gauge: Gauge,
    /// A station of the Geological Survey for the temperature of the water, where that at the gauge
    /// is another one than in the pool. The gauge stands in when it is silent.
    pub(crate) thermometer: Option<&'static str>,
    /// None where the sea does not get in. After the first are those that stand in when it is silent.
    pub(crate) buoys: &'static [Buoy],
    /// The version of the page's simulation that can follow the readings written now. Raise it when
    /// the pool starts to live by something new in them: a page that is older would leave that out,
    /// and work out another pool than everyone else.
    pub needs: i32,
}

/// Westerly airport is 6 miles west of the pond, and Montauk 24 miles southwest. No gauge in the
/// pond has published data. The water in Wickford Harbor, 21 miles northeast, is as shallow and
/// sheltered, so it warms up and cools down as the pond does.
pub static QUONNIE: Site = Site {
    key: "quonnie",
    airport: Nws("KWST"),
    gauge: Noaa("8510560"),
    thermometer: Some("413413071270400"),
    buoys: &[],
    needs: 1,
};

/// The gauge is in Monterey's harbor, 3 miles from the pool, and the airport is 6 miles away. The
/// buoy is over Monterey Canyon, 9 miles north, where the swell comes in from the open sea.
pub static MONTEREY: Site = Site {
    key: "monterey",
    airport: Nws("KMRY"),
    gauge: Noaa("9413450"),
    thermometer: None,
    buoys: &[Ndbc("46236")],
    needs: 2,
};

/// The gauge and the airport are in Kaneohe Bay, on the same side of the island as the pool. The buoy
/// is off Mokapu Point, about 7 miles north, in the open sea that the trade winds blow over.
pub static OAHU: Site = Site {
    key: "oahu",
    airport: Nws("PHNG"),
    gauge: Noaa("1612480"),
    thermometer: None,
    buoys: &[Ndbc("51202")],
    needs: 3,
};

/// The gauge is in Bar Harbor, 6 miles from the pool, and the airport is 13 miles northwest. The
/// first buoy is on the Eastern Maine Shelf, 14 miles south. The other is off Monhegan Island, 70
/// miles southwest, where the waves are much the same.
pub static BAR_HARBOR: Site = Site {
    key: "bar-harbor",
    airport: Nws("KBHB"),
    gauge: Noaa("8413320"),
    thermometer: None,
    buoys: &[Neracoos("I01"), Neracoos("E01")],
    needs: 4,
};

/// The airfield at Culdrose is 3 miles east of the pool, and the gauge in Newlyn 10 miles west. The
/// first buoy is a mile and a half off the pool. The other is off Penzance, in the shelter of the
/// bay, where the waves are lower and the water is nearly as warm.
pub static PORTHLEVEN: Site = Site {
    key: "porthleven",
    airport: Awc("EGDR"),
    gauge: Agency("E72224-level-tidal_level-Mean-15_min-m"),
    thermometer: None,
    buoys: &[Coastal("107"), Coastal("75")],
    needs: 8,
};

pub static SITES: [&Site; 5] = [&QUONNIE, &MONTEREY, &OAHU, &BAR_HARBOR, &PORTHLEVEN];

/// What was measured before that says little about the present.
const OLDEST: SignedDuration = SignedDuration::from_hours(3);
/// How many of the gauge's levels are taken together. A single one is off by a few centimeters when
/// there are waves. Those of NOAA are 6 minutes apart, and those of the Environment Agency 15.
const LEVELS: usize = 5;
const AGENCY_LEVELS: usize = 3;

/// Whether what was measured then says something about the present.
pub(crate) fn is_fresh(at: Timestamp, now: Timestamp) -> bool {
    at <= now && now.duration_since(at) < OLDEST
}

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
    /// None where the water of the place is always measured, unless that is a thermometer's.
    pub station: Option<&'static str>,
}

/// In millimeters above mean lower low water, or in England above chart datum.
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
    /// The report as the airport sent it.
    #[serde(default)]
    raw_message: Option<String>,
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
pub(crate) fn covered<'a>(amounts: impl IntoIterator<Item = &'a str>) -> Option<i32> {
    let share = |amount| match amount {
        "CLR" | "SKC" | "NCD" | "NSC" | "CAVOK" => Some(0),
        "FEW" => Some(19),
        "SCT" => Some(44),
        "BKN" => Some(75),
        "OVC" | "VV" | "OVX" => Some(100),
        _ => None,
    };
    amounts.into_iter().filter_map(share).max()
}

/// How fast the wind is, how fast its gusts are, and where it comes from.
type Wind = (i32, Option<i32>, Option<i32>);

/// The wind in a report, such as `05016G31KT`: from 50 degrees, 16 knots, and gusts of 31.
fn wind_in(report: &str) -> Option<Wind> {
    let knots = |digits: &str| {
        let fits = matches!(digits.len(), 2 | 3) && digits.bytes().all(|b| b.is_ascii_digit());
        let speed: f64 = fits.then(|| digits.parse().ok())??;
        Some((speed * 18.52).round() as i32).filter(|speed| *speed <= 4000)
    };
    // What follows are remarks, in which there are older winds.
    let report = report.split(" RMK").next()?;
    report.split_whitespace().find_map(|word| {
        let (from, speeds) = word.strip_suffix("KT")?.split_at_checked(3)?;
        let from = match from {
            "VRB" => None,
            degrees => Some(
                degrees
                    .parse()
                    .ok()
                    .filter(|from| (0..=360).contains(from))?,
            ),
        };
        match speeds.split_once('G') {
            Some((speed, gust)) => Some((knots(speed)?, Some(knots(gust)?), from)),
            None => Some((knots(speeds)?, None, from)),
        }
    })
}

/// The wind of an observation. For some airports it is often only in the report.
fn wind_of(o: &Observation) -> Option<Wind> {
    let gust = whole(&o.wind_gust, "km_h-1", 10.0, (0, 4000));
    match whole(&o.wind_speed, "km_h-1", 10.0, (0, 3000)) {
        Some(speed) => {
            let from = whole(&o.wind_direction, "degree_(angle)", 1.0, (0, 360));
            Some((speed, gust, from))
        }
        None => wind_in(o.raw_message.as_deref()?),
    }
}

impl Observations {
    fn read(self) -> Vec<Weather> {
        let read = |Feature { properties: o }: Feature| {
            let wind = wind_of(&o);
            let layers = o.cloud_layers.iter().flatten();
            Weather {
                at: o.timestamp,
                air: whole(&o.temperature, "degC", 10.0, (-500, 500)),
                wind: wind.map(|(speed, ..)| speed),
                gust: wind.and_then(|(_, gust, _)| gust),
                wind_from: wind.and_then(|(.., from)| from),
                cloud: covered(layers.map(|layer| layer.amount.as_str())),
                humidity: whole(&o.relative_humidity, "percent", 1.0, (0, 100)),
                pressure: whole(&o.sea_level_pressure, "Pa", 0.1, (8500, 11000)),
                sky: o.text_description.filter(|text| !text.is_empty()),
            }
        };
        self.features.into_iter().map(read).collect()
    }
}

/// The latest of each, as one of them can be missing from a report.
fn latest_of(mut all: Vec<Weather>, now: Timestamp) -> Option<Weather> {
    all.retain(|w| is_fresh(w.at, now));
    all.sort_by_key(|w| std::cmp::Reverse(w.at));
    let main = all.iter().find(|w| w.wind.is_some() || w.air.is_some())?;
    // The gusts and the direction are those of the same report as the wind.
    let wind = all.iter().find(|w| w.wind.is_some());
    Some(Weather {
        at: main.at,
        sky: all.iter().find_map(|w| w.sky.clone()),
        air: all.iter().find_map(|w| w.air),
        wind: wind.and_then(|w| w.wind),
        gust: wind.and_then(|w| w.gust),
        wind_from: wind.and_then(|w| w.wind_from),
        cloud: all.iter().find_map(|w| w.cloud),
        humidity: all.iter().find_map(|w| w.humidity),
        pressure: all.iter().find_map(|w| w.pressure),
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
            (fits && is_fresh(at, now)).then_some((at, value as i32))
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
    let levels = levels.latest(1000.0, range, now);
    let tide = |at| Some(predicted.iter().find(|(t, _)| *t == at)?.1);
    compared(levels, tide, LEVELS)
}

/// The latest level, with how far it is from the `tide` taken as the mean of the last `count`.
fn compared(
    levels: Vec<(Timestamp, i32)>,
    tide: impl Fn(Timestamp) -> Option<i32>,
    count: usize,
) -> Option<Sea> {
    let both: Vec<(Timestamp, i32, i32)> = levels
        .into_iter()
        .filter_map(|(at, level)| Some((at, level, tide(at)?)))
        .take(count)
        .collect();
    let (at, _, predicted) = *both.first()?;
    let above: i32 = both.iter().map(|(_, level, tide)| level - tide).sum();
    Some(Sea {
        at,
        level: predicted + above / both.len() as i32,
        predicted,
    })
}

// ---------------------------------------------------------------------------
// The Geological Survey
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct Latest {
    features: Vec<Measured>,
}

#[derive(Deserialize)]
struct Measured {
    properties: Degrees,
}

#[derive(Deserialize)]
struct Degrees {
    time: Timestamp,
    /// None while the instrument is out of order.
    value: Option<String>,
    unit_of_measure: Option<String>,
}

/// The latest temperature of the water at a station, in 0.1 C.
fn degrees_of(all: Latest, now: Timestamp) -> Option<(Timestamp, i32)> {
    let read = |Measured { properties }: Measured| {
        let at = properties.time;
        let degrees: f64 = properties.value?.parse().ok()?;
        let fits = (-5.0..=40.0).contains(&degrees)
            && properties.unit_of_measure.as_deref() == Some("degC");
        (is_fresh(at, now) && fits).then(|| (at, (degrees * 10.0).round() as i32))
    };
    all.features.into_iter().filter_map(read).max()
}

// ---------------------------------------------------------------------------
// The buoys
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub struct Waves {
    pub at: Timestamp,
    /// The significant height, in centimeters.
    pub height: i32,
    /// Degrees.
    pub from: Option<i32>,
    /// None for the first buoy of the place.
    pub station: Option<&'static str>,
}

impl Waves {
    /// `height` in meters. Nothing when it is old or could not be right.
    pub(crate) fn new(
        at: Timestamp,
        height: f64,
        from: Option<f64>,
        now: Timestamp,
    ) -> Option<Self> {
        let height = (height * 100.0).round();
        (is_fresh(at, now) && (0.0..=2500.0).contains(&height)).then(|| Self {
            at,
            height: height as i32,
            from: from
                .map(f64::round)
                .filter(|from| (0.0..=360.0).contains(from))
                .map(|from| from as i32),
            station: None,
        })
    }
}

/// What a buoy of NERACOOS measured: a line each for the names, the units, and every time, with
/// `NaN` for what is missing.
fn waves_in(lines: &str, now: Timestamp) -> Option<Waves> {
    let read = |line: &str| {
        let mut parts = line.split(',');
        let at = parts.next()?.parse().ok()?;
        let height = parts.next()?.parse().ok()?;
        Waves::new(at, height, parts.next()?.parse().ok(), now)
    };
    lines.lines().filter_map(read).max_by_key(|waves| waves.at)
}

/// The latest waves in a table of the NDBC, whose first line names the columns, the second has
/// their units, and `MM` stands for what is missing.
fn waves_of(table: &str, now: Timestamp) -> Option<Waves> {
    let mut lines = table.lines();
    let names: Vec<&str> = lines
        .next()?
        .trim_start_matches('#')
        .split_whitespace()
        .collect();
    let read = |line: &str| {
        let words: Vec<&str> = line.split_whitespace().collect();
        let word = |name: &str| words.get(names.iter().position(|n| *n == name)?).copied();
        let part = |name: &str| word(name)?.parse::<i8>().ok();
        let day = DateTime::new(
            word("YY")?.parse().ok()?,
            part("MM")?,
            part("DD")?,
            part("hh")?,
            part("mm")?,
            0,
            0,
        );
        let at = day.ok()?.to_zoned_datetime(TimeZone::UTC).ok()?.timestamp();
        let height = word("WVHT")?.parse().ok()?;
        let from = word("MWD").and_then(|from| from.parse().ok());
        Waves::new(at, height, from, now)
    };
    lines
        .filter(|line| !line.starts_with('#'))
        .filter_map(read)
        .max_by_key(|waves| waves.at)
}

impl Resources {
    async fn fetch<T: DeserializeOwned>(&self, url: &str) -> Option<T> {
        let answer = async {
            let response = self.http.get(url).send().await?.error_for_status()?;
            response.json::<T>().await
        };
        trace::upstream(&trace::host(url), answer)
            .await
            .inspect_err(|e| tracing::warn!("tidepool: {e}"))
            .ok()
    }

    async fn series(&self, gauge: &str, product: &str) -> Option<Series> {
        let url = format!(
            "{}?station={gauge}&product={product}&range=3&datum=MLLW&units=metric\
             &time_zone=gmt&format=json",
            self.config.gauge_url
        );
        self.fetch(&url).await
    }

    pub async fn weather(&self, site: &Site, now: Timestamp) -> Option<Weather> {
        let all = match site.airport {
            Nws(airport) => {
                let url = format!(
                    "{}/stations/{airport}/observations?limit=12",
                    self.config.weather_url
                );
                self.fetch::<Observations>(&url).await?.read()
            }
            Awc(airport) => {
                let url = format!(
                    "{}?ids={airport}&format=json&hours={}",
                    self.config.metar_url,
                    OLDEST.as_hours()
                );
                let all: Vec<Report> = self.fetch(&url).await?;
                all.into_iter().filter_map(Report::read).collect()
            }
        };
        latest_of(all, now)
    }

    async fn thermometer(&self, station: &str, now: Timestamp) -> Option<(Timestamp, i32)> {
        let url = format!(
            "{}/collections/latest-continuous/items?f=json&skipGeometry=true\
             &properties=time,value,unit_of_measure&parameter_code=00010\
             &monitoring_location_id=USGS-{station}",
            self.config.usgs_url
        );
        degrees_of(self.fetch(&url).await?, now)
    }

    pub async fn water(&self, site: &Site, now: Timestamp) -> Option<Water> {
        if let Some(station) = site.thermometer {
            if let Some((at, degrees)) = self.thermometer(station, now).await {
                return Some(Water {
                    at,
                    degrees,
                    station: Some(station),
                });
            }
        }
        let Noaa(gauge) = site.gauge else {
            return self.water_at_buoys(site, now).await;
        };
        let all = self.series(gauge, "water_temperature").await?;
        let (at, degrees) = *all.latest(10.0, (-50, 400), now).first()?;
        Some(Water {
            at,
            degrees,
            station: None,
        })
    }

    /// From the first buoy that has any.
    async fn water_at_buoys(&self, site: &Site, now: Timestamp) -> Option<Water> {
        for (i, buoy) in site.buoys.iter().enumerate() {
            let Coastal(station) = buoy else { continue };
            let record = self.record(station).await;
            if let Some((at, degrees)) = record.and_then(|record| record.water(now)) {
                return Some(Water {
                    at,
                    degrees,
                    station: (i > 0).then_some(*station),
                });
            }
        }
        None
    }

    pub async fn sea(&self, site: &Site, now: Timestamp) -> Option<Sea> {
        match site.gauge {
            Noaa(gauge) => {
                let (levels, predictions) = tokio::join!(
                    self.series(gauge, "water_level"),
                    self.series(gauge, "predictions")
                );
                sea_of(&levels?, &predictions?, now)
            }
            Agency(gauge) => {
                // Three hours of levels. Asking for those since a time takes them ten times as long.
                let url = format!(
                    "{}/id/measures/{gauge}/readings?_sorted&_limit=12",
                    self.config.agency_url
                );
                let levels: Levels = self.fetch(&url).await?;
                // Nobody gives away a prediction, so it is the tide that the pool goes by.
                let place = PLACES.into_iter().find(|place| place.key == site.key)?;
                let tide = Tide::outside(place, now.as_second() as f64);
                let predicted = |at: Timestamp| {
                    let level = tide.at(at.as_second() as f64);
                    Some((level * 1000.0).round() as i32)
                };
                compared(levels.latest(now), predicted, AGENCY_LEVELS)
            }
        }
    }

    async fn text(&self, url: &str) -> Option<String> {
        let answer = async {
            let response = self.http.get(url).send().await?.error_for_status()?;
            response.text().await
        };
        trace::upstream(&trace::host(url), answer)
            .await
            .inspect_err(|e| tracing::warn!("tidepool: {e}"))
            .ok()
    }

    /// From the first buoy that has any. Nothing where the sea does not get in.
    pub async fn waves(&self, site: &Site, now: Timestamp) -> Option<Waves> {
        for (i, buoy) in site.buoys.iter().enumerate() {
            let (station, waves) = match buoy {
                Ndbc(station) => {
                    let url = format!("{}/{station}.txt", self.config.buoy_url);
                    let table = self.text(&url).await;
                    (station, table.and_then(|table| waves_of(&table, now)))
                }
                Neracoos(station) => {
                    // It answers with 404 when there is nothing since then.
                    let url = format!(
                        "{}/{station}_waves.csv?time,significant_wave_height,mean_wave_direction\
                         &time%3E={}",
                        self.config.neracoos_url,
                        (now - OLDEST).strftime("%Y-%m-%dT%H:%M:%SZ")
                    );
                    let lines = self.text(&url).await;
                    (station, lines.and_then(|lines| waves_in(&lines, now)))
                }
                Coastal(station) => {
                    let record = self.record(station).await;
                    (station, record.and_then(|record| record.waves(now)))
                }
            };
            if let Some(waves) = waves {
                let station = (i > 0).then_some(*station);
                return Some(Waves { station, ..waves });
            }
        }
        None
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
        let all: Observations = from_value(json!({ "features": features })).unwrap();
        latest_of(all.read(), now())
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

    #[test]
    fn the_wind_can_be_in_the_report_alone() {
        for (report, wind) in [
            (
                "KBHB 290556Z AUTO 05016G31KT 7SM",
                Some((296, Some(574), Some(50))),
            ),
            ("KBHB 290556Z 00000KT 10SM CLR", Some((0, None, Some(0)))),
            ("KBHB 290556Z VRB04KT 10SM", Some((74, None, None))),
            ("KBHB 290556Z 270102KT 10SM", Some((1889, None, Some(270)))),
            ("KBHB 290556Z AUTO 7SM RMK AO2 05016KT", None),
            ("KBHB /////KT 40516KT 0501KT 05016GKT é1KT KT", None),
            ("", None),
        ] {
            assert_eq!(wind_in(report), wind, "{report}");
        }

        let mut bare = observation("27T00:53", json!(6), json!(null), json!([]));
        let before = observation("26T23:53", json!(6.7), json!(9), json!([]));
        let read = weather(vec![bare.clone(), before.clone()]).unwrap();
        assert_eq!((read.wind, read.wind_from), (Some(90), Some(240)));
        bare["properties"]["rawMessage"] = json!("KBHB 270053Z AUTO 05016G31KT 7SM");
        let read = weather(vec![bare, before]).unwrap();
        let wind = (read.wind, read.gust, read.wind_from);
        assert_eq!(wind, (Some(296), Some(574), Some(50)));
    }

    #[test]
    fn waves_come_from_the_university_of_maine_too() {
        let lines = "\
time,significant_wave_height,mean_wave_direction
UTC,m,degree
2026-12-27T00:00:00Z,4.6001,116.61
2026-12-27T01:00:00Z,4.2837,NaN
2026-12-27T02:00:00Z,9.9,120
";
        let waves = waves_in(lines, now()).unwrap();
        assert_eq!(waves.at, "2026-12-27T01:00:00Z".parse().unwrap());
        assert_eq!((waves.height, waves.from), (428, None));
        let without = lines.replace("4.2837", "NaN");
        let waves = waves_in(&without, now()).unwrap();
        assert_eq!((waves.height, waves.from), (460, Some(117)));
        let later = now() + SignedDuration::from_hours(5);
        assert_eq!(waves_in(lines, later), None);
        for odd in ["", "<html>", "2026-12-27T01:00:00Z", "a,b,c"] {
            assert_eq!(waves_in(odd, now()), None);
        }
    }

    #[test]
    fn the_latest_waves_are_taken() {
        let table = "\
#YY  MM DD hh mm WDIR WSPD GST  WVHT   DPD   APD MWD   PRES  ATMP  WTMP  DEWP  VIS PTDY  TIDE
#yr  mo dy hr mn degT m/s  m/s     m   sec   sec degT   hPa  degC  degC  degC  nmi  hPa    ft
2026 12 27 01 56  MM   MM   MM   9.9    14   9.4 296     MM    MM  15.9    MM   MM   MM    MM
2026 12 27 01 26  MM   MM   MM    MM    MM    MM  MM     MM    MM  15.9    MM   MM   MM    MM
2026 12 27 00 56  MM   MM   MM   2.1    14   9.4 296     MM    MM  15.9    MM   MM   MM    MM
2026 12 27 00 26  MM   MM   MM   2.3    14   9.1 291     MM    MM  15.9    MM   MM   MM    MM
";
        let waves = waves_of(table, now()).unwrap();
        assert_eq!(waves.at, "2026-12-27T00:56:00Z".parse().unwrap());
        assert_eq!((waves.height, waves.from), (210, Some(296)));
        let no_way = table.replace("296", " MM");
        assert_eq!(waves_of(&no_way, now()).unwrap().from, None);
        let later = now() + SignedDuration::from_hours(5);
        assert_eq!(waves_of(table, later), None);
        for odd in ["", "<html>", "2026 12 27", "#YY MM\n2026 12\n"] {
            assert_eq!(waves_of(odd, now()), None);
        }
    }

    #[test]
    fn the_latest_temperature_is_taken() {
        let station = |rows: &[(&str, Value, &str)]| {
            let rows: Vec<_> = rows
                .iter()
                .map(|(time, value, unit)| {
                    json!({ "properties": {
                        "time": format!("2026-12-{time}:00+00:00"),
                        "value": value,
                        "unit_of_measure": unit,
                    }})
                })
                .collect();
            degrees_of(from_value(json!({ "features": rows })).unwrap(), now())
        };
        let at = |time: &str| time.parse::<Timestamp>().unwrap();
        let found = station(&[
            ("27T00:18", json!("8.84"), "degC"),
            ("27T00:48", json!("-0.3"), "degC"),
            ("27T01:48", json!(null), "degC"),
        ]);
        assert_eq!(found, Some((at("2026-12-27T00:48:00Z"), -3)));
        for wrong in [
            ("26T22:40", json!("8.8"), "degC"),
            ("27T01:55", json!("8.8"), "degC"),
            ("27T01:30", json!("47.8"), "degF"),
            ("27T01:30", json!("-999999"), "degC"),
            ("27T01:30", json!("Ice"), "degC"),
        ] {
            assert_eq!(station(std::slice::from_ref(&wrong)), None, "{wrong:?}");
        }
        assert_eq!(station(&[]), None);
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

    /// How far it is from the tide is the mean of the last few.
    #[test]
    fn the_sea_is_compared_with_a_tide_that_is_worked_out() {
        let at = |minutes| now() - SignedDuration::from_mins(minutes);
        let levels = vec![(at(5), 3300), (at(20), 3500), (at(35), 9000)];
        // It falls by a millimeter in a second: 3,300 and 4,200 at the first two.
        let tide = |t: Timestamp| Some(3000 + now().duration_since(t).as_secs() as i32);
        let sea = compared(levels, tide, 2).unwrap();
        assert_eq!((sea.at, sea.predicted), (at(5), 3300));
        assert_eq!(sea.level, 3300 - 350);
        assert_eq!(compared(vec![], tide, 2), None);
    }
}
