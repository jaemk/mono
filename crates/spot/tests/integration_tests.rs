//! spot's routes and its listening poll, against a fake Spotify.

use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Router;
use axum_test::{TestResponse, TestServer};
use serde_json::{json, Value};
use spot::SpotState;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// A Spotify that answers what a test tells it to and keeps what it is sent.
#[derive(Default)]
struct Fake {
    answers: Mutex<HashMap<&'static str, (u16, Value)>>,
    calls: Mutex<Vec<(String, String)>>,
}

const TOKEN: &str = "/api/token";
const ME: &str = "/v1/me";
const PLAYING: &str = "/v1/me/player/currently-playing";
const HISTORY: &str = "/v1/me/player/recently-played";

impl Fake {
    /// Signs anyone in as Ana, who has played nothing.
    fn new() -> Arc<Self> {
        let fake = Arc::new(Self::default());
        fake.answer(TOKEN, 200, tokens("access-1", Some("refresh-1")));
        fake.answer(
            ME,
            200,
            json!({ "display_name": "Ana", "email": "ana@example.com" }),
        );
        fake.answer(PLAYING, 204, Value::Null);
        fake.answer(HISTORY, 200, json!({ "items": [] }));
        fake
    }

    fn answer(&self, path: &'static str, status: u16, body: Value) {
        self.answers.lock().unwrap().insert(path, (status, body));
    }

    /// The bodies sent to a path so far.
    fn calls(&self, path: &str) -> Vec<String> {
        let calls = self.calls.lock().unwrap();
        calls
            .iter()
            .filter(|(p, _)| p == path)
            .map(|(_, body)| body.clone())
            .collect()
    }

    async fn serve(self: &Arc<Self>) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().fallback(respond).with_state(self.clone());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        url
    }
}

async fn respond(State(fake): State<Arc<Fake>>, request: Request) -> Response {
    let path = request.uri().path().to_string();
    let body = axum::body::to_bytes(request.into_body(), 10_000)
        .await
        .unwrap();
    let body = String::from_utf8(body.to_vec()).unwrap();
    let (status, answer) = fake.answers.lock().unwrap()[path.as_str()].clone();
    fake.calls.lock().unwrap().push((path, body));
    let status = StatusCode::from_u16(status).unwrap();
    match status {
        StatusCode::NO_CONTENT => status.into_response(),
        StatusCode::TOO_MANY_REQUESTS => {
            (status, [("retry-after", "30")], axum::Json(answer)).into_response()
        }
        _ => (status, axum::Json(answer)).into_response(),
    }
}

fn tokens(access: &str, refresh: Option<&str>) -> Value {
    let mut answer = json!({
        "access_token": access,
        "token_type": "Bearer",
        "scope": "user-read-email streaming",
        "expires_in": 3600,
    });
    if let Some(refresh) = refresh {
        answer["refresh_token"] = refresh.into();
    }
    answer
}

fn track(id: &str, secs: i64) -> Value {
    json!({
        "id": id,
        "name": format!("song {id}"),
        "duration_ms": secs * 1000,
        "artists": [{ "name": "Low Field", "id": "a1" }],
        "album": { "name": "Salt Pond", "id": "al1", "images": [] },
    })
}

fn playing(id: &str, secs: i64, progress: i64) -> Value {
    let started = jiff::Timestamp::now() - jiff::SignedDuration::from_secs(progress);
    json!({
        "is_playing": true,
        "progress_ms": progress * 1000,
        "timestamp": started.as_millisecond(),
        "item": track(id, secs),
    })
}

