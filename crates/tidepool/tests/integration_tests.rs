//! The readings and checkpoints against the test database (`bin/test-db.sh`), with a server that
//! answers for the National Weather Service, NOAA, the University of Maine, the Geological Survey, the
//! Aviation Weather Center, the Environment Agency, and the coastal monitoring programmes.

use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use axum_test::TestServer;
use jiff::{SignedDuration, Timestamp};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tidepool::{
    checkpoints::due,
    readings::Reading,
    service,
    sources::{Site, BAR_HARBOR, MONTEREY, PORTHLEVEN, QUONNIE, SITES},
    CcoKey, Config,
};
use tidepool_sim::{
    chapter::Chapter,
    checkpoint::Checkpoint,
    place::{Place, PLACES},
    pool::Pool,
    readings as sim,
    rules::Rules,
    simulation::{Simulation, LOOK_BACK, VERSION},
    world::World,
};

/// The products that are down, and how often anything was asked for.
#[derive(Default)]
struct Sources {
    down: Vec<&'static str>,
    asked: usize,
    /// The buoys of the coastal monitoring programmes that were asked for, and what they say in place
    /// of an answer.
    coastal: Vec<String>,
    refusal: Option<(u16, &'static str)>,
    /// The keys that they were asked with, and those that they don't know.
    keys: Vec<String>,
    unknown: Vec<&'static str>,
}

type Shared = Arc<Mutex<Sources>>;

fn is_down(sources: &Shared, product: &str) -> bool {
    let mut sources = sources.lock().unwrap();
    sources.asked += 1;
    sources.down.contains(&product)
}

async fn weather(State(sources): State<Shared>) -> Response {
    if is_down(&sources, "weather") {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    let at = Timestamp::now() - SignedDuration::from_mins(20);
    let measure = |unit: &str, value: f64| json!({ "unitCode": unit, "value": value });
    Json(json!({ "features": [{ "properties": {
        "timestamp": at.to_string(),
        "textDescription": "Mostly Cloudy",
        "temperature": measure("wmoUnit:degC", 6.7),
        "windSpeed": measure("wmoUnit:km_h-1", 11.16),
        "windDirection": measure("wmoUnit:degree_(angle)", 220.0),
        "cloudLayers": [{ "amount": "BKN" }],
    }}]}))
    .into_response()
}

async fn gauge(
    State(sources): State<Shared>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let station = query["station"].as_str();
    let known = ["8510560", "9413450", "1612480", "8413320"];
    assert!(known.contains(&station), "{station}");
    assert_eq!(
        (&*query["units"], &*query["time_zone"]),
        ("metric", "gmt"),
        "{query:?}"
    );
    let product = query["product"].as_str();
    if is_down(&sources, product) {
        let none = json!({ "error": { "message": "No data was found." } });
        return Json(none).into_response();
    }
    let (name, value) = match product {
        "water_temperature" => ("data", "9.6"),
        "water_level" => ("data", "0.340"),
        "predictions" => ("predictions", "0.443"),
        other => panic!("{other}"),
    };
    let at = Timestamp::now() - SignedDuration::from_mins(10);
    let at = at.strftime("%Y-%m-%d %H:%M").to_string();
    Json(json!({ name: [{ "t": at, "v": value }] })).into_response()
}

/// The gauge in Wickford Harbor.
async fn thermometer(
    State(sources): State<Shared>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let asked = ["monitoring_location_id", "parameter_code"].map(|name| query[name].as_str());
    assert_eq!(asked, ["USGS-413413071270400", "00010"]);
    if is_down(&sources, "thermometer") {
        return Json(json!({ "features": [] })).into_response();
    }
    let at = Timestamp::now() - SignedDuration::from_mins(70);
    Json(json!({ "features": [{ "properties": {
        "time": at.to_string(), "value": "8.8", "unit_of_measure": "degC",
    }}]}))
    .into_response()
}

/// The latest is without waves, as every other line of a buoy's table can be.
async fn buoy(State(sources): State<Shared>) -> Response {
    if is_down(&sources, "waves") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let line = |minutes: i64, waves: &str| {
        let at = Timestamp::now() - SignedDuration::from_mins(minutes);
        format!("{} MM {waves} 15.9\n", at.strftime("%Y %m %d %H %M"))
    };
    let names = "#YY  MM DD hh mm WDIR WVHT MWD WTMP\n#yr  mo dy hr mn degT m degT degC\n";
    format!("{names}{}{}", line(10, "MM MM"), line(40, "1.8 290")).into_response()
}

/// The buoys off Maine, which are asked for what they measured since a time.
async fn off_maine(
    State(sources): State<Shared>,
    Path(name): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let nearest = name == "I01_waves.csv";
    assert!(nearest || name == "E01_waves.csv", "{name}");
    // `time>` is the name, and what follows `=` the value.
    let since: Timestamp = query["time>"].parse().unwrap();
    assert!(since < Timestamp::now());
    let columns = "time,significant_wave_height,mean_wave_direction";
    assert!(query.contains_key(columns), "{query:?}");
    if is_down(&sources, "waves") || (nearest && is_down(&sources, "nearest")) {
        return (StatusCode::NOT_FOUND, "Error { code=404; }").into_response();
    }
    let at = Timestamp::now() - SignedDuration::from_mins(50);
    let row = if nearest { "1.8,290.2" } else { "2.1,118.4" };
    let at = at.strftime("%Y-%m-%dT%H:%M:%SZ");
    format!("{columns}\nUTC,m,degree\n{at},{row}\n").into_response()
}

/// The airfield near Porthleven.
async fn airfield(
    State(sources): State<Shared>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let asked = ["ids", "format", "hours"].map(|name| query[name].as_str());
    assert_eq!(asked, ["EGDR", "json", "3"]);
    if is_down(&sources, "weather") {
        return Json(json!([])).into_response();
    }
    let at = Timestamp::now() - SignedDuration::from_mins(20);
    Json(json!([{
        "obsTime": at.as_second(), "temp": 8, "dewp": 2, "wdir": 300, "wspd": 23, "wgst": 33,
        "altim": 1005, "wxString": "-RA", "cover": "BKN", "clouds": [{ "cover": "BKN" }],
    }]))
    .into_response()
}

/// The gauge in Newlyn, with a level that is no tide there.
async fn newlyn(State(sources): State<Shared>, Path(gauge): Path<String>) -> Response {
    assert_eq!(gauge, "E72224-level-tidal_level-Mean-15_min-m");
    if is_down(&sources, "water_level") {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    let at = Timestamp::now() - SignedDuration::from_mins(25);
    let at = at.strftime("%Y-%m-%dT%H:%M:%SZ").to_string();
    Json(json!({ "items": [{ "dateTime": at, "value": 9.0 }] })).into_response()
}

/// The keys for the buoys off Cornwall, and the site that each is for.
const KEYS: [(&str, &str); 2] = [
    ("new-key", "https://tidepools.earth/"),
    ("old-key", "https://kominick.com/"),
];

/// The first `count` of them.
fn cco_keys(count: usize) -> Vec<CcoKey> {
    let keys = KEYS.into_iter().take(count);
    keys.map(|(key, site)| CcoKey {
        key: key.to_string(),
        site,
    })
    .collect()
}

/// The buoys off Cornwall. They take a key in a header alone, and only for its own domain.
async fn coastal(
    State(sources): State<Shared>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let key = headers["x-api-key"].to_str().unwrap();
    let referer = headers["referer"].to_str().unwrap();
    assert!(KEYS.contains(&(key, referer)), "{key} from {referer}");
    assert_eq!(query.len(), 1, "nothing but the buoy: {query:?}");
    let buoy = query["sensor"].clone();
    let mut sources = sources.lock().unwrap();
    sources.coastal.push(buoy.clone());
    sources.keys.push(key.to_string());
    if sources.unknown.contains(&key) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if let Some((status, wait)) = sources.refusal {
        let status = StatusCode::from_u16(status).unwrap();
        return (status, [("retry-after", wait)]).into_response();
    }
    let at = Timestamp::now() - SignedDuration::from_mins(35);
    let silent = sources.down.contains(&"nearest") && buoy == "107";
    let (hs, sst) = match buoy.as_str() {
        _ if silent || sources.down.contains(&"waves") => ("9999", "9999"),
        "107" => ("1.800", "9.600"),
        "75" => ("0.900", "9.400"),
        other => panic!("{other}"),
    };
    Json(
        json!({ "type": "FeatureCollection", "features": [{ "properties": {
            "id": buoy, "date": at.strftime("%Y%m%d#%H%M%S").to_string(),
            "hs": hs, "sst": sst, "pdir": "290.000", "QCflag": null,
        }}]}),
    )
    .into_response()
}

/// The site without readings, and where they come from.
async fn site() -> (TestServer, tidepool::State, Shared) {
    let sources = Shared::default();
    let fake = Router::new()
        .route("/stations/KWST/observations", get(weather))
        .route("/stations/KMRY/observations", get(weather))
        .route("/stations/PHNG/observations", get(weather))
        .route("/gauge", get(gauge))
        .route(
            "/usgs/collections/latest-continuous/items",
            get(thermometer),
        )
        .route("/buoys/46236.txt", get(buoy))
        .route("/buoys/51202.txt", get(buoy))
        .route("/stations/KBHB/observations", get(weather))
        .route("/maine/{name}", get(off_maine))
        .route("/metar", get(airfield))
        .route("/agency/id/measures/{gauge}/readings", get(newlyn))
        .route("/cco/observations/waves/latest.geojson", get(coastal))
        .with_state(sources.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let there = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async { axum::serve(listener, fake).await.unwrap() });
    let config = Config::load();
    let config = Config {
        database_url: common::test_utils::own_database(&config.database_url),
        weather_url: there.clone(),
        gauge_url: format!("{there}/gauge"),
        buoy_url: format!("{there}/buoys"),
        neracoos_url: format!("{there}/maine"),
        usgs_url: format!("{there}/usgs"),
        metar_url: format!("{there}/metar"),
        agency_url: format!("{there}/agency"),
        cco_url: format!("{there}/cco"),
        cco_keys: cco_keys(1),
        ..config
    };
    let state = service::init(config).await.expect("the test database");
    for table in ["readings", "checkpoints", "asked"] {
        sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM {table}")))
            .execute(&state.db)
            .await
            .unwrap();
    }
    let server = TestServer::new(service::router(Some(state.clone())));
    (server, state, sources)
}

/// The start of an hour that is `hours` from now.
fn hour(hours: i64) -> Timestamp {
    let now = Timestamp::now().as_second().div_euclid(3600);
    Timestamp::from_second((now + hours) * 3600).unwrap()
}

async fn readings(server: &TestServer, from: Timestamp, to: Timestamp) -> Value {
    readings_of(server, "", from, to).await
}

async fn readings_of(server: &TestServer, place: &str, from: Timestamp, to: Timestamp) -> Value {
    let path = format!(
        "/api/inputs?{place}from={}&to={}",
        from.as_second(),
        to.as_second()
    );
    let response = server.get(&path).await;
    response.assert_status_ok();
    assert_eq!(response.header("cache-control"), "no-store");
    response.json::<Value>()["readings"].take()
}

#[tokio::test]
async fn what_is_measured_is_kept_and_shown() {
    let (server, state, _) = site().await;
    let mut reading = Reading::default();
    state
        .measure(&QUONNIE, &mut reading, Timestamp::now())
        .await;
    let starts = hour(2);
    assert!(state.keep(&QUONNIE, starts, &reading).await.unwrap());

    let shown = readings(&server, hour(0), hour(3)).await;
    let row = &shown[0];
    assert_eq!(shown.as_array().unwrap().len(), 1);
    assert_eq!(row["from"], starts.as_second());
    for (name, value) in [
        ("needs", json!(1)),
        ("sky", json!("Mostly Cloudy")),
        ("air", json!(67)),
        ("wind", json!(112)),
        ("windFrom", json!(220)),
        ("cloud", json!(75)),
        ("water", json!(88)),
        ("waterStation", json!("413413071270400")),
        ("surge", json!(-103)),
    ] {
        assert_eq!(row[name], value, "{name}");
    }
    assert!(row["waterAt"].as_i64().unwrap() < Timestamp::now().as_second());
    assert_eq!(row.get("gust"), None, "what is missing is left out");
    // The last hour asked for is not included.
    assert_eq!(readings(&server, hour(0), starts).await, json!([]));
}

/// Each place has rows of its own for the same hour, and only the open coast has waves.
#[tokio::test]
async fn places_are_kept_apart() {
    let (server, state, sources) = site().await;
    for site in SITES {
        let mut reading = Reading::default();
        state.measure(site, &mut reading, Timestamp::now()).await;
        assert!(reading.weather.is_some() && reading.sea.is_some());
        assert_eq!(reading.waves.is_some(), site.key != "quonnie");
        assert!(state.keep(site, hour(2), &reading).await.unwrap());
        assert!(!state.keep(site, hour(2), &reading).await.unwrap());
    }
    let ours = readings(&server, hour(0), hour(3)).await;
    let named = readings_of(&server, "place=quonnie&", hour(0), hour(3)).await;
    assert_eq!(ours, named, "a page that does not say is the pond's");
    assert_eq!(ours.as_array().unwrap().len(), 1);
    assert_eq!((&ours[0]["needs"], ours[0].get("waves")), (&json!(1), None));

    // The rules in the database are the pond's. The others go by those that are built in.
    let span = format!("from={}&to={}", hour(0).as_second(), hour(4).as_second());
    let others = [
        ("monterey", 2),
        ("oahu", 3),
        ("bar-harbor", 4),
        ("porthleven", 8),
    ];
    for (place, needs) in others {
        let path = format!("/api/inputs?place={place}&{span}");
        let theirs = server.get(&path).await.json::<Value>();
        assert_eq!(theirs["rules"], json!([]), "{place}");
        let rows = theirs["readings"].as_array().unwrap();
        assert_eq!(rows.len(), 1, "{place}");
        for (name, value) in [("needs", needs), ("waves", 180), ("wavesFrom", 290)] {
            assert_eq!(rows[0][name], value, "{name} of {place}");
        }
        let water = (&rows[0]["water"], rows[0].get("waterStation"));
        assert_eq!(water, (&json!(96), None), "{place}");
        assert_eq!(rows[0].get("wavesStation"), None, "{place}");
        assert!(rows[0]["wavesAt"].as_i64().unwrap() < Timestamp::now().as_second());
    }
    let nowhere = server
        .get(&format!("/api/inputs?place=atlantis&{span}"))
        .await;
    nowhere.assert_status_bad_request();
    let unknown = sqlx::query(
        "INSERT INTO readings (place, starts, needs) VALUES ('atlantis', to_timestamp($1), 1)",
    )
    .bind(hour(2).as_second() as f64)
    .execute(&state.db)
    .await;
    let refusal = unknown.unwrap_err().into_database_error().unwrap();
    assert!(refusal.is_foreign_key_violation(), "{refusal}");

    sources.lock().unwrap().down = vec!["waves"];
    let mut reading = Reading::default();
    state
        .measure(&MONTEREY, &mut reading, Timestamp::now())
        .await;
    assert!(reading.waves.is_none() && reading.sea.is_some());
}

/// Buoys off Maine go silent in winter storms.
#[tokio::test]
async fn a_buoy_farther_away_stands_in() {
    let (_, state, sources) = site().await;
    for (down, waves) in [
        (vec![], Some((180, Some(290)))),
        (vec!["nearest"], Some((210, Some(118)))),
        (vec!["waves"], None),
    ] {
        sources.lock().unwrap().down = down;
        let found = state.waves(&BAR_HARBOR, Timestamp::now()).await;
        assert_eq!(found.map(|w| (w.height, w.from)), waves);
    }
}

/// What is measured in Cornwall reads as it does in America.
#[tokio::test]
async fn porthleven_is_measured_too() {
    let (server, state, _) = site().await;
    let mut reading = Reading::default();
    let now = Timestamp::now();
    state.measure(&PORTHLEVEN, &mut reading, now).await;
    assert!(state.keep(&PORTHLEVEN, hour(2), &reading).await.unwrap());
    let shown = readings_of(&server, "place=porthleven&", hour(2), hour(3)).await;
    for (name, value) in [
        ("sky", json!("Light Rain")),
        ("air", json!(80)),
        ("wind", json!(426)),
        ("gust", json!(611)),
        ("windFrom", json!(300)),
        ("cloud", json!(75)),
        ("humidity", json!(66)),
        ("pressure", json!(10050)),
    ] {
        assert_eq!(shown[0][name], value, "{name}");
    }
    // The tide is what the pool goes by, never more than 6.5 meters there.
    let sea = reading.sea.unwrap();
    assert!((0..6500).contains(&sea.predicted), "{sea:?}");
    assert_eq!(sea.level, 9000);
    assert_eq!(shown[0]["surge"], sea.level - sea.predicted);
}

/// The buoys measure once in half an hour, and are asked no more often than that by all servers
/// together (SIDE-14).
#[tokio::test]
async fn a_buoy_off_cornwall_is_asked_once_for_all_servers() {
    let (_, state, sources) = site().await;
    let another = service::init(state.config.clone()).await.unwrap();
    let now = Timestamp::now();
    let (waves, water, theirs, theirs_too) = tokio::join!(
        state.waves(&PORTHLEVEN, now),
        state.water(&PORTHLEVEN, now),
        another.waves(&PORTHLEVEN, now),
        another.water(&PORTHLEVEN, now),
    );
    let found = waves.as_ref().map(|w| (w.height, w.from, w.station));
    assert_eq!(found, Some((180, Some(290), None)));
    let found = water.as_ref().map(|w| (w.degrees, w.station));
    assert_eq!(found, Some((96, None)));
    assert_eq!((waves, water), (theirs, theirs_too));
    assert_eq!(sources.lock().unwrap().coastal, ["107"]);

    // It is asked again when the time is over.
    let sooner = "UPDATE asked SET again = now() - interval '1 second'";
    sqlx::query(sooner).execute(&state.db).await.unwrap();
    assert!(another.waves(&PORTHLEVEN, now).await.is_some());
    assert_eq!(sources.lock().unwrap().coastal, ["107", "107"]);
}

/// The one off Penzance does when the nearest is silent, and the page says so.
#[tokio::test]
async fn another_buoy_off_cornwall_stands_in() {
    let (server, state, sources) = site().await;
    sources.lock().unwrap().down = vec!["nearest"];
    let mut reading = Reading::default();
    let now = Timestamp::now();
    state.measure(&PORTHLEVEN, &mut reading, now).await;
    assert!(state.keep(&PORTHLEVEN, hour(2), &reading).await.unwrap());
    let shown = readings_of(&server, "place=porthleven&", hour(2), hour(3)).await;
    for (name, value) in [
        ("waves", json!(90)),
        ("wavesStation", json!("75")),
        ("water", json!(94)),
        ("waterStation", json!("75")),
    ] {
        assert_eq!(shown[0][name], value, "{name}");
    }
    let mut asked = sources.lock().unwrap().coastal.clone();
    asked.sort();
    assert_eq!(asked, ["107", "75"]);
}

/// They have an end in mind when they say no, and no other buoy is asked for before it.
#[tokio::test]
async fn the_buoys_are_left_alone_when_they_say_so() {
    let (_, state, sources) = site().await;
    let now = Timestamp::now();
    for (status, wait, seconds) in [
        (429, "120", 120),
        (429, "1", 60),
        (503, "5", 3600),
        (401, "", 86_400),
        (403, "", 86_400),
    ] {
        sqlx::query("DELETE FROM asked")
            .execute(&state.db)
            .await
            .unwrap();
        *sources.lock().unwrap() = Sources {
            refusal: Some((status, wait)),
            ..Sources::default()
        };
        assert!(state.waves(&PORTHLEVEN, now).await.is_none());
        assert!(state.water(&PORTHLEVEN, now).await.is_none());
        assert_eq!(sources.lock().unwrap().coastal, ["107"], "{status}");
        let left: f64 = sqlx::query_scalar(
            "SELECT extract(epoch FROM again - now())::float8 FROM asked WHERE what = 'cco'",
        )
        .fetch_one(&state.db)
        .await
        .unwrap();
        let seconds = f64::from(seconds);
        assert!(
            (seconds - 30.0..=seconds).contains(&left),
            "{status}: {left}"
        );
    }
}

/// An answer that did not come leaves the one before it, for as long as that says something.
#[tokio::test]
async fn the_last_answer_of_a_buoy_stays() {
    let (_, state, sources) = site().await;
    let now = Timestamp::now();
    let first = state.waves(&PORTHLEVEN, now).await;
    assert!(first.is_some());
    sources.lock().unwrap().refusal = Some((500, ""));
    let sooner = "UPDATE asked SET again = now() - interval '1 second'";
    sqlx::query(sooner).execute(&state.db).await.unwrap();
    assert_eq!(state.waves(&PORTHLEVEN, now).await, first);
    assert_eq!(sources.lock().unwrap().coastal, ["107", "107"]);
    let later = now + SignedDuration::from_hours(3);
    assert_eq!(state.waves(&PORTHLEVEN, later).await, None);
}

#[tokio::test]
async fn no_buoy_off_cornwall_is_asked_without_a_key() {
    let (_, state, sources) = site().await;
    let config = Config {
        cco_keys: Vec::new(),
        ..state.config.clone()
    };
    let without = service::init(config).await.unwrap();
    assert!(without.waves(&PORTHLEVEN, Timestamp::now()).await.is_none());
    assert!(sources.lock().unwrap().coastal.is_empty());
}

/// Every half hour has its waves while the keys change (SIDE-14).
#[tokio::test]
async fn the_other_key_is_used_when_the_first_is_refused() {
    let (_, state, sources) = site().await;
    let config = Config {
        cco_keys: cco_keys(2),
        ..state.config.clone()
    };
    let both = service::init(config).await.unwrap();
    let now = Timestamp::now();
    for (unknown, refusal, asked, is_found, is_paused) in [
        (vec![], None, vec!["new-key"], true, false),
        (
            vec!["new-key"],
            None,
            vec!["new-key", "old-key"],
            true,
            false,
        ),
        (
            vec!["new-key", "old-key"],
            None,
            vec!["new-key", "old-key"],
            false,
            true,
        ),
        // That is no refusal of the key, and the other one would only be asking again.
        (vec![], Some((429, "120")), vec!["new-key"], false, true),
        (vec![], Some((500, "")), vec!["new-key"], false, false),
    ] {
        sqlx::query("DELETE FROM asked")
            .execute(&state.db)
            .await
            .unwrap();
        let what = format!("{unknown:?} {refusal:?}");
        *sources.lock().unwrap() = Sources {
            unknown,
            refusal,
            ..Sources::default()
        };
        let waves = both.waves(&PORTHLEVEN, now).await;
        // The answer is for the nearest, so the other buoy is not asked when it has one or a pause.
        let keys = sources.lock().unwrap().keys.clone();
        assert_eq!(keys[..asked.len()], asked, "{what}");
        assert_eq!(waves.is_some(), is_found, "{what}");
        let paused: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT FROM asked WHERE what = 'cco')")
                .fetch_one(&state.db)
                .await
                .unwrap();
        assert_eq!(paused, is_paused, "{what}");
        if is_found || is_paused {
            assert_eq!(keys.len(), asked.len(), "{what}");
        }
    }
}

/// It does so only until the other one answers again.
#[tokio::test]
async fn the_tide_gauge_stands_in_for_the_thermometer() {
    let (server, state, sources) = site().await;
    sources.lock().unwrap().down = vec!["thermometer"];
    let mut reading = Reading::default();
    let now = Timestamp::now();
    state.measure(&QUONNIE, &mut reading, now).await;
    assert!(state.keep(&QUONNIE, hour(2), &reading).await.unwrap());
    let shown = readings(&server, hour(2), hour(3)).await;
    let water = (&shown[0]["water"], shown[0].get("waterStation"));
    assert_eq!(water, (&json!(96), None));

    let degrees = |reading: &Reading| reading.water.as_ref().map(|w| w.degrees);
    sources.lock().unwrap().down = vec!["thermometer", "water_temperature"];
    state.measure(&QUONNIE, &mut reading, now).await;
    assert_eq!(degrees(&reading), Some(96), "better than none");
    sources.lock().unwrap().down = vec![];
    state.measure(&QUONNIE, &mut reading, now).await;
    assert_eq!(degrees(&reading), Some(88));
}

/// Everyone's pool is worked out from the rows, so the past has to stay as it is.
#[tokio::test]
async fn a_row_is_never_changed_or_late() {
    let (server, state, _) = site().await;
    let mut reading = Reading::default();
    state
        .measure(&QUONNIE, &mut reading, Timestamp::now())
        .await;
    assert!(state.keep(&QUONNIE, hour(2), &reading).await.unwrap());
    if let Some(water) = &mut reading.water {
        water.degrees = 300;
    }
    assert!(
        !state.keep(&QUONNIE, hour(2), &reading).await.unwrap(),
        "a second"
    );
    assert!(
        !state.keep(&QUONNIE, hour(0), &reading).await.unwrap(),
        "late"
    );
    let soon = Timestamp::now() + SignedDuration::from_secs(80);
    assert!(
        !state.keep(&QUONNIE, soon, &reading).await.unwrap(),
        "too close"
    );
    let shown = readings(&server, hour(-1), hour(3)).await;
    assert_eq!(shown.as_array().unwrap().len(), 1);
    assert_eq!(shown[0]["water"], 88);
}

#[tokio::test]
async fn one_source_that_is_down_does_not_stop_the_others() {
    let (server, state, sources) = site().await;
    sources.lock().unwrap().down = vec!["weather", "predictions"];
    let mut reading = Reading::default();
    state
        .measure(&QUONNIE, &mut reading, Timestamp::now())
        .await;
    assert!(reading.weather.is_none() && reading.sea.is_none());
    assert!(state.keep(&QUONNIE, hour(2), &reading).await.unwrap());
    let shown = readings(&server, hour(2), hour(3)).await;
    assert_eq!(shown[0]["water"], 88);
    for missing in ["sky", "wind", "surge", "weatherAt"] {
        assert_eq!(shown[0].get(missing), None, "{missing}");
    }

    // What is known is not asked for again.
    *sources.lock().unwrap() = Sources::default();
    state
        .measure(&QUONNIE, &mut reading, Timestamp::now())
        .await;
    assert_eq!(sources.lock().unwrap().asked, 3);
    assert!(reading.weather.is_some() && reading.sea.is_some());
}

/// The same days of another year are asked for in the same way.
#[tokio::test]
async fn old_readings_stay() {
    let (server, state, _) = site().await;
    let then = hour(-365 * 24);
    sqlx::query(
        "INSERT INTO readings (place, starts, needs, water)
         VALUES ('quonnie', to_timestamp($1), 1, 71)",
    )
    .bind(then.as_second() as f64)
    .execute(&state.db)
    .await
    .unwrap();
    let month = SignedDuration::from_hours(30 * 24);
    let shown = readings(&server, then - month / 2, then + month / 2).await;
    assert_eq!(shown[0]["water"], 71);
    assert_eq!(readings(&server, hour(-48), hour(2)).await, json!([]));
}

#[tokio::test]
async fn no_more_than_a_pool_at_once() {
    let (server, _, _) = site().await;
    for (from, to) in [
        ("0", "1800000000"),
        ("10", "5"),
        ("-9000000000000000000", "9000000000000000000"),
        ("x", "5"),
    ] {
        let response = server
            .get(&format!("/api/inputs?from={from}&to={to}"))
            .await;
        response.assert_status_bad_request();
    }
}

#[tokio::test]
async fn without_a_database_there_are_no_readings() {
    let server = TestServer::new(service::router(None));
    let response = server.get("/api/inputs?from=0&to=1").await;
    response.assert_status_not_found();
}

/// A page can't be asked for more than there is, or it would stop.
#[tokio::test]
async fn the_page_can_follow_all_there_is() {
    let version = VERSION as i32;
    let simulated = PLACES.map(|place| (place.key, place.needs as i32));
    let measured = SITES.map(|site: &Site| (site.key, site.needs));
    assert_eq!(simulated, measured);
    assert!(measured.iter().all(|(_, needs)| *needs <= version));
    let (_, state, _) = site().await;
    let mut known: Vec<String> = sqlx::query_scalar("SELECT key FROM places")
        .fetch_all(&state.db)
        .await
        .unwrap();
    known.sort();
    let mut keys = SITES.map(|site: &Site| site.key);
    keys.sort();
    assert_eq!(known, keys, "a place needs a row in `places`");
    let sets: Vec<(i32, Value)> =
        sqlx::query_as("SELECT needs, rules FROM rules WHERE place = 'quonnie' ORDER BY starts")
            .fetch_all(&state.db)
            .await
            .unwrap();
    // What counts before there are any is built into the page, and is the same: at first, and since the
    // third and the fourth simulation.
    let quonnie = place("quonnie");
    let simulations = [1, 3, 4].map(|number| Simulation::numbered(number).unwrap());
    assert_eq!(sets.len(), simulations.len());
    for (simulation, (needs, rules)) in simulations.into_iter().zip(sets) {
        let built = Rules::built_in(quonnie, simulation);
        assert_eq!((needs as u32, needs <= version), (built.needs, true));
        let mut built: Value = serde_json::from_str(&built.json(quonnie)).unwrap();
        built.as_object_mut().unwrap().remove("needs");
        assert_eq!(rules, built);
    }
}

/// The rules of the migration are for every kind, and each set counts from its own time.
#[tokio::test]
async fn rules_come_with_the_time_they_count_from() {
    let (server, state, _) = site().await;
    let rules = |from: i64, to: i64| {
        let path = format!(
            "/api/inputs?from={}&to={}",
            hour(from).as_second(),
            hour(to).as_second()
        );
        let asked = server.get(&path);
        async { asked.await.json::<Value>()["rules"].take() }
    };
    let first = rules(-24, 5).await;
    assert_eq!(first.as_array().unwrap().len(), 3);
    assert_eq!(
        [&first[0]["needs"], &first[1]["needs"], &first[2]["needs"]],
        [1, 6, 7]
    );
    assert_eq!(first[0]["kinds"].as_object().unwrap().len(), 20);
    assert!(first[0]["from"].as_i64().unwrap() > Timestamp::now().as_second());
    assert_eq!(rules(-48, -24).await, json!([]), "before there were any");

    // As a migration changes one number. The table takes nothing for a time that is near or past.
    let change = |hours: i32| {
        sqlx::query(
            "INSERT INTO rules (place, starts, needs, rules)
             SELECT place, date_trunc('hour', now()) + make_interval(hours => $1), 2,
                 jsonb_set(rules, '{kinds,crab,room}', '5')
             FROM rules ORDER BY starts DESC LIMIT 1",
        )
        .bind(hours)
        .execute(&state.db)
    };
    assert!(change(1).await.is_err() && change(-3).await.is_err());
    change(6).await.unwrap();
    let all = rules(-24, 7).await;
    assert_eq!(all.as_array().unwrap().len(), 4);
    assert_eq!(
        (&all[3]["needs"], &all[3]["kinds"]["crab"]["room"]),
        (&json!(2), &json!(5))
    );
    assert_eq!(rules(8, 9).await, json!([all[3]]), "those still count");
    sqlx::query("DELETE FROM rules WHERE needs = 2")
        .execute(&state.db)
        .await
        .unwrap();
}

// ---------------------------------------------------------------------------
// Checkpoints. Their times are fixed, so that they come to the same on any day.
// ---------------------------------------------------------------------------

/// 28 December 2026 at 10:17 UTC, in the first chapter of every place.
const CHANGE: i64 = 1_798_453_020;
const NOW: Simulation = Simulation::LATEST;

fn place(key: &str) -> &'static Place {
    PLACES.into_iter().find(|place| place.key == key).unwrap()
}

/// The second and the third chapter.
fn chapters(place: &'static Place) -> [Chapter; 2] {
    let second = Chapter::first(place).next(place);
    [second, second.next(place)]
}

/// Adds a row as if it had been ordered long ago.
async fn order(
    state: &tidepool::State,
    place: &Place,
    from: i64,
    how: &str,
    bytes: Option<&[u8]>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO checkpoints (place, starts, created, simulation, needs, how, state)
         VALUES ($1, to_timestamp($2), to_timestamp(0), $3, $6, $4, $5)",
    )
    .bind(place.key)
    .bind(from as f64)
    .bind(NOW.number() as i32)
    .bind(how)
    .bind(bytes)
    .bind(NOW.logic().needs as i32)
    .execute(&state.db)
    .await
    .map(|_| ())
}

