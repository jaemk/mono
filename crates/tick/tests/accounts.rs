//! Tick accounts, settings, watches, timings, and recordings against a real
//! database (tick-accounts.md). Run through `bin/test-db.sh`; the S3 round
//! trips skip without AWS credentials.

use axum::http::{header, StatusCode};
use axum_extra::extract::cookie::Cookie;
use axum_test::TestServer;
use serde_json::{json, Value};
use tick::{service, Config, State};

fn set_workspace_root() {
    let workspace_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap();
    std::env::set_current_dir(workspace_root).ok();
}

async fn get_state() -> State {
    set_workspace_root();
    let state = service::init(Config::load())
        .await
        .expect("failed to initialize tick state");
    tick::test_utils::clean_tick_db(&state).await;
    state
}

/// A fresh cookie-holding browser over the shared state.
fn client(state: &State) -> TestServer {
    let router = service::router(state.clone()).with_state(state.clone());
    TestServer::builder().save_cookies().build(router)
}

/// A browser that keeps no cookies, for replaying one by hand.
fn bare(state: &State) -> TestServer {
    TestServer::new(service::router(state.clone()).with_state(state.clone()))
}

fn skip_if_no_s3() -> bool {
    if std::env::var("AWS_ACCESS_KEY_ID").is_err() {
        eprintln!("Skipping test: AWS_ACCESS_KEY_ID not set (S3 integration required)");
        return true;
    }
    false
}

async fn signup(server: &TestServer, username: &str, password: &str) -> axum_test::TestResponse {
    server
        .post("/api/signup")
        .json(&json!({ "username": username, "password": password }))
        .await
}

async fn login(server: &TestServer, username: &str, password: &str) -> axum_test::TestResponse {
    server
        .post("/api/login")
        .json(&json!({ "username": username, "password": password }))
        .await
}

async fn me(server: &TestServer) -> Value {
    let resp = server.get("/api/me").await;
    resp.assert_status_ok();
    resp.json()
}

/// A signed up browser.
async fn account(state: &State, username: &str) -> TestServer {
    let server = client(state);
    signup(&server, username, "correct horse")
        .await
        .assert_status_ok();
    server
}

async fn count(state: &State, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
        .fetch_one(&state.db)
        .await
        .unwrap()
}

async fn allow_recordings(state: &State, username: &str) {
    sqlx::query("UPDATE accounts SET recordings = true WHERE username = $1")
        .bind(username)
        .execute(&state.db)
        .await
        .unwrap();
}

/// A mono 32-bit float wav of `secs` seconds of silence, as the page writes
/// one (with a fact chunk).
fn wav(rate: u32, secs: f64) -> Vec<u8> {
    let samples = (f64::from(rate) * secs) as u32;
    let data = samples * 4;
    let mut b = Vec::new();
    b.extend_from_slice(b"RIFF");
    b.extend_from_slice(&(50 + data).to_le_bytes());
    b.extend_from_slice(b"WAVEfmt ");
    b.extend_from_slice(&18u32.to_le_bytes());
    b.extend_from_slice(&3u16.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&rate.to_le_bytes());
    b.extend_from_slice(&(rate * 4).to_le_bytes());
    b.extend_from_slice(&4u16.to_le_bytes());
    b.extend_from_slice(&32u16.to_le_bytes());
    b.extend_from_slice(&0u16.to_le_bytes());
    b.extend_from_slice(b"fact");
    b.extend_from_slice(&4u32.to_le_bytes());
    b.extend_from_slice(&samples.to_le_bytes());
    b.extend_from_slice(b"data");
    b.extend_from_slice(&data.to_le_bytes());
    for i in 0..samples {
        b.extend_from_slice(&((i % 7) as f32 / 10.0).to_le_bytes());
    }
    b
}

async fn upload(
    server: &TestServer,
    query: &str,
    content_type: &str,
    body: Vec<u8>,
) -> axum_test::TestResponse {
    server
        .post(&format!("/api/recordings{query}"))
        .content_type(content_type)
        .bytes(body.into())
        .await
}

// ---------------------------------------------------------------------------
// Accounts and sessions
// ---------------------------------------------------------------------------

#[tokio::test]
async fn test_a_browser_without_an_account_gets_nothing() {
    let state = get_state().await;
    let server = client(&state);
    let resp = server.get("/api/me").await;
    resp.assert_status_ok();
    assert_eq!(resp.json::<Value>(), json!({ "username": null }));
    assert!(resp.maybe_cookie("tick_session").is_none());
    for path in ["/api/account", "/api/watches", "/api/recordings"] {
        let resp = server.get(path).await;
        resp.assert_status(StatusCode::UNAUTHORIZED);
        assert_eq!(resp.json::<Value>()["message"], "sign in first");
    }
    server
        .post("/api/settings")
        .json(&json!({ "settings": {} }))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(count(&state, "accounts").await, 0);
    // the account page is the static shell either way
    let resp = server.get("/account").await;
    resp.assert_status_ok();
    assert!(resp.text().contains("id=\"account-page\""));
}

