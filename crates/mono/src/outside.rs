//! outside.kominick.com - the National Weather Service forecast and alerts for
//! the coast in Charlestown, RI. Browsers get a page; anything else (curl) gets
//! both as plain text.

mod alerts;

use crate::{handlers::wants_html, TERA};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use cached::proc_macro::cached;
use serde::{Deserialize, Serialize};
use tera::Context;

const LAT: &str = "41.351691";
const LONG: &str = "-71.718995";
const ZONE: &str = "America/New_York";

lazy_static::lazy_static! {
    static ref CLIENT: reqwest::Client = reqwest::Client::builder()
        .user_agent("https://outside.kominick.com")
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .expect("failed to build reqwest client");
}

/// Where to ask for the forecast, read per request so a test can point it at
/// its own server.
fn api_url() -> String {
    common::utils::env_or("WEATHER_API_URL", "https://api.weather.gov")
}

/// The day and time in Charlestown.
fn local(t: jiff::Timestamp, format: &str) -> String {
    let tz = jiff::tz::TimeZone::get(ZONE).unwrap_or(jiff::tz::TimeZone::UTC);
    t.to_zoned_datetime(tz).strftime(format).to_string()
}

#[derive(Deserialize)]
struct PointsResponse {
    properties: PointsProperties,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PointsProperties {
    forecast: String,
    relative_location: Option<RelativeLocation>,
}

#[derive(Deserialize)]
struct RelativeLocation {
    properties: Place,
}

#[derive(Deserialize)]
struct Place {
    city: String,
    state: String,
}

#[derive(Deserialize)]
struct ForecastResponse {
    properties: ForecastProperties,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ForecastProperties {
    update_time: Option<jiff::Timestamp>,
    periods: Vec<Period>,
}

/// Read as weather.gov spells it, handed to the template in snake case.
#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct Period {
    pub name: String,
    #[serde(default)]
    pub start_time: Option<jiff::Timestamp>,
    #[serde(default)]
    pub end_time: Option<jiff::Timestamp>,
    #[serde(default)]
    pub is_daytime: bool,
    pub temperature: i32,
    pub temperature_unit: String,
    pub wind_speed: String,
    pub wind_direction: String,
    #[serde(default)]
    pub short_forecast: String,
    pub detailed_forecast: String,
    #[serde(default)]
    pub probability_of_precipitation: Option<Measure>,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct Measure {
    pub value: Option<i32>,
}

impl Period {
    fn precip(&self) -> Option<i32> {
        self.probability_of_precipitation
            .as_ref()
            .and_then(|m| m.value)
    }
}

/// What the National Weather Service said, as fetched.
#[derive(Clone, Debug)]
pub struct Forecast {
    pub place: Option<String>,
    pub updated: Option<jiff::Timestamp>,
    pub periods: Vec<Period>,
}

impl Forecast {
    /// Without the periods that are over: a forecast can be hours old, or days
    /// when it stands in for one that couldn't be fetched.
    fn without_past(mut self, now: jiff::Timestamp) -> Self {
        self.periods.retain(|p| p.end_time.is_none_or(|t| t > now));
        self
    }
}

/// The last forecast that worked, when the next one can't be fetched.
#[cached(
    ttl_secs = 3600,
    result_fallback = true,
    key = "String",
    convert = r#"{ format!("{api}/{lat},{long}") }"#
)]
pub async fn get_forecast_cached(api: &str, lat: &str, long: &str) -> Result<Forecast, String> {
    get_forecast(api, lat, long).await.map_err(|e| {
        tracing::error!("failed to get weather: {e:#}");
        e.to_string()
    })
}

async fn get_forecast(api: &str, lat: &str, long: &str) -> anyhow::Result<Forecast> {
    let points_url = format!("{api}/points/{lat},{long}");
    let points: PointsResponse = CLIENT
        .get(&points_url)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;

    let forecast: ForecastResponse = CLIENT
        .get(&points.properties.forecast)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;

    Ok(Forecast {
        place: points
            .properties
            .relative_location
            .map(|l| format!("{}, {}", l.properties.city, l.properties.state)),
        updated: forecast.properties.update_time,
        periods: forecast.properties.periods,
    })
}