/// The state of each row that has one, by its unix seconds.
async fn states(state: &tidepool::State, place: &Place) -> Vec<(i64, Vec<u8>)> {
    sqlx::query_as(
        "SELECT extract(epoch FROM starts)::bigint, state FROM checkpoints
         WHERE place = $1 AND state IS NOT NULL ORDER BY starts",
    )
    .bind(place.key)
    .fetch_all(&state.db)
    .await
    .unwrap()
}

/// Writes the readings of some hours, with a few missing, and returns them.
async fn measure_all(
    state: &tidepool::State,
    place: &Place,
    from: i64,
    to: i64,
) -> Vec<sim::Reading> {
    let mut all = Vec::new();
    for hour in from.div_euclid(3600)..to.div_euclid(3600) {
        if hour % 50 == 7 {
            continue;
        }
        let wave = |every: i64, high: i64| Some(((hour * every) % high) as i32);
        let reading = sim::Reading {
            from: hour * 3600,
            water: wave(7, 80),
            wind: wave(37, 400),
            cloud: (hour % 9 != 0).then_some(((hour * 13) % 101) as i32),
            surge: wave(11, 300),
            waves: place.open.then_some(((hour * 29) % 400) as i32),
        };
        sqlx::query(
            "INSERT INTO readings (place, starts, needs, water, wind, cloud, sea, predicted, waves)
             VALUES ($1, to_timestamp($2), $3, $4, $5, $6, $7 + 500, 500, $8)",
        )
        .bind(place.key)
        .bind(reading.from as f64)
        .bind(place.needs as i32)
        .bind(reading.water)
        .bind(reading.wind)
        .bind(reading.cloud)
        .bind(reading.surge)
        .bind(reading.waves)
        .execute(&state.db)
        .await
        .unwrap();
        all.push(reading);
    }
    all
}