/// spot over empty tables, calling `fake`.
async fn spot(fake: &Arc<Fake>) -> SpotState {
    let workspace_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent() // crates/
        .unwrap()
        .parent() // workspace root
        .unwrap();
    std::env::set_current_dir(workspace_root).unwrap();
    let mut config = spot::Config::load();
    config.db_url = common::test_utils::own_database(&config.db_url);
    let url = fake.serve().await;
    config.spotify_accounts_url = url.clone();
    config.spotify_api_url = url;
    config.real_hostname = Some("https://spotie.example".to_string());
    let state = spot::service::init(config)
        .await
        .expect("failed to initialize spot state");
    common::test_utils::truncate_tables(
        &state.pool,
        &[
            "spot.plays",
            "spot.tracks",
            "spot.auth_tokens",
            "spot.one_time_tokens",
            "spot.users",
        ],
    )
    .await;
    state
}

fn browser(state: &SpotState) -> TestServer {
    let router = Router::new()
        .nest("/spot", spot::service::router(state.clone()))
        .with_state(state.clone());
    TestServer::builder().save_cookies().build(router)
}

/// Press sign in, and return the `state` that Spotify is handed.
async fn start_sign_in(browser: &TestServer, redirect: &str) -> String {
    let response = browser
        .get("/spot/login")
        .add_query_param("redirect", redirect)
        .await;
    response.assert_status(StatusCode::TEMPORARY_REDIRECT);
    let url = reqwest::Url::parse(response.header("location").to_str().unwrap()).unwrap();
    assert_eq!(url.path(), "/authorize");
    let query: HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(query["redirect_uri"], "https://spotie.example/spot/auth");
    assert!(query["scope"].contains("user-read-email user-read-recently-played"));
    query["state"].clone()
}

async fn sign_in(browser: &TestServer, redirect: &str) -> TestResponse {
    let state = start_sign_in(browser, redirect).await;
    browser
        .get("/spot/auth")
        .add_query_param("code", "code-1")
        .add_query_param("state", state)
        .await
}

async fn count(state: &SpotState, table: &str) -> i64 {
    // table names are literals in this file
    let sql = sqlx::AssertSqlSafe(format!("select count(*) from {table}"));
    sqlx::query_scalar(sql)
        .fetch_one(&state.pool)
        .await
        .unwrap()
}

async fn run(state: &SpotState, sql: &'static str) {
    sqlx::query(sql).execute(&state.pool).await.unwrap();
}

/// The songs saved so far, oldest first.
async fn songs(state: &SpotState) -> Vec<String> {
    sqlx::query_scalar("select spotify_id from spot.plays order by played_at")
        .fetch_all(&state.pool)
        .await
        .unwrap()
}

/// Poll with the history on, as if the last one was a while ago.
async fn poll(state: &SpotState) -> Option<Duration> {
    run(
        state,
        "update spot.users set last_poll = null, poll_enabled = true",
    )
    .await;
    spot::service::poll_users(state).await.unwrap()
}

#[tokio::test]
async fn test_a_stranger_sees_what_it_is() {
    let state = spot(&Fake::new()).await;
    let response = browser(&state).get("/spot").await;
    response.assert_status_ok();
    response.assert_header("content-type", "text/html; charset=utf-8");
    response.assert_header("cache-control", "no-cache");
    assert!(response.text().contains("Sign in with Spotify"));
    assert!(!response.text().contains("role=\"alert\""));
    // looking around is not a sign in
    assert_eq!(count(&state, "spot.one_time_tokens").await, 0);
}

#[tokio::test]
async fn test_the_pages_files_are_served() {
    let state = spot(&Fake::new()).await;
    let browser = browser(&state);
    for path in [
        "/spot/static/app.js",
        "/spot/static/app.css",
        "/spot/favicon.ico",
    ] {
        browser.get(path).await.assert_status_ok();
    }
}

