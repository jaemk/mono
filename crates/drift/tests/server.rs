//! The server against the test database (`bin/test-db.sh`), with a stand-in for Open-Meteo's marine
//! API and NOAA's currents on a local port. No test asks the real services: the url of each is a
//! setting, and the stand-in notes every request that would pass a limit of the terms, or count as
//! more than one call, as a violation that fails the test.

use axum::{
    extract::{OriginalUri, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use axum_test::TestServer;
use drift::{
    cells::Unavailable,
    limits::{Purpose, Rates, ALL_MAX},
    service,
    work::Done,
    Clock, Config,
};
use jiff::Timestamp;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicI64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

/// 2026-12-31 02:00 UTC.
const T0: i64 = 20_818 * 86_400 + 7_200;

struct Sea {
    clock: Arc<AtomicI64>,
    calls: Mutex<Vec<i64>>,
    violations: Mutex<Vec<String>>,
    too_many: AtomicBool,
    /// The day of NOAA's map, 0 when it is down.
    flow_day: AtomicI64,
    flow_asked: Mutex<usize>,
}

impl Sea {
    fn now(&self) -> i64 {
        self.clock.load(Ordering::SeqCst)
    }

    fn calls(&self) -> usize {
        self.calls.lock().unwrap().len()
    }

    fn assert_clean(&self) {
        assert_eq!(*self.violations.lock().unwrap(), Vec::<String>::new());
    }
}

fn day_of(date: &str) -> i64 {
    let d: jiff::civil::Date = date.parse().unwrap();
    d.at(0, 0, 0, 0)
        .in_tz("UTC")
        .unwrap()
        .timestamp()
        .as_second()
        / 86_400
}

async fn marine(
    State(sea): State<Arc<Sea>>,
    OriginalUri(uri): OriginalUri,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let now = sea.now();
    let violation = |what: String| sea.violations.lock().unwrap().push(what);
    {
        let mut calls = sea.calls.lock().unwrap();
        calls.push(now);
        let within = |secs: i64| calls.iter().filter(|t| **t > now - secs).count() as i64;
        let minute = calls.iter().filter(|t| **t / 60 == now / 60).count() as i64;
        // the terms of Open-Meteo: 600 a minute, 5,000 an hour, 10,000 a day, 300,000 a month
        for (count, ceiling, name) in [
            (minute, 600, "minute"),
            (within(3600), 5_000, "hour"),
            (within(86_400), 10_000, "day"),
            (within(30 * 86_400), 300_000, "month"),
        ] {
            if count > ceiling {
                drop(calls);
                violation(format!("{count} calls in a {name}"));
                break;
            }
        }
    }
    // a request is one call when it has one place, up to 10 variables, and up to 14 days
    let days = day_of(&q["end_date"]) - day_of(&q["start_date"]) + 1;
    let variables = q["hourly"].split(',').count();
    if days > 14 || variables > 10 || uri.query().unwrap().matches("latitude").count() != 1 {
        violation(format!("more than one call: {uri}"));
    }
    if sea.too_many.load(Ordering::SeqCst) {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }
    tokio::time::sleep(Duration::from_millis(5)).await;
    let start = day_of(&q["start_date"]) * 86_400;
    let hours = days * 24;
    Json(json!({
        "latitude": q["latitude"].parse::<f64>().unwrap(),
        "longitude": q["longitude"].parse::<f64>().unwrap(),
        "hourly_units": {"time": "unixtime", "ocean_current_velocity": "km/h",
            "ocean_current_direction": "\u{b0}", "wave_height": "m"},
        "hourly": {
            "time": (0..hours).map(|h| start + h * 3600).collect::<Vec<_>>(),
            "ocean_current_velocity": vec![3.6; hours as usize],
            "ocean_current_direction": vec![90.0; hours as usize],
            "wave_height": vec![1.5; hours as usize],
        }
    }))
    .into_response()
}

async fn noaa(State(sea): State<Arc<Sea>>) -> Response {
    *sea.flow_asked.lock().unwrap() += 1;
    let day = sea.flow_day.load(Ordering::SeqCst);
    if day == 0 {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    let at = Timestamp::from_second(day * 86_400 + 43_200).unwrap();
    let mut csv = String::from(
        "time,latitude,longitude,u_current,v_current\nUTC,degrees_north,degrees_east,m s-1,m s-1\n",
    );
    for i in 0..180 * 360 {
        let (r, c) = (i / 360, i % 360);
        csv += &format!(
            "{},{},{},{},0.1\n",
            at.strftime("%Y-%m-%dT%H:%M:%SZ"),
            -89.875 + r as f64,
            -179.875 + c as f64,
            if r == 0 && c == 0 { "0.5" } else { "NaN" }
        );
    }
    csv.into_response()
}

struct Site {
    sea: Arc<Sea>,
    /// Two machines of the same site, on one database.
    a: drift::State,
    b: drift::State,
    server: TestServer,
}

async fn site_with(all: Rates, forecasts: Rates, fleet_dir: &str) -> Site {
    let clock_secs = Arc::new(AtomicI64::new(T0));
    let sea = Arc::new(Sea {
        clock: clock_secs.clone(),
        calls: Mutex::default(),
        violations: Mutex::default(),
        too_many: AtomicBool::new(false),
        flow_day: AtomicI64::new(0),
        flow_asked: Mutex::new(0),
    });
    let fake = Router::new()
        .route("/v1/marine", get(marine))
        .route("/flow.csv", get(noaa))
        .with_state(sea.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let there = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async { axum::serve(listener, fake).await.unwrap() });
    let config = Config::load();
    let config = Config {
        database_url: common::test_utils::own_database(&config.database_url),
        marine_url: format!("{there}/v1/marine"),
        flow_url: format!("{there}/flow"),
        fleet_dir: fleet_dir.to_string(),
        ..config
    }
    .lowered(all, forecasts);
    let clock: Clock =
        Arc::new(move || Timestamp::from_second(clock_secs.load(Ordering::SeqCst)).unwrap());
    let a = service::init_with(config.clone(), clock.clone())
        .await
        .expect("the test database");
    let b = service::init_with(config, clock).await.unwrap();
    sqlx::query("TRUNCATE bottles, cells, calls, drops, flow, forecasts CASCADE")
        .execute(&a.db)
        .await
        .unwrap();
    sqlx::query("UPDATE pause SET until = 'epoch', next_secs = 600")
        .execute(&a.db)
        .await
        .unwrap();
    let server = TestServer::new(service::router(Some(a.clone())));
    Site { sea, a, b, server }
}

async fn site() -> Site {
    site_with(ALL_MAX, drift::limits::FORECASTS_MAX, "no-such-folder").await
}

impl Site {
    fn move_clock(&self, secs: i64) {
        self.sea.clock.fetch_add(secs, Ordering::SeqCst);
    }

    async fn drop_at(&self, lat: f64, lon: f64, ip: &str) -> axum_test::TestResponse {
        self.server
            .post("/api/bottles")
            .add_header("fly-client-ip", ip)
            .json(&json!({"lat": lat, "lon": lon, "glass": "amber", "name": "Patient Lantern"}))
            .await
    }

    async fn sea_of(&self, id: i64) -> Value {
        let sea: Value = self.server.get("/api/sea").await.json();
        let bottles = sea["bottles"].as_array().unwrap().clone();
        bottles.into_iter().find(|b| b["id"] == id).unwrap()
    }
}

fn open_sea() -> (f64, f64) {
    (35.0, -45.0)
}

/// Asks for `n` cells that were not asked for before, from two machines at the same time. Returns
/// how many were given.
async fn ask(site: &Site, batch: i32, n: i32, purpose: Purpose) -> usize {
    let hour = T0 / 3600 + 1;
    let asked = (0..n).map(|i| {
        let state = if i % 2 == 0 {
            site.a.clone()
        } else {
            site.b.clone()
        };
        let (row, col) = (1000 + batch * 100 + i, 2000);
        tokio::spawn(async move { state.water(row, col, hour, purpose).await })
    });
    let results = futures_collect(asked).await;
    results.iter().filter(|r| r.is_ok()).count()
}

async fn futures_collect<T>(handles: impl Iterator<Item = tokio::task::JoinHandle<T>>) -> Vec<T> {
    let handles: Vec<_> = handles.collect();
    let mut out = Vec::new();
    for h in handles {
        out.push(h.await.unwrap());
    }
    out
}

fn only(minute: i64, hour: i64, day: i64, month: i64) -> Rates {
    Rates {
        minute,
        hour,
        day,
        month,
    }
}

#[tokio::test]
async fn the_minute_limit_holds_for_two_machines_and_forecasts_leave_room() {
    let site = site_with(
        only(10, 2000, 5500, 180_000),
        only(3, 1000, 3000, 90_000),
        "none",
    )
    .await;
    assert_eq!(ask(&site, 0, 40, Purpose::Forecast).await, 3);
    // the steps still have what is left of the minute
    assert_eq!(ask(&site, 1, 40, Purpose::Steps).await, 7);
    assert_eq!(site.sea.calls(), 10);
    site.move_clock(60);
    assert_eq!(ask(&site, 2, 40, Purpose::Steps).await, 10);
    site.sea.assert_clean();
}

#[tokio::test]
async fn the_hour_limit_holds_for_two_machines_and_the_window_rolls() {
    let site = site_with(only(200, 7, 5500, 180_000), ALL_MAX_FORECASTS, "none").await;
    assert_eq!(ask(&site, 0, 40, Purpose::Steps).await, 7);
    site.move_clock(120);
    assert_eq!(ask(&site, 1, 40, Purpose::Steps).await, 0);
    site.move_clock(3600);
    assert_eq!(ask(&site, 2, 40, Purpose::Steps).await, 7);
    assert_eq!(site.sea.calls(), 14);
    site.sea.assert_clean();
}

const ALL_MAX_FORECASTS: Rates = drift::limits::FORECASTS_MAX;

#[tokio::test]
async fn the_day_limit_holds_for_two_machines() {
    let site = site_with(only(200, 2000, 9, 180_000), ALL_MAX_FORECASTS, "none").await;
    assert_eq!(ask(&site, 0, 40, Purpose::Steps).await, 9);
    site.move_clock(2 * 3600);
    assert_eq!(ask(&site, 1, 40, Purpose::Steps).await, 0);
    site.move_clock(86_400);
    assert_eq!(ask(&site, 2, 40, Purpose::Steps).await, 9);
    site.sea.assert_clean();
}

#[tokio::test]
async fn the_month_limit_holds_for_two_machines() {
    let site = site_with(only(200, 2000, 5500, 11), ALL_MAX_FORECASTS, "none").await;
    assert_eq!(ask(&site, 0, 40, Purpose::Steps).await, 11);
    site.move_clock(3 * 86_400);
    assert_eq!(ask(&site, 1, 40, Purpose::Steps).await, 0);
    site.move_clock(31 * 86_400);
    assert_eq!(ask(&site, 2, 40, Purpose::Steps).await, 11);
    site.sea.assert_clean();
}

#[tokio::test]
async fn after_a_429_nothing_is_asked_until_the_pause_ends_and_it_doubles() {
    let site = site().await;
    site.sea.too_many.store(true, Ordering::SeqCst);
    let hour = T0 / 3600 + 1;
    let water = |s: &drift::State, row| {
        let s = s.clone();
        async move { s.water(row, 5, hour, Purpose::Steps).await }
    };
    assert_eq!(water(&site.a, 1).await.unwrap_err(), Unavailable::Limited);
    assert_eq!(site.sea.calls(), 1);
    assert_eq!(site.a.paused_until().await, Some(T0 + 600));
    // neither machine asks while the pause is on
    assert_eq!(water(&site.b, 2).await.unwrap_err(), Unavailable::Limited);
    site.move_clock(599);
    assert_eq!(water(&site.a, 3).await.unwrap_err(), Unavailable::Limited);
    assert_eq!(site.sea.calls(), 1);
    // after it, the next answer of 429 doubles it
    site.move_clock(2);
    assert_eq!(water(&site.a, 4).await.unwrap_err(), Unavailable::Limited);
    assert_eq!(site.sea.calls(), 2);
    assert_eq!(site.a.paused_until().await, Some(T0 + 601 + 1200));
    // and a good answer after that begins again with the first
    site.sea.too_many.store(false, Ordering::SeqCst);
    site.move_clock(1201);
    assert!(water(&site.a, 5).await.is_ok());
    let next: i32 = sqlx::query_scalar("SELECT next_secs FROM pause")
        .fetch_one(&site.a.db)
        .await
        .unwrap();
    assert_eq!(next, 600);
    site.sea.assert_clean();
}

#[tokio::test]
async fn a_cell_is_used_for_a_day_and_then_asked_for_again() {
    let site = site().await;
    let water = |s: &drift::State, hour: i64| {
        let s = s.clone();
        async move { s.water(1500, 5, hour, Purpose::Steps).await }
    };
    let hour = T0 / 3600;
    assert!(water(&site.a, hour).await.is_ok());
    // a day less a minute later both machines still use it, one from memory, one from the database
    site.move_clock(86_400 - 60);
    assert!(water(&site.a, hour + 23).await.is_ok());
    assert!(water(&site.b, hour + 23).await.is_ok());
    assert_eq!(site.sea.calls(), 1);
    site.move_clock(120);
    assert!(water(&site.b, hour + 24).await.is_ok());
    assert_eq!(site.sea.calls(), 2);
    // the other machine finds the new one in the database
    assert!(water(&site.a, hour + 24).await.is_ok());
    assert_eq!(site.sea.calls(), 2);
    site.sea.assert_clean();
}

#[tokio::test]
async fn a_bottle_is_moved_every_missed_hour_in_the_current() {
    let site = site().await;
    let (lat, lon) = open_sea();
    let response = site.drop_at(lat, lon, "1.1.1.1").await;
    response.assert_status_ok();
    let id = response.json::<Value>()["id"].as_i64().unwrap();
    site.move_clock(5 * 3600);
    assert_eq!(site.a.work().await, Done::Moved(5));
    let (hour, lon_u, meters): (i64, i32, i64) =
        sqlx::query_as("SELECT hour, lon, meters FROM bottles WHERE id = $1")
            .bind(id as i32)
            .fetch_one(&site.a.db)
            .await
            .unwrap();
    assert_eq!(hour, (T0 + 5 * 3600) / 3600);
    // 1 m/s to the east for 5 hours
    assert!((17_900..=18_100).contains(&meters), "{meters}");
    assert!(lon_u > -45_000_000 + 150_000, "{lon_u}");
    let entries: i32 =
        sqlx::query_scalar("SELECT sum(cardinality(lat))::int FROM days WHERE bottle = $1")
            .bind(id as i32)
            .fetch_one(&site.a.db)
            .await
            .unwrap();
    assert_eq!(entries, 6);
    // nothing to do the second time
    assert_eq!(site.a.work().await, Done::Moved(0));
    // the chart gets the current of its last hour, so that it can move on until the next
    let on_chart = site.sea_of(id).await;
    assert_eq!(on_chart["current"], json!([1.0, 0.0]));
    assert_eq!(on_chart["hour"], hour);
    assert_eq!(on_chart["from"], json!([lat, lon]));
    site.sea.assert_clean();
}

#[tokio::test]
async fn two_servers_work_the_same_hour_and_each_hour_is_moved_once() {
    let site = site().await;
    let (lat, lon) = open_sea();
    let id = site.drop_at(lat, lon, "1.1.1.1").await.json::<Value>()["id"]
        .as_i64()
        .unwrap() as i32;
    site.drop_at(lat + 5.0, lon, "1.1.1.2")
        .await
        .assert_status_ok();
    site.move_clock(4 * 3600);
    let (a, b) = (site.a.clone(), site.b.clone());
    let (x, y) = tokio::join!(
        tokio::spawn(async move { a.work().await }),
        tokio::spawn(async move { b.work().await })
    );
    let (x, y) = (x.unwrap(), y.unwrap());
    // two bottles of 4 hours each; if the second came in after the first was done it moved none
    let moved = |d: Done| if let Done::Moved(n) = d { n } else { 0 };
    assert_eq!(moved(x) + moved(y), 8, "{x:?} {y:?}");
    let entries: i32 =
        sqlx::query_scalar("SELECT sum(cardinality(lat))::int FROM days WHERE bottle = $1")
            .bind(id)
            .fetch_one(&site.a.db)
            .await
            .unwrap();
    assert_eq!(entries, 5);
    site.sea.assert_clean();
}

#[tokio::test]
async fn the_hours_of_a_bottle_are_never_changed_and_old_days_are_thinned() {
    let site = site().await;
    let (lat, lon) = open_sea();
    let id = site.drop_at(lat, lon, "1.1.1.1").await.json::<Value>()["id"]
        .as_i64()
        .unwrap() as i32;
    for sql in [
        "UPDATE days SET lat = ARRAY[1] WHERE bottle = $1",
        "UPDATE days SET first_hour = first_hour - 1 WHERE bottle = $1",
        "UPDATE days SET u = ARRAY[5::smallint] WHERE bottle = $1",
        "UPDATE days SET formula = 2 WHERE bottle = $1",
    ] {
        assert!(
            sqlx::query(sql).bind(id).execute(&site.a.db).await.is_err(),
            "{sql}"
        );
    }
    // a day of 24 hours from 100 days ago
    let day = (T0 / 86_400 - 100) as i32;
    sqlx::query(
        "INSERT INTO days (bottle, day, first_hour, spacing, formula, lat, lon, u, v, wave)
         SELECT $1, $2, $2 * 24, 1, 1, array_agg(i), array_agg(i), array_agg(0::smallint),
            array_agg(0::smallint), array_agg(0::smallint) FROM generate_series(0, 23) i",
    )
    .bind(id)
    .bind(day)
    .execute(&site.a.db)
    .await
    .unwrap();
    site.a.upkeep().await;
    let (spacing, lats): (i16, Vec<i32>) =
        sqlx::query_as("SELECT spacing, lat FROM days WHERE bottle = $1 AND day = $2")
            .bind(id)
            .bind(day)
            .fetch_one(&site.a.db)
            .await
            .unwrap();
    assert_eq!((spacing, lats), (6, vec![0, 6, 12, 18]));
    // the day of today is not thinned
    let today: i16 = sqlx::query_scalar("SELECT spacing FROM days WHERE bottle = $1 AND day = $2")
        .bind(id)
        .bind((T0 / 86_400) as i32)
        .fetch_one(&site.a.db)
        .await
        .unwrap();
    assert_eq!(today, 1);
}

#[tokio::test]
async fn a_visitor_drops_3_bottles_a_day_and_the_sea_holds_400() {
    let site = site().await;
    let (lat, lon) = open_sea();
    for i in 0..3 {
        site.drop_at(lat + f64::from(i), lon, "9.9.9.9")
            .await
            .assert_status_ok();
    }
    let fourth = site.drop_at(lat, lon, "9.9.9.9").await;
    fourth.assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert!(fourth.json::<Value>()["error"]
        .as_str()
        .unwrap()
        .contains("3 bottles"));
    // someone else may, and the day after the first visitor may again
    site.drop_at(lat, lon, "9.9.9.8").await.assert_status_ok();
    site.move_clock(86_401);
    site.drop_at(lat, lon, "9.9.9.9").await.assert_status_ok();
    // 400 at sea
    sqlx::query(
        "INSERT INTO bottles (name, glass, dropped_at, dropped_lat, dropped_lon, hour, lat, lon)
         SELECT 'Test Bottle', 'green', now(), 0, 0, 0, 0, 0 FROM generate_series(1, 400 - 5)",
    )
    .execute(&site.a.db)
    .await
    .unwrap();
    let full = site.drop_at(lat, lon, "9.9.9.7").await;
    full.assert_status(StatusCode::SERVICE_UNAVAILABLE);
    assert!(full.json::<Value>()["error"]
        .as_str()
        .unwrap()
        .contains("full"));
    site.sea.assert_clean();
}

#[tokio::test]
async fn a_bottle_has_the_glass_and_name_that_were_chosen_from_the_lists() {
    let site = site().await;
    let (lat, lon) = open_sea();
    let drop = |glass: &str, name: &str| {
        site.server
            .post("/api/bottles")
            .add_header("fly-client-ip", "6.6.6.6")
            .json(&json!({"lat": lat, "lon": lon, "glass": glass, "name": name}))
    };
    let dropped = drop("clear", "Quiet Heron").await;
    dropped.assert_status_ok();
    let id = dropped.json::<Value>()["id"].as_i64().unwrap();
    let bottle: Value = site.server.get(&format!("/api/bottles/{id}")).await.json();
    assert_eq!(
        (&bottle["name"], &bottle["glass"]),
        (&json!("Quiet Heron"), &json!("clear"))
    );
    for (glass, name) in [
        ("red", "Quiet Heron"),
        ("clear", "Call 555 0100"),
        ("clear", "Heron Quiet"),
    ] {
        let refused = drop(glass, name).await;
        refused.assert_status(StatusCode::BAD_REQUEST);
        assert!(refused.json::<Value>()["error"].is_string());
    }
    let missing = site
        .server
        .post("/api/bottles")
        .json(&json!({"lat": lat, "lon": lon}))
        .await;
    missing.assert_status(StatusCode::BAD_REQUEST);
    let words: Value = site.server.get("/api/words").await.json();
    assert_eq!(words["first"].as_array().unwrap().len(), 64);
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM bottles")
        .fetch_one(&site.a.db)
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn many_drops_at_once_from_one_visitor_are_3_bottles() {
    let site = site().await;
    let (lat, lon) = open_sea();
    // the same /64 is the same visitor
    let drops = (0..8).map(|i| {
        let state = if i % 2 == 0 {
            site.a.clone()
        } else {
            site.b.clone()
        };
        tokio::spawn(async move {
            let new = drift::drops::New {
                lat: Some(lat),
                lon: Some(lon),
                glass: "blue".into(),
                name: "Quiet Heron".into(),
            };
            let ip = format!("2001:db8:1:2::{i}");
            state.drop_bottle(&new, &ip).await.is_ok()
        })
    });
    let done = futures_collect(drops).await;
    assert_eq!(done.iter().filter(|ok| **ok).count(), 3);
}

/// More drops at once than the pool has connections: one that has its turn must not wait for a
/// connection that the others keep while they wait for theirs.
#[tokio::test]
async fn many_visitors_can_drop_a_bottle_at_once() {
    let site = site().await;
    let (lat, lon) = open_sea();
    let began = std::time::Instant::now();
    let drops = (0..20).map(|i| {
        let state = site.a.clone();
        tokio::spawn(async move {
            let new = drift::drops::New {
                lat: Some(lat),
                lon: Some(lon),
                glass: "blue".into(),
                name: "Quiet Heron".into(),
            };
            let dropped = state.drop_bottle(&new, &format!("10.0.0.{i}")).await;
            dropped.map_err(|problem| problem.message)
        })
    });
    for (i, dropped) in futures_collect(drops).await.into_iter().enumerate() {
        assert!(dropped.is_ok(), "visitor {i}: {dropped:?}");
    }
    assert!(began.elapsed().as_secs() < 5, "{:?}", began.elapsed());
}

#[tokio::test]
async fn a_database_that_fails_is_not_shown_as_a_limit() {
    let site = site().await;
    let (lat, lon) = open_sea();
    sqlx::query("ALTER TABLE drops RENAME TO lost")
        .execute(&site.a.db)
        .await
        .unwrap();
    let drop = site.drop_at(lat, lon, "9.9.9.9").await;
    let preview = site
        .server
        .get(&format!("/api/preview?lat={lat}&lon={lon}"))
        .await;
    sqlx::query("ALTER TABLE lost RENAME TO drops")
        .execute(&site.a.db)
        .await
        .unwrap();
    for answer in [drop, preview] {
        answer.assert_status(StatusCode::INTERNAL_SERVER_ERROR);
        assert!(answer.json::<Value>()["error"]
            .as_str()
            .unwrap()
            .starts_with("Something went wrong."));
    }
}

#[tokio::test]
async fn a_bottle_is_not_dropped_on_land_or_near_it_and_a_place_is_suggested() {
    let site = site().await;
    let land = site.drop_at(41.4, -71.7, "2.2.2.2").await;
    land.assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    let body: Value = land.json();
    assert!(
        body["error"]
            .as_str()
            .unwrap()
            .starts_with("That place is on land."),
        "{body}"
    );
    let (lat, lon) = (
        body["suggest"]["lat"].as_f64().unwrap(),
        body["suggest"]["lon"].as_f64().unwrap(),
    );
    assert!(
        (41.0..41.4).contains(&lat) && (-72.0..-71.3).contains(&lon),
        "{body}"
    );
    // the suggested place is taken
    site.drop_at(lat, lon, "2.2.2.2").await.assert_status_ok();
    let inland = site.drop_at(39.0, -98.0, "2.2.2.3").await;
    inland.assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    assert!(inland.json::<Value>().get("suggest").is_none());
    let nonsense = site
        .server
        .get("/api/preview")
        .add_query_param("lat", "95")
        .add_query_param("lon", "0")
        .await;
    nonsense.assert_status(StatusCode::BAD_REQUEST);
    assert!(nonsense.json::<Value>()["error"].is_string());
}

#[tokio::test]
async fn a_preview_is_one_call_and_after_30_an_hour_only_the_land_is_checked() {
    let site = site().await;
    let (lat, lon) = open_sea();
    let preview = |lat: f64, lon: f64| {
        site.server
            .get("/api/preview")
            .add_header("fly-client-ip", "3.3.3.3")
            .add_query_param("lat", lat)
            .add_query_param("lon", lon)
    };
    for i in 0..30 {
        let body: Value = preview(lat, lon + 0.5 * f64::from(i)).await.json();
        assert_eq!(body["current"], json!({"u": 1.0, "v": 0.0}));
    }
    // one call for each place
    assert_eq!(site.sea.calls(), 30);
    let over = preview(lat, lon).await;
    over.assert_status_ok();
    assert!(over.json::<Value>()["current"].is_null());
    // land is still told, and a place near it, without a call
    let land = preview(41.4, -71.7).await;
    land.assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    assert!(land.json::<Value>()["suggest"]["lat"].is_number());
    // and a bottle can be dropped
    site.drop_at(lat - 1.0, lon, "3.3.3.3")
        .await
        .assert_status_ok();
    assert_eq!(site.sea.calls(), 30);
    // the hour after, it works again
    site.move_clock(3601);
    assert_eq!(
        preview(lat, lon).await.json::<Value>()["current"]["u"],
        json!(1.0)
    );
    assert_eq!(site.sea.calls(), 30);
    site.sea.assert_clean();
}

async fn fill(site: &Site, n: i32) {
    sqlx::query("TRUNCATE bottles CASCADE")
        .execute(&site.a.db)
        .await
        .unwrap();
    let day = (T0 / 86_400) as i32;
    sqlx::query(
        "INSERT INTO bottles (id, name, glass, dropped_at, dropped_lat, dropped_lon, hour, lat, lon,
            meters) SELECT i, 'Gentle Heron', 'amber', to_timestamp($2::bigint), 35000000, -45000000,
            $1::bigint * 24, 35123456 + i, -45123456 - i, 123456
         FROM generate_series(1, $3) i",
    )
    .bind(day)
    .bind(T0 - 40 * 86_400)
    .bind(n)
    .execute(&site.a.db)
    .await
    .unwrap();
    // a point a day for 40 days
    sqlx::query(
        "INSERT INTO days (bottle, day, first_hour, spacing, formula, lat, lon, u, v, wave)
         SELECT b.id, d, d * 24, 6, 1, ARRAY[35123456 + d], ARRAY[-45123456 - d], ARRAY[0::smallint],
            ARRAY[0::smallint], ARRAY[0::smallint]
         FROM bottles b, generate_series($1 - 40, $1 - 1) d",
    )
    .bind(day)
    .execute(&site.a.db)
    .await
    .unwrap();
}

#[tokio::test]
async fn the_sea_is_30_days_of_tail_for_each_bottle_and_small() {
    let site = site().await;
    for n in [100, 400] {
        fill(&site, n).await;
        let response = site.server.get("/api/sea").await;
        response.assert_status_ok();
        assert_eq!(response.header("cache-control"), "no-store");
        let body = response.as_bytes().len();
        // for the report: cargo test -p drift --test server the_sea, then read this file
        std::fs::write(
            format!("{}/sea-{n}.txt", env!("CARGO_TARGET_TMPDIR")),
            format!("/api/sea with {n} bottles: {body} bytes"),
        )
        .unwrap();
        let json: Value = response.json();
        let bottles = json["bottles"].as_array().unwrap();
        assert_eq!(bottles.len(), n as usize);
        // 30 days: the first place in 1e-3 degrees and the steps after it
        let tail = bottles[0]["tail"].as_array().unwrap();
        assert_eq!(tail.len(), 60);
        assert_eq!((&tail[0], &tail[1]), (&json!(35_144), &json!(-45_144)));
        assert_eq!((&tail[2], &tail[3]), (&json!(0), &json!(0)));
        assert!(body < 450 * n as usize, "{body}");
        // kept for a few seconds: a bottle that is added shows at the next drop or hour's work
        site.move_clock(30);
    }
}

#[tokio::test]
async fn the_sea_has_the_bottles_that_ended_lately_and_all_of_the_fleet() {
    let site = site().await;
    fill(&site, 4).await;
    for (id, days_ago, fleet) in [(1, 10, false), (2, 40, false), (3, 400, true)] {
        sqlx::query(
            "UPDATE bottles SET state = 'ashore', end_place = '3 km from Horta, Portugal',
                ended_at = to_timestamp($2::bigint), fleet = $3 WHERE id = $1",
        )
        .bind(id)
        .bind(T0 - days_ago * 86_400)
        .bind(fleet)
        .execute(&site.a.db)
        .await
        .unwrap();
    }
    let sea: Value = site.server.get("/api/sea").await.json();
    let bottles = sea["bottles"].as_array().unwrap();
    let ids: Vec<i64> = bottles.iter().map(|b| b["id"].as_i64().unwrap()).collect();
    assert_eq!(ids, [1, 3, 4]);
    assert_eq!(bottles[0]["place"], "3 km from Horta, Portugal");
    assert_eq!(bottles[0]["state"], "ashore");
    assert!(bottles[0]["current"].is_null());
}

#[tokio::test]
async fn a_bottle_has_its_track_its_forecast_and_the_nearest_land() {
    let site = site().await;
    let (lat, lon) = open_sea();
    let id = site.drop_at(lat, lon, "4.4.4.4").await.json::<Value>()["id"]
        .as_i64()
        .unwrap();
    site.move_clock(3 * 3600);
    site.a.work().await;
    let body: Value = site.server.get(&format!("/api/bottles/{id}")).await.json();
    assert_eq!(body["state"], "sea");
    assert_eq!(body["track"].as_array().unwrap().len(), 4);
    // the forecast comes with its own request, and the card has it from then on
    assert!(body["forecast"].is_null(), "{body}");
    let ahead = format!("/api/bottles/{id}/forecast");
    let made: Value = site.server.get(&ahead).await.json();
    assert_eq!(made["forecast"]["points"].as_array().unwrap().len(), 169);
    assert_eq!(made["forecast"]["ashore"], false);
    let again: Value = site.server.get(&format!("/api/bottles/{id}")).await.json();
    assert_eq!(again["forecast"], made["forecast"]);
    // it is made again after a day, and the last one is given when there is no water for it
    let calls = site.sea.calls();
    site.move_clock(3600);
    assert_eq!(site.server.get(&ahead).await.json::<Value>(), made);
    assert_eq!(site.sea.calls(), calls);
    site.sea.too_many.store(true, Ordering::SeqCst);
    site.move_clock(86_400);
    assert_eq!(site.server.get(&ahead).await.json::<Value>(), made);
    site.sea.too_many.store(false, Ordering::SeqCst);
    site.move_clock(601);
    let later: Value = site.server.get(&ahead).await.json();
    assert!(later["forecast"]["made"].as_i64() > made["forecast"]["made"].as_i64());
    assert!(body["land"].is_null(), "no land within 300 km: {body}");
    // a bottle 11 km off Rhode Island has land to the north
    sqlx::query(
        "INSERT INTO bottles (id, name, glass, dropped_at, dropped_lat, dropped_lon, hour, lat, lon)
         VALUES (5, 'Calm Heron', 'blue', to_timestamp($1::bigint), 41300000, -71700000, $2,
            41300000, -71700000)",
    )
    .bind(T0)
    .bind(T0 / 3600 + 3)
    .execute(&site.a.db)
    .await
    .unwrap();
    let near: Value = site.server.get("/api/bottles/5").await.json();
    let (km, bearing) = (
        near["land"]["km"].as_f64().unwrap(),
        near["land"]["bearing"].as_f64().unwrap(),
    );
    assert!((4.0..15.0).contains(&km), "{near}");
    assert!(
        near["from_place"]
            .as_str()
            .unwrap()
            .ends_with("Rhode Island"),
        "{near}"
    );
    assert_eq!(near["passed"], json!([]));
    assert!(bearing < 40.0 || bearing > 320.0, "{near}");
    assert!(body["current"]["u"].as_f64().is_some());
    // a bottle whose trip has ended is expected nowhere
    sqlx::query(
        "UPDATE bottles SET state = 'ashore', ended_at = to_timestamp($2::bigint) WHERE id = $1",
    )
    .bind(id as i32)
    .bind(T0 + 3 * 3600)
    .execute(&site.a.db)
    .await
    .unwrap();
    let ended: Value = site.server.get(&format!("/api/bottles/{id}")).await.json();
    assert!(ended["forecast"].is_null(), "{ended}");
    site.server
        .get(&ahead)
        .await
        .assert_status(StatusCode::NOT_FOUND);
    let missing = site.server.get("/api/bottles/424242").await;
    missing.assert_status(StatusCode::NOT_FOUND);
    assert!(missing.json::<Value>()["error"].is_string());
    site.sea.assert_clean();
}

#[tokio::test]
async fn high_waves_are_told_once_for_each_storm() {
    let site = site().await;
    fill(&site, 1).await;
    // storms on two days in a row and one a week later, and waves of 5 m in between
    let day = (T0 / 86_400) as i32;
    for (ago, wave) in [(20, 640), (19, 710), (15, 500), (12, 600)] {
        sqlx::query("DELETE FROM days WHERE day = $1")
            .bind(day - ago)
            .execute(&site.a.db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO days (bottle, day, first_hour, spacing, formula, lat, lon, u, v, wave)
             VALUES (1, $1, $1::bigint * 24, 6, 1, ARRAY[1, 2], ARRAY[1, 2], ARRAY[0, 0],
                ARRAY[0, 0], ARRAY[300, $2])",
        )
        .bind(day - ago)
        .bind(wave)
        .execute(&site.a.db)
        .await
        .unwrap();
    }
    let body: Value = site.server.get("/api/bottles/1").await.json();
    let hour = |ago: i32| i64::from(day - ago) * 24 + 6;
    assert_eq!(body["waves"], json!([[hour(19), 7.1], [hour(12), 6.0]]));
}

#[tokio::test]
async fn the_daily_tracks_are_binary_and_do_not_change_within_a_day() {
    let site = site().await;
    fill(&site, 3).await;
    let first = site.server.get("/api/tracks").await;
    first.assert_status_ok();
    let bytes = first.as_bytes().to_vec();
    assert_eq!(&bytes[..4], b"DTRK");
    let word = |i: usize| u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap());
    assert_eq!((word(4), word(8), word(12)), (1, (T0 / 86_400) as u32, 3));
    // id, first day, points, and the first point in 1e-3 degrees
    assert_eq!(
        (word(16), word(20), word(24)),
        (1, (T0 / 86_400) as u32 - 40, 40)
    );
    assert_eq!(word(28) as i32, 35_144);
    let etag = first.header("etag");
    let again = site
        .server
        .get("/api/tracks")
        .add_header("if-none-match", etag.to_str().unwrap())
        .await;
    again.assert_status(StatusCode::NOT_MODIFIED);
    // a bottle that ends has its last place at the end, and the tag is another
    sqlx::query(
        "UPDATE bottles SET state = 'ashore', ended_at = to_timestamp($1::bigint),
            lat = 36000000, lon = 179999000 WHERE id = 1",
    )
    .bind(T0)
    .execute(&site.a.db)
    .await
    .unwrap();
    let ended = site
        .server
        .get("/api/tracks")
        .add_header("if-none-match", etag.to_str().unwrap())
        .await;
    ended.assert_status_ok();
    let bytes = ended.as_bytes().to_vec();
    let points = u32::from_le_bytes(bytes[24..28].try_into().unwrap()) as usize;
    assert_eq!(points, 41);
    let last = 36 + (points - 2) * 4;
    let step = |i: usize| i16::from_le_bytes(bytes[i..i + 2].try_into().unwrap());
    // from 35.144 N to 36 N
    assert_eq!(step(last), 856);
    site.move_clock(86_400);
    site.server
        .get("/api/tracks")
        .add_header("if-none-match", ended.header("etag").to_str().unwrap())
        .await
        .assert_status_ok();
}

#[tokio::test]
async fn the_tracks_are_made_again_when_a_bottle_catches_up() {
    let site = site().await;
    let (lat, lon) = open_sea();
    site.drop_at(lat, lon, "1.1.1.1").await.assert_status_ok();
    // the hour's work is 2 days late
    site.move_clock(2 * 86_400);
    let before = site.server.get("/api/tracks").await;
    site.a.work().await;
    let after = site.server.get("/api/tracks").await;
    assert_ne!(before.header("etag"), after.header("etag"));
    assert_eq!(after.as_bytes().len(), before.as_bytes().len() + 4);
}

#[tokio::test]
async fn the_flow_is_kept_and_the_last_day_is_served_when_todays_is_missing() {
    let site = site().await;
    let today = T0 / 86_400;
    // nothing yet and NOAA is down
    site.server
        .get("/api/flow")
        .await
        .assert_status(StatusCode::SERVICE_UNAVAILABLE);
    site.sea.flow_day.store(today, Ordering::SeqCst);
    site.move_clock(3601 + 3600);
    let response = site.server.get("/api/flow").await;
    response.assert_status_ok();
    let bytes = response.as_bytes().to_vec();
    assert_eq!(&bytes[..4], b"DFLW");
    assert_eq!(bytes.len(), 20 + 180 * 360 * 2);
    assert_eq!((bytes[20] as i8, bytes[21] as i8), (25, 5));
    assert_eq!(bytes[22], 0x80);
    assert_eq!(response.header("x-flow-date"), "2026-12-31");
    // a day later NOAA has nothing new: the last day is served with its date
    site.sea.flow_day.store(0, Ordering::SeqCst);
    site.move_clock(86_400);
    let date = || async {
        let response = site.server.get("/api/flow").await;
        response.assert_status_ok();
        response.header("x-flow-date").to_str().unwrap().to_string()
    };
    assert_eq!(date().await, "2026-12-31");
    // when there is a newer one, the first who asks still gets the old one, without waiting
    let asked = || *site.sea.flow_asked.lock().unwrap();
    for _ in 0..100 {
        if asked() == 3 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(asked(), 3);
    site.sea.flow_day.store(today + 1, Ordering::SeqCst);
    site.move_clock(3601);
    assert_eq!(date().await, "2026-12-31");
    for _ in 0..200 {
        if date().await == "2027-01-01" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(date().await, "2027-01-01");
    assert_eq!(asked(), 4);
}

#[tokio::test]
async fn the_fleet_is_imported_once() {
    let dir = format!("{}/fleet-test", env!("CARGO_TARGET_TMPDIR"));
    std::fs::create_dir_all(&dir).unwrap();
    let bottle = |id: i32,
                  state: &str,
                  ended: Option<i64>,
                  hour: i64,
                  hourly: i64,
                  count: usize| {
        json!({"id": id, "name": "Quiet Heron", "glass": "blue", "dropped_at": 48 * 3600,
            "state": state, "ended_at": ended,
            "hour": hour, "lat": 38_530_000, "lon": -28_630_000, "meters": 1000, "crest": null, "calm": 0,
            "first_hour": 48, "hourly_from": hourly, "count": count})
    };
    let fleet = json!({"formula": 1, "bottles": [
        bottle(1, "sea", None, 98, 96, 11),
        bottle(2, "ashore", Some(54 * 3600), 54, 72, 2),
    ]});
    std::fs::write(format!("{dir}/fleet.json"), fleet.to_string()).unwrap();
    // zigzag varints: 11 steps of (3, -2) and 2 of (100, 200)
    let varint = |n: i64, out: &mut Vec<u8>| {
        let mut z = ((n << 1) ^ (n >> 63)) as u64;
        while z >= 0x80 {
            out.push((z & 0x7f) as u8 | 0x80);
            z >>= 7;
        }
        out.push(z as u8);
    };
    let mut tracks = Vec::new();
    for _ in 0..11 {
        varint(3, &mut tracks);
        varint(-2, &mut tracks);
    }
    for _ in 0..2 {
        varint(100, &mut tracks);
        varint(200, &mut tracks);
    }
    std::fs::write(format!("{dir}/tracks.bin"), tracks).unwrap();
    let site = site_with(ALL_MAX, drift::limits::FORECASTS_MAX, &dir).await;
    assert_eq!(site.a.import_fleet().await.unwrap(), 2);
    assert_eq!(site.b.import_fleet().await.unwrap(), 0);
    let rows: Vec<(i32, i16, i64, i32)> = sqlx::query_as(
        "SELECT bottle, spacing, first_hour, cardinality(lat) FROM days ORDER BY bottle, day",
    )
    .fetch_all(&site.a.db)
    .await
    .unwrap();
    // bottle 1: two days at 6 hours, then 3 hours of the last day; bottle 2 ended
    assert_eq!(
        rows,
        vec![(1, 6, 48, 4), (1, 6, 72, 4), (1, 1, 96, 3), (2, 6, 48, 2)]
    );
    let place = |id: i32| {
        sqlx::query_as::<_, (String, bool, Option<String>)>(
            "SELECT state, ended_at IS NOT NULL, end_place FROM bottles WHERE id = $1",
        )
        .bind(id)
        .fetch_one(&site.a.db)
    };
    let (state, ended, place_2) = place(2).await.unwrap();
    assert_eq!((state.as_str(), ended), ("ashore", true));
    let place_2 = place_2.unwrap();
    assert!(place_2.ends_with(", Portugal"), "{place_2}");
    assert_eq!(place(1).await.unwrap().2, None);
    // long ago a trip has one point a day, and then the place where it ended
    let body: Value = site.server.get("/api/bottles/2").await.json();
    assert_eq!(
        body["track"],
        json!([[48, 0.0001, 0.0002], [54, 38.53, -28.63]])
    );
}