/// The forecast as plain text, one paragraph per period.
pub fn plain_text(forecast: &Forecast) -> String {
    forecast
        .periods
        .iter()
        .map(|period| {
            format!(
                "{}: {} {}, {} {}\n{}",
                period.name,
                period.temperature,
                period.temperature_unit,
                period.wind_speed,
                period.wind_direction,
                period.detailed_forecast
            )
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// One row of the week: a day and the night after it. The forecast can open
/// on a night ("Tonight") with no day before it.
#[derive(Serialize, Debug)]
pub struct DayRow {
    pub name: String,
    pub high: Option<i32>,
    pub low: Option<i32>,
    /// Color bands (see `band`) for the low and high ends of the row; a row
    /// with only one of them uses it for both.
    pub lo_band: i32,
    pub hi_band: i32,
    pub short: String,
    pub precip: Option<i32>,
    pub day: Option<Period>,
    pub night: Option<Period>,
    /// Where the bar starts and ends on the week's temperature scale, in
    /// percent.
    pub bar_from: f64,
    pub bar_to: f64,
}

#[derive(Serialize, Debug)]
pub struct View {
    pub place: String,
    pub updated: Option<String>,
    pub now: Period,
    pub now_band: i32,
    pub now_precip: Option<i32>,
    pub days: Vec<DayRow>,
    pub scale_min: i32,
    pub scale_max: i32,
}

/// Short name for the row that `p` leads: "Today" or "Tonight" for the first,
/// then the day of the week. The forecast's own names can be long ("This
/// Afternoon", "Christmas Day") and are kept for the details.
fn short_name(p: &Period, first: bool) -> String {
    match p.start_time {
        _ if first && p.is_daytime => "Today".to_string(),
        _ if first => "Tonight".to_string(),
        Some(start) => local(start, "%a"),
        None => p.name.clone(),
    }
}

/// Which of the page's nine temperature colors a temperature takes: one per
/// ten degrees, with everything under 20 in the first and 90 and up in the
/// last.
pub fn band(temperature: i32) -> i32 {
    temperature.div_euclid(10).clamp(1, 9)
}

fn max_precip(a: Option<i32>, b: Option<i32>) -> Option<i32> {
    match (a, b) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (a, b) => a.or(b),
    }
}

/// Pair each day with the night after it and place every row on one shared
/// temperature scale, so the bars compare across the week.
pub fn view(forecast: &Forecast) -> Option<View> {
    let now = forecast.periods.first()?.clone();
    let mut days: Vec<DayRow> = Vec::new();
    let mut periods = forecast.periods.iter().peekable();
    while let Some(p) = periods.next() {
        let (day, night) = if p.is_daytime {
            let night = periods.next_if(|n| !n.is_daytime).cloned();
            (Some(p.clone()), night)
        } else {
            (None, Some(p.clone()))
        };
        let lead = day.as_ref().or(night.as_ref()).expect("one side is set");
        days.push(DayRow {
            name: short_name(lead, days.is_empty()),
            high: day.as_ref().map(|d| d.temperature),
            low: night.as_ref().map(|n| n.temperature),
            lo_band: band(night.as_ref().unwrap_or(lead).temperature),
            hi_band: band(day.as_ref().unwrap_or(lead).temperature),
            short: lead.short_forecast.clone(),
            precip: max_precip(
                day.as_ref().and_then(Period::precip),
                night.as_ref().and_then(Period::precip),
            ),
            day,
            night,
            bar_from: 0.0,
            bar_to: 0.0,
        });
    }

    let temps = days.iter().flat_map(|d| d.high.into_iter().chain(d.low));
    let scale_min = temps.clone().min().unwrap_or(0);
    let scale_max = temps.max().unwrap_or(scale_min);
    let span = f64::from((scale_max - scale_min).max(1));
    let at = |t: i32| f64::from(t - scale_min) / span * 100.0;
    for d in &mut days {
        let (lo, hi) = match (d.low, d.high) {
            (Some(l), Some(h)) => (l.min(h), l.max(h)),
            (Some(t), None) | (None, Some(t)) => (t, t),
            (None, None) => continue,
        };
        d.bar_from = at(lo);
        d.bar_to = at(hi);
    }

    let updated = forecast.updated.map(|t| local(t, "%a %-I:%M %p"));

    Some(View {
        place: forecast
            .place
            .clone()
            .unwrap_or_else(|| "Charlestown, RI".to_string()),
        updated,
        now_precip: now.precip(),
        now_band: band(now.temperature),
        now,
        days,
        scale_min,
        scale_max,
    })
}

fn render(context: &Context) -> Response {
    match TERA.render("outside.html", context) {
        Ok(s) => ([(header::CONTENT_TYPE, "text/html")], s).into_response(),
        Err(e) => {
            tracing::error!("tera render error: {:?}", e);
            (StatusCode::INTERNAL_SERVER_ERROR, "content error").into_response()
        }
    }
}

pub async fn index(headers: HeaderMap) -> Response {
    let api = api_url();
    let (forecast, alerts) = tokio::join!(
        get_forecast_cached(&api, LAT, LONG),
        alerts::get_alerts_cached(&api, LAT, LONG)
    );
    let now = jiff::Timestamp::now();
    let forecast = forecast
        .map(|f| f.without_past(now))
        .ok()
        .filter(|f| !f.periods.is_empty());
    let alerts = alerts::view(alerts.ok().as_ref(), now);

    let mut response = if wants_html(&headers) {
        let mut context = Context::new();
        context.insert("view", &forecast.as_ref().and_then(view));
        context.insert("alerts", &alerts);
        render(&context)
    } else {
        let forecast = forecast.as_ref().map_or_else(
            || {
                "The National Weather Service did not answer. Try again in a few minutes.\n"
                    .to_string()
            },
            plain_text,
        );
        match alerts::plain_text(&alerts) {
            alerts if alerts.is_empty() => forecast,
            alerts => format!("{alerts}\n\n{forecast}"),
        }
        .into_response()
    };
    if forecast.is_none() && response.status() == StatusCode::OK {
        *response.status_mut() = StatusCode::BAD_GATEWAY;
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace_tera;

    fn period(name: &str, is_daytime: bool, temperature: i32, precip: Option<i32>) -> Period {
        Period {
            name: name.to_string(),
            start_time: None,
            end_time: None,
            is_daytime,
            temperature,
            temperature_unit: "F".to_string(),
            wind_speed: "5 to 9 mph".to_string(),
            wind_direction: "W".to_string(),
            short_forecast: format!("{name} short"),
            detailed_forecast: format!("{name} detail."),
            probability_of_precipitation: Some(Measure { value: precip }),
        }
    }

    /// Opens on a night, the way an evening forecast does.
    fn evening() -> Forecast {
        Forecast {
            place: Some("Charlestown, RI".to_string()),
            updated: Some("2026-12-05T20:12:00Z".parse().unwrap()),
            periods: vec![
                at("2026-12-05T18", period("Tonight", false, 35, None)),
                at("2026-12-06T06", period("Sunday", true, 53, Some(20))),
                at(
                    "2026-12-06T18",
                    period("Sunday Night", false, 44, Some(100)),
                ),
                at("2026-12-07T06", period("Monday", true, 64, Some(100))),
                at("2026-12-07T18", period("Monday Night", false, 30, None)),
            ],
        }
    }

    /// `p` for the 12 hours from an hour in Charlestown.
    fn at(hour: &str, mut p: Period) -> Period {
        let start: jiff::Timestamp = format!("{hour}:00:00-05:00").parse().unwrap();
        p.start_time = Some(start);
        p.end_time = Some(start + jiff::SignedDuration::from_hours(12));
        p
    }

    #[test]
    fn test_plain_text_keeps_one_paragraph_per_period() {
        let text = plain_text(&evening());
        assert!(text.starts_with("Tonight: 35 F, 5 to 9 mph W\nTonight detail.\n\nSunday: 53 F"));
        assert_eq!(text.split("\n\n").count(), 5);
    }

    #[test]
    fn test_view_pairs_days_with_their_nights() {
        let v = view(&evening()).unwrap();
        let rows: Vec<_> = v
            .days
            .iter()
            .map(|d| (d.name.as_str(), d.high, d.low, d.precip))
            .collect();
        assert_eq!(
            rows,
            vec![
                ("Tonight", None, Some(35), None),
                ("Sun", Some(53), Some(44), Some(100)),
                ("Mon", Some(64), Some(30), Some(100)),
            ]
        );
        assert_eq!((v.scale_min, v.scale_max), (30, 64));
        assert_eq!(v.now.name, "Tonight");
        assert_eq!(v.updated.as_deref(), Some("Sat 3:12 PM"));
    }

    #[test]
    fn test_view_places_bars_on_the_week_scale() {
        let v = view(&evening()).unwrap();
        let mon = &v.days[2];
        assert_eq!((mon.bar_from, mon.bar_to), (0.0, 100.0));
        let tonight = &v.days[0];
        assert_eq!(tonight.bar_from, tonight.bar_to);
        assert!(tonight.bar_from > 0.0 && tonight.bar_from < 100.0);
    }

    #[test]
    fn test_view_of_an_empty_forecast_is_none() {
        let empty = Forecast {
            place: None,
            updated: None,
            periods: vec![],
        };
        assert!(view(&empty).is_none());
    }

    #[test]
    fn test_bands_are_tens_of_degrees() {
        let bands: Vec<_> = [-12, 0, 19, 20, 29, 35, 64, 89, 90, 104]
            .into_iter()
            .map(band)
            .collect();
        assert_eq!(bands, vec![1, 1, 1, 2, 2, 3, 6, 8, 9, 9]);
    }

    #[test]
    fn test_rows_have_short_names() {
        let afternoon = at("2026-12-24T12", period("This Afternoon", true, 40, None));
        assert_eq!(short_name(&afternoon, true), "Today");
        let overnight = at("2026-12-25T00", period("Overnight", false, 40, None));
        assert_eq!(short_name(&overnight, true), "Tonight");
        let holiday = at("2026-12-25T06", period("Christmas Day", true, 40, None));
        assert_eq!(short_name(&holiday, false), "Fri");
        let undated = period("Christmas Day", true, 40, None);
        assert_eq!(short_name(&undated, false), "Christmas Day");
    }

    #[test]
    fn test_periods_that_are_over_are_left_out() {
        let names = |at: &str| -> Vec<String> {
            let left = evening().without_past(at.parse().unwrap());
            left.periods.into_iter().map(|p| p.name).collect()
        };
        assert_eq!(names("2026-12-06T10:59:59Z").len(), 5);
        assert_eq!(names("2026-12-06T11:00:00Z")[0], "Sunday");
        assert_eq!(names("2026-12-08T10:00:00Z"), ["Monday Night"]);
        assert!(names("2026-12-09T00:00:00Z").is_empty());
    }

    #[test]
    fn test_template_renders_the_forecast() {
        let mut context = Context::new();
        context.insert("view", &view(&evening()));
        context.insert("alerts", &alerts::view(None, jiff::Timestamp::now()));
        let html = workspace_tera().render("outside.html", &context).unwrap();
        assert!(html.contains("Charlestown, RI"));
        assert!(html.contains("Tonight detail."));
        assert!(html.contains("Monday Night detail."));
        assert!(html.contains("Sat 3:12 PM"));
    }

    #[test]
    fn test_template_renders_the_outage() {
        let mut context = Context::new();
        context.insert("view", &None::<View>);
        context.insert("alerts", &alerts::view(None, jiff::Timestamp::now()));
        let html = workspace_tera().render("outside.html", &context).unwrap();
        assert!(html.contains("did not answer"));
        assert!(html.contains("check for weather alerts."));
    }
}