#[tokio::test]
async fn test_it_can_be_installed() {
    let state = spot(&Fake::new()).await;
    let browser = browser(&state);
    let link = "<link rel=\"manifest\" href=\"/spot/static/manifest.webmanifest\">";
    assert!(browser.get("/spot").await.text().contains(link));
    sign_in(&browser, "/spot").await;
    let player = browser.get("/spot").await.text();
    assert!(player.contains("id=\"scrub\"") && player.contains(link));

    let manifest = browser.get("/spot/static/manifest.webmanifest").await;
    manifest.assert_status_ok();
    manifest.assert_header("content-type", "application/manifest+json");
    let manifest: Value = manifest.json();
    assert_eq!(manifest["display"], "standalone");
    assert_eq!(manifest["scope"], "/spot");
    browser
        .get(manifest["start_url"].as_str().unwrap())
        .await
        .assert_status_ok();
    // every icon is there, at the size it says
    for icon in manifest["icons"].as_array().unwrap() {
        let got = browser.get(icon["src"].as_str().unwrap()).await;
        got.assert_status_ok();
        got.assert_header("content-type", icon["type"].as_str().unwrap());
        let bytes = got.as_bytes();
        let size = |at: usize| u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap());
        assert_eq!(format!("{}x{}", size(16), size(20)), icon["sizes"]);
    }
}

#[tokio::test]
async fn test_signing_in() {
    let fake = Fake::new();
    // not every account has a name
    fake.answer(
        ME,
        200,
        json!({ "display_name": null, "email": "ana@example.com" }),
    );
    let state = spot(&fake).await;
    let browser = browser(&state);
    let response = sign_in(&browser, "/spot/top?days=3").await;
    response.assert_status(StatusCode::TEMPORARY_REDIRECT);
    response.assert_header("location", "https://spotie.example/spot/top?days=3");
    let cookie = response.cookie("auth_token");
    assert_eq!(cookie.http_only(), Some(true));
    assert_eq!(cookie.secure(), Some(true));
    assert_eq!(cookie.max_age().unwrap().whole_days(), 30);

    let sent = &fake.calls(TOKEN)[0];
    assert!(sent.contains("grant_type=authorization_code"), "{sent}");
    assert!(sent.contains("code=code-1"), "{sent}");

    let page = browser.get("/spot").await;
    page.assert_status_ok();
    assert!(page.text().contains("id=\"scrub\""));
    let name: String = sqlx::query_scalar("select name from spot.users")
        .fetch_one(&state.pool)
        .await
        .unwrap();
    assert_eq!(name, "ana@example.com");
    // the session lasts as long as its cookie
    let days: i32 =
        sqlx::query_scalar("select extract(day from expires - now())::int4 from spot.auth_tokens")
            .fetch_one(&state.pool)
            .await
            .unwrap();
    assert_eq!(days, 29);
}

#[tokio::test]
async fn test_a_sign_in_only_leads_back_here() {
    let state = spot(&Fake::new()).await;
    for redirect in [".example.com/spot", "https://example.com", "//example.com"] {
        let response = sign_in(&browser(&state), redirect).await;
        response.assert_status(StatusCode::TEMPORARY_REDIRECT);
        response.assert_header("location", "https://spotie.example/spot");
    }
}

#[tokio::test]
async fn test_a_new_user_starts_with_their_recent_songs() {
    let fake = Fake::new();
    let ended = |mins_ago: i64| {
        (jiff::Timestamp::now() - jiff::SignedDuration::from_mins(mins_ago)).to_string()
    };
    let mut local_file = track("x", 200);
    local_file["id"] = Value::Null;
    fake.answer(
        HISTORY,
        200,
        json!({ "items": [
            { "played_at": ended(10), "track": track("b", 200) },
            { "played_at": ended(20), "track": local_file },
            { "played_at": ended(30), "track": { "id": "unreadable" } },
            // the same song twice in a row
            { "played_at": ended(40), "track": track("a", 200) },
            { "played_at": ended(44), "track": track("a", 200) },
        ] }),
    );
    let state = spot(&fake).await;
    let browser = browser(&state);
    sign_in(&browser, "/spot").await;
    assert_eq!(songs(&state).await, ["a", "a", "b"]);

    let recent: Value = browser.get("/spot/api/recent").await.json();
    assert_eq!(recent["count"], 3);
    assert_eq!(recent["recent"][0]["name"], "song b");
    let latest: Value = browser.get("/spot/api/recent?limit=1").await.json();
    assert_eq!(latest["count"], 1);
    assert_eq!(latest["recent"][0], recent["recent"][0]);
    let top: Value = browser.get("/spot/api/top").await.json();
    assert_eq!(top["top"][0]["count"], 3);

    // signing in again loads nothing twice
    sign_in(&browser, "/spot").await;
    assert_eq!(count(&state, "spot.plays").await, 3);
}