#[tokio::test]
async fn test_signup_signs_in_and_stores_only_hashes() {
    let state = get_state().await;
    let server = client(&state);
    let resp = signup(&server, "  Ada_L ", "correct horse").await;
    resp.assert_status_ok();
    assert_eq!(resp.header(header::CACHE_CONTROL), "no-store");
    let body: Value = resp.json();
    assert_eq!(body["username"], "ada_l");
    assert_eq!(body["recordings"], false);
    assert_eq!(body["settings"], Value::Null);
    let code = body["recovery_code"].as_str().unwrap();
    assert_eq!(code.len(), 29);
    let session = resp.cookie("tick_session");
    assert_eq!(session.value().len(), 64);
    assert_eq!(session.http_only(), Some(true));
    assert_eq!(session.secure(), Some(true));
    assert_eq!(session.path(), Some("/tick"));
    assert_eq!(me(&server).await["username"], "ada_l");
    let (token_hash, hash, recovery): (String, String, String) = sqlx::query_as(
        "SELECT s.token_hash, a.password_hash, a.recovery_hash
         FROM sessions s JOIN accounts a ON a.id = s.account_id",
    )
    .fetch_one(&state.db)
    .await
    .unwrap();
    assert_eq!(token_hash, common::accounts::token_hash(session.value()));
    assert!(hash.starts_with("pbkdf2-sha512$"));
    assert_eq!(recovery, common::accounts::recovery_hash(code));
}

