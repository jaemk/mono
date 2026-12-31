//! The api against the test database (`bin/test-db.sh`) and a GitHub that is only what signing in
//! asks of it.

use axum::{
    extract::{Form, Query, State as AxumState},
    http::{header, HeaderMap, Method, StatusCode},
    routing::{delete, get, post},
    Json, Router,
};
use axum_test::{TestRequest, TestResponse, TestServer};
use serde_json::{json, Value};
use sqlx::PgPool;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use threeway::{puzzles, service, Config};

const URL: &str = "http://threeway.test/threeway";
const ORIGIN: &str = "http://threeway.test";
const TOKEN: &str = "write-token";

// ---------------------------------------------------------------------------
// GitHub
// ---------------------------------------------------------------------------

#[derive(Default)]
struct Hub {
    asked: Vec<String>,
    /// Who signs in next.
    user: Value,
    challenge: String,
}

type GitHub = Arc<Mutex<Hub>>;

async fn token(
    AxumState(hub): AxumState<GitHub>,
    Form(form): Form<HashMap<String, String>>,
) -> Json<Value> {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    let mut hub = hub.lock().unwrap();
    hub.asked.push("token".into());
    let verifier = common::crypto::sha256(form["code_verifier"].as_bytes());
    let right = form["code"] == "good"
        && form["client_secret"] == "secret"
        && URL_SAFE_NO_PAD.encode(verifier) == hub.challenge;
    Json(match right {
        true => json!({ "access_token": "hub-token" }),
        false => json!({ "error": "bad_verification_code" }),
    })
}

async fn user(AxumState(hub): AxumState<GitHub>, headers: HeaderMap) -> Json<Value> {
    assert_eq!(headers[header::AUTHORIZATION], "Bearer hub-token");
    let mut hub = hub.lock().unwrap();
    hub.asked.push("user".into());
    Json(hub.user.clone())
}

async fn revoke(AxumState(hub): AxumState<GitHub>, Json(body): Json<Value>) -> StatusCode {
    assert_eq!(body["access_token"], "hub-token");
    hub.lock().unwrap().asked.push("revoke".into());
    StatusCode::NO_CONTENT
}

// ---------------------------------------------------------------------------
// The site
// ---------------------------------------------------------------------------

struct Site {
    server: TestServer,
    hub: GitHub,
    db: PgPool,
}

fn config() -> Config {
    let mut config = Config::load();
    config.database_url = common::test_utils::own_database(&config.database_url);
    config
}

/// The site with nobody's plays, and the 21 puzzles of the migration.
async fn site() -> Site {
    let hub = GitHub::default();
    hub.lock().unwrap().user = json!({ "id": 7, "login": "ann" });
    let fake = Router::new()
        .route("/login/oauth/access_token", post(token))
        .route("/user", get(user))
        .route("/applications/id/token", delete(revoke))
        .with_state(hub.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let github = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async { axum::serve(listener, fake).await.unwrap() });
    let config = Config {
        url: URL.into(),
        client_id: "id".into(),
        client_secret: "secret".into(),
        write_token: TOKEN.into(),
        github_url: github.clone(),
        api_url: github,
        ..config()
    };
    let state = service::init(config).await.expect("the test database");
    let db = state.db.clone();
    // The puzzles of the migration stay, for the tests that come after.
    for clean in [
        "DELETE FROM players",
        "DELETE FROM puzzles WHERE number > 21",
    ] {
        sqlx::query(clean).execute(&db).await.unwrap();
    }
    let mut server = TestServer::new(service::router(Some(state)));
    server.save_cookies();
    Site { server, hub, db }
}

fn location(response: &TestResponse) -> String {
    response.header(header::LOCATION).to_str().unwrap().into()
}

impl Site {
    /// A request as the page makes it.
    fn ask(&self, method: Method, path: &str) -> TestRequest {
        let asked = self.server.method(method, path);
        asked.add_header(header::ORIGIN, ORIGIN)
    }