/// The state at a unix minute, all the way from the first chapter.
fn by_hand(
    place: &'static Place,
    minute: i64,
    changes: &[Checkpoint],
    readings: &[sim::Reading],
) -> Vec<u8> {
    let mut pool = Pool::from_the_first(place, minute * 60);
    for change in changes {
        pool.plan(change.clone());
    }
    for reading in readings {
        pool.read(*reading);
    }
    pool.go((minute - pool.chapter.start) as u32, u32::MAX);
    assert_eq!(pool.minute(), minute);
    pool.world.save(place)
}

/// Each state comes from the one before it, and is what it would be from the very beginning.
#[tokio::test]
async fn states_are_worked_out_when_nothing_can_change_them() {
    let (_, state, _) = site().await;
    // It has no rules of its own in the database, so it goes by those that `by_hand` has too.
    let monterey = place("monterey");
    let [second, third] = chapters(monterey);
    order(&state, monterey, CHANGE, "carried", None)
        .await
        .unwrap();
    let readings = measure_all(
        &state,
        monterey,
        CHANGE - 5 * 86_400,
        third.start * 60 + 7200,
    )
    .await;

    // The readings of the hour that it is in may still come.
    let change = CHANGE / 60;
    let early = state.settle(monterey, due(change) - 1).await.unwrap();
    assert_eq!(early, due(change));
    let began = Chapter::first(monterey).start;
    let beginning = (began * 60, by_hand(monterey, began, &[], &[]));
    assert!(states(&state, monterey).await == [beginning.clone()]);

    assert_eq!(
        state.settle(monterey, due(change)).await.unwrap(),
        due(second.start)
    );
    let switch = Checkpoint::carried(change, NOW, None);
    let first = by_hand(monterey, change, &[], &readings);
    assert!(states(&state, monterey).await == [beginning, (CHANGE, first)]);

    // After it was down for a month, it makes up for all of it.
    let next = state
        .settle(monterey, due(third.start) + 9000)
        .await
        .unwrap();
    assert_eq!(next, due(third.next(monterey).start));
    let all = states(&state, monterey).await;
    let times: Vec<i64> = all.iter().map(|(from, _)| *from).collect();
    let starts = [began, change, second.start, third.start];
    assert_eq!(times, starts.map(|minute| minute * 60));
    for (from, bytes) in &all[2..] {
        let expected = by_hand(
            monterey,
            from / 60,
            std::slice::from_ref(&switch),
            &readings,
        );
        assert!(*bytes == expected, "at {from}");
    }
    let added: Vec<(i32, i32, String)> = sqlx::query_as(
        "SELECT simulation, needs, how FROM checkpoints WHERE starts > to_timestamp($1)",
    )
    .bind(CHANGE as f64)
    .fetch_all(&state.db)
    .await
    .unwrap();
    let (simulation, needs) = (NOW.number() as i32, NOW.logic().needs as i32);
    assert_eq!(added, vec![(simulation, needs, "carried".to_string()); 2]);

    // Nothing is left to do, and what is there stays.
    assert_eq!(
        state
            .settle(monterey, due(third.start) + 9000)
            .await
            .unwrap(),
        next
    );
    assert!(states(&state, monterey).await == all);
}

