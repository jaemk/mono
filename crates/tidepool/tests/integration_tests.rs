//! The readings against the test database (`bin/test-db.sh`), with a server that answers for the
//! National Weather Service, NOAA, and the University of Maine.

use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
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
    readings::Reading,
    service,
    sources::{Site, BAR_HARBOR, MONTEREY, QUONNIE, SITES},
    Config,
};
use tidepool_sim::{place::PLACES, rules::Rules};

/// The products that are down, and how often anything was asked for.
#[derive(Default)]
struct Sources {
    down: Vec<&'static str>,
    asked: usize,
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

/// The site without readings, and where they come from.
async fn site() -> (TestServer, tidepool::State, Shared) {
    let sources = Shared::default();
    let fake = Router::new()
        .route("/stations/KWST/observations", get(weather))
        .route("/stations/KMRY/observations", get(weather))
        .route("/stations/PHNG/observations", get(weather))
        .route("/gauge", get(gauge))
        .route("/buoys/46236.txt", get(buoy))
        .route("/buoys/51202.txt", get(buoy))
        .route("/stations/KBHB/observations", get(weather))
        .route("/maine/{name}", get(off_maine))
        .with_state(sources.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let there = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async { axum::serve(listener, fake).await.unwrap() });
    let config = Config {
        weather_url: there.clone(),
        gauge_url: format!("{there}/gauge"),
        buoy_url: format!("{there}/buoys"),
        neracoos_url: format!("{there}/maine"),
        ..Config::load()
    };
    let state = service::init(config).await.expect("the test database");
    sqlx::query("DELETE FROM readings")
        .execute(&state.db)
        .await
        .unwrap();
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
        ("water", json!(96)),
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
    for (place, needs) in [("monterey", 2), ("oahu", 3), ("bar-harbor", 4)] {
        let path = format!("/api/inputs?place={place}&{span}");
        let theirs = server.get(&path).await.json::<Value>();
        assert_eq!(theirs["rules"], json!([]), "{place}");
        let rows = theirs["readings"].as_array().unwrap();
        assert_eq!(rows.len(), 1, "{place}");
        for (name, value) in [("needs", needs), ("waves", 180), ("wavesFrom", 290)] {
            assert_eq!(rows[0][name], value, "{name} of {place}");
        }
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
    assert_eq!(shown[0]["water"], 96);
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
    assert_eq!(shown[0]["water"], 96);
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
    let version = tidepool_sim::rules::VERSION as i32;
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
    let first: Vec<(i32, Value)> = sqlx::query_as("SELECT needs, rules FROM rules ORDER BY starts")
        .fetch_all(&state.db)
        .await
        .unwrap();
    assert!(first.iter().all(|(needs, _)| *needs <= version));
    // What counts before the first rules is built into the page, and they go on from there.
    let quonnie = &tidepool_sim::place::QUONNIE;
    let mut built: Value = serde_json::from_str(&Rules::first(quonnie).json(quonnie)).unwrap();
    built.as_object_mut().unwrap().remove("needs");
    assert_eq!(first[0].1, built);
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
    let first = rules(-24, 4).await;
    assert_eq!(first.as_array().unwrap().len(), 1);
    assert_eq!(first[0]["needs"], 1);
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
    let both = rules(-24, 7).await;
    assert_eq!(both.as_array().unwrap().len(), 2);
    assert_eq!(
        (&both[1]["needs"], &both[1]["kinds"]["crab"]["room"]),
        (&json!(2), &json!(5))
    );
    assert_eq!(rules(8, 9).await, json!([both[1]]), "those still count");
    sqlx::query("DELETE FROM rules WHERE needs = 2")
        .execute(&state.db)
        .await
        .unwrap();
}