    async fn login(&self, path: &str) -> HashMap<String, String> {
        let there = location(
            &self
                .server
                .get(path)
                .add_header(header::HOST, "threeway.test")
                .await,
        );
        let uri: axum::http::Uri = there.parse().unwrap();
        assert_eq!(uri.path(), "/login/oauth/authorize");
        let Query(query): Query<HashMap<String, String>> = Query::try_from_uri(&uri).unwrap();
        self.hub.lock().unwrap().challenge = query["code_challenge"].clone();
        query
    }

    async fn sign_in(&self) {
        let sent = self.login("/login").await;
        let back = format!("/callback?code=good&state={}", sent["state"]);
        let back = self.server.get(&back).await;
        assert_eq!(location(&back), format!("{URL}/"));
    }

    async fn login_name(&self) -> Value {
        self.server.get("/api/me").await.json::<Value>()["login"].clone()
    }

    async fn keep(&self, plays: Value) -> Value {
        let kept = self.ask(Method::PUT, "/api/plays").json(&plays).await;
        kept.assert_status_ok();
        kept.json()
    }

    async fn add(&self, puzzles: Value) -> TestResponse {
        let asked = self.server.put("/api/puzzles");
        asked
            .add_header(puzzles::TOKEN_HEADER, TOKEN)
            .json(&puzzles)
            .await
    }

    async fn count(&self, table: &str) -> i64 {
        let count = format!("SELECT count(*) FROM {table}");
        sqlx::query_scalar(sqlx::AssertSqlSafe(count))
            .fetch_one(&self.db)
            .await
            .unwrap()
    }
}

fn puzzle(number: i32) -> Value {
    json!({
        "number": number, "title": format!("Puzzle {number}"), "level": 2,
        "says": { "ours": "a", "theirs": "b" },
        "file": "file", "ours": [" x"], "theirs": ["+y"], "merged": "merged", "tests": "tests",
    })
}

/// Puzzles 22 to `last`.
fn up_to(last: i32) -> Value {
    (22..=last).map(puzzle).collect()
}

fn today() -> i32 {
    puzzles::started(jiff::Timestamp::now())
}

// ---------------------------------------------------------------------------
// Puzzles
// ---------------------------------------------------------------------------

/// WAY-1, WAY-2
#[tokio::test]
async fn a_puzzle_is_given_once_its_day_has_started_somewhere() {
    let site = site().await;
    let last = today().max(21) + 3;
    site.add(up_to(last)).await.assert_status_ok();
    let days: Vec<Value> = site.server.get("/api/days").await.json();
    assert_eq!(days.len(), today() as usize);
    assert_eq!(
        days[0],
        json!({ "number": 1, "title": "Free shipping", "level": 1 })
    );

    let given = site.server.get(&format!("/api/puzzles/{}", today())).await;
    given.assert_status_ok();
    given.assert_header(header::CACHE_CONTROL, "private, no-store");
    let first: Value = site.server.get("/api/puzzles/1").await.json();
    for part in ["file", "says", "ours", "theirs", "merged", "tests"] {
        assert!(!first[part].is_null(), "{part}");
    }
    for number in [today() + 1, last, last + 1, 0, -1] {
        let refused = site.server.get(&format!("/api/puzzles/{number}")).await;
        refused.assert_status(StatusCode::NOT_FOUND);
        refused.assert_json(&json!({ "error": "There is no such puzzle." }));
    }
}

/// WAY-4
#[tokio::test]
async fn adding_puzzles_takes_the_write_token() {
    let site = site().await;
    for given in ["", "other"] {
        let asked = site.server.put("/api/puzzles");
        let refused = asked
            .add_header(puzzles::TOKEN_HEADER, given)
            .json(&up_to(22))
            .await;
        refused.assert_status(StatusCode::UNAUTHORIZED);
    }
    let refused = site.server.put("/api/puzzles").json(&up_to(22)).await;
    refused.assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(site.count("puzzles").await, 21);
}