/// Without a checkpoint it is the simulation that there was when the place was added.
#[tokio::test]
async fn a_pool_goes_on_by_the_simulation_it_began_by() {
    let (_, state, _) = site().await;
    for (key, simulation, needs) in [("monterey", 1, 2), ("porthleven", 4, 8)] {
        let place = place(key);
        let [second, _] = chapters(place);
        let began = Chapter::first(place).start;
        // A new place has a state as soon as the server runs, long before the next new moon.
        let next = state.settle(place, due(began) + 86_400).await.unwrap();
        assert_eq!(next, due(second.start));
        let beginning = (began * 60, by_hand(place, began, &[], &[]));
        assert!(states(&state, place).await == [beginning.clone()]);
        state.settle(place, due(second.start)).await.unwrap();
        let rows: Vec<(i64, i32, i32, String, String)> = sqlx::query_as(
            "SELECT extract(epoch FROM starts)::bigint / 60, simulation, needs, how, note
             FROM checkpoints WHERE place = $1 ORDER BY starts",
        )
        .bind(key)
        .fetch_all(&state.db)
        .await
        .unwrap();
        let row = |minute: i64, note: &str| {
            (
                minute,
                simulation,
                needs,
                "carried".to_string(),
                note.to_string(),
            )
        };
        assert_eq!(
            rows,
            [row(began, "the pool began"), row(second.start, "new moon")]
        );
        let expected = by_hand(place, second.start, &[], &[]);
        assert!(states(&state, place).await == [beginning, (second.start * 60, expected)]);
    }
}

