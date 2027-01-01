//! Radar for the lower 48 states: what was seen in the last hour, then what
//! NOAA's HRRR model expects it to look like for most of a day.
//!
//! The pictures are map tiles from the Iowa Environmental Mesonet. They are
//! repainted and handed on from here, so each is fetched once for everyone,
//! and who looks where isn't told. A tile's address names its time, so it
//! never changes.

mod paint;

use super::{fetch, pace::address, CLIENT};
use axum::body::Bytes;
use axum::extract::Path;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use cached::proc_macro::cached;
use common::{auth::Limiter, trace};
use jiff::{civil::DateTime, tz::TimeZone, SignedDuration, Timestamp};
use serde::Serialize;
use std::sync::{LazyLock, Mutex, PoisonError};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;

const STAMP: &str = "%Y%m%d%H%M";
/// Minutes between frames, and how far a run of the model looks ahead.
const STEP: i64 = 15;
const LOOKS_AHEAD: i64 = 18 * 60;
/// How long ago a frame can have been seen or a run have started, with room
/// for a page that has been open for a while.
const SEEN_FOR: SignedDuration = SignedDuration::from_hours(4);
const RUN_FOR: SignedDuration = SignedDuration::from_hours(12);

/// How many tiles are fetched at a time, over all visitors.
static FETCHES: Semaphore = Semaphore::const_new(8);
/// How many an address can have fetched at once, and in how many seconds it
/// gets another (OUT-11). A place can play about 500.
static TILES: LazyLock<Limiter> = LazyLock::new(|| Limiter::new(2000.0, 1.0));

/// Read per request so a test can point it at its own server.
fn api_url() -> String {
    common::utils::env_or("RADAR_API_URL", "https://iem.weather.im")
}

fn minutes(n: i64) -> SignedDuration {
    SignedDuration::from_mins(n)
}

/// One picture of the whole map.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Frame {
    Seen(Timestamp),
    /// A run of the model, and how many minutes after its start this is for.
    Forecast(Timestamp, i64),
}

impl Frame {
    fn time(self) -> Timestamp {
        match self {
            Frame::Seen(t) => t,
            Frame::Forecast(run, ahead) => run + minutes(ahead),
        }
    }

    /// What it is called in this site's addresses.
    fn name(self) -> String {
        match self {
            Frame::Seen(t) => format!("seen-{}", t.strftime(STAMP)),
            Frame::Forecast(run, ahead) => format!("forecast-{}-{ahead:04}", run.strftime(STAMP)),
        }
    }

    /// What it is called in the source's.
    fn layer(self) -> String {
        match self {
            Frame::Seen(t) => format!("ridge::USCOMP-N0Q-{}", t.strftime(STAMP)),
            Frame::Forecast(run, ahead) => {
                format!("hrrr::REFD-F{ahead:04}-{}", run.strftime(STAMP))
            }
        }
    }

    /// The frame that a name is for, unless there isn't one or it is long over.
    fn named(name: &str, now: Timestamp) -> Option<Self> {
        let stamp = |text: &str| {
            let t = DateTime::strptime(STAMP, text).ok()?;
            TimeZone::UTC.to_timestamp(t).ok()
        };
        let recent = |t: Timestamp, most: SignedDuration| {
            let age = now.duration_since(t);
            age <= most && age >= -minutes(STEP)
        };
        let frame = match name.split('-').collect::<Vec<_>>()[..] {
            ["seen", at] => {
                let at = stamp(at)?;
                recent(at, SEEN_FOR).then_some(Frame::Seen(at))
            }
            ["forecast", run, ahead] => {
                let (run, ahead) = (stamp(run)?, ahead.parse().ok()?);
                let known = (0..=LOOKS_AHEAD).contains(&ahead) && ahead % STEP == 0;
                (known && recent(run, RUN_FOR)).then_some(Frame::Forecast(run, ahead))
            }
            _ => None,
        }?;
        // only as it is spelled here, or one tile would be kept as many
        (frame.name() == name).then_some(frame)
    }
}

