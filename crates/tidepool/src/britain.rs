//! What is measured around Porthleven (SIDE-13): the reports of an airfield, the Environment Agency's
//! tide gauge, and the buoys of the coastal monitoring programmes, by the rules that those have
//! (SIDE-14).

use common::trace;
use jiff::{civil::DateTime, tz::TimeZone, Timestamp};
use reqwest::{
    header::{HeaderValue, REFERER, RETRY_AFTER},
    redirect::Policy,
    StatusCode,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;
use tokio::sync::Mutex;

use crate::{
    sources::{covered, is_fresh, Waves, Weather},
    CcoKey, Resources,
};

// ---------------------------------------------------------------------------
// The airfield
// ---------------------------------------------------------------------------

/// A report from the Aviation Weather Center, which takes the codes in it apart.
#[derive(Deserialize)]
pub(crate) struct Report {
    /// Unix seconds.
    #[serde(rename = "obsTime")]
    at: i64,
    /// Whole degrees.
    temp: Option<f64>,
    #[serde(rename = "dewp")]
    dew: Option<f64>,
    /// Degrees, or `VRB`.
    #[serde(rename = "wdir")]
    wind_from: Option<Value>,
    /// Knots.
    #[serde(rename = "wspd")]
    wind: Option<f64>,
    #[serde(rename = "wgst")]
    gust: Option<f64>,
    /// hPa.
    #[serde(rename = "altim")]
    pressure: Option<f64>,
    /// What falls and what is in the air, such as `-RA BR`.
    #[serde(rename = "wxString")]
    weather: Option<String>,
    cover: Option<String>,
    #[serde(default)]
    clouds: Vec<Cloud>,
}

#[derive(Deserialize)]
struct Cloud {
    cover: String,
}

/// `value` as a whole number, if it could be right.
fn whole(value: Option<f64>, times: f64, range: (i32, i32)) -> Option<i32> {
    let value = (value? * times).round();
    let fits = value >= range.0.into() && value <= range.1.into();
    fits.then_some(value as i32)
}

/// By the formula of Magnus.
fn humidity(air: f64, dew: f64) -> f64 {
    let most = |degrees: f64| (17.625 * degrees / (243.04 + degrees)).exp();
    100.0 * most(dew) / most(air)
}

/// One code of a report in the words of the National Weather Service, which the pages go by: `-SHRA`
/// is "Light Rain Showers". None for what is only near, and for codes that say nothing about it.
fn in_words(code: &str) -> Option<String> {
    let (strength, code) = match code.split_at_checked(1)? {
        ("-", rest) => ("Light ", rest),
        ("+", rest) => ("Heavy ", rest),
        _ => ("", code),
    };
    let (kind, falls) = match code.split_at_checked(2)? {
        (kind @ ("SH" | "TS" | "FZ" | "BL" | "DR" | "MI" | "BC" | "PR"), falls) => (kind, falls),
        _ => ("", code),
    };
    let phrase = |what: &str| match kind {
        "SH" => format!("{strength}{what} Showers"),
        "FZ" => format!("{strength}Freezing {what}"),
        "BL" | "DR" => format!("Blowing {what}"),
        _ => format!("{strength}{what}"),
    };
    let falls: Vec<String> = falls
        .as_bytes()
        .chunks(2)
        .filter_map(|two| match two {
            b"RA" => Some("Rain"),
            b"DZ" => Some("Drizzle"),
            b"SN" => Some("Snow"),
            b"SG" => Some("Snow Grains"),
            b"PL" => Some("Ice Pellets"),
            b"GR" | b"GS" => Some("Hail"),
            b"BR" | b"FG" => Some("Fog/Mist"),
            b"HZ" => Some("Haze"),
            _ => None,
        })
        .map(phrase)
        .collect();
    let storm = (kind == "TS").then(|| "Thunderstorms".to_string());
    let all: Vec<String> = storm.into_iter().chain(falls).collect();
    (!all.is_empty()).then(|| all.join(" and "))
}

/// What falls, and otherwise how much of the sky the clouds cover.
fn sky(weather: Option<&str>, cloud: Option<i32>) -> Option<String> {
    let mut all: Vec<String> = Vec::new();
    for words in weather
        .unwrap_or("")
        .split_whitespace()
        .filter_map(in_words)
    {
        if !all.contains(&words) {
            all.push(words);
        }
    }
    if !all.is_empty() {
        return Some(all.join(" and "));
    }
    let words = match cloud? {
        0 => "Clear",
        1..=25 => "Mostly Clear",
        26..=50 => "Partly Cloudy",
        51..=87 => "Mostly Cloudy",
        _ => "Cloudy",
    };
    Some(words.into())
}

impl Report {
    /// None when its time could not be one.
    pub(crate) fn read(self) -> Option<Weather> {
        let layers = self.clouds.iter().map(|cloud| cloud.cover.as_str());
        // Without layers it is in `cover` that the sky is clear, or that it can't be seen.
        let cloud = covered(layers).or_else(|| covered(self.cover.as_deref()));
        // In 0.1 km/h.
        let wind = whole(self.wind, 18.52, (0, 3000));
        let from = self.wind_from.as_ref().and_then(Value::as_f64);
        let humid = self.temp.zip(self.dew).map(|(air, dew)| humidity(air, dew));
        Some(Weather {
            at: Timestamp::from_second(self.at).ok()?,
            sky: sky(self.weather.as_deref(), cloud),
            air: whole(self.temp, 10.0, (-500, 500)),
            wind,
            gust: wind.and_then(|_| whole(self.gust, 18.52, (0, 4000))),
            wind_from: wind.and_then(|_| whole(from, 1.0, (0, 360))),
            cloud,
            humidity: whole(humid, 1.0, (0, 100)),
            pressure: whole(self.pressure, 10.0, (8500, 11000)),
        })
    }
}

// ---------------------------------------------------------------------------
// The tide gauge
// ---------------------------------------------------------------------------

/// The levels at a gauge of the Environment Agency, one for every 15 minutes.
#[derive(Deserialize)]
pub(crate) struct Levels {
    items: Vec<Level>,
}

#[derive(Deserialize)]
struct Level {
    #[serde(rename = "dateTime")]
    at: Timestamp,
    /// Meters above chart datum. Now and then there are two in place of one.
    value: Value,
}

impl Levels {
    /// In millimeters, with the latest first.
    pub(crate) fn latest(self, now: Timestamp) -> Vec<(Timestamp, i32)> {
        let read = |level: Level| {
            let height = whole(level.value.as_f64(), 1000.0, (-5000, 10_000))?;
            is_fresh(level.at, now).then_some((level.at, height))
        };
        let mut all: Vec<_> = self.items.into_iter().filter_map(read).collect();
        all.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
        all
    }
}

// ---------------------------------------------------------------------------
// The buoys
// ---------------------------------------------------------------------------

/// A buoy measures once in this time, so it is not asked more often, over all servers.
const EVERY: Duration = Duration::from_secs(30 * 60);
/// How long nothing is asked for after they said that they have too much to do.
const BUSY: Duration = Duration::from_secs(3600);
/// And after they refused the key.
const REFUSED: Duration = Duration::from_secs(24 * 3600);
/// The least and the most to wait when they say for how long.
const WAIT: (u64, u64) = (60, 24 * 3600);
/// For how many seconds a server waits for the answer that another one is getting.
const PATIENCE: i32 = 20;
/// The row of `asked` that stands for all of their buoys.
const ALL: &str = "cco";

#[derive(Deserialize)]
struct Buoys {
    features: Vec<Buoy>,
}

#[derive(Deserialize)]
struct Buoy {
    properties: Record,
}

/// What a buoy measured last, as they send it: numbers are text, and `date` is in GMT.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub(crate) struct Record {
    id: String,
    date: Option<String>,
    /// The significant height in meters.
    hs: Option<String>,
    /// The way that the waves with the most energy come from.
    pdir: Option<String>,
    /// The temperature of the water.
    sst: Option<String>,
    /// Empty until their monthly check, and after it what they found.
    #[serde(rename = "QCflag")]
    flag: Option<Value>,
}