/// What the page does with the answers, for a chapter in which the pool was changed twice.
#[tokio::test]
async fn a_page_can_start_at_the_latest_state() {
    let (server, state, _) = site().await;
    let oahu = place("oahu");
    let [second, third] = chapters(oahu);
    let path = |from: i64, to: i64| format!("/api/pool?place=oahu&from={from}&to={to}");
    let (from, now) = (second.start * 60, second.start * 60 + 20 * 86_400);
    let readings = measure_all(&state, oahu, CHANGE - 5 * 86_400, third.start * 60 + 7200).await;

    // Before there is any state, a page begins with the first chapter.
    order(&state, oahu, CHANGE, "carried", None).await.unwrap();
    let response = server.get(&path(from, now)).await;
    assert_eq!(response.header("cache-control"), "no-store");
    let none = response.json::<Value>();
    let (simulation, needs) = (NOW.number(), NOW.logic().needs);
    let entry = |from: i64, how: &str| json!({ "from": from, "simulation": simulation, "needs": needs, "how": how });
    assert_eq!(
        (&none["base"], &none["checkpoints"]),
        (&Value::Null, &json!([entry(CHANGE, "carried")]))
    );
    let of_the_state = |from: i64| format!("/api/checkpoints/oahu/{from}");
    let missing = server.get(&of_the_state(CHANGE)).await;
    missing.assert_status_not_found();
    assert_eq!(missing.header("cache-control"), "no-store");

    state.settle(oahu, due(second.start)).await.unwrap();
    let (at, earlier) = states(&state, oahu).await.swap_remove(1);
    assert_eq!(at, CHANGE);
    // That it was not there a moment ago is not remembered.
    let there = server.get(&of_the_state(CHANGE)).await;
    assert!(there.as_bytes()[..] == earlier);
    let (given, fresh) = (from + 9 * 86_400 + 60, from + 15 * 86_400);
    order(&state, oahu, given, "given", Some(&earlier))
        .await
        .unwrap();
    order(&state, oahu, fresh, "fresh", None).await.unwrap();

    let known = server.get(&path(from, now)).await.json::<Value>();
    assert_eq!(known["base"], entry(from, "carried"));
    let later = json!([entry(given, "given"), entry(fresh, "fresh")]);
    assert_eq!(known["checkpoints"], later);
    // A value counts for 3 days, so the state has all that came before that in it.
    let rows = known["readings"].as_array().unwrap();
    let oldest = rows[0]["from"].as_i64().unwrap();
    assert!((from - LOOK_BACK..from - LOOK_BACK + 7200).contains(&oldest));
    assert!(rows.last().unwrap()["from"].as_i64().unwrap() < now);

    let mut fetched = Vec::new();
    for from in [from, given] {
        let response = server.get(&of_the_state(from)).await;
        response.assert_status_ok();
        let forever = "public, max-age=31536000, immutable";
        assert_eq!(response.header("cache-control"), forever);
        assert_eq!(response.header("content-type"), "application/octet-stream");
        fetched.push(World::load(oahu, response.as_bytes()).unwrap());
    }
    let restored = Checkpoint::given(given / 60, NOW, fetched.pop().unwrap());
    let base = Checkpoint::carried(second.start, NOW, fetched.pop());
    let changes = [restored, Checkpoint::fresh(oahu, fresh / 60, NOW)];
    let mut page = Pool::from(oahu, second, base).unwrap();
    for change in &changes {
        page.plan(change.clone());
    }
    for reading in readings.iter().filter(|r| (oldest..now).contains(&r.from)) {
        page.read(*reading);
    }
    let whole = [&[Checkpoint::carried(CHANGE / 60, NOW, None)], &changes[..]].concat();
    for at in [given - 60, given, fresh - 60, fresh, now - 7200] {
        page.go((at / 60 - second.start) as u32, u32::MAX);
        let expected = by_hand(oahu, at / 60, &whole, &readings);
        assert!(page.world.save(oahu) == expected, "at {at}");
    }

    // The server goes on from the same changes.
    state.settle(oahu, due(third.start)).await.unwrap();
    let last = states(&state, oahu).await.pop().unwrap();
    assert!(
        last == (
            third.start * 60,
            by_hand(oahu, third.start, &whole, &readings)
        )
    );
    // A page that looks at a time after a fresh pool can start there: it needs no state.
    let after = server.get(&path(fresh + 3600, now)).await.json::<Value>();
    assert_eq!(
        (&after["base"], &after["checkpoints"]),
        (&later[1], &json!([]))
    );
}

