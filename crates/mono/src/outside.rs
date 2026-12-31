//! outside.kominick.com - the National Weather Service forecast and alerts for
//! the coast in Charlestown, RI, or another spot asked for with `?at=LAT,LONG`.
//! Browsers get a page; anything else (curl) gets both as plain text. A page
//! without a spot in its address shows the one that was chosen last. `?q=TEXT`
//! searches for places.

mod alerts;
mod hourly;
mod kept;
mod pace;
pub mod places;
pub mod radar;
pub mod search;
mod spot;

use crate::{handlers::wants_html, TERA};
use alerts::ALERTS;
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum_extra::extract::cookie::CookieJar;
use common::trace;
use futures_util::future::{select_ok, FutureExt};
use hourly::{Hour, HourRow, HOURS};
use jiff::tz::TimeZone;
use kept::Kept;
use pace::Visit;
use places::Places;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use spot::{Spot, Trouble, POINTS};
use std::{future::Future, pin::pin, sync::LazyLock, time::Duration};
use tera::Context;
use tokio::time::{sleep, timeout};

/// How long an answer can take. After the hour, good ones have taken 12 seconds.
const LONGEST: Duration = Duration::from_secs(15);

lazy_static::lazy_static! {
    static ref CLIENT: reqwest::Client = reqwest::Client::builder()
        .user_agent("https://outside.kominick.com")
        .timeout(LONGEST)
        .build()
        .expect("failed to build reqwest client");
}

/// Where to ask for the forecast, read per request so a test can point it at
/// its own server.
fn api_url() -> String {
    common::utils::env_or("WEATHER_API_URL", "https://api.weather.gov")
}

/// How long to wait before the same is asked once more. Most answers take a
/// quarter of a second.
const SECOND_TRY: Duration = Duration::from_millis(1500);

/// What weather.gov answers at `url`. When that takes long, a second request is
/// now and then seconds faster, and the first good answer counts. The error
/// leaves the url out, which can say where a visitor is, and errors are logged.
/// So is a slow answer, by its host alone.
async fn fetch<T: DeserializeOwned>(url: &str) -> Result<T, reqwest::Error> {
    let get = || async {
        let answer = CLIENT.get(url).send().await?;
        answer.error_for_status()?.json().await
    };
    let either = async {
        let mut first = pin!(get());
        match timeout(SECOND_TRY, &mut first).await {
            Ok(got) => got,
            Err(_) => {
                let second = pin!(get());
                select_ok([first, second]).await.map(|(got, _)| got)
            }
        }
    };
    let got = trace::upstream(&trace::host(url), either).await;
    got.map_err(reqwest::Error::without_url)
}