impl Record {
    /// When it was measured, if that says something about the present.
    fn at(&self, now: Timestamp) -> Option<Timestamp> {
        let time = DateTime::strptime("%Y%m%d#%H%M%S", self.date.as_deref()?).ok()?;
        let at = time.to_zoned_datetime(TimeZone::UTC).ok()?.timestamp();
        is_fresh(at, now).then_some(at)
    }

    /// Whether their check found one of these.
    fn has(&self, flags: &[i64]) -> bool {
        let flag = self.flag.as_ref().and_then(|flag| match flag {
            Value::String(text) => text.trim().parse().ok(),
            other => other.as_i64(),
        });
        flag.is_some_and(|flag: i64| flags.contains(&flag))
    }

    pub(crate) fn waves(&self, now: Timestamp) -> Option<Waves> {
        let height = number(&self.hs).filter(|_| !self.has(&[1, 6, 7, 9]))?;
        let from = number(&self.pdir).filter(|_| !self.has(&[3]));
        Waves::new(self.at(now)?, height, from, now)
    }

    /// In 0.1 C.
    pub(crate) fn water(&self, now: Timestamp) -> Option<(Timestamp, i32)> {
        let degrees = number(&self.sst).filter(|_| !self.has(&[8, 9]));
        Some((self.at(now)?, whole(degrees, 10.0, (-20, 300))?))
    }
}

