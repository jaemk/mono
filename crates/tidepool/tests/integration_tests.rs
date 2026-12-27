//! The readings against the test database (`bin/test-db.sh`), with a server that answers for the
//! National Weather Service and NOAA.

use axum::{
    extract::{Query, State},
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
use tidepool::{readings::Reading, service, Config};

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
    assert_eq!(query["station"], "8510560");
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

/// The site without readings, and where they come from.
async fn site() -> (TestServer, tidepool::State, Shared) {
    let sources = Shared::default();
    let fake = Router::new()
        .route("/stations/KWST/observations", get(weather))
        .route("/gauge", get(gauge))
        .with_state(sources.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let there = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async { axum::serve(listener, fake).await.unwrap() });
    let config = Config {
        weather_url: there.clone(),
        gauge_url: format!("{there}/gauge"),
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
    let path = format!(
        "/api/inputs?from={}&to={}",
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
    state.measure(&mut reading, Timestamp::now()).await;
    let starts = hour(2);
    assert!(state.keep(starts, &reading).await.unwrap());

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

/// Everyone's pool is worked out from the rows, so the past has to stay as it is.
#[tokio::test]
async fn a_row_is_never_changed_or_late() {
    let (server, state, _) = site().await;
    let mut reading = Reading::default();
    state.measure(&mut reading, Timestamp::now()).await;
    assert!(state.keep(hour(2), &reading).await.unwrap());
    if let Some(water) = &mut reading.water {
        water.degrees = 300;
    }
    assert!(!state.keep(hour(2), &reading).await.unwrap(), "a second");
    assert!(!state.keep(hour(0), &reading).await.unwrap(), "late");
    let soon = Timestamp::now() + SignedDuration::from_secs(80);
    assert!(!state.keep(soon, &reading).await.unwrap(), "too close");
    let shown = readings(&server, hour(-1), hour(3)).await;
    assert_eq!(shown.as_array().unwrap().len(), 1);
    assert_eq!(shown[0]["water"], 96);
}

#[tokio::test]
async fn one_source_that_is_down_does_not_stop_the_others() {
    let (server, state, sources) = site().await;
    sources.lock().unwrap().down = vec!["weather", "predictions"];
    let mut reading = Reading::default();
    state.measure(&mut reading, Timestamp::now()).await;
    assert!(reading.weather.is_none() && reading.sea.is_none());
    assert!(state.keep(hour(2), &reading).await.unwrap());
    let shown = readings(&server, hour(2), hour(3)).await;
    assert_eq!(shown[0]["water"], 96);
    for missing in ["sky", "wind", "surge", "weatherAt"] {
        assert_eq!(shown[0].get(missing), None, "{missing}");
    }

    // What is known is not asked for again.
    *sources.lock().unwrap() = Sources::default();
    state.measure(&mut reading, Timestamp::now()).await;
    assert_eq!(sources.lock().unwrap().asked, 3);
    assert!(reading.weather.is_some() && reading.sea.is_some());
}

/// The same days of another year are asked for in the same way.
#[tokio::test]
async fn old_readings_stay() {
    let (server, state, _) = site().await;
    let then = hour(-365 * 24);
    sqlx::query("INSERT INTO readings (starts, needs, water) VALUES (to_timestamp($1), 1, 71)")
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
    assert!(tidepool::readings::NEEDS <= version);
    let (_, state, _) = site().await;
    let first: Vec<(i32, Value)> = sqlx::query_as("SELECT needs, rules FROM rules ORDER BY starts")
        .fetch_all(&state.db)
        .await
        .unwrap();
    assert!(first.iter().all(|(needs, _)| *needs <= version));
    // What counts before the first rules is built into the page, and they go on from there.
    let mut built: Value =
        serde_json::from_str(&tidepool_sim::rules::Rules::default().json()).unwrap();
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
            "INSERT INTO rules (starts, needs, rules)
             SELECT date_trunc('hour', now()) + make_interval(hours => $1), 2,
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