/// The day and time in the spot's zone.
fn local(t: jiff::Timestamp, zone: &TimeZone, format: &str) -> String {
    t.to_zoned_datetime(zone.clone())
        .strftime(format)
        .to_string()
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

/// How long the forecast and its hours are new, and good to show (OUT-9).
const NEW_FOR: Duration = Duration::from_secs(60 * 60);
const GOOD_FOR: Duration = Duration::from_secs(6 * 60 * 60);

static FORECASTS: LazyLock<Kept<Forecast, String>> =
    LazyLock::new(|| Kept::new(NEW_FOR, GOOD_FOR, |url| get_forecast(url).boxed()));

async fn get_forecast(url: String) -> Result<Forecast, String> {
    let found: ForecastResponse = fetch(&url).await.map_err(|e| {
        let e = anyhow::Error::from(e);
        tracing::error!("failed to get weather: {e:#}");
        e.to_string()
    })?;
    Ok(Forecast {
        updated: found.properties.update_time,
        periods: found.properties.periods,
    })
}

/// Renews what the page for Quonnie, in Charlestown, needs before it is old, for
/// as long as the server runs. So that page waits for nothing, also soon after
/// a start. No other spot is polled (OUT-9).
pub async fn keep_home() {
    let mut every_minute = tokio::time::interval(Duration::from_secs(60));
    loop {
        every_minute.tick().await;
        let (api, home) = (api_url(), Spot::home());
        // the next minute tries again what fails
        let forecast = async {
            let point = POINTS.renew(&home.lookup(&api)).await.ok()?;
            let hours = async { HOURS.renew(point.grid.as_ref()?).await.ok() };
            let _ = tokio::join!(FORECASTS.renew(&point.forecast), hours);
            Some(())
        };
        let alerts = alerts::address(&api, &home);
        let _ = tokio::join!(forecast, ALERTS.renew(&alerts));
    }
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

/// A day or a night, with its hours.
#[derive(Serialize, Debug)]
pub struct Part {
    #[serde(flatten)]
    pub period: Period,
    pub hours: Vec<HourRow>,
}

impl Part {
    fn new(period: Period, hours: &[Hour], zone: &TimeZone) -> Self {
        let hours = match (period.start_time, period.end_time) {
            (Some(from), Some(to)) => hourly::rows(hours, from, to, zone),
            _ => Vec::new(),
        };
        Part { period, hours }
    }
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
    pub parts: Vec<Part>,
    /// Whether any of its hours are known.
    pub hourly: bool,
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
fn short_name(p: &Period, first: bool, zone: &TimeZone) -> String {
    match p.start_time {
        _ if first && p.is_daytime => "Today".to_string(),
        _ if first => "Tonight".to_string(),
        Some(start) => local(start, zone, "%a"),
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
pub fn view(forecast: &Forecast, hours: &[Hour], place: String, zone: &TimeZone) -> Option<View> {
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
        let parts: Vec<_> = [&day, &night]
            .into_iter()
            .flatten()
            .map(|p| Part::new(p.clone(), hours, zone))
            .collect();
        days.push(DayRow {
            name: short_name(lead, days.is_empty(), zone),
            high: day.as_ref().map(|d| d.temperature),
            low: night.as_ref().map(|n| n.temperature),
            lo_band: band(night.as_ref().unwrap_or(lead).temperature),
            hi_band: band(day.as_ref().unwrap_or(lead).temperature),
            short: lead.short_forecast.clone(),
            precip: max_precip(
                day.as_ref().and_then(Period::precip),
                night.as_ref().and_then(Period::precip),
            ),
            hourly: parts.iter().any(|p| !p.hours.is_empty()),
            parts,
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

    let updated = forecast.updated.map(|t| local(t, zone, "%a %-I:%M %p"));

    Some(View {
        place,
        updated,
        now_precip: now.precip(),
        now_band: band(now.temperature),
        now,
        days,
        scale_min,
        scale_max,
    })
}

/// The zone to tell the radar's times in, where there is radar.
fn radar_zone<'a>(spot: &Spot, zone: &'a TimeZone) -> Option<&'a str> {
    zone.iana_name().filter(|_| spot.has_radar())
}

fn render(context: &Context) -> Response {
    match TERA.render("outside.html", context) {
        Ok(s) => ([(header::CONTENT_TYPE, "text/html")], s).into_response(),
        Err(e) => {
            tracing::error!("tera render error: {e}");
            (StatusCode::INTERNAL_SERVER_ERROR, "content error").into_response()
        }
    }
}

/// What every page has: the places to go to, and the spot it shows, if any.
fn page_context(places: &Places, spot: Option<&Spot>) -> Context {
    let mut context = Context::new();
    context.insert("places", &places.view(spot));
    context.insert("home", &spot.is_some_and(|s| s.home));
    context.insert("at", &spot.map(Spot::at).unwrap_or_default());
    context
}

fn render_with(status: StatusCode, context: &Context) -> Response {
    let mut response = render(context);
    if response.status() == StatusCode::OK {
        *response.status_mut() = status;
    }
    response
}

/// Said about a spot that can't have a forecast. There are `places` for a page.
fn no_forecast(places: Option<&Places>, status: StatusCode, why: &str) -> Response {
    let Some(places) = places else {
        return (status, format!("{why}\n")).into_response();
    };
    let mut context = page_context(places, None);
    context.insert("no_forecast", why);
    render_with(status, &context)
}

/// The places that match a search (OUT-3).
fn found(places: Option<&Places>, text: &str) -> Response {
    let found = search::search(text);
    let Some(places) = places else {
        return search::plain_text(text, &found).into_response();
    };
    let mut context = page_context(places, None);
    context.insert("query", text);
    context.insert("found", &found);
    render(&context)
}

/// Said when there is no forecast to show.
const NO_ANSWER: &str = "The National Weather Service did not answer. Try again in a few minutes.";

/// How long the hours and the alerts are waited for once the forecast is there.
const EXTRA: Duration = Duration::from_secs(2);

/// What `kept` gets at `url` for the visit. When that takes much longer than
/// `forecast`, it is what it had, however old.
async fn soon_after<T, E>(
    visit: &Visit,
    forecast: impl Future,
    kept: &'static Kept<T, E>,
    url: Option<&str>,
) -> Option<T>
where
    T: Clone + Send + Sync + 'static,
    E: Clone + Send + Sync + 'static,
{
    let url = url?;
    let late = async {
        forecast.await;
        sleep(EXTRA).await;
    };
    tokio::select! {
        found = visit.get(kept, url) => found.and_then(Result::ok),
        () = late => kept.had(url),
    }
}

pub async fn index(headers: HeaderMap, uri: Uri) -> Response {
    let html = wants_html(&headers);
    let places = html.then(|| Places::from_jar(&CookieJar::from_headers(&headers)));
    if let Some(text) = search::asked(&uri) {
        return found(places.as_ref(), &text);
    }
    let Some(asked) = Spot::asked(&uri) else {
        return no_forecast(
            places.as_ref(),
            StatusCode::BAD_REQUEST,
            "A spot is a latitude and a longitude, like /?at=39.74,-104.99.",
        );
    };
    let opened = asked.home;
    let last = places.as_ref().and_then(Places::last);
    let spot = last.filter(|_| opened).unwrap_or(asked);
    let api = api_url();
    let visit = Visit::new(&headers, &spot);
    let point = match visit.get(&POINTS, &spot.lookup(&api)).await {
        Some(Err(Trouble::Uncovered)) if !spot.home => {
            return no_forecast(
                places.as_ref(),
                StatusCode::NOT_FOUND,
                "The National Weather Service only has forecasts for land in the United States and its territories.",
            );
        }
        point => point.and_then(Result::ok),
    };
    // Charlestown's alerts can be told without the lookup. Another spot's
    // would have times in no known zone.
    let zone = point
        .as_ref()
        .map(|p| p.zone.clone())
        .or_else(|| spot.zone());
    let forecast = async {
        let url = &point.as_ref()?.forecast;
        visit.get(&FORECASTS, url).await?.ok()
    };
    let forecast = forecast.shared();
    // plain text leaves the hours out
    let hours = point.as_ref().and_then(|p| p.grid.as_deref());
    let hours = hours.filter(|_| html);
    let alerts = zone.as_ref().map(|_| alerts::address(&api, &spot));
    let (forecast, hours, alerts) = tokio::join!(
        forecast.clone(),
        soon_after(&visit, forecast.clone(), &HOURS, hours),
        soon_after(&visit, forecast, &ALERTS, alerts.as_deref()),
    );
    let zone = zone.unwrap_or(TimeZone::UTC);
    let now = jiff::Timestamp::now();
    let forecast = forecast
        .map(|f| f.without_past(now))
        .filter(|f| !f.periods.is_empty());
    let hours = hourly::without_past(hours.unwrap_or_default(), now);
    let alerts = alerts::view(alerts.as_ref(), now, &zone);
    let (missing, why) = match visit.refused() {
        true => (StatusCode::TOO_MANY_REQUESTS, pace::TOO_MANY),
        false => (StatusCode::BAD_GATEWAY, NO_ANSWER),
    };

    let mut response = if let Some(places) = places {
        let place = places.name(&spot).unwrap_or_else(|| spot.name());
        let view = forecast
            .as_ref()
            .and_then(|f| view(f, &hours, place, &zone));
        let mut context = page_context(&places, Some(&spot));
        context.insert("view", &view);
        context.insert("alerts", &alerts);
        context.insert("no_answer", why);
        context.insert("spot", &spot);
        context.insert("link", &spot.link());
        context.insert("radar_zone", &radar_zone(&spot, &zone));
        let page = render(&context);
        // kept for a year from the last time the page was opened
        match places.into_cookie().filter(|_| opened) {
            Some(cookie) => (CookieJar::new().add(cookie), page).into_response(),
            None => page,
        }
    } else {
        let forecast_text = forecast
            .as_ref()
            .map_or_else(|| format!("{why}\n"), plain_text);
        // the town, as only a latitude and a longitude were asked for
        let place = (!spot.home).then(|| spot.name());
        let alerts = Some(alerts::plain_text(&alerts)).filter(|a| !a.is_empty());
        place
            .into_iter()
            .chain(alerts)
            .chain([forecast_text])
            .collect::<Vec<_>>()
            .join("\n\n")
            .into_response()
    };
    if forecast.is_none() && response.status() == StatusCode::OK {
        *response.status_mut() = missing;
        if visit.refused() {
            let wait = header::HeaderValue::from_static(pace::WAIT);
            response.headers_mut().insert(header::RETRY_AFTER, wait);
        }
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

    fn eastern() -> TimeZone {
        TimeZone::get("America/New_York").unwrap()
    }

    fn view(forecast: &Forecast) -> Option<View> {
        super::view(forecast, &[], "Charlestown, RI".to_string(), &eastern())
    }

    /// Hours from one in Charlestown on, each a degree warmer.
    fn hours_from(hour: &str, count: i32) -> Vec<Hour> {
        let start: jiff::Timestamp = format!("{hour}:00:00-05:00").parse().unwrap();
        (0..count)
            .map(|i| Hour {
                start: start + jiff::SignedDuration::from_hours(i.into()),
                temperature: 30 + i,
                wind: Some("WNW 13".to_string()),
                precip: Some(7),
                humidity: Some(82),
                clouds: None,
            })
            .collect()
    }

    /// The page for `spot`.
    fn page(view: Option<View>, spot: Spot) -> String {
        page_with(&Places::default(), view, spot)
    }

    /// The page for `spot`, for a visitor who has saved `places`.
    fn page_with(places: &Places, view: Option<View>, spot: Spot) -> String {
        let alerts = alerts::view(None, jiff::Timestamp::now(), &eastern());
        let mut context = page_context(places, Some(&spot));
        context.insert("view", &view);
        context.insert("alerts", &alerts);
        context.insert("no_answer", NO_ANSWER);
        context.insert("spot", &spot);
        context.insert("link", &spot.link());
        context.insert("radar_zone", &radar_zone(&spot, &eastern()));
        workspace_tera().render("outside.html", &context).unwrap()
    }

    fn denver() -> Spot {
        Spot::asked(&"/?at=39.74,-104.99".parse().unwrap()).unwrap()
    }

    /// Opens on a night, the way an evening forecast does.
    fn evening() -> Forecast {
        Forecast {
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

    #[tokio::test(start_paused = true)]
    async fn test_a_part_that_takes_long_is_the_one_from_before() {
        static KEPT: LazyLock<Kept<&str, ()>> = LazyLock::new(|| {
            // answers once, which is old at once
            Kept::new(Duration::ZERO, Duration::ZERO, |url| {
                let answers = url == "known" && KEPT.had(&url).is_none();
                let answer = async move {
                    sleep(Duration::from_secs(if answers { 3 } else { 60 })).await;
                    Ok("found")
                };
                answer.boxed()
            })
        });
        let part = |url| async move {
            let began = tokio::time::Instant::now();
            let forecast = sleep(Duration::from_millis(1500));
            let visit = Visit::new(&HeaderMap::new(), &Spot::home());
            let found = soon_after(&visit, forecast, &KEPT, url).await;
            (found, began.elapsed().as_millis())
        };
        assert_eq!(part(Some("known")).await, (Some("found"), 3000));
        assert_eq!(part(Some("known")).await, (Some("found"), 3500));
        assert_eq!(part(Some("unknown")).await, (None, 3500));
        assert_eq!(part(None).await, (None, 0));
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
        let zone = eastern();
        let afternoon = at("2026-12-24T12", period("This Afternoon", true, 40, None));
        assert_eq!(short_name(&afternoon, true, &zone), "Today");
        let overnight = at("2026-12-25T00", period("Overnight", false, 40, None));
        assert_eq!(short_name(&overnight, true, &zone), "Tonight");
        let holiday = at("2026-12-25T06", period("Christmas Day", true, 40, None));
        assert_eq!(short_name(&holiday, false, &zone), "Fri");
        let undated = period("Christmas Day", true, 40, None);
        assert_eq!(short_name(&undated, false, &zone), "Christmas Day");
    }

    #[test]
    fn test_times_are_the_spots() {
        let guam = TimeZone::get("Pacific/Guam").unwrap();
        let hours = hours_from("2026-12-05T18", 1);
        let v = super::view(&evening(), &hours, "Hagatna, GU".to_string(), &guam).unwrap();
        assert_eq!(v.place, "Hagatna, GU");
        assert_eq!(v.updated.as_deref(), Some("Sun 6:12 AM"));
        assert_eq!(v.days[0].parts[0].hours[0].time, "9 AM");
    }

    #[test]
    fn test_hours_are_listed_with_their_day_or_night() {
        // from 5 PM, an hour before the forecast opens, to 5 AM on Monday
        let hours = hours_from("2026-12-05T17", 36);
        let v = super::view(&evening(), &hours, "Here".to_string(), &eastern()).unwrap();
        let parts: Vec<_> = v
            .days
            .iter()
            .flat_map(|d| &d.parts)
            .map(|p| {
                let time = |h: Option<&HourRow>| h.map(|h| h.time.clone()).unwrap_or_default();
                (
                    p.period.name.as_str(),
                    p.hours.len(),
                    time(p.hours.first()),
                    time(p.hours.last()),
                )
            })
            .collect();
        assert_eq!(
            parts,
            [
                ("Tonight", 12, "6 PM", "5 AM"),
                ("Sunday", 12, "6 AM", "5 PM"),
                ("Sunday Night", 11, "6 PM", "4 AM"),
                ("Monday", 0, "", ""),
                ("Monday Night", 0, "", ""),
            ]
            .map(|(name, count, first, last)| (
                name,
                count,
                first.to_string(),
                last.to_string()
            ))
        );
        let hourly: Vec<_> = v.days.iter().map(|d| d.hourly).collect();
        assert_eq!(hourly, [true, true, false]);
        assert_eq!(v.days[0].parts[0].hours[0].temperature, 31);
        assert_eq!(v.days[0].parts[0].hours[0].band, 3);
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
        let html = page(view(&evening()), Spot::home());
        assert!(html.contains("Charlestown, RI"));
        assert!(html.contains("Tonight detail."));
        assert!(html.contains("Monday Night detail."));
        assert!(html.contains("Sat 3:12 PM"));
        assert!(html.contains("Use my location"));
        assert!(html.contains("href=\"https://www.weather.gov/box/\""));
        assert!(html.contains("curl outside.kominick.com<"));
        assert!(html.contains("<script src=\"/static/outside/search.js\"></script>"));
        assert!(html.contains(
            "Place names are from <a href=\"https://www.geonames.org\">GeoNames</a> (<a href=\"https://creativecommons.org/licenses/by/4.0/\">CC BY 4.0</a>). What you type in the search is sent to this site as you type, and isn't kept."
        ));
        // there is nowhere to go, and nothing to save
        assert!(!html.contains(TO_CHARLESTOWN));
        assert!(!html.contains("Save this place"));
    }

    const TO_CHARLESTOWN: &str = "<button name=\"go\" value=\"home\"";

    #[test]
    fn test_template_renders_the_hours() {
        let none = "No hourly forecast";
        assert_eq!(
            page(view(&evening()), Spot::home()).matches(none).count(),
            3
        );
        let hours = hours_from("2026-12-05T18", 24);
        let v = super::view(&evening(), &hours, "Here".to_string(), &eastern());
        let html = page(v, Spot::home());
        assert_eq!(html.matches("<table").count(), 2);
        assert_eq!(html.matches("<th scope=\"row\">").count(), 24);
        assert_eq!(html.matches(none).count(), 1);
        assert!(html.contains(
            "<th scope=\"row\">6 PM</th><td class=\"b3\">30&deg;</td><td>WNW 13</td><td>7%</td><td>82%</td><td></td>"
        ));
    }

    #[test]
    fn test_template_renders_another_spot() {
        let html = page(view(&evening()), denver());
        assert!(html.contains(TO_CHARLESTOWN));
        assert!(html.contains("Use my location"));
        let save = "<button name=\"save\" value=\"39.74,-104.99 Charlestown, RI\">Save this place";
        assert!(html.contains(save));
        assert!(!html.contains("weather.gov/box/"));
        assert!(html.contains("MapClick.php?lat=39.74&amp;lon=-104.99\""));
        assert!(html.contains("curl 'outside.kominick.com/?at=39.74,-104.99'"));
    }

    /// A visitor with `n` places saved.
    fn saved(n: usize) -> Places {
        use axum_extra::extract::cookie::{Cookie, CookieJar};
        use base64::Engine as _;
        let saved: Vec<String> = (1..=n).map(|i| format!("{i}.5,-70.5 Saved {i}")).collect();
        let json = serde_json::json!({ "saved": saved }).to_string();
        let value = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(json);
        Places::from_jar(&CookieJar::new().add(Cookie::new("outside", value)))
    }

    #[test]
    fn test_template_says_when_8_places_are_saved() {
        let save = "Save this place";
        let words = "8 places are saved, which is the most there can be.";
        let html = page_with(&saved(7), view(&evening()), denver());
        assert!(html.contains(save) && !html.contains(words));
        let html = page_with(&saved(8), view(&evening()), denver());
        assert!(!html.contains(save), "no button for a ninth");
        assert!(html.contains(words));
        assert_eq!(html.matches("name=\"go\" value=\"").count(), 1 + 8);
    }

    #[test]
    fn test_template_has_the_radar_where_there_is_some() {
        let html = page(view(&evening()), denver());
        assert!(html.contains("data-lat=\"39.74\" data-long=\"-104.99\""));
        assert!(html.contains("data-zone=\"America/New_York\""));
        assert!(html.contains("/static/outside/radar.js"));
        let honolulu = Spot::asked(&"/?at=21.31,-157.86".parse().unwrap()).unwrap();
        for html in [page(view(&evening()), honolulu), page(None, denver())] {
            assert!(!html.contains("id=\"radar\""));
            assert!(!html.contains("/static/outside/radar.js"));
            assert!(!html.contains("Iowa"));
        }
    }

    #[test]
    fn test_template_renders_the_outage() {
        let html = page(None, Spot::home());
        assert!(html.contains("did not answer"));
        assert!(html.contains("/static/outside/search.js"));
        assert!(html.contains(
            "<p>Place names are from <a href=\"https://www.geonames.org\">GeoNames</a> (<a href=\"https://creativecommons.org/licenses/by/4.0/\">CC BY 4.0</a>).</p>"
        ));
        assert!(html.contains("check for weather alerts."));
        assert!(!html.contains(TO_CHARLESTOWN));
        assert!(page(None, denver()).contains(TO_CHARLESTOWN));
    }

    #[test]
    fn test_template_renders_a_spot_without_forecasts() {
        let mut context = page_context(&Places::default(), None);
        context.insert("no_forecast", "Only land.");
        let html = workspace_tera().render("outside.html", &context).unwrap();
        assert!(html.contains("No forecast for this spot"));
        assert!(html.contains("Only land."));
        assert!(html.contains(
            "<p>Place names are from <a href=\"https://www.geonames.org\">GeoNames</a> (<a href=\"https://creativecommons.org/licenses/by/4.0/\">CC BY 4.0</a>).</p>"
        ));
        assert!(html.contains(TO_CHARLESTOWN));
    }

    #[test]
    fn test_template_escapes_a_search() {
        let mut context = page_context(&Places::default(), None);
        context.insert("query", "\"><script>alert(1)</script>");
        context.insert("found", &Vec::<search::Match>::new());
        let html = workspace_tera().render("outside.html", &context).unwrap();
        assert!(html.contains("No place found"));
        assert!(!html.contains("<script>alert"));
    }
}
