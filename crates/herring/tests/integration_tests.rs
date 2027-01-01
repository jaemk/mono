//! The hours against the test database (`bin/test-db.sh`), with a server that answers for the U.S.
//! Geological Survey and the National Weather Service.

use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use axum_test::TestServer;
use herring::{
    hours::Hour,
    service,
    sources::{FLOW_GAUGE, TEMP_GAUGE},
    Config,
};
use jiff::{SignedDuration, Timestamp};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

/// The sources that are down or answer with something old, and what was asked of them, in order.
#[derive(Default)]
struct Sources {
    down: Vec<&'static str>,
    old: Vec<&'static str>,
    asked: Vec<&'static str>,
}

type Shared = Arc<Mutex<Sources>>;

/// Whether `source` answers, and how long ago what it has is from.
fn ask(sources: &Shared, source: &'static str, fresh: SignedDuration) -> Option<Timestamp> {
    let mut sources = sources.lock().unwrap();
    sources.asked.push(source);
    if sources.down.contains(&source) {
        return None;
    }
    let ago = if sources.old.contains(&source) {
        SignedDuration::from_hours(7)
    } else {
        fresh
    };
    Some(Timestamp::now() - ago)
}

async fn usgs(
    State(sources): State<Shared>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let (source, gauge, unit, value) = match query["parameter_code"].as_str() {
        "00010" => ("temp", TEMP_GAUGE, "degC", ["6.8", "6.1"]),
        "00060" => ("flow", FLOW_GAUGE, "ft^3/s", ["143", "139"]),
        other => panic!("{other}"),
    };
    assert_eq!(query["monitoring_location_id"], gauge);
    assert!(query["datetime"].ends_with("/.."), "{query:?}");
    let Some(at) = ask(&sources, source, SignedDuration::from_mins(20)) else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let item = |at: Timestamp, value: &str| {
        json!({ "properties": {
            "monitoring_location_id": gauge, "parameter_code": query["parameter_code"],
            "time": at.strftime("%Y-%m-%dT%H:%M:%SZ").to_string(), "value": value,
            "unit_of_measure": unit,
        }})
    };
    // The newest is not the first.
    let features = [
        item(at - SignedDuration::from_mins(15), value[1]),
        item(at, value[0]),
    ];
    Json(json!({ "features": features, "links": [] })).into_response()
}

async fn weather(State(sources): State<Shared>) -> Response {
    let Some(at) = ask(&sources, "weather", SignedDuration::from_mins(20)) else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    Json(json!({ "features": [{ "properties": {
        "timestamp": at.to_string(),
        "textDescription": "Light Rain",
        "windSpeed": { "unitCode": "wmoUnit:km_h-1", "value": 11.16 },
        "cloudLayers": [{ "amount": "BKN" }],
    }}]}))
    .into_response()
}