/// The last hour as seen, then the forecast from there on.
fn frames(seen: Option<Timestamp>, run: Option<Timestamp>, now: Timestamp) -> Vec<Frame> {
    let recent = |t: &Timestamp, most| now.duration_since(*t) < most;
    let seen = seen.filter(|t| recent(t, minutes(60)));
    let run = run.filter(|t| recent(t, RUN_FOR));
    let from = seen.unwrap_or(now);
    let was = seen.into_iter().flat_map(|t| {
        (0..=4)
            .rev()
            .map(move |i| Frame::Seen(t - minutes(i * STEP)))
    });
    let will_be = run
        .into_iter()
        .flat_map(|run| (0..=LOOKS_AHEAD / STEP).map(move |i| Frame::Forecast(run, i * STEP)))
        .filter(|f| f.time() > from);
    was.chain(will_be).collect()
}

/// `url` with a query that the source's cache hasn't answered yet.
fn unanswered(url: &str) -> String {
    format!("{url}?again={}", Timestamp::now().as_millisecond())
}

/// The time at `field` of the json at `url`, which says what is newest. The
/// source's cache can answer `url` itself with what was so two hours ago (OUT-14).
#[cached(
    ttl_secs = 120,
    max_size = 10,
    result_fallback = true,
    key = "String",
    convert = r#"{ url.to_string() }"#
)]
async fn get_newest_cached(url: &str, field: &str) -> Result<Timestamp, String> {
    let said: serde_json::Value = fetch(&unanswered(url)).await.map_err(|e| {
        let e = anyhow::Error::from(e);
        tracing::error!("failed to look up the newest radar: {e:#}");
        e.to_string()
    })?;
    let time = said.pointer(field).and_then(|t| t.as_str());
    time.and_then(|t| t.parse().ok()).ok_or_else(|| {
        tracing::error!("the newest radar has no time at {field}");
        "no time".to_string()
    })
}

#[derive(Serialize)]
struct FrameView {
    time: Timestamp,
    forecast: bool,
    /// Its tiles are under here, at `/z/x/y.png`.
    tiles: String,
}

/// The frames there are now, oldest first.
pub async fn index() -> Response {
    let api = api_url();
    let images = format!("{api}/data/gis/images/4326");
    let (seen, run) = (
        format!("{images}/USCOMP/n0q_0.json"),
        format!("{images}/hrrr/refd_1080.json"),
    );
    let (seen, run) = tokio::join!(
        get_newest_cached(&seen, "/meta/valid"),
        get_newest_cached(&run, "/model_init_utc")
    );
    let frames: Vec<_> = frames(seen.ok(), run.ok(), Timestamp::now())
        .into_iter()
        .map(|f| FrameView {
            time: f.time(),
            forecast: matches!(f, Frame::Forecast(..)),
            tiles: format!("/outside/radar/{}", f.name()),
        })
        .collect();
    let status = if frames.is_empty() {
        StatusCode::BAD_GATEWAY
    } else {
        StatusCode::OK
    };
    (status, axum::Json(serde_json::json!({ "frames": frames }))).into_response()
}

/// Whether a tile is one that the page can show: near enough to be useful, and
/// in the eighth of the map (at zoom 3) that has the United States.
fn on_map(z: u32, x: u32, y: u32) -> bool {
    (5..=8).contains(&z) && x >> (z - 3) <= 3 && (2..=3).contains(&(y >> (z - 3)))
}