/// WAY-4, WAY-5
#[tokio::test]
async fn puzzles_are_added_and_changed_until_their_day() {
    let site = site().await;
    let last = today().max(21) + 5;
    let added: Value = site.add(up_to(last)).await.json();
    assert_eq!(added["added"], last - 21);
    assert_eq!(added["last"], last);
    let stock: Value = site.server.get("/api/stock").await.json();
    assert_eq!(stock["last"], last);
    assert_eq!(stock["left"], added["left"]);
    // UTC is on the last day to start, or on the one before.
    let left = stock["left"].as_i64().unwrap() as i32;
    assert!((last - today()..=last - today() + 1).contains(&left));

    let again: Value = site.add(up_to(last)).await.json();
    assert_eq!((&again["added"], &again["changed"]), (&json!(0), &json!(0)));

    let mut better = puzzle(last);
    better["title"] = json!("Better");
    let changed: Value = site.add(json!([better])).await.json();
    assert_eq!(changed["changed"], 1);

    let mut first = puzzle(1);
    first["title"] = json!("Other");
    // The good one beside it is not saved either.
    let refused = site.add(json!([puzzle(last + 1), first])).await;
    refused.assert_status(StatusCode::CONFLICT);
    refused.assert_json(&json!({ "error": "The day of puzzle 1 has started." }));
    let gap = site.add(json!([puzzle(last + 2)])).await;
    gap.assert_status(StatusCode::CONFLICT);
    assert_eq!(site.count("puzzles").await, i64::from(last));
}