/// 9999 stands for nothing.
fn number(text: &Option<String>) -> Option<f64> {
    let number: f64 = text.as_deref()?.trim().parse().ok()?;
    (number < 9999.0).then_some(number)
}

/// How long to ask for nothing after this status.
fn pause_after(status: StatusCode, wait: Option<&HeaderValue>) -> Option<Duration> {
    match status {
        StatusCode::SERVICE_UNAVAILABLE => Some(BUSY),
        StatusCode::TOO_MANY_REQUESTS => {
            let seconds = wait.and_then(|wait| wait.to_str().ok()?.trim().parse().ok());
            let seconds = seconds.unwrap_or(WAIT.0).clamp(WAIT.0, WAIT.1);
            Some(Duration::from_secs(seconds))
        }
        _ => is_refusal(status).then_some(REFUSED),
    }
}

/// Whether they don't know the key, or not from the site that was named.
fn is_refusal(status: StatusCode) -> bool {
    matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN)
}

/// What asking them takes.
pub(crate) struct Coastal {
    /// It follows no redirect, as the key would go along to wherever that leads.
    http: reqwest::Client,
    /// The waves and the water of a reading want the same record at the same time.
    one: Mutex<()>,
}

impl Coastal {
    pub(crate) fn new(http: reqwest::ClientBuilder) -> reqwest::Result<Self> {
        Ok(Self {
            http: http.redirect(Policy::none()).build()?,
            one: Mutex::default(),
        })
    }
}

impl Resources {
    /// The last record of a buoy of the coastal monitoring programmes. It is asked for when no server
    /// has done so for half an hour, and otherwise it is the one that the last answer had.
    pub(crate) async fn record(&self, station: &str) -> Option<Record> {
        if self.config.cco_keys.is_empty() {
            return None;
        }
        let _one = self.coastal.one.lock().await;
        let found = async {
            if self.may_ask(station).await? {
                let answer = self.ask(station).await;
                self.answered(station, &answer).await?;
            }
            self.answer(station).await
        };
        found
            .await
            .inspect_err(|e: &sqlx::Error| tracing::error!("tidepool: {e}"))
            .ok()?
    }

    /// True for the one server that is to ask a buoy now. The database's clock decides.
    async fn may_ask(&self, station: &str) -> sqlx::Result<bool> {
        let done = sqlx::query(
            "INSERT INTO asked (what, asked_at, again)
             SELECT $1, now(), now() + make_interval(secs => $3)
             WHERE NOT EXISTS (SELECT 1 FROM asked WHERE what = $2 AND again > now())
             ON CONFLICT (what) DO UPDATE
                 SET asked_at = excluded.asked_at, again = excluded.again
                 WHERE asked.again <= now()",
        )
        .bind(row(station))
        .bind(ALL)
        .bind(EVERY.as_secs_f64())
        .execute(&self.db)
        .await?;
        Ok(done.rows_affected() == 1)
    }