#[tokio::test]
async fn test_signup_validates() {
    let state = get_state().await;
    let server = account(&state, "grace").await;
    let other = client(&state);
    for (u, p) in [
        ("gr", "hunter22"),
        ("grace hopper", "hunter22"),
        ("gracie", "short"),
        ("gracie", &"x".repeat(257)),
    ] {
        let resp = signup(&other, u, p).await;
        resp.assert_status(StatusCode::BAD_REQUEST);
        assert_eq!(resp.json::<Value>()["code"], "invalid");
    }
    let resp = signup(&other, "GRACE", "hunter22").await;
    resp.assert_status(StatusCode::CONFLICT);
    assert_eq!(resp.json::<Value>()["code"], "taken");
    assert_eq!(me(&other).await["username"], Value::Null);
    // a form post can't reach it (TACCT-10)
    other
        .post("/api/signup")
        .form(&[("username", "forms"), ("password", "hunter22")])
        .await
        .assert_status(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    // signing up again from a signed in browser replaces its session
    signup(&server, "grace2", "hunter22")
        .await
        .assert_status_ok();
    assert_eq!(me(&server).await["username"], "grace2");
    assert_eq!(count(&state, "sessions").await, 1);
}

#[tokio::test]
async fn test_login_from_another_browser_and_wrong_logins_fail_alike() {
    let state = get_state().await;
    let phone = account(&state, "ada").await;
    let laptop = client(&state);
    for (u, p) in [("ada", "wrong horse"), ("nobody", "correct horse")] {
        let resp = login(&laptop, u, p).await;
        resp.assert_status(StatusCode::UNAUTHORIZED);
        assert_eq!(
            resp.json::<Value>()["message"],
            "wrong username or password"
        );
        assert!(resp.maybe_cookie("tick_session").is_none());
    }
    let resp = login(&laptop, " ADA ", "correct horse").await;
    resp.assert_status_ok();
    assert_eq!(resp.json::<Value>()["username"], "ada");
    assert_eq!(me(&laptop).await["username"], "ada");
    // signing in again replaces this browser's session
    login(&laptop, "ada", "correct horse")
        .await
        .assert_status_ok();
    assert_eq!(count(&state, "sessions").await, 2);
    laptop.post("/api/logout").await.assert_status_ok();
    assert_eq!(me(&laptop).await["username"], Value::Null);
    assert_eq!(me(&phone).await["username"], "ada");
}

#[tokio::test]
async fn test_wrong_passwords_lock_only_the_address_they_came_from() {
    let state = get_state().await;
    let owner = account(&state, "ada").await;
    let from = |addr: &'static str, pw: &'static str| {
        let s = client(&state);
        async move {
            s.post("/api/login")
                .add_header(tick::handlers::CLIENT_IP_HEADER, addr)
                .json(&json!({ "username": "ada", "password": pw }))
                .await
        }
    };
    for _ in 0..tick::accounts::MAX_FAILED_LOGINS {
        from("6.6.6.6", "wrong horse")
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
    }
    let resp = from("6.6.6.6", "correct horse").await;
    resp.assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(resp.json::<Value>()["code"], "locked");
    from("1.2.3.4", "correct horse").await.assert_status_ok();
    // a wrong current password counts toward the lock too
    for _ in 0..tick::accounts::MAX_FAILED_LOGINS {
        owner
            .post("/api/account/password")
            .json(&json!({ "current": "wrong horse", "new": "battery staple" }))
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
    }
    owner
        .post("/api/account/delete")
        .json(&json!({ "password": "correct horse" }))
        .await
        .assert_status(StatusCode::TOO_MANY_REQUESTS);
    // a lock runs out
    sqlx::query("UPDATE login_locks SET locked_until = now() - interval '1 second'")
        .execute(&state.db)
        .await
        .unwrap();
    from("6.6.6.6", "correct horse").await.assert_status_ok();
    // quiet counts and spent locks are swept, live ones kept
    from("7.7.7.7", "wrong horse").await;
    sqlx::query("UPDATE login_locks SET updated = now() - interval '2 days'")
        .execute(&state.db)
        .await
        .unwrap();
    let (_, locks) = tick::accounts::sweep(&state.db).await.unwrap();
    assert_eq!(locks, 2);
    assert_eq!(count(&state, "login_locks").await, 0);
}

#[tokio::test]
async fn test_password_checks_are_limited_per_address() {
    let state = get_state().await;
    let server = client(&state);
    let from = |addr: &'static str, path: &str, body: Value| {
        server
            .post(path)
            .add_header(tick::handlers::CLIENT_IP_HEADER, addr)
            .json(&body)
    };
    // sign ups refused before any hashing still use the bucket up, quickly
    // enough that none of it refills meanwhile
    let bad = json!({ "username": "a!", "password": "correct horse" });
    for _ in 0..common::accounts::AUTH_BURST as usize {
        from("9.9.9.9", "/api/signup", bad.clone())
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    }
    // every password route draws from the same bucket
    let guess = json!({ "username": "nobody", "password": "whatever1" });
    let resp = from("9.9.9.9", "/api/login", guess.clone()).await;
    resp.assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(resp.json::<Value>()["code"], "slow_down");
    from(
        "9.9.9.9",
        "/api/account/recover",
        json!({ "username": "nobody", "code": "x", "password": "correct horse" }),
    )
    .await
    .assert_status(StatusCode::TOO_MANY_REQUESTS);
    // another address is not held back
    from("8.8.8.8", "/api/login", guess)
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_logout_ends_the_session_for_good() {
    let state = get_state().await;
    let server = client(&state);
    let resp = signup(&server, "ada", "correct horse").await;
    let token = resp.cookie("tick_session").value().to_string();
    let replay = || {
        bare(&state)
            .get("/api/me")
            .add_cookie(Cookie::new("tick_session", token.clone()))
    };
    assert_eq!(replay().await.json::<Value>()["username"], "ada");
    let resp = server.post("/api/logout").await;
    resp.assert_status_ok();
    assert_eq!(resp.cookie("tick_session").value(), "");
    assert_eq!(count(&state, "sessions").await, 0);
    let resp = replay().await;
    assert_eq!(resp.json::<Value>()["username"], Value::Null);
    assert_eq!(resp.cookie("tick_session").value(), "");
    bare(&state).post("/api/logout").await.assert_status_ok();
}

#[tokio::test]
async fn test_sessions_expire_and_extend() {
    let state = get_state().await;
    let server = account(&state, "ada").await;
    assert!(server
        .get("/api/me")
        .await
        .maybe_cookie("tick_session")
        .is_none());
    sqlx::query("UPDATE sessions SET expires = now() + interval '28 days'")
        .execute(&state.db)
        .await
        .unwrap();
    let resp = server.get("/api/me").await;
    assert_eq!(resp.json::<Value>()["username"], "ada");
    assert!(resp.maybe_cookie("tick_session").is_some());
    let left: f64 = sqlx::query_scalar(
        "SELECT extract(epoch FROM expires - now())::float8 / 86400 FROM sessions",
    )
    .fetch_one(&state.db)
    .await
    .unwrap();
    assert!(left > 29.9, "{left}");
    sqlx::query("UPDATE sessions SET expires = now() - interval '1 second'")
        .execute(&state.db)
        .await
        .unwrap();
    assert_eq!(me(&server).await["username"], Value::Null);
    let (sessions, _) = tick::accounts::sweep(&state.db).await.unwrap();
    assert_eq!(sessions, 1);
    assert_eq!(count(&state, "sessions").await, 0);
}

#[tokio::test]
async fn test_changing_the_password_ends_every_other_session() {
    let state = get_state().await;
    let server = account(&state, "ada").await;
    let laptop = client(&state);
    login(&laptop, "ada", "correct horse")
        .await
        .assert_status_ok();
    let change = |s: &TestServer, current: &str, new: &str| {
        s.post("/api/account/password")
            .json(&json!({ "current": current, "new": new }))
    };
    change(&client(&state), "correct horse", "battery staple")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    let resp = change(&server, "wrong horse", "battery staple").await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(resp.json::<Value>()["message"], "wrong password");
    change(&server, "correct horse", "short")
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    assert_eq!(me(&laptop).await["username"], "ada");
    let resp = change(&server, "correct horse", "battery staple").await;
    resp.assert_status_ok();
    assert_eq!(resp.cookie("tick_session").value().len(), 64);
    assert_eq!(me(&server).await["username"], "ada");
    assert_eq!(me(&laptop).await["username"], Value::Null);
    assert_eq!(count(&state, "sessions").await, 1);
    login(&laptop, "ada", "correct horse")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    login(&laptop, "ada", "battery staple")
        .await
        .assert_status_ok();
}

#[tokio::test]
async fn test_a_recovery_code_sets_a_new_password_once() {
    let state = get_state().await;
    let server = client(&state);
    let made: Value = signup(&server, "ada", "correct horse").await.json();
    let code = made["recovery_code"].as_str().unwrap().to_string();
    // a lock from somewhere else is lifted by the recovery
    for _ in 0..tick::accounts::MAX_FAILED_LOGINS {
        client(&state)
            .post("/api/login")
            .add_header(tick::handlers::CLIENT_IP_HEADER, "6.6.6.6")
            .json(&json!({ "username": "ada", "password": "wrong horse" }))
            .await;
    }
    let tablet = client(&state);
    let recover = |code: String, pw: &'static str| {
        tablet
            .post("/api/account/recover")
            .json(&json!({ "username": "ADA", "code": code, "password": pw }))
    };
    for (bad, pw) in [("00000-00000-00000-00000-00000", "battery staple")] {
        let resp = recover(bad.to_string(), pw).await;
        resp.assert_status(StatusCode::UNAUTHORIZED);
        assert_eq!(
            resp.json::<Value>()["message"],
            "wrong username or recovery code"
        );
    }
    tablet
        .post("/api/account/recover")
        .json(&json!({ "username": "nobody", "code": code, "password": "battery staple" }))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    recover(code.clone(), "short")
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    // typed loosely, it is the same code
    let resp = recover(code.to_uppercase().replace('-', " "), "battery staple").await;
    resp.assert_status_ok();
    assert_eq!(resp.header(header::CACHE_CONTROL), "no-store");
    let next = resp.json::<Value>()["recovery_code"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ne!(next, code);
    assert_eq!(me(&tablet).await["username"], "ada");
    assert_eq!(me(&server).await["username"], Value::Null);
    assert_eq!(count(&state, "login_locks").await, 0);
    // used once
    recover(code, "another one")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    // a new code replaces the one before it
    let resp = tablet
        .post("/api/account/recovery")
        .json(&json!({ "password": "wrong horse" }))
        .await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    let resp = tablet
        .post("/api/account/recovery")
        .json(&json!({ "password": "battery staple" }))
        .await;
    resp.assert_status_ok();
    assert_eq!(resp.header(header::CACHE_CONTROL), "no-store");
    let fresh = resp.json::<Value>()["recovery_code"]
        .as_str()
        .unwrap()
        .to_string();
    recover(next, "battery staple")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    recover(fresh, "battery staple").await.assert_status_ok();
}

#[tokio::test]
async fn test_the_account_page_lists_devices_to_sign_out() {
    let state = get_state().await;
    let phone = account(&state, "ada").await;
    let laptop = client(&state);
    let tablet = client(&state);
    for s in [&laptop, &tablet] {
        s.post("/api/login")
            .add_header(header::USER_AGENT, "Mozilla/5.0 (X11; Linux) Firefox/130.0")
            .json(&json!({ "username": "ada", "password": "correct horse" }))
            .await
            .assert_status_ok();
    }
    let info: Value = phone.get("/api/account").await.json();
    assert_eq!(info["username"], "ada");
    assert_eq!(info["sessions"], 3);
    assert_eq!(info["recovery"], true);
    assert_eq!(info["watches"], 0);
    assert_eq!(info["timings"], 0);
    assert_eq!(info["uploads"], 0);
    let devices = info["devices"].as_array().unwrap();
    assert_eq!(devices[0]["current"], true);
    assert_eq!(
        devices[1]["agent"],
        "Mozilla/5.0 (X11; Linux) Firefox/130.0"
    );
    // this one is signed out by signing out, not from the list
    phone
        .post("/api/account/sign-out-device")
        .json(&json!({ "id": devices[0]["id"] }))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    phone
        .post("/api/account/sign-out-device")
        .json(&json!({ "id": devices[1]["id"] }))
        .await
        .assert_status_ok();
    assert_eq!(count(&state, "sessions").await, 2);
    let ended: Value = phone.post("/api/account/sign-out-others").await.json();
    assert_eq!(ended["ended"], 1);
    assert_eq!(me(&laptop).await["username"], Value::Null);
    assert_eq!(me(&tablet).await["username"], Value::Null);
    assert_eq!(me(&phone).await["username"], "ada");
    // another account's session is not this one's to end
    let other = account(&state, "bob").await;
    let theirs: Value = other.get("/api/account").await.json();
    phone
        .post("/api/account/sign-out-device")
        .json(&json!({ "id": theirs["devices"][0]["id"] }))
        .await
        .assert_status(StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_changing_the_username() {
    let state = get_state().await;
    let server = account(&state, "ada").await;
    account(&state, "bob").await;
    let change = |u: &str, pw: &str| {
        server
            .post("/api/account/username")
            .json(&json!({ "username": u, "password": pw }))
    };
    change("lovelace", "wrong horse")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    change("no", "correct horse")
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    let resp = change("BOB", "correct horse").await;
    resp.assert_status(StatusCode::CONFLICT);
    assert_eq!(resp.json::<Value>()["code"], "taken");
    let resp = change(" Lovelace ", "correct horse").await;
    resp.assert_status_ok();
    assert_eq!(resp.json::<Value>()["username"], "lovelace");
    assert_eq!(me(&server).await["username"], "lovelace");
    let other = client(&state);
    login(&other, "ada", "correct horse")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    login(&other, "lovelace", "correct horse")
        .await
        .assert_status_ok();
    // the old name is free again
    signup(&client(&state), "ada", "correct horse")
        .await
        .assert_status_ok();
}

#[tokio::test]
async fn test_stale_password_hashes_are_rehashed_at_sign_in() {
    let state = get_state().await;
    account(&state, "ada").await;
    let weak = common::crypto::hash_password_with(b"correct horse", 1_000).unwrap();
    sqlx::query("UPDATE accounts SET password_hash = $1")
        .bind(&weak)
        .execute(&state.db)
        .await
        .unwrap();
    login(&client(&state), "ada", "correct horse")
        .await
        .assert_status_ok();
    let hash: String = sqlx::query_scalar("SELECT password_hash FROM accounts")
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_ne!(hash, weak);
    assert!(!common::crypto::password_needs_rehash(&hash));
}

// ---------------------------------------------------------------------------
// Settings, watches, timings
// ---------------------------------------------------------------------------

#[tokio::test]
async fn test_settings_are_saved_cleaned_and_shown_at_sign_in() {
    let state = get_state().await;
    let phone = account(&state, "ada").await;
    let resp = phone
        .post("/api/settings")
        .json(&json!({ "settings": {
            "bph": 21600, "average": 30, "span": 5, "correction": 3.5,
            "sensitivity": "high", "target": "cosc", "junk": 1,
        } }))
        .await;
    resp.assert_status_ok();
    let saved = json!({
        "bph": 21600, "average": 30, "span": 60, "correction": 3.5,
        "sensitivity": "high", "target": "cosc",
    });
    assert_eq!(resp.json::<Value>()["settings"], saved);
    let laptop = client(&state);
    let signed: Value = login(&laptop, "ada", "correct horse").await.json();
    assert_eq!(signed["settings"], saved);
    assert_eq!(me(&laptop).await["settings"], saved);
    phone
        .post("/api/settings")
        .json(&json!({ "nope": {} }))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
}

async fn add_watch(server: &TestServer, name: &str) -> axum_test::TestResponse {
    server
        .post("/api/watches")
        .json(&json!({ "name": name }))
        .await
}

fn positions() -> Value {
    json!([
        { "pos": "DU", "rate": 4.2, "beatError": 0.3, "bph": 28800 },
        { "pos": "CD", "rate": -1.5, "beatError": 0.5, "bph": 28800 },
    ])
}

#[tokio::test]
async fn test_watches_are_named_once_per_account() {
    let state = get_state().await;
    let ada = account(&state, "ada").await;
    let bob = account(&state, "bob").await;
    let seiko: Value = add_watch(&ada, "  Seiko 5 ").await.json();
    assert_eq!(seiko["name"], "Seiko 5");
    add_watch(&ada, "omega").await.assert_status_ok();
    let resp = add_watch(&ada, "SEIKO 5").await;
    resp.assert_status(StatusCode::CONFLICT);
    assert_eq!(resp.json::<Value>()["code"], "taken");
    add_watch(&ada, "")
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    // another account can use the same name
    add_watch(&bob, "seiko 5").await.assert_status_ok();
    let list: Value = ada.get("/api/watches").await.json();
    let names: Vec<_> = list["watches"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["name"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(names, ["omega", "Seiko 5"]);
    assert_eq!(list["watches"][1]["timings"], 0);
    assert_eq!(list["watches"][1]["last"], Value::Null);

    let id = seiko["id"].as_i64().unwrap();
    let renamed: Value = ada
        .post(&format!("/api/watches/{id}"))
        .json(&json!({ "name": "SKX007" }))
        .await
        .json();
    assert_eq!(renamed["name"], "SKX007");
    ada.post(&format!("/api/watches/{id}"))
        .json(&json!({ "name": "Omega" }))
        .await
        .assert_status(StatusCode::CONFLICT);
    // another account's watch is not found
    bob.post(&format!("/api/watches/{id}"))
        .json(&json!({ "name": "mine" }))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    bob.post(&format!("/api/watches/{id}/delete"))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    bob.get(&format!("/api/watches/{id}/timings"))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    ada.post("/api/watches/999999/delete")
        .await
        .assert_status(StatusCode::NOT_FOUND);
    ada.post(&format!("/api/watches/{id}/delete"))
        .await
        .assert_status_ok();
    assert_eq!(
        ada.get("/api/watches").await.json::<Value>()["watches"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn test_an_account_holds_a_bounded_number_of_watches() {
    let state = get_state().await;
    let ada = account(&state, "ada").await;
    sqlx::query(
        "INSERT INTO watches (account_id, name)
         SELECT a.id, 'w' || n FROM accounts a, generate_series(1, $1) n",
    )
    .bind(tick::data::MAX_WATCHES as i32)
    .execute(&state.db)
    .await
    .unwrap();
    let resp = add_watch(&ada, "one more").await;
    resp.assert_status(StatusCode::CONFLICT);
    assert_eq!(resp.json::<Value>()["code"], "full");
}

#[tokio::test]
async fn test_timings_are_saved_under_a_watch() {
    let state = get_state().await;
    let ada = account(&state, "ada").await;
    let bob = account(&state, "bob").await;
    let watch: Value = add_watch(&ada, "seiko").await.json();
    let id = watch["id"].as_i64().unwrap();
    let url = format!("/api/watches/{id}/timings");
    let first: Value = ada
        .post(&url)
        .json(&json!({ "positions": positions(), "note": " fresh service " }))
        .await
        .json();
    assert_eq!(first["note"], "fresh service");
    assert_eq!(first["positions"], positions());
    let second: Value = ada
        .post(&url)
        .json(&json!({ "positions": [{ "pos": "CU", "rate": 1, "beatError": 0.1, "bph": 28800 }] }))
        .await
        .json();
    assert_eq!(second["note"], "");
    for bad in [
        json!({ "positions": [] }),
        json!({ "positions": positions(), "note": "x".repeat(201) }),
        json!({ "positions": [{ "pos": "DU", "rate": 1, "beatError": 0.1, "bph": 1 }] }),
    ] {
        ada.post(&url)
            .json(&bad)
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    }
    bob.post(&url)
        .json(&json!({ "positions": positions() }))
        .await
        .assert_status(StatusCode::NOT_FOUND);

    let list: Value = ada.get(&url).await.json();
    let ids: Vec<_> = list["timings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["id"].clone())
        .collect();
    assert_eq!(ids, [second["id"].clone(), first["id"].clone()]);
    let watches: Value = ada.get("/api/watches").await.json();
    assert_eq!(watches["watches"][0]["timings"], 2);
    assert_eq!(watches["watches"][0]["last"]["id"], second["id"]);
    let info: Value = ada.get("/api/account").await.json();
    assert_eq!(info["watches"], 1);
    assert_eq!(info["timings"], 2);

    let first_id = first["id"].as_i64().unwrap();
    bob.post(&format!("/api/timings/{first_id}/delete"))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    ada.post(&format!("/api/timings/{first_id}/delete"))
        .await
        .assert_status_ok();
    ada.post(&format!("/api/timings/{first_id}/delete"))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    // a watch's timings go with it
    ada.post(&format!("/api/watches/{id}/delete"))
        .await
        .assert_status_ok();
    assert_eq!(count(&state, "timings").await, 0);

    // a watch holds a bounded number of timings
    let watch: Value = add_watch(&ada, "omega").await.json();
    let id = watch["id"].as_i64().unwrap();
    sqlx::query(
        "INSERT INTO timings (watch_id, positions) SELECT $1, '[]' FROM generate_series(1, $2)",
    )
    .bind(id)
    .bind(tick::data::MAX_TIMINGS as i32)
    .execute(&state.db)
    .await
    .unwrap();
    let resp = ada
        .post(&format!("/api/watches/{id}/timings"))
        .json(&json!({ "positions": positions() }))
        .await;
    resp.assert_status(StatusCode::CONFLICT);
    assert_eq!(resp.json::<Value>()["code"], "full");
}

// ---------------------------------------------------------------------------
// Recordings
// ---------------------------------------------------------------------------

#[tokio::test]
async fn test_recording_uploads_need_the_allowance_and_a_wav() {
    let state = get_state().await;
    let ada = account(&state, "ada").await;
    let resp = upload(&client(&state), "", "audio/wav", wav(48_000, 0.1)).await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    let resp = upload(&ada, "", "text/plain", wav(48_000, 0.1)).await;
    resp.assert_status(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    let resp = upload(&ada, "", "audio/wav", wav(48_000, 0.1)).await;
    resp.assert_status(StatusCode::FORBIDDEN);
    assert_eq!(resp.json::<Value>()["code"], "not_allowed");
    // refused before the body is read, however large
    let resp = upload(
        &ada,
        "",
        "audio/wav",
        vec![0; tick::recordings::MAX_BYTES * 2],
    )
    .await;
    resp.assert_status(StatusCode::FORBIDDEN);
    let list: Value = ada.get("/api/recordings").await.json();
    assert_eq!(list, json!({ "allowed": false, "recordings": [] }));

    allow_recordings(&state, "ada").await;
    assert_eq!(me(&ada).await["recordings"], true);
    let resp = upload(&ada, "", "audio/wav", b"not a wav".to_vec()).await;
    resp.assert_status(StatusCode::BAD_REQUEST);
    assert_eq!(resp.json::<Value>()["code"], "invalid");
    // over a minute
    let resp = upload(&ada, "", "audio/wav", wav(8_000, 61.0)).await;
    resp.assert_status(StatusCode::BAD_REQUEST);
    // over the size limit, by a byte and by a lot
    let mut big = wav(48_000, 0.1);
    big.resize(tick::recordings::MAX_BYTES + 1, 0);
    let resp = upload(&ada, "", "audio/wav", big).await;
    resp.assert_status(StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(resp.json::<Value>()["code"], "too_large");
    let resp = upload(
        &ada,
        "",
        "audio/wav",
        vec![0; tick::recordings::MAX_BYTES + 100],
    )
    .await;
    resp.assert_status(StatusCode::PAYLOAD_TOO_LARGE);
    // another account's watch
    let bob = account(&state, "bob").await;
    let theirs: Value = add_watch(&bob, "theirs").await.json();
    let resp = upload(
        &ada,
        &format!("?watch={}", theirs["id"]),
        "audio/wav",
        wav(48_000, 0.1),
    )
    .await;
    resp.assert_status(StatusCode::NOT_FOUND);
    // a full account
    sqlx::query(
        "INSERT INTO recordings (account_id, name, s3_key, bytes, sample_rate, secs)
         SELECT a.id, 'r', 'k' || n, 1, 48000, 1 FROM accounts a, generate_series(1, $1) n
         WHERE a.username = 'ada'",
    )
    .bind(tick::recordings::MAX_RECORDINGS as i32)
    .execute(&state.db)
    .await
    .unwrap();
    let resp = upload(&ada, "", "audio/wav", wav(48_000, 0.1)).await;
    resp.assert_status(StatusCode::CONFLICT);
    assert_eq!(resp.json::<Value>()["code"], "full");
    sqlx::query("DELETE FROM recordings")
        .execute(&state.db)
        .await
        .unwrap();
    // unknown recordings are not found, without touching storage
    ada.get("/api/recordings/999999")
        .await
        .assert_status(StatusCode::NOT_FOUND);
    ada.post("/api/recordings/999999/delete")
        .await
        .assert_status(StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_recordings_round_trip_through_storage() {
    if skip_if_no_s3() {
        return;
    }
    let state = get_state().await;
    let ada = account(&state, "ada").await;
    let bob = account(&state, "bob").await;
    allow_recordings(&state, "ada").await;
    let watch: Value = add_watch(&ada, "seiko").await.json();
    let audio = wav(48_000, 1.5);
    let resp = upload(
        &ada,
        &format!("?name=tick-20261013-28800.wav&watch={}", watch["id"]),
        "audio/wav",
        audio.clone(),
    )
    .await;
    resp.assert_status_ok();
    let rec: Value = resp.json();
    assert_eq!(rec["name"], "tick-20261013-28800.wav");
    assert_eq!(rec["bytes"], audio.len());
    assert_eq!(rec["secs"], 1.5);
    assert_eq!(rec["sample_rate"], 48_000);
    assert_eq!(rec["watch"], watch["id"]);
    let list: Value = ada.get("/api/recordings").await.json();
    assert_eq!(list["allowed"], true);
    assert_eq!(list["recordings"][0]["id"], rec["id"]);
    let id = rec["id"].as_i64().unwrap();

    let resp = ada.get(&format!("/api/recordings/{id}")).await;
    resp.assert_status_ok();
    assert_eq!(resp.header(header::CONTENT_TYPE), "audio/wav");
    assert_eq!(
        resp.header(header::CONTENT_DISPOSITION),
        "attachment; filename=\"tick-20261013-28800.wav\""
    );
    assert_eq!(resp.as_bytes().to_vec(), audio);
    bob.get(&format!("/api/recordings/{id}"))
        .await
        .assert_status(StatusCode::NOT_FOUND);

    // revoked, what was uploaded stays reachable
    sqlx::query("UPDATE accounts SET recordings = false")
        .execute(&state.db)
        .await
        .unwrap();
    ada.get(&format!("/api/recordings/{id}"))
        .await
        .assert_status_ok();
    // a deleted watch leaves its recordings
    ada.post(&format!("/api/watches/{}/delete", watch["id"]))
        .await
        .assert_status_ok();
    let list: Value = ada.get("/api/recordings").await.json();
    assert_eq!(list["recordings"][0]["watch"], Value::Null);

    let key: String = sqlx::query_scalar("SELECT s3_key FROM recordings")
        .fetch_one(&state.db)
        .await
        .unwrap();
    bob.post(&format!("/api/recordings/{id}/delete"))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    ada.post(&format!("/api/recordings/{id}/delete"))
        .await
        .assert_status_ok();
    assert_eq!(count(&state, "recordings").await, 0);
    let gone = state
        .s3
        .get_object()
        .bucket(&state.config.s3_bucket)
        .key(&key)
        .send()
        .await;
    assert!(gone.is_err(), "the audio is deleted with its recording");
}

#[tokio::test]
async fn test_deleting_an_account_takes_everything_with_it() {
    let state = get_state().await;
    let ada = account(&state, "ada").await;
    let laptop = client(&state);
    login(&laptop, "ada", "correct horse")
        .await
        .assert_status_ok();
    ada.post("/api/settings")
        .json(&json!({ "settings": { "bph": 28800 } }))
        .await
        .assert_status_ok();
    let watch: Value = add_watch(&ada, "seiko").await.json();
    ada.post(&format!("/api/watches/{}/timings", watch["id"]))
        .json(&json!({ "positions": positions() }))
        .await
        .assert_status_ok();
    let with_s3 = !skip_if_no_s3();
    let mut key = None;
    if with_s3 {
        allow_recordings(&state, "ada").await;
        upload(&ada, "", "audio/wav", wav(48_000, 0.2))
            .await
            .assert_status_ok();
        key = Some(
            sqlx::query_scalar::<_, String>("SELECT s3_key FROM recordings")
                .fetch_one(&state.db)
                .await
                .unwrap(),
        );
    }
    client(&state)
        .post("/api/account/delete")
        .json(&json!({ "password": "correct horse" }))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    let resp = ada
        .post("/api/account/delete")
        .json(&json!({ "password": "wrong horse" }))
        .await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(resp.json::<Value>()["message"], "wrong password");
    let resp = ada
        .post("/api/account/delete")
        .json(&json!({ "password": "correct horse" }))
        .await;
    resp.assert_status_ok();
    assert_eq!(resp.cookie("tick_session").value(), "");
    for table in [
        "accounts",
        "sessions",
        "watches",
        "timings",
        "recordings",
        "login_locks",
    ] {
        assert_eq!(count(&state, table).await, 0, "{table}");
    }
    assert_eq!(me(&laptop).await["username"], Value::Null);
    if let Some(key) = key {
        let gone = state
            .s3
            .get_object()
            .bucket(&state.config.s3_bucket)
            .key(&key)
            .send()
            .await;
        assert!(gone.is_err(), "the account's audio is deleted with it");
    }
    signup(&client(&state), "ada", "correct horse")
        .await
        .assert_status_ok();
}

// ---------------------------------------------------------------------------
// bin/tick-recordings.sh (TACCT-23)
// ---------------------------------------------------------------------------

/// Run the script against the test database, as bin/test-db.sh points the
/// TICK_DB_* variables at it.
fn script(args: &[&str]) -> std::process::Output {
    std::process::Command::new("bash")
        .arg("bin/tick-recordings.sh")
        .args(args)
        .output()
        .expect("run bin/tick-recordings.sh")
}

#[tokio::test]
async fn test_the_recordings_script_allows_and_revokes() {
    let state = get_state().await;
    if std::process::Command::new("psql")
        .arg("--version")
        .output()
        .is_err()
        || std::env::var("TICK_DB_PASS").is_err()
    {
        eprintln!("Skipping test: psql or TICK_DB_PASS missing");
        return;
    }
    let ada = account(&state, "ada").await;
    let out = script(&["allow", " ADA "]);
    assert!(out.status.success(), "{out:?}");
    assert_eq!(
        String::from_utf8_lossy(&out.stdout).trim(),
        "recording uploads allowed for ada"
    );
    assert_eq!(me(&ada).await["recordings"], true);
    let out = script(&["list"]);
    assert!(out.status.success(), "{out:?}");
    assert!(String::from_utf8_lossy(&out.stdout).contains("ada"));
    // a name that tries to break out of its quotes is just a name
    let out = script(&["allow", "x'; UPDATE accounts SET recordings = true; --"]);
    assert_eq!(out.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&out.stderr).contains("no tick account"));
    let out = script(&["revoke", "ada"]);
    assert!(out.status.success(), "{out:?}");
    assert_eq!(me(&ada).await["recordings"], false);
    let out = script(&["allow"]);
    assert_eq!(out.status.code(), Some(2));
    let out = script(&["delete", "ada"]);
    assert_eq!(out.status.code(), Some(2));
}