#[tokio::test]
async fn test_recent_songs_are_saved_as_they_were() {
    let fake = Fake::new();
    // to the millisecond, as Spotify tells it
    let hour_ago = jiff::Timestamp::now().as_millisecond() - 3_600_000;
    let start = jiff::Timestamp::from_millisecond(hour_ago).unwrap();
    // starting from when it ended, a song goes back by its length
    let entry = |id: &str, began_after: i64| {
        let ended = start + jiff::SignedDuration::from_secs(began_after + 200);
        json!({ "played_at": ended.to_string(), "track": track(id, 200) })
    };
    fake.answer(
        HISTORY,
        200,
        json!({ "items": [
            entry("b", 900),
            // begun again after 20 seconds, which is one play
            entry("a", 420),
            entry("a", 400),
            entry("b", 200),
            entry("a", 0),
        ] }),
    );
    let state = spot(&fake).await;
    sign_in(&browser(&state), "/spot").await;
    assert_eq!(songs(&state).await, ["a", "b", "a", "b"]);
    assert_eq!(count(&state, "spot.tracks").await, 2);
    let (name, artists, began, heard): (String, Vec<String>, i64, bool) = sqlx::query_as(
        "select name, artist_names, (extract(epoch from played_at) * 1000)::int8,
            last_known_listen is not null
        from spot.plays order by played_at limit 1",
    )
    .fetch_one(&state.pool)
    .await
    .unwrap();
    assert_eq!(
        (name.as_str(), artists),
        ("song a", vec!["Low Field".to_string()])
    );
    assert_eq!((began, heard), (hour_ago, false));
    let (artists, album, images): (Vec<String>, String, Value) =
        sqlx::query_as("select artist_ids, album_name, album_images from spot.tracks limit 1")
            .fetch_one(&state.pool)
            .await
            .unwrap();
    assert_eq!(artists, ["a1"]);
    assert_eq!((album.as_str(), images), ("Salt Pond", json!([])));
}