/// WAY-4
#[tokio::test]
async fn what_is_no_puzzle_is_refused() {
    let site = site().await;
    let without = |part: &str| {
        let mut puzzle = puzzle(22);
        puzzle.as_object_mut().unwrap().remove(part);
        puzzle
    };
    let with = |part: &str, value: Value| {
        let mut puzzle = puzzle(22);
        puzzle[part] = value;
        puzzle
    };
    for bad in [
        without("merged"),
        without("title"),
        with("level", json!(4)),
        with("number", json!(0)),
        with("tests", json!("")),
        with("file", json!("x".repeat(20_001))),
    ] {
        let refused = site.add(json!([bad])).await;
        refused.assert_status(StatusCode::BAD_REQUEST);
    }
    assert_eq!(site.count("puzzles").await, 21);
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

/// WAY-8, WAY-9
#[tokio::test]
async fn signing_in_goes_to_github_and_back_to_the_day() {
    let site = site().await;
    let me = site.server.get("/api/me").await;
    me.assert_json(&json!({ "offered": true, "login": null }));

    let sent = site.login("/login?n=3").await;
    assert_eq!(sent["client_id"], "id");
    assert_eq!(sent["redirect_uri"], format!("{URL}/callback"));
    assert_eq!(sent["code_challenge_method"], "S256");
    assert!(!sent.contains_key("scope"));
    let back = format!("/callback?code=good&state={}", sent["state"]);
    let signed_in = site.server.get(&back).await;
    assert_eq!(location(&signed_in), format!("{URL}/?n=3"));
    let cookie = signed_in.cookie("threeway");
    assert_eq!(cookie.http_only(), Some(true));
    // The token is given back, and nothing of it is kept.
    assert_eq!(site.hub.lock().unwrap().asked, ["token", "user", "revoke"]);
    assert_eq!(site.login_name().await, "ann");
    let kept: String = sqlx::query_scalar("SELECT token_hash FROM sessions")
        .fetch_one(&site.db)
        .await
        .unwrap();
    assert_eq!(kept, common::auth::token_hash(cookie.value()));

    // The answer works once. Going back to it stays signed in.
    let again = site.server.get(&back).await;
    assert_eq!(location(&again), format!("{URL}/"));
    assert_eq!(site.count("sessions").await, 1);
}

/// WAY-8
#[tokio::test]
async fn an_answer_to_another_sign_in_is_refused() {
    let site = site().await;
    let nothing = site.server.get("/callback?code=good&state=").await;
    nothing.assert_status(StatusCode::BAD_REQUEST);
    site.login("/login").await;
    let other = site.server.get("/callback?code=good&state=other").await;
    other.assert_status(StatusCode::BAD_REQUEST);
    assert!(other.text().contains("cancelled or took too long"));
    let sent = site.login("/login").await;
    let bad = format!("/callback?code=bad&state={}", sent["state"]);
    let bad = site.server.get(&bad).await;
    bad.assert_status(StatusCode::BAD_GATEWAY);
    assert_eq!(site.login_name().await, Value::Null);
    assert_eq!(site.count("players").await, 0);
}

/// WAY-8
#[tokio::test]
async fn signing_in_from_another_host_starts_on_the_own_one() {
    let site = site().await;
    let asked = site.server.get("/login?n=4");
    let moved = asked.add_header(header::HOST, "other.test").await;
    assert_eq!(location(&moved), format!("{URL}/login?n=4"));
}

#[tokio::test]
async fn with_https_the_cookies_are_the_hosts_own() {
    let config = Config {
        url: "https://threeway.test/threeway".into(),
        client_id: "id".into(),
        client_secret: "secret".into(),
        ..config()
    };
    let state = service::init(config).await.unwrap();
    let server = TestServer::new(service::router(Some(state)));
    let asked = server.get("/login");
    let sent = asked.add_header(header::HOST, "threeway.test").await;
    let cookie = sent.cookie("__Host-threeway-signing-in");
    assert_eq!(cookie.secure(), Some(true));
    assert_eq!(cookie.path(), Some("/"));
}

/// WAY-8
#[tokio::test]
async fn without_an_app_nobody_signs_in() {
    let state = service::init(Config {
        client_id: String::new(),
        ..config()
    });
    let server = TestServer::new(service::router(Some(state.await.unwrap())));
    let me = server.get("/api/me").await;
    me.assert_json(&json!({ "offered": false, "login": null }));
    let refused = server.get("/login").await;
    refused.assert_status(StatusCode::NOT_FOUND);
}

/// WAY-9
#[tokio::test]
async fn a_session_ends_when_signing_out_or_after_a_year() {
    let site = site().await;
    site.sign_in().await;
    let out = site.ask(Method::POST, "/api/logout").await;
    out.assert_status(StatusCode::NO_CONTENT);
    assert_eq!(site.login_name().await, Value::Null);
    assert_eq!(site.count("sessions").await, 0);

    site.sign_in().await;
    sqlx::query("UPDATE sessions SET expires_at = now()")
        .execute(&site.db)
        .await
        .unwrap();
    assert_eq!(site.login_name().await, Value::Null);
    let refused = site.server.get("/api/plays").await;
    refused.assert_status(StatusCode::UNAUTHORIZED);
}

/// WAY-10
#[tokio::test]
async fn an_account_stays_the_same_when_its_login_changes() {
    let site = site().await;
    site.sign_in().await;
    site.keep(json!({ "1": { "tries": ["+"], "done": true, "on": 1 } }))
        .await;
    site.hub.lock().unwrap().user = json!({ "id": 7, "login": "anna" });
    site.sign_in().await;
    assert_eq!(site.login_name().await, "anna");
    let plays: Value = site.server.get("/api/plays").await.json();
    assert_eq!(plays["1"]["done"], true);

    site.hub.lock().unwrap().user = json!({ "id": 8, "login": "ann" });
    site.sign_in().await;
    site.server.get("/api/plays").await.assert_json(&json!({}));
}

/// WAY-13
#[tokio::test]
async fn deleting_an_account_deletes_all_of_it() {
    let site = site().await;
    site.sign_in().await;
    site.keep(json!({ "1": { "tries": ["+"] } })).await;
    let gone = site.ask(Method::DELETE, "/api/me").await;
    gone.assert_status(StatusCode::NO_CONTENT);
    for table in ["players", "sessions", "plays"] {
        assert_eq!(site.count(table).await, 0, "{table}");
    }
    assert_eq!(site.count("puzzles").await, 21);
}

// ---------------------------------------------------------------------------
// Plays
// ---------------------------------------------------------------------------

/// WAY-10
#[tokio::test]
async fn the_better_play_of_a_day_is_kept() {
    let site = site().await;
    site.sign_in().await;
    let typed = json!({ "tries": [], "text": "typed", "done": false });
    let once = json!({ "tries": ["+-"], "text": "once", "done": false });
    let won = json!({ "tries": ["+-", "++"], "text": "won", "done": true, "on": 2 });
    let shown = json!({ "tries": ["--"], "text": "shown", "done": true, "gaveUp": true });

    for (sent, kept) in [
        (&typed, &typed),
        (&once, &once),
        (&typed, &once),
        (&won, &won),
        // Finished is finished.
        (&shown, &won),
        (&once, &won),
    ] {
        assert_eq!(site.keep(json!({ "2": sent })).await, json!({ "2": kept }));
    }
    let both = json!({ "2": won, "3": shown });
    assert_eq!(
        site.keep(json!({ "3": shown })).await,
        json!({ "3": shown })
    );
    site.server.get("/api/plays").await.assert_json(&both);
}

/// WAY-10
#[tokio::test]
async fn only_what_can_be_played_is_kept() {
    let site = site().await;
    site.sign_in().await;
    site.add(up_to(today().max(21) + 3))
        .await
        .assert_status_ok();
    // A clock that is ahead is no reason to refuse the other days.
    let ahead = (today() + 1).to_string();
    let kept = site
        .keep(json!({ &ahead: { "tries": [] }, "1": { "tries": [] } }))
        .await;
    assert_eq!(kept, json!({ "1": { "tries": [], "done": false } }));

    for bad in [
        json!({ "tries": ["<b>"] }),
        json!({ "tries": ["+".repeat(51)] }),
        json!({ "tries": [], "text": "x".repeat(20_001) }),
        json!({ "tries": [], "text": "a\u{0}b" }),
        json!({ "tries": ["+"], "done": true, "on": 4 }),
        json!({ "tries": ["+"], "done": true, "on": today() + 1 }),
    ] {
        // The day beside it is kept.
        let kept = site
            .keep(json!({ "5": bad, "6": { "tries": ["-"] } }))
            .await;
        assert_eq!(kept, json!({ "6": { "tries": ["-"], "done": false } }));
    }
    let many: Value = (1..=101)
        .map(|n: i32| (n.to_string(), json!({ "tries": [] })))
        .collect::<serde_json::Map<_, _>>()
        .into();
    let refused = site.ask(Method::PUT, "/api/plays").json(&many).await;
    refused.assert_status(StatusCode::BAD_REQUEST);
}

/// WAY-11
#[tokio::test]
async fn changes_come_from_the_page_only() {
    let site = site().await;
    site.sign_in().await;
    for (method, path) in [
        (Method::PUT, "/api/plays"),
        (Method::POST, "/api/logout"),
        (Method::DELETE, "/api/me"),
    ] {
        let without = site.server.method(method.clone(), path);
        without
            .json(&json!({}))
            .await
            .assert_status(StatusCode::FORBIDDEN);
        let other = site.server.method(method, path);
        let refused = other.add_header(header::ORIGIN, "https://other.test");
        refused
            .json(&json!({}))
            .await
            .assert_status(StatusCode::FORBIDDEN);
    }
    assert_eq!(site.login_name().await, "ann");
}