/// A pool with a state that can't be read stays where it is, and the others go on.
#[tokio::test]
async fn a_broken_state_is_not_built_upon() {
    let (_, state, _) = site().await;
    let monterey = place("monterey");
    let [second, _] = chapters(monterey);
    // A minute that no other test has a state at: they are cached, as they never change.
    order(&state, monterey, CHANGE + 60, "given", Some(b"tide pool"))
        .await
        .unwrap();
    let said = state.settle(monterey, due(second.start)).await.unwrap_err();
    assert!(said.to_string().contains("broken"), "{said}");
    assert_eq!(states(&state, monterey).await.len(), 1);
}

/// Rules with a wrong number can lead to a state that can't be read. The pool goes on once there is
/// another checkpoint.
#[tokio::test]
async fn a_state_that_no_pool_can_have_is_not_saved() {
    let (_, state, _) = site().await;
    let oahu = place("oahu");
    let [second, _] = chapters(oahu);
    let next_day = CHANGE + 86_400;
    let mut rules: Value = serde_json::from_str(&Rules::first(oahu).json(oahu)).unwrap();
    rules.as_object_mut().unwrap().remove("needs");
    for (from, millimeters) in [(CHANGE - 86_400, 5000), (next_day, 30)] {
        for size in ["small", "large"] {
            rules["kinds"]["shrimp"][size] = json!(millimeters);
        }
        sqlx::query(
            "INSERT INTO rules (place, starts, created, needs, rules)
             VALUES ('oahu', date_trunc('hour', to_timestamp($1)), to_timestamp(0), 3, $2)",
        )
        .bind(from as f64)
        .bind(&rules)
        .execute(&state.db)
        .await
        .unwrap();
    }
    order(&state, oahu, CHANGE, "carried", None).await.unwrap();
    let next = state.settle(oahu, due(CHANGE / 60)).await;
    let before = states(&state, oahu).await;
    order(&state, oahu, next_day, "fresh", None).await.unwrap();
    let later = state.settle(oahu, due(second.start)).await;
    sqlx::query("DELETE FROM rules WHERE place = 'oahu'")
        .execute(&state.db)
        .await
        .unwrap();

    assert_eq!(next.unwrap(), due(second.start));
    let began = Chapter::first(oahu).start * 60;
    let times =
        |all: &[(i64, Vec<u8>)]| -> Vec<i64> { all.iter().map(|(from, _)| *from).collect() };
    assert_eq!(times(&before), [began]);
    assert!(later.unwrap() > due(second.start));
    let all = states(&state, oahu).await;
    assert_eq!(times(&all), [began, second.start * 60]);
    World::load(oahu, &all[1].1).unwrap();
}