#[tokio::test]
async fn test_recent_songs_are_saved_for_a_browser_that_leaves() {
    let fake = Fake::new();
    let ended = jiff::Timestamp::now() - jiff::SignedDuration::from_mins(10);
    fake.answer(
        HISTORY,
        200,
        json!({ "items": [{ "played_at": ended.to_string(), "track": track("a", 200) }] }),
    );
    let state = spot(&fake).await;
    let browser = browser(&state);
    let token = start_sign_in(&browser, "/spot").await;
    // the browser is gone once Spotify is asked for the songs
    let signing_in = async {
        browser
            .get("/spot/auth")
            .add_query_param("code", "code-1")
            .add_query_param("state", token)
            .await
    };
    let asked = async {
        while fake.calls(HISTORY).is_empty() {
            tokio::task::yield_now().await;
        }
    };
    tokio::select! {
        biased;
        () = asked => {}
        _ = signing_in => {}
    }
    for _ in 0..100 {
        if count(&state, "spot.plays").await == 1 {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the songs were never saved");
}

#[tokio::test]
async fn test_sessions_that_ran_out_are_cleaned_up() {
    let state = spot(&Fake::new()).await;
    let here = browser(&state);
    sign_in(&here, "/spot").await;
    sign_in(&browser(&state), "/spot").await;
    assert_eq!(count(&state, "spot.auth_tokens").await, 2);
    run(
        &state,
        "update spot.auth_tokens set expires = now() - interval '1 second'",
    )
    .await;
    here.get("/spot/api/top")
        .await
        .assert_status(StatusCode::TEMPORARY_REDIRECT);
    assert_eq!(count(&state, "spot.auth_tokens").await, 2);
    sign_in(&here, "/spot").await;
    assert_eq!(count(&state, "spot.auth_tokens").await, 1);
}

#[tokio::test]
async fn test_a_session_that_cant_be_looked_up_isnt_signed_out() {
    let state = spot(&Fake::new()).await;
    let browser = browser(&state);
    sign_in(&browser, "/spot").await;
    run(&state, "alter table spot.auth_tokens rename to gone").await;
    let answer = browser.get("/spot/api/top").await;
    let page = browser.get("/spot").await;
    run(&state, "alter table spot.gone rename to auth_tokens").await;

    answer.assert_status(StatusCode::INTERNAL_SERVER_ERROR);
    answer.assert_json(&json!({ "error": "error looking up a session" }));
    page.assert_status(StatusCode::INTERNAL_SERVER_ERROR);
    assert!(page.text().contains("Something went wrong here."));
    browser.get("/spot/api/top").await.assert_status_ok();
}

#[tokio::test]
async fn test_a_sign_in_that_fails_says_why() {
    let fake = Fake::new();
    let state = spot(&fake).await;
    let browser = browser(&state);

    // cancel, on Spotify's page
    let token = start_sign_in(&browser, "/spot").await;
    let response = browser
        .get("/spot/auth")
        .add_query_param("error", "access_denied")
        .add_query_param("state", &token)
        .await;
    response.assert_status_ok();
    assert!(response.text().contains("Sign in was canceled."));

    // the same link again, and one with nothing in it
    for path in [format!("/spot/auth?state={token}"), "/spot/auth".into()] {
        let response = browser.get(&path).await;
        response.assert_status(StatusCode::BAD_REQUEST);
        assert!(response.text().contains("already used"));
    }

    // an account that wasn't added to the app
    fake.answer(
        ME,
        403,
        json!({ "error": { "status": 403, "message": "not registered" } }),
    );
    let response = sign_in(&browser, "/spot").await;
    response.assert_status(StatusCode::FORBIDDEN);
    assert!(response.text().contains("can't use spotie yet"));

    fake.answer(TOKEN, 503, json!({}));
    let response = sign_in(&browser, "/spot").await;
    response.assert_status(StatusCode::BAD_GATEWAY);
    assert!(response.text().contains("Try again in a minute."));

    assert_eq!(count(&state, "spot.users").await, 0);
    assert!(response.maybe_cookie("auth_token").is_none());
}

#[tokio::test]
async fn test_abandoned_sign_ins_are_cleaned_up() {
    let state = spot(&Fake::new()).await;
    let browser = browser(&state);
    for _ in 0..3 {
        start_sign_in(&browser, "/spot").await;
    }
    assert_eq!(count(&state, "spot.one_time_tokens").await, 3);
    run(
        &state,
        "update spot.one_time_tokens set expires = now() - interval '1 second'",
    )
    .await;
    start_sign_in(&browser, "/spot").await;
    assert_eq!(count(&state, "spot.one_time_tokens").await, 1);
}

#[tokio::test]
async fn test_signing_out() {
    let state = spot(&Fake::new()).await;
    let here = browser(&state);
    let elsewhere = browser(&state);
    sign_in(&here, "/spot").await;
    sign_in(&elsewhere, "/spot").await;

    let response = here.post("/spot/logout").await;
    response.assert_status(StatusCode::SEE_OTHER);
    response.assert_header("location", "/spot");
    assert!(here
        .get("/spot")
        .await
        .text()
        .contains("Sign in with Spotify"));
    here.get("/spot/api/top")
        .await
        .assert_status(StatusCode::TEMPORARY_REDIRECT);
    // other browsers stay signed in
    elsewhere.get("/spot/api/top").await.assert_status_ok();
    assert_eq!(count(&state, "spot.auth_tokens").await, 1);

    // nothing to sign out of
    browser(&state)
        .post("/spot/logout")
        .await
        .assert_status(StatusCode::SEE_OTHER);
}

#[tokio::test]
async fn test_a_day_is_the_listeners() {
    let state = spot(&Fake::new()).await;
    let browser = browser(&state);
    sign_in(&browser, "/spot").await;
    // two days ago at 2 in the morning in Greenwich, still the evening before in New York
    run(
        &state,
        "insert into spot.plays (user_id, spotify_id, played_at, played_at_minute, name, artist_names)
         select id, 'a', at, at, 'song a', '{Low Field}'
         from spot.users, (select date_trunc('day', now(), 'UTC') - interval '46 hours' as at) t",
    )
    .await;
    let utc = jiff::Timestamp::now()
        .to_zoned_datetime(jiff::tz::TimeZone::UTC)
        .date();
    let days_ago = |n: i64| {
        utc.checked_sub(jiff::Span::new().days(n))
            .unwrap()
            .to_string()
    };
    for (tz, date) in [
        ("&tz=America/New_York", days_ago(3)),
        ("&tz=Mars/Olympus", days_ago(2)),
        ("", days_ago(2)),
    ] {
        let body: Value = browser
            .get(&format!("/spot/api/summary?days=14{tz}"))
            .await
            .json();
        assert_eq!(
            body,
            json!({ "summary": [{ "date": date, "count": 1 }] }),
            "{tz}"
        );
    }
}

#[tokio::test]
async fn test_the_most_played_songs() {
    let state = spot(&Fake::new()).await;
    let browser = browser(&state);
    let url = "/spot/api/songs";
    browser
        .get(url)
        .await
        .assert_status(StatusCode::TEMPORARY_REDIRECT);
    sign_in(&browser, "/spot").await;
    assert_eq!(
        browser.get(url).await.json::<Value>(),
        json!({ "songs": [] })
    );

    // somebody else's plays don't count
    run(
        &state,
        "insert into spot.users
            (email, name, scopes, access_token, refresh_token, access_expires, auth_token)
         values ('ben@example.com', 'Ben', '{}', '', '', 0, 'ben')",
    )
    .await;
    // a was renamed since its first play; b and c were played as often, c last; the rest once
    run(
        &state,
        "insert into spot.plays (user_id, spotify_id, played_at, played_at_minute, name, artist_names)
         select u.id, p.song, now() - p.ago * interval '1 hour', now() - p.ago * interval '1 hour', p.name, '{Low Field,Ana}'
         from spot.users u, (values
            ('ana@example.com', 'a', 90, 'old name'), ('ana@example.com', 'a', 80, 'a'), ('ana@example.com', 'a', 70, 'a'),
            ('ana@example.com', 'b', 60, 'b'), ('ana@example.com', 'b', 50, 'b'),
            ('ana@example.com', 'c', 65, 'c'), ('ana@example.com', 'c', 40, 'c'),
            ('ben@example.com', 'c', 3, 'c'), ('ben@example.com', 'c', 2, 'c')
         ) as p (email, song, ago, name)
         where u.email = p.email",
    )
    .await;
    run(
        &state,
        "insert into spot.plays (user_id, spotify_id, played_at, played_at_minute, name, artist_names)
         select id, 'once' || n, now() - n * interval '1 minute', now() - n * interval '1 minute', 'once', '{Ana}'
         from spot.users, generate_series(1, 9) n where email = 'ana@example.com'",
    )
    .await;
    let body: Value = browser.get(url).await.json();
    let songs = body["songs"].as_array().unwrap();
    assert_eq!(songs.len(), 10);
    assert_eq!(
        songs[0],
        json!({ "spotify_id": "a", "name": "a", "artist_names": ["Low Field", "Ana"], "count": 3 })
    );
    let ids: Vec<_> = songs[1..4].iter().map(|s| &s["spotify_id"]).collect();
    assert_eq!(ids, ["c", "b", "once1"]);
    assert_eq!(songs[1]["count"], 2);
}

#[tokio::test]
async fn test_no_plays_yet() {
    let state = spot(&Fake::new()).await;
    let browser = browser(&state);
    sign_in(&browser, "/spot").await;
    let response = browser.get("/spot/api/current").await;
    response.assert_status(StatusCode::NOT_FOUND);
    assert_eq!(response.json::<Value>()["error"], "no plays yet");
}

#[tokio::test]
async fn test_the_history_is_off_for_new_users() {
    let fake = Fake::new();
    let state = spot(&fake).await;
    sign_in(&browser(&state), "/spot").await;
    fake.answer(PLAYING, 200, playing("a", 200, 5));
    spot::service::poll_users(&state).await.unwrap();
    assert!(fake.calls(PLAYING).is_empty());
    poll(&state).await;
    assert_eq!(songs(&state).await, ["a"]);
}

#[tokio::test]
async fn test_a_listener_turns_the_history_on_and_off() {
    let fake = Fake::new();
    let state = spot(&fake).await;
    let url = "/spot/api/settings";
    let on = json!({ "save_plays": true });
    let off = json!({ "save_plays": false });

    // someone else, whose setting stays as it is
    fake.answer(
        ME,
        200,
        json!({ "display_name": "Ben", "email": "ben@example.com" }),
    );
    let ben = browser(&state);
    sign_in(&ben, "/spot").await;
    fake.answer(
        ME,
        200,
        json!({ "display_name": "Ana", "email": "ana@example.com" }),
    );
    let ana = browser(&state);
    for response in [ana.get(url).await, ana.post(url).json(&on).await] {
        response.assert_status(StatusCode::TEMPORARY_REDIRECT);
        response.assert_header(
            "location",
            "https://spotie.example/spot/login?redirect=/spot",
        );
    }
    sign_in(&ana, "/spot").await;
    assert_eq!(ana.get(url).await.json::<Value>(), off);

    let response = ana.post(url).json(&on).await;
    response.assert_status_ok();
    assert_eq!(response.json::<Value>(), on);
    assert_eq!(ana.get(url).await.json::<Value>(), on);
    assert_eq!(ben.get(url).await.json::<Value>(), off);
    fake.answer(PLAYING, 200, playing("a", 200, 5));
    spot::service::poll_users(&state).await.unwrap();
    assert_eq!(fake.calls(PLAYING).len(), 1);
    assert_eq!(songs(&state).await, ["a"]);

    // signing in again doesn't change it
    sign_in(&ana, "/spot").await;
    assert_eq!(ana.get(url).await.json::<Value>(), on);

    // off: Spotify isn't asked, and what was saved is still there
    ana.post(url).json(&off).await.assert_status_ok();
    run(&state, "update spot.users set last_poll = null").await;
    fake.answer(PLAYING, 200, playing("b", 200, 5));
    spot::service::poll_users(&state).await.unwrap();
    assert_eq!(fake.calls(PLAYING).len(), 1);
    assert_eq!(songs(&state).await, ["a"]);

    // a form, which another site could send, is refused
    ana.post(url)
        .form(&[("save_plays", "true")])
        .await
        .assert_status(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    ana.post(url)
        .json(&json!({}))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(ana.get(url).await.json::<Value>(), off);
}

#[tokio::test]
async fn test_the_poll_saves_each_play_once() {
    let fake = Fake::new();
    let state = spot(&fake).await;
    let browser = browser(&state);
    sign_in(&browser, "/spot").await;

    assert_eq!(poll(&state).await, None);
    assert_eq!(count(&state, "spot.plays").await, 0);

    fake.answer(PLAYING, 200, playing("a", 200, 5));
    poll(&state).await;
    fake.answer(PLAYING, 200, playing("a", 200, 15));
    poll(&state).await;
    assert_eq!(songs(&state).await, ["a"]);
    let current: Value = browser.get("/spot/api/current").await.json();
    assert_eq!(current["user"]["track_name"], "song a");
    assert_eq!(current["user"]["is_listening"], true);

    // on repeat: back at the start once the first play had time to finish
    run(
        &state,
        "update spot.plays set
            played_at = played_at - interval '195 seconds',
            played_at_minute = played_at_minute - interval '195 seconds'",
    )
    .await;
    fake.answer(PLAYING, 200, playing("a", 200, 10));
    poll(&state).await;
    poll(&state).await;
    assert_eq!(songs(&state).await, ["a", "a"]);

    // paused, an ad, a podcast: nothing to save
    let mut paused = playing("b", 200, 5);
    paused["is_playing"] = false.into();
    let mut ad = playing("b", 200, 5);
    ad["item"] = Value::Null;
    for answer in [paused, ad] {
        fake.answer(PLAYING, 200, answer);
        poll(&state).await;
    }
    assert_eq!(count(&state, "spot.plays").await, 2);
}

#[tokio::test]
async fn test_a_rate_limit_ends_the_round() {
    let fake = Fake::new();
    let state = spot(&fake).await;
    for name in ["ana", "ben"] {
        fake.answer(
            ME,
            200,
            json!({ "display_name": name, "email": format!("{name}@example.com") }),
        );
        sign_in(&browser(&state), "/spot").await;
    }
    fake.answer(PLAYING, 200, playing("a", 200, 5));
    assert_eq!(poll(&state).await, None);
    assert_eq!(fake.calls(PLAYING).len(), 2);

    fake.answer(PLAYING, 429, json!({}));
    assert_eq!(poll(&state).await, Some(Duration::from_secs(30)));
    assert_eq!(
        fake.calls(PLAYING).len(),
        3,
        "asked again after being told to stop"
    );
}

#[tokio::test]
async fn test_refreshing_keeps_a_new_refresh_token() {
    let fake = Fake::new();
    let state = spot(&fake).await;
    let browser = browser(&state);
    sign_in(&browser, "/spot").await;
    let token = async || {
        browser.get("/spot/api/token").await.json::<Value>()["token"]
            .as_str()
            .unwrap()
            .to_string()
    };
    assert_eq!(token().await, "access-1");
    assert_eq!(fake.calls(TOKEN).len(), 1, "it hadn't run out");

    // the first refresh hands out another refresh token, the second doesn't
    for (answer, sent) in [
        (tokens("access-2", Some("refresh-2")), "refresh-1"),
        (tokens("access-3", None), "refresh-2"),
        (tokens("access-4", None), "refresh-2"),
    ] {
        run(&state, "update spot.users set access_expires = 0").await;
        fake.answer(TOKEN, 200, answer.clone());
        assert_eq!(token().await, answer["access_token"]);
        let calls = fake.calls(TOKEN);
        assert!(
            calls
                .last()
                .unwrap()
                .ends_with(&format!("refresh_token={sent}")),
            "{calls:?}"
        );
    }
}

#[tokio::test]
async fn test_taking_back_permission() {
    let fake = Fake::new();
    let state = spot(&fake).await;
    let browser = browser(&state);
    sign_in(&browser, "/spot").await;
    run(&state, "update spot.users set access_expires = 0").await;
    fake.answer(TOKEN, 400, json!({ "error": "invalid_grant" }));

    // the page is sent to sign in again
    let response = browser.get("/spot/api/token").await;
    response.assert_status(StatusCode::TEMPORARY_REDIRECT);
    // and the poll leaves them alone from now on
    poll(&state).await;
    let revoked: bool = sqlx::query_scalar("select revoked from spot.users")
        .fetch_one(&state.pool)
        .await
        .unwrap();
    assert!(revoked);
    let asked = fake.calls(TOKEN).len();
    poll(&state).await;
    assert_eq!(fake.calls(TOKEN).len(), asked);

    // any other failure is not theirs to fix
    run(&state, "update spot.users set revoked = false").await;
    fake.answer(TOKEN, 503, json!({}));
    browser
        .get("/spot/api/token")
        .await
        .assert_status(StatusCode::INTERNAL_SERVER_ERROR);
}