/// The steps of getting a tile and when each began, which ended the one before.
/// A tile that took long is told of with them (WATCH-11), also when the visitor
/// left before it came. Which tile it was isn't, as that says where they are.
struct Laps(Mutex<Vec<(&'static str, Instant)>>);

impl Laps {
    fn begin(step: &'static str) -> Self {
        Self(Mutex::new(vec![(step, Instant::now())]))
    }

    fn next(&self, step: &'static str) {
        let mut laps = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        laps.push((step, Instant::now()));
    }
}

impl Drop for Laps {
    fn drop(&mut self) {
        let laps = self.0.get_mut().unwrap_or_else(PoisonError::into_inner);
        let now = Instant::now();
        let took = now - laps[0].1;
        if took <= trace::SLOW {
            return;
        }
        let ends = laps.iter().skip(1).map(|lap| lap.1).chain([now]);
        let steps: Vec<_> = (laps.iter().zip(ends))
            .map(|((step, began), end)| format!("{} ms {step}", trace::millis(end - *began)))
            .collect();
        trace::slow("slow radar tile", took, format!(": {}", steps.join(", ")));
    }
}

/// Tiles don't change, so they are kept until there are too many: enough for
/// everything that four places can play. Two visitors who want the same one
/// wait for the same answer.
#[cached(
    ttl_secs = 43200,
    max_size = 2000,
    sync_writes = "by_key",
    sync_writes_buckets = 512,
    key = "String",
    convert = r#"{ url.to_string() }"#
)]
async fn get_tile_cached(
    url: &str,
    address: Option<&str>,
    laps: &Laps,
) -> Result<Bytes, StatusCode> {
    if !TILES.allow(address) {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    get_tile(url, laps).await.map_err(|e| {
        tracing::error!("failed to get a radar tile: {e:#}");
        StatusCode::BAD_GATEWAY
    })
}

async fn get_tile(url: &str, laps: &Laps) -> anyhow::Result<Bytes> {
    laps.next("waiting for a turn");
    let _turn = FETCHES.acquire().await?;
    let host = &trace::host(url);
    let ask = |url: String, patience| {
        trace::upstream(host, async move {
            let response = CLIENT.get(url).timeout(patience).send().await?;
            response.error_for_status()?.bytes().await
        })
    };
    let patient = Duration::from_secs(10);
    laps.next("first try");
    // most take a tenth of a second. One in hundreds takes many, and a second
    // request for it doesn't.
    let tile = match ask(url.to_string(), Duration::from_secs(2)).await {
        Err(e) if e.is_timeout() => {
            laps.next("second try after a timeout");
            ask(url.to_string(), patient).await
        }
        // a few in a hundred are errors, which its cache then answers for five
        // minutes. It makes the tile anew for an address it doesn't know (OUT-12).
        Err(e) if (e.status()).is_some_and(|s| s != StatusCode::TOO_MANY_REQUESTS) => {
            laps.next("second try after an error");
            ask(unanswered(url), patient).await
        }
        answer => answer,
    };
    // which tile it is can say where a visitor is, and errors are logged
    let tile = tile.map_err(reqwest::Error::without_url)?;
    laps.next("repainting");
    Ok(paint::repaint(&tile)?.into())
}

pub async fn tile(
    headers: HeaderMap,
    Path((frame, z, x, y)): Path<(String, u32, u32, String)>,
) -> Response {
    let y = y.strip_suffix(".png").and_then(|y| y.parse().ok());
    let (Some(frame), Some(y)) = (Frame::named(&frame, Timestamp::now()), y) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !on_map(z, x, y) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let layer = frame.layer();
    let url = format!("{}/cache/tile.py/1.0.0/{layer}/{z}/{x}/{y}.png", api_url());
    // until [`get_tile`] begins, someone else is getting this tile
    let laps = Laps::begin("waiting for another visitor's fetch");
    match get_tile_cached(&url, address(&headers), &laps).await {
        Ok(tile) => (
            [
                (header::CONTENT_TYPE, "image/png"),
                (header::CACHE_CONTROL, "public, max-age=43200, immutable"),
            ],
            tile,
        )
            .into_response(),
        Err(status) => (status, [(header::CACHE_CONTROL, "no-store")]).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(time: &str) -> Timestamp {
        format!("2026-12-25T{time}:00Z").parse().unwrap()
    }

    /// OUT-11
    #[tokio::test]
    async fn test_an_address_has_only_so_many_tiles_fetched() {
        let hurried = "198.51.100.8";
        let most = (0..).take_while(|_| TILES.allow(Some(hurried))).count();
        assert!((2000..2010).contains(&most), "{most}");
        let mut headers = HeaderMap::new();
        headers.insert(common::auth::CLIENT_IP_HEADER, hurried.parse().unwrap());
        let frame = Frame::Seen(Timestamp::now()).name();
        let answer = tile(headers, Path((frame, 6, 19, "23.png".to_string()))).await;
        assert_eq!(answer.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(answer.headers()[header::CACHE_CONTROL], "no-store");
    }

    #[test]
    fn test_frames_go_from_an_hour_ago_to_the_end_of_the_run() {
        let all = frames(Some(at("17:50")), Some(at("16:00")), at("17:53"));
        let times: Vec<_> = all[..7].iter().map(|f| f.name()).collect();
        assert_eq!(
            times,
            [
                "seen-202612251650",
                "seen-202612251705",
                "seen-202612251720",
                "seen-202612251735",
                "seen-202612251750",
                "forecast-202612251600-0120",
                "forecast-202612251600-0135",
            ]
        );
        assert_eq!(all[5].time(), at("18:00"));
        assert_eq!(all.last().unwrap().name(), "forecast-202612251600-1080");
        assert_eq!(all.len(), 5 + 65);
        assert!(all.windows(2).all(|w| w[0].time() < w[1].time()));
    }

    #[test]
    fn test_frames_do_without_what_is_missing_or_old() {
        let now = at("17:53");
        let (seen, run) = (Some(at("17:50")), Some(at("16:00")));
        assert_eq!(frames(seen, None, now).len(), 5);
        assert_eq!(frames(seen, Some(at("05:00")), now).len(), 5);
        for seen in [None, Some(at("16:50"))] {
            let ahead = frames(seen, run, now);
            assert_eq!(ahead[0].time(), at("18:00"));
            assert_eq!(ahead.len(), 65);
        }
        assert!(frames(None, None, now).is_empty());
    }

    #[test]
    fn test_every_frame_is_found_by_its_name() {
        let now = at("17:53");
        let all = frames(Some(at("17:50")), Some(at("16:00")), now);
        for f in all {
            assert_eq!(Frame::named(&f.name(), now), Some(f));
        }
        let layer = |name| Frame::named(name, now).unwrap().layer();
        assert_eq!(layer("seen-202612251750"), "ridge::USCOMP-N0Q-202612251750");
        assert_eq!(
            layer("forecast-202612251600-0075"),
            "hrrr::REFD-F0075-202612251600"
        );
    }

    #[test]
    fn test_what_is_not_a_frame() {
        for name in [
            "",
            "seen",
            "seen-",
            "seen-now",
            "seen-202612251750-0015",
            "seen-202612251300",
            "seen-202612251900",
            "seen-20261225 1750",
            "seen-202612251750/../x",
            "forecast-202612251600",
            "forecast-202612251600-75",
            "forecast-202612251600-0076",
            "forecast-202612251600-1095",
            "forecast-202612251600--015",
            "forecast-202612250500-0075",
            "forecast-202613251600-0075",
        ] {
            assert_eq!(Frame::named(name, at("17:53")), None, "{name}");
        }
    }

    #[test]
    fn test_tiles_are_of_the_united_states() {
        // Charlestown at each zoom
        for (z, x, y) in [(5, 9, 11), (6, 19, 23), (7, 38, 47), (8, 77, 95)] {
            assert!(on_map(z, x, y), "{z}/{x}/{y}");
        }
        // too far out, too close, Paris, Lima, and off the map
        for (z, x, y) in [
            (4, 4, 5),
            (9, 154, 190),
            (6, 32, 22),
            (6, 18, 34),
            (6, 64, 23),
            (0, 0, 0),
        ] {
            assert!(!on_map(z, x, y), "{z}/{x}/{y}");
        }
    }
}