    /// Asks with the first key, and with the next one when they refuse it.
    async fn ask(&self, station: &str) -> Option<Record> {
        let url = format!(
            "{}/observations/waves/latest.geojson?sensor={station}",
            self.config.cco_url
        );
        let mut keys = self.config.cco_keys.iter().peekable();
        while let Some(CcoKey { key, site }) = keys.next() {
            // The key goes nowhere but into this header, and not into a log line from there.
            let Ok(mut secret) = HeaderValue::from_str(key) else {
                tracing::error!("tidepool: the key for {site} can't be sent in a header");
                continue;
            };
            secret.set_sensitive(true);
            let request = self.coastal.http.get(&url);
            let request = request.header("X-API-Key", secret).header(REFERER, *site);
            let is_last = keys.peek().is_none();
            let answer = async {
                let response = request.send().await?;
                let status = response.status();
                if is_refusal(status) {
                    tracing::error!(
                        "tidepool: the coastal monitoring programmes refused the key for {site}: {status}"
                    );
                    if !is_last {
                        return Ok(None);
                    }
                }
                if let Some(pause) = pause_after(status, response.headers().get(RETRY_AFTER)) {
                    self.pause(status, pause).await;
                }
                response.error_for_status()?.json::<Buoys>().await.map(Some)
            };
            let answer = trace::upstream(&trace::host(&url), answer)
                .await
                .inspect_err(|e: &reqwest::Error| tracing::warn!("tidepool: {e}"))
                .ok()?;
            if let Some(buoys) = answer {
                let mut records = buoys.features.into_iter().map(|buoy| buoy.properties);
                return records.find(|record| record.id == station);
            }
        }
        None
    }

    /// Asks for no buoy for some time.
    async fn pause(&self, status: StatusCode, pause: Duration) {
        let minutes = pause.as_secs() / 60;
        tracing::warn!("tidepool: no buoy is asked for {minutes} minutes: {status}");
        let done = sqlx::query(
            "INSERT INTO asked (what, asked_at, again)
             VALUES ($1, now(), now() + make_interval(secs => $2))
             ON CONFLICT (what) DO UPDATE
                 SET asked_at = excluded.asked_at, again = greatest(asked.again, excluded.again)",
        )
        .bind(ALL)
        .bind(pause.as_secs_f64())
        .execute(&self.db)
        .await;
        if let Err(e) = done {
            tracing::error!("tidepool: {e}");
        }
    }

    /// Keeps the answer for the other servers. The one before stays when there is none.
    async fn answered(&self, station: &str, answer: &Option<Record>) -> sqlx::Result<()> {
        sqlx::query(
            "UPDATE asked SET answered_at = now(), answer = coalesce($2, answer) WHERE what = $1",
        )
        .bind(row(station))
        .bind(answer.as_ref().map(sqlx::types::Json))
        .execute(&self.db)
        .await?;
        Ok(())
    }

    /// The last answer. While another server is getting one, that is waited for.
    async fn answer(&self, station: &str) -> sqlx::Result<Option<Record>> {
        for _ in 0..PATIENCE {
            let found: Option<(Option<sqlx::types::Json<Record>>, bool)> = sqlx::query_as(
                "SELECT answer, asked_at > now() - make_interval(secs => $2)
                     AND coalesce(answered_at < asked_at, true)
                 FROM asked WHERE what = $1",
            )
            .bind(row(station))
            .bind(f64::from(PATIENCE))
            .fetch_optional(&self.db)
            .await?;
            match found {
                Some((_, true)) => tokio::time::sleep(Duration::from_secs(1)).await,
                Some((answer, false)) => return Ok(answer.map(|record| record.0)),
                None => return Ok(None),
            }
        }
        Ok(None)
    }
}