/// Everyone has to hear of a change before it counts.
#[tokio::test]
async fn a_checkpoint_has_to_be_ordered_in_time() {
    let (_, state, _) = site().await;
    let add = |minutes: i32, how: &'static str, bytes: Option<&'static [u8]>| {
        sqlx::query(
            "INSERT INTO checkpoints (place, starts, simulation, needs, how, state)
             VALUES ('quonnie', date_trunc('minute', now()) + make_interval(mins => $1), 2, 5, $2, $3)",
        )
        .bind(minutes)
        .bind(how)
        .bind(bytes)
        .execute(&state.db)
    };
    let some = Some(&b"a state"[..]);
    for (minutes, how, bytes) in [
        (110, "carried", None),
        (110, "given", some),
        (110, "fresh", None),
        (180, "given", None),
        (180, "fresh", some),
        (180, "melted", None),
    ] {
        let refusal = add(minutes, how, bytes).await.unwrap_err();
        let refusal = refusal.into_database_error().unwrap();
        assert!(refusal.is_check_violation(), "{minutes} {how}: {refusal}");
    }
    for (minutes, how, bytes) in [
        (180, "carried", None),
        (181, "given", some),
        (182, "fresh", None),
        // What the server works out, a page would come to as well.
        (-600, "carried", some),
    ] {
        add(minutes, how, bytes).await.unwrap();
    }
    let odd = sqlx::query(
        "INSERT INTO checkpoints (place, starts, simulation, needs, how)
         VALUES ('quonnie', date_trunc('minute', now()) + interval '200 minutes 5 seconds', 2, 5, 'fresh')",
    );
    assert!(odd.execute(&state.db).await.is_err(), "not a whole minute");
}