/// The table without rows, and where the readings come from.
async fn site() -> (TestServer, herring::State, Shared) {
    let sources = Shared::default();
    let fake = Router::new()
        .route("/collections/continuous/items", get(usgs))
        .route("/stations/KOQU/observations", get(weather))
        .with_state(sources.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let there = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async { axum::serve(listener, fake).await.unwrap() });
    let config = Config::load();
    let config = Config {
        database_url: common::test_utils::own_database(&config.database_url),
        usgs_url: there.clone(),
        weather_url: there,
        ..config
    };
    let state = service::init(config).await.expect("the test database");
    sqlx::query("DELETE FROM hours")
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

fn year_of(time: Timestamp) -> i16 {
    time.in_tz("UTC").unwrap().year()
}

async fn hours_of(server: &TestServer, year: i16) -> Value {
    let response = server.get(&format!("/api/hours/{year}")).await;
    response.assert_status_ok();
    response.json()
}

async fn measured(state: &herring::State) -> Hour {
    let mut hour = Hour::default();
    state.measure(&mut hour, Timestamp::now()).await;
    hour
}

#[tokio::test]
async fn what_is_measured_is_kept_and_shown() {
    let (server, state, _) = site().await;
    let reading = measured(&state).await;
    let starts = hour(2);
    assert!(state.keep(starts, &reading).await.unwrap());

    let response = server.get(&format!("/api/hours/{}", year_of(starts))).await;
    response.assert_status_ok();
    assert_eq!(response.header("cache-control"), "no-store");
    let body: Value = response.json();
    assert_eq!(
        body["hours"],
        json!([[
            starts.as_second() / 3600,
            6.8,
            143.0,
            "Light Rain",
            75,
            "rain",
            11
        ]])
    );
    // The newest of each, as the sources have it.
    let now = Timestamp::now().as_second();
    for name in ["temp", "flow", "weather"] {
        let at = body["latest"][name].as_i64().unwrap();
        assert!(
            (now - 1260..=now - 1140).contains(&at),
            "{name} {}",
            now - at
        );
    }
}

#[tokio::test]
async fn the_first_row_of_an_hour_stays_and_none_is_written_late() {
    let (server, state, _) = site().await;
    let reading = measured(&state).await;
    let starts = hour(2);
    assert!(state.keep(starts, &reading).await.unwrap());
    let other = Hour {
        temp: Some((Timestamp::now(), 12.0)),
        ..Hour::default()
    };
    assert!(!state.keep(starts, &other).await.unwrap());
    let row = hours_of(&server, year_of(starts)).await["hours"][0].take();
    assert_eq!((&row[1], &row[2]), (&json!(6.8), &json!(143.0)));

    // The hour that has begun, and the one before.
    for late in [hour(0), hour(-1)] {
        assert!(!state.keep(late, &reading).await.unwrap(), "{late}");
    }
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM hours")
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn a_source_that_is_down_leaves_nulls_and_only_what_is_missing_is_asked_again() {
    let (server, state, sources) = site().await;
    sources.lock().unwrap().down = vec!["weather", "flow"];
    let mut reading = Hour::default();
    state.measure(&mut reading, Timestamp::now()).await;
    assert!(reading.temp.is_some() && reading.flow.is_none() && reading.weather.is_none());
    let starts = hour(2);
    assert!(state.keep(starts, &reading).await.unwrap());
    let row = hours_of(&server, year_of(starts)).await["hours"][0].take();
    assert_eq!(
        row,
        json!([starts.as_second() / 3600, 6.8, null, null, null, null, null])
    );

    sources.lock().unwrap().asked.clear();
    sources.lock().unwrap().down = vec!["weather"];
    state.measure(&mut reading, Timestamp::now()).await;
    assert!(reading.flow.is_some() && reading.weather.is_none());
    let mut asked = sources.lock().unwrap().asked.clone();
    asked.sort();
    assert_eq!(asked, ["flow", "weather"]);

    sources.lock().unwrap().asked.clear();
    sources.lock().unwrap().down.clear();
    state.measure(&mut reading, Timestamp::now()).await;
    assert!(reading.weather.is_some());
    assert_eq!(sources.lock().unwrap().asked, ["weather"]);
    // Whole: nothing more is asked.
    sources.lock().unwrap().asked.clear();
    state.measure(&mut reading, Timestamp::now()).await;
    assert!(sources.lock().unwrap().asked.is_empty());

    // Nothing at all.
    sources.lock().unwrap().down = vec!["temp", "flow", "weather"];
    let mut none = Hour::default();
    state.measure(&mut none, Timestamp::now()).await;
    assert_eq!(none, Hour::default());
}

#[tokio::test]
async fn readings_over_six_hours_old_and_weather_over_three_are_missing() {
    let (_, state, sources) = site().await;
    sources.lock().unwrap().old = vec!["temp", "flow"];
    let reading = measured(&state).await;
    assert!(reading.temp.is_none() && reading.flow.is_none() && reading.weather.is_some());
    sources.lock().unwrap().old = vec!["weather"];
    let reading = measured(&state).await;
    assert!(reading.temp.is_some() && reading.flow.is_some() && reading.weather.is_none());
}

#[tokio::test]
async fn each_year_has_its_own_rows_in_order() {
    let (server, state, _) = site().await;
    for (starts, temp) in [
        ("2027-01-01T00:00:00Z", 3.0),
        ("2026-12-31T23:00:00Z", 2.0),
        ("2028-01-01T00:00:00Z", 4.0),
        ("2026-12-31T22:00:00Z", 1.0),
    ] {
        sqlx::query("INSERT INTO hours (starts, temp_at, temp) VALUES ($1::timestamptz, $1::timestamptz, $2)")
            .bind(starts)
            .bind(temp)
            .execute(&state.db)
            .await
            .unwrap();
    }
    let seconds = |time: &str| time.parse::<Timestamp>().unwrap().as_second();
    let in_2026 = hours_of(&server, 2026).await;
    assert_eq!(
        in_2026["hours"],
        json!([
            [
                seconds("2026-12-31T22:00:00Z") / 3600,
                1.0,
                null,
                null,
                null,
                null,
                null
            ],
            [
                seconds("2026-12-31T23:00:00Z") / 3600,
                2.0,
                null,
                null,
                null,
                null,
                null
            ],
        ])
    );
    assert_eq!(in_2026["latest"]["temp"], seconds("2026-12-31T23:00:00Z"));
    assert_eq!(in_2026["latest"]["flow"], Value::Null);
    assert_eq!(in_2026["latest"]["weather"], Value::Null);
    assert_eq!(
        hours_of(&server, 2027).await["hours"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let none = hours_of(&server, 2030).await;
    assert_eq!(
        none,
        json!({ "hours": [], "latest": { "temp": null, "flow": null, "weather": null } })
    );
}

#[tokio::test]
async fn a_page_that_has_some_rows_asks_for_the_later_ones() {
    let (server, state, _) = site().await;
    sqlx::query(
        "INSERT INTO hours (starts, temp_at, temp)
         SELECT at, at, extract(hour FROM at AT TIME ZONE 'UTC')
         FROM generate_series('2027-02-01T00:00:00Z'::timestamptz, '2027-02-01T05:00:00Z', '1 hour') at",
    )
    .execute(&state.db)
    .await
    .unwrap();
    let hour = |time: &str| time.parse::<Timestamp>().unwrap().as_second() / 3600;
    let later = |after: i64| {
        let server = &server;
        async move {
            let response = server.get(&format!("/api/hours/2027?after={after}")).await;
            response.assert_status_ok();
            response.json::<Value>()
        }
    };
    let third = hour("2027-02-01T03:00:00Z");
    let body = later(third).await;
    let row = |hour: i64, temp: f64| json!([hour, temp, null, null, null, null, null]);
    assert_eq!(
        body["hours"],
        json!([row(third + 1, 4.0), row(third + 2, 5.0)])
    );
    assert_eq!(body["latest"]["temp"], (third + 2) * 3600);
    // All of them, and none.
    assert_eq!(
        later(hour("2026-12-31T00:00:00Z")).await,
        hours_of(&server, 2027).await
    );
    assert_eq!(
        later(third + 2).await,
        json!({ "hours": [], "latest": { "temp": null, "flow": null, "weather": null } })
    );
    assert_eq!(later(i64::from(u32::MAX)).await["hours"], json!([]));
    for after in ["-1", "x", "", "4294967296"] {
        let response = server.get(&format!("/api/hours/2027?after={after}")).await;
        response.assert_status_bad_request();
        assert_eq!(response.header("cache-control"), "no-store", "{after}");
        let body: Value = response.json();
        assert!(body["error"].as_str().unwrap().contains("after"), "{after}");
    }
}

#[tokio::test]
async fn years_that_cannot_have_rows_are_refused() {
    let (server, _, _) = site().await;
    for year in ["2025", "0", "10000", "-1", "abc", "2026.5"] {
        let response = server.get(&format!("/api/hours/{year}")).await;
        response.assert_status_bad_request();
        assert_eq!(response.header("cache-control"), "no-store", "{year}");
        let body: Value = response.json();
        assert!(body["error"].as_str().unwrap().contains("2026"), "{year}");
    }
    server.get("/api/hours/9999").await.assert_status_ok();
    server.get("/api/hours").await.assert_status_not_found();
}

#[tokio::test]
async fn the_table_takes_only_whole_hours_and_values_with_their_times() {
    let (_, state, _) = site().await;
    for (sql, why) in [
        (
            "INSERT INTO hours (starts) VALUES (now())",
            "not on the hour",
        ),
        (
            "INSERT INTO hours (starts, temp) VALUES (date_trunc('hour', now()), 5)",
            "a value without its time",
        ),
        (
            "INSERT INTO hours (starts, flow_at) VALUES (date_trunc('hour', now()), now())",
            "a time without its value",
        ),
        (
            "INSERT INTO hours (starts, sky) VALUES (date_trunc('hour', now()), 'Fog')",
            "weather without its time",
        ),
        (
            "INSERT INTO hours (starts, weather_at, precip)
             VALUES (date_trunc('hour', now()), now(), 'hail')",
            "a kind of precipitation that is not one",
        ),
    ] {
        let refused = sqlx::query(sql).execute(&state.db).await.unwrap_err();
        let refused = refused.into_database_error().unwrap();
        assert!(refused.is_check_violation(), "{why}: {refused}");
    }
}