/// A buoy's row in `asked`.
fn row(station: &str) -> String {
    format!("{ALL} {station}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json};

    fn now() -> Timestamp {
        "2026-12-31T13:40:00Z".parse().unwrap()
    }

    fn report(changes: Value) -> Weather {
        let mut all = json!({
            "icaoId": "EGDR", "obsTime": 1_798_723_200, "temp": 8, "dewp": 2, "wdir": 300,
            "wspd": 23, "wgst": 33, "visib": "6+", "altim": 1005, "cover": "SCT",
            "rawOb": "METAR EGDR 311320Z AUTO 30023G33KT 9999 // FEW035/// SCT042/// 08/02 Q1005",
            "clouds": [{ "cover": "FEW", "base": 3500 }, { "cover": "SCT", "base": 4200 }],
        });
        for (name, value) in changes.as_object().unwrap() {
            all[name] = value.clone();
        }
        from_value::<Report>(all).unwrap().read().unwrap()
    }

    #[test]
    fn a_report_is_read() {
        let read = report(json!({}));
        assert_eq!(read.at, "2026-12-31T13:20:00Z".parse().unwrap());
        assert_eq!(read.sky.as_deref(), Some("Partly Cloudy"));
        assert_eq!((read.air, read.humidity), (Some(80), Some(66)));
        // 23 and 33 knots.
        let wind = (read.wind, read.gust, read.wind_from);
        assert_eq!(wind, (Some(426), Some(611), Some(300)));
        assert_eq!((read.cloud, read.pressure), (Some(44), Some(10050)));
    }

    #[test]
    fn what_a_report_lacks_is_left_out() {
        let read = report(json!({
            "wdir": "VRB", "wgst": null, "dewp": null, "altim": 101, "clouds": [], "cover": null,
        }));
        assert_eq!(
            (read.wind, read.gust, read.wind_from),
            (Some(426), None, None)
        );
        assert_eq!((read.humidity, read.pressure), (None, None));
        assert_eq!((read.cloud, read.sky), (None, None));
        let read = report(json!({ "wspd": null, "temp": 712 }));
        assert_eq!((read.wind, read.gust, read.wind_from), (None, None, None));
        assert_eq!(read.air, None);
    }

    #[test]
    fn the_sky_is_in_the_words_of_the_other_places() {
        for (codes, cover, words) in [
            (None, "CLR", "Clear"),
            (None, "FEW", "Mostly Clear"),
            (None, "BKN", "Mostly Cloudy"),
            (None, "OVC", "Cloudy"),
            (Some("-RA"), "OVC", "Light Rain"),
            (Some("RA DZ"), "OVC", "Rain and Drizzle"),
            (Some("+DZ BR"), "OVC", "Heavy Drizzle and Fog/Mist"),
            (Some("BR FG"), "OVC", "Fog/Mist"),
            (Some("-SHRA"), "BKN", "Light Rain Showers"),
            (Some("+TSRA"), "BKN", "Thunderstorms and Heavy Rain"),
            (Some("TS"), "BKN", "Thunderstorms"),
            (Some("-RASN"), "OVC", "Light Rain and Light Snow"),
            (Some("FZFG"), "OVC", "Freezing Fog/Mist"),
            // Only near, or not known.
            (Some("VCSH"), "OVC", "Cloudy"),
            (Some("// é ZZ"), "OVC", "Cloudy"),
        ] {
            let clouds = if cover == "CLR" {
                json!([])
            } else {
                json!([{ "cover": cover }])
            };
            let read = report(json!({ "wxString": codes, "cover": cover, "clouds": clouds }));
            assert_eq!(read.sky.as_deref(), Some(words), "{codes:?} {cover}");
        }
    }

    #[test]
    fn the_latest_levels_come_first() {
        let levels: Levels = from_value(json!({ "items": [
            { "dateTime": "2026-12-31T13:15:00Z", "value": 3.457 },
            { "dateTime": "2026-12-31T13:30:00Z", "value": 3.276 },
            { "dateTime": "2026-12-31T13:00:00Z", "value": [3.6, 3.7] },
            { "dateTime": "2026-12-31T12:45:00Z", "value": 99.0 },
            { "dateTime": "2026-12-31T13:45:00Z", "value": 3.102 },
            { "dateTime": "2026-12-31T09:00:00Z", "value": 3.1 },
        ]}))
        .unwrap();
        let at = |time: &str| time.parse::<Timestamp>().unwrap();
        assert_eq!(
            levels.latest(now()),
            [
                (at("2026-12-31T13:30:00Z"), 3276),
                (at("2026-12-31T13:15:00Z"), 3457)
            ]
        );
    }

    fn record(changes: Value) -> Record {
        let mut all = json!({
            "id": "107", "sensor": "Porthleven", "date": "20261231#130000", "hs": "1.990",
            "hmax": "2.930", "sst": "11.850", "pdir": "247.500", "QCflag": null,
        });
        for (name, value) in changes.as_object().unwrap() {
            all[name] = value.clone();
        }
        from_value(all).unwrap()
    }

    #[test]
    fn a_record_is_read() {
        let read = record(json!({}));
        let at = "2026-12-31T13:00:00Z".parse().unwrap();
        let waves = read.waves(now()).unwrap();
        assert_eq!((waves.at, waves.height, waves.from), (at, 199, Some(248)));
        assert_eq!(read.water(now()), Some((at, 119)));
        // It is the same after a time in the database.
        let kept: Record = from_value(serde_json::to_value(&read).unwrap()).unwrap();
        assert_eq!(kept.water(now()), Some((at, 119)));
    }

    #[test]
    fn a_record_that_is_old_or_wrong_says_nothing() {
        for date in [
            json!("20261231#100000"),
            json!("20261231#150000"),
            json!(null),
            json!("31/12/2026"),
        ] {
            let read = record(json!({ "date": date }));
            assert!(read.waves(now()).is_none() && read.water(now()).is_none());
        }
        let odd = record(json!({ "hs": "9999", "sst": "9999.0", "pdir": "9999" }));
        assert!(odd.waves(now()).is_none() && odd.water(now()).is_none());
        let odd = record(json!({ "hs": "31.0", "sst": "31.5" }));
        assert!(odd.waves(now()).is_none() && odd.water(now()).is_none());
        let odd = record(json!({ "hs": "", "sst": null, "pdir": "x" }));
        assert!(odd.waves(now()).is_none() && odd.water(now()).is_none());
    }

    /// Whether there are waves, whether they have a direction, and whether there is a temperature.
    #[test]
    fn their_check_counts_when_there_is_one() {
        for (flag, left) in [
            (json!("0"), (true, true, true)),
            (json!(""), (true, true, true)),
            (json!("1"), (false, false, true)),
            (json!(3), (true, false, true)),
            (json!("4"), (true, true, true)),
            (json!("7"), (false, false, true)),
            (json!("8"), (true, true, false)),
            (json!(9), (false, false, false)),
        ] {
            let read = record(json!({ "QCflag": flag }));
            let waves = read.waves(now());
            let from = waves.as_ref().is_some_and(|w| w.from.is_some());
            let found = (waves.is_some(), from, read.water(now()).is_some());
            assert_eq!(found, left, "{flag}");
        }
    }

    #[test]
    fn they_are_left_alone_for_as_long_as_they_ask() {
        let after = |status: u16, wait: Option<&'static str>| {
            let wait = wait.map(HeaderValue::from_static);
            let status = StatusCode::from_u16(status).unwrap();
            pause_after(status, wait.as_ref()).map(|pause| pause.as_secs())
        };
        assert_eq!(after(503, Some("5")), Some(3600));
        assert_eq!(after(429, Some("120")), Some(120));
        for wait in [None, Some("1"), Some("soon")] {
            assert_eq!(after(429, wait), Some(60), "{wait:?}");
        }
        assert_eq!(after(429, Some("99999999")), Some(24 * 3600));
        for refused in [401, 403] {
            assert_eq!(after(refused, None), Some(24 * 3600));
        }
        for other in [200, 404, 500] {
            assert_eq!(after(other, None), None);
        }
    }
}