/// Migrations ordered the second simulation for each pool, then the third, and then the fourth, each
/// for a time that the pages hear of before. All can run right after each other, as they do here.
#[tokio::test]
async fn the_pools_go_on_by_later_simulations() {
    let (_, state, _) = site().await;
    for migration in [
        include_str!("../../../migrations/tidepool/migrations/20261229220000_checkpoints/up.sql"),
        include_str!("../../../migrations/tidepool/migrations/20261230040000_simulation_3/up.sql"),
        include_str!("../../../migrations/tidepool/migrations/20261230200000_simulation_4/up.sql"),
    ] {
        let order = &migration[migration.find("INSERT INTO checkpoints").unwrap()..];
        let order = &order[..order.find(';').unwrap()];
        sqlx::query(order).execute(&state.db).await.unwrap();
    }
    let ordered: Vec<(String, i32, i32, String, bool)> = sqlx::query_as(
        "SELECT place, simulation, needs, how, starts BETWEEN now() + interval '175 minutes'
             AND now() + interval '182 minutes'
         FROM checkpoints ORDER BY place, starts",
    )
    .fetch_all(&state.db)
    .await
    .unwrap();
    assert_eq!(ordered.len(), 3 * PLACES.len());
    for (i, (place, simulation, needs, how, soon)) in ordered.into_iter().enumerate() {
        assert_eq!(simulation, 2 + (i as i32) % 3, "{place}");
        let logic = Simulation::numbered(simulation as u32).unwrap().logic();
        assert_eq!(needs, logic.needs as i32, "{place}");
        assert!(how == "carried" && soon, "{place}: {how}");
    }
    // The rules that the third one needs are there by then, and those of the fourth within the hour.
    let in_time: bool = sqlx::query_scalar(
        "SELECT max(starts) FILTER (WHERE needs = 6) <= date_trunc('minute', now()) + interval '181 minutes'
             AND max(starts) FILTER (WHERE needs = 7) <= date_trunc('minute', now()) + interval '242 minutes'
         FROM rules WHERE place = 'quonnie'",
    )
    .fetch_one(&state.db)
    .await
    .unwrap();
    assert!(in_time);
}

/// A page from before there were checkpoints asks for `api/inputs`, and does not know the second
/// simulation. The readings tell it to reload.
#[tokio::test]
async fn older_pages_stop_at_a_checkpoint() {
    let (server, state, _) = site().await;
    let bar_harbor = place("bar-harbor");
    order(&state, bar_harbor, CHANGE, "carried", None)
        .await
        .unwrap();
    let hour = CHANGE.div_euclid(3600) * 3600;
    measure_all(&state, bar_harbor, hour - 4 * 3600, hour + 4 * 3600).await;
    for path in ["inputs", "pool"] {
        let path = format!(
            "/api/{path}?place=bar-harbor&from={}&to={}",
            hour - 4 * 3600,
            hour + 4 * 3600
        );
        let rows = server.get(&path).await.json::<Value>()["readings"].take();
        let rows = rows.as_array().unwrap();
        assert!(rows.len() >= 7);
        for row in rows {
            // It counts in the hour of the reading that is there when it starts.
            let needs = if row["from"].as_i64().unwrap() < hour {
                bar_harbor.needs
            } else {
                NOW.logic().needs
            };
            assert_eq!(row["needs"], needs, "{row}");
        }
    }
}

#[tokio::test]
async fn a_pool_is_asked_for_as_readings_are() {
    let (server, _, _) = site().await;
    for query in [
        "from=0&to=1800000000",
        "from=10&to=5",
        "from=-9000000000000000000&to=9000000000000000000",
        // A year that there is, but not in the database.
        "from=-300000000000&to=-300000000000",
        "from=x&to=5",
        "place=atlantis&from=0&to=5",
    ] {
        let response = server.get(&format!("/api/pool?{query}")).await;
        response.assert_status_bad_request();
    }
    let long_ago = server.get("/api/pool?from=0&to=5").await.json::<Value>();
    assert_eq!(long_ago["base"], Value::Null);
    for path in [
        "atlantis/60",
        "a%00b/60",
        "quonnie/60",
        "quonnie/-60",
        "quonnie/-9000000000000000000",
        "quonnie/9000000000000000000",
    ] {
        let response = server.get(&format!("/api/checkpoints/{path}")).await;
        response.assert_status_not_found();
    }
    let without = TestServer::new(service::router(None));
    let response = without.get("/api/pool?place=quonnie&from=0&to=5").await;
    response.assert_status_not_found();
}
