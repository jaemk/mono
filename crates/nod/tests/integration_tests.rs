use axum::http::StatusCode;
use axum_test::{TestResponse, TestServer};
use nod::{service, Config, State};
use serde_json::{json, Value};

fn set_workspace_root() {
    let workspace_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap();
    std::env::set_current_dir(workspace_root).ok();
}

fn config() -> Config {
    let config = Config::load();
    Config {
        enabled: true,
        signup_open: true,
        real_hostname: "https://nod.test".to_string(),
        own_origin: String::new(),
        sweep: false,
        database_url: common::test_utils::own_database(&config.database_url),
        ..config
    }
}

async fn get_state_with(config: Config) -> State {
    set_workspace_root();
    let state = service::init(config)
        .await
        .expect("failed to initialize nod state");
    service::start(&state);
    nod::test_utils::clean_nod_db(&state.db).await;
    state
}

async fn get_state() -> State {
    get_state_with(config()).await
}

/// A fresh cookie-holding browser over the shared state.
fn client(state: &State) -> TestServer {
    let router = service::router(state.clone()).with_state(state.clone());
    TestServer::builder().save_cookies().build(router)
}

async fn post(server: &TestServer, path: &str, body: Value) -> TestResponse {
    server.post(path).json(&body).await
}

fn new_household(username: &str, name: &str) -> Value {
    json!({ "username": username, "password": "password1", "name": name,
            "tz": "America/New_York" })
}

/// Create a household, returning its first member's recovery code.
async fn create_household(server: &TestServer, username: &str, name: &str) -> String {
    let resp = post(server, "/api/household", new_household(username, name)).await;
    resp.assert_status_ok();
    resp.assert_header("cache-control", "no-store");
    resp.json::<Value>()["recovery_code"]
        .as_str()
        .unwrap()
        .to_string()
}

fn token_of(url: &str) -> String {
    url.rsplit('/').next().unwrap().to_string()
}

/// Let `address` sign up with the code `0000-0000`, without the email for it.
async fn may_sign_up(state: &State, address: &str) {
    sqlx::query(
        "INSERT INTO signup_codes (address_hash, code_hash, expires)
         VALUES ($1, $2, now() + make_interval(mins => 5))",
    )
    .bind(common::auth::token_hash(address))
    .bind(common::auth::recovery_hash("0000-0000"))
    .execute(&state.db)
    .await
    .unwrap();
}

/// James creates a household and Alex joins it. Where email is on, they have
/// no address, as accounts from before it was needed to sign up.
async fn household(state: &State) -> (TestServer, TestServer) {
    let james = client(state);
    let mut start = new_household("james", "James");
    let mut join = json!({ "username": "alex", "password": "password2", "name": "Alex" });
    if state.mailer.is_some() {
        for (body, address) in [(&mut start, "j@sign.up"), (&mut join, "a@sign.up")] {
            may_sign_up(state, address).await;
            body["email"] = json!(address);
            body["code"] = json!("0000-0000");
        }
    }
    post(&james, "/api/household", start)
        .await
        .assert_status_ok();
    let url = post(&james, "/api/invite", json!({})).await.json::<Value>()["url"]
        .as_str()
        .unwrap()
        .to_string();
    let alex = client(state);
    join["token"] = json!(token_of(&url));
    post(&alex, "/api/join", join).await.assert_status_ok();
    run_sql(state, "UPDATE members SET email = NULL").await;
    let joined = notes(&james).await;
    assert_eq!(joined.len(), 1);
    assert_eq!(joined[0]["title"], "Alex joined nod");
    assert_eq!(joined[0]["url"], "/nod/settings");
    (james, alex)
}

fn draft(title: &str, cents: i64) -> Value {
    json!({ "title": title, "price_cents": cents, "category": "tech",
            "why": "the old one broke", "use": "daily", "checked": "no" })
}

async fn ask(server: &TestServer, title: &str, cents: i64) -> Value {
    let resp = post(server, "/api/requests", draft(title, cents)).await;
    resp.assert_status_ok();
    resp.json()
}

fn id(v: &Value) -> i64 {
    v["id"].as_i64().unwrap()
}

async fn act(server: &TestServer, req: i64, what: &str, body: Value) -> TestResponse {
    post(server, &format!("/api/requests/{req}/{what}"), body).await
}

async fn decide(server: &TestServer, req: i64, body: Value) -> TestResponse {
    act(server, req, "decide", body).await
}

async fn home(server: &TestServer) -> Value {
    let resp = server.get("/api/home").await;
    resp.assert_status_ok();
    resp.json()
}

async fn notes(server: &TestServer) -> Vec<Value> {
    let resp = server.get("/api/notifications").await;
    resp.assert_status_ok();
    resp.json::<Value>()["notifications"]
        .as_array()
        .unwrap()
        .clone()
}

/// Sweep, saying what was due as if it is `now`.
async fn sweep_at(state: &State, now: &str) -> nod::sweep::Swept {
    nod::sweep::run(&state.db, now.parse().unwrap())
        .await
        .unwrap()
}

/// Sweep by day, whatever hour the tests run at: noon in New York.
async fn sweep(state: &State) -> nod::sweep::Swept {
    sweep_at(state, "2030-01-15T17:00:00Z").await
}

async fn exec(state: &State, sql: &str, req: i64) {
    sqlx::query(sqlx::AssertSqlSafe(sql.to_string()))
        .bind(req)
        .execute(&state.db)
        .await
        .unwrap();
}

fn code(resp: &TestResponse) -> String {
    resp.json::<Value>()["code"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn test_pages_are_served_uncached_and_unindexed() {
    let state = get_state().await;
    let server = client(&state);
    for page in [
        "/",
        "/about",
        "/sign-in",
        "/start",
        "/recover",
        "/ask",
        "/goal",
        "/no-buy",
        "/wants",
        "/more",
        "/settings",
        "/agents",
        "/connect",
        "/r/12",
        "/join/abc",
        "/reset/abc",
    ] {
        let resp = server.get(page).await;
        resp.assert_status_ok();
        resp.assert_header("x-robots-tag", "noindex");
        resp.assert_header("cache-control", "private, no-store");
        // no script but nod's own, in nobody's frame, and an invite's address
        // goes nowhere else
        resp.assert_header("x-content-type-options", "nosniff");
        resp.assert_header("referrer-policy", "same-origin");
        let policy = resp.header("content-security-policy");
        let policy: Vec<&str> = policy.to_str().unwrap().split("; ").collect();
        for part in [
            "default-src 'none'",
            "script-src 'self'",
            "style-src 'self'",
            "font-src 'self'",
            "base-uri 'none'",
            "frame-ancestors 'none'",
        ] {
            assert!(policy.contains(&part), "{page}: {part}");
        }
        // which is a promise for the whole host, and this one is shared
        assert!(resp.maybe_header("strict-transport-security").is_none());
    }
    let resp = server.get("/api/me").await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    resp.assert_header("cache-control", "private, no-store");
    resp.assert_header("x-content-type-options", "nosniff");
    server
        .get("/api/home")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_another_site_cant_have_a_browser_ask_the_api() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let hat = id(&ask(&james, "hat", 2_000).await);
    let from = async |site: &str, path: &str| {
        let ask = alex.get(path).add_header("sec-fetch-site", site);
        ask.await
    };
    // it would mark what came as seen
    let resp = from("cross-site", "/api/notifications").await;
    resp.assert_status(StatusCode::FORBIDDEN);
    assert_eq!(code(&resp), "forbidden");
    from("cross-site", &format!("/r/{hat}"))
        .await
        .assert_status_ok();
    for own in ["same-origin", "none"] {
        from(own, "/api/me").await.assert_status_ok();
    }
    assert_eq!(
        titles(&json!(notes(&alex).await)),
        ["James asked for hat"],
        "still new"
    );

    // an app may ask from a page of its own
    for path in ["/mcp", "/oauth/register", "/oauth/token", "/oauth/revoke"] {
        let ask = client(&state).post(path);
        let resp = ask
            .add_header("sec-fetch-site", "cross-site")
            .json(&json!({}))
            .await;
        assert_ne!(resp.status_code(), StatusCode::FORBIDDEN, "{path}");
    }
}

#[tokio::test]
async fn test_only_so_much_is_read_of_a_request() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let hat = id(&ask(&james, "hat", 2_000).await);
    let long = json!({ "text": "a".repeat(140_000) });
    act(&alex, hat, "comment", long.clone())
        .await
        .assert_status(StatusCode::PAYLOAD_TOO_LARGE);
    let agent = Agent::of(&state, "Claude", &alex).await;
    let resp = agent.app.rpc(&agent.access, "ping", long).await;
    resp.assert_status(StatusCode::PAYLOAD_TOO_LARGE);
    // as many to-dos as fit are refused for how many there are
    let many: Vec<String> = (0..7_000).map(|n| n.to_string()).collect();
    let resp = decide(&alex, hat, json!({ "decision": "todo", "todos": many })).await;
    resp.assert_status(StatusCode::BAD_REQUEST);
    assert_eq!(
        resp.json::<Value>()["message"],
        "say 1 to 10 things to do first"
    );
}

#[tokio::test]
async fn test_anyone_creates_a_household_while_that_is_open() {
    let state = get_state_with(Config {
        signup_open: false,
        ..config()
    })
    .await;
    let resp = post(
        &client(&state),
        "/api/household",
        new_household("james", "James"),
    )
    .await;
    resp.assert_status(StatusCode::FORBIDDEN);
    assert_eq!(
        resp.json::<Value>()["message"],
        "nod isn't taking new households right now"
    );

    let state = get_state().await;
    let server = client(&state);
    let mut body = new_household("james", "James");
    body["tz"] = json!("Mars/Base");
    post(&server, "/api/household", body.clone())
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    body["tz"] = json!("America/New_York");
    post(&server, "/api/household", body.clone())
        .await
        .assert_status_ok();
    let me: Value = server.get("/api/me").await.json();
    assert_eq!(me["member"]["name"], "James");
    assert_eq!(me["partner"], Value::Null);
    assert_eq!(me["tz"], "America/New_York");

    // a taken username
    let other = client(&state);
    let resp = post(&other, "/api/household", body).await;
    resp.assert_status(StatusCode::CONFLICT);
    assert_eq!(code(&resp), "taken");
}

#[tokio::test]
async fn test_new_households_are_limited() {
    let state = get_state().await;
    let create = async |addr: &str, username: &str| {
        client(&state)
            .post("/api/household")
            .add_header("fly-client-ip", addr)
            .json(&new_household(username, "Sam"))
            .await
    };
    let burst = nod::accounts::SIGNUP_BURST as usize;
    for i in 0..burst {
        create("1.2.3.4", &format!("sam{i}"))
            .await
            .assert_status_ok();
        // a name that is taken, or that can't be one, doesn't count
        create("1.2.3.4", "sam0")
            .await
            .assert_status(StatusCode::CONFLICT);
        create("1.2.3.4", "no")
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    }
    let resp = create("1.2.3.4", "sam-more").await;
    resp.assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(code(&resp), "slow_down");
    // somewhere else is another matter, until there are too many in a day
    create("5.6.7.8", "ada").await.assert_status_ok();
    exec(
        &state,
        "INSERT INTO households (tz) SELECT 'UTC' FROM generate_series(1, $1)",
        nod::accounts::MAX_NEW_HOUSEHOLDS - burst as i64 - 1,
    )
    .await;
    let resp = create("5.6.7.8", "bea").await;
    resp.assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        resp.json::<Value>()["message"],
        "a lot of people are starting with nod today, try again tomorrow"
    );
    exec(
        &state,
        "UPDATE households SET created = now() - make_interval(hours => $1::int)",
        25,
    )
    .await;
    create("5.6.7.8", "bea").await.assert_status_ok();
}

#[tokio::test]
async fn test_a_household_nobody_joins_or_uses_is_deleted() {
    let state = get_state().await;
    let (james, _alex) = household(&state).await;
    for name in ["gone", "using", "inviting", "newer"] {
        let server = client(&state);
        create_household(&server, name, name).await;
        if name == "inviting" {
            post(&server, "/api/invite", json!({}))
                .await
                .assert_status_ok();
        }
    }
    let left = async || {
        nod::sweep::cleanup(&state.db).await.unwrap();
        let names: Vec<String> =
            sqlx::query_scalar("SELECT username FROM members ORDER BY username")
                .fetch_all(&state.db)
                .await
                .unwrap();
        names
    };
    let all = ["alex", "gone", "inviting", "james", "newer", "using"];
    assert_eq!(left().await, all);
    // a month on, one of them has been used, and one has only just begun
    let month = i64::from(nod::accounts::UNJOINED_DAYS) + 1;
    for sql in [
        "UPDATE households SET created = created - make_interval(days => $1::int)
         WHERE id NOT IN (SELECT household_id FROM members WHERE username = 'newer')",
        "UPDATE members SET last_seen = last_seen - make_interval(days => $1::int)",
        "UPDATE sessions SET last_used = last_used - make_interval(days => $1::int)
         WHERE member_id NOT IN (SELECT id FROM members WHERE username = 'using')",
    ] {
        exec(&state, sql, month).await;
    }
    assert_eq!(
        left().await,
        ["alex", "inviting", "james", "newer", "using"]
    );
    // two of them stay however long they're away
    james.get("/api/me").await.assert_status_ok();
    // and the name is free again
    create_household(&client(&state), "gone", "Gone").await;
}

#[tokio::test]
async fn test_a_recovery_code_sets_a_new_password_once() {
    let state = get_state().await;
    let sam = client(&state);
    let first = create_household(&sam, "sam", "Sam").await;
    let recover = async |username: &str, given: &str, password: &str| {
        let server = client(&state);
        let body = json!({ "username": username, "code": given, "password": password });
        let resp = post(&server, "/api/recover", body).await;
        (server, resp)
    };
    // a wrong name and a wrong code look alike
    let (_, unknown) = recover("nobody", &first, "password2").await;
    let (_, wrong) = recover("sam", "00000-00000-00000-00000-00000", "password2").await;
    for resp in [&unknown, &wrong] {
        resp.assert_status(StatusCode::UNAUTHORIZED);
        assert_eq!(code(resp), "wrong_login");
    }
    assert_eq!(unknown.json::<Value>(), wrong.json::<Value>());
    let (_, short) = recover("sam", &first, "short").await;
    short.assert_status(StatusCode::BAD_REQUEST);

    // typed as people do
    let typed = first.to_uppercase().replace('-', " ");
    let (phone, resp) = recover(" Sam ", &typed, "password2").await;
    resp.assert_status_ok();
    resp.assert_header("cache-control", "no-store");
    let second = resp.json::<Value>()["recovery_code"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ne!(second, first);
    phone.get("/api/me").await.assert_status_ok();
    sam.get("/api/me")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    let login = json!({ "username": "sam", "password": "password2" });
    post(&client(&state), "/api/login", login)
        .await
        .assert_status_ok();
    let (_, used) = recover("sam", &first, "password3").await;
    used.assert_status(StatusCode::UNAUTHORIZED);

    // a new password replaces the code of whoever has one
    let change = json!({ "current": "password2", "new": "password3" });
    let resp = post(&phone, "/api/account/password", change).await;
    resp.assert_status_ok();
    resp.assert_header("cache-control", "no-store");
    let third = resp.json::<Value>()["recovery_code"]
        .as_str()
        .unwrap()
        .to_string();
    let (_, old) = recover("sam", &second, "password4").await;
    old.assert_status(StatusCode::UNAUTHORIZED);
    let (_, resp) = recover("sam", &third, "password4").await;
    resp.assert_status_ok();
}

#[tokio::test]
async fn test_a_member_makes_a_recovery_code_with_their_password() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let has = async |server: &TestServer| {
        server.get("/api/account").await.json::<Value>()["recovery"].clone()
    };
    // the one who joined has a partner to ask, and none until they make one
    assert_eq!(has(&james).await, true);
    assert_eq!(has(&alex).await, false);
    let resp = post(
        &alex,
        "/api/account/password",
        json!({ "current": "password2", "new": "password3" }),
    )
    .await;
    resp.assert_status_ok();
    assert_eq!(resp.json::<Value>(), json!({ "ok": true }));

    let make = async |server: &TestServer, password: &str| {
        let body = json!({ "password": password });
        post(server, "/api/account/recovery", body).await
    };
    make(&client(&state), "password3")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    let resp = make(&alex, "password2").await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(code(&resp), "wrong_password");
    assert_eq!(has(&alex).await, false);
    let resp = make(&alex, "password3").await;
    resp.assert_status_ok();
    resp.assert_header("cache-control", "no-store");
    let made = resp.json::<Value>()["recovery_code"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(has(&alex).await, true);

    // only its hash is kept
    let stored: String =
        sqlx::query_scalar("SELECT recovery_hash FROM members WHERE username = 'alex'")
            .fetch_one(&state.db)
            .await
            .unwrap();
    assert_eq!(stored, common::auth::recovery_hash(&made));

    // a partner's reset link replaces it too
    let url = post(&james, "/api/reset", json!({})).await.json::<Value>()["url"]
        .as_str()
        .unwrap()
        .to_string();
    let browser = client(&state);
    let resp = post(
        &browser,
        "/api/reset/use",
        json!({ "token": token_of(&url), "password": "password4" }),
    )
    .await;
    resp.assert_status_ok();
    let given = resp.json::<Value>()["recovery_code"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ne!(given, made);
    let recover = json!({ "username": "alex", "code": made, "password": "password5" });
    post(&client(&state), "/api/recover", recover)
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
}

/// A stand-in for Resend, with what it was asked to send.
#[derive(Clone)]
struct MailService {
    origin: String,
    sent: std::sync::Arc<std::sync::Mutex<Vec<(axum::http::HeaderMap, Value)>>>,
    status: std::sync::Arc<std::sync::atomic::AtomicU16>,
}

impl MailService {
    async fn start() -> Self {
        use axum::{http::HeaderMap, routing::post, Json};
        let service = MailService {
            origin: String::new(),
            sent: Default::default(),
            status: std::sync::Arc::new(std::sync::atomic::AtomicU16::new(200)),
        };
        let s = service.clone();
        let app = axum::Router::new().route(
            "/emails",
            post(move |headers: HeaderMap, Json(body): Json<Value>| {
                let s = s.clone();
                async move {
                    s.sent.lock().unwrap().push((headers, body));
                    StatusCode::from_u16(s.status.load(std::sync::atomic::Ordering::SeqCst))
                        .unwrap()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        MailService {
            origin: format!("http://{addr}"),
            ..service
        }
    }

    /// Nod sending its email here.
    async fn nod(&self) -> State {
        get_state_with(Config {
            resend_api_key: "re_test".to_string(),
            email_from: "nod <nod@mail.test>".to_string(),
            resend_url: self.origin.clone(),
            ..config()
        })
        .await
    }

    fn answer(&self, status: u16) {
        self.status
            .store(status, std::sync::atomic::Ordering::SeqCst);
    }

    fn sent(&self) -> Vec<Value> {
        let sent = self.sent.lock().unwrap();
        sent.iter().map(|(_, body)| body.clone()).collect()
    }

    /// The `n`th email, once it is there, and no more after it.
    async fn nth(&self, n: usize) -> Value {
        for _ in 0..100 {
            if self.sent().len() >= n {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        let sent = self.sent();
        assert_eq!(sent.len(), n, "{sent:?}");
        sent[n - 1].clone()
    }

    /// That there are still only `n` a while later.
    async fn still(&self, n: usize) {
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        let sent = self.sent();
        assert_eq!(sent.len(), n, "{sent:?}");
    }
}

/// The code in an email.
fn code_in(email: &Value) -> String {
    let first = email["text"].as_str().unwrap().lines().next().unwrap();
    first.strip_prefix("Your code is ").unwrap().to_string()
}

async fn ask_email(server: &TestServer, address: &str, password: &str) -> TestResponse {
    let body = json!({ "address": address, "password": password });
    post(server, "/api/account/email", body).await
}

async fn confirm_email(server: &TestServer, code: &str) -> TestResponse {
    post(
        server,
        "/api/account/email/confirm",
        json!({ "code": code }),
    )
    .await
}

/// Give a member an address without the emails for it.
async fn give_email(state: &State, username: &str, address: &str) {
    sqlx::query("UPDATE members SET email = $2 WHERE username = $1")
        .bind(username)
        .bind(address)
        .execute(&state.db)
        .await
        .unwrap();
}

async fn email_of(server: &TestServer) -> Value {
    server.get("/api/account").await.json::<Value>()["email"].clone()
}

async fn forgot(state: &State, who: &str) -> TestResponse {
    post(&client(state), "/api/recover/email", json!({ "who": who })).await
}

/// Set a password with an emailed code, on a browser of its own.
async fn recover_with(state: &State, who: &str, code: &str, password: &str) -> TestResponse {
    let body = json!({ "username": who, "code": code, "password": password });
    post(&client(state), "/api/recover", body).await
}

/// Let the minute between two codes to set a password go by.
async fn minute_later(state: &State) {
    run_sql(
        state,
        "UPDATE emails_sent SET at = at - make_interval(secs => 61)",
    )
    .await;
}

#[tokio::test]
async fn test_email_is_off_without_a_key() {
    let state = get_state_with(Config {
        resend_api_key: String::new(),
        ..config()
    })
    .await;
    let (james, _alex) = household(&state).await;
    let ways = client(&state).get("/api/recover").await;
    ways.assert_status_ok();
    // there is no address to sign in with, so it takes a username
    let on = json!({ "email": false, "username": true });
    assert_eq!(ways.json::<Value>(), on);
    let resp = post(
        &client(&state),
        "/api/household",
        nameless("Sam", "s@mail.test"),
    )
    .await;
    resp.assert_status(StatusCode::BAD_REQUEST);
    assert_eq!(
        resp.json::<Value>()["message"],
        "username must be 3-24 characters"
    );
    assert_eq!(email_of(&james).await, Value::Null);
    let asked = ask_email(&james, "james@mail.test", "password1").await;
    for resp in [asked, forgot(&state, "james").await] {
        resp.assert_status(StatusCode::NOT_FOUND);
        assert_eq!(code(&resp), "email_off");
    }
    // one from before it was turned off can still be taken off
    give_email(&state, "james", "james@mail.test").await;
    assert_eq!(
        email_of(&james).await,
        json!({ "address": "james@mail.test", "pending": null, "on": false })
    );
    let body = json!({ "password": "password1" });
    post(&james, "/api/account/email/remove", body)
        .await
        .assert_status_ok();
    assert_eq!(email_of(&james).await, Value::Null);
}

#[tokio::test]
async fn test_an_address_is_theirs_once_its_code_is_typed_in() {
    let mail = MailService::start().await;
    let state = mail.nod().await;
    let (james, alex) = household(&state).await;
    let none = json!({ "address": null, "pending": null, "on": true });
    assert_eq!(email_of(&james).await, none);

    // it takes a session, the password, and an address
    ask_email(&client(&state), "james@mail.test", "password1")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    let resp = ask_email(&james, "james@mail.test", "password2").await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(code(&resp), "wrong_password");
    ask_email(&james, "james", "password1")
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    mail.still(0).await;

    ask_email(&james, " James@mail.test ", "password1")
        .await
        .assert_status_ok();
    let sent = mail.nth(1).await;
    assert_eq!(sent["from"], "nod <nod@mail.test>");
    assert_eq!(sent["to"], json!(["James@mail.test"]));
    assert!(!sent.to_string().contains("Alex"));
    {
        let hits = mail.sent.lock().unwrap();
        assert_eq!(hits[0].0["authorization"], "Bearer re_test");
        assert!(hits[0].0.contains_key("user-agent"));
    }
    assert_eq!(
        email_of(&james).await,
        json!({ "address": null, "pending": "James@mail.test", "on": true })
    );
    let given = code_in(&sent);
    let kept: String = sqlx::query_scalar("SELECT code_hash FROM email_codes")
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(kept, common::auth::recovery_hash(&given));

    // a wrong code, someone else with the right one, and then as people type
    for (server, typed) in [(&james, "0000-0000"), (&alex, given.as_str())] {
        let resp = confirm_email(server, typed).await;
        resp.assert_status(StatusCode::BAD_REQUEST);
        assert_eq!(
            resp.json::<Value>()["message"],
            "that code is wrong or has ended"
        );
    }
    let typed = given.to_uppercase().replace('-', " ");
    confirm_email(&james, &typed).await.assert_status_ok();
    let theirs = json!({ "address": "James@mail.test", "pending": null, "on": true });
    assert_eq!(email_of(&james).await, theirs);
    confirm_email(&james, &given)
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    let note = notes(&james).await.pop().unwrap();
    assert_eq!(note["title"], "Your nod account has a new email address");
    assert_eq!(note["url"], "/nod/account");

    // theirs alone to see, but in what they download
    assert_eq!(email_of(&alex).await, none);
    assert!(!home(&alex).await.to_string().contains("mail.test"));
    assert!(!everything(&alex).await.to_string().contains("mail.test"));
    assert_eq!(everything(&james).await["you"]["email"], "James@mail.test");

    // another in its place, which the first is told of
    ask_email(&james, "new@mail.test", "password1")
        .await
        .assert_status_ok();
    assert_eq!(email_of(&james).await["address"], "James@mail.test");
    let given = code_in(&mail.nth(2).await);
    confirm_email(&james, &given).await.assert_status_ok();
    let told = mail.nth(3).await;
    assert_eq!(told["to"], json!(["James@mail.test"]));
    assert_eq!(told["subject"], "Your address was taken off nod");
    let text = told["text"].as_str().unwrap();
    assert!(text.contains(&state.site.url("/account")), "{text}");
    assert!(text.contains("The username james still signs you in"));

    // and taking it off takes the password
    let remove = async |password: &str| {
        let body = json!({ "password": password });
        post(&james, "/api/account/email/remove", body).await
    };
    remove("password2")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(email_of(&james).await["address"], "new@mail.test");
    remove("password1").await.assert_status_ok();
    assert_eq!(email_of(&james).await, none);
    assert_eq!(mail.nth(4).await["to"], json!(["new@mail.test"]));
}

#[tokio::test]
async fn test_an_emailed_code_sets_a_new_password_once() {
    let mail = MailService::start().await;
    let state = mail.nod().await;
    let (james, alex) = household(&state).await;
    give_email(&state, "james", "James@mail.test").await;
    let ways = client(&state).get("/api/recover").await.json::<Value>();
    assert_eq!(ways, json!({ "email": true, "username": false }));

    // someone without an address, and nobody, look the same and get nothing
    let mut answers = Vec::new();
    for who in ["alex", "nobody", "nobody@mail.test"] {
        let resp = forgot(&state, who).await;
        resp.assert_status_ok();
        answers.push(resp.json::<Value>());
    }
    mail.still(0).await;
    let resp = forgot(&state, " James ").await;
    resp.assert_status_ok();
    answers.push(resp.json());
    assert_eq!(answers, vec![json!({ "ok": true, "minutes": 15 }); 4]);
    let sent = mail.nth(1).await;
    assert_eq!(sent["to"], json!(["James@mail.test"]));
    let text = sent["text"].as_str().unwrap();
    assert!(text.contains("for james at https://nod.test/nod/recover"));
    let first = code_in(&sent);

    // a wrong code and nobody look the same too
    let wrong = recover_with(&state, "james", "0000-0000", "password3").await;
    let nobody = recover_with(&state, "nobody", &first, "password3").await;
    for resp in [&wrong, &nobody] {
        resp.assert_status(StatusCode::UNAUTHORIZED);
        assert_eq!(code(resp), "wrong_login");
    }
    assert_eq!(wrong.json::<Value>(), nobody.json::<Value>());
    // a password that can't be one doesn't use it up
    recover_with(&state, "james", &first, "short")
        .await
        .assert_status(StatusCode::BAD_REQUEST);

    let resp = recover_with(&state, "james", &first, "password3").await;
    resp.assert_status_ok();
    resp.assert_header("cache-control", "no-store");
    assert!(resp.json::<Value>()["recovery_code"].is_string());
    james
        .get("/api/me")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    alex.get("/api/me").await.assert_status_ok();
    let told = mail.nth(2).await;
    assert_eq!(told["subject"], "Your nod password was changed");
    assert_eq!(told["to"], json!(["James@mail.test"]));
    recover_with(&state, "james", &first, "password4")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);

    // by the address, typed in any case, which two may share
    minute_later(&state).await;
    give_email(&state, "alex", "james@mail.test").await;
    let who = "JAMES@mail.test";
    forgot(&state, who).await.assert_status_ok();
    mail.nth(4).await;
    let both = mail.sent().split_off(2);
    let for_alex = both
        .iter()
        .find(|m| m["text"].as_str().unwrap().contains("for alex at"))
        .unwrap();
    recover_with(&state, who, &code_in(for_alex), "password5")
        .await
        .assert_status_ok();
    let login = json!({ "username": "alex", "password": "password5" });
    post(&client(&state), "/api/login", login)
        .await
        .assert_status_ok();
}

#[tokio::test]
async fn test_an_emailed_code_ends() {
    let mail = MailService::start().await;
    let state = mail.nod().await;
    let (james, _alex) = household(&state).await;
    give_email(&state, "james", "james@mail.test").await;
    let mut n = 0;
    let mut fresh = async || {
        minute_later(&state).await;
        forgot(&state, "james").await.assert_status_ok();
        n += 1;
        code_in(&mail.nth(n).await)
    };
    let refused = async |given: &str| {
        recover_with(&state, "james", given, "password9")
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
    };

    // after so many wrong guesses
    let guessed = fresh().await;
    for _ in 0..nod::email::MAX_TRIES {
        refused("0000-0000").await;
    }
    refused(&guessed).await;

    // when another replaces it
    let replaced = fresh().await;
    let late = fresh().await;
    refused(&replaced).await;

    // in time, and then it's cleaned up
    run_sql(&state, "UPDATE email_codes SET expires = now()").await;
    refused(&late).await;
    nod::sweep::cleanup(&state.db).await.unwrap();
    let left = "SELECT count(*) FROM email_codes WHERE member_id > $1";
    assert_eq!(count(&state, left, 0).await, 0);

    // with the password it would have replaced
    let old = fresh().await;
    let change = json!({ "current": "password1", "new": "password2" });
    post(&james, "/api/account/password", change)
        .await
        .assert_status_ok();
    assert_eq!(
        mail.nth(5).await["subject"],
        "Your nod password was changed"
    );
    refused(&old).await;

    // and with the member, whose address goes too
    ask_email(&james, "other@mail.test", "password2")
        .await
        .assert_status_ok();
    assert_eq!(count(&state, left, 0).await, 1);
    leave(&james, "password2").await.assert_status_ok();
    assert_eq!(count(&state, left, 0).await, 0);
    let kept = "SELECT count(*) FROM members WHERE email IS NOT NULL AND id > $1";
    assert_eq!(count(&state, kept, 0).await, 0);
}

#[tokio::test]
async fn test_emails_are_limited() {
    let mail = MailService::start().await;
    let state = mail.nod().await;
    let (james, alex) = household(&state).await;
    let slow = |resp: TestResponse| {
        resp.assert_status(StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(code(&resp), "slow_down");
    };

    // so many to confirm an address for each member
    let most = nod::email::MEMBER_A_DAY as usize;
    for _ in 0..most {
        ask_email(&james, "a@mail.test", "password1")
            .await
            .assert_status_ok();
    }
    slow(ask_email(&james, "a@mail.test", "password1").await);
    // and for everyone together
    exec(
        &state,
        "INSERT INTO emails_sent (member_id, kind)
         SELECT 0, 'confirm' FROM generate_series(1, $1)",
        nod::email::MAX_CONFIRMS_A_DAY - most as i64,
    )
    .await;
    slow(ask_email(&alex, "b@mail.test", "password2").await);
    mail.still(most).await;

    // which leaves room to set a password, once a minute
    give_email(&state, "alex", "b@mail.test").await;
    forgot(&state, "alex").await.assert_status_ok();
    let first = code_in(&mail.nth(most + 1).await);
    forgot(&state, "alex").await.assert_status_ok();
    mail.still(most + 1).await;
    // until it is all used, and the code that was sent still works
    minute_later(&state).await;
    exec(
        &state,
        "INSERT INTO emails_sent (member_id, kind)
         SELECT 0, 'notice' FROM generate_series(1, $1)",
        nod::email::MAX_A_DAY,
    )
    .await;
    forgot(&state, "alex").await.assert_status_ok();
    mail.still(most + 1).await;
    recover_with(&state, "alex", &first, "password3")
        .await
        .assert_status_ok();

    // a day later there is room again
    run_sql(
        &state,
        "UPDATE emails_sent SET at = at - make_interval(days => 1)",
    )
    .await;
    nod::sweep::cleanup(&state.db).await.unwrap();
    ask_email(&james, "a@mail.test", "password1")
        .await
        .assert_status_ok();

    // one address asks for only so many codes
    let ask_from = async |addr: &str| {
        client(&state)
            .post("/api/recover/email")
            .add_header("fly-client-ip", addr)
            .json(&json!({ "who": "nobody" }))
            .await
    };
    for _ in 0..nod::email::ASK_BURST as usize {
        ask_from("1.2.3.4").await.assert_status_ok();
    }
    slow(ask_from("1.2.3.4").await);
    ask_from("5.6.7.8").await.assert_status_ok();
}

#[tokio::test]
async fn test_an_email_that_isnt_sent_leaves_no_code() {
    let mail = MailService::start().await;
    let state = mail.nod().await;
    let (james, _alex) = household(&state).await;
    mail.answer(422);
    let resp = ask_email(&james, "james@mail.test", "password1").await;
    resp.assert_status(StatusCode::BAD_GATEWAY);
    assert_eq!(code(&resp), "not_sent");
    assert_eq!(email_of(&james).await["pending"], Value::Null);
    // someone who forgot their password is answered as ever
    give_email(&state, "james", "james@mail.test").await;
    forgot(&state, "james").await.assert_status_ok();
    mail.nth(2).await;
}

fn with(mut body: Value, more: Value) -> Value {
    for (k, v) in more.as_object().unwrap() {
        body[k] = v.clone();
    }
    body
}

async fn start(state: &State, body: Value) -> TestResponse {
    post(&client(state), "/api/household", body).await
}

/// James starting a household from `address`.
fn from(address: &str) -> Value {
    with(new_household("james", "James"), json!({ "email": address }))
}

#[tokio::test]
async fn test_signing_up_takes_an_address_and_its_code() {
    let mail = MailService::start().await;
    let state = mail.nod().await;
    let members = "SELECT count(*) FROM members WHERE id > $1";
    let sent = json!({ "ok": true, "code_sent": true, "minutes": 15 });

    // without an address, or with something that isn't one
    for body in [
        new_household("james", "James"),
        from(" "),
        from("james"),
        with(from("james"), json!({ "code": "0000-0000" })),
    ] {
        start(&state, body)
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    }
    // what they can put right is said before a code is sent
    for wrong in [
        json!({ "username": "j" }),
        json!({ "password": "short" }),
        json!({ "name": "" }),
        json!({ "tz": "Nowhere/Else" }),
    ] {
        start(&state, with(from("j@mail.test"), wrong))
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    }
    mail.still(0).await;

    // nothing is made until the code is typed in
    let james = client(&state);
    let resp = post(&james, "/api/household", from(" J@mail.test ")).await;
    resp.assert_status_ok();
    assert_eq!(resp.json::<Value>(), sent);
    assert!(resp.maybe_cookie("nod_session").is_none());
    assert_eq!(count(&state, members, 0).await, 0);
    let email = mail.nth(1).await;
    assert_eq!(email["to"], json!(["J@mail.test"]));
    let text = email["text"].as_str().unwrap();
    assert!(!text.to_lowercase().contains("james"), "{text}");
    let given = code_in(&email);
    let kept: (String, String) = sqlx::query_as("SELECT address_hash, code_hash FROM signup_codes")
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(kept.0, common::auth::token_hash("j@mail.test"));
    assert_eq!(kept.1, common::auth::recovery_hash(&given));

    // a wrong one, and the right one for another address
    for (address, typed) in [("J@mail.test", "0000-0000"), ("k@mail.test", &given)] {
        let resp = start(&state, with(from(address), json!({ "code": typed }))).await;
        resp.assert_status(StatusCode::BAD_REQUEST);
        assert_eq!(
            resp.json::<Value>()["message"],
            "that code is wrong or has ended"
        );
    }
    assert_eq!(count(&state, members, 0).await, 0);
    let typed = given.to_uppercase().replace('-', " ");
    let resp = post(
        &james,
        "/api/household",
        with(from("j@mail.test"), json!({ "code": typed })),
    )
    .await;
    resp.assert_status_ok();
    assert!(resp.json::<Value>()["recovery_code"].is_string());
    let theirs = json!({ "address": "j@mail.test", "pending": null, "on": true });
    assert_eq!(email_of(&james).await, theirs);

    // it works once
    let again = with(
        from("j@mail.test"),
        json!({ "username": "jim", "code": given }),
    );
    start(&state, again)
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    // and a name that is taken sends none
    let resp = start(&state, from("j@mail.test")).await;
    resp.assert_status(StatusCode::CONFLICT);
    assert_eq!(code(&resp), "taken");

    // joining as someone new is the same
    let url = post(&james, "/api/invite", json!({})).await.json::<Value>()["url"]
        .as_str()
        .unwrap()
        .to_string();
    let join = json!({ "token": token_of(&url), "username": "alex", "password": "password2",
                       "name": "Alex" });
    let alex = client(&state);
    post(&alex, "/api/join", join.clone())
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    let join = with(join, json!({ "email": "a@mail.test" }));
    post(
        &alex,
        "/api/join",
        with(join.clone(), json!({ "token": "gone" })),
    )
    .await
    .assert_status(StatusCode::NOT_FOUND);
    let resp = post(
        &alex,
        "/api/join",
        with(join.clone(), json!({ "username": "james" })),
    )
    .await;
    resp.assert_status(StatusCode::CONFLICT);
    mail.still(1).await;
    let resp = post(&alex, "/api/join", join.clone()).await;
    assert_eq!(resp.json::<Value>(), sent);
    let email = mail.nth(2).await;
    assert!(!email.to_string().contains("James"));
    post(
        &alex,
        "/api/join",
        with(join.clone(), json!({ "code": "0000-0000" })),
    )
    .await
    .assert_status(StatusCode::BAD_REQUEST);
    post(
        &alex,
        "/api/join",
        with(join, json!({ "code": code_in(&email) })),
    )
    .await
    .assert_status_ok();
    assert_eq!(email_of(&alex).await["address"], "a@mail.test");
    assert!(!home(&james).await.to_string().contains("mail.test"));
    // an account they have needs no more
    let another = json!({ "name": "James", "tz": "America/New_York" });
    post(&james, "/api/household/another", another)
        .await
        .assert_status_ok();
}

/// Someone called `name` starting a household from `address`, without a
/// username.
fn nameless(name: &str, address: &str) -> Value {
    json!({ "password": "password1", "name": name, "tz": "America/New_York", "email": address })
}

async fn login(state: &State, who: &str, password: &str) -> TestResponse {
    let body = json!({ "username": who, "password": password });
    post(&client(state), "/api/login", body).await
}

/// The username someone signed up with, or that nod made for them.
async fn username_of(server: &TestServer) -> String {
    let me: Value = server.get("/api/me").await.json();
    me["member"]["username"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn test_signing_up_takes_no_username() {
    let mail = MailService::start().await;
    let state = mail.nod().await;
    let mut n = 0;
    let mut sign_up = async |name: &str, address: &str| {
        start(&state, nameless(name, address))
            .await
            .assert_status_ok();
        n += 1;
        let email = mail.nth(n).await;
        let body = with(nameless(name, address), json!({ "code": code_in(&email) }));
        let server = client(&state);
        post(&server, "/api/household", body)
            .await
            .assert_status_ok();
        (server, email["text"].as_str().unwrap().to_string())
    };
    // one is made from the name, and never from the address
    let (james, text) = sign_up("James T.", "secret@mail.test").await;
    assert_eq!(username_of(&james).await, "jamest");
    assert!(!text.contains("already"), "{text}");
    // with digits after it when it's taken or too short
    let digits = |username: &str, before: &str, n: usize| {
        let rest = username.strip_prefix(before).unwrap();
        assert_eq!(rest.len(), n, "{username}");
        assert!(rest.chars().all(|c| c.is_ascii_digit()), "{username}");
    };
    let (other, _) = sign_up("james t", "other@mail.test").await;
    digits(&username_of(&other).await, "jamest", 4);
    let (al, _) = sign_up("Al", "al@mail.test").await;
    digits(&username_of(&al).await, "al", 4);
    let (none, _) = sign_up("\u{674e}", "none@mail.test").await;
    digits(&username_of(&none).await, "nod", 6);

    // whoever joins needs none either, and an empty one is none
    let url = post(&james, "/api/invite", json!({})).await.json::<Value>()["url"]
        .as_str()
        .unwrap()
        .to_string();
    let alex = client(&state);
    may_sign_up(&state, "alex@mail.test").await;
    let join = json!({ "token": token_of(&url), "username": " ", "password": "password2",
                       "name": "Alex", "email": "alex@mail.test", "code": "0000-0000" });
    post(&alex, "/api/join", join).await.assert_status_ok();
    assert_eq!(username_of(&alex).await, "alex");

    // someone who signs up again is told that they have one, by email alone
    let (_, text) = sign_up("James", "Secret@mail.test").await;
    let there = state.site.url("/sign-in");
    assert!(
        text.contains("This address has a nod account already"),
        "{text}"
    );
    assert!(text.contains(&there), "{text}");
}

#[tokio::test]
async fn test_signing_in_by_address() {
    let mail = MailService::start().await;
    let state = mail.nod().await;
    let (james, alex) = household(&state).await;
    give_email(&state, "james", "James@mail.test").await;

    // in any case
    let resp = login(&state, " james@MAIL.test ", "password1").await;
    resp.assert_status_ok();
    assert!(resp.maybe_cookie("nod_session").is_some());
    login(&state, "james", "password1").await.assert_status_ok();

    // a wrong password and an address nobody has get the same answer, and so
    // does a locked account
    let unknown = login(&state, "nobody@mail.test", "nope-nope").await;
    unknown.assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(code(&unknown), "wrong_login");
    let refused = async |who: &str, password: &str| {
        let resp = login(&state, who, password).await;
        resp.assert_status(StatusCode::UNAUTHORIZED);
        assert_eq!(resp.json::<Value>(), unknown.json::<Value>());
    };
    for _ in 0..5 {
        refused("james@mail.test", "nope-nope").await;
    }
    refused("james@mail.test", "password1").await;
    // the username says that it's locked, as before
    let resp = login(&state, "james", "password1").await;
    resp.assert_status(StatusCode::TOO_MANY_REQUESTS);
    run_sql(&state, "DELETE FROM login_locks").await;

    // two may share an address, and the password says which it is
    give_email(&state, "alex", "james@mail.test").await;
    let failures =
        "SELECT coalesce(sum(failures), 0)::bigint FROM login_locks WHERE member_id > $1";
    for (password, username) in [("password1", "james"), ("password2", "alex")] {
        let server = client(&state);
        let body = json!({ "username": "james@mail.test", "password": password });
        post(&server, "/api/login", body).await.assert_status_ok();
        assert_eq!(username_of(&server).await, username);
        // which was no guess at the other's
        assert_eq!(count(&state, failures, 0).await, 0);
    }
    refused("james@mail.test", "nope-nope").await;
    assert_eq!(count(&state, failures, 0).await, 2);
    // one that is locked doesn't keep the other out
    run_sql(
        &state,
        "UPDATE login_locks SET locked_until = now() + interval '5 minutes'
         WHERE member_id = (SELECT id FROM members WHERE username = 'james')",
    )
    .await;
    refused("james@mail.test", "password1").await;
    login(&state, "james@mail.test", "password2")
        .await
        .assert_status_ok();
    run_sql(&state, "DELETE FROM login_locks").await;

    // a recovery code takes the address too
    let body = json!({ "password": "password2" });
    let made = post(&alex, "/api/account/recovery", body).await;
    let given = made.json::<Value>()["recovery_code"].clone();
    let given = given.as_str().unwrap();
    recover_with(&state, "nobody@mail.test", given, "password3")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    recover_with(&state, "JAMES@mail.test", given, "password3")
        .await
        .assert_status_ok();
    login(&state, "alex", "password3").await.assert_status_ok();

    // without the address it's the username again
    let body = json!({ "password": "password1" });
    post(&james, "/api/account/email/remove", body)
        .await
        .assert_status_ok();
    refused("james@mail.test", "password1").await;
    login(&state, "james", "password1").await.assert_status_ok();
}

#[tokio::test]
async fn test_a_code_to_sign_up_ends() {
    let mail = MailService::start().await;
    let state = mail.nod().await;
    let mut n = 0;
    let mut fresh = async || {
        start(&state, from("j@mail.test")).await.assert_status_ok();
        n += 1;
        code_in(&mail.nth(n).await)
    };
    let refused = async |given: &str| {
        let body = with(from("j@mail.test"), json!({ "code": given }));
        start(&state, body)
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    };
    // after so many wrong guesses
    let guessed = fresh().await;
    for _ in 0..nod::email::MAX_TRIES {
        refused("0000-0000").await;
    }
    refused(&guessed).await;
    // when another replaces it
    let replaced = fresh().await;
    let late = fresh().await;
    refused(&replaced).await;
    // in time, and then it's cleaned up
    run_sql(&state, "UPDATE signup_codes SET expires = now()").await;
    refused(&late).await;
    nod::sweep::cleanup(&state.db).await.unwrap();
    let left = "SELECT count(*) FROM signup_codes WHERE tries >= $1";
    assert_eq!(count(&state, left, 0).await, 0);
    // and when it isn't sent
    mail.answer(422);
    let resp = start(&state, from("j@mail.test")).await;
    resp.assert_status(StatusCode::BAD_GATEWAY);
    assert_eq!(code(&resp), "not_sent");
    assert_eq!(count(&state, left, 0).await, 0);
}

#[tokio::test]
async fn test_codes_to_sign_up_are_limited() {
    let mail = MailService::start().await;
    let state = mail.nod().await;
    let slow = |resp: TestResponse| {
        resp.assert_status(StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(code(&resp), "slow_down");
    };
    // so many to each address, in any case
    for _ in 0..nod::email::MEMBER_A_DAY {
        start(&state, from("j@mail.test")).await.assert_status_ok();
    }
    slow(start(&state, from("J@mail.test")).await);
    start(&state, from("k@mail.test")).await.assert_status_ok();

    // and to whoever asks from one place
    let ask_from = async |addr: &str, address: &str| {
        client(&state)
            .post("/api/household")
            .add_header("fly-client-ip", addr)
            .json(&from(address))
            .await
    };
    for i in 0..nod::email::SIGNUP_BURST as usize {
        ask_from("1.2.3.4", &format!("m{i}@mail.test"))
            .await
            .assert_status_ok();
    }
    slow(ask_from("1.2.3.4", "n@mail.test").await);
    ask_from("5.6.7.8", "n@mail.test").await.assert_status_ok();

    // and to everyone, along with those who add one to an account
    exec(
        &state,
        "INSERT INTO emails_sent (member_id, kind)
         SELECT 7, 'confirm' FROM generate_series(1, $1)",
        nod::email::MAX_CONFIRMS_A_DAY,
    )
    .await;
    slow(ask_from("5.6.7.8", "o@mail.test").await);
}

#[tokio::test]
async fn test_someone_new_is_told_where_to_begin() {
    let state = get_state().await;
    let solo = client(&state);
    create_household(&solo, "sam", "Sam").await;
    assert_eq!(home(&solo).await["start"], Value::Null);

    let (james, alex) = household(&state).await;
    let start = json!({ "ask_over_cents": 1_000, "partner_ask_over_cents": 1_000, "rules_set": false,
                "subs_added": false });
    assert_eq!(home(&james).await["start"], start);
    assert_eq!(home(&alex).await["start"], start);
    // until they've set the other's rules, and asked for something
    let mut rules = alex.get("/api/rules").await.json::<Value>()["partner"].clone();
    rules["ask_over_cents"] = json!(2_500);
    post(&alex, "/api/rules", rules).await.assert_status_ok();
    let start = home(&alex).await["start"].clone();
    assert_eq!(start["rules_set"], true);
    assert_eq!(start["partner_ask_over_cents"], 2_500);
    let start = home(&james).await["start"].clone();
    assert_eq!(start["rules_set"], false);
    assert_eq!(start["ask_over_cents"], 2_500);
    ask(&james, "hat", 4_200).await;
    assert_eq!(home(&james).await["start"], Value::Null);
    assert!(home(&alex).await["start"].is_object());
    // or for two weeks
    exec(
        &state,
        "UPDATE members SET created = now() - make_interval(days => $1::int)",
        15,
    )
    .await;
    assert_eq!(home(&alex).await["start"], Value::Null);
}

#[tokio::test]
async fn test_an_invite_brings_in_the_second_member_once() {
    let state = get_state().await;
    let james = client(&state);
    create_household(&james, "james", "James").await;
    // nothing can be asked alone
    let resp = post(&james, "/api/requests", draft("socks", 3_200)).await;
    resp.assert_status(StatusCode::CONFLICT);
    let out: Value = james.get("/api/invite").await.json();
    assert_eq!(out["expires"], Value::Null);

    let first = post(&james, "/api/invite", json!({})).await;
    first.assert_status_ok();
    first.assert_header("cache-control", "no-store");
    let first: Value = first.json();
    assert!(first["url"]
        .as_str()
        .unwrap()
        .starts_with("https://nod.test/nod/join/"));
    // a new invite replaces the old
    let url = post(&james, "/api/invite", json!({})).await.json::<Value>()["url"]
        .as_str()
        .unwrap()
        .to_string();
    let out: Value = james.get("/api/invite").await.json();
    assert!(out["expires"].is_string());
    assert_eq!(out["password"], false);
    let anon = client(&state);
    anon.get("/api/invite")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    anon.get(&format!(
        "/api/invite/{}",
        token_of(first["url"].as_str().unwrap())
    ))
    .await
    .assert_status(StatusCode::NOT_FOUND);
    let info: Value = anon
        .get(&format!("/api/invite/{}", token_of(&url)))
        .await
        .json();
    assert_eq!(info["from"], "James");

    let alex = client(&state);
    let join = json!({ "token": token_of(&url), "username": "alex", "password": "password2",
                       "name": "Alex" });
    post(&alex, "/api/join", join.clone())
        .await
        .assert_status_ok();
    let me: Value = alex.get("/api/me").await.json();
    assert_eq!(me["partner"]["name"], "James");
    let me: Value = james.get("/api/me").await.json();
    assert_eq!(me["partner"]["name"], "Alex");

    // used up, and no more invites
    let third = client(&state);
    let mut again = join;
    again["username"] = json!("sam");
    post(&third, "/api/join", again)
        .await
        .assert_status(StatusCode::NOT_FOUND);
    post(&james, "/api/invite", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_sign_in_and_out_and_the_lock() {
    let state = get_state().await;
    let (_james, _alex) = household(&state).await;
    let server = client(&state);
    let wrong = post(
        &server,
        "/api/login",
        json!({ "username": "james", "password": "nope-nope" }),
    )
    .await;
    wrong.assert_status(StatusCode::UNAUTHORIZED);
    let unknown = post(
        &server,
        "/api/login",
        json!({ "username": "nobody", "password": "nope-nope" }),
    )
    .await;
    unknown.assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(wrong.json::<Value>(), unknown.json::<Value>());
    // not `unauthorized`, which the client takes for a lost session
    assert_eq!(code(&wrong), "wrong_login");
    post(
        &server,
        "/api/login",
        json!({ "username": "JAMES", "password": "password1" }),
    )
    .await
    .assert_status_ok();
    server.get("/api/me").await.assert_status_ok();
    post(&server, "/api/logout", json!({}))
        .await
        .assert_status_ok();
    server
        .get("/api/me")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);

    for _ in 0..4 {
        post(
            &server,
            "/api/login",
            json!({ "username": "alex", "password": "nope-nope" }),
        )
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    }
    post(
        &server,
        "/api/login",
        json!({ "username": "alex", "password": "nope-nope" }),
    )
    .await;
    let locked = post(
        &server,
        "/api/login",
        json!({ "username": "alex", "password": "password2" }),
    )
    .await;
    locked.assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(code(&locked), "locked");
}

#[tokio::test]
async fn test_guesses_made_at_the_same_time_count_too() {
    let state = get_state().await;
    let _both = household(&state).await;
    let server = client(&state);
    let guess = json!({ "username": "alex", "password": "nope-nope" });
    let guesses = (0..12).map(|_| post(&server, "/api/login", guess.clone()));
    let mut codes: Vec<String> = futures_util::future::join_all(guesses)
        .await
        .iter()
        .map(code)
        .collect();
    codes.sort();
    assert_eq!(
        codes,
        [["locked"; 7].as_slice(), &["wrong_login"; 5]].concat()
    );
}

/// Every session began too long ago to do without the password.
const SIGNED_IN_BEFORE: &str = "UPDATE sessions SET created = now() - interval '11 minutes'";

#[tokio::test]
async fn test_making_a_link_takes_the_password() {
    let state = get_state().await;
    let james = client(&state);
    create_household(&james, "james", "James").await;
    let needed = async |path: &str| james.get(path).await.json::<Value>()["password"].clone();
    // one refused leaves the one that's out alone
    let refused = async |path: &str, password: Value| {
        let links = "SELECT count(*) FROM links WHERE made_by = $1";
        let maker = home(&james).await["member"]["id"].as_i64().unwrap();
        let before = count(&state, links, maker).await;
        let resp = post(&james, path, json!({ "password": password })).await;
        assert_eq!(count(&state, links, maker).await, before);
        code(&resp)
    };

    run_sql(&state, SIGNED_IN_BEFORE).await;
    assert_eq!(needed("/api/invite").await, true);
    for none in [Value::Null, json!("")] {
        assert_eq!(refused("/api/invite", none).await, "password");
    }
    let wrong = json!("password2");
    assert_eq!(
        refused("/api/invite", wrong.clone()).await,
        "wrong_password"
    );
    let right = json!({ "password": "password1" });
    let made = post(&james, "/api/invite", right.clone()).await;
    made.assert_status_ok();
    let alex = client(&state);
    let join = json!({ "token": token_of(made.json::<Value>()["url"].as_str().unwrap()),
                       "username": "alex", "password": "password2", "name": "Alex" });
    post(&alex, "/api/join", join).await.assert_status_ok();
    notes(&james).await;

    // and so does one for Alex's password, which both of them hear of
    assert_eq!(needed("/api/account").await, true);
    assert_eq!(refused("/api/reset", Value::Null).await, "password");
    assert_eq!(refused("/api/reset", wrong).await, "wrong_password");
    assert!(notes(&alex).await.is_empty());
    let made = post(&james, "/api/reset", right).await;
    made.assert_status_ok();
    let told = notes(&alex).await;
    assert_eq!(
        titles(&json!(told)),
        ["James made a link to set your password"]
    );
    assert_eq!(
        told[0]["body"],
        "It works for 24 hours. If you didn't ask for it, change your password, which ends it."
    );
    assert_eq!(told[0]["url"], "/nod/account");
    let set = json!({ "token": token_of(made.json::<Value>()["url"].as_str().unwrap()),
                      "password": "new-password" });
    post(&client(&state), "/api/reset/use", set)
        .await
        .assert_status_ok();
    let told = notes(&james).await;
    assert_eq!(
        titles(&json!(told)),
        ["Alex set a new password with your link"]
    );
    assert_eq!(told[0]["url"], "/nod/account");
}

#[tokio::test]
async fn test_a_link_ends_with_the_password_or_the_member() {
    let state = get_state().await;
    let james = client(&state);
    create_household(&james, "james", "James").await;
    let change = async |server: &TestServer, current: &str, new: &str| {
        let body = json!({ "current": current, "new": new });
        let resp = post(server, "/api/account/password", body).await;
        resp.assert_status_ok();
    };
    let status = async |path: &str| client(&state).get(path).await.status_code();
    let invited = invite(&james).await;
    change(&james, "password1", "password3").await;
    let path = format!("/api/invite/{invited}");
    assert_eq!(status(&path).await, StatusCode::NOT_FOUND);

    let alex = client(&state);
    let join = json!({ "token": invite(&james).await, "username": "alex",
                       "password": "password2", "name": "Alex" });
    post(&alex, "/api/join", join).await.assert_status_ok();
    let reset = async || {
        let made = post(&james, "/api/reset", json!({})).await;
        made.assert_status_ok();
        let token = token_of(made.json::<Value>()["url"].as_str().unwrap());
        let path = format!("/api/reset/{token}");
        assert_eq!(status(&path).await, StatusCode::OK);
        path
    };
    // of whoever it's for, or whoever made it
    let path = reset().await;
    change(&alex, "password2", "password4").await;
    assert_eq!(status(&path).await, StatusCode::NOT_FOUND);
    let path = reset().await;
    change(&james, "password3", "password5").await;
    assert_eq!(status(&path).await, StatusCode::NOT_FOUND);

    // one that a member who left somehow has, or that is for them
    let path = reset().await;
    for (left, back) in [
        (
            "UPDATE members SET left_at = now() WHERE username = 'james'",
            "UPDATE members SET left_at = NULL WHERE username = 'james'",
        ),
        (
            "UPDATE members SET left_at = now() WHERE username = 'alex'",
            "UPDATE members SET left_at = NULL WHERE username = 'alex'",
        ),
    ] {
        run_sql(&state, left).await;
        assert_eq!(status(&path).await, StatusCode::NOT_FOUND);
        let body = json!({ "token": token_of(&path), "password": "new-password" });
        post(&client(&state), "/api/reset/use", body)
            .await
            .assert_status(StatusCode::NOT_FOUND);
        run_sql(&state, back).await;
        assert_eq!(status(&path).await, StatusCode::OK);
    }
}

#[tokio::test]
async fn test_a_new_password_holds_against_what_the_old_one_does_meanwhile() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let changed = "UPDATE members SET password_hash = 'another' WHERE username = 'james'";
    let sessions = "DELETE FROM sessions WHERE member_id =
        (SELECT id FROM members WHERE username = 'james')";

    // a link made from a session that it ended
    let link = post(&james, "/api/reset", json!({}));
    let same = "UPDATE members SET password_hash = password_hash WHERE username = 'james'";
    let resp = while_waiting(&state, &[same, sessions], link).await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    assert!(notes(&alex).await.is_empty());

    // a sign in with the old one, checked before it changed
    let login = json!({ "username": "james", "password": "password1" });
    let sign_in = post(&james, "/api/login", login);
    let resp = while_waiting(&state, &[changed], sign_in).await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(code(&resp), "wrong_login");

    // and another change
    let changed = "UPDATE members SET password_hash = 'another' WHERE username = 'alex'";
    let body = json!({ "current": "password2", "new": "password9" });
    let change = post(&alex, "/api/account/password", body);
    let resp = while_waiting(&state, &[changed], change).await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(code(&resp), "wrong_password");
    let kept = "SELECT count(*) FROM members WHERE password_hash = 'another' AND $1 = 0";
    assert_eq!(count(&state, kept, 0).await, 2);
}

#[tokio::test]
async fn test_a_partner_reset_link_sets_a_new_password() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let url = post(&james, "/api/reset", json!({})).await.json::<Value>()["url"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(url.starts_with("https://nod.test/nod/reset/"));
    let browser = client(&state);
    let info: Value = browser
        .get(&format!("/api/reset/{}", token_of(&url)))
        .await
        .json();
    assert_eq!(info["username"], "alex");
    assert_eq!(info["from"], "James");
    post(
        &browser,
        "/api/reset/use",
        json!({ "token": token_of(&url), "password": "short" }),
    )
    .await
    .assert_status(StatusCode::BAD_REQUEST);
    post(
        &browser,
        "/api/reset/use",
        json!({ "token": token_of(&url), "password": "new-password" }),
    )
    .await
    .assert_status_ok();
    // signed in here, signed out everywhere else, link used up
    let me: Value = browser.get("/api/me").await.json();
    assert_eq!(me["member"]["username"], "alex");
    alex.get("/api/me")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    post(
        &browser,
        "/api/reset/use",
        json!({ "token": token_of(&url), "password": "another-one" }),
    )
    .await
    .assert_status(StatusCode::NOT_FOUND);
    post(
        &client(&state),
        "/api/login",
        json!({ "username": "alex", "password": "new-password" }),
    )
    .await
    .assert_status_ok();
}

#[tokio::test]
async fn test_asking_cools_off_then_waits_for_the_partner() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;

    // at or under the ask-over amount needs no request, unless they say so
    // (test_what_needs_no_approval_is_approved_right_away)
    let small = post(&james, "/api/requests", draft("socks", 1_000)).await;
    small.assert_status(StatusCode::BAD_REQUEST);
    assert_eq!(code(&small), "small");

    // under $50: no wait, so Alex hears at once
    let socks = ask(&james, "socks", 3_200).await;
    assert_eq!(socks["state"], "waiting");
    assert_eq!(socks["mine"], true);
    let n = notes(&alex).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["title"], "James asked for socks");
    assert_eq!(n[0]["body"], "$32");
    assert_eq!(n[0]["url"], format!("/nod/r/{}", id(&socks)));
    assert!(
        notes(&alex).await.is_empty(),
        "notifications are handed over once"
    );

    // $180: a day of cooling off, and no word yet
    let kb = ask(&james, "keyboard", 18_000).await;
    assert_eq!(kb["state"], "cooling");
    assert!(notes(&alex).await.is_empty());
    let resp = decide(&alex, id(&kb), json!({ "decision": "yes" })).await;
    resp.assert_status(StatusCode::CONFLICT);

    let h = home(&alex).await;
    assert_eq!(h["decide"].as_array().unwrap().len(), 1);
    assert_eq!(h["sleeping"][0]["title"], "keyboard");
    assert_eq!(h["sleeping"][0]["mine"], false);
    let h = home(&james).await;
    assert_eq!(h["mine"].as_array().unwrap().len(), 2);

    // the sweep moves it to waiting once the day is up
    exec(
        &state,
        "UPDATE requests SET decide_after = now() - interval '1 minute' WHERE id = $1",
        id(&kb),
    )
    .await;
    let swept = sweep(&state).await;
    assert_eq!(swept.ready, 1);
    assert_eq!(sweep(&state).await.total(), 0);
    let n = notes(&alex).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["body"], "$180, done sleeping on it.");
    // and James is asked whether it's still wanted, with a way to let it go
    let n = notes(&james).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["title"], "Still want keyboard?");
    assert_eq!(
        n[0]["body"],
        "$180. You slept on it, and Alex can decide now."
    );
    assert_eq!(
        n[0]["let_go"],
        json!({ "price_cents": 18_000, "price": "$180" })
    );
    assert!(n[0].get("let_go_cents").is_none());
    assert!(n[0].get("decide").is_none());
    let v: Value = alex.get(&format!("/api/requests/{}", id(&kb))).await.json();
    assert_eq!(v["state"], "waiting");
    let kinds: Vec<&str> = v["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, ["asked", "ready"]);
}

#[tokio::test]
async fn test_only_the_partner_decides_and_only_the_requester_edits() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let socks = id(&ask(&james, "socks", 3_200).await);
    decide(&james, socks, json!({ "decision": "yes" }))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    act(&alex, socks, "edit", draft("shoes", 3_200))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    act(&alex, socks, "withdraw", json!({}))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    decide(&alex, socks, json!({ "decision": "maybe" }))
        .await
        .assert_status(StatusCode::BAD_REQUEST);

    // another household sees nothing
    let other = client(&state);
    create_household(&other, "sam", "Sam").await;
    other
        .get(&format!("/api/requests/{socks}"))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    decide(&other, socks, json!({ "decision": "yes" }))
        .await
        .assert_status(StatusCode::NOT_FOUND);
}

/// The least that is asked of something approved right away (NOD-96).
fn at_once(title: &str, cents: i64) -> Value {
    json!({ "title": title, "price_cents": cents, "category": "home", "why": "", "use": "",
            "checked": "", "approval": "auto" })
}

#[tokio::test]
async fn test_what_needs_no_approval_is_approved_right_away() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let resp = post(&james, "/api/requests", at_once("filters", 566)).await;
    resp.assert_status_ok();
    let v: Value = resp.json();
    let r = id(&v);
    assert_eq!(v["state"], "approved");
    assert_eq!(v["auto_approved"], true);
    assert_eq!(v["approved_cents"], 566);
    assert_eq!(v["decided_by"], Value::Null);
    let events = v["events"].as_array().unwrap();
    assert_eq!(events.len(), 2);
    assert_eq!(events[0]["data"]["wait_hours"], 0);
    assert_eq!(events[1]["kind"], "auto_approved");
    assert_eq!(
        events[1]["data"],
        json!({ "amount_cents": 566, "days": 14, "ask_over_cents": 1_000 })
    );
    // sent twice, it's one
    let resp = post(&james, "/api/requests", at_once("filters", 566)).await;
    assert_eq!(id(&resp.json()), r);

    // Alex wasn't asked, so there's nothing to hear of, decide, or take back
    assert!(notes(&alex).await.is_empty());
    assert!(notes(&james).await.is_empty());
    let h = home(&alex).await;
    for list in ["decide", "sleeping", "decided"] {
        assert_eq!(h[list], json!([]), "{list}");
    }
    assert_eq!(view(&alex, r).await["can_give_time"], false);
    for (what, body) in [
        ("decide", json!({ "decision": "no" })),
        ("reopen", json!({})),
        ("give-time", json!({})),
    ] {
        let resp = act(&alex, r, what, body).await;
        resp.assert_status(StatusCode::CONFLICT);
    }
    // nor is there a yes that James could have more of
    let ending = "UPDATE requests SET approval_ends = now() + interval '1 day' WHERE id = $1";
    exec(&state, ending, r).await;
    assert_eq!(view(&james, r).await["can_ask_time"], false);
    for (what, body) in [
        ("ask-time", json!({})),
        ("send-back", json!({ "price_cents": 2_000 })),
    ] {
        let resp = act(&james, r, what, body).await;
        resp.assert_status(StatusCode::CONFLICT);
        let message = resp.json::<Value>()["message"].to_string();
        assert!(message.contains("ask for it again"), "{message}");
    }
    sweep(&state).await;
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Your approval for filters ends soon");
    assert_eq!(n[0]["ask_time"], false);

    // it can cost anything that needs no approval, and no more
    let over = act(&james, r, "bought", json!({ "actual_cents": 1_001 })).await;
    over.assert_status(StatusCode::CONFLICT);
    assert_eq!(code(&over), "over_slack");
    assert_eq!(
        over.json::<Value>()["message"],
        "$10.01 is over $10, so your partner has to approve it; ask for it at that price"
    );
    let v: Value = act(&james, r, "bought", json!({ "actual_cents": 1_000 }))
        .await
        .json();
    assert_eq!(v["state"], "bought");
    act(&james, r, "not-bought", json!({}))
        .await
        .assert_status_ok();
    act(&james, r, "bought", json!({ "actual_cents": 950 }))
        .await
        .assert_status_ok();
    assert!(notes(&alex).await.is_empty());

    // it counts as bought, and as nothing that Alex approved
    let stats: Value = alex.get("/api/stats").await.json();
    let month = stats["partner"]["months"]
        .as_array()
        .unwrap()
        .last()
        .unwrap();
    assert_eq!(
        (&month["bought_cents"], &month["approved"]),
        (&json!(950), &json!(0))
    );
    let all = everything(&james).await;
    assert_eq!(all["requests"][0]["auto_approved"], true);

    // what it cost after all is said if it went over
    let resp = act(&james, r, "correct", json!({ "actual_cents": 900 })).await;
    resp.assert_status_ok();
    assert!(notes(&alex).await.is_empty());
    act(&james, r, "correct", json!({ "actual_cents": 1_500 }))
        .await
        .assert_status_ok();
    let n = notes(&alex).await;
    assert_eq!(n[0]["title"], "James corrected what filters cost");
    assert_eq!(
        n[0]["body"],
        "$15, not $9. It wasn't asked for, as $10 or under needs no approval."
    );
    act(&james, r, "correct", json!({ "actual_cents": 900 }))
        .await
        .assert_status_ok();
    assert_eq!(notes(&alex).await.len(), 1);
    act(&james, r, "returned", json!({}))
        .await
        .assert_status_ok();
    assert!(notes(&alex).await.is_empty());
}

#[tokio::test]
async fn test_who_approves_something_small_is_theirs_to_pick() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let ask_with = async |body: Value| post(&james, "/api/requests", body).await;
    let small = ask_with(draft("tea", 1_000)).await;
    assert_eq!(
        small.json::<Value>()["message"],
        "$10 or under needs no approval: have it approved right away or ask your partner all the same, or log it as a small buy once it's bought"
    );
    let resp = ask_with(at_once("tea", 1_001)).await;
    resp.assert_status(StatusCode::BAD_REQUEST);
    assert_eq!(code(&resp), "over");
    assert_eq!(
        resp.json::<Value>()["message"],
        "over $10, so your partner has to approve it"
    );
    let resp = ask_with(with(at_once("tea", 500), json!({ "approval": "me" }))).await;
    assert_eq!(code(&resp), "invalid");

    // asked of Alex, it's like any other, with what makes one think it over
    let partner = json!({ "approval": "partner" });
    let resp = ask_with(with(at_once("tea", 1_000), partner.clone())).await;
    assert_eq!(code(&resp), "invalid");
    let tea = with(draft("tea", 1_000), partner.clone());
    let v: Value = ask_with(tea.clone()).await.json();
    assert_eq!(v["state"], "waiting");
    assert_eq!(v["auto_approved"], Value::Null);
    let r = id(&v);
    let n = notes(&alex).await;
    assert_eq!(said(&n), [("James asked for tea", "$10")]);
    // the same thing approved right away is another one
    let other = with(tea, json!({ "approval": "auto" }));
    let v: Value = ask_with(other).await.json();
    assert_ne!(id(&v), r);
    assert_eq!(v["state"], "approved");
    act(&james, id(&v), "withdraw", json!({}))
        .await
        .assert_status_ok();
    decide(&alex, r, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    // and goes by what Alex approved: 10% over, whatever needs no approval
    let resp = act(&james, r, "bought", json!({ "actual_cents": 1_100 })).await;
    resp.assert_status_ok();
    // what costs more may say that it's asked of them
    let v: Value = ask_with(with(draft("hat", 3_000), partner)).await.json();
    assert_eq!(v["state"], "waiting");

    // one approved right away waits for no no-buy, and counts in it
    let mine = me(&james).await;
    no_buy(&james, &[mine], 0, 5).await;
    let v: Value = ask_with(at_once("soap", 400)).await.json();
    assert_eq!(v["state"], "approved");
    act(&james, id(&v), "bought", json!({}))
        .await
        .assert_status_ok();
    let h: Value = james.get("/api/no-buy").await.json();
    assert_eq!(h["no_buy"]["buys"], 1);
}

#[tokio::test]
async fn test_asking_again_for_something_small_cant_get_past_a_no() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let partner = |cents| with(draft("tea", cents), json!({ "approval": "partner" }));
    for (decision, words) in [
        (json!({ "decision": "no" }), "refused"),
        (json!({ "decision": "later", "days": 30 }), "parked"),
    ] {
        let resp = post(&james, "/api/requests", partner(900)).await;
        let r = id(&resp.json());
        decide(&alex, r, decision).await.assert_status_ok();
        let resp = act(&james, r, "again", json!({ "draft": at_once("tea", 800) })).await;
        resp.assert_status(StatusCode::CONFLICT);
        assert_eq!(
            resp.json::<Value>()["message"],
            "your partner said no or not now to it, so it's theirs to approve"
        );
        assert_eq!(view(&james, r).await["state"], words);
        let resp = act(&james, r, "again", json!({})).await;
        assert_eq!(code(&resp), "small");
        let v: Value = act(&james, r, "again", json!({ "draft": partner(800) }))
            .await
            .json();
        assert_eq!(v["state"], "waiting");
        act(&james, id(&v), "withdraw", json!({}))
            .await
            .assert_status_ok();
    }

    // one approved right away is asked of Alex in place of it, with the answers
    // it had none of, as when it costs more
    let first: Value = post(&james, "/api/requests", at_once("rice", 900))
        .await
        .json();
    let first = id(&first);
    let resp = act(
        &james,
        first,
        "again",
        json!({ "draft": at_once("rice", 1_500) }),
    )
    .await;
    assert_eq!(code(&resp), "over");
    let blank = with(at_once("rice", 1_500), json!({ "approval": "" }));
    let resp = act(&james, first, "again", json!({ "draft": blank })).await;
    assert_eq!(code(&resp), "invalid");
    assert_eq!(view(&james, first).await["state"], "approved");
    notes(&alex).await;
    let v: Value = act(
        &james,
        first,
        "again",
        json!({ "draft": draft("rice", 1_500) }),
    )
    .await
    .json();
    assert_eq!(
        (&v["state"], &v["prior_id"]),
        (&json!("waiting"), &json!(first))
    );
    assert_eq!(v["auto_approved"], Value::Null);
    let n = notes(&alex).await;
    assert_eq!(said(&n), [("James asked for rice", "$15")]);
    let was = view(&james, first).await;
    assert_eq!(was["state"], "withdrawn");
    let events = was["events"].as_array().unwrap();
    assert_eq!(events.last().unwrap()["data"]["asked_again"], true);

    // one Alex approved isn't to be changed like that
    let r = id(&v);
    decide(&alex, r, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(&james, r, "again", json!({ "draft": draft("rice", 1_600) }))
        .await
        .assert_status(StatusCode::CONFLICT);

    // and one that ended can be approved right away again
    let v: Value = post(&james, "/api/requests", at_once("salt", 300))
        .await
        .json();
    let salt = id(&v);
    let ended = "UPDATE requests SET approval_ends = now() - interval '1 minute' WHERE id = $1";
    exec(&state, ended, salt).await;
    sweep(&state).await;
    assert_eq!(view(&james, salt).await["state"], "expired");
    let earlier: Value = james.get("/api/rules").await.json();
    assert_eq!(earlier["earlier"][0]["auto_approved"], true);
    let v: Value = act(
        &james,
        salt,
        "again",
        json!({ "draft": at_once("salt", 350) }),
    )
    .await
    .json();
    assert_eq!(
        (&v["state"], &v["approved_cents"]),
        (&json!("approved"), &json!(350))
    );
}

#[tokio::test]
async fn test_a_small_subscription_is_approved_right_away_by_the_year() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let monthly = with(at_once("news", 500), json!({ "every": "month" }));
    let resp = post(&james, "/api/requests", monthly).await;
    assert_eq!(code(&resp), "over", "$60 a year");
    let yearly = with(at_once("news", 800), json!({ "every": "year" }));
    let v: Value = post(&james, "/api/requests", yearly).await.json();
    let r = id(&v);
    assert_eq!(v["state"], "approved");
    act(&james, r, "bought", json!({})).await.assert_status_ok();
    let change = async |cents: i64| {
        let body = json!({ "price_cents": cents, "renews_on": null });
        act(&james, r, "change", body).await
    };
    change(1_000).await.assert_status_ok();
    let resp = change(1_100).await;
    assert_eq!(code(&resp), "over_slack");
    assert_eq!(
        resp.json::<Value>()["message"],
        "$11 a year is over $10 a year, so your partner has to approve it; ask for it at the new price"
    );
    act(&james, r, "cancel", json!({})).await.assert_status_ok();
    assert!(notes(&alex).await.is_empty());
}

#[tokio::test]
async fn test_a_small_gift_is_approved_right_away_and_kept_secret() {
    let state = get_state().await;
    let (james, alex) = gift_household(&state).await;
    let auto = json!({ "approval": "auto" });
    let resp = post(&james, "/api/requests", gift(900, day(20), auto)).await;
    resp.assert_status_ok();
    let v: Value = resp.json();
    let r = id(&v);
    assert_eq!(v["state"], "approved");
    assert_eq!(v["title"], "Garden shears");
    assert_secret(&state, &alex, &[r]).await;
    act(&james, r, "bought", json!({})).await.assert_status_ok();
    assert_secret(&state, &alex, &[r]).await;
    assert!(notes(&alex).await.is_empty());
}

#[tokio::test]
async fn test_yes_then_bought_within_the_slack() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let socks = id(&ask(&james, "socks", 3_200).await);
    let v: Value = decide(
        &alex,
        socks,
        json!({ "decision": "yes", "note": "go for it" }),
    )
    .await
    .json();
    assert_eq!(v["state"], "approved");
    assert_eq!(v["approved_cents"], 3_200);
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex said yes to socks");
    assert_eq!(n[0]["body"], "14 days to buy it. go for it");

    // 10% over is fine, more is not
    let over = act(&james, socks, "bought", json!({ "actual_cents": 3_600 })).await;
    over.assert_status(StatusCode::CONFLICT);
    assert_eq!(code(&over), "over_slack");
    let v: Value = act(&james, socks, "bought", json!({ "actual_cents": 3_520 }))
        .await
        .json();
    assert_eq!(v["state"], "bought");
    assert_eq!(v["actual_cents"], 3_520);
    act(&james, socks, "bought", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_yes_up_to_and_sending_back_over_the_price() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let shoes = id(&ask(&james, "shoes", 4_000).await);
    decide(&alex, shoes, json!({ "decision": "up_to" }))
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    let v: Value = decide(
        &alex,
        shoes,
        json!({ "decision": "up_to", "amount_cents": 3_000 }),
    )
    .await
    .json();
    assert_eq!(v["approved_cents"], 3_000);
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex said yes, up to $30, to shoes");
    // bought defaults to the approved amount
    act(&james, shoes, "send-back", json!({ "price_cents": 4_500 }))
        .await
        .assert_status_ok();
    let v: Value = james.get(&format!("/api/requests/{shoes}")).await.json();
    assert_eq!(v["state"], "waiting");
    assert_eq!(v["price_cents"], 4_500);
    assert_eq!(v["approved_cents"], Value::Null);
    let n = notes(&alex).await;
    assert_eq!(n.last().unwrap()["body"], "Sent back at $45.");
    decide(&alex, shoes, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    let v: Value = act(&james, shoes, "bought", json!({})).await.json();
    assert_eq!(v["actual_cents"], 4_500);
}

#[tokio::test]
async fn test_not_now_parks_until_the_sweep_brings_it_back() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let lens = id(&ask(&james, "lens", 4_900).await);
    decide(&alex, lens, json!({ "decision": "later", "days": 8 }))
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    decide(
        &alex,
        lens,
        json!({ "decision": "later", "until": "2001-01-01" }),
    )
    .await
    .assert_status(StatusCode::BAD_REQUEST);
    let v: Value = decide(&alex, lens, json!({ "decision": "later", "days": 30 }))
        .await
        .json();
    assert_eq!(v["state"], "parked");
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex said not now to lens");
    assert!(n[0]["body"].as_str().unwrap().starts_with("It comes back "));
    assert_eq!(home(&james).await["mine"][0]["state"], "parked");

    exec(
        &state,
        "UPDATE requests SET parked_until = now() - interval '1 minute' WHERE id = $1",
        lens,
    )
    .await;
    assert_eq!(sweep(&state).await.back, 1);
    let n = notes(&alex).await;
    assert_eq!(n.last().unwrap()["title"], "Back from later: lens");
    assert_eq!(n.last().unwrap()["body"], "$49");
    // the requester is asked whether they still want it
    let n = notes(&james).await;
    let n = n.last().unwrap();
    assert_eq!(n["title"], "Still want lens?");
    assert_eq!(
        n["body"],
        "$49. It's back from later, and Alex can decide now."
    );
    assert_eq!(n["let_go"]["price"], "$49");
    let v: Value = james.get(&format!("/api/requests/{lens}")).await.json();
    assert_eq!(v["state"], "waiting");
}

#[tokio::test]
async fn test_no_works_while_cooling_and_skip_the_wait() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let tv = id(&ask(&james, "tv", 120_000).await);
    let v: Value = james.get(&format!("/api/requests/{tv}")).await.json();
    assert_eq!(v["state"], "cooling");
    let mixer = id(&ask(&james, "mixer", 43_000).await);
    act(&james, mixer, "skip-wait", json!({}))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    let v: Value = act(&alex, mixer, "skip-wait", json!({})).await.json();
    assert_eq!(v["state"], "waiting");
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex skipped the wait on mixer");

    let v: Value = decide(
        &alex,
        tv,
        json!({ "decision": "no", "note": "not this year" }),
    )
    .await
    .json();
    assert_eq!(v["state"], "refused");
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex said no to tv");
    assert_eq!(n[0]["body"], "not this year");
    act(&alex, tv, "skip-wait", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_editing_the_price_sets_the_wait_again() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let kb = id(&ask(&james, "keyboard", 21_000).await);
    let v: Value = act(&james, kb, "edit", draft("keyboard", 18_000))
        .await
        .json();
    assert_eq!(v["state"], "cooling");
    let events = v["events"].as_array().unwrap();
    assert_eq!(events[1]["kind"], "edited");
    assert_eq!(
        events[1]["data"]["changes"][0],
        json!({ "field": "price_cents", "from": 21000, "to": 18000 })
    );
    // down under $50: no wait, so it is waiting now and Alex hears
    let v: Value = act(&james, kb, "edit", draft("keyboard", 4_900))
        .await
        .json();
    assert_eq!(v["state"], "waiting");
    assert_eq!(notes(&alex).await.len(), 1);
    // nothing changed, nothing recorded
    let v: Value = act(&james, kb, "edit", draft("keyboard", 4_900))
        .await
        .json();
    assert_eq!(v["events"].as_array().unwrap().len(), 3);
    // what needs no approval was asked for all the same, so Alex decides
    let v: Value = act(&james, kb, "edit", draft("keyboard", 900)).await.json();
    assert_eq!(
        (&v["state"], &v["price_cents"]),
        (&json!("waiting"), &json!(900))
    );
    assert_eq!(v["auto_approved"], Value::Null);
    let auto = with(draft("keyboard", 900), json!({ "approval": "auto" }));
    let resp = act(&james, kb, "edit", auto).await;
    assert_eq!(code(&resp), "invalid");
    decide(&alex, kb, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(&james, kb, "edit", draft("keyboard", 4_000))
        .await
        .assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_editing_anything_else_leaves_the_wait_alone() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    // skipping the wait survives a reworded title
    let kb = id(&ask(&james, "keyboard", 21_000).await);
    act(&alex, kb, "skip-wait", json!({}))
        .await
        .assert_status_ok();
    let v: Value = act(&james, kb, "edit", draft("quiet keyboard", 21_000))
        .await
        .json();
    assert_eq!(v["state"], "waiting");

    // and so does a wait asked under rules changed since (NOD-12), even at a
    // price that would need no request today
    let hat = ask(&james, "hat", 6_000).await;
    let mut rules: Value = alex.get("/api/rules").await.json::<Value>()["partner"].clone();
    rules["ask_over_cents"] = json!(7_000);
    rules["tiers"] = json!([{ "floor_cents": 5_000, "wait_hours": 720 }]);
    post(&alex, "/api/rules", rules).await.assert_status_ok();
    let v: Value = act(&james, id(&hat), "edit", draft("wool hat", 6_000))
        .await
        .json();
    assert_eq!(v["title"], "wool hat");
    assert_eq!(v["state"], "cooling");
    assert_eq!(v["decide_after"], hat["decide_after"]);
}

#[tokio::test]
async fn test_yes_is_to_the_price_that_was_shown() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let hat = id(&ask(&james, "hat", 2_000).await);
    act(&james, hat, "edit", draft("hat", 4_900))
        .await
        .assert_status_ok();
    for body in [
        json!({ "decision": "yes", "price_cents": 2_000 }),
        json!({ "decision": "up_to", "amount_cents": 2_000, "price_cents": 2_000 }),
    ] {
        let resp = decide(&alex, hat, body).await;
        resp.assert_status(StatusCode::CONFLICT);
        assert_eq!(code(&resp), "changed");
        assert_eq!(
            resp.json::<Value>()["message"],
            "the price is $49 now, look again"
        );
    }
    let v: Value = decide(
        &alex,
        hat,
        json!({ "decision": "yes", "price_cents": 4_900 }),
    )
    .await
    .json();
    assert_eq!(v["approved_cents"], 4_900);
}

#[tokio::test]
async fn test_yes_is_to_the_request_as_it_was_shown() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let asked = ask(&james, "hat", 2_000).await;
    let (hat, mut seen) = (id(&asked), asked["version"].clone());
    let answer = |decision: &str, version: &Value| {
        json!({ "decision": decision, "price_cents": 2_000, "amount_cents": 1_500,
                "todos": ["sell a hat"], "version": version })
    };
    for (key, new) in [
        ("title", "cap"),
        ("why", "it looks good"),
        ("link", "https://shop.test/1"),
    ] {
        let mut edited = draft("hat", 2_000);
        edited[key] = json!(new);
        act(&james, hat, "edit", edited).await.assert_status_ok();
        for decision in ["yes", "up_to", "todo"] {
            let resp = decide(&alex, hat, answer(decision, &seen)).await;
            resp.assert_status(StatusCode::CONFLICT);
            assert_eq!(code(&resp), "changed", "{key}: {decision}");
            assert_eq!(
                resp.json::<Value>()["message"],
                "it was edited since, look again"
            );
        }
        let now = view(&alex, hat).await["version"].clone();
        assert!(now.as_i64() > seen.as_i64(), "{key}: {now}");
        seen = now;
    }
    // a word about it isn't an edit
    act(&james, hat, "comment", json!({ "text": "please" }))
        .await
        .assert_status_ok();
    assert_eq!(view(&alex, hat).await["version"], seen);
    let v: Value = decide(&alex, hat, answer("todo", &seen)).await.json();
    assert_eq!(v["state"], "todo");
    // nor is what is done for it
    let mut anyway = answer("yes", &seen);
    anyway["anyway"] = json!(true);
    let v: Value = decide(&alex, hat, anyway).await.json();
    assert_eq!(v["state"], "approved");
}

/// A tent and a stove in one request, for `cents` in all.
fn camping(cents: i64) -> Value {
    let mut d = draft("Camping", cents);
    d["items"] = json!([
        { "title": " Tent ", "price_cents": 2_500, "link": "https://rei.test/tent" },
        { "title": "Stove", "link": " " },
    ]);
    d
}

#[tokio::test]
async fn test_a_request_can_be_for_a_few_things() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let asked: Value = post(&james, "/api/requests", camping(4_000)).await.json();
    let trip = id(&asked);
    let both = json!([
        { "title": "Tent", "price_cents": 2_500, "link": "https://rei.test/tent" },
        { "title": "Stove", "price_cents": null, "link": null },
    ]);
    assert_eq!(asked["items"], both);
    // the price is what's decided on, whatever they come to
    assert_eq!(asked["price_cents"], 4_000);
    assert_eq!(home(&alex).await["decide"][0]["items"], both);
    assert_eq!(notes(&alex).await[0]["title"], "James asked for Camping");
    // sent twice, it's the same one, and with other things it isn't
    let twice: Value = post(&james, "/api/requests", camping(4_000)).await.json();
    assert_eq!(id(&twice), trip);
    let mut other = camping(4_000);
    other["items"][1]["title"] = json!("Lamp");
    let other: Value = post(&james, "/api/requests", other).await.json();
    assert_ne!(id(&other), trip);
    let hat = ask(&james, "hat", 2_000).await;
    assert_eq!(hat["items"], Value::Null);

    for (items, why) in [
        (
            json!([{ "title": "Tent" }]),
            "a request lists 2 to 20 items, or none when it's for one thing",
        ),
        (
            json!([{ "title": "Tent" }, { "title": "" }]),
            "each item must be 1-120 characters",
        ),
        (
            json!([{ "title": "Tent" }, { "title": "Stove", "link": "javascript:alert(1)" }]),
            "link must be a web address starting with https://",
        ),
    ] {
        let mut bad = camping(4_000);
        bad["items"] = items;
        let resp = post(&james, "/api/requests", bad).await;
        resp.assert_status(StatusCode::BAD_REQUEST);
        assert_eq!(resp.json::<Value>()["message"], why);
    }

    // an edit that doesn't say keeps them, and the history has what they were
    let v: Value = act(&james, trip, "edit", draft("Camping trip", 4_000))
        .await
        .json();
    assert_eq!(v["items"], both);
    assert_eq!(v["events"][1]["data"]["changes"][0]["field"], "title");
    let seen = v["version"].clone();
    let mut less = draft("Tent", 2_500);
    less["items"] = json!([]);
    let v: Value = act(&james, trip, "edit", less).await.json();
    assert_eq!(v["items"], Value::Null);
    let changes = v["events"][2]["data"]["changes"].as_array().unwrap();
    assert_eq!(
        changes.last().unwrap(),
        &json!({ "field": "items", "from": [
            { "title": "Tent", "price_cents": 2_500 }, { "title": "Stove", "price_cents": null }] })
    );
    assert_ne!(v["version"], seen);
    act(&james, trip, "edit", camping(4_000))
        .await
        .assert_status_ok();

    // asked again it's for the same things, unless it says otherwise
    decide(&alex, trip, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    let again: Value = act(&james, trip, "again", json!({})).await.json();
    assert_eq!(again["items"], both);
    // found by any of them
    for (q, found) in [("stove", 1), ("stove%20camping", 1), ("stove%20hat", 0)] {
        let v: Value = james.get(&format!("/api/history?q={q}")).await.json();
        assert_eq!(v["requests"].as_array().unwrap().len(), found, "{q}");
    }
    let copy = everything(&james).await;
    assert_eq!(copy["requests"][0]["items"][0]["title"], "Tent");
}

#[tokio::test]
async fn test_a_yes_once_things_are_done_is_taken_back_by_an_edit() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let pan = id(&ask(&james, "pan", 2_000).await);
    yes_once(&alex, pan, &["sell a pan", "clean the stove"], false).await;
    mark(&james, pan, 0, true).await.assert_status_ok();
    notes(&alex).await;

    // the same again is no change
    let v: Value = act(&james, pan, "edit", draft("pan", 2_000)).await.json();
    assert_eq!(v["state"], "todo");
    assert!(notes(&alex).await.is_empty());

    let v: Value = act(&james, pan, "edit", draft("big pan", 2_000))
        .await
        .json();
    assert_eq!(v["state"], "waiting");
    let edited = v["events"].as_array().unwrap().last().unwrap();
    assert_eq!(edited["data"]["was"], "todo");
    assert_eq!(edited["data"]["state"], "waiting");
    let n = notes(&alex).await;
    assert_eq!(titles(&json!(n)), ["James changed big pan"]);
    assert_eq!(
        n[0]["body"],
        "$20. Your yes was to what it was, so decide again."
    );
    assert_eq!(n[0]["decide"]["price"], "$20");
    assert_eq!(titles(&home(&alex).await["decide"]), ["big pan"]);
    // what was left is off the list, so doing it can't bring the yes back
    assert_eq!(todos(&v), [("sell a pan", true)]);

    // at a price that sleeps on it, it does before alex decides again
    yes_once(&alex, pan, &["clean the stove"], false).await;
    notes(&alex).await;
    let v: Value = act(&james, pan, "edit", draft("big pan", 21_000))
        .await
        .json();
    assert_eq!(v["state"], "cooling");
    let n = notes(&alex).await;
    assert_eq!(
        n[0]["body"],
        "$210. Your yes was to what it was. It waits before you decide."
    );
    assert_eq!(n[0]["decide"], Value::Null);
}

#[tokio::test]
async fn test_a_parked_request_can_be_edited_and_stays_parked() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let hat = id(&ask(&james, "hat", 2_000).await);
    let parked: Value = decide(&alex, hat, json!({ "decision": "later", "days": 7 }))
        .await
        .json();
    notes(&alex).await;
    let v: Value = act(&james, hat, "edit", draft("wool hat", 2_000))
        .await
        .json();
    assert_eq!(v["state"], "parked");
    assert_eq!(v["title"], "wool hat");
    assert_eq!(v["parked_until"], parked["parked_until"]);
    // a price with a longer wait than what's left keeps it parked for that
    let mut rules: Value = alex.get("/api/rules").await.json::<Value>()["partner"].clone();
    rules["tiers"] = json!([{ "floor_cents": 5_000, "wait_hours": 240 }]);
    post(&alex, "/api/rules", rules).await.assert_status_ok();
    let v: Value = act(&james, hat, "edit", draft("wool hat", 6_000))
        .await
        .json();
    assert_eq!(v["state"], "parked");
    assert_eq!(v["parked_until"], v["decide_after"]);
    assert!(v["parked_until"].as_str() > parked["parked_until"].as_str());
    assert!(notes(&alex).await.is_empty(), "alex put it off");

    // nothing with an answer or an end can be edited
    act(&james, hat, "withdraw", json!({}))
        .await
        .assert_status_ok();
    act(&james, hat, "edit", draft("cap", 6_000))
        .await
        .assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_a_short_approval_is_not_ending_at_once() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let mut rules: Value = alex.get("/api/rules").await.json::<Value>()["partner"].clone();
    rules["approval_days"] = json!(1);
    post(&alex, "/api/rules", rules).await.assert_status_ok();
    notes(&james).await;
    let hat = id(&ask(&james, "hat", 2_000).await);
    decide(&alex, hat, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    assert_eq!(notes(&james).await[0]["body"], "1 day to buy it.");
    assert_eq!(sweep(&state).await.total(), 0);
}

#[tokio::test]
async fn test_old_notifications_are_swept_seen_or_not() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    ask(&james, "hat", 2_000).await;
    ask(&james, "socks", 3_200).await;
    sqlx::query(
        "UPDATE notifications SET created = now() - interval '31 days'
         WHERE title = 'James asked for hat'",
    )
    .execute(&state.db)
    .await
    .unwrap();
    nod::sweep::cleanup(&state.db).await.unwrap();
    let left = notes(&alex).await;
    assert_eq!(left.len(), 1);
    assert_eq!(left[0]["title"], "James asked for socks");
}

#[tokio::test]
async fn test_kept_money_counts_each_chain_once() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let a = id(&ask(&james, "jacket", 15_000).await);
    let b = id(&ask(&james, "watch", 4_000).await);
    let c = id(&ask(&james, "hat", 2_000).await);
    act(&james, b, "withdraw", json!({}))
        .await
        .assert_status_ok();
    decide(&alex, a, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    decide(&alex, c, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    assert_eq!(home(&james).await["kept_year_cents"], 19_000);

    // asked again: the refused jacket no longer counts while the new one is open
    let again: Value = act(&james, a, "again", json!({})).await.json();
    assert_eq!(again["prior_id"], a);
    assert_eq!(again["state"], "cooling");
    act(&james, a, "again", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
    assert_eq!(home(&james).await["kept_year_cents"], 4_000);
    let v: Value = james.get(&format!("/api/requests/{a}")).await.json();
    assert_eq!(v["next_id"], again["id"]);
    // withdrawn again: the chain counts once, at the last request
    act(&james, id(&again), "withdraw", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(home(&james).await["kept_year_cents"], 19_000);

    // an approval left to run out counts at its approved amount
    exec(
        &state,
        "UPDATE requests SET approval_ends = now() + interval '1 day' WHERE id = $1",
        c,
    )
    .await;
    let s = sweep(&state).await;
    assert_eq!(s.ending, 1);
    let n = notes(&james).await;
    assert_eq!(
        n.last().unwrap()["title"],
        "Your approval for hat ends soon"
    );
    exec(
        &state,
        "UPDATE requests SET approval_ends = now() - interval '1 minute' WHERE id = $1",
        c,
    )
    .await;
    assert_eq!(sweep(&state).await.expired, 1);
    assert_eq!(home(&james).await["kept_year_cents"], 21_000);
    act(&james, c, "bought", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_asking_again_from_parked_withdraws_it() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let lens = id(&ask(&james, "lens", 4_900).await);
    decide(&alex, lens, json!({ "decision": "later", "days": 7 }))
        .await
        .assert_status_ok();
    let again: Value = act(&james, lens, "again", json!({})).await.json();
    assert_eq!(again["state"], "waiting");
    let v: Value = james.get(&format!("/api/requests/{lens}")).await.json();
    assert_eq!(v["state"], "withdrawn");
    // an open request can't be asked again
    act(&james, id(&again), "again", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_asking_again_can_change_the_request() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let kb = id(&ask(&james, "keyboard", 4_900).await);
    decide(&alex, kb, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    // the new price is the one checked, and a bad draft changes nothing
    for (cents, title) in [(900, "keyboard"), (3_000, "")] {
        act(&james, kb, "again", json!({ "draft": draft(title, cents) }))
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    }
    let v: Value = act(
        &james,
        kb,
        "again",
        json!({ "draft": draft("used keyboard", 6_000) }),
    )
    .await
    .json();
    assert_eq!(v["title"], "used keyboard");
    assert_eq!(v["price_cents"], 6_000);
    assert_eq!(v["prior_id"], kb);
    assert_eq!(v["state"], "cooling");
    let old: Value = james.get(&format!("/api/requests/{kb}")).await.json();
    assert_eq!(old["title"], "keyboard");
}

#[tokio::test]
async fn test_a_notification_to_decide_carries_what_its_buttons_need() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    // the price is the one now, not the one the notification was written at
    let hat = id(&ask(&james, "hat", 2_000).await);
    act(&james, hat, "edit", draft("hat", 2_550))
        .await
        .assert_status_ok();
    let n = notes(&alex).await;
    assert_eq!(n[0]["body"], "$20");
    let version = view(&alex, hat).await["version"].clone();
    assert!(version.is_i64());
    assert_eq!(
        n[0]["decide"],
        json!({ "price_cents": 2_550, "every": null, "price": "$25.50", "version": version })
    );
    assert!(n[0].get("price_cents").is_none());
    assert!(n[0].get("version").is_none());
    let v: Value = decide(
        &alex,
        hat,
        json!({ "decision": "yes", "price_cents": n[0]["decide"]["price_cents"] }),
    )
    .await
    .json();
    assert_eq!(v["state"], "approved");
    // news isn't a question
    assert!(notes(&james).await[0].get("decide").is_none());

    // nor is a request decided before the notification was fetched
    let socks = id(&ask(&james, "socks", 3_200).await);
    decide(&alex, socks, json!({ "decision": "later", "days": 7 }))
        .await
        .assert_status_ok();
    let n = notes(&alex).await;
    assert_eq!(n[0]["title"], "James asked for socks");
    assert!(n[0].get("decide").is_none());
    // back from later, only the approver gets buttons
    exec(
        &state,
        "UPDATE requests SET parked_until = now() - interval '1 minute' WHERE id = $1",
        socks,
    )
    .await;
    sweep(&state).await;
    assert!(notes(&alex).await[0]["decide"].is_object());
    let n = notes(&james).await;
    assert_eq!(n.last().unwrap()["title"], "Still want socks?");
    assert!(n.last().unwrap().get("decide").is_none());
}

#[tokio::test]
async fn test_a_notification_says_yes_only_to_what_it_names() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    // something else by the time it's fetched, which it doesn't say
    let socks = id(&ask(&james, "socks", 3_200).await);
    act(&james, socks, "edit", draft("boots", 3_200))
        .await
        .assert_status_ok();
    let n = notes(&alex).await;
    assert_eq!(n[0]["title"], "James asked for socks");
    assert!(n[0].get("decide").is_none(), "{}", n[0]);

    // or by the time its button is tapped
    let hat = id(&ask(&james, "hat", 2_000).await);
    let mut yes = notes(&alex).await[0]["decide"].clone();
    yes["decision"] = json!("yes");
    act(&james, hat, "edit", draft("boat", 2_000))
        .await
        .assert_status_ok();
    let resp = decide(&alex, hat, yes).await;
    resp.assert_status(StatusCode::CONFLICT);
    assert_eq!(code(&resp), "changed");
    assert_eq!(view(&alex, hat).await["state"], "waiting");
}

#[tokio::test]
async fn test_a_nudge_waits_two_days_each_time() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let hat = id(&ask(&james, "hat", 2_000).await);
    notes(&alex).await;
    let early = act(&james, hat, "nudge", json!({})).await;
    early.assert_status(StatusCode::CONFLICT);
    assert_eq!(code(&early), "too_soon");
    let days_pass = || async {
        exec(
            &state,
            "UPDATE request_events SET at = at - interval '49 hours' WHERE request_id = $1",
            hat,
        )
        .await
    };
    days_pass().await;
    act(&alex, hat, "nudge", json!({}))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    let v: Value = act(&james, hat, "nudge", json!({})).await.json();
    assert_eq!(v["events"][1]["kind"], "nudged");
    let n = notes(&alex).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["title"], "James is still waiting on hat");
    assert_eq!(n[0]["decide"]["price"], "$20");
    // and again only after two more days
    act(&james, hat, "nudge", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
    days_pass().await;
    act(&james, hat, "nudge", json!({}))
        .await
        .assert_status_ok();
    // only the requester sees when, and only while it waits
    let seen = |server: &TestServer| {
        let req = server.get(&format!("/api/requests/{hat}"));
        async move { req.await.json::<Value>()["nudge_after"].clone() }
    };
    assert!(seen(&james).await.is_string());
    assert_eq!(seen(&alex).await, Value::Null);
    decide(&alex, hat, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    assert_eq!(seen(&james).await, Value::Null);
    act(&james, hat, "nudge", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_the_approver_hears_what_was_bought_and_for_how_much() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    for (title, actual, body) in [
        ("hat", 2_000, "$20"),
        ("cap", 1_850, "$18.50, approved at $20."),
    ] {
        let r = id(&ask(&james, title, 2_000).await);
        decide(&alex, r, json!({ "decision": "yes" }))
            .await
            .assert_status_ok();
        notes(&alex).await;
        act(&james, r, "bought", json!({ "actual_cents": actual }))
            .await
            .assert_status_ok();
        let n = notes(&alex).await;
        assert_eq!(n.len(), 1);
        assert_eq!(n[0]["title"], format!("James bought {title}"));
        assert_eq!(n[0]["body"], body);
        assert_eq!(n[0]["url"], format!("/nod/r/{r}"));
    }
}

#[tokio::test]
async fn test_a_decision_can_be_taken_back() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let decided = |h: Value| -> Vec<String> {
        h["decided"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["title"].as_str().unwrap().to_string())
            .collect()
    };

    // a yes, before it's bought
    let hat = id(&ask(&james, "hat", 2_000).await);
    act(&alex, hat, "reopen", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
    decide(&alex, hat, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    assert_eq!(decided(home(&alex).await), ["hat"]);
    assert!(decided(home(&james).await).is_empty());
    act(&james, hat, "reopen", json!({}))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    notes(&james).await;
    let v: Value = act(&alex, hat, "reopen", json!({})).await.json();
    assert_eq!(v["state"], "waiting");
    assert_eq!(v["approved_cents"], Value::Null);
    assert_eq!(v["approval_ends"], Value::Null);
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex took back the yes to hat");
    assert_eq!(n[0]["body"], "Hold off on buying it for now.");
    act(&james, hat, "bought", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);

    // a not now
    decide(&alex, hat, json!({ "decision": "later", "days": 30 }))
        .await
        .assert_status_ok();
    let v: Value = act(&alex, hat, "reopen", json!({})).await.json();
    assert_eq!(v["state"], "waiting");
    assert_eq!(v["parked_until"], Value::Null);
    // once bought there is nothing to take back
    decide(&alex, hat, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(&james, hat, "bought", json!({}))
        .await
        .assert_status_ok();
    act(&alex, hat, "reopen", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
    assert!(decided(home(&alex).await).is_empty());

    // a no said while it cooled goes back to cooling, and stops counting as
    // not spent
    let tv = id(&ask(&james, "tv", 43_000).await);
    decide(&alex, tv, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    assert_eq!(home(&james).await["kept_year_cents"], 43_000);
    let v: Value = act(&alex, tv, "reopen", json!({})).await.json();
    assert_eq!(v["state"], "cooling");
    assert_eq!(home(&james).await["kept_year_cents"], 0);
    assert_eq!(
        v["events"].as_array().unwrap().last().unwrap()["data"]["from"],
        "refused"
    );

    // a no already asked again is settled, and an old one leaves the list
    decide(&alex, tv, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    assert_eq!(decided(home(&alex).await), ["tv"]);
    exec(
        &state,
        "UPDATE requests SET ended_at = now() - interval '8 days' WHERE id = $1",
        tv,
    )
    .await;
    assert!(decided(home(&alex).await).is_empty());
    act(&james, tv, "again", json!({})).await.assert_status_ok();
    act(&alex, tv, "reopen", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
}

/// `partner`'s yes to `req` once `todos` are done, which they check or not.
async fn yes_once(partner: &TestServer, req: i64, todos: &[&str], check: bool) -> Value {
    let body = json!({ "decision": "todo", "todos": todos, "check": check });
    let resp = decide(partner, req, body).await;
    resp.assert_status_ok();
    resp.json()
}

/// Mark the `n`th to-do of `req` as done, or not after all.
async fn mark(server: &TestServer, req: i64, n: usize, done: bool) -> TestResponse {
    let todo = view(server, req).await["todos"][n]["id"].clone();
    act(server, req, "todo", json!({ "todo": todo, "done": done })).await
}

/// What of `req` had to be done first, and whether it is.
fn todos(req: &Value) -> Vec<(&str, bool)> {
    let list = req["todos"].as_array().unwrap();
    list.iter()
        .map(|t| (t["what"].as_str().unwrap(), t["done"].as_bool().unwrap()))
        .collect()
}

#[tokio::test]
async fn test_a_yes_can_wait_for_things_to_be_done_and_checked() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let pan = id(&ask(&james, "pan", 2_000).await);
    assert_eq!(view(&james, pan).await["todos"], Value::Null);
    notes(&alex).await;
    let v = yes_once(&alex, pan, &["sell a pan", " clean the stove.", ""], true).await;
    assert_eq!(
        (&v["state"], &v["todo_check"]),
        (&json!("todo"), &json!(true))
    );
    assert_eq!(
        todos(&v),
        [("sell a pan", false), ("clean the stove.", false)]
    );
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex says yes to pan once these are done");
    assert_eq!(
        n[0]["body"],
        "sell a pan; clean the stove. Then Alex checks."
    );
    assert_eq!(titles(&home(&james).await["mine"]), ["pan"]);
    let h = home(&alex).await;
    assert_eq!(titles(&h["decide"]), [""; 0]);
    assert_eq!(titles(&h["decided"]), ["pan"]);
    assert_eq!(h["decided"][0]["state"], "todo");

    // it's for the one who asked to do
    mark(&alex, pan, 0, true)
        .await
        .assert_status(StatusCode::FORBIDDEN);
    let resp = act(&james, pan, "nudge", json!({})).await;
    resp.assert_status(StatusCode::CONFLICT);
    assert_eq!(
        resp.json::<Value>()["message"],
        "this request is waiting for something to be done first"
    );
    act(&james, pan, "bought", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);

    // the last one done asks alex to look, with the buttons to answer
    let v: Value = mark(&james, pan, 0, true).await.json();
    assert_eq!(v["state"], "todo");
    assert!(notes(&alex).await.is_empty());
    let v: Value = mark(&james, pan, 1, true).await.json();
    assert_eq!(v["state"], "waiting");
    let n = notes(&alex).await;
    assert_eq!(n[0]["title"], "James did what was asked for pan");
    assert_eq!(n[0]["body"], "$20. Check it, then decide.");
    assert_eq!(n[0]["decide"]["price"], "$20");
    assert_eq!(titles(&home(&alex).await["decide"]), ["pan"]);

    // taken back before alex answers, so the button's yes is out of date
    let v: Value = mark(&james, pan, 1, false).await.json();
    assert_eq!(v["state"], "todo");
    let late = decide(
        &alex,
        pan,
        json!({ "decision": "yes", "price_cents": 2_000 }),
    )
    .await;
    late.assert_status(StatusCode::CONFLICT);
    assert_eq!(code(&late), "changed");
    mark(&james, pan, 1, true).await.assert_status_ok();

    // alex looked, and it isn't
    let not_done = async |ids: Value| {
        let body = json!({ "todos": ids, "note": "still greasy" });
        act(&alex, pan, "not-done", body).await
    };
    let v = view(&alex, pan).await;
    let (sold, clean) = (&v["todos"][0]["id"], &v["todos"][1]["id"]);
    not_done(json!([]))
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    not_done(json!([clean, 999_999]))
        .await
        .assert_status(StatusCode::CONFLICT);
    let body = json!({ "todos": [sold] });
    act(&james, pan, "not-done", body)
        .await
        .assert_status(StatusCode::FORBIDDEN);
    notes(&james).await;
    let v: Value = not_done(json!([clean, clean])).await.json();
    assert_eq!(v["state"], "todo");
    assert_eq!(
        todos(&v),
        [("sell a pan", true), ("clean the stove.", false)]
    );
    assert_eq!(v["said"]["text"], "still greasy");
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex says something isn't done yet for pan");
    assert_eq!(n[0]["body"], "clean the stove. still greasy");
    not_done(json!([sold]))
        .await
        .assert_status(StatusCode::CONFLICT);

    // done, and checked
    mark(&james, pan, 1, true).await.assert_status_ok();
    let v: Value = decide(&alex, pan, json!({ "decision": "yes" }))
        .await
        .json();
    assert_eq!(v["state"], "approved");
    assert_eq!(
        todos(&v),
        [("sell a pan", true), ("clean the stove.", true)]
    );
    mark(&james, pan, 1, false)
        .await
        .assert_status(StatusCode::CONFLICT);
    let kinds: Vec<_> = v["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["kind"].as_str().unwrap())
        .collect();
    assert_eq!(
        kinds,
        ["asked", "todo", "done", "done", "undone", "done", "not_done", "done", "approved"]
    );
    let copy = everything(&james).await;
    assert_eq!(copy["requests"][0]["todos"][0]["what"], "sell a pan");
}

#[tokio::test]
async fn test_a_yes_can_come_by_itself_once_things_are_done() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let pan = id(&ask(&james, "pan", 2_000).await);
    notes(&alex).await;
    yes_once(&alex, pan, &["sell a pan"], false).await;
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex says yes to pan once this is done");
    assert_eq!(n[0]["body"], "sell a pan. Then it's approved.");
    let v: Value = mark(&james, pan, 0, true).await.json();
    assert_eq!(v["state"], "approved");
    assert_eq!(v["approved_cents"], 2_000);
    assert_eq!(approved_for(&state, pan).await, 14);
    assert_eq!(v["decided_by"]["name"], "Alex");
    let last = v["events"].as_array().unwrap().last().unwrap();
    assert_eq!(
        (&last["kind"], &last["by"]),
        (&json!("approved"), &json!("Alex"))
    );
    assert_eq!(last["data"]["todos_done"], true);
    let n = notes(&alex).await;
    assert_eq!(n.len(), 1);
    assert_eq!(
        n[0]["title"],
        "James did what was asked, so pan is approved"
    );
    assert_eq!(n[0]["body"], "$20. 14 days to buy it.");
    assert!(n[0].get("decide").is_none());
    // a phone that never heard back sends it again
    mark(&james, pan, 0, true).await.assert_status_ok();
    assert!(notes(&alex).await.is_empty());

    // a yes that was taken back doesn't come again by marking it again
    act(&alex, pan, "reopen", json!({}))
        .await
        .assert_status_ok();
    mark(&james, pan, 0, false)
        .await
        .assert_status(StatusCode::CONFLICT);
    // and once alex found it wasn't done, alex checks
    let done = view(&alex, pan).await["todos"][0]["id"].clone();
    let v: Value = act(&alex, pan, "not-done", json!({ "todos": [done] }))
        .await
        .json();
    assert_eq!(
        (&v["state"], &v["todo_check"]),
        (&json!("todo"), &json!(true))
    );
    let v: Value = mark(&james, pan, 0, true).await.json();
    assert_eq!(v["state"], "waiting");

    // a subscription is started, and what alex picked goes on without alex
    let gym = ask_every(&james, "gym", 300, "month").await;
    let mug = id(&ask(&james, "mug", 2_000).await);
    yes_once(&alex, gym, &["run once"], false).await;
    yes_once(&alex, mug, &["wash the others"], false).await;
    notes(&alex).await;
    mark(&james, gym, 0, true).await.assert_status_ok();
    assert_eq!(
        notes(&alex).await[0]["body"],
        "$3 a month, $36 a year. 14 days to start it."
    );
    leave(&alex, "password2").await.assert_status_ok();
    let v: Value = mark(&james, mug, 0, true).await.json();
    assert_eq!(v["state"], "approved");
    assert_eq!(v["decided_by"]["name"], "Alex");
}

#[tokio::test]
async fn test_what_a_yes_waits_for_can_change() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let pan = id(&ask(&james, "pan", 2_000).await);
    let many: Vec<String> = (0..11).map(|n| format!("thing {n}")).collect();
    for bad in [
        json!([]),
        json!([" "]),
        json!(many),
        json!(["x".repeat(121)]),
    ] {
        decide(&alex, pan, json!({ "decision": "todo", "todos": bad }))
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    }
    let stale = json!({ "decision": "todo", "todos": ["a"], "price_cents": 1_900 });
    let resp = decide(&alex, pan, stale).await;
    assert_eq!(code(&resp), "changed");
    // alex checks unless they say otherwise
    let v: Value = decide(
        &alex,
        pan,
        json!({ "decision": "todo", "todos": ["a", "b"] }),
    )
    .await
    .json();
    assert_eq!(v["todo_check"], true);

    // what stays on the list stays done
    let b = v["todos"][1]["id"].clone();
    mark(&james, pan, 0, true).await.assert_status_ok();
    notes(&james).await;
    let v = yes_once(&alex, pan, &["c", "a"], true).await;
    assert_eq!(todos(&v), [("a", true), ("c", false)]);
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex changed what to do before pan");
    // one that went meanwhile can't be marked
    let gone = act(&james, pan, "todo", json!({ "todo": b, "done": true })).await;
    gone.assert_status(StatusCode::CONFLICT);
    assert_eq!(
        gone.json::<Value>()["message"],
        "the list changed, look again"
    );
    // the same list again says nothing
    let events = v["events"].as_array().unwrap().len();
    let v = yes_once(&alex, pan, &["a", "c"], true).await;
    assert_eq!(v["events"].as_array().unwrap().len(), events);
    assert!(notes(&james).await.is_empty());
    let body = json!({ "decision": "todo", "todos": ["a"] });
    let resp = decide(&alex, pan, body).await;
    resp.assert_status(StatusCode::BAD_REQUEST);
    assert_eq!(todos(&view(&alex, pan).await).len(), 2);

    // a yes anyway leaves what was done, and taking it back too
    let body = json!({ "decision": "yes", "anyway": true });
    let v: Value = decide(&alex, pan, body).await.json();
    assert_eq!(v["state"], "approved");
    assert_eq!(todos(&v), [("a", true)]);
    let last = v["events"].as_array().unwrap().last().unwrap();
    assert_eq!(last["data"]["anyway"], true);
    act(&alex, pan, "reopen", json!({}))
        .await
        .assert_status_ok();

    // a new list for one that waits starts over
    let v = yes_once(&alex, pan, &["a"], true).await;
    assert_eq!(todos(&v), [("a", false)]);
    notes(&james).await;
    let v: Value = act(&alex, pan, "reopen", json!({})).await.json();
    assert_eq!(
        (&v["state"], &v["todos"]),
        (&json!("waiting"), &Value::Null)
    );
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex took back the yes to pan");
    assert_eq!(n[0]["body"], "There's nothing to do for it for now.");

    // decided otherwise, bought by alex and not after all, or let go
    for (body, then) in [
        (json!({ "decision": "later", "days": 7 }), "parked"),
        (json!({ "decision": "no" }), "refused"),
    ] {
        yes_once(&alex, pan, &["a"], true).await;
        let v: Value = decide(&alex, pan, body).await.json();
        assert_eq!((&v["state"], &v["todos"]), (&json!(then), &Value::Null));
        act(&alex, pan, "reopen", json!({}))
            .await
            .assert_status_ok();
    }
    yes_once(&alex, pan, &["a"], true).await;
    act(&alex, pan, "buy-for", json!({}))
        .await
        .assert_status_ok();
    let v: Value = act(&alex, pan, "not-bought", json!({})).await.json();
    assert_eq!(v["state"], "todo");
    let v: Value = act(&james, pan, "withdraw", json!({})).await.json();
    assert_eq!(v["state"], "withdrawn");
    mark(&james, pan, 0, true)
        .await
        .assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_rules_are_set_by_the_partner_and_listed() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let r: Value = james.get("/api/rules").await.json();
    assert_eq!(r["mine"]["ask_over_cents"], 1_000);
    assert_eq!(r["mine"]["allowance_cents"], Value::Null);
    assert_eq!(r["partner"]["approval_days"], 14);

    // Alex sets James's rules
    let mut rules = r["mine"].clone();
    rules["ask_over_cents"] = json!(2_000);
    rules["allowance_cents"] = json!(20_000);
    rules["tiers"] = json!([{ "floor_cents": 3_000, "wait_hours": 48 }]);
    let resp: Value = post(&alex, "/api/rules", rules.clone()).await.json();
    assert_eq!(resp["changes"].as_array().unwrap().len(), 3);
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex changed your rules");
    assert_eq!(n[0]["url"], "/nod/settings");
    let r: Value = james.get("/api/rules").await.json();
    assert_eq!(r["mine"]["ask_over_cents"], 2_000);
    assert_eq!(r["mine_text"]["tiers"], "2 days from $30");
    assert_eq!(r["changes"][0]["by"], "Alex");
    // Alex's own rules did not move
    let r: Value = alex.get("/api/rules").await.json();
    assert_eq!(r["mine"]["ask_over_cents"], 1_000);
    // the same rules again change nothing
    let resp: Value = post(&alex, "/api/rules", rules.clone()).await.json();
    assert!(resp["changes"].as_array().unwrap().is_empty());

    rules["slack_pct"] = json!(500);
    post(&alex, "/api/rules", rules)
        .await
        .assert_status(StatusCode::BAD_REQUEST);

    // the new rules apply to new requests
    let v = ask(&james, "socks", 3_200).await;
    assert_eq!(v["state"], "cooling");
    post(&james, "/api/requests", draft("gum", 2_000))
        .await
        .assert_status(StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn test_either_changes_what_each_ones_purchases_are_sorted_into() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let lists = async |server: &TestServer| {
        let v: Value = server.get("/api/rules").await.json();
        v["categories"].clone()
    };
    let before = lists(&james).await;
    assert_eq!(before["mine"], json!(nod::categories::DEFAULTS));
    assert_eq!(before["partner"], before["mine"]);

    let lens = id(&ask(&james, "lens", 2_000).await);
    let theirs = id(&ask(&alex, "phone", 2_000).await);
    let gum = json!({ "title": "gum", "price_cents": 300, "category": "tech" });
    post(&james, "/api/small-buys", gum)
        .await
        .assert_status_ok();
    notes(&alex).await;
    notes(&james).await;

    // his own, which he isn't told about, and neither is alex
    let body = json!({ "add": ["garden"], "remove": ["media"],
                       "rename": [{ "from": "tech", "to": "Cameras" }] });
    let v: Value = post(&james, "/api/categories", body).await.json();
    let mine = json!([
        "clothes",
        "Cameras",
        "hobby",
        "home",
        "books",
        "food and drink",
        "health",
        "other",
        "garden"
    ]);
    assert_eq!(v["categories"]["mine"], mine);
    assert_eq!(v["categories"]["partner"], before["partner"]);
    assert_eq!(lists(&alex).await["partner"], mine);
    assert!(notes(&james).await.is_empty() && notes(&alex).await.is_empty());
    // what he had in it went along, and alex's stayed
    assert_eq!(view(&james, lens).await["category"], "Cameras");
    assert_eq!(view(&james, theirs).await["category"], "tech");
    let bought: Value = james.get("/api/history").await.json();
    assert_eq!(bought["small_buys"][0]["category"], "Cameras");

    // alex changes his, and he hears what changed
    let body = json!({ "who": "partner", "add": ["bikes"], "remove": ["cameras"] });
    post(&alex, "/api/categories", body)
        .await
        .assert_status_ok();
    let n = notes(&james).await;
    assert_eq!(titles(&json!(n)), ["Alex changed your categories"]);
    assert_eq!(n[0]["body"], "added bikes; removed Cameras");
    assert_eq!(n[0]["url"], "/nod/settings");
    assert!(notes(&alex).await.is_empty());

    // a request keeps the one it was in, and new ones pick from the list
    let mut d = draft("wide lens", 2_000);
    d["category"] = json!("Cameras");
    let v: Value = act(&james, lens, "edit", d.clone()).await.json();
    assert_eq!(v["category"], "Cameras");
    for path in ["/api/requests", "/api/small-buys"] {
        d["price_cents"] = json!(if path == "/api/requests" { 2_000 } else { 200 });
        let resp = post(&james, path, d.clone()).await;
        resp.assert_status(StatusCode::BAD_REQUEST);
        let why = resp.json::<Value>()["message"].clone();
        let why = why.as_str().unwrap();
        assert!(
            why.starts_with("category must be one of: clothes, hobby,"),
            "{why}"
        );
    }
    d["title"] = json!("rack");
    d["price_cents"] = json!(2_000);
    d["category"] = json!(" Bikes ");
    let v: Value = post(&james, "/api/requests", d).await.json();
    assert_eq!(v["category"], "bikes");

    for (body, status) in [
        (json!({ "who": "james", "add": ["a"] }), 400),
        (json!({ "add": ["Hobby"] }), 400),
        (json!({ "add": [""] }), 400),
        (json!({ "remove": ["cameras"] }), 409),
        (json!({ "rename": [{ "from": "tech", "to": "gear" }] }), 409),
    ] {
        let resp = post(&james, "/api/categories", body.clone()).await;
        assert_eq!(resp.status_code().as_u16(), status, "{body}");
    }
    // nothing to change, and nobody told
    post(&alex, "/api/categories", json!({ "who": "partner" }))
        .await
        .assert_status_ok();
    assert!(notes(&james).await.is_empty());
    let copy = everything(&james).await;
    assert_eq!(copy["you"]["categories"], lists(&james).await["mine"]);

    // someone on their own has a list, and nobody else's
    let sam = client(&state);
    create_household(&sam, "sam", "Sam").await;
    assert_eq!(lists(&sam).await["partner"], Value::Null);
    post(&sam, "/api/categories", json!({ "add": ["garden"] }))
        .await
        .assert_status_ok();
    let resp = post(&sam, "/api/categories", json!({ "who": "partner" })).await;
    assert!(resp.status_code().is_client_error());
}

#[tokio::test]
async fn test_two_who_change_the_same_categories_both_count() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let (a, b) = tokio::join!(
        post(&james, "/api/categories", json!({ "add": ["garden"] })),
        post(
            &alex,
            "/api/categories",
            json!({ "who": "partner", "add": ["bikes"], "remove": ["media"] })
        ),
    );
    a.assert_status_ok();
    b.assert_status_ok();
    let v: Value = james.get("/api/rules").await.json();
    let mine = v["categories"]["mine"].as_array().unwrap();
    assert!(mine.contains(&json!("garden")) && mine.contains(&json!("bikes")));
    assert!(!mine.contains(&json!("media")));
}

#[tokio::test]
async fn test_small_buys_and_the_allowance() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let small = json!({ "title": "coffee", "price_cents": 650, "category": "food and drink" });
    let over = json!({ "title": "lunch", "price_cents": 1_500, "category": "food and drink" });
    let resp = post(&james, "/api/small-buys", over).await;
    resp.assert_status(StatusCode::BAD_REQUEST);
    assert_eq!(code(&resp), "over");
    let logged: Value = post(&james, "/api/small-buys", small).await.json();
    assert_eq!(home(&james).await["allowance"], Value::Null);

    let mut rules: Value = alex.get("/api/rules").await.json::<Value>()["partner"].clone();
    rules["allowance_cents"] = json!(20_000);
    post(&alex, "/api/rules", rules).await.assert_status_ok();
    let socks = id(&ask(&james, "socks", 3_200).await);
    decide(&alex, socks, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    // approved and not bought yet is told apart from spent
    let a = home(&james).await["allowance"].clone();
    assert_eq!(a["spent_cents"], 650);
    assert_eq!(a["open_cents"], 3_200);
    act(&james, socks, "bought", json!({ "actual_cents": 3_000 }))
        .await
        .assert_status_ok();
    let h = home(&james).await;
    assert_eq!(h["allowance"]["cents"], 20_000);
    assert_eq!(h["allowance"]["spent_cents"], 3_650);
    assert_eq!(h["allowance"]["open_cents"], 0);
    assert_eq!(home(&alex).await["partner_allowance"]["spent_cents"], 3_650);
    // the ask form and a request's page show it too, to either member
    let r: Value = james.get("/api/rules").await.json();
    assert_eq!(r["allowance"]["spent_cents"], 3_650);
    let hat = id(&ask(&james, "hat", 2_000).await);
    let v: Value = alex.get(&format!("/api/requests/{hat}")).await.json();
    assert_eq!(v["allowance"]["spent_cents"], 3_650);
    assert_eq!(v["to_decide"], 1);
    let v: Value = james.get(&format!("/api/requests/{hat}")).await.json();
    assert_eq!(v["allowance"]["cents"], 20_000);
    assert_eq!(v["to_decide"], 0);
    // the first thing any page loads has it, for the tab
    assert_eq!(alex.get("/api/me").await.json::<Value>()["to_decide"], 1);
    assert_eq!(james.get("/api/me").await.json::<Value>()["to_decide"], 0);

    let hist: Value = alex.get("/api/history?who=partner").await.json();
    assert_eq!(hist["small_buys"][0]["title"], "coffee");
    assert_eq!(hist["requests"][0]["title"], "socks");
    post(
        &alex,
        &format!("/api/small-buys/{}/remove", id(&logged)),
        json!({}),
    )
    .await
    .assert_status(StatusCode::NOT_FOUND);
    post(
        &james,
        &format!("/api/small-buys/{}/remove", id(&logged)),
        json!({}),
    )
    .await
    .assert_status_ok();
    assert_eq!(home(&james).await["allowance"]["spent_cents"], 3_000);
}

#[tokio::test]
async fn test_the_purchase_limit_counts_what_was_bought_in_its_period() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    assert_eq!(home(&james).await["buys"], Value::Null);
    let mut rules: Value = alex.get("/api/rules").await.json::<Value>()["partner"].clone();
    assert_eq!(rules["buy_limit"], Value::Null);
    rules["buy_limit"] = json!({ "count": 2, "period": "week" });
    let resp: Value = post(&alex, "/api/rules", rules.clone()).await.json();
    assert_eq!(
        resp["changes"],
        json!(["purchase limit 2 a week (was off)"])
    );
    for bad in [
        json!({ "count": 0, "period": "week" }),
        json!({ "count": 2, "period": "day" }),
    ] {
        let mut r = rules.clone();
        r["buy_limit"] = bad;
        assert!(post(&alex, "/api/rules", r)
            .await
            .status_code()
            .is_client_error());
    }

    // a request counts once bought, and a small buy when logged
    let hat = id(&ask(&james, "hat", 2_000).await);
    let count = |bought: i64, open: i64| json!({ "count": 2, "period": "week", "bought": bought, "open": open });
    let standing = |bought: i64| count(bought, 0);
    assert_eq!(home(&james).await["buys"], standing(0));
    decide(&alex, hat, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    assert_eq!(home(&james).await["buys"], count(0, 1));
    act(&james, hat, "bought", json!({}))
        .await
        .assert_status_ok();
    for title in ["coffee", "tea"] {
        post(
            &james,
            "/api/small-buys",
            json!({ "title": title, "price_cents": 650, "category": "food and drink" }),
        )
        .await
        .assert_status_ok();
    }
    assert_eq!(home(&james).await["buys"], standing(3));
    assert_eq!(home(&alex).await["partner_buys"], standing(3));
    assert_eq!(home(&alex).await["buys"], Value::Null);
    let r: Value = james.get("/api/rules").await.json();
    assert_eq!(r["buys"], standing(3));
    // past the limit it can still be asked for, and yes can still be said
    let socks = id(&ask(&james, "socks", 3_200).await);
    let v: Value = alex.get(&format!("/api/requests/{socks}")).await.json();
    assert_eq!(v["buys"], standing(3));
    decide(&alex, socks, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();

    // eight days ago is another week
    exec(
        &state,
        "UPDATE requests SET bought_at = now() - interval '8 days' WHERE id = $1",
        hat,
    )
    .await;
    assert_eq!(home(&james).await["buys"], count(2, 1));
    rules["buy_limit"] = Value::Null;
    post(&alex, "/api/rules", rules).await.assert_status_ok();
    assert_eq!(home(&james).await["buys"], Value::Null);
}

#[tokio::test]
async fn test_comments_reach_the_other_member() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let kb = id(&ask(&james, "keyboard", 18_000).await);
    act(&alex, kb, "comment", json!({ "text": " " }))
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    act(
        &alex,
        kb,
        "comment",
        json!({ "text": "Could you fix the spacebar?" }),
    )
    .await
    .assert_status_ok();
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex on keyboard");
    assert_eq!(n[0]["body"], "Could you fix the spacebar?");
    let v: Value = act(&james, kb, "comment", json!({ "text": "It's soldered." }))
        .await
        .json();
    let events = v["events"].as_array().unwrap();
    assert_eq!(events.last().unwrap()["by"], "James");
    assert_eq!(events.last().unwrap()["data"]["text"], "It's soldered.");
    assert_eq!(notes(&alex).await[0]["title"], "James on keyboard");
}

#[tokio::test]
async fn test_the_last_thing_said_comes_with_a_request() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let kb = id(&ask(&james, "keyboard", 4_900).await);
    let seen = |server: &TestServer| {
        let req = server.get(&format!("/api/requests/{kb}"));
        async move { req.await.json::<Value>() }
    };
    let v = seen(&james).await;
    assert_eq!(v["said"], Value::Null);
    assert_eq!(v["comments"], 0);
    act(
        &alex,
        kb,
        "comment",
        json!({ "text": "Is the old one dead?" }),
    )
    .await
    .assert_status_ok();
    let said = |mine: bool, by: &str, text: &str| json!({ "mine": mine, "by": by, "text": text });
    assert_eq!(
        home(&james).await["mine"][0]["said"],
        said(false, "Alex", "Is the old one dead?")
    );
    act(&james, kb, "comment", json!({ "text": "Very." }))
        .await
        .assert_status_ok();
    let card = home(&alex).await["decide"][0].clone();
    assert_eq!(card["said"], said(false, "James", "Very."));
    assert_eq!(card["comments"], 2);
    assert_eq!(seen(&james).await["said"], said(true, "James", "Very."));
    // a decision without a note says nothing, and one with a note does
    decide(&alex, kb, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    assert_eq!(seen(&james).await["said"], said(true, "James", "Very."));
    act(&alex, kb, "reopen", json!({})).await.assert_status_ok();
    decide(
        &alex,
        kb,
        json!({ "decision": "no", "note": "after the holidays" }),
    )
    .await
    .assert_status_ok();
    let v = seen(&james).await;
    assert_eq!(v["said"], said(false, "Alex", "after the holidays"));
    assert_eq!(v["comments"], 2, "a note isn't a comment");
}

#[tokio::test]
async fn test_what_ended_lately_stays_on_the_requesters_home() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let ended = |h: Value| -> Vec<String> {
        h["ended"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["title"].as_str().unwrap().to_string())
            .collect()
    };
    let hat = id(&ask(&james, "hat", 2_000).await);
    let cap = id(&ask(&james, "cap", 2_000).await);
    let bag = id(&ask(&james, "bag", 2_000).await);
    for (r, decision) in [(hat, "no"), (cap, "yes")] {
        decide(&alex, r, json!({ "decision": decision }))
            .await
            .assert_status_ok();
    }
    // James did this one
    act(&james, bag, "withdraw", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(ended(home(&james).await), ["hat"]);
    assert!(ended(home(&alex).await).is_empty());
    exec(
        &state,
        "UPDATE requests SET approval_ends = now() - interval '1 minute' WHERE id = $1",
        cap,
    )
    .await;
    sweep(&state).await;
    assert_eq!(ended(home(&james).await), ["cap", "hat"]);
    // not once it's asked again, nor after a week
    act(&james, hat, "again", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(ended(home(&james).await), ["cap"]);
    exec(
        &state,
        "UPDATE requests SET ended_at = now() - interval '8 days' WHERE id = $1",
        cap,
    )
    .await;
    assert!(ended(home(&james).await).is_empty());
}

#[tokio::test]
async fn test_bought_by_mistake_can_be_taken_back_for_a_day() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let hat = id(&ask(&james, "hat", 2_000).await);
    act(&james, hat, "not-bought", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
    decide(&alex, hat, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(&james, hat, "bought", json!({}))
        .await
        .assert_status_ok();
    act(&alex, hat, "not-bought", json!({}))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    // even if the approval would have run out since
    exec(
        &state,
        "UPDATE requests SET approval_ends = now() - interval '1 minute' WHERE id = $1",
        hat,
    )
    .await;
    notes(&alex).await;
    let v: Value = act(&james, hat, "not-bought", json!({})).await.json();
    assert_eq!(v["state"], "approved");
    assert_eq!(v["approved_cents"], 2_000);
    for gone in ["actual_cents", "bought_at", "ended_at"] {
        assert_eq!(v[gone], Value::Null, "{gone}");
    }
    assert_eq!(
        v["events"].as_array().unwrap().last().unwrap()["kind"],
        "not_bought"
    );
    let n = notes(&alex).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["title"], "James hasn't bought hat after all");
    assert_eq!(sweep(&state).await.expired, 0);

    act(&james, hat, "bought", json!({}))
        .await
        .assert_status_ok();
    exec(
        &state,
        "UPDATE requests SET ended_at = now() - interval '25 hours' WHERE id = $1",
        hat,
    )
    .await;
    let late = act(&james, hat, "not-bought", json!({})).await;
    late.assert_status(StatusCode::CONFLICT);
    assert_eq!(
        late.json::<Value>()["message"],
        "that was marked bought over a day ago; mark it returned instead"
    );
}

#[tokio::test]
async fn test_a_returned_purchase_no_longer_counts_as_spent() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let mut rules: Value = alex.get("/api/rules").await.json::<Value>()["partner"].clone();
    rules["allowance_cents"] = json!(20_000);
    rules["buy_limit"] = json!({ "count": 2, "period": "year" });
    post(&alex, "/api/rules", rules).await.assert_status_ok();
    let hat = id(&ask(&james, "hat", 2_000).await);
    act(&james, hat, "returned", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
    decide(&alex, hat, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(&james, hat, "bought", json!({ "actual_cents": 1_850 }))
        .await
        .assert_status_ok();
    let h = home(&james).await;
    assert_eq!(h["allowance"]["spent_cents"], 1_850);
    assert_eq!(h["buys"]["bought"], 1);
    assert_eq!(h["kept_year_cents"], 0);

    act(&alex, hat, "returned", json!({}))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    notes(&alex).await;
    let v: Value = act(&james, hat, "returned", json!({})).await.json();
    assert_eq!(v["state"], "returned");
    assert_eq!(v["actual_cents"], 1_850);
    let last = v["events"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["kind"], "returned");
    assert_eq!(last["data"]["actual_cents"], 1_850);
    let n = notes(&alex).await;
    assert_eq!(n[0]["title"], "James returned hat");
    assert_eq!(n[0]["body"], "$18.50 back.");
    let h = home(&james).await;
    assert_eq!(h["allowance"]["spent_cents"], 0);
    assert_eq!(h["buys"]["bought"], 0);
    assert_eq!(h["kept_year_cents"], 1_850);

    // it ended, so it's in the history and was approved, and is done with
    let hist: Value = james.get("/api/history").await.json();
    assert_eq!(hist["requests"][0]["state"], "returned");
    let stats: Value = james.get("/api/stats").await.json();
    let months = stats["mine"]["months"].as_array().unwrap();
    let sum = |field: &str| -> i64 { months.iter().map(|m| m[field].as_i64().unwrap()).sum() };
    assert_eq!(sum("approved"), 1);
    assert_eq!(sum("bought_cents"), 0);
    assert_eq!(sum("kept_cents"), 1_850);
    for what in ["returned", "not-bought", "again", "withdraw"] {
        act(&james, hat, what, json!({}))
            .await
            .assert_status(StatusCode::CONFLICT);
    }
    exec(
        &state,
        "UPDATE requests SET bought_at = now() - interval '31 days' WHERE id = $1",
        hat,
    )
    .await;
    assert_eq!(sweep(&state).await.worth, 0);
}

/// The day in New York that a time in an answer is on.
fn day_of(at: &Value) -> String {
    let at: jiff::Timestamp = at.as_str().unwrap().parse().unwrap();
    let tz = jiff::tz::TimeZone::get("America/New_York").unwrap();
    at.to_zoned_datetime(tz).date().to_string()
}

/// Today plus `days` as notifications say it: `Jan 16`.
fn day_words(days: i64) -> String {
    let day: jiff::civil::Date = day(days).parse().unwrap();
    day.strftime("%b %-d").to_string()
}

const ASKED_LONG_AGO: &str =
    "UPDATE requests SET asked_at = now() - interval '40 days' WHERE id = $1";

#[tokio::test]
async fn test_a_purchase_can_be_marked_days_after_it() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    limited(&james, &alex).await;
    let hat = id(&ask(&james, "hat", 2_000).await);
    let cap = id(&ask(&james, "cap", 2_000).await);
    exec(&state, ASKED_LONG_AGO, hat).await;
    for (r, decision) in [(hat, "yes"), (cap, "no")] {
        decide(&alex, r, json!({ "decision": decision }))
            .await
            .assert_status_ok();
    }
    for (bad, why) in [
        (day(1), "the day it was bought can't be after today"),
        (
            day(-41),
            &*format!("the day it was bought can be from {} on", day_words(-40)),
        ),
        (
            "last week".to_string(),
            "the day it was bought must be a date like 2027-01-31",
        ),
    ] {
        let resp = act(&james, hat, "bought", json!({ "bought_on": bad })).await;
        resp.assert_status(StatusCode::BAD_REQUEST);
        assert_eq!(resp.json::<Value>()["message"], *why);
    }
    let long_ago = json!({ "actual_cents": 1_900, "bought_on": day(-35) });
    let v: Value = act(&james, hat, "bought", long_ago.clone()).await.json();
    assert_eq!(v["state"], "bought");
    assert_eq!(day_of(&v["bought_at"]), day(-35));
    assert_eq!(day_of(&v["ended_at"]), day(0));
    let last = |v: &Value| v["events"].as_array().unwrap().last().unwrap()["data"].clone();
    assert_eq!(last(&v)["on"], day(-35));

    // it's spent in the month it was bought in, and that's where the history
    // has it
    assert_eq!(home(&james).await["allowance"]["spent_cents"], 0);
    let stats: Value = james.get("/api/stats").await.json();
    let months = stats["mine"]["months"].as_array().unwrap();
    let then = months.iter().find(|m| m["month"] == day(-35)[..7]).unwrap();
    assert_eq!(
        (&then["bought_cents"], &then["approved"]),
        (&json!(1_900), &json!(1))
    );
    let hist: Value = james.get("/api/history").await.json();
    assert_eq!(titles(&hist["requests"]), ["cap", "hat"]);

    // for a day after it was marked, it can be unmarked
    let v: Value = act(&james, hat, "not-bought", json!({})).await.json();
    assert_eq!(v["state"], "approved");

    // the same for what is bought for someone
    let v: Value = act(&alex, hat, "buy-for", long_ago).await.json();
    assert_eq!(day_of(&v["bought_at"]), day(-35));
    assert_eq!(last(&v)["on"], day(-35));
    assert_eq!(titles(&home(&james).await["bought_for"]), ["hat"]);
    // among what was decided lately, as it was marked just now
    assert_eq!(titles(&home(&alex).await["decided"]), ["hat", "cap"]);
    act(&alex, hat, "not-bought", json!({}))
        .await
        .assert_status_ok();

    // a day it was asked on, before the hour it was
    let mug = id(&ask(&james, "mug", 2_000).await);
    let evening = "UPDATE requests SET asked_at = ((now() AT TIME ZONE 'America/New_York')::date
             - 1 + time '20:00') AT TIME ZONE 'America/New_York' WHERE id = $1";
    exec(&state, evening, mug).await;
    let v: Value = act(&alex, mug, "buy-for", json!({ "bought_on": day(-1) }))
        .await
        .json();
    assert_eq!(v["bought_at"], v["asked_at"]);
}

#[tokio::test]
async fn test_a_subscription_replaced_by_an_earlier_purchase_can_go_on_again() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let sub = subscribed(&state, &james, &alex, 1_500).await;
    let card = json!({ "draft": draft("a year of Netflix", 4_000) });
    let card = id(&act(&james, sub, "again", card).await.json());
    exec(&state, ASKED_LONG_AGO, card).await;
    decide(&alex, card, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(&james, card, "bought", json!({ "bought_on": day(-2) }))
        .await
        .assert_status_ok();
    let old = view(&james, sub).await;
    assert!(old["cancelled_at"].is_string());
    assert_eq!(old["can_resume"], false, "another took its place");
    act(&james, card, "not-bought", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(view(&james, sub).await["cancelled_at"], Value::Null);

    // when a subscription starts is said by its first payment
    let gym = ask_every(&james, "gym", 1_500, "month").await;
    exec(
        &state,
        "UPDATE requests SET state = 'waiting' WHERE id = $1",
        gym,
    )
    .await;
    decide(&alex, gym, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(&james, gym, "bought", json!({ "bought_on": day(0) }))
        .await
        .assert_status(StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn test_what_a_purchase_cost_and_when_can_be_put_right() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    limited(&james, &alex).await;
    let hat = id(&ask(&james, "hat", 2_000).await);
    exec(&state, ASKED_LONG_AGO, hat).await;
    let price = |cents: i64| json!({ "actual_cents": cents });
    act(&james, hat, "correct", price(1_900))
        .await
        .assert_status(StatusCode::CONFLICT);
    decide(&alex, hat, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(&james, hat, "bought", json!({}))
        .await
        .assert_status_ok();
    notes(&james).await;
    notes(&alex).await;
    act(&alex, hat, "correct", price(1_900))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    for bad in [price(0), json!({ "bought_on": day(1) })] {
        act(&james, hat, "correct", bad)
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    }

    // what it is already is no correction
    let before = view(&james, hat).await;
    for same in [
        json!({}),
        json!({ "actual_cents": 2_000, "bought_on": day(0) }),
        json!({ "bought_on": " " }),
    ] {
        let v: Value = act(&james, hat, "correct", same).await.json();
        assert_eq!(v, before);
    }
    assert!(notes(&alex).await.is_empty());

    // however long ago it was marked
    exec(
        &state,
        "UPDATE requests SET ended_at = now() - interval '3 days' WHERE id = $1",
        hat,
    )
    .await;
    let v: Value = act(&james, hat, "correct", price(2_150)).await.json();
    assert_eq!(v["actual_cents"], 2_150);
    assert_eq!(v["bought_at"], before["bought_at"]);
    let last = v["events"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["kind"], "corrected");
    assert_eq!(last["by"], "James");
    assert_eq!(
        last["data"],
        json!({ "from_cents": 2_000, "actual_cents": 2_150 })
    );
    let said = |n: Vec<Value>| -> Vec<(String, String)> {
        let text = |n: &Value, k: &str| n[k].as_str().unwrap().to_string();
        n.iter()
            .map(|n| (text(n, "title"), text(n, "body")))
            .collect()
    };
    let one = |title: &str, body: &str| vec![(title.to_string(), body.to_string())];
    assert_eq!(
        said(notes(&alex).await),
        one("James corrected what hat cost", "$21.50, not $20.")
    );
    assert_eq!(home(&james).await["allowance"]["spent_cents"], 2_150);

    // it's what was paid, so it can be over what was approved, and says so
    let both = json!({ "actual_cents": 3_000, "bought_on": day(-35) });
    let v: Value = act(&james, hat, "correct", both).await.json();
    assert_eq!(day_of(&v["bought_at"]), day(-35));
    let last = v["events"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(
        last["data"],
        json!({ "from_cents": 2_150, "actual_cents": 3_000, "from_day": day(0), "day": day(-35) })
    );
    assert_eq!(
        said(notes(&alex).await),
        one(
            "James corrected what hat cost",
            &format!(
                "$30, not $21.50. Bought {}, not {}. You approved $20.",
                day_words(-35),
                day_words(0)
            )
        )
    );
    assert_eq!(home(&james).await["allowance"]["spent_cents"], 0);
    act(&james, hat, "correct", json!({ "bought_on": day(-34) }))
        .await
        .assert_status_ok();
    assert_eq!(
        said(notes(&alex).await),
        one(
            "James corrected when hat was bought",
            &format!("Bought {}, not {}.", day_words(-34), day_words(-35))
        )
    );
    act(&james, hat, "returned", json!({}))
        .await
        .assert_status_ok();
    act(&james, hat, "correct", price(1_900))
        .await
        .assert_status(StatusCode::CONFLICT);

    // of what was bought for someone, by whoever bought it
    let mug = id(&ask(&james, "mug", 2_000).await);
    act(&alex, mug, "buy-for", json!({}))
        .await
        .assert_status_ok();
    notes(&james).await;
    act(&james, mug, "correct", price(1_900))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    act(&alex, mug, "correct", price(9_900))
        .await
        .assert_status_ok();
    assert_eq!(
        said(notes(&james).await),
        one("Alex corrected what mug cost", "$99, not $20.")
    );
    assert_eq!(home(&alex).await["allowance"]["spent_cents"], 9_900);

    // a subscription has its own way
    let sub = subscribed(&state, &james, &alex, 1_500).await;
    act(&james, sub, "correct", price(1_400))
        .await
        .assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_a_small_buy_can_be_changed_and_of_another_day() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let small = |more: Value| {
        with(
            json!({ "title": "coffee", "price_cents": 650, "category": "food and drink" }),
            more,
        )
    };
    for bad in [day(1), day(-32)] {
        post(&james, "/api/small-buys", small(json!({ "on": bad })))
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    }
    post(&james, "/api/small-buys", small(json!({ "on": day(0) })))
        .await
        .assert_status_ok();
    let old = small(json!({ "title": "tea", "on": day(-31) }));
    let tea = id(&post(&james, "/api/small-buys", old).await.json());
    let list = async || james.get("/api/history").await.json::<Value>()["small_buys"].clone();
    let shown = list().await;
    assert_eq!(titles(&shown), ["coffee", "tea"]);
    assert_eq!(day_of(&shown[0]["at"]), day(0));
    assert_eq!(day_of(&shown[1]["at"]), day(-31));

    let path = format!("/api/small-buys/{tea}/edit");
    let edit = async |body: Value| post(&james, &path, body).await;
    post(&alex, &path, json!({ "title": "mine" }))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    for bad in [
        json!({ "title": " " }),
        json!({ "price_cents": 0 }),
        json!({ "category": "boats" }),
        json!({ "on": day(-40) }),
    ] {
        edit(bad).await.assert_status(StatusCode::BAD_REQUEST);
    }
    let over = edit(json!({ "price_cents": 1_001 })).await;
    over.assert_status(StatusCode::BAD_REQUEST);
    assert_eq!(code(&over), "over");
    assert_eq!(list().await, shown, "nothing changed");

    edit(json!({ "price_cents": 700 })).await.assert_status_ok();
    let tea_now = list().await[1].clone();
    assert_eq!(
        tea_now,
        with(shown[1].clone(), json!({ "price_cents": 700 }))
    );
    edit(json!({ "title": "green tea", "category": "Health", "on": day(-2) }))
        .await
        .assert_status_ok();
    let tea_now = list().await[1].clone();
    assert_eq!(tea_now["title"], "green tea");
    assert_eq!(tea_now["category"], "health");
    assert_eq!(day_of(&tea_now["at"]), day(-2));

    // what it has stays, whatever became of the rules, the list, and the date
    let mut rules: Value = alex.get("/api/rules").await.json::<Value>()["partner"].clone();
    rules["ask_over_cents"] = json!(500);
    post(&alex, "/api/rules", rules).await.assert_status_ok();
    post(&james, "/api/categories", json!({ "remove": ["health"] }))
        .await
        .assert_status_ok();
    exec(
        &state,
        "UPDATE small_buys SET at = at - interval '60 days' WHERE id = $1",
        tea,
    )
    .await;
    let was = list().await[1].clone();
    let same = json!({ "title": "matcha", "price_cents": 700, "category": "health",
                       "on": day_of(&was["at"]) });
    edit(same).await.assert_status_ok();
    assert_eq!(
        list().await[1],
        with(was, json!({ "title": "matcha" })),
        "to the minute"
    );
    // less than it was is fine too, and more isn't
    edit(json!({ "price_cents": 600 })).await.assert_status_ok();
    let more = edit(json!({ "price_cents": 601 })).await;
    assert_eq!(code(&more), "over");
}

#[tokio::test]
async fn test_the_payments_behind_the_stats_add_up_to_them() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let buy = async |title: &str, cents: i64, on: String| {
        let r = id(&ask(&james, title, cents).await);
        exec(&state, ASKED_LONG_AGO, r).await;
        decide(&alex, r, json!({ "decision": "yes" }))
            .await
            .assert_status_ok();
        act(&james, r, "bought", json!({ "bought_on": on }))
            .await
            .assert_status_ok();
        r
    };
    let hat = buy("hat", 2_000, day(-35)).await;
    buy("socks", 3_200, day(0)).await;
    let mug = id(&ask(&james, "mug", 2_500).await);
    act(&alex, mug, "buy-for", json!({}))
        .await
        .assert_status_ok();
    // rated, which costs nobody anything
    act(&james, mug, "worth", json!({ "rating": 5 }))
        .await
        .assert_status_ok();
    let sub = subscribed(&state, &james, &alex, 1_500).await;
    exec(&state, DUE, sub).await;
    assert_eq!(sweep(&state).await.renewed, 1);
    // a trial starts for nothing
    let trial = ask_every(&james, "gym", 1_100, "year").await;
    decide(&alex, trial, json!({ "decision": "yes", "every": "year" }))
        .await
        .assert_status_ok();
    act(&james, trial, "bought", json!({ "first_on": day(9) }))
        .await
        .assert_status_ok();
    for (who, title) in [(&james, "coffee"), (&alex, "gum")] {
        let small = json!({ "title": title, "price_cents": 650, "category": "food and drink" });
        post(who, "/api/small-buys", small).await.assert_status_ok();
    }
    let drone = id(&ask(&james, "drone", 4_000).await);
    decide(&alex, drone, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    let cloud = ask_every(&james, "cloud", 1_000, "month").await;
    act(&james, cloud, "withdraw", json!({}))
        .await
        .assert_status_ok();

    let spent = async |query: &str| {
        let resp = james.get(&format!("/api/spent?{query}")).await;
        resp.assert_status_ok();
        resp.json::<Value>()
    };
    let sum = |list: &Value| -> i64 {
        let list = list.as_array().unwrap();
        list.iter().map(|p| p["cents"].as_i64().unwrap()).sum()
    };
    let stats: Value = james.get("/api/stats").await.json();
    for (who, side) in [("me", "mine"), ("partner", "partner")] {
        for m in stats[side]["months"].as_array().unwrap() {
            let month = m["month"].as_str().unwrap();
            let p = spent(&format!("who={who}&month={month}")).await;
            let cents = m["bought_cents"].as_i64().unwrap() + m["small_cents"].as_i64().unwrap();
            assert_eq!(p["cents"], cents, "{who} {month}");
            assert_eq!(sum(&p["payments"]), cents, "{who} {month}");
            assert_eq!(p["kept_cents"], m["kept_cents"], "{who} {month}");
            assert_eq!(p["kept_cents"], sum(&p["kept"]), "{who} {month}");
            assert_eq!(p["month"], month);
        }
        for c in stats[side]["categories"].as_array().unwrap() {
            let name = c["category"].as_str().unwrap().replace(' ', "%20");
            let p = spent(&format!("who={who}&category={name}")).await;
            assert_eq!(p["cents"], c["spent_cents"], "{who} {name}");
            assert_eq!(sum(&p["payments"]), c["spent_cents"], "{who} {name}");
            assert_eq!((&p["month"], &p["kept"]), (&Value::Null, &Value::Null));
        }
    }

    // this month without saying which, the latest first
    let p = spent("").await;
    assert_eq!(p["month"], day(0)[..7]);
    let is = |p: &Value| {
        let text = |k: &str| p[k].as_str().unwrap().to_string();
        (text("title"), text("kind"))
    };
    let mut all: Vec<_> = p["payments"].as_array().unwrap().iter().map(is).collect();
    all.sort();
    let expect = [
        ("Netflix", "bought"),
        ("Netflix", "renewal"),
        ("coffee", "small"),
        ("socks", "bought"),
    ];
    assert_eq!(all, expect.map(|(t, k)| (t.to_string(), k.to_string())));
    assert_eq!(p["payments"][0]["title"], "coffee");
    assert_eq!((&p["count"], &p["more"]), (&json!(4), &json!(false)));
    assert_eq!(titles(&p["kept"]), ["cloud", "drone"]);
    let theirs = spent("who=partner").await["payments"].clone();
    assert_eq!(theirs[1]["title"], "mug");
    assert_eq!(theirs[1]["for"], "James");
    assert_eq!(theirs[1]["id"], mug);
    let then = spent(&format!("month={}&category=tech", &day(-35)[..7])).await;
    assert_eq!(then["payments"][0]["id"], hat);
    assert_eq!(then["payments"][0]["for"], Value::Null);
    assert_eq!(then["kept"], Value::Null);

    // a few of many still say how many and how much there are
    let few = spent("rows=1").await;
    assert_eq!(few["payments"].as_array().unwrap().len(), 1);
    assert_eq!(few["kept"].as_array().unwrap().len(), 1);
    assert_eq!((&few["cents"], &few["count"]), (&p["cents"], &json!(4)));
    assert_eq!(few["kept_cents"], p["kept_cents"]);
    assert_eq!(few["more"], true);
    for bad in ["month=december", "month=2026-13", "who=sam"] {
        james
            .get(&format!("/api/spent?{bad}"))
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    }
    client(&state)
        .get("/api/spent")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
}

/// What `server` bought without asking, with `more` said of it.
fn unasked(title: &str, cents: i64, more: Value) -> Value {
    with(
        json!({ "title": title, "price_cents": cents, "category": "home" }),
        more,
    )
}

async fn record(server: &TestServer, body: Value) -> TestResponse {
    post(server, "/api/requests/record", body).await
}

/// The title and body of each of these notifications.
fn said(notes: &[Value]) -> Vec<(&str, &str)> {
    notes
        .iter()
        .map(|n| (n["title"].as_str().unwrap(), n["body"].as_str().unwrap()))
        .collect()
}

#[tokio::test]
async fn test_what_was_bought_without_asking_is_recorded_and_told() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    limited(&james, &alex).await;
    notes(&james).await;
    notes(&alex).await;
    let tent = want(&james, json!({ "title": "Tent" })).await;
    for (more, why) in [
        (json!({ "title": " " }), "title must be 1-"),
        (json!({ "price_cents": 0 }), "price must be from"),
        (json!({ "category": "boats" }), "category must be one of"),
        (json!({ "link": "javascript:alert(1)" }), "link must"),
        (
            json!({ "bought_on": day(1) }),
            "the day it was bought can't be after today",
        ),
        (
            json!({ "bought_on": day(-32) }),
            "the day it was bought can be from",
        ),
        (
            json!({ "next_on": day(3) }),
            "only a subscription has a next payment",
        ),
        (json!({ "every": "week" }), "how often it's paid must be"),
    ] {
        let resp = record(&james, unasked("Tent", 15_000, more)).await;
        resp.assert_status(StatusCode::BAD_REQUEST);
        assert_eq!(code(&resp), "invalid");
        let message = resp.json::<Value>()["message"].to_string();
        assert!(message.contains(why), "{message}");
    }
    // one that never had to be asked for is a small buy
    let resp = record(&james, unasked("gum", 1_000, json!({}))).await;
    assert_eq!(code(&resp), "small");
    client(&state)
        .post("/api/requests/record")
        .json(&unasked("Tent", 15_000, json!({})))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    assert!(notes(&alex).await.is_empty());

    let body = unasked(
        "Tent",
        15_000,
        json!({ "bought_on": day(-2), "why": "The last one there.", "want": tent }),
    );
    let resp = record(&james, body.clone()).await;
    resp.assert_status_ok();
    let v: Value = resp.json();
    let r = id(&v);
    assert_eq!(
        (&v["state"], &v["unasked"]),
        (&json!("bought"), &json!(true))
    );
    assert_eq!(v["why"], "The last one there.");
    assert_eq!((&v["use"], &v["checked"]), (&Value::Null, &Value::Null));
    assert_eq!(v["actual_cents"], 15_000);
    assert_eq!(v["approved_cents"], Value::Null);
    assert_eq!(day_of(&v["bought_at"]), day(-2));
    assert_eq!(v["events"].as_array().unwrap().len(), 1);
    assert_eq!(v["events"][0]["kind"], "recorded");
    assert_eq!(v["events"][0]["data"]["on"], day(-2));
    assert!(wants(&james).await.is_empty(), "it's off the list");
    // sent again by a phone that didn't hear back
    assert_eq!(id(&record(&james, body.clone()).await.json()), r);
    let n = notes(&alex).await;
    assert_eq!(n[0]["kind"], "recorded");
    assert_eq!(n[0]["decide"], Value::Null, "there's nothing to decide");
    let told = format!("$150, {}. The last one there.", day_words(-2));
    assert_eq!(said(&n), [("James bought Tent without asking", &*told)]);
    assert!(notes(&james).await.is_empty());

    // it's spent as any purchase is, and asked for nowhere
    assert_eq!(home(&james).await["mine"], json!([]));
    let h = home(&alex).await;
    assert_eq!(titles(&h["partner_unasked"]), ["Tent"]);
    assert_eq!((&h["decide"], &h["decided"]), (&json!([]), &json!([])));
    assert_eq!(home(&james).await["partner_unasked"], json!([]));
    let stats: Value = alex.get("/api/stats").await.json();
    let months = stats["partner"]["months"].as_array().unwrap();
    let sum = |k: &str| months.iter().map(|m| m[k].as_i64().unwrap()).sum::<i64>();
    assert_eq!(
        (sum("bought_cents"), sum("unasked"), sum("approved")),
        (15_000, 1, 0)
    );
    let month = format!("/api/spent?who=partner&month={}", &day(-2)[..7]);
    let spent: Value = alex.get(&month).await.json();
    assert_eq!(spent["payments"][0]["unasked"], true);
    ask(&james, "hat", 2_000).await;
    for (outcome, there) in [("unasked", true), ("bought", true), ("withdrawn", false)] {
        let path = format!("/api/history?who=partner&outcome={outcome}");
        let v: Value = alex.get(&path).await.json();
        assert_eq!(titles(&v["requests"]) == ["Tent"], there, "{outcome}");
    }

    // it can be put right, from as long before it was recorded
    act(&james, r, "correct", json!({ "bought_on": day(-32) }))
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    let fix = json!({ "bought_on": day(-31), "actual_cents": 16_000 });
    let v: Value = act(&james, r, "correct", fix).await.json();
    assert_eq!(day_of(&v["bought_at"]), day(-31));
    let n = notes(&alex).await;
    let fixed = n.last().unwrap()["body"].as_str().unwrap();
    assert!(fixed.starts_with("$160, not $150."), "{fixed}");

    // for a day it can be gone as if it never was, by whoever recorded it
    act(&alex, r, "not-bought", json!({}))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    let v: Value = act(&james, r, "not-bought", json!({})).await.json();
    assert_eq!(v, json!({ "removed": true }));
    james
        .get(&format!("/api/requests/{r}"))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    assert_eq!(home(&james).await["buys"]["bought"], 0);
    assert_eq!(
        said(&notes(&alex).await),
        [(
            "James hasn't bought Tent after all",
            "It was marked as bought without asking."
        )]
    );

    // after that it's returned, which isn't money saved by asking
    let r = id(&record(&james, unasked("Lamp", 5_000, json!({})))
        .await
        .json());
    assert_eq!(
        said(&notes(&alex).await),
        [("James bought Lamp without asking", "$50.")]
    );
    // bought today, so in the year that the limit counts
    assert_eq!(home(&james).await["buys"]["bought"], 1);
    let old = "UPDATE requests SET ended_at = now() - interval '25 hours' WHERE id = $1";
    exec(&state, old, r).await;
    let late = act(&james, r, "not-bought", json!({})).await;
    late.assert_status(StatusCode::CONFLICT);
    assert_eq!(
        late.json::<Value>()["message"],
        "that was marked bought over a day ago; mark it returned instead"
    );
    assert_eq!(home(&james).await["allowance"]["spent_cents"], 5_000);
    let v: Value = act(&james, r, "returned", json!({})).await.json();
    assert_eq!(v["state"], "returned");
    let h = home(&james).await;
    assert_eq!(h["allowance"]["spent_cents"], 0);
    assert_eq!(h["kept_year_cents"], 0);
}

#[tokio::test]
async fn test_one_taken_back_before_the_partner_heard_of_it_says_nothing() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    notes(&alex).await;
    quiet_from_now(&alex, -60, 60).await;
    let r = id(&record(&james, unasked("Lamp", 5_000, json!({})))
        .await
        .json());
    act(&james, r, "not-bought", json!({}))
        .await
        .assert_status_ok();
    let held: i64 = sqlx::query_scalar("SELECT count(*) FROM notifications WHERE NOT seen")
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(held, 0);
}

#[tokio::test]
async fn test_a_subscription_they_already_had_counts_from_its_next_payment() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    limited(&james, &alex).await;
    notes(&alex).await;
    assert_eq!(home(&james).await["start"]["subs_added"], false);
    let music = |more: Value| {
        with(
            unasked("Music", 500, json!({ "every": "month", "next_on": day(9) })),
            more,
        )
    };
    for more in [
        json!({ "next_on": null }),
        json!({ "next_on": day(0) }),
        json!({ "next_on": day(400) }),
        json!({ "bought_on": day(-3) }),
    ] {
        let resp = record(&james, music(more)).await;
        assert_eq!(code(&resp), "invalid");
    }
    // however little it is, as there's nothing to log it as instead
    let v: Value = record(&james, music(json!({}))).await.json();
    let r = id(&v);
    assert_eq!(
        (&v["state"], &v["unasked"]),
        (&json!("bought"), &json!(true))
    );
    assert_eq!(
        (&v["renews_on"], &v["renew_cents"]),
        (&json!(day(9)), &json!(500))
    );
    assert_eq!(
        (&v["paid_cents"], &v["actual_cents"]),
        (&json!(0), &json!(0))
    );
    assert_eq!(id(&record(&james, music(json!({}))).await.json()), r);
    // another account of the same thing is another
    let other = id(&record(&james, music(json!({ "next_on": day(12) })))
        .await
        .json());
    assert_ne!(other, r);
    act(&james, other, "not-bought", json!({}))
        .await
        .assert_status_ok();
    let told = format!(
        "They already had it. $5 a month, $60 a year. The next payment is {}.",
        day_words(9)
    );
    let n = notes(&alex).await;
    assert_eq!(
        said(&n)[0],
        ("James added Music to their subscriptions", &*told)
    );
    assert_eq!(
        said(&n)[1],
        (
            "James doesn't have Music after all",
            "It's off their subscriptions."
        )
    );

    // nothing is spent or bought yet, and it's no answer to anything
    let h = home(&james).await;
    assert_eq!(titles(&h["subs"]), ["Music"]);
    assert_eq!(
        h["start"]["subs_added"], true,
        "and there's more to begin with"
    );
    assert_eq!(h["allowance"]["spent_cents"], 0);
    assert_eq!(h["buys"]["bought"], 0);
    let h = home(&alex).await;
    assert_eq!(titles(&h["partner_subs"]), ["Music"]);
    assert_eq!(h["partner_unasked"], json!([]));
    let v: Value = james.get("/api/history?outcome=unasked").await.json();
    assert_eq!(v["requests"], json!([]));

    // then it renews as any does
    exec(&state, DUE, r).await;
    assert_eq!(home(&james).await["allowance"]["due_cents"], 500);
    assert_eq!(sweep(&state).await.renewed, 1);
    let h = home(&james).await;
    assert_eq!(h["allowance"]["spent_cents"], 500);
    assert_eq!(h["buys"]["bought"], 0);
    let stats: Value = james.get("/api/stats").await.json();
    let month = stats["mine"]["months"].as_array().unwrap().last().unwrap();
    assert_eq!(
        (&month["bought_cents"], &month["unasked"]),
        (&json!(500), &json!(0))
    );
    assert_eq!(
        paid(&james).await,
        [format!("{},Music,subscription payment,home,,5.00", day(0))]
    );

    // the price goes by what it was added at, and it's cancelled as any is
    let over = act(&james, r, "change", json!({ "price_cents": 900 })).await;
    assert_eq!(code(&over), "over_slack");
    let message = over.json::<Value>()["message"].to_string();
    assert!(message.contains("the $5 it was added at"), "{message}");
    let old = "UPDATE requests SET ended_at = now() - interval '25 hours' WHERE id = $1";
    exec(&state, old, r).await;
    let late = act(&james, r, "not-bought", json!({})).await;
    assert_eq!(
        late.json::<Value>()["message"],
        "that was added over a day ago; mark it cancelled instead"
    );
    act(&james, r, "cancel", json!({})).await.assert_status_ok();
    assert_eq!(home(&james).await["subs"], json!([]));
}

/// Both members with a $200 allowance and 2 purchases a year.
async fn limited(james: &TestServer, alex: &TestServer) {
    for setter in [alex, james] {
        let mut rules: Value = setter.get("/api/rules").await.json::<Value>()["partner"].clone();
        rules["allowance_cents"] = json!(20_000);
        rules["buy_limit"] = json!({ "count": 2, "period": "year" });
        post(setter, "/api/rules", rules).await.assert_status_ok();
    }
}

#[tokio::test]
async fn test_what_the_approver_buys_counts_as_theirs() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    limited(&james, &alex).await;
    let hat = id(&ask(&james, "hat", 2_000).await);
    act(&james, hat, "buy-for", json!({}))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    act(&alex, hat, "buy-for", json!({ "actual_cents": 0 }))
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    let v = view(&alex, hat).await;
    assert_eq!(v["my_allowance"]["cents"], 20_000);
    assert_eq!(v["my_buys"]["bought"], 0);
    assert_eq!(view(&james, hat).await["my_allowance"], Value::Null);
    notes(&james).await;

    // well over the price asked for: the slack is for the requester
    let v: Value = act(&alex, hat, "buy-for", json!({ "actual_cents": 2_950 }))
        .await
        .json();
    assert_eq!(v["state"], "bought");
    assert_eq!(v["buyer"], "Alex");
    assert_eq!(v["actual_cents"], 2_950);
    let last = v["events"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["kind"], "bought_for");
    assert_eq!(last["by"], "Alex");
    let n = notes(&james).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["title"], "Alex bought hat for you");
    assert_eq!(n[0]["body"], "$29.50. It doesn't count as your spending.");
    assert_eq!(n[0]["url"], format!("/nod/r/{hat}"));

    // spent and counted by alex, and not by james
    let (h, a) = (home(&james).await, home(&alex).await);
    for (side, spent, bought) in [(&h, 0, 0), (&a, 2_950, 1)] {
        assert_eq!(side["allowance"]["spent_cents"], spent);
        assert_eq!(side["buys"]["bought"], bought);
    }
    assert_eq!(a["partner_allowance"]["spent_cents"], 0);
    assert_eq!(h["bought_for"][0]["title"], "hat");
    assert_eq!(h["mine"], json!([]));
    assert_eq!(a["decided"][0]["title"], "hat");
    assert_eq!(a["bought_for"], json!([]));

    // the opinion of it is james's, and what it cost is alex's
    exec(
        &state,
        "UPDATE requests SET bought_at = now() - interval '31 days' WHERE id = $1",
        hat,
    )
    .await;
    act(&alex, hat, "worth", json!({ "rating": 1 }))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    act(&james, hat, "worth", json!({ "rating": 4 }))
        .await
        .assert_status_ok();
    let stats: Value = james.get("/api/stats").await.json();
    let of = |who: &str| stats[who]["categories"][0].clone();
    assert_eq!(of("mine")["spent_cents"], 0);
    assert_eq!(of("mine")["worth_avg"], 4.0);
    assert_eq!(of("partner")["spent_cents"], 2_950);
    assert_eq!(of("partner")["worth_n"], 0);
    let sum = |who: &str, field: &str| -> i64 {
        let months = stats[who]["months"].as_array().unwrap();
        months.iter().map(|m| m[field].as_i64().unwrap()).sum()
    };
    assert_eq!(sum("mine", "bought_cents"), 0);
    assert_eq!(sum("partner", "bought_cents"), 2_950);
    assert_eq!(sum("mine", "approved"), 1);

    // in james's history as asked for, and in alex's as bought for him
    let hist = |who: &'static str| {
        let server = &alex;
        async move {
            server
                .get(&format!("/api/history?who={who}"))
                .await
                .json::<Value>()
        }
    };
    let (own, partner) = (hist("me").await, hist("partner").await);
    assert_eq!(own["requests"], json!([]));
    assert_eq!(own["bought_for"][0]["title"], "hat");
    assert_eq!(partner["requests"][0]["buyer"], "Alex");
    assert_eq!(partner["bought_for"], json!([]));

    // returning it is up to whoever paid
    act(&james, hat, "returned", json!({}))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    act(&alex, hat, "returned", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(notes(&james).await[0]["title"], "Alex returned hat");
    assert_eq!(home(&alex).await["buys"]["bought"], 0);
}

#[tokio::test]
async fn test_what_the_approver_buys_is_in_their_recap() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let hat = id(&ask(&james, "hat", 2_000).await);
    act(&alex, hat, "buy-for", json!({}))
        .await
        .assert_status_ok();
    exec(
        &state,
        "UPDATE requests SET bought_at = '2030-03-10T12:00:00Z' WHERE id = $1",
        hat,
    )
    .await;
    notes(&james).await;
    notes(&alex).await;
    let now = "2030-04-01T13:00:00Z".parse().unwrap();
    assert_eq!(nod::sweep::recaps(&state.db, now).await.unwrap(), 1);
    let n = notes(&alex).await;
    assert_eq!(n[0]["title"], "Your March: $20 spent");
    assert_eq!(n[0]["body"], "1 purchase.");
    assert!(notes(&james).await.is_empty());
}

#[tokio::test]
async fn test_what_the_approver_buys_can_be_undone_to_where_it_was() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    limited(&james, &alex).await;
    // one of each open state
    let waiting = id(&ask(&james, "hat", 2_000).await);
    let cooling = id(&ask(&james, "keyboard", 18_000).await);
    let parked = id(&ask(&james, "mug", 2_500).await);
    decide(&alex, parked, json!({ "decision": "later", "days": 7 }))
        .await
        .assert_status_ok();
    let approved = id(&ask(&james, "socks", 3_200).await);
    let up_to = json!({ "decision": "up_to", "amount_cents": 3_000 });
    decide(&alex, approved, up_to).await.assert_status_ok();
    for (req, was) in [
        (waiting, "waiting"),
        (cooling, "cooling"),
        (parked, "parked"),
        (approved, "approved"),
    ] {
        let before = view(&james, req).await;
        assert_eq!(before["state"], was);
        let v: Value = act(&alex, req, "buy-for", json!({})).await.json();
        assert_eq!(v["state"], "bought", "{was}");
        // without an amount it's the price asked for
        assert_eq!(v["actual_cents"], before["price_cents"], "{was}");
        act(&james, req, "not-bought", json!({}))
            .await
            .assert_status(StatusCode::FORBIDDEN);
        let v: Value = act(&alex, req, "not-bought", json!({})).await.json();
        for same in ["state", "approved_cents", "approval_ends", "parked_until"] {
            assert_eq!(v[same], before[same], "{was} {same}");
        }
        for gone in ["buyer_id", "actual_cents", "bought_at", "ended_at"] {
            assert_eq!(v[gone], Value::Null, "{was} {gone}");
        }
    }
    let a = home(&alex).await;
    assert_eq!(a["allowance"]["spent_cents"], 0);
    // james buying it himself after that counts as his
    act(&james, approved, "bought", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(home(&james).await["allowance"]["spent_cents"], 3_000);
    act(&alex, approved, "not-bought", json!({}))
        .await
        .assert_status(StatusCode::FORBIDDEN);

    // what has ended can't be bought, nor a subscription
    act(&james, waiting, "withdraw", json!({}))
        .await
        .assert_status_ok();
    for ended in [waiting, approved] {
        act(&alex, ended, "buy-for", json!({}))
            .await
            .assert_status(StatusCode::CONFLICT);
    }
    let gym = ask_every(&james, "gym", 1_500, "month").await;
    act(&alex, gym, "buy-for", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_worth_it_is_asked_a_month_after_buying() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let shell = id(&ask(&james, "rain shell", 4_900).await);
    decide(&alex, shell, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(&james, shell, "bought", json!({}))
        .await
        .assert_status_ok();
    assert!(home(&james).await["worth_due"]
        .as_array()
        .unwrap()
        .is_empty());
    assert_eq!(
        notes(&james).await[0]["title"],
        "Alex said yes to rain shell"
    );
    exec(
        &state,
        "UPDATE requests SET bought_at = now() - interval '31 days' WHERE id = $1",
        shell,
    )
    .await;
    assert_eq!(sweep(&state).await.worth, 1);
    assert_eq!(notes(&james).await[0]["title"], "Worth it? rain shell");
    assert_eq!(home(&james).await["worth_due"][0]["id"], shell);
    act(&alex, shell, "worth", json!({ "rating": 4 }))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    act(&james, shell, "worth", json!({ "rating": 6 }))
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    let v: Value = act(
        &james,
        shell,
        "worth",
        json!({ "rating": 4, "note": "dry" }),
    )
    .await
    .json();
    assert_eq!(v["worth_rating"], 4);
    act(&james, shell, "worth", json!({ "dismiss": true }))
        .await
        .assert_status(StatusCode::CONFLICT);
    assert!(home(&james).await["worth_due"]
        .as_array()
        .unwrap()
        .is_empty());
    let stats: Value = james.get("/api/stats").await.json();
    let months = stats["mine"]["months"].as_array().unwrap();
    assert_eq!(months.len(), 12);
    assert_eq!(
        stats["mine"]["categories"][0]["worth_avg"].as_f64(),
        Some(4.0)
    );
    assert_eq!(stats["mine"]["categories"][0]["spent_cents"], 4_900);
    assert_eq!(stats["partner"]["months"].as_array().unwrap().len(), 12);
}

#[tokio::test]
async fn test_a_rating_can_change_or_be_taken_back() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let shell = id(&ask(&james, "rain shell", 4_900).await);
    decide(&alex, shell, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(&james, shell, "bought", json!({}))
        .await
        .assert_status_ok();
    exec(
        &state,
        "UPDATE requests SET bought_at = now() - interval '31 days' WHERE id = $1",
        shell,
    )
    .await;
    let due = |v: Value| v["worth_due"].as_array().unwrap().len();
    // skipped, asked again, and rated after being skipped
    for (body, left) in [
        (json!({ "dismiss": true }), 0),
        (json!({ "undo": true }), 1),
        (json!({ "dismiss": true }), 0),
        (json!({ "rating": 2, "note": "leaks" }), 0),
    ] {
        act(&james, shell, "worth", body).await.assert_status_ok();
        assert_eq!(due(home(&james).await), left);
    }
    let v: Value = act(&james, shell, "worth", json!({ "rating": 5 }))
        .await
        .json();
    assert_eq!(v["worth_rating"], 5);
    assert_eq!(v["worth_note"], Value::Null);
    assert_eq!(v["worth_dismissed"], false);
    act(&alex, shell, "worth", json!({ "undo": true }))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    let v: Value = act(&james, shell, "worth", json!({ "undo": true }))
        .await
        .json();
    assert_eq!(v["worth_rating"], Value::Null);
    assert_eq!(due(home(&james).await), 1);
    let kinds: Vec<&str> = v["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|e| e["kind"].as_str())
        .collect();
    // a skip and its undo leave no trace
    assert!(kinds.ends_with(&["bought", "worth", "worth", "unrated"]));
}

/// A request of James's, said to be used `use_freq`, that Alex approved and
/// James bought `days` ago for what it was asked for at.
async fn bought_ago(
    state: &State,
    (james, alex): (&TestServer, &TestServer),
    title: &str,
    use_freq: &str,
    days: i32,
) -> i64 {
    let mut d = draft(title, 4_900);
    d["use"] = json!(use_freq);
    let r = id(&post(james, "/api/requests", d).await.json());
    decide(alex, r, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(james, r, "bought", json!({})).await.assert_status_ok();
    let sql =
        format!("UPDATE requests SET bought_at = now() - interval '{days} days' WHERE id = $1");
    exec(state, &sql, r).await;
    r
}

#[tokio::test]
async fn test_how_often_its_used_is_asked_three_months_after_buying() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let us = (&james, &alex);
    let shell = bought_ago(&state, us, "rain shell", "weekly", 89).await;
    sweep(&state).await;
    notes(&james).await;
    assert_eq!(home(&james).await["use_due"], json!([]));
    exec(
        &state,
        "UPDATE requests SET bought_at = now() - interval '95 days' WHERE id = $1",
        shell,
    )
    .await;
    assert_eq!(sweep(&state).await.uses, 1);
    assert_eq!(sweep(&state).await.total(), 0);
    let note = notes(&james).await[0].clone();
    assert_eq!(
        (&note["title"], &note["body"], &note["kind"]),
        (
            &json!("How often do you use rain shell?"),
            &json!("You said weekly when you asked."),
            &json!("use")
        )
    );
    let due = async || titles(&home(&james).await["use_due"]).join(", ");
    assert_eq!(due().await, "rain shell");

    act(&alex, shell, "use", json!({ "used": "daily" }))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    for bad in [json!({}), json!({ "used": "hourly" })] {
        act(&james, shell, "use", bad)
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    }
    // what was paid over the uses in 95 days
    for (used, cents) in [
        ("daily", json!(52)),
        ("weekly", json!(377)),
        ("monthly", json!(1_633)),
        ("rarely", json!(4_900)),
        ("never", Value::Null),
    ] {
        let v: Value = act(&james, shell, "use", json!({ "used": used }))
            .await
            .json();
        assert_eq!((&v["used"], &v["use_cents"]), (&json!(used), &cents));
        assert_eq!(due().await, "", "{used}");
    }
    act(&james, shell, "use", json!({ "dismiss": true }))
        .await
        .assert_status(StatusCode::CONFLICT);
    let v: Value = act(&james, shell, "use", json!({ "undo": true }))
        .await
        .json();
    assert_eq!((&v["used"], &v["used_at"]), (&Value::Null, &Value::Null));
    assert_eq!(due().await, "rain shell");
    for (body, left) in [
        (json!({ "dismiss": true }), ""),
        (json!({ "undo": true }), "rain shell"),
        (json!({ "dismiss": true }), ""),
        (json!({ "used": "monthly" }), ""),
    ] {
        act(&james, shell, "use", body).await.assert_status_ok();
        assert_eq!(due().await, left);
    }
    // the partner sees the answer, and when it changed
    let v = view(&alex, shell).await;
    assert_eq!(v["used"], "monthly");
    let said: Vec<(&str, &Value)> = v["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| (e["kind"].as_str().unwrap(), &e["data"]))
        .collect();
    assert_eq!(
        said[said.len() - 3..],
        [
            ("used", &json!({ "used": "never", "expected": "weekly" })),
            ("unsaid", &json!({})),
            ("used", &json!({ "used": "monthly", "expected": "weekly" })),
        ]
    );
}

#[tokio::test]
async fn test_how_often_its_used_is_asked_only_of_what_was_said_to_be() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let us = (&james, &alex);
    // recorded without asking, paid again and again, and approved right away
    let found = json!({ "title": "chair", "price_cents": 9_000, "category": "home" });
    let chair = id(&record(&james, found).await.json());
    let sub = subscribed(&state, &james, &alex, 1_500).await;
    let mut small = draft("cable", 900);
    small["use"] = json!("");
    small["checked"] = json!("");
    small["approval"] = json!("auto");
    let cable = id(&post(&james, "/api/requests", small).await.json());
    act(&james, cable, "bought", json!({}))
        .await
        .assert_status_ok();
    run_sql(
        &state,
        "UPDATE requests SET bought_at = bought_at - interval '95 days'",
    )
    .await;
    // one answered before it's asked, and one that went back to the shop
    let hat = bought_ago(&state, us, "hat", "daily", 95).await;
    act(&james, hat, "use", json!({ "used": "daily" }))
        .await
        .assert_status_ok();
    let lamp = bought_ago(&state, us, "lamp", "daily", 95).await;
    act(&james, lamp, "returned", json!({}))
        .await
        .assert_status_ok();
    sweep(&state).await;
    let asked = notes(&james).await;
    assert!(asked.iter().all(|n| n["kind"] != "use"), "{asked:?}");
    assert_eq!(home(&james).await["use_due"], json!([]));
    for (r, status) in [
        (chair, StatusCode::CONFLICT),
        (sub, StatusCode::BAD_REQUEST),
        (cable, StatusCode::CONFLICT),
        (lamp, StatusCode::CONFLICT),
    ] {
        act(&james, r, "use", json!({ "used": "daily" }))
            .await
            .assert_status(status);
    }

    // what the partner bought for them is theirs to use, and not the partner's
    let mug = id(&ask(&james, "mug", 2_000).await);
    act(&alex, mug, "buy-for", json!({}))
        .await
        .assert_status_ok();
    exec(
        &state,
        "UPDATE requests SET bought_at = now() - interval '95 days' WHERE id = $1",
        mug,
    )
    .await;
    assert_eq!(sweep(&state).await.uses, 1);
    assert_eq!(titles(&home(&james).await["use_due"]), ["mug"]);
    assert_eq!(home(&alex).await["use_due"], json!([]));
    act(&alex, mug, "use", json!({ "used": "daily" }))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    act(&james, mug, "use", json!({ "used": "daily" }))
        .await
        .assert_status_ok();
    // not bought after all, there is no use of it
    act(&alex, mug, "not-bought", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(view(&james, mug).await["used"], Value::Null);
}

#[tokio::test]
async fn test_what_is_used_less_than_expected_is_said_of_the_next_one() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let us = (&james, &alex);
    let rules: Value = james.get("/api/rules").await.json();
    assert_eq!(rules["uses"], json!({}));
    let stats: Value = james.get("/api/stats").await.json();
    assert_eq!(stats["mine"]["uses"], Value::Null);
    for (title, expected, used) in [
        ("lamp", "weekly", "daily"),
        ("cable", "weekly", "weekly"),
        ("drone", "weekly", "rarely"),
        ("kite", "rarely", "never"),
        ("rope", "daily", "never"),
    ] {
        let r = bought_ago(&state, us, title, expected, 95).await;
        act(&james, r, "use", json!({ "used": used }))
            .await
            .assert_status_ok();
        if title == "rope" {
            act(&james, r, "returned", json!({}))
                .await
                .assert_status_ok();
        }
    }
    // bought before the stats begin
    let old = bought_ago(&state, us, "sled", "weekly", 500).await;
    act(&james, old, "use", json!({ "used": "never" }))
        .await
        .assert_status_ok();

    let hat = ask(&james, "hat", 2_000).await;
    assert_eq!(hat["uses"], json!({ "n": 5, "less": 3 }));
    let card = home(&alex).await["decide"][0].clone();
    assert_eq!(card["uses"], json!({ "n": 5, "less": 3 }));
    // there is nothing left to compare once it's bought
    assert_eq!(view(&james, old).await["uses"], Value::Null);
    let rules: Value = james.get("/api/rules").await.json();
    assert_eq!(rules["uses"], json!({ "tech": { "n": 5, "less": 3 } }));
    assert_eq!(rules["earlier"][0]["used"], Value::Null);
    assert_eq!(rules["earlier"][1]["used"], "never");
    let rules: Value = alex.get("/api/rules").await.json();
    assert_eq!(rules["uses"], json!({}));
    let stats: Value = alex.get("/api/stats").await.json();
    assert_eq!(stats["mine"]["uses"], Value::Null);
    assert_eq!(stats["partner"]["uses"], json!({ "n": 4, "less": 2 }));
    let copy = everything(&james).await;
    assert_eq!(copy["requests"][0]["used"], "daily");
}

#[tokio::test]
async fn test_the_same_ask_sent_twice_is_one_request() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let first = id(&ask(&james, "lamp", 4_500).await);
    assert_eq!(id(&ask(&james, "lamp", 4_500).await), first);
    assert_eq!(home(&alex).await["decide"].as_array().unwrap().len(), 1);
    // at the same moment too
    let (a, b) = tokio::join!(ask(&james, "hat", 2_000), ask(&james, "hat", 2_000));
    assert_eq!(id(&a), id(&b));
    // any other answer is another ask, and so is one a while later
    let other = id(&ask(&james, "lamp", 4_600).await);
    assert_ne!(other, first);
    exec(
        &state,
        "UPDATE requests SET asked_at = now() - interval '6 minutes' WHERE id = $1",
        first,
    )
    .await;
    let later = id(&ask(&james, "lamp", 4_500).await);
    assert_ne!(later, first);
    // and one already decided
    decide(&alex, later, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    assert_ne!(id(&ask(&james, "lamp", 4_500).await), later);
}

#[tokio::test]
async fn test_a_recap_of_last_month_goes_out_once_on_the_first() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    // in New York, which is on daylight time from March 10, 2030
    let recaps = |now: &str| {
        let (db, now) = (state.db.clone(), now.parse().unwrap());
        async move { nod::sweep::recaps(&db, now).await.unwrap() }
    };
    let lamp = id(&ask(&james, "lamp", 4_500).await);
    decide(&alex, lamp, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(&james, lamp, "bought", json!({}))
        .await
        .assert_status_ok();
    // changed since, it's still one rating
    for rating in [2, 4] {
        act(&james, lamp, "worth", json!({ "rating": rating }))
            .await
            .assert_status_ok();
    }
    let hat = id(&ask(&james, "hat", 2_000).await);
    decide(&alex, hat, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    let coffee = json!({ "title": "coffee", "price_cents": 850, "category": "food and drink" });
    post(&james, "/api/small-buys", coffee)
        .await
        .assert_status_ok();
    let me = home(&james).await["member"]["id"].as_i64().unwrap();
    for (sql, about) in [
        // the first and last moments of March there
        (
            "UPDATE requests SET bought_at = '2030-03-01T05:00:00Z' WHERE id = $1",
            lamp,
        ),
        (
            "UPDATE request_events SET at = '2030-03-20T12:00:00Z'
             WHERE request_id = $1 AND kind = 'worth'",
            lamp,
        ),
        (
            "UPDATE requests SET ended_at = '2030-04-01T03:59:59Z' WHERE id = $1",
            hat,
        ),
        (
            "UPDATE small_buys SET at = '2030-03-15T12:00:00Z' WHERE member_id = $1",
            me,
        ),
    ] {
        exec(&state, sql, about).await;
    }
    notes(&james).await;
    notes(&alex).await;

    // not before 9 there, and only to who did something
    assert_eq!(recaps("2030-04-01T12:59:59Z").await, 0);
    assert_eq!(recaps("2030-04-01T13:00:00Z").await, 1);
    let n = notes(&james).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["kind"], "recap");
    assert_eq!(n[0]["title"], "Your March: $53.50 spent");
    assert_eq!(
        n[0]["body"],
        "2 purchases. $20 asked for but not spent. You rated a buy 4 of 5."
    );
    assert_eq!(n[0]["url"], "/nod/stats");
    assert!(notes(&alex).await.is_empty());

    // once, wherever the household moves to
    assert_eq!(recaps("2030-04-01T13:00:15Z").await, 0);
    exec(
        &state,
        "UPDATE households SET tz = 'America/Los_Angeles'
         WHERE id = (SELECT household_id FROM members WHERE id = $1)",
        me,
    )
    .await;
    assert_eq!(recaps("2030-04-02T18:00:00Z").await, 0);

    // a late one goes out for a week, and an empty month has none
    exec(
        &state,
        "UPDATE small_buys SET at = '2030-05-15T12:00:00Z' WHERE member_id = $1",
        me,
    )
    .await;
    assert_eq!(recaps("2030-05-01T18:00:00Z").await, 0);
    assert_eq!(recaps("2030-06-08T18:00:00Z").await, 0);
    assert_eq!(recaps("2030-06-07T18:00:00Z").await, 1);
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Your May: $8.50 spent");
    assert_eq!(n[0]["body"], "1 purchase.");
}

#[tokio::test]
async fn test_a_late_recap_waits_for_the_day() {
    let state = get_state().await;
    let (james, _) = household(&state).await;
    let coffee = json!({ "title": "coffee", "price_cents": 850, "category": "food and drink" });
    post(&james, "/api/small-buys", coffee)
        .await
        .assert_status_ok();
    let me = home(&james).await["member"]["id"].as_i64().unwrap();
    let sql = "UPDATE small_buys SET at = '2030-01-15T12:00:00Z' WHERE member_id = $1";
    exec(&state, sql, me).await;
    let at = |now: &str| nod::sweep::recaps(&state.db, now.parse().unwrap());
    // 10 pm on the 2nd in New York, 3 am on the 3rd, then 9 am
    assert_eq!(at("2030-02-03T03:00:00Z").await.unwrap(), 0);
    assert_eq!(at("2030-02-03T08:00:00Z").await.unwrap(), 0);
    assert_eq!(at("2030-02-03T14:00:00Z").await.unwrap(), 1);
}

/// Set quiet hours in UTC from `from` to `to` minutes from now.
async fn quiet_from_now(server: &TestServer, from: i64, to: i64) -> Value {
    let time = |minutes: i64| {
        let at = jiff::Timestamp::now() + jiff::SignedDuration::from_mins(minutes);
        at.strftime("%H:%M").to_string()
    };
    let body = json!({ "from": time(from), "to": time(to), "tz": "UTC" });
    let resp = post(server, "/api/hearing/quiet", body.clone()).await;
    resp.assert_status_ok();
    let v: Value = resp.json();
    assert_eq!(v["quiet"], body);
    v
}

#[tokio::test]
async fn test_what_ends_at_night_waits_only_for_quiet_hours() {
    let push = PushService::start().await;
    let state = get_state_with(push_config()).await;
    let (james, alex) = household(&state).await;
    settled(&state).await;
    subscribe(&alex, &push.endpoint("phone"))
        .await
        .assert_status_ok();
    let mut asked = vec![];
    for title in ["keyboard", "mug", "hat"] {
        let r = id(&ask(&james, title, 18_000).await);
        let sql = "UPDATE requests SET decide_after = now() - interval '61 seconds' WHERE id = $1";
        exec(&state, sql, r).await;
        asked.push(r);
    }
    // in New York, where the household is
    let night = json!({ "from": "22:00", "to": "08:00" });
    let v: Value = post(&alex, "/api/hearing/quiet", night).await.json();
    assert_eq!(v["quiet"]["tz"], "America/New_York");
    // half past two at night: they can be decided on, which only James, who
    // set no quiet hours, hears of
    assert_eq!(sweep_at(&state, "2030-01-15T07:30:00Z").await.ready, 3);
    assert_eq!(home(&alex).await["decide"].as_array().unwrap().len(), 3);
    assert_eq!(
        titles(&json!(notes(&james).await)),
        ["Still want keyboard?", "Still want mug?", "Still want hat?"]
    );
    assert!(notes(&alex).await.is_empty());
    assert_eq!(nod::push::run(&state).await.unwrap(), 0);
    assert!(push.hits().is_empty());

    // settled before morning, so there is nothing left to say about them
    decide(&alex, asked[1], json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    act(&james, asked[2], "withdraw", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(sweep_at(&state, "2030-01-15T12:59:59Z").await.total(), 0);
    assert_eq!(sweep_at(&state, "2030-01-15T13:00:00Z").await.released, 1);
    assert_eq!(sweep_at(&state, "2030-01-15T13:00:15Z").await.total(), 0);
    nod::push::run(&state).await.unwrap();
    push.wait_for(1).await;
    let n = notes(&alex).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["title"], "James asked for keyboard");
    assert_eq!(n[0]["decide"]["price"], "$180");
}

#[tokio::test]
async fn test_what_is_due_on_a_day_is_said_in_the_morning() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let midnight = "date_trunc('day', now(), 'America/New_York')";
    // one that waited for a no-buy to end, and one put off to a date, both as
    // a day began, and one that slept until some time
    let r = id(&ask(&james, "keyboard", 18_000).await);
    let sql = format!("UPDATE requests SET decide_after = {midnight} WHERE id = $1");
    exec(&state, &sql, r).await;
    let r = id(&ask(&james, "lens", 4_900).await);
    decide(&alex, r, json!({ "decision": "later", "days": 7 }))
        .await
        .assert_status_ok();
    let sql = format!(
        "UPDATE requests SET parked_until = {midnight},
             decide_after = {midnight} - interval '7 days' WHERE id = $1"
    );
    exec(&state, &sql, r).await;
    let r = id(&ask(&james, "hat", 18_000).await);
    let sql = format!(
        "UPDATE requests SET decide_after = {midnight} - interval '23 seconds' WHERE id = $1"
    );
    exec(&state, &sql, r).await;
    notes(&james).await;
    notes(&alex).await;

    let swept = sweep_at(&state, "2030-01-15T05:00:10Z").await;
    assert_eq!((swept.ready, swept.back), (2, 1));
    let said = notes(&alex).await;
    assert_eq!(titles(&json!(said)), ["James asked for hat"]);
    let said = notes(&james).await;
    assert_eq!(titles(&json!(said)), ["Still want hat?"]);
    assert_eq!(sweep_at(&state, "2030-01-15T12:59:59Z").await.total(), 0);
    assert_eq!(sweep_at(&state, "2030-01-15T13:00:00Z").await.released, 4);
    let said = notes(&alex).await;
    assert_eq!(
        titles(&json!(said)),
        ["James asked for keyboard", "Back from later: lens"]
    );
    let said = notes(&james).await;
    assert_eq!(
        titles(&json!(said)),
        ["Still want keyboard?", "Still want lens?"]
    );
    assert_eq!(said[1]["let_go"]["price"], "$49");
}

#[tokio::test]
async fn test_quiet_hours_hold_everything_until_they_end() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let v: Value = alex.get("/api/hearing").await.json();
    assert_eq!(v, json!({ "quiet": null, "muted": [] }));
    for bad in [
        json!({ "from": "22:00" }),
        json!({ "to": "22:00" }),
        json!({ "from": "22:00", "to": "22:00" }),
        json!({ "from": "10 pm", "to": "07:00" }),
        json!({ "from": "22:00", "to": "07:00", "tz": "Mars" }),
    ] {
        let resp = post(&alex, "/api/hearing/quiet", bad).await;
        assert_eq!(code(&resp), "invalid");
    }

    quiet_from_now(&alex, -60, 60).await;
    let mug = id(&ask(&alex, "mug", 2_000).await);
    notes(&james).await;
    decide(&james, mug, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    let socks = id(&ask(&james, "socks", 2_000).await);
    let hat = id(&ask(&james, "hat", 2_000).await);
    act(&james, hat, "comment", json!({ "text": "for the trip" }))
        .await
        .assert_status_ok();
    // decided in them, so it isn't asked about after
    decide(&alex, hat, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    assert!(notes(&alex).await.is_empty());
    // James has none, and hears at once
    let said = notes(&james).await;
    assert_eq!(titles(&json!(said)), ["Alex said no to hat"]);
    // a minute before they end, and a minute after
    let at = |minutes: i64| {
        let at = jiff::Timestamp::now() + jiff::SignedDuration::from_mins(minutes);
        at.to_string()
    };
    assert_eq!(sweep_at(&state, &at(58)).await.released, 0);
    assert_eq!(sweep_at(&state, &at(61)).await.released, 3);
    let said = notes(&alex).await;
    assert_eq!(
        titles(&json!(said)),
        [
            "James said yes to mug",
            "James asked for socks",
            "James on hat"
        ]
    );
    assert_eq!(said[1]["decide"]["price"], "$20");

    // a change goes for what is held too: to later, then to not quiet now
    act(&james, socks, "comment", json!({ "text": "wool" }))
        .await
        .assert_status_ok();
    quiet_from_now(&alex, -60, 120).await;
    assert_eq!(sweep_at(&state, &at(61)).await.released, 0);
    quiet_from_now(&alex, 120, 180).await;
    assert_eq!(sweep_at(&state, &at(1)).await.released, 1);
    assert_eq!(titles(&json!(notes(&alex).await)), ["James on socks"]);
    // and off
    quiet_from_now(&alex, -60, 60).await;
    act(&james, socks, "comment", json!({ "text": "blue" }))
        .await
        .assert_status_ok();
    assert!(notes(&alex).await.is_empty());
    let v: Value = post(&alex, "/api/hearing/quiet", json!({})).await.json();
    assert_eq!(v["quiet"], Value::Null);
    assert_eq!(sweep_at(&state, &at(1)).await.released, 1);
    assert_eq!(notes(&alex).await[0]["body"], "blue");
}

#[tokio::test]
async fn test_what_is_turned_off_is_never_said() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let turn = |topic: &'static str, on: bool| {
        let change = json!({ "topic": topic, "on": on });
        post(&alex, "/api/hearing/topic", change)
    };
    assert_eq!(code(&turn("everything", false).await), "invalid");
    turn("comments", false).await.assert_status_ok();
    let v: Value = turn("comments", false).await.json();
    assert_eq!(v["muted"], json!(["comments"]));
    let socks = id(&ask(&james, "socks", 2_000).await);
    let say = |text: &'static str| act(&james, socks, "comment", json!({ "text": text }));
    say("wool").await.assert_status_ok();
    assert_eq!(
        titles(&json!(notes(&alex).await)),
        ["James asked for socks"]
    );
    // it's still there to read, and what was missed isn't said later
    assert_eq!(view(&alex, socks).await["comments"], 1);
    let v: Value = turn("comments", true).await.json();
    assert_eq!(v["muted"], json!([]));
    assert!(notes(&alex).await.is_empty());
    say("blue").await.assert_status_ok();
    assert_eq!(notes(&alex).await[0]["body"], "blue");

    // what Alex turned off still comes to James, and what is about the account
    // comes to Alex too
    for topic in [
        "requests",
        "answers",
        "comments",
        "purchases",
        "reminders",
        "recap",
        "rules",
    ] {
        turn(topic, false).await.assert_status_ok();
    }
    act(&alex, socks, "comment", json!({ "text": "ok" }))
        .await
        .assert_status_ok();
    assert_eq!(notes(&james).await[0]["body"], "ok");
    decide(&alex, socks, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(&james, socks, "bought", json!({}))
        .await
        .assert_status_ok();
    post(&james, "/api/reset", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(
        titles(&json!(notes(&alex).await)),
        ["James made a link to set your password"]
    );
}

#[tokio::test]
async fn test_an_approval_can_be_given_more_time() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let lamp = id(&ask(&james, "lamp", 4_500).await);
    // not one still to be decided on
    for (who, what) in [(&james, "ask-time"), (&alex, "give-time")] {
        act(who, lamp, what, json!({}))
            .await
            .assert_status(StatusCode::CONFLICT);
    }
    decide(&alex, lamp, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    let get = |server: &TestServer, r: i64| {
        let req = server.get(&format!("/api/requests/{r}"));
        async move { req.await.json::<Value>() }
    };
    // two weeks left is plenty
    assert_eq!(get(&james, lamp).await["can_ask_time"], false);
    act(&james, lamp, "ask-time", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
    exec(
        &state,
        "UPDATE requests SET approval_ends = now() + interval '1 day' WHERE id = $1",
        lamp,
    )
    .await;
    assert_eq!(sweep(&state).await.ending, 1);
    let n = notes(&james).await;
    assert_eq!(
        n.last().unwrap()["title"],
        "Your approval for lamp ends soon"
    );
    assert_eq!(n.last().unwrap()["ask_time"], true);
    assert_eq!(get(&james, lamp).await["can_ask_time"], true);
    assert_eq!(get(&alex, lamp).await["can_ask_time"], false);
    notes(&alex).await;

    // each does their own part, and asking is once
    act(&alex, lamp, "ask-time", json!({}))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    act(&james, lamp, "give-time", json!({}))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    let v: Value = act(&james, lamp, "ask-time", json!({})).await.json();
    assert_eq!(v["time_asked"], true);
    assert_eq!(v["can_ask_time"], false);
    act(&james, lamp, "ask-time", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
    let n = notes(&alex).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["title"], "James wants more time to buy lamp");
    assert_eq!(n[0]["body"], "$45. Your yes is about to end.");
    assert_eq!(n[0]["more_time"], "14 days");
    assert_eq!(n[0]["ask_time"], false);

    // it ends before Alex gets to it, and can still be given
    exec(
        &state,
        "UPDATE requests SET approval_ends = now() - interval '1 minute' WHERE id = $1",
        lamp,
    )
    .await;
    assert_eq!(sweep(&state).await.expired, 1);
    let decided = home(&alex).await["decided"][0].clone();
    assert_eq!(decided["state"], "expired");
    assert_eq!(decided["time_asked"], true);
    assert_eq!(decided["can_give_time"], true);
    let v: Value = act(&alex, lamp, "give-time", json!({})).await.json();
    assert_eq!(v["state"], "approved");
    assert_eq!(v["time_asked"], false);
    assert_eq!(v["ended_at"], Value::Null);
    assert_eq!(v["approved_cents"], 4_500);
    let fresh: bool = sqlx::query_scalar(
        "SELECT approval_ends > now() + interval '13 days' FROM requests WHERE id = $1",
    )
    .bind(lamp)
    .fetch_one(&state.db)
    .await
    .unwrap();
    assert!(fresh);
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex gave you more time to buy lamp");
    assert_eq!(n[0]["body"], "14 days from now.");
    assert_eq!(home(&james).await["kept_year_cents"], 0);

    // asked for after it ended, the notification says so
    exec(
        &state,
        "UPDATE requests SET state = 'expired', ended_at = now() - interval '6 days' WHERE id = $1",
        lamp,
    )
    .await;
    act(&james, lamp, "ask-time", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(notes(&alex).await[0]["body"], "$45. Your yes has ended.");
    // over a week later, or asked again, it's too late
    exec(
        &state,
        "UPDATE requests SET time_asked = false, ended_at = now() - interval '8 days' WHERE id = $1",
        lamp,
    )
    .await;
    for (who, what) in [(&james, "ask-time"), (&alex, "give-time")] {
        act(who, lamp, what, json!({}))
            .await
            .assert_status(StatusCode::CONFLICT);
    }
    exec(
        &state,
        "UPDATE requests SET ended_at = now() WHERE id = $1",
        lamp,
    )
    .await;
    act(&james, lamp, "again", json!({}))
        .await
        .assert_status_ok();
    let resp = act(&alex, lamp, "give-time", json!({})).await;
    resp.assert_status(StatusCode::CONFLICT);
    assert_eq!(
        resp.json::<Value>()["message"],
        "that request was already asked again"
    );
}

/// Ask for a subscription, paid every `every`.
async fn ask_every(server: &TestServer, title: &str, cents: i64, every: &str) -> i64 {
    let mut d = draft(title, cents);
    d["every"] = json!(every);
    let resp = post(server, "/api/requests", d).await;
    resp.assert_status_ok();
    id(&resp.json())
}

/// A monthly subscription of James's that Alex said yes to and has started.
async fn subscribed(state: &State, james: &TestServer, alex: &TestServer, cents: i64) -> i64 {
    let r = ask_every(james, "Netflix", cents, "month").await;
    let ready = "UPDATE requests SET state = 'waiting' WHERE id = $1";
    exec(state, ready, r).await;
    decide(alex, r, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(james, r, "bought", json!({})).await.assert_status_ok();
    notes(james).await;
    notes(alex).await;
    r
}

async fn view(server: &TestServer, req: i64) -> Value {
    let resp = server.get(&format!("/api/requests/{req}")).await;
    resp.assert_status_ok();
    resp.json()
}

/// Today where the test household is, plus `days`.
fn day(days: i64) -> String {
    let tz = jiff::tz::TimeZone::get("America/New_York").unwrap();
    let today = jiff::Timestamp::now().to_zoned_datetime(tz).date();
    today
        .checked_add(jiff::Span::new().days(days))
        .unwrap()
        .to_string()
}

/// Make the next payment of a subscription due today.
const DUE: &str = "UPDATE requests SET renews_on = (now() AT TIME ZONE 'America/New_York')::date
     WHERE id = $1";

#[tokio::test]
async fn test_a_subscription_is_asked_for_by_what_it_costs_a_year() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    // $5 is under what needs asking, and $60 a year waits a day
    let r = ask_every(&james, "Spotify", 500, "month").await;
    let v = view(&james, r).await;
    assert_eq!(v["every"], "month");
    assert_eq!(v["state"], "cooling");
    assert_eq!(v["events"][0]["data"]["wait_hours"], 24);
    assert_eq!(v["events"][0]["data"]["every"], "month");
    let mut d = draft("a domain", 800);
    d["every"] = json!("year");
    let resp = post(&james, "/api/requests", d.clone()).await;
    assert_eq!(code(&resp), "small");
    d["every"] = json!("week");
    let resp = post(&james, "/api/requests", d).await;
    assert_eq!(code(&resp), "invalid");

    // paid once a year instead, at $40, no wait
    let mut e = draft("Spotify", 4_000);
    e["every"] = json!("year");
    let v: Value = act(&james, r, "edit", e.clone()).await.json();
    assert_eq!(v["state"], "waiting");
    let n = notes(&alex).await;
    assert_eq!(n[0]["title"], "James asked for Spotify");
    assert_eq!(n[0]["body"], "$40 a year");
    assert_eq!(
        n[0]["decide"],
        json!({ "price_cents": 4_000, "every": "year", "price": "$40 a year",
                "version": v["version"] })
    );
    // the same price, but every month, sets the wait again
    e["every"] = json!("month");
    let v: Value = act(&james, r, "edit", e).await.json();
    assert_eq!(v["state"], "cooling");
    act(&alex, r, "skip-wait", json!({}))
        .await
        .assert_status_ok();
    let n = notes(&james).await;
    assert_eq!(n[0]["body"], "$40 a month, $480 a year");

    // a yes to $40 a year, or to $40, isn't one to $40 a month
    for shown in [
        json!({ "decision": "yes", "price_cents": 4_000, "every": "year" }),
        json!({ "decision": "yes", "price_cents": 4_000 }),
    ] {
        let resp = decide(&alex, r, shown).await;
        resp.assert_status(StatusCode::CONFLICT);
        assert_eq!(code(&resp), "changed");
        assert_eq!(
            resp.json::<Value>()["message"],
            "the price is $40 a month now, look again"
        );
    }
    let yes = json!({ "decision": "yes", "price_cents": 4_000, "every": "month" });
    decide(&alex, r, yes).await.assert_status_ok();
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex said yes to Spotify");
    assert_eq!(n[0]["body"], "14 days to start it.");

    // let go, a year of it wasn't spent
    act(&james, r, "withdraw", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(home(&james).await["kept_year_cents"], 48_000);
}

#[tokio::test]
async fn test_a_subscription_counts_each_time_it_renews() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let mut rules: Value = alex.get("/api/rules").await.json::<Value>()["partner"].clone();
    rules["allowance_cents"] = json!(20_000);
    rules["buy_limit"] = json!({ "count": 5, "period": "year" });
    post(&alex, "/api/rules", rules).await.assert_status_ok();
    let r = subscribed(&state, &james, &alex, 1_500).await;
    let v = view(&james, r).await;
    assert_eq!(v["state"], "bought");
    assert_eq!(v["renew_cents"], 1_500);
    assert_eq!(v["paid_cents"], 1_500);
    assert_eq!(v["renewed"], Value::Null);
    let h = home(&james).await;
    assert_eq!(h["subs"][0]["title"], "Netflix");
    assert_eq!(h["allowance"]["spent_cents"], 1_500);
    assert_eq!(h["allowance"]["due_cents"], 0);
    assert_eq!(h["buys"]["bought"], 1);
    assert_eq!(home(&alex).await["partner_subs"][0]["title"], "Netflix");
    assert_eq!(sweep(&state).await.total(), 0);

    // due today: until the sweep it's still to come, then it's spent, once
    exec(&state, DUE, r).await;
    assert_eq!(home(&james).await["allowance"]["due_cents"], 1_500);
    assert_eq!(sweep(&state).await.renewed, 1);
    assert_eq!(sweep(&state).await.total(), 0);
    let v = view(&james, r).await;
    assert_eq!(v["paid_cents"], 3_000);
    assert_eq!(v["renewed"]["cents"], 1_500);
    assert_eq!(
        v["events"].as_array().unwrap().last().unwrap()["kind"],
        "renewed"
    );
    let h = home(&james).await;
    assert_eq!(h["allowance"]["spent_cents"], 3_000);
    // not another purchase, and nobody is told
    assert_eq!(h["buys"]["bought"], 1);
    assert!(notes(&james).await.is_empty());
    assert!(notes(&alex).await.is_empty());
    let s: Value = james.get("/api/stats").await.json();
    let month = s["mine"]["months"].as_array().unwrap().last().unwrap();
    assert_eq!(month["bought_cents"], 3_000);
    assert_eq!(month["small_cents"], 0);
    assert_eq!(s["mine"]["categories"][0]["spent_cents"], 3_000);

    // each payment missed while the server was down is made on its own day
    let old = "UPDATE requests SET renews_on = d, renew_day = extract(day FROM d)
         FROM (SELECT (now() AT TIME ZONE 'America/New_York')::date - 70 AS d) AS back
         WHERE id = $1";
    exec(&state, old, r).await;
    assert_eq!(sweep(&state).await.renewed, 3);
    let next = view(&james, r).await["renews_on"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(next > day(0) && next <= day(31), "{next}");

    // the recap says how much of the month it was
    exec(
        &state,
        "UPDATE renewals SET at = '2030-03-10T12:00:00Z' WHERE request_id = $1",
        r,
    )
    .await;
    let now = "2030-04-01T13:00:00Z".parse().unwrap();
    assert_eq!(nod::sweep::recaps(&state.db, now).await.unwrap(), 1);
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Your March: $60 spent");
    assert_eq!(n[0]["body"], "$60 on subscriptions.");
}

#[tokio::test]
async fn test_a_subscription_changes_price_within_the_slack() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let r = subscribed(&state, &james, &alex, 1_500).await;
    let change = |cents: i64, on: Value| json!({ "price_cents": cents, "renews_on": on });
    act(&alex, r, "change", change(1_600, Value::Null))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    let v: Value = act(&james, r, "change", change(1_600, json!(day(9))))
        .await
        .json();
    assert_eq!(v["renew_cents"], 1_600);
    assert_eq!(v["renews_on"], json!(day(9)));
    // what was paid already stays as it was
    assert_eq!(v["paid_cents"], 1_500);
    let n = notes(&alex).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["title"], "Netflix is $16 a month now");
    assert_eq!(n[0]["body"], "James's subscription was $15.");
    // only the day, or nothing at all, is not worth telling
    act(&james, r, "change", change(1_600, json!(day(10))))
        .await
        .assert_status_ok();
    let events = view(&james, r).await["events"].as_array().unwrap().len();
    act(&james, r, "change", change(1_600, json!(day(10))))
        .await
        .assert_status_ok();
    assert_eq!(
        view(&james, r).await["events"].as_array().unwrap().len(),
        events
    );
    assert!(notes(&alex).await.is_empty());
    for bad in [day(0), day(400), "soon".to_string()] {
        let resp = act(&james, r, "change", change(1_600, json!(bad))).await;
        assert_eq!(code(&resp), "invalid", "{bad}");
    }

    // over the slack it's another request, and this goes on meanwhile
    let resp = act(&james, r, "change", change(2_300, Value::Null)).await;
    assert_eq!(code(&resp), "over_slack");
    let mut d = draft("Netflix", 2_300);
    d["every"] = json!("month");
    let new = id(&act(&james, r, "again", json!({ "draft": d })).await.json());
    act(&alex, new, "skip-wait", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(
        view(&alex, new).await["instead_of"],
        json!({ "cents": 1_600, "every": "month", "own_share": null })
    );
    decide(&alex, new, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    assert_eq!(home(&james).await["subs"][0]["id"], r);
    act(&james, new, "bought", json!({}))
        .await
        .assert_status_ok();
    let subs = home(&james).await["subs"].clone();
    assert_eq!(subs.as_array().unwrap().len(), 1);
    assert_eq!(subs[0]["id"], new);
    // it was replaced, not cancelled, so only undoing that brings it back
    let v = view(&james, r).await;
    assert_eq!(
        v["events"].as_array().unwrap().last().unwrap()["kind"],
        "replaced"
    );
    assert_eq!(v["can_resume"], false);
    act(&james, r, "resume", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
    let v: Value = act(&james, new, "not-bought", json!({})).await.json();
    assert_eq!(v["state"], "approved");
    assert_eq!(v["renews_on"], Value::Null);
    let subs = home(&james).await["subs"].clone();
    assert_eq!(subs.as_array().unwrap().len(), 1);
    assert_eq!(subs[0]["id"], r);
}

#[tokio::test]
async fn test_a_cancelled_subscription_stops_renewing() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let r = subscribed(&state, &james, &alex, 1_500).await;
    exec(&state, DUE, r).await;
    assert_eq!(sweep(&state).await.renewed, 1);
    act(&alex, r, "cancel", json!({}))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    let resp = act(&james, r, "returned", json!({})).await;
    resp.assert_status(StatusCode::CONFLICT);

    // cancelled before the renewal was charged
    let v: Value = act(&james, r, "cancel", json!({ "not_charged": true }))
        .await
        .json();
    assert_eq!(v["paid_cents"], 1_500);
    assert_eq!(v["can_resume"], true);
    assert_eq!(view(&alex, r).await["can_resume"], false);
    let n = notes(&alex).await;
    assert_eq!(n[0]["title"], "James cancelled Netflix");
    assert_eq!(n[0]["body"], "It was $15 a month, $180 a year.");
    assert!(home(&james).await["subs"].as_array().unwrap().is_empty());
    exec(&state, DUE, r).await;
    assert_eq!(sweep(&state).await.total(), 0);
    for what in ["cancel", "keep"] {
        act(&james, r, what, json!({}))
            .await
            .assert_status(StatusCode::CONFLICT);
    }

    // taken back, the renewal counts again and the one due since is paid
    let v: Value = act(&james, r, "resume", json!({})).await.json();
    assert_eq!(v["paid_cents"], 3_000);
    assert_eq!(
        notes(&alex).await[0]["title"],
        "James still has Netflix after all"
    );
    assert_eq!(sweep(&state).await.renewed, 1);

    // for a day
    let v: Value = act(&james, r, "cancel", json!({})).await.json();
    assert_eq!(v["paid_cents"], 4_500);
    let sql = "UPDATE requests SET cancelled_at = now() - interval '25 hours' WHERE id = $1";
    exec(&state, sql, r).await;
    act(&james, r, "resume", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
    // something bought once is nothing to cancel
    let hat = id(&ask(&james, "hat", 2_000).await);
    act(&james, hat, "cancel", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_still_using_it_is_asked_now_and_then() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let r = subscribed(&state, &james, &alex, 1_500).await;
    let ask_now = "UPDATE requests SET check_on = (now() AT TIME ZONE 'America/New_York')::date
         WHERE id = $1";
    exec(&state, ask_now, r).await;
    assert_eq!(sweep(&state).await.still, 1);
    assert_eq!(sweep(&state).await.total(), 0);
    let n = notes(&james).await;
    assert_eq!(n[0]["kind"], "still");
    assert_eq!(n[0]["title"], "Still using Netflix?");
    let body = n[0]["body"].as_str().unwrap();
    assert!(
        body.starts_with("$15 a month, $180 a year. The next payment is "),
        "{body}"
    );
    assert_eq!(n[0]["still"], true);
    assert!(notes(&alex).await.is_empty());
    assert_eq!(home(&james).await["subs"][0]["check_due"], true);

    // answering twice is fine, and is in the history once
    for _ in 0..2 {
        let v: Value = act(&james, r, "keep", json!({})).await.json();
        assert_eq!(v["check_due"], false);
    }
    let kept = view(&james, r).await["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] == "kept")
        .count();
    assert_eq!(kept, 1);

    // due at night, it waits for morning, and one answered by then says nothing
    exec(&state, ask_now, r).await;
    assert_eq!(sweep_at(&state, "2030-01-15T07:30:00Z").await.still, 1);
    assert!(notes(&james).await.is_empty());
    assert_eq!(sweep_at(&state, "2030-01-15T13:00:00Z").await.released, 1);
    assert_eq!(notes(&james).await.len(), 1);
    exec(&state, ask_now, r).await;
    assert_eq!(sweep_at(&state, "2030-01-15T07:30:00Z").await.still, 1);
    act(&james, r, "keep", json!({})).await.assert_status_ok();
    assert_eq!(sweep_at(&state, "2030-01-15T13:00:00Z").await.total(), 0);
    assert!(notes(&james).await.is_empty());
}

#[tokio::test]
async fn test_a_free_trial_costs_nothing_until_it_ends() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let r = ask_every(&james, "a course", 4_000, "year").await;
    decide(&alex, r, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    notes(&alex).await;
    for bad in [day(0), day(400)] {
        let resp = act(&james, r, "bought", json!({ "first_on": bad })).await;
        assert_eq!(code(&resp), "invalid");
    }
    let v: Value = act(&james, r, "bought", json!({ "first_on": day(14) }))
        .await
        .json();
    assert_eq!(v["renews_on"], json!(day(14)));
    assert_eq!(v["paid_cents"], 0);
    assert_eq!(v["renew_cents"], 4_000);
    let n = notes(&alex).await;
    assert_eq!(n[0]["title"], "James started a course");
    let body = n[0]["body"].as_str().unwrap();
    assert!(
        body.starts_with("$40 a year. The first payment is "),
        "{body}"
    );
    // asked about three days before it's paid for
    let check: String = sqlx::query_scalar("SELECT check_on::text FROM requests WHERE id = $1")
        .bind(r)
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(check, day(11));
    // and still is when the trial turns out longer
    let longer = json!({ "price_cents": 4_000, "renews_on": day(30) });
    act(&james, r, "change", longer).await.assert_status_ok();
    let check: String = sqlx::query_scalar("SELECT check_on::text FROM requests WHERE id = $1")
        .bind(r)
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(check, day(27));
    exec(&state, DUE, r).await;
    assert_eq!(sweep(&state).await.renewed, 1);
    let v = view(&james, r).await;
    assert_eq!(v["paid_cents"], 4_000);
}

#[tokio::test]
async fn test_small_buys_logged_often_are_offered_again() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    for (title, cents) in [("coffee", 850), ("tea", 400), ("Coffee", 900), ("gum", 200)] {
        let s = json!({ "title": title, "price_cents": cents, "category": "food and drink" });
        post(&james, "/api/small-buys", s).await.assert_status_ok();
    }
    let often = |server: &TestServer| {
        let req = server.get("/api/rules");
        async move { req.await.json::<Value>()["often"].clone() }
    };
    // as it was last logged
    let coffee = json!({ "title": "Coffee", "price_cents": 900, "category": "food and drink" });
    assert_eq!(often(&james).await, json!([coffee]));
    assert_eq!(often(&alex).await, json!([]));
    let me = home(&james).await["member"]["id"].as_i64().unwrap();
    let sql = "UPDATE small_buys SET at = at - interval '91 days' WHERE member_id = $1";
    exec(&state, sql, me).await;
    assert_eq!(often(&james).await, json!([]));
}

/// Ask about keeping a purchase from today.
const ASK_TO_KEEP: &str = "UPDATE requests
     SET return_ask_on = (now() AT TIME ZONE 'America/New_York')::date WHERE id = $1";

/// Something of James's that Alex said yes to and he bought, to return by
/// `return_by`.
async fn returnable(james: &TestServer, alex: &TestServer, title: &str, return_by: Value) -> i64 {
    let r = id(&ask(james, title, 2_000).await);
    decide(alex, r, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(james, r, "bought", json!({ "return_by": return_by }))
        .await
        .assert_status_ok();
    notes(james).await;
    notes(alex).await;
    r
}

#[tokio::test]
async fn test_keeping_it_is_asked_before_it_cant_be_returned() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let hat = returnable(&james, &alex, "hat", json!(day(30))).await;
    let v = view(&alex, hat).await;
    assert_eq!(v["return_by"], json!(day(30)));
    assert_eq!(v["return_due"], false);
    let last = v["events"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["data"]["return_by"], json!(day(30)));
    let ask_on: String = sqlx::query_scalar("SELECT return_ask_on::text FROM requests")
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(ask_on, day(27));
    assert_eq!(sweep(&state).await.total(), 0);
    assert_eq!(home(&james).await["returns_due"], json!([]));

    exec(&state, ASK_TO_KEEP, hat).await;
    assert_eq!(sweep(&state).await.keeping, 1);
    assert_eq!(sweep(&state).await.total(), 0);
    let n = notes(&james).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["title"], "Keeping hat?");
    assert_eq!(n[0]["keeping"], true);
    let body = n[0]["body"].as_str().unwrap();
    assert!(
        body.starts_with("$20. The last day to return it is "),
        "{body}"
    );
    assert!(notes(&alex).await.is_empty());
    assert_eq!(home(&james).await["returns_due"][0]["title"], "hat");
    assert_eq!(home(&alex).await["returns_due"], json!([]));

    // keeping it, from the notification and the page, is in the history once
    act(&alex, hat, "return-by", json!({}))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    for _ in 0..2 {
        let v: Value = act(&james, hat, "return-by", json!({ "return_by": null }))
            .await
            .json();
        assert_eq!(v["return_by"], Value::Null);
        assert_eq!(v["return_due"], false);
    }
    let kinds: Vec<Value> = view(&james, hat).await["events"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["kind"].clone())
        .collect();
    assert_eq!(kinds, ["asked", "approved", "bought", "keeping"]);

    // a day set later, moved, and over unanswered
    for days in [20, 10] {
        act(&james, hat, "return-by", json!({ "return_by": day(days) }))
            .await
            .assert_status_ok();
    }
    exec(&state, ASK_TO_KEEP, hat).await;
    assert_eq!(sweep(&state).await.keeping, 1);
    let over = "UPDATE requests SET return_by = return_by - 11 WHERE id = $1";
    exec(&state, over, hat).await;
    sweep(&state).await;
    assert_eq!(home(&james).await["returns_due"], json!([]));

    // returned, there is nothing left to ask
    let mug = returnable(&james, &alex, "mug", json!(day(2))).await;
    act(&james, mug, "returned", json!({}))
        .await
        .assert_status_ok();
    exec(&state, ASK_TO_KEEP, mug).await;
    assert_eq!(sweep(&state).await.keeping, 0);
    assert_eq!(view(&james, mug).await["return_by"], Value::Null);
    let resp = act(&james, mug, "return-by", json!({ "return_by": day(5) })).await;
    assert_eq!(code(&resp), "conflict");
}

#[tokio::test]
async fn test_a_return_day_missed_or_wrong_asks_nothing() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let hat = id(&ask(&james, "hat", 2_000).await);
    decide(&alex, hat, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    for bad in [day(0), day(400), "soon".to_string()] {
        let resp = act(&james, hat, "bought", json!({ "return_by": bad })).await;
        assert_eq!(code(&resp), "invalid");
    }
    assert_eq!(view(&james, hat).await["state"], "approved");
    act(&james, hat, "bought", json!({ "return_by": day(5) }))
        .await
        .assert_status_ok();
    // not bought after all, and then without a day
    act(&james, hat, "not-bought", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(view(&james, hat).await["return_by"], Value::Null);
    act(&james, hat, "bought", json!({ "return_by": "" }))
        .await
        .assert_status_ok();
    assert_eq!(view(&james, hat).await["return_by"], Value::Null);
    notes(&james).await;

    // the server was down from before the day to ask until the last one passed
    let missed =
        "UPDATE requests SET return_by = current_date - 3, return_ask_on = current_date - 6
         WHERE id = $1";
    exec(&state, missed, hat).await;
    assert_eq!(sweep(&state).await.keeping, 0);
    assert_eq!(home(&james).await["returns_due"], json!([]));

    // asked at night, it waits for morning, unless it's settled by then
    act(&james, hat, "return-by", json!({ "return_by": day(3) }))
        .await
        .assert_status_ok();
    exec(&state, ASK_TO_KEEP, hat).await;
    assert_eq!(sweep_at(&state, "2030-01-15T07:30:00Z").await.keeping, 1);
    assert!(notes(&james).await.is_empty());
    act(&james, hat, "return-by", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(sweep_at(&state, "2030-01-15T13:00:00Z").await.total(), 0);
    assert!(notes(&james).await.is_empty());

    // a subscription has none
    let r = subscribed(&state, &james, &alex, 1_500).await;
    let resp = act(&james, r, "return-by", json!({ "return_by": day(5) })).await;
    assert_eq!(code(&resp), "invalid");
}

/// Ask for something on offer until `ends`.
async fn ask_offer(server: &TestServer, title: &str, cents: i64, ends: String) -> i64 {
    let body = with(draft(title, cents), json!({ "offer_ends": ends }));
    let resp = post(server, "/api/requests", body).await;
    resp.assert_status_ok();
    id(&resp.json())
}

/// Bring the last day of an offer four days closer.
const CLOSER: &str = "UPDATE requests SET offer_ends = offer_ends - 4 WHERE id = $1";

#[tokio::test]
async fn test_the_one_to_act_next_is_reminded_that_an_offer_ends() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let last = day_words(5);
    let tomorrow = day_words(1);
    for bad in [day(-1), day(400), "soon".to_string()] {
        let body = with(draft("tent", 4_900), json!({ "offer_ends": bad }));
        let resp = post(&james, "/api/requests", body).await;
        assert_eq!(code(&resp), "invalid");
    }

    // to decide on
    let tent = ask_offer(&james, "tent", 4_900, day(5)).await;
    let v = view(&alex, tent).await;
    assert_eq!(v["offer_ends"], json!(day(5)));
    let n = notes(&alex).await;
    let body = format!("$49. The offer ends {last}.");
    assert_eq!(said(&n), [("James asked for tent", body.as_str())]);
    assert_eq!(sweep(&state).await.total(), 0);
    exec(&state, CLOSER, tent).await;
    assert_eq!(sweep(&state).await.offers, 1);
    assert_eq!(sweep(&state).await.total(), 0);
    let n = notes(&alex).await;
    let title = format!("Offer ends {tomorrow}: tent");
    assert_eq!(
        said(&n),
        [(title.as_str(), "$49. James is waiting for your answer.")]
    );
    assert_eq!(n[0]["decide"]["price"], "$49");
    assert!(notes(&james).await.is_empty());
    // a yes says it too, so nothing follows that
    decide(&alex, tent, json!({ "decision": "yes", "note": "Go." }))
        .await
        .assert_status_ok();
    let n = notes(&james).await;
    let body = format!("14 days to buy it. The offer ends {tomorrow}. Go.");
    assert_eq!(said(&n), [("Alex said yes to tent", body.as_str())]);
    assert_eq!(sweep(&state).await.total(), 0);

    // to buy
    let hat = ask_offer(&james, "hat", 4_900, day(5)).await;
    let up_to = json!({ "decision": "up_to", "amount_cents": 4_000 });
    decide(&alex, hat, up_to).await.assert_status_ok();
    exec(&state, CLOSER, hat).await;
    notes(&james).await;
    notes(&alex).await;
    assert_eq!(sweep(&state).await.offers, 1);
    let n = notes(&james).await;
    let title = format!("Offer ends {tomorrow}: hat");
    assert_eq!(said(&n), [(title.as_str(), "It's approved for $40.")]);
    assert_eq!(n[0]["decide"], Value::Null);
    assert!(notes(&alex).await.is_empty());

    // to do something for first, and to check that it was
    let pan = ask_offer(&james, "pan", 2_000, day(5)).await;
    yes_once(&alex, pan, &["give the old one away"], true).await;
    let n = notes(&james).await;
    let body = format!("give the old one away. Then Alex checks. The offer ends {last}.");
    assert_eq!(
        n[0]["body"].as_str().unwrap().to_lowercase(),
        body.to_lowercase()
    );
    exec(&state, CLOSER, pan).await;
    notes(&alex).await;
    assert_eq!(sweep(&state).await.offers, 1);
    let n = notes(&james).await;
    let title = format!("Offer ends {tomorrow}: pan");
    let body = "$20. Alex says yes once you've done what was asked.";
    assert_eq!(said(&n), [(title.as_str(), body)]);
    mark(&james, pan, 0, true).await.assert_status_ok();
    let n = notes(&alex).await;
    let body = format!("$20. Check it, then decide. The offer ends {tomorrow}.");
    assert_eq!(n[0]["body"], body);
    assert_eq!(sweep(&state).await.total(), 0);

    // what is over by the time it's looked at has nothing to remind of
    let mug = ask_offer(&james, "mug", 2_000, day(0)).await;
    let n = notes(&alex).await;
    assert_eq!(
        n[0]["body"],
        format!("$20. The offer ends {}.", day_words(0))
    );
    let missed =
        "UPDATE requests SET offer_ends = offer_ends - 1, offer_told = false WHERE id = $1";
    exec(&state, missed, mug).await;
    assert_eq!(sweep(&state).await.total(), 0);
    decide(&alex, mug, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    assert_eq!(notes(&james).await[0]["body"], "14 days to buy it.");
    assert_eq!(sweep(&state).await.total(), 0);
}

#[tokio::test]
async fn test_an_offer_that_ends_before_the_wait_is_said_in_time_to_skip_it() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    // three days of sleeping on it, for an offer until tomorrow
    let skis = ask_offer(&james, "skis", 25_000, day(1)).await;
    assert!(notes(&alex).await.is_empty());
    assert_eq!(sweep(&state).await.offers, 1);
    let n = notes(&alex).await;
    let title = format!("Offer ends {}: skis", day_words(1));
    let body = format!(
        "$250. James asked for it, and it waits until {}. You can skip the wait.",
        day_words(3)
    );
    assert_eq!(said(&n), [(title.as_str(), body.as_str())]);
    assert_eq!(n[0]["decide"], Value::Null);
    act(&alex, skis, "skip-wait", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(sweep(&state).await.total(), 0);

    // a wait that is over in time says it when it is
    let lamp = ask_offer(&james, "lamp", 6_000, day(1)).await;
    assert_eq!(sweep(&state).await.offers, 0);
    let slept = "UPDATE requests SET decide_after = now() - interval '61 seconds' WHERE id = $1";
    exec(&state, slept, lamp).await;
    let swept = sweep(&state).await;
    assert_eq!((swept.ready, swept.offers), (1, 0));
    assert_eq!(sweep(&state).await.total(), 0);
    let n = notes(&alex).await;
    let body = format!("$60, done sleeping on it. The offer ends {}.", day_words(1));
    assert_eq!(said(&n), [("James asked for lamp", body.as_str())]);

    // put off, it's nobody's to act on until it's back
    let vase = ask_offer(&james, "vase", 2_000, day(5)).await;
    decide(&alex, vase, json!({ "decision": "later", "days": 7 }))
        .await
        .assert_status_ok();
    exec(&state, CLOSER, vase).await;
    assert_eq!(sweep(&state).await.offers, 0);
    notes(&alex).await;
    let back = "UPDATE requests SET parked_until = now() - interval '61 seconds' WHERE id = $1";
    exec(&state, back, vase).await;
    assert_eq!(sweep(&state).await.back, 1);
    let n = notes(&alex).await;
    let body = format!("$20. The offer ends {}.", day_words(1));
    assert_eq!(said(&n), [("Back from later: vase", body.as_str())]);
    assert_eq!(sweep(&state).await.total(), 0);
}

#[tokio::test]
async fn test_the_day_an_offer_ends_changes_with_the_request() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let tent = ask_offer(&james, "tent", 4_900, day(5)).await;
    // the same ask again is the same one, and one with another day isn't
    assert_eq!(ask_offer(&james, "tent", 4_900, day(5)).await, tent);
    let other = ask_offer(&james, "tent", 4_900, day(6)).await;
    assert_ne!(other, tent);
    act(&james, other, "withdraw", json!({}))
        .await
        .assert_status_ok();

    // told at night, it waits for the morning, unless the day moves meanwhile
    exec(&state, CLOSER, tent).await;
    notes(&alex).await;
    assert_eq!(sweep_at(&state, "2030-01-15T07:30:00Z").await.offers, 1);
    assert!(notes(&alex).await.is_empty());
    let v: Value = act(
        &james,
        tent,
        "edit",
        with(draft("tent", 4_900), json!({ "offer_ends": day(9) })),
    )
    .await
    .json();
    assert_eq!(v["offer_ends"], json!(day(9)));
    let last = v["events"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(
        last["data"]["changes"],
        json!([{ "field": "offer_ends", "from": day(1), "to": day(9) }])
    );
    assert_eq!(sweep_at(&state, "2030-01-15T13:00:00Z").await.total(), 0);
    assert!(notes(&alex).await.is_empty());
    exec(
        &state,
        "UPDATE requests SET offer_ends = offer_ends - 8 WHERE id = $1",
        tent,
    )
    .await;
    assert_eq!(sweep(&state).await.offers, 1);

    // an edit that says nothing of it leaves it, over or not
    let over = "UPDATE requests SET offer_ends = offer_ends - 3 WHERE id = $1";
    exec(&state, over, tent).await;
    let resp = act(&james, tent, "edit", draft("big tent", 4_900)).await;
    assert_eq!(resp.json::<Value>()["offer_ends"], json!(day(-2)));
    let same = with(draft("tent", 4_900), json!({ "offer_ends": day(-2) }));
    act(&james, tent, "edit", same).await.assert_status_ok();
    let bad = with(draft("tent", 4_900), json!({ "offer_ends": day(-1) }));
    assert_eq!(code(&act(&james, tent, "edit", bad).await), "invalid");

    // asked again, one that is over isn't asked with
    decide(&alex, tent, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    let v: Value = act(&james, tent, "again", json!({})).await.json();
    assert_eq!(v["offer_ends"], Value::Null);
    let again = id(&v);
    let v: Value = act(
        &james,
        again,
        "edit",
        with(draft("tent", 4_900), json!({ "offer_ends": day(3) })),
    )
    .await
    .json();
    assert_eq!(v["offer_ends"], json!(day(3)));
    decide(&alex, again, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    let v: Value = act(&james, again, "again", json!({})).await.json();
    assert_eq!(v["offer_ends"], json!(day(3)));
    let none = with(draft("tent", 4_900), json!({ "offer_ends": "" }));
    let v: Value = act(&james, id(&v), "edit", none).await.json();
    assert_eq!(v["offer_ends"], Value::Null);
}

/// A gift for the partner that they see from `until` on, with `more` said of
/// it. Every word of what it is is one of [`SECRETS`].
fn gift(cents: i64, until: String, more: Value) -> Value {
    with(
        json!({ "hidden_title": "Garden shears", "price_cents": cents, "category": "hobby",
                "link": "https://felco.example/2", "why": "Hers are blunt.", "use": "", "checked": "",
                "hidden_until": until }),
        more,
    )
}

const SECRETS: [&str; 8] = [
    "shears",
    "felco",
    "blunt",
    "hobby",
    "gloves",
    "rake",
    "secateurs",
    "roses",
];

/// Two of them, where hobby is off the partner's own list, to look for in what
/// they read.
async fn gift_household(state: &State) -> (TestServer, TestServer) {
    let (james, alex) = household(state).await;
    post(&alex, "/api/categories", json!({ "remove": ["hobby"] }))
        .await
        .assert_status_ok();
    (james, alex)
}

async fn ask_gift(server: &TestServer, cents: i64, until: String) -> i64 {
    let resp = post(server, "/api/requests", gift(cents, until, json!({}))).await;
    resp.assert_status_ok();
    id(&resp.json())
}

fn assert_kept(what: &str, text: &str) {
    let text = text.to_lowercase();
    for word in SECRETS {
        assert!(!text.contains(word), "{word} is in {what}: {text}");
    }
}

/// Nothing that `server` can read, and nothing that nod keeps but where only
/// whoever asked reads it from, says what the gifts `ids` are.
async fn assert_secret(state: &State, server: &TestServer, ids: &[i64]) {
    // each one's category is another's, so it isn't in the list of them
    let mut paths = vec![
        "/api/home".to_string(),
        "/api/stats".to_string(),
        "/api/spent?who=partner".to_string(),
        "/api/history?who=partner".to_string(),
        "/api/gifts".to_string(),
        "/api/wants?who=partner".to_string(),
        "/api/export.json".to_string(),
        "/api/export.csv".to_string(),
        "/api/notifications".to_string(),
    ];
    paths.extend(ids.iter().map(|id| format!("/api/requests/{id}")));
    for path in paths {
        let resp = server.get(&path).await;
        resp.assert_status_ok();
        assert_kept(&path, &resp.text());
    }
    for word in ["shears", "felco"] {
        let resp = server
            .get(&format!("/api/history?who=partner&q={word}"))
            .await;
        resp.assert_status_ok();
        assert_eq!(resp.json::<Value>()["requests"], json!([]), "{word}");
    }
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT (to_jsonb(r) - 'hidden')::text FROM requests r
         UNION ALL SELECT to_jsonb(e)::text FROM request_events e
         UNION ALL SELECT to_jsonb(n)::text FROM notifications n",
    )
    .fetch_all(&state.db)
    .await
    .unwrap();
    assert!(!rows.is_empty());
    for row in rows {
        assert_kept("the database", &row);
    }
}

/// Bring the day that gifts are seen from four days closer.
const NEARER: &str = "UPDATE requests SET hidden_until = hidden_until - 4 WHERE id = $1";

#[tokio::test]
async fn test_what_a_gift_is_is_kept_from_whom_its_for() {
    let state = get_state().await;
    let (james, alex) = gift_household(&state).await;
    let on_list = want(&james, json!({ "title": "Rack" })).await;
    for (more, why) in [
        (json!({ "hidden_until": day(0) }), "pick a day after today"),
        (
            json!({ "hidden_until": day(400) }),
            "pick a day after today",
        ),
        (json!({ "hidden_until": "soon" }), "must be a date like"),
        (json!({ "every": "month" }), "a subscription can't be kept"),
        (json!({ "want": on_list }), "your partner can see what's on"),
        (json!({ "hidden_until": "" }), "why now must be 1-500"),
        (json!({ "use": "hourly" }), "use must be one of"),
        (json!({ "category": "gift" }), "category must be one of"),
    ] {
        let more = with(json!({ "why": "" }), more);
        let resp = post(&james, "/api/requests", gift(4_900, day(20), more)).await;
        assert_eq!(code(&resp), "invalid");
        let message = resp.json::<Value>()["message"].to_string();
        assert!(message.contains(why), "{message}");
    }
    let resp = post(&james, "/api/requests", gift(900, day(20), json!({}))).await;
    assert_eq!(code(&resp), "small");
    let message = resp.json::<Value>()["message"].to_string();
    assert!(message.contains("approved right away"), "{message}");
    assert!(!message.contains("log it"), "{message}");

    let r = ask_gift(&james, 4_900, day(20)).await;
    assert_eq!(ask_gift(&james, 4_900, day(20)).await, r);
    let v = view(&james, r).await;
    for (key, is) in [
        ("title", json!("Garden shears")),
        ("category", json!("hobby")),
        ("link", json!("https://felco.example/2")),
        ("why", json!("Hers are blunt.")),
        ("use", Value::Null),
        ("items", Value::Null),
        ("price_cents", json!(4_900)),
        ("hidden_until", json!(day(20))),
        ("rated", Value::Null),
    ] {
        assert_eq!(v[key], is, "{key}");
    }
    assert_eq!(titles(&home(&james).await["mine"]), ["Garden shears"]);
    let n = notes(&alex).await;
    assert_eq!(said(&n), [("James asked for a gift for you", "$49")]);
    assert_eq!(n[0]["decide"]["price"], "$49");
    let v = view(&alex, r).await;
    for (key, is) in [
        ("title", json!("A gift for you")),
        ("category", json!("gift")),
        ("link", Value::Null),
        ("why", Value::Null),
        ("price_cents", json!(4_900)),
        ("hidden_until", json!(day(20))),
    ] {
        assert_eq!(v[key], is, "{key}");
    }
    assert_eq!(v["events"][0]["data"]["hidden_until"], json!(day(20)));
    assert_secret(&state, &alex, &[r]).await;

    // an edit says only that it is something else now
    let items = json!([{ "title": "Shears" }, { "title": "Gloves", "price_cents": 1_500 }]);
    let resp = act(
        &james,
        r,
        "edit",
        gift(4_000, String::new(), json!({ "items": items, "link": "" })),
    )
    .await;
    resp.assert_status_ok();
    let v: Value = resp.json();
    assert_eq!(v["items"][1]["title"], "Gloves");
    assert_eq!(v["hidden_until"], json!(day(20)));
    let changes =
        json!([{ "field": "price_cents", "from": 4_900, "to": 4_000 }, { "field": "gift" }]);
    let last = view(&alex, r).await["events"][1].clone();
    assert_eq!(last["data"]["changes"], changes);
    let same = gift(4_000, String::new(), json!({ "items": items, "link": "" }));
    act(&james, r, "edit", same).await.assert_status_ok();
    assert_eq!(view(&james, r).await["events"].as_array().unwrap().len(), 2);
    for (body, why) in [
        (
            gift(4_000, day(30), json!({})),
            "can't be changed in an edit",
        ),
        (
            gift(4_000, String::new(), json!({ "every": "year" })),
            "a subscription can't be kept",
        ),
    ] {
        let message = act(&james, r, "edit", body).await.text();
        assert!(message.contains(why), "{message}");
    }
    assert_secret(&state, &alex, &[r]).await;

    // it is found by what it is by whoever asked alone
    let found = async |server: &TestServer, query: &str| {
        let resp = server.get(&format!("/api/history?{query}")).await;
        resp.assert_status_ok();
        titles(&resp.json::<Value>()["requests"])
            .into_iter()
            .map(str::to_string)
            .collect::<Vec<_>>()
    };
    // and what the phone of whoever asked says doesn't tell
    act(&alex, r, "comment", json!({ "text": "What could it be?" }))
        .await
        .assert_status_ok();
    decide(&alex, r, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    assert_eq!(
        said(&notes(&james).await),
        [
            ("Alex on the gift", "What could it be?"),
            ("Alex said yes to the gift", "14 days to buy it.")
        ]
    );
    for (server, what, body) in [
        (&alex, "buy-for", json!({})),
        (&james, "worth", json!({ "rating": 5 })),
        (&alex, "gift", json!({ "gift": true })),
    ] {
        act(server, r, what, body)
            .await
            .assert_status(StatusCode::CONFLICT);
    }
    act(&james, r, "bought", json!({ "return_by": day(2) }))
        .await
        .assert_status_ok();
    act(&james, r, "comment", json!({ "text": "Wait and see." }))
        .await
        .assert_status_ok();
    assert_eq!(
        said(&notes(&alex).await),
        [
            ("James bought a gift for you", "$40"),
            ("James on a gift for you", "Wait and see.")
        ]
    );
    for (server, what, body) in [
        (&james, "worth", json!({ "rating": 5 })),
        (&james, "use", json!({ "used": "daily" })),
        (&alex, "gift", json!({ "gift": true })),
    ] {
        act(server, r, what, body)
            .await
            .assert_status(StatusCode::CONFLICT);
    }
    assert_eq!(found(&james, "q=gloves+garden").await, ["Garden shears"]);
    assert_eq!(found(&alex, "who=partner&q=gift").await, ["A gift for you"]);
    let spent = async |server: &TestServer, query: &str| {
        let resp = server.get(&format!("/api/spent{query}")).await;
        resp.assert_status_ok();
        resp.json::<Value>()["payments"][0].clone()
    };
    let mine = spent(&james, "").await;
    assert_eq!(
        (&mine["title"], &mine["category"]),
        (&json!("Garden shears"), &json!("gift"))
    );
    let theirs = spent(&alex, "?who=partner").await;
    assert_eq!(theirs["title"], "A gift for you");
    let copy = everything(&james).await;
    let asked = &copy["requests"][0];
    assert_eq!(asked["title"], "Garden shears");
    assert_eq!(asked["items"][1]["title"], "Gloves");
    assert_eq!(asked["category"], "hobby");
    assert!(paid(&james).await[0].contains("Garden shears,bought,hobby"));
    let rules: Value = james.get("/api/rules").await.json();
    assert_eq!(titles(&rules["earlier"]), ["Garden shears"]);
    assert_secret(&state, &alex, &[r]).await;

    // it isn't rated, before or after it's seen
    exec(
        &state,
        "UPDATE requests SET bought_at = bought_at - interval '100 days' WHERE id = $1",
        r,
    )
    .await;
    notes(&james).await;
    let swept = sweep(&state).await;
    assert_eq!((swept.keeping, swept.worth, swept.uses), (0, 0, 0));
    exec(
        &state,
        "UPDATE requests SET return_ask_on = return_by - 3 WHERE id = $1",
        r,
    )
    .await;
    assert_eq!(sweep(&state).await.keeping, 1);
    assert_eq!(notes(&james).await[0]["title"], "Keeping the gift?");
    let h = home(&james).await;
    assert_eq!((&h["worth_due"], &h["use_due"]), (&json!([]), &json!([])));
}

#[tokio::test]
async fn test_a_gift_is_seen_from_its_day_on() {
    let state = get_state().await;
    let (james, alex) = gift_household(&state).await;
    let r = ask_gift(&james, 4_900, day(5)).await;
    notes(&alex).await;
    let hidden = async |server: &TestServer, req: i64, until: String| {
        act(server, req, "hidden", json!({ "until": until })).await
    };
    assert_eq!(
        hidden(&alex, r, day(1)).await.status_code(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(code(&hidden(&james, r, day(0)).await), "invalid");
    // leaving the day out doesn't show it
    act(&james, r, "hidden", json!({}))
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);

    // whoever asked is reminded the day before, at a time of day
    assert_eq!(sweep(&state).await.total(), 0);
    exec(&state, NEARER, r).await;
    assert_eq!(sweep_at(&state, "2030-01-15T07:30:00Z").await.surprises, 1);
    assert_eq!(sweep_at(&state, "2030-01-15T07:31:00Z").await.total(), 0);
    assert!(notes(&james).await.is_empty());
    sweep_at(&state, "2030-01-15T14:00:00Z").await;
    assert_eq!(
        said(&notes(&james).await),
        [(
            "Alex sees what your gift is tomorrow",
            "$49. Pick a later day if you haven't given it yet."
        )]
    );
    let v: Value = hidden(&james, r, day(5)).await.json();
    assert_eq!(v["hidden_until"], json!(day(5)));
    let last = v["events"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(
        (&last["kind"], &last["data"]),
        (
            &json!("gift_day"),
            &json!({ "from": day(1), "until": day(5) })
        )
    );
    // the same day is no change
    let v: Value = hidden(&james, r, day(5)).await.json();
    assert_eq!(v["events"].as_array().unwrap().len(), 2);
    assert_secret(&state, &alex, &[r]).await;

    // one said at night isn't, if the day moved by the morning
    exec(&state, NEARER, r).await;
    assert_eq!(sweep_at(&state, "2030-01-16T07:30:00Z").await.surprises, 1);
    hidden(&james, r, day(5)).await.assert_status_ok();
    sweep_at(&state, "2030-01-16T14:00:00Z").await;
    assert!(notes(&james).await.is_empty());

    // on the day, what it is is on the request, for good
    let items = json!([{ "title": "Shears" }, { "title": "Gloves" }]);
    act(
        &james,
        r,
        "edit",
        gift(4_900, String::new(), json!({ "items": items })),
    )
    .await
    .assert_status_ok();
    notes(&alex).await;
    exec(&state, NEARER, r).await;
    let today = "UPDATE requests SET hidden_until = hidden_until - 1 WHERE id = $1";
    exec(&state, today, r).await;
    assert_eq!(sweep(&state).await.surprises, 1);
    assert_eq!(sweep(&state).await.total(), 0);
    assert!(notes(&james).await.is_empty());
    assert!(notes(&alex).await.is_empty());
    let v = view(&alex, r).await;
    for (key, is) in [
        ("title", json!("Garden shears")),
        ("category", json!("hobby")),
        ("link", json!("https://felco.example/2")),
        ("why", json!("Hers are blunt.")),
        ("use", Value::Null),
        ("hidden_until", Value::Null),
    ] {
        assert_eq!(v[key], is, "{key}");
    }
    assert_eq!(v["items"][1]["title"], "Gloves");
    let last = v["events"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(
        (&last["kind"], &last["by"]),
        (&json!("shown"), &Value::Null)
    );
    assert_eq!(
        hidden(&james, r, day(5)).await.status_code(),
        StatusCode::CONFLICT
    );
    let resp = act(
        &james,
        r,
        "again",
        json!({ "draft": gift(4_900, day(5), json!({})) }),
    )
    .await;
    assert!(resp.text().contains("has seen what it is"));
    // it can go on without what a gift isn't asked
    let plain = json!({ "title": "Shears", "price_cents": 4_900, "category": "hobby",
                        "why": "", "use": "", "checked": "" });
    act(&james, r, "edit", plain).await.assert_status_ok();
    decide(&alex, r, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    assert_eq!(notes(&james).await[0]["title"], "Alex said yes to Shears");

    // or it is shown at once
    let other = ask_gift(&james, 4_900, day(20)).await;
    let v: Value = hidden(&james, other, String::new()).await.json();
    assert_eq!(v["hidden_until"], Value::Null);
    assert_eq!(view(&alex, other).await["title"], "Garden shears");
    let last = v["events"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(
        (&last["kind"], &last["by"]),
        (&json!("shown"), &json!("James"))
    );

    // one for tomorrow needs no reminder
    ask_gift(&james, 4_900, day(1)).await;
    assert_eq!(sweep(&state).await.surprises, 0);
}

#[tokio::test]
async fn test_a_gift_asked_for_again_is_the_same_surprise() {
    let state = get_state().await;
    let (james, alex) = gift_household(&state).await;
    // through a wait, a not now, and an offer
    let first = {
        let more = json!({ "offer_ends": day(3) });
        let resp = post(&james, "/api/requests", gift(6_000, day(20), more)).await;
        id(&resp.json())
    };
    let slept = "UPDATE requests SET decide_after = now() - interval '61 seconds' WHERE id = $1";
    exec(&state, slept, first).await;
    sweep(&state).await;
    assert_eq!(
        said(&notes(&james).await),
        [(
            "Still want the gift?",
            "$60. You slept on it, and Alex can decide now."
        )]
    );
    let n = notes(&alex).await;
    let body = format!("$60, done sleeping on it. The offer ends {}.", day_words(3));
    assert_eq!(
        said(&n),
        [("James asked for a gift for you", body.as_str())]
    );
    decide(&alex, first, json!({ "decision": "later", "days": 7 }))
        .await
        .assert_status_ok();
    let back = "UPDATE requests SET parked_until = now() - interval '61 seconds' WHERE id = $1";
    exec(&state, back, first).await;
    sweep(&state).await;
    let n = notes(&alex).await;
    assert_eq!(n[0]["title"], "Back from later: a gift for you");
    assert_eq!(n[0]["decide"]["price"], "$60");
    exec(
        &state,
        "UPDATE requests SET offer_ends = offer_ends - 2 WHERE id = $1",
        first,
    )
    .await;
    sweep(&state).await;
    let n = notes(&alex).await;
    let title = format!("Offer ends {}: a gift for you", day_words(1));
    assert_eq!(n[0]["title"], title.as_str());
    decide(&alex, first, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    let j = notes(&james).await;
    assert_eq!(
        j.iter()
            .map(|n| n["title"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [
            "Alex said not now to the gift",
            "Still want the gift?",
            "Alex said no to the gift"
        ]
    );
    // it isn't an idea for a gift to whoever asked for it
    let ideas: Value = alex.get("/api/gifts").await.json();
    assert_eq!(ideas["requests"], json!([]));
    let answered = &everything(&alex).await["partner_requests"][0];
    assert_eq!(answered["title"], "A gift for you");
    assert_secret(&state, &alex, &[first]).await;

    // asked again on another day, both are seen on that one
    let resp = act(
        &james,
        first,
        "again",
        json!({ "draft": gift(4_900, day(30), json!({})) }),
    )
    .await;
    resp.assert_status_ok();
    let second = id(&resp.json());
    for r in [first, second] {
        assert_eq!(view(&alex, r).await["hidden_until"], json!(day(30)));
        assert_eq!(view(&james, r).await["title"], "Garden shears");
    }
    // without one, on the same
    act(&james, second, "withdraw", json!({}))
        .await
        .assert_status_ok();
    let third = id(&act(&james, second, "again", json!({})).await.json());
    assert_eq!(view(&james, third).await["hidden_until"], json!(day(30)));
    let all = [first, second, third];
    let mut moved = json!({ "until": day(1) });
    act(&james, second, "hidden", moved.take())
        .await
        .assert_status_ok();
    for r in all {
        assert_eq!(view(&james, r).await["hidden_until"], json!(day(1)));
    }
    assert_secret(&state, &alex, &all).await;

    // they are one to be reminded of
    for r in all {
        exec(
            &state,
            "UPDATE requests SET hidden_told = false WHERE id = $1",
            r,
        )
        .await;
    }
    notes(&james).await;
    assert_eq!(sweep(&state).await.surprises, 1);
    let n = notes(&james).await;
    assert_eq!(
        (n.len(), n[0]["url"].clone()),
        (1, json!(format!("/nod/r/{third}")))
    );
    assert_eq!(sweep(&state).await.total(), 0);
    act(&james, first, "hidden", json!({ "until": "" }))
        .await
        .assert_status_ok();
    for r in all {
        assert_eq!(view(&alex, r).await["title"], "Garden shears");
    }
}

#[tokio::test]
async fn test_a_gift_bought_without_asking_is_kept_too() {
    let state = get_state().await;
    let (james, alex) = gift_household(&state).await;
    let on_list = want(&james, json!({ "title": "Rack" })).await;
    let body = |more: Value| {
        with(
            json!({ "hidden_title": "Rake", "price_cents": 6_000, "category": "hobby",
                    "why": "For the roses.", "hidden_until": day(20) }),
            more,
        )
    };
    for more in [
        json!({ "want": on_list }),
        json!({ "every": "month", "next_on": day(3) }),
        json!({ "hidden_until": day(-1) }),
    ] {
        assert_eq!(code(&record(&james, body(more)).await), "invalid");
    }
    let resp = record(&james, body(json!({ "price_cents": 900 }))).await;
    assert_eq!(code(&resp), "small");
    assert!(resp.text().contains("once you've given it"));

    let resp = record(&james, body(json!({}))).await;
    resp.assert_status_ok();
    let v: Value = resp.json();
    assert_eq!(
        (&v["title"], &v["why"]),
        (&json!("Rake"), &json!("For the roses."))
    );
    let r = id(&v);
    let again = record(&james, body(json!({}))).await;
    assert_eq!(id(&again.json()), r);
    // what else is the same is another gift
    let other = record(&james, body(json!({ "hidden_title": "Secateurs" }))).await;
    let other = id(&other.json());
    assert_ne!(other, r);
    let n = notes(&alex).await;
    assert_eq!(
        said(&n),
        [("James bought a gift for you without asking", "$60."); 2]
    );
    assert_eq!(
        titles(&home(&alex).await["partner_unasked"]),
        ["A gift for you", "A gift for you"]
    );
    assert_secret(&state, &alex, &[r, other]).await;

    // put right, and taken back
    act(&james, r, "correct", json!({ "actual_cents": 6_500 }))
        .await
        .assert_status_ok();
    act(&james, other, "not-bought", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(
        said(&notes(&alex).await),
        [
            ("James corrected what a gift for you cost", "$65, not $60."),
            (
                "James hasn't bought a gift for you after all",
                "It was marked as bought without asking."
            )
        ]
    );
    // a new name for its category reaches it where it is kept, and there alone
    let rename = json!({ "rename": [{ "from": "hobby", "to": "garden" }] });
    post(&james, "/api/categories", rename)
        .await
        .assert_status_ok();
    assert_eq!(view(&james, r).await["category"], "garden");
    assert_eq!(view(&alex, r).await["category"], "gift");

    // once the partner left it is what it is, for whoever joins next
    leave(&alex, "password2").await.assert_status_ok();
    let v = view(&james, r).await;
    assert_eq!(
        (&v["title"], &v["hidden_until"]),
        (&json!("Rake"), &Value::Null)
    );
    let hidden: i64 = sqlx::query_scalar("SELECT count(*) FROM requests WHERE hidden IS NOT NULL")
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(hidden, 0);
    // and there is nobody to surprise
    let resp = record(&james, body(json!({ "category": "home" }))).await;
    resp.assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_the_database_refuses_a_gift_with_what_it_is_on_it() {
    let state = get_state().await;
    let (james, _alex) = household(&state).await;
    let r = ask_gift(&james, 4_900, day(20)).await;
    // as an edit by a server that doesn't know of gifts would
    for set in [
        "title = 'Shears'",
        "link = 'https://felco.example'",
        "why = 'blunt'",
        "use_freq = 'daily'",
        "items = '[]'",
        "every = 'month'",
        "hidden = NULL",
        "hidden_until = NULL",
    ] {
        let sql = format!("UPDATE requests SET {set} WHERE id = $1");
        let e = sqlx::query(sqlx::AssertSqlSafe(sql))
            .bind(r)
            .execute(&state.db)
            .await
            .unwrap_err();
        assert!(
            e.to_string().contains("requests_hidden_apart"),
            "{set}: {e}"
        );
    }
}

#[tokio::test]
async fn test_whoever_paid_is_asked_about_returning_it() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let hat = id(&ask(&james, "hat", 2_000).await);
    act(&alex, hat, "buy-for", json!({}))
        .await
        .assert_status_ok();
    let by = json!({ "return_by": day(10) });
    act(&james, hat, "return-by", by.clone())
        .await
        .assert_status(StatusCode::FORBIDDEN);
    act(&alex, hat, "return-by", by).await.assert_status_ok();
    notes(&james).await;
    notes(&alex).await;
    exec(&state, ASK_TO_KEEP, hat).await;
    assert_eq!(sweep(&state).await.keeping, 1);
    assert!(notes(&james).await.is_empty());
    assert_eq!(notes(&alex).await[0]["keeping"], true);
    assert_eq!(home(&james).await["returns_due"], json!([]));
    assert_eq!(home(&alex).await["returns_due"][0]["title"], "hat");
}

#[tokio::test]
async fn test_what_isnt_spent_counts_toward_a_goal_from_when_it_is_set() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let early = id(&ask(&james, "early", 5_000).await);
    act(&james, early, "withdraw", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(home(&james).await["goal"], Value::Null);
    for bad in [
        json!({ "title": " ", "price_cents": 100 }),
        json!({ "title": "x", "price_cents": 0 }),
    ] {
        let resp = post(&james, "/api/goal", bad).await;
        assert_eq!(code(&resp), "invalid");
    }
    let trip = json!({ "title": " A trip ", "price_cents": 120_000 });
    let v: Value = post(&james, "/api/goal", trip).await.json();
    assert_eq!(v["goal"]["title"], "A trip");
    assert_eq!(v["goal"]["kept_cents"], 0);

    let hat = id(&ask(&james, "hat", 2_000).await);
    let v = view(&james, hat).await;
    assert_eq!(v["goal"]["title"], "A trip");
    // only their own
    assert_eq!(view(&alex, hat).await["goal"], Value::Null);
    assert_eq!(home(&alex).await["goal"], Value::Null);
    decide(&alex, hat, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    assert_eq!(home(&james).await["goal"]["kept_cents"], 2_000);

    // changing it keeps what counted; one removed and set again starts over
    let bike = json!({ "title": "A bike", "price_cents": 80_000 });
    let v: Value = post(&james, "/api/goal", bike.clone()).await.json();
    assert_eq!(v["goal"]["title"], "A bike");
    assert_eq!(v["goal"]["kept_cents"], 2_000);
    let v: Value = post(&james, "/api/goal/remove", json!({})).await.json();
    assert_eq!(v["goal"], Value::Null);
    post(&james, "/api/goal", bike).await.assert_status_ok();
    let v: Value = james.get("/api/goal").await.json();
    assert_eq!(v["goal"]["kept_cents"], 0);
}

#[tokio::test]
async fn test_both_save_for_one_thing_and_the_same_money_counts_toward_their_own() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let early = id(&ask(&alex, "early", 5_000).await);
    act(&alex, early, "withdraw", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(home(&james).await["shared_goal"], Value::Null);
    let bad = json!({ "title": " ", "price_cents": 100 });
    let resp = post(&james, "/api/goal/shared", bad).await;
    assert_eq!(code(&resp), "invalid");
    let trip = json!({ "title": "A trip", "price_cents": 120_000 });
    post(&james, "/api/goal", trip).await.assert_status_ok();
    notes(&alex).await;
    notes(&james).await;

    let couch = json!({ "title": " A couch ", "price_cents": 90_000 });
    let v: Value = post(&james, "/api/goal/shared", couch.clone()).await.json();
    assert_eq!(v["goal"]["title"], "A trip");
    assert_eq!(v["shared_goal"]["title"], "A couch");
    assert_eq!(v["shared_goal"]["kept_cents"], 0);
    let n = notes(&alex).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["title"], "James set a goal for both of you");
    assert_eq!(
        n[0]["body"],
        "A couch, $900. What either of you asks for and doesn't buy counts toward it."
    );
    assert_eq!(n[0]["url"], "/nod/goal");
    assert!(notes(&james).await.is_empty());
    // the same again is no news
    post(&james, "/api/goal/shared", couch)
        .await
        .assert_status_ok();
    assert!(notes(&alex).await.is_empty());

    // what either of them doesn't spend counts, and toward james's own only his
    let hat = id(&ask(&james, "hat", 2_000).await);
    for (who, own) in [(&james, json!("A trip")), (&alex, Value::Null)] {
        let v = view(who, hat).await;
        assert_eq!(v["shared_goal"]["title"], "A couch");
        assert_eq!(v["goal"]["title"], own);
    }
    decide(&alex, hat, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    let bag = id(&ask(&alex, "bag", 3_000).await);
    act(&alex, bag, "withdraw", json!({}))
        .await
        .assert_status_ok();
    for who in [&james, &alex] {
        assert_eq!(home(who).await["shared_goal"]["kept_cents"], 5_000);
    }
    assert_eq!(home(&james).await["goal"]["kept_cents"], 2_000);
    let theirs: Value = alex.get("/api/goal").await.json();
    assert_eq!(theirs["goal"], Value::Null, "james's own is still secret");

    // alex may change it, which keeps what counted, and remove it
    notes(&james).await;
    let sofa = json!({ "title": "A sofa", "price_cents": 80_000 });
    let v: Value = post(&alex, "/api/goal/shared", sofa).await.json();
    assert_eq!(v["shared_goal"]["kept_cents"], 5_000);
    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Alex changed your shared goal");
    assert_eq!(n[0]["body"], "It's now A sofa, $800.");
    let copy: Value = james.get("/api/export.json").await.json();
    assert_eq!(copy["saving_for"]["title"], "A trip");
    assert_eq!(copy["saving_for_together"]["title"], "A sofa");
    for _ in 0..2 {
        let v: Value = post(&alex, "/api/goal/shared/remove", json!({}))
            .await
            .json();
        assert_eq!(v["shared_goal"], Value::Null);
    }
    let n = notes(&james).await;
    assert_eq!(n.len(), 1, "once");
    assert_eq!(n[0]["title"], "Alex removed your shared goal");
    assert_eq!(n[0]["body"], "It was A sofa, $800.");
    assert_eq!(home(&james).await["goal"]["title"], "A trip");
}

#[tokio::test]
async fn test_a_shared_goal_takes_two_and_ends_when_one_leaves() {
    let state = get_state().await;
    let alone = client(&state);
    create_household(&alone, "robin", "Robin").await;
    let couch = json!({ "title": "A couch", "price_cents": 90_000 });
    post(&alone, "/api/goal/shared", couch.clone())
        .await
        .assert_status(StatusCode::CONFLICT);

    let (james, alex) = household(&state).await;
    let trip = json!({ "title": "A trip", "price_cents": 120_000 });
    post(&james, "/api/goal", trip).await.assert_status_ok();
    post(&james, "/api/goal/shared", couch)
        .await
        .assert_status_ok();
    let v: Value = alone.get("/api/goal").await.json();
    assert_eq!(v["shared_goal"], Value::Null, "not another household's");
    leave(&alex, "password2").await.assert_status_ok();
    let v: Value = james.get("/api/goal").await.json();
    assert_eq!(v["shared_goal"], Value::Null);
    assert_eq!(v["goal"]["title"], "A trip");
}

/// `server` asks for something for both, of which they pay `own` percent.
async fn ask_split(server: &TestServer, title: &str, cents: i64, own: i32) -> i64 {
    let d = with(draft(title, cents), json!({ "own_share": own }));
    let resp = post(server, "/api/requests", d).await;
    resp.assert_status_ok();
    id(&resp.json())
}

/// A monthly subscription that James asked for and the two split in half.
async fn split_subscription(james: &TestServer, alex: &TestServer) -> i64 {
    let d = with(
        draft("Netflix", 1_501),
        json!({ "every": "month", "own_share": 50 }),
    );
    let sub = id(&post(james, "/api/requests", d).await.json());
    act(alex, sub, "skip-wait", json!({}))
        .await
        .assert_status_ok();
    decide(alex, sub, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(james, sub, "bought", json!({}))
        .await
        .assert_status_ok();
    notes(james).await;
    notes(alex).await;
    sub
}

#[tokio::test]
async fn test_what_two_buy_together_counts_for_each_at_their_part() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    limited(&james, &alex).await;
    let sofa = json!({ "title": "A sofa", "price_cents": 90_000 });
    post(&james, "/api/goal/shared", sofa)
        .await
        .assert_status_ok();
    let trip = json!({ "title": "A trip", "price_cents": 120_000 });
    post(&alex, "/api/goal", trip).await.assert_status_ok();
    notes(&alex).await;
    notes(&james).await;

    let lamp = ask_split(&james, "lamp", 4_900, 30).await;
    // not buying it is money alex doesn't spend either
    assert_eq!(view(&alex, lamp).await["goal"]["title"], "A trip");
    assert_eq!(view(&james, lamp).await["goal"], Value::Null);
    let n = notes(&alex).await;
    assert_eq!(
        said(&n),
        [("James asked for lamp", "$49 ($34.30 of it yours)")]
    );
    for who in [&james, &alex] {
        let v = view(who, lamp).await;
        assert_eq!(v["price_cents"], 4_900, "all of it");
        assert_eq!(
            (&v["own_share"], &v["sharer"]),
            (&json!(30), &json!("Alex"))
        );
        assert_eq!(v["sharer_id"], me(&alex).await);
        assert_eq!(v["events"][0]["data"]["own_share"], 30);
    }
    // it's both of theirs, so neither buys it for the other
    act(&alex, lamp, "buy-for", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);

    decide(&alex, lamp, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    let standing = async |who: &TestServer| {
        let h = home(who).await;
        let (a, b) = (&h["allowance"], &h["buys"]);
        (
            a["open_cents"].as_i64().unwrap(),
            a["spent_cents"].as_i64().unwrap(),
            b["open"].as_i64().unwrap(),
            b["bought"].as_i64().unwrap(),
        )
    };
    assert_eq!(standing(&james).await, (1_470, 0, 1, 0));
    assert_eq!(standing(&alex).await, (3_430, 0, 1, 0));
    act(&james, lamp, "bought", json!({ "actual_cents": 5_000 }))
        .await
        .assert_status_ok();
    assert_eq!(standing(&james).await, (0, 1_500, 0, 1));
    assert_eq!(standing(&alex).await, (0, 3_500, 0, 1));
    act(&james, lamp, "correct", json!({ "actual_cents": 6_001 }))
        .await
        .assert_status_ok();
    let n = notes(&alex).await;
    assert_eq!(
        said(&n),
        [
            (
                "James bought lamp",
                "$50 ($35 of it yours), approved at $49."
            ),
            (
                "James corrected what lamp cost",
                "$60.01 ($42.01 of it yours), not $50. You approved $49."
            ),
        ]
    );

    // the payments behind each one's stats, which add up to all of it
    for (who, side, part, other) in [
        (&james, "mine", 1_800, 4_201),
        (&alex, "partner", 1_800, 4_201),
    ] {
        let stats: Value = who.get("/api/stats").await.json();
        let months = stats[side]["months"].as_array().unwrap();
        assert_eq!(months.last().unwrap()["bought_cents"], part, "{side}");
        assert_eq!(stats[side]["categories"][0]["spent_cents"], part);
        let (own, theirs) = if side == "mine" {
            (part, other)
        } else {
            (other, part)
        };
        for (query, cents) in [("who=me", own), ("who=partner", theirs)] {
            let p: Value = who.get(&format!("/api/spent?{query}")).await.json();
            let first = &p["payments"][0];
            assert_eq!((&p["cents"], &p["count"]), (&json!(cents), &json!(1)));
            assert_eq!(
                (&first["cents"], &first["of_cents"], &first["for"]),
                (&json!(cents), &json!(6_001), &Value::Null)
            );
        }
    }
    for (who, line) in [(&james, "18.00"), (&alex, "42.01")] {
        assert_eq!(
            paid(who).await,
            [format!("{},lamp,bought together,tech,,{line}", day(0))]
        );
    }
    let copy = everything(&james).await["requests"][0].clone();
    assert_eq!(
        (&copy["split_with"], &copy["your_percent"]),
        (&json!("Alex"), &json!(30))
    );
    let copy = everything(&alex).await["partner_requests"][0].clone();
    assert_eq!(
        (&copy["your_percent"], &copy["actual_cents"]),
        (&json!(70), &json!(6_001))
    );

    // returned, each has their part back, and both save all of it
    act(&james, lamp, "returned", json!({}))
        .await
        .assert_status_ok();
    let n = notes(&alex).await;
    assert_eq!(
        said(&n),
        [("James returned lamp", "$60.01 back ($42.01 of it yours).")]
    );
    for (who, cents) in [(&james, 1_800), (&alex, 4_201)] {
        assert_eq!(standing(who).await, (0, 0, 0, 0));
        let h = home(who).await;
        assert_eq!(h["kept_year_cents"], cents);
        assert_eq!(h["shared_goal"]["kept_cents"], 6_001);
        let own = if cents == 4_201 {
            json!(cents)
        } else {
            Value::Null
        };
        assert_eq!(h["goal"]["kept_cents"], own);
        let p: Value = who.get("/api/spent").await.json();
        assert_eq!(p["kept_cents"], cents);
        assert_eq!(
            (&p["kept"][0]["cents"], &p["kept"][0]["of_cents"]),
            (&json!(cents), &json!(6_001))
        );
    }
}

#[tokio::test]
async fn test_a_split_is_asked_for_changed_and_taken_off() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let asking = |cents: i64, more: Value| with(draft("rug", cents), more);
    for (more, why) in [
        (
            json!({ "own_share": 0 }),
            "your part must be 1 to 100 percent",
        ),
        (
            json!({ "own_share": 101 }),
            "your part must be 1 to 100 percent",
        ),
        (
            json!({ "own_share": 50, "approval": "auto" }),
            "your partner pays a part of it, so they have to approve it",
        ),
    ] {
        let resp = post(&james, "/api/requests", asking(500, more)).await;
        assert_eq!(code(&resp), "invalid");
        assert_eq!(resp.json::<Value>()["message"], why);
    }
    let secret = gift(4_000, day(9), json!({ "own_share": 50 }));
    let resp = post(&james, "/api/requests", secret).await;
    assert_eq!(
        resp.json::<Value>()["message"],
        "what your partner pays a part of can't be a surprise"
    );

    // alex's money too, so it's asked for however small it is
    let gum = ask_split(&james, "gum", 500, 50).await;
    assert_eq!(view(&james, gum).await["state"], "waiting");
    // sent twice it's one, and another split is another ask
    assert_eq!(ask_split(&james, "gum", 500, 50).await, gum);
    assert_ne!(ask_split(&james, "gum", 500, 40).await, gum);

    // $180 cools off first, and the sweep says what of it is theirs
    notes(&alex).await;
    let rug = ask_split(&james, "rug", 18_000, 50).await;
    assert_eq!(view(&alex, rug).await["state"], "cooling");
    assert!(notes(&alex).await.is_empty());
    let over = "UPDATE requests SET decide_after = now() - interval '1 minute' WHERE id = $1";
    exec(&state, over, rug).await;
    sweep(&state).await;
    let n = notes(&alex).await;
    assert_eq!(
        said(&n),
        [(
            "James asked for rug",
            "$180 ($90 of it yours), done sleeping on it."
        )]
    );

    // an edit that says nothing of it leaves it
    yes_once(&alex, rug, &["measure the room"], false).await;
    let v: Value = act(&james, rug, "edit", asking(4_000, json!({})))
        .await
        .json();
    assert_eq!(v["own_share"], 50);
    let n = notes(&alex).await;
    assert!(
        n[0]["body"]
            .as_str()
            .unwrap()
            .starts_with("$40 ($20 of it yours). Your yes was"),
        "{n:?}"
    );
    for (own, from, to) in [
        (json!(20), json!(50), json!(20)),
        (json!(100), json!(20), Value::Null),
    ] {
        let d = asking(4_000, json!({ "own_share": own }));
        let v: Value = act(&james, rug, "edit", d).await.json();
        assert_eq!(v["own_share"], to);
        assert_eq!(v["sharer_id"].is_null(), to.is_null());
        assert_eq!(
            v["events"].as_array().unwrap().last().unwrap()["data"]["changes"],
            json!([{ "field": "own_share", "from": from, "to": to }])
        );
    }

    // asked for again it's split as before, unless it says otherwise
    let bag = ask_split(&alex, "bag", 3_000, 60).await;
    decide(&james, bag, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    let v: Value = act(&alex, bag, "again", json!({})).await.json();
    assert_eq!(
        (&v["own_share"], &v["sharer"]),
        (&json!(60), &json!("James"))
    );
    let again = id(&v);
    act(&alex, again, "withdraw", json!({}))
        .await
        .assert_status_ok();
    let d = with(draft("bag", 3_000), json!({ "own_share": 100 }));
    let v: Value = act(&alex, again, "again", json!({ "draft": d }))
        .await
        .json();
    assert_eq!(v["own_share"], Value::Null);

    // alone there is nobody to split it with
    let alone = client(&state);
    create_household(&alone, "robin", "Robin").await;
    post(
        &alone,
        "/api/requests",
        asking(3_000, json!({ "own_share": 50 })),
    )
    .await
    .assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_a_split_subscription_is_both_of_theirs() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    limited(&james, &alex).await;
    let sub = split_subscription(&james, &alex).await;
    exec(&state, DUE, sub).await;
    for (who, cents) in [(&james, 751), (&alex, 750)] {
        let h = home(who).await;
        assert_eq!(h["subs"][0]["id"], sub);
        assert_eq!(h["subs"][0]["mine"], json!(cents == 751));
        assert_eq!(h["partner_subs"][0]["id"], sub);
        assert_eq!(h["allowance"]["spent_cents"], cents);
        assert_eq!(h["allowance"]["due_cents"], cents);
    }
    assert_eq!(sweep(&state).await.renewed, 1);
    for (who, cents) in [(&james, 751), (&alex, 750)] {
        assert_eq!(home(who).await["allowance"]["spent_cents"], 2 * cents);
        let p: Value = who.get("/api/spent").await.json();
        assert_eq!(p["count"], 2);
        for payment in p["payments"].as_array().unwrap() {
            assert_eq!(payment["cents"], cents);
            assert_eq!(payment["of_cents"], 1_501);
        }
        let lines = paid(who).await;
        assert_eq!(lines.len(), 2, "{lines:?}");
    }
    let copy = everything(&alex).await["partner_requests"][0].clone();
    assert_eq!(copy["payments"][0]["cents"], 1_501);

    let more = json!({ "price_cents": 1_600 });
    act(&james, sub, "change", more).await.assert_status_ok();
    let n = notes(&alex).await;
    assert_eq!(
        said(&n),
        [(
            "Netflix is $16 a month now",
            "James's subscription was $15.01. $8 a month of it is yours now."
        )]
    );
    // it's whoever asked for it who changes and cancels it
    act(&alex, sub, "cancel", json!({}))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    // another plan is split as this one is, and says what this one costs
    let plan = with(
        draft("Netflix", 2_000),
        json!({ "every": "month", "own_share": 30 }),
    );
    let v: Value = act(&james, sub, "again", json!({ "draft": plan }))
        .await
        .json();
    assert_eq!(
        v["instead_of"],
        json!({ "cents": 1_600, "every": "month", "own_share": 50 })
    );
}

#[tokio::test]
async fn test_what_was_split_with_someone_who_left_is_the_others_alone() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    limited(&james, &alex).await;
    let sub = split_subscription(&james, &alex).await;
    exec(&state, DUE, sub).await;
    sweep(&state).await;
    let waiting = ask_split(&james, "rug", 3_000, 40).await;
    let mut ids = vec![];
    for title in ["lamp", "chair"] {
        let r = ask_split(&james, title, 4_000, 30).await;
        decide(&alex, r, json!({ "decision": "yes" }))
            .await
            .assert_status_ok();
        ids.push(r);
    }
    let [approved, bought] = ids[..] else {
        unreachable!()
    };
    act(&james, bought, "bought", json!({}))
        .await
        .assert_status_ok();
    let before = home(&james).await["allowance"].clone();
    assert_eq!(before["spent_cents"], 2 * 751 + 1_200);
    leave(&alex, "password2").await.assert_status_ok();

    // what was spent stays as it was, and what is to come is all his
    let after = home(&james).await["allowance"].clone();
    assert_eq!(after["spent_cents"], before["spent_cents"]);
    assert_eq!(before["open_cents"], 1_200);
    assert_eq!(after["open_cents"], 4_000);
    for r in [sub, waiting, approved] {
        let v = view(&james, r).await;
        assert_eq!(
            (&v["own_share"], &v["sharer_id"]),
            (&Value::Null, &Value::Null)
        );
        let last = v["events"].as_array().unwrap().last().unwrap().clone();
        assert_eq!(
            (&last["kind"], &last["by"], &last["data"]),
            (&json!("unsplit"), &Value::Null, &json!({ "with": "Alex" }))
        );
    }
    let v = view(&james, sub).await;
    assert_eq!(
        (&v["paid_cents"], &v["renew_cents"]),
        (&json!(1_502), &json!(1_501))
    );
    // what they bought together still says so, until it's undone
    let v = view(&james, bought).await;
    assert_eq!(
        (&v["own_share"], &v["sharer"]),
        (&json!(30), &json!("Alex"))
    );
    let v: Value = act(&james, bought, "not-bought", json!({})).await.json();
    assert_eq!(
        (&v["state"], &v["own_share"]),
        (&json!("approved"), &Value::Null)
    );
    act(&james, bought, "bought", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(
        home(&james).await["allowance"]["spent_cents"],
        2 * 751 + 4_000
    );
    // nothing more can be split until someone joins
    let d = with(draft("rug", 3_000), json!({ "own_share": 40 }));
    act(&james, waiting, "edit", d)
        .await
        .assert_status(StatusCode::CONFLICT);
}

#[tokio::test]
async fn test_what_was_paid_of_what_someone_who_left_asked_for_stays() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    limited(&james, &alex).await;
    let sub = split_subscription(&james, &alex).await;
    exec(&state, DUE, sub).await;
    sweep(&state).await;
    for (title, refused) in [("lamp", false), ("chair", true)] {
        let r = ask_split(&james, title, 4_000, 30).await;
        let answer = if refused { "no" } else { "yes" };
        decide(&alex, r, json!({ "decision": answer }))
            .await
            .assert_status_ok();
        if !refused {
            act(&james, r, "bought", json!({})).await.assert_status_ok();
        }
    }
    let before = home(&alex).await["allowance"].clone();
    assert_eq!(before["spent_cents"], 2 * 750 + 2_800);
    assert_eq!(home(&alex).await["buys"]["bought"], 2);

    leave(&james, "password1").await.assert_status_ok();
    let h = home(&alex).await;
    assert_eq!(h["allowance"]["spent_cents"], before["spent_cents"]);
    assert_eq!(h["allowance"]["due_cents"], 0);
    assert_eq!(h["subs"], json!([]));
    let hist: Value = alex.get("/api/history").await.json();
    let mut small: Vec<_> = hist["small_buys"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["title"].as_str().unwrap(),
                s["price_cents"].as_i64().unwrap(),
            )
        })
        .collect();
    small.sort_unstable();
    assert_eq!(small, [("Netflix", 750), ("Netflix", 750), ("lamp", 2_800)]);
}

/// The member's own id.
async fn me(server: &TestServer) -> i64 {
    id(&server.get("/api/me").await.json::<Value>()["member"])
}

/// Set a no-buy for `members` from `first` to `last` days from now. The
/// page's answer.
async fn no_buy(server: &TestServer, members: &[i64], first: i64, last: i64) -> Value {
    let span = json!({ "members": members, "first_on": day(first), "last_on": day(last) });
    let resp = post(server, "/api/no-buy", span).await;
    resp.assert_status_ok();
    resp.json()
}

async fn end_no_buy(server: &TestServer, id: i64) -> TestResponse {
    post(server, &format!("/api/no-buy/{id}/end"), json!({})).await
}

/// Make a day of the no-buys and all that was bought pass.
async fn next_day(state: &State) {
    for sql in [
        "UPDATE no_buys SET first_on = first_on - 1, last_on = last_on - 1,
             created = created - interval '1 day'",
        "UPDATE small_buys SET at = at - interval '1 day'",
        "UPDATE requests SET asked_at = asked_at - interval '1 day',
             decide_after = decide_after - interval '1 day',
             own_decide_after = own_decide_after - interval '1 day',
             approval_ends = approval_ends - interval '1 day',
             own_approval_ends = own_approval_ends - interval '1 day',
             ended_at = ended_at - interval '1 day', bought_at = bought_at - interval '1 day'",
    ] {
        sqlx::query(sql).execute(&state.db).await.unwrap();
    }
}

/// When the approval of `req` ends, as days from now where the household is.
async fn approved_for(state: &State, req: i64) -> i32 {
    sqlx::query_scalar(
        "SELECT (approval_ends AT TIME ZONE 'America/New_York')::date
             - (now() AT TIME ZONE 'America/New_York')::date
         FROM requests WHERE id = $1",
    )
    .bind(req)
    .fetch_one(&state.db)
    .await
    .unwrap()
}

#[tokio::test]
async fn test_what_is_asked_for_in_a_no_buy_waits_until_it_is_over() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let earlier = id(&ask(&james, "hat", 2_000).await);
    notes(&alex).await;
    let v = no_buy(&james, &[me(&james).await], 0, 6).await;
    let n = v["no_buy"].clone();
    assert_eq!(v["set"], json!([n["id"]]));
    assert_eq!(v["partner_no_buy"], Value::Null);
    assert_eq!(n["last_on"], day(6));
    assert_eq!((&n["days"], &n["day"]), (&json!(7), &json!(1)));
    assert_eq!((&n["buys"], &n["spent_cents"]), (&json!(0), &json!(0)));
    let said = notes(&alex).await;
    assert_eq!(titles(&json!(said)), ["James started a no-buy"]);
    assert_eq!(said[0]["url"], "/nod/no-buy");

    // with or without a wait of its own, it waits for the end of the last day
    let moment = |v: &Value| -> jiff::Timestamp { v.as_str().unwrap().parse().unwrap() };
    let over = moment(&n["ends_at"]);
    for (title, cents) in [("socks", 3_200), ("keyboard", 18_000)] {
        let r = ask(&james, title, cents).await;
        assert_eq!(r["state"], "cooling", "{title}");
        assert_eq!(moment(&r["decide_after"]), over, "{title}");
        assert_eq!(r["waits_for_no_buy"], true, "{title}");
        assert_eq!(r["events"][0]["data"]["no_buy_until"], day(6), "{title}");
        assert_eq!(r["no_buy"]["id"], n["id"], "{title}");
    }
    assert!(notes(&alex).await.is_empty());
    let (mine, theirs) = (home(&james).await, home(&alex).await);
    assert_eq!(mine["no_buy"]["id"], n["id"]);
    assert_eq!(mine["partner_no_buy"], Value::Null);
    assert_eq!(theirs["no_buy"], Value::Null);
    assert_eq!(theirs["partner_no_buy"]["id"], n["id"]);
    assert_eq!(titles(&theirs["sleeping"]), ["socks", "keyboard"]);
    let rules: Value = james.get("/api/rules").await.json();
    assert_eq!(rules["no_buy"]["last_on"], day(6));

    // a new price doesn't get around it, nor does asking again
    let socks = id(&theirs["sleeping"][0]);
    let v: Value = act(&james, socks, "edit", draft("socks", 2_900))
        .await
        .json();
    assert_eq!(moment(&v["decide_after"]), over);
    assert_eq!(v["waits_for_no_buy"], true);
    act(&james, socks, "withdraw", json!({}))
        .await
        .assert_status_ok();
    let v: Value = act(&james, socks, "again", json!({})).await.json();
    assert_eq!(moment(&v["decide_after"]), over);
    let socks = id(&v);
    // what was asked before it isn't part of it
    let v: Value = act(&james, earlier, "edit", draft("hat", 2_500))
        .await
        .json();
    assert_eq!(v["state"], "waiting");
    assert_eq!(v["waits_for_no_buy"], Value::Null);
    // nor is what the partner asks for
    assert_eq!(ask(&alex, "boots", 4_000).await["state"], "waiting");

    // the partner lets through what is needed
    act(&alex, socks, "skip-wait", json!({}))
        .await
        .assert_status_ok();
    let v = view(&alex, socks).await;
    assert_eq!(v["state"], "waiting");
    assert_eq!(v["waits_for_no_buy"], Value::Null);
    decide(&alex, socks, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    act(&james, socks, "bought", json!({}))
        .await
        .assert_status_ok();
    let gum = json!({ "title": "gum", "price_cents": 300, "category": "other" });
    post(&james, "/api/small-buys", gum)
        .await
        .assert_status_ok();
    let n = home(&alex).await["partner_no_buy"].clone();
    assert_eq!((&n["buys"], &n["spent_cents"]), (&json!(2), &json!(3_200)));

    // an agent knows of it, too
    let claude = Agent::of(&state, "Claude", &james).await;
    let v = claude.does("overview", json!({})).await;
    assert_eq!(
        v["no_buy"],
        json!({ "id": n["id"], "first_day": day(0), "last_day": day(6), "running": true,
                "bought": 2, "spent": 32.0, "can": "call it off" })
    );
    assert_eq!(v.get("partner_no_buy"), None);
    let waits: Vec<_> = v["requests"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r.get("waits_for_no_buy").cloned())
        .collect();
    assert_eq!(waits, [None, Some(json!(true))]);
}

#[tokio::test]
async fn test_only_the_partner_ends_a_no_buy_early() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let (james_id, alex_id) = (me(&james).await, me(&alex).await);
    let n = id(&no_buy(&james, &[james_id], 0, 30).await["no_buy"]);
    let socks = id(&ask(&james, "socks", 3_200).await);
    let keyboard = id(&ask(&james, "keyboard", 18_000).await);
    let hours_ago = "UPDATE no_buys SET created = created - interval '2 hours' WHERE id = $1";
    exec(&state, hours_ago, n).await;
    // too late to have second thoughts
    let v: Value = james.get("/api/no-buy").await.json();
    assert_eq!(v["no_buy"]["can"], Value::Null);
    let resp = end_no_buy(&james, n).await;
    resp.assert_status(StatusCode::FORBIDDEN);
    let v: Value = alex.get("/api/no-buy").await.json();
    assert_eq!(v["partner_no_buy"]["can"], "end");
    notes(&alex).await;
    let v: Value = end_no_buy(&alex, n).await.json();
    assert_eq!(v["partner_no_buy"], Value::Null);
    assert_eq!(v["past"][0]["member_id"], james_id);
    assert_eq!(v["past"][0]["early"], true);
    assert_eq!(v["past"][0]["last_on"], day(0));
    assert_eq!(v["past"][0]["can"], Value::Null);
    let said = notes(&james).await;
    assert_eq!(said[0]["title"], "Alex ended your no-buy");
    end_no_buy(&alex, n)
        .await
        .assert_status(StatusCode::CONFLICT);

    // what was asked for goes back to a wait of its own, if it has one
    sweep(&state).await;
    assert_eq!(view(&james, socks).await["state"], "waiting");
    let v = view(&james, keyboard).await;
    assert_eq!(v["state"], "cooling");
    assert_eq!(v["waits_for_no_buy"], Value::Null);
    let own = "SELECT decide_after = asked_at + interval '24 hours' FROM requests WHERE id = $1";
    let own: bool = sqlx::query_scalar(own)
        .bind(keyboard)
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert!(own);

    // whoever set one can take it back at first, and it was never there
    let n = id(&no_buy(&james, &[james_id], 0, 30).await["no_buy"]);
    let mug = id(&ask(&james, "mug", 1_500).await);
    notes(&alex).await;
    let v: Value = end_no_buy(&james, n).await.json();
    assert_eq!(v["no_buy"], Value::Null);
    assert_eq!(v["past"].as_array().unwrap().len(), 1);
    assert_eq!(
        titles(&json!(notes(&alex).await)),
        ["James called off their no-buy"]
    );
    sweep(&state).await;
    assert_eq!(view(&james, mug).await["state"], "waiting");

    // before it begins, whoever set it or the partner can call it off
    let n = id(&no_buy(&james, &[james_id], 3, 5).await["no_buy"]);
    exec(&state, hours_ago, n).await;
    assert_eq!(ask(&james, "cup", 1_500).await["state"], "waiting");
    let v: Value = end_no_buy(&james, n).await.json();
    assert_eq!(v["no_buy"], Value::Null);
    let n = id(&no_buy(&alex, &[james_id, alex_id], 3, 5).await["partner_no_buy"]);
    exec(&state, hours_ago, n).await;
    let v: Value = james.get("/api/no-buy").await.json();
    assert_eq!(v["no_buy"]["can"], Value::Null);
    assert_eq!(v["no_buy"]["day"], 0);
    assert_eq!(v["partner_no_buy"]["can"], "call_off");
    end_no_buy(&james, n)
        .await
        .assert_status(StatusCode::FORBIDDEN);
    let v: Value = end_no_buy(&alex, n).await.json();
    assert_eq!(v["partner_no_buy"], Value::Null);
    // the other's own is still set
    assert_eq!(v["no_buy"]["first_on"], day(3));
    assert_eq!(v["past"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn test_one_put_off_in_a_no_buy_comes_back_when_it_ends_early() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let n = no_buy(&james, &[me(&james).await], 0, 30).await["no_buy"].clone();
    let socks = id(&ask(&james, "socks", 3_200).await);
    act(&alex, socks, "skip-wait", json!({}))
        .await
        .assert_status_ok();
    let put_off: Value = decide(&alex, socks, json!({ "decision": "later", "days": 7 }))
        .await
        .json();
    // a new price holds it for the no-buy, which is over after that
    let v: Value = act(&james, socks, "edit", draft("socks", 2_900))
        .await
        .json();
    assert_eq!(v["state"], "parked");
    assert_eq!(v["parked_until"], v["decide_after"]);
    let earlier: Value = james.get("/api/rules").await.json();
    assert_eq!(earlier["earlier"][0]["parked_until"], v["parked_until"]);
    let sooner =
        "UPDATE requests SET parked_until = parked_until - interval '8 days' WHERE id = $1";
    let later = "UPDATE requests SET parked_until = parked_until + interval '8 days' WHERE id = $1";
    exec(&state, sooner, socks).await;
    assert_eq!(sweep(&state).await.back, 0);
    exec(&state, later, socks).await;

    end_no_buy(&james, id(&n)).await.assert_status_ok();
    let v = view(&james, socks).await;
    assert_eq!(v["state"], "parked");
    assert_eq!(v["parked_until"], put_off["parked_until"]);
    exec(&state, sooner, socks).await;
    assert_eq!(sweep(&state).await.back, 1);
    assert_eq!(view(&james, socks).await["state"], "waiting");
}

#[tokio::test]
async fn test_a_no_buy_says_when_it_begins_and_how_it_went() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let both = [me(&james).await, me(&alex).await];
    no_buy(&alex, &both, 1, 2).await;
    let said = notes(&james).await;
    assert_eq!(said[0]["title"], "Alex planned a no-buy for both of you");
    assert!(notes(&alex).await.is_empty());
    assert_eq!(sweep(&state).await.no_buys, 0);

    // it begins at night, which is said in the morning
    next_day(&state).await;
    assert_eq!(sweep_at(&state, "2030-01-15T05:00:10Z").await.no_buys, 2);
    assert_eq!(sweep_at(&state, "2030-01-15T05:00:25Z").await.no_buys, 0);
    assert!(notes(&james).await.is_empty());
    assert_eq!(sweep(&state).await.released, 2);
    for who in [&james, &alex] {
        let said = notes(who).await;
        assert_eq!(titles(&json!(said)), ["Your no-buy begins today"]);
        assert_eq!(said[0]["url"], "/nod/no-buy");
    }
    let socks = ask(&james, "socks", 3_200).await;
    assert_eq!(socks["waits_for_no_buy"], true);
    let drone = id(&ask(&james, "drone", 90_000).await);
    act(&james, drone, "withdraw", json!({}))
        .await
        .assert_status_ok();
    for (title, cents) in [("gum", 300), ("tea", 650)] {
        let small = json!({ "title": title, "price_cents": cents, "category": "other" });
        post(&james, "/api/small-buys", small)
            .await
            .assert_status_ok();
    }

    // its last day counts to the end
    next_day(&state).await;
    assert_eq!(sweep(&state).await.no_buys, 0);
    assert_eq!(home(&james).await["no_buy"]["day"], 2);
    next_day(&state).await;
    // over before the sweep has said so
    assert_eq!(home(&james).await["no_buy"], Value::Null);
    let swept = sweep(&state).await;
    assert_eq!((swept.no_buys, swept.ready), (2, 1));
    assert_eq!(sweep(&state).await.no_buys, 0);
    let said = notes(&james).await;
    assert_eq!(
        titles(&json!(said)),
        [
            "Your no-buy is over",
            "Alex's no-buy is over",
            "Still want socks?"
        ]
    );
    assert_eq!(
        said[0]["body"],
        "2 days, 2 purchases for $9.50. $900 asked for but not spent."
    );
    assert_eq!(said[1]["body"], "2 days, nothing bought.");
    let said = notes(&alex).await;
    assert_eq!(said[0]["title"], "James's no-buy is over");
    assert_eq!(said[0]["body"], "2 days, 2 purchases for $9.50.");
    assert_eq!(said[1]["title"], "Your no-buy is over");

    let v: Value = james.get("/api/no-buy").await.json();
    let past = v["past"].as_array().unwrap();
    assert_eq!(past.len(), 2);
    let mine = past.iter().find(|p| p["member_id"] == both[0]).unwrap();
    assert_eq!((&mine["buys"], &mine["days"]), (&json!(2), &json!(2)));
    assert_eq!(mine["spent_cents"], 950);
    assert_eq!(mine["kept_cents"], 90_000);
    assert_eq!(mine["early"], false);
    assert_eq!(mine["last_on"], day(-1));
}

#[tokio::test]
async fn test_an_approval_lasts_until_a_week_after_a_no_buy() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let mine = me(&james).await;
    let (hat, lamp) = (
        id(&ask(&james, "hat", 2_000).await),
        id(&ask(&james, "lamp", 4_500).await),
    );
    decide(&alex, hat, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    assert_eq!(approved_for(&state, hat).await, 14);
    // called off, it is as before, so nobody gives themselves more time
    let n = id(&no_buy(&james, &[mine], 5, 34).await["no_buy"]);
    assert_eq!(approved_for(&state, hat).await, 42);
    end_no_buy(&james, n).await.assert_status_ok();
    assert_eq!(approved_for(&state, hat).await, 14);
    // one that ends before it begins isn't touched
    let n = id(&no_buy(&james, &[mine], 20, 30).await["no_buy"]);
    assert_eq!(approved_for(&state, hat).await, 14);
    end_no_buy(&james, n).await.assert_status_ok();

    let n = id(&no_buy(&alex, &[mine], 0, 9).await["partner_no_buy"]);
    assert_eq!(approved_for(&state, hat).await, 17);
    notes(&james).await;
    decide(&alex, lamp, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    assert_eq!(approved_for(&state, lamp).await, 17);
    let until = |days: i64| {
        let d: jiff::civil::Date = day(days).parse().unwrap();
        d.strftime("%b %-d").to_string()
    };
    assert_eq!(
        notes(&james).await[0]["body"],
        format!("Until {} to buy it.", until(17))
    );
    act(&alex, lamp, "give-time", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(approved_for(&state, lamp).await, 17);
    assert_eq!(
        notes(&james).await[0]["body"],
        format!("Until {}.", until(17))
    );

    // ended early, it lasts as long as it would have, or a week
    exec(
        &state,
        "UPDATE no_buys SET created = created - interval '2 hours' WHERE id = $1",
        n,
    )
    .await;
    exec(
        &state,
        "UPDATE requests SET own_approval_ends = now() + interval '1 day' WHERE id = $1",
        hat,
    )
    .await;
    end_no_buy(&alex, n).await.assert_status_ok();
    assert_eq!(approved_for(&state, hat).await, 7);
    assert_eq!(approved_for(&state, lamp).await, 14);
}

#[tokio::test]
async fn test_a_no_buy_is_for_a_member_without_one() {
    let state = get_state().await;
    let sam = client(&state);
    create_household(&sam, "sam", "Sam").await;
    let own = me(&sam).await;
    let span = |members: Value, first: i64, last: i64| json!({ "members": members, "first_on": day(first), "last_on": day(last) });
    // nobody could end it
    post(&sam, "/api/no-buy", span(json!([own]), 0, 1))
        .await
        .assert_status(StatusCode::CONFLICT);

    let (james, alex) = household(&state).await;
    let (james_id, alex_id) = (me(&james).await, me(&alex).await);
    for (members, first, last) in [
        (json!([]), 0, 1),
        (json!([james_id]), -1, 1),
        (json!([james_id]), 91, 92),
        (json!([james_id]), 3, 2),
        (json!([james_id]), 0, 366),
    ] {
        let resp = post(&james, "/api/no-buy", span(members, first, last)).await;
        assert_eq!(code(&resp), "invalid", "{first} to {last}");
    }
    let theirs = span(json!([james_id, own]), 0, 1);
    post(&james, "/api/no-buy", theirs)
        .await
        .assert_status(StatusCode::NOT_FOUND);
    no_buy(&james, &[alex_id, alex_id], 0, 1).await;
    // neither of both is set if one of them can't be
    let resp = post(
        &james,
        "/api/no-buy",
        span(json!([james_id, alex_id]), 0, 1),
    )
    .await;
    resp.assert_status(StatusCode::CONFLICT);
    assert_eq!(resp.json::<Value>()["message"], "Alex already has a no-buy");
    let v: Value = james.get("/api/no-buy").await.json();
    assert_eq!(v["no_buy"], Value::Null);
    let resp = post(&alex, "/api/no-buy", span(json!([alex_id]), 4, 5)).await;
    assert_eq!(resp.json::<Value>()["message"], "you already have a no-buy");
}

#[tokio::test]
async fn test_history_is_searched_and_goes_back_all_the_way() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    for title in ["Blue rain shell", "Rain boots", "100% wool_hat"] {
        let r = id(&ask(&james, title, 2_000).await);
        act(&james, r, "withdraw", json!({}))
            .await
            .assert_status_ok();
    }
    let gift = id(&ask(&alex, "Umbrella for rain", 2_000).await);
    act(&james, gift, "buy-for", json!({}))
        .await
        .assert_status_ok();
    for title in ["Rain check stub", "Gum"] {
        let s = json!({ "title": title, "price_cents": 300, "category": "other" });
        post(&james, "/api/small-buys", s).await.assert_status_ok();
    }
    let find = |server: &TestServer, query: &str| {
        let req = server.get(&format!("/api/history?{query}"));
        async move { req.await.json::<Value>() }
    };
    let titles = |v: &Value| -> Vec<String> {
        v.as_array()
            .unwrap()
            .iter()
            .map(|r| r["title"].as_str().unwrap().to_string())
            .collect()
    };
    let v = find(&james, "q=RAIN").await;
    assert_eq!(titles(&v["requests"]), ["Rain boots", "Blue rain shell"]);
    assert_eq!(titles(&v["bought_for"]), ["Umbrella for rain"]);
    assert_eq!(titles(&v["small_buys"]), ["Rain check stub"]);
    // every word, in any order, and signs are only signs
    for (q, found) in [
        ("shell%20blue", vec!["Blue rain shell"]),
        ("shell%20boots", vec![]),
        ("0%25", vec!["100% wool_hat"]),
        ("l_h", vec!["100% wool_hat"]),
        ("%25", vec!["100% wool_hat"]),
        (
            "%20",
            vec!["100% wool_hat", "Rain boots", "Blue rain shell"],
        ),
    ] {
        let v = find(&james, &format!("q={q}")).await;
        assert_eq!(titles(&v["requests"]), found, "{q}");
    }
    let v = find(&alex, "who=partner&q=boots").await;
    assert_eq!(titles(&v["requests"]), ["Rain boots"]);
    let v = find(&alex, "q=boots").await;
    assert_eq!(v["requests"], json!([]));

    // by how it ended
    let boots = id(&ask(&james, "Red boots", 2_000).await);
    decide(&alex, boots, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    let all = |v: &Value| {
        ["requests", "bought_for", "small_buys"]
            .map(|k| titles(&v[k]))
            .concat()
    };
    for (query, found) in [
        ("outcome=refused", vec!["Red boots"]),
        ("outcome=bought", vec!["Umbrella for rain"]),
        ("outcome=returned", vec![]),
        ("outcome=small_buys&q=rain", vec!["Rain check stub"]),
        ("outcome=withdrawn&q=boots", vec!["Rain boots"]),
        ("q=boots", vec!["Red boots", "Rain boots"]),
    ] {
        assert_eq!(all(&find(&james, query).await), found, "{query}");
    }
    let resp = james.get("/api/history?outcome=lost").await;
    assert_eq!(code(&resp), "invalid");

    // more than are shown to start with
    let me = home(&james).await["member"]["id"].as_i64().unwrap();
    let many = "INSERT INTO small_buys (member_id, title, price_cents, category, at)
         SELECT $1, 'Old gum ' || n, 100, 'other', now() - make_interval(days => n)
         FROM generate_series(1, 120) n";
    exec(&state, many, me).await;
    let v = find(&james, "").await;
    assert_eq!(v["small_buys"].as_array().unwrap().len(), 100);
    assert_eq!(
        v["more"],
        json!({ "requests": false, "bought_for": false, "small_buys": true })
    );
    let v = find(&james, "rows=200").await;
    assert_eq!(v["small_buys"].as_array().unwrap().len(), 122);
    assert_eq!(v["more"]["small_buys"], false);
    let v = find(&james, "q=gum%20120").await;
    assert_eq!(titles(&v["small_buys"]), ["Old gum 120"]);
}

/// The rest of the tests sweep by hand; a server does it by itself.
#[tokio::test]
async fn test_a_server_sweeps_in_the_background() {
    let state = get_state().await;
    let (james, _) = household(&state).await;
    let keyboard = id(&ask(&james, "keyboard", 18_000).await);
    let sql = "UPDATE requests SET decide_after = now() - interval '1 minute' WHERE id = $1";
    exec(&state, sql, keyboard).await;
    let server = service::init(Config {
        sweep: true,
        ..config()
    })
    .await
    .unwrap();
    service::start(&server);
    for _ in 0..100 {
        if home(&james).await["mine"][0]["state"] == "waiting" {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("the request was never swept");
}

/// Cleaning locks every table while a sweeper may run, which locks them in
/// another order.
#[tokio::test]
async fn test_cleaning_the_database_outlasts_a_sweep() {
    let state = get_state().await;
    let mut sweep = state.db.begin().await.unwrap();
    sqlx::query("LOCK TABLE requests IN ROW EXCLUSIVE MODE")
        .execute(&mut *sweep)
        .await
        .unwrap();
    let db = state.db.clone();
    let clean = tokio::spawn(async move { nod::test_utils::clean_nod_db(&db).await });
    // until it holds members and waits for requests
    loop {
        let waiting: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM pg_locks
                 WHERE NOT granted AND relation = 'requests'::regclass
                     AND database = (SELECT oid FROM pg_database
                         WHERE datname = current_database()))",
        )
        .fetch_one(&state.db)
        .await
        .unwrap();
        if waiting {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    // postgres ends one of the two, which may be either
    let _ = sqlx::query("SELECT 1 FROM members")
        .execute(&mut *sweep)
        .await;
    drop(sweep);
    clean.await.unwrap();
}

#[tokio::test]
async fn test_asking_knows_what_was_asked_for_and_rated_before() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let rules: Value = james.get("/api/rules").await.json();
    assert_eq!(rules["rated"], json!({}));
    assert_eq!(rules["earlier"], json!([]));
    for (title, rating) in [("lamp", 2), ("cable", 3)] {
        let r = id(&ask(&james, title, 2_000).await);
        decide(&alex, r, json!({ "decision": "yes" }))
            .await
            .assert_status_ok();
        act(&james, r, "bought", json!({})).await.assert_status_ok();
        exec(
            &state,
            "UPDATE requests SET bought_at = now() - interval '31 days' WHERE id = $1",
            r,
        )
        .await;
        // there is nothing left to compare once it's bought
        let v: Value = act(&james, r, "worth", json!({ "rating": rating }))
            .await
            .json();
        assert_eq!(v["rated"], Value::Null, "{title}");
        // a whole average comes back from postgres as an integer
        let mug = ask(&james, "mug", 2_000).await;
        let rated = [json!({ "n": 1, "avg": 2 }), json!({ "n": 2, "avg": 2.5 })];
        assert_eq!(mug["rated"], rated[usize::from(title == "cable")]);
        exec(&state, "DELETE FROM requests WHERE id = $1", id(&mug)).await;
    }
    let hat = id(&ask(&james, "hat", 2_000).await);
    decide(&alex, hat, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    let again: Value = act(&james, hat, "again", json!({})).await.json();

    let rules: Value = james.get("/api/rules").await.json();
    assert_eq!(rules["rated"], json!({ "tech": { "n": 2, "avg": 2.5 } }));
    // newest first, and only the last ask of a chain
    let earlier = rules["earlier"].as_array().unwrap();
    let seen: Vec<(&str, &str)> = earlier
        .iter()
        .map(|r| (r["title"].as_str().unwrap(), r["state"].as_str().unwrap()))
        .collect();
    assert_eq!(
        seen,
        [("hat", "waiting"), ("cable", "bought"), ("lamp", "bought")]
    );
    assert_eq!(earlier[0]["id"], again["id"]);
    assert_eq!(earlier[2]["worth_rating"], 2);
    assert_eq!(earlier[2]["actual_cents"], 2_000);
    // the approver sees it on the card, and has no such record of their own
    let card = home(&alex).await["decide"][0].clone();
    assert_eq!(card["rated"], json!({ "n": 2, "avg": 2.5 }));
    assert_eq!(card["prior_id"], hat);
    let rules: Value = alex.get("/api/rules").await.json();
    assert_eq!(rules["rated"], json!({}));
    assert_eq!(rules["earlier"], json!([]));
}

#[tokio::test]
async fn test_gift_marks_are_hidden_from_the_requester() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let lens = id(&ask(&james, "lens", 4_900).await);
    act(&alex, lens, "gift", json!({ "gift": true }))
        .await
        .assert_status(StatusCode::CONFLICT);
    decide(&alex, lens, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    act(&james, lens, "gift", json!({ "gift": true }))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    let v: Value = act(&alex, lens, "gift", json!({ "gift": true }))
        .await
        .json();
    assert_eq!(v["gift"], true);
    let v: Value = james.get(&format!("/api/requests/{lens}")).await.json();
    assert_eq!(v["gift"], Value::Null);
    assert_eq!(v["events"].as_array().unwrap().len(), 2);
    let g: Value = alex.get("/api/gifts").await.json();
    assert_eq!(g["requests"][0]["title"], "lens");
    assert_eq!(g["requests"][0]["gift"], true);
    let g: Value = james.get("/api/gifts").await.json();
    assert!(g["requests"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn test_a_gift_mark_is_still_there_when_asked_again() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let lens = id(&ask(&james, "lens", 4_900).await);
    decide(&alex, lens, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    act(&alex, lens, "gift", json!({ "gift": true }))
        .await
        .assert_status_ok();
    let again: Value = act(&james, lens, "again", json!({})).await.json();
    let new = id(&again);
    assert_eq!(again["state"], "waiting");
    assert_eq!(again["gift"], Value::Null, "still a surprise");
    assert_eq!(again["prior"]["state"], "refused");
    assert_eq!(home(&james).await["mine"][0]["gift"], Value::Null);

    // the approver sees it where they decide, with how it ended before
    let card = home(&alex).await["decide"][0].clone();
    assert_eq!(card["gift"], true);
    assert_eq!(card["prior"]["state"], "refused");
    assert!(card["prior"]["ended_at"].is_string());
    // and can unmark it there, but not mark one still open
    for (gift, status) in [(false, StatusCode::OK), (true, StatusCode::CONFLICT)] {
        act(&alex, new, "gift", json!({ "gift": gift }))
            .await
            .assert_status(status);
    }
    assert_eq!(home(&alex).await["decide"][0]["gift"], false);
    // one asked for the first time has neither
    let hat = ask(&james, "hat", 2_000).await;
    assert_eq!(hat["prior"], Value::Null);
}

async fn want(server: &TestServer, body: Value) -> i64 {
    let resp = post(server, "/api/wants", body).await;
    resp.assert_status_ok();
    id(&resp.json())
}

async fn wants(server: &TestServer) -> Vec<Value> {
    let resp = server.get("/api/wants").await;
    resp.assert_status_ok();
    resp.json::<Value>()["wants"].as_array().unwrap().clone()
}

#[tokio::test]
async fn test_wants_are_a_list_that_asks_nobody() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    for bad in [
        json!({ "title": " " }),
        json!({ "title": "x", "price_cents": 0 }),
        json!({ "title": "x", "price_cents": 100, "every": "week" }),
        json!({ "title": "x", "link": "javascript:alert(1)" }),
        json!({ "title": "x", "note": "n".repeat(501) }),
    ] {
        let resp = post(&james, "/api/wants", bad).await;
        assert_eq!(code(&resp), "invalid");
    }
    let lens = json!({ "title": " Lens ", "price_cents": 65_000, "link": "https://shop.test/lens",
                       "note": "the 35mm one" });
    let first = want(&james, lens.clone()).await;
    // sent twice by a phone that never heard the first was saved
    assert_eq!(want(&james, lens).await, first);
    // how often says nothing without a price
    let hat = want(&james, json!({ "title": "Hat", "every": "month" })).await;

    let list = wants(&james).await;
    assert_eq!(list.len(), 2);
    assert_eq!(list[0]["title"], "Hat");
    assert_eq!(list[0]["price_cents"], Value::Null);
    assert_eq!(list[0]["every"], Value::Null);
    assert_eq!(list[1]["title"], "Lens");
    assert_eq!(list[1]["note"], "the 35mm one");
    assert!(wants(&alex).await.is_empty(), "each has their own");
    // it is no request, and nobody is told
    let h = home(&james).await;
    assert_eq!(h["mine"], json!([]));
    assert_eq!(h["kept_year_cents"], 0);
    assert!(notes(&alex).await.is_empty());

    let edit = json!({ "title": "Wool hat", "price_cents": 1_500, "every": "month" });
    let path = format!("/api/wants/{hat}");
    let v: Value = post(&james, &format!("{path}/edit"), edit.clone())
        .await
        .json();
    assert_eq!(v["wants"][0]["title"], "Wool hat");
    assert_eq!(v["wants"][0]["every"], "month");
    // only its owner changes it
    for (what, body) in [
        ("edit", edit),
        ("remove", json!({})),
        ("restore", json!({})),
    ] {
        post(&alex, &format!("{path}/{what}"), body)
            .await
            .assert_status(StatusCode::NOT_FOUND);
    }

    let v: Value = post(&james, &format!("{path}/remove"), json!({}))
        .await
        .json();
    assert_eq!(v["wants"].as_array().unwrap().len(), 1);
    let v: Value = post(&james, &format!("{path}/restore"), json!({}))
        .await
        .json();
    assert_eq!(v["wants"][0]["title"], "Wool hat");

    // forgotten a month after it was removed
    post(&james, &format!("{path}/remove"), json!({}))
        .await
        .assert_status_ok();
    nod::sweep::cleanup(&state.db).await.unwrap();
    exec(
        &state,
        "UPDATE wants SET ended = ended - interval '31 days' WHERE id = $1",
        hat,
    )
    .await;
    assert_eq!(nod::sweep::cleanup(&state.db).await.unwrap(), 1);
    post(&james, &format!("{path}/restore"), json!({}))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    assert_eq!(wants(&james).await.len(), 1);
}

#[tokio::test]
async fn test_a_want_asked_for_or_logged_is_off_the_list() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let lens = want(&james, json!({ "title": "Lens" })).await;
    let pen = want(&james, json!({ "title": "Pen", "price_cents": 400 })).await;
    let bag = want(&alex, json!({ "title": "Bag" })).await;

    // one refused leaves it there
    let mut body = draft("Lens", 500);
    body["want"] = json!(lens);
    let resp = post(&james, "/api/requests", body).await;
    assert_eq!(code(&resp), "small");
    assert_eq!(wants(&james).await.len(), 2);

    let mut body = draft("Lens", 4_900);
    body["want"] = json!(lens);
    let resp = post(&james, "/api/requests", body).await;
    resp.assert_status_ok();
    assert_eq!(resp.json::<Value>()["title"], "Lens");
    let list = wants(&james).await;
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["title"], "Pen");

    let small = json!({ "title": "Pen", "price_cents": 400, "category": "home", "want": pen });
    post(&james, "/api/small-buys", small)
        .await
        .assert_status_ok();
    assert!(wants(&james).await.is_empty());

    // nobody takes one off another's list, and one that's gone stops nothing
    for gone in [bag, lens, 999] {
        let mut body = draft(&format!("Thing {gone}"), 4_900);
        body["want"] = json!(gone);
        post(&james, "/api/requests", body).await.assert_status_ok();
    }
    assert_eq!(wants(&alex).await.len(), 1);
}

#[tokio::test]
async fn test_a_want_is_a_gift_idea_whose_mark_stays_hidden() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let lens = want(&james, json!({ "title": "Lens" })).await;
    want(&james, json!({ "title": "Hat" })).await;
    want(&james, json!({ "title": "Pen" })).await;
    let gift = format!("/api/wants/{lens}/gift");
    post(&james, &gift, json!({ "gift": true }))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    post(
        &alex,
        &format!("/api/wants/{}/gift", lens + 1),
        json!({ "gift": true }),
    )
    .await
    .assert_status_ok();
    let ideas = |v: Value| -> Vec<(String, bool)> {
        v["wants"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| {
                (
                    w["title"].as_str().unwrap().to_string(),
                    w["gift"].as_bool().unwrap(),
                )
            })
            .collect()
    };
    // the marked one last
    assert_eq!(
        ideas(alex.get("/api/gifts").await.json()),
        [
            ("Pen".to_string(), false),
            ("Lens".to_string(), false),
            ("Hat".to_string(), true)
        ]
    );
    let v: Value = james.get("/api/gifts").await.json();
    assert_eq!(v, json!({ "wants": [], "requests": [] }));
    // its owner is never told, by the mark or by the order
    let list = wants(&james).await;
    assert_eq!(list[1]["title"], "Hat");
    assert!(list.iter().all(|w| w.get("gift").is_none()));

    post(&alex, &gift, json!({ "gift": true }))
        .await
        .assert_status_ok();
    let mut body = draft("Lens", 4_900);
    body["want"] = json!(lens);
    let asked: Value = post(&james, "/api/requests", body).await.json();
    assert_eq!(asked["gift"], Value::Null, "still a surprise");
    assert_eq!(home(&alex).await["decide"][0]["gift"], true);
    // no longer one to mark
    post(&alex, &gift, json!({ "gift": false }))
        .await
        .assert_status(StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_account_changes() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let other = client(&state);
    post(
        &other,
        "/api/login",
        json!({ "username": "james", "password": "password1" }),
    )
    .await
    .assert_status_ok();
    let acct: Value = james.get("/api/account").await.json();
    let devices = acct["devices"].as_array().unwrap();
    assert_eq!(devices.len(), 2);
    assert_eq!(devices[0]["current"], true);
    post(
        &james,
        "/api/account/sign-out-device",
        json!({ "id": devices[0]["id"] }),
    )
    .await
    .assert_status(StatusCode::NOT_FOUND);
    post(
        &james,
        "/api/account/sign-out-device",
        json!({ "id": devices[1]["id"] }),
    )
    .await
    .assert_status_ok();
    other
        .get("/api/me")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);

    post(&james, "/api/account/name", json!({ "name": " Jim " }))
        .await
        .assert_status_ok();
    assert_eq!(
        alex.get("/api/me").await.json::<Value>()["partner"]["name"],
        "Jim"
    );
    post(&alex, "/api/household/tz", json!({ "tz": "Europe/Paris" }))
        .await
        .assert_status_ok();
    assert_eq!(
        james.get("/api/me").await.json::<Value>()["tz"],
        "Europe/Paris"
    );

    let wrong = post(
        &james,
        "/api/account/password",
        json!({ "current": "wrong-one", "new": "password9" }),
    )
    .await;
    wrong.assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(code(&wrong), "wrong_password");
    post(
        &james,
        "/api/account/password",
        json!({ "current": "password1", "new": "password9" }),
    )
    .await
    .assert_status_ok();
    james.get("/api/me").await.assert_status_ok();
    post(
        &client(&state),
        "/api/login",
        json!({ "username": "james", "password": "password9" }),
    )
    .await
    .assert_status_ok();
}

async fn leave(server: &TestServer, password: &str) -> TestResponse {
    post(
        server,
        "/api/account/leave",
        json!({ "password": password }),
    )
    .await
}

async fn invite(server: &TestServer) -> String {
    let resp = post(server, "/api/invite", json!({})).await;
    resp.assert_status_ok();
    token_of(resp.json::<Value>()["url"].as_str().unwrap())
}

async fn count(state: &State, sql: &str, member: i64) -> i64 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_string()))
        .bind(member)
        .fetch_one(&state.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn test_leaving_deletes_what_is_theirs_and_nothing_of_the_partners() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let gone = me(&alex).await;
    limited(&james, &alex).await;

    // what james asked for: refused with a word on it, a surprise, approved,
    // and bought for him
    let hat = id(&ask(&james, "hat", 2_000).await);
    act(&alex, hat, "comment", json!({ "text": "you have three" }))
        .await
        .assert_status_ok();
    decide(&alex, hat, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    act(&alex, hat, "gift", json!({ "gift": true }))
        .await
        .assert_status_ok();
    let lens = id(&ask(&james, "lens", 4_900).await);
    decide(&alex, lens, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    let mug = id(&ask(&james, "mug", 2_500).await);
    act(&alex, mug, "buy-for", json!({ "actual_cents": 2_400 }))
        .await
        .assert_status_ok();
    act(&alex, mug, "return-by", json!({ "return_by": day(3) }))
        .await
        .assert_status_ok();
    exec(
        &state,
        "UPDATE requests SET return_ask_on = current_date - 1 WHERE id = $1",
        mug,
    )
    .await;
    let pen = want(&james, json!({ "title": "Pen" })).await;
    post(
        &alex,
        &format!("/api/wants/{pen}/gift"),
        json!({ "gift": true }),
    )
    .await
    .assert_status_ok();

    // and one of everything of alex's
    let bag = id(&ask(&alex, "bag", 3_000).await);
    act(&james, bag, "buy-for", json!({ "actual_cents": 2_950 }))
        .await
        .assert_status_ok();
    ask(&alex, "lamp", 4_000).await;
    let gum = json!({ "title": "gum", "price_cents": 200, "category": "home" });
    post(&alex, "/api/small-buys", gum).await.assert_status_ok();
    want(&alex, json!({ "title": "Kite" })).await;
    let trip = json!({ "title": "A trip", "price_cents": 120_000 });
    post(&alex, "/api/goal", trip).await.assert_status_ok();
    let climbing = json!({ "who": "me", "add": ["climbing"] });
    post(&alex, "/api/categories", climbing)
        .await
        .assert_status_ok();
    no_buy(&james, &[gone], 1, 5).await;
    let mut rules = james.get("/api/rules").await.json::<Value>()["partner"].clone();
    rules["ask_over_cents"] = json!(2_500);
    post(&james, "/api/rules", rules).await.assert_status_ok();
    let reset = post(&james, "/api/reset", json!({})).await.json::<Value>()["url"]
        .as_str()
        .unwrap()
        .to_string();
    notes(&james).await;

    leave(&client(&state), "password2")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    let wrong = leave(&alex, "password1").await;
    wrong.assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(code(&wrong), "wrong_password");
    alex.get("/api/me").await.assert_status_ok();
    assert!(notes(&james).await.is_empty());

    leave(&alex, "password2").await.assert_status_ok();
    alex.get("/api/me")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    let login = json!({ "username": "alex", "password": "password2" });
    post(&client(&state), "/api/login", login)
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    client(&state)
        .get(&format!("/api/reset/{}", token_of(&reset)))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    for (table, column) in [
        ("sessions", "member_id"),
        ("links", "member_id"),
        ("notifications", "member_id"),
        ("requests", "requester_id"),
        ("small_buys", "member_id"),
        ("wants", "member_id"),
        ("goals", "member_id"),
        ("no_buys", "member_id"),
        ("rule_changes", "member_id"),
        ("rules", "member_id"),
    ] {
        let sql = format!("SELECT count(*) FROM {table} WHERE {column} = $1");
        assert_eq!(count(&state, &sql, gone).await, 0, "{table}");
    }
    let sql = "SELECT count(*) FROM members WHERE id = $1 AND username IS NULL
                   AND password_hash = '' AND recovery_hash IS NULL AND categories IS NULL";
    assert_eq!(count(&state, sql, gone).await, 1, "all but the name");

    // james is told, once, and is on his own with what is his
    let n = notes(&james).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["title"], "Alex left nod");
    assert_eq!(n[0]["url"], "/nod");
    let h = home(&james).await;
    assert_eq!(h["partner"], Value::Null);
    assert_eq!(h["former"], "Alex");
    assert_eq!(h["mine"][0]["title"], "lens");
    assert_eq!(h["ended"][0]["title"], "hat");
    assert_eq!(h["bought_for"][0]["buyer"], "Alex");
    assert_eq!(h["decide"], json!([]));
    // he paid for the bag, whoever it was for
    assert_eq!(h["allowance"]["spent_cents"], 2_950);
    assert_eq!(h["buys"]["bought"], 1);
    let own: Value = james.get("/api/history").await.json();
    assert_eq!(own["small_buys"][0]["title"], "bag");
    assert_eq!(own["bought_for"], json!([]));

    // who decided and what they said still has their name
    let v = view(&james, hat).await;
    assert_eq!(v["decided_by"], json!({ "mine": false, "name": "Alex" }));
    let events = v["events"].as_array().unwrap();
    assert!(events
        .iter()
        .any(|e| e["by"] == "Alex" && e["data"]["text"] == "you have three"));
    let marked: i64 = sqlx::query_scalar(
        "SELECT (SELECT count(*) FROM requests WHERE gift) + (SELECT count(*) FROM wants WHERE gift)",
    )
    .fetch_one(&state.db)
    .await
    .unwrap();
    assert_eq!(marked, 0, "a surprise isn't the next partner's to see");

    // the approval stands, and nothing new can be asked
    act(&james, lens, "bought", json!({}))
        .await
        .assert_status_ok();
    let resp = post(&james, "/api/requests", draft("socks", 3_200)).await;
    resp.assert_status(StatusCode::CONFLICT);
    assert_eq!(
        resp.json::<Value>()["message"],
        "Alex left nod; invite someone to go on"
    );
    // nobody is asked about returning what alex paid for
    assert_eq!(sweep(&state).await.keeping, 0);

    // the name is free for anyone
    create_household(&client(&state), "alex", "Another").await;
}

#[tokio::test]
async fn test_someone_else_joins_after_a_partner_left() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let hat = id(&ask(&james, "hat", 2_000).await);
    decide(&alex, hat, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    let sofa = id(&ask(&james, "sofa", 90_000).await);
    let lens = id(&ask(&james, "lens", 4_900).await);
    leave(&alex, "password2").await.assert_status_ok();
    notes(&james).await;

    // a wait goes on, ends on time, and tells nobody
    exec(
        &state,
        "UPDATE requests SET decide_after = now() WHERE id = $1",
        sofa,
    )
    .await;
    sweep(&state).await;
    assert_eq!(view(&james, sofa).await["state"], "waiting");
    assert_eq!(
        count(
            &state,
            "SELECT count(*) FROM notifications WHERE request_id = $1",
            sofa
        )
        .await,
        0
    );
    // and a household that someone left isn't one that nobody joined
    for sql in [
        "UPDATE households SET created = created - make_interval(days => $1::int)",
        "UPDATE members SET last_seen = last_seen - make_interval(days => $1::int)",
        "UPDATE sessions SET last_used = last_used - make_interval(days => $1::int)",
    ] {
        exec(&state, sql, i64::from(nod::accounts::UNJOINED_DAYS) + 1).await;
    }
    nod::sweep::cleanup(&state.db).await.unwrap();
    james.get("/api/me").await.assert_status_ok();

    let token = invite(&james).await;
    let whose = async |server: &TestServer| {
        let resp = server.get(&format!("/api/invite/{token}")).await;
        resp.assert_status_ok();
        resp.json::<Value>()
    };
    let other = client(&state);
    create_household(&other, "ada", "Ada").await;
    let said = |own: bool, account: bool| json!({ "from": "James", "own": own, "account": account, "replaces": account });
    assert_eq!(whose(&james).await, said(true, false));
    assert_eq!(whose(&other).await, said(false, true));
    let sam = client(&state);
    assert_eq!(whose(&sam).await, said(false, false));
    let join = json!({ "token": token, "username": "sam", "password": "password3",
                       "name": "Sam" });
    post(&sam, "/api/join", join).await.assert_status_ok();

    let n = notes(&james).await;
    assert_eq!(n[0]["title"], "Sam joined nod");
    let me: Value = james.get("/api/me").await.json();
    assert_eq!(me["partner"]["name"], "Sam");
    assert_eq!(me["former"], Value::Null);
    post(&james, "/api/invite", json!({}))
        .await
        .assert_status(StatusCode::CONFLICT);

    // sam decides on what was left waiting, and sees who decided before
    let waiting = home(&sam).await["decide"].clone();
    assert_eq!(waiting.as_array().unwrap().len(), 2);
    decide(&sam, lens, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    let by = |v: Value| v["decided_by"].clone();
    let (sams, alexs) = (view(&sam, lens).await, view(&sam, hat).await);
    assert_eq!(by(sams), json!({ "mine": true, "name": "Sam" }));
    assert_eq!(by(alexs), json!({ "mine": false, "name": "Alex" }));
    assert_eq!(by(view(&sam, sofa).await), Value::Null);
    // asked again, it says who said no to it
    let again: Value = act(&james, hat, "again", json!({})).await.json();
    assert_eq!(
        again["prior"]["decided_by"],
        json!({ "mine": false, "name": "Alex" })
    );
}

#[tokio::test]
async fn test_the_last_to_leave_deletes_the_household() {
    let state = get_state().await;
    let households = async || {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM households")
            .fetch_one(&state.db)
            .await
            .unwrap()
    };
    let solo = client(&state);
    create_household(&solo, "sam", "Sam").await;
    leave(&solo, "password1").await.assert_status_ok();
    assert_eq!(households().await, 0);

    let (james, alex) = household(&state).await;
    let hat = id(&ask(&james, "hat", 2_000).await);
    decide(&alex, hat, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    leave(&james, "password1").await.assert_status_ok();
    assert_eq!(home(&alex).await["former"], "James");
    leave(&alex, "password2").await.assert_status_ok();
    assert_eq!(households().await, 0);
    let members = "SELECT count(*) FROM members WHERE id > $1";
    assert_eq!(count(&state, members, 0).await, 0);
}

#[tokio::test]
async fn test_two_who_leave_at_once_leave_nothing() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    ask(&james, "hat", 2_000).await;
    ask(&alex, "bag", 2_000).await;
    let (a, b) = tokio::join!(leave(&james, "password1"), leave(&alex, "password2"));
    a.assert_status_ok();
    b.assert_status_ok();
    let households = "SELECT count(*) FROM households WHERE id > $1";
    assert_eq!(count(&state, households, 0).await, 0);
}

// ---------------------------------------------------------------------------
// Several households (NOD-86)
// ---------------------------------------------------------------------------

/// Ask for `path` from a page of the household where they are `member`.
async fn get_as(server: &TestServer, member: i64, path: &str) -> TestResponse {
    server
        .get(path)
        .add_header("x-nod-member", member.to_string())
        .await
}

async fn post_as(server: &TestServer, member: i64, path: &str, body: Value) -> TestResponse {
    server
        .post(path)
        .add_header("x-nod-member", member.to_string())
        .json(&body)
        .await
}

/// Sam starts a household and `server`, who is signed in, joins it as `name`.
/// Sam, and who they are there.
async fn joins_sam(state: &State, server: &TestServer, name: &str) -> (TestServer, i64) {
    let sam = client(state);
    create_household(&sam, "sam", "Sam").await;
    let body = json!({ "token": invite(&sam).await, "name": name });
    let resp = post(server, "/api/join/as", body).await;
    resp.assert_status_ok();
    resp.assert_header("cache-control", "no-store");
    let member = resp.json::<Value>()["member"].as_i64().unwrap();
    (sam, member)
}

async fn whoami(server: &TestServer) -> Value {
    let resp = server.get("/api/me").await;
    resp.assert_status_ok();
    resp.json()
}

/// Every table row that is in another household than the member it is of.
async fn assert_apart(state: &State) {
    let astray: i64 = sqlx::query_scalar(
        "SELECT (SELECT count(*) FROM requests r JOIN members m ON m.id = r.requester_id
                 WHERE m.household_id <> r.household_id)
              + (SELECT count(*) FROM members m JOIN members a ON a.id = m.account_id
                 WHERE a.username IS NULL OR a.account_id IS NOT NULL)
              + (SELECT count(*) FROM sessions s JOIN members m ON m.id = s.member_id
                 WHERE m.username IS NULL)
              + (SELECT count(*) FROM sessions s JOIN members m ON m.id = s.acting_id
                 WHERE coalesce(m.account_id, m.id) <> s.member_id)",
    )
    .fetch_one(&state.db)
    .await
    .unwrap();
    assert_eq!(astray, 0);
}

#[tokio::test]
async fn test_two_households_of_someone_know_nothing_of_each_other() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let first = me(&james).await;
    ask(&james, "hat", 2_000).await;
    let (sam, second) = joins_sam(&state, &james, "Jim").await;
    assert_ne!(first, second);
    let joined = notes(&sam).await;
    assert_eq!(joined[0]["title"], "Jim joined nod");

    // the one joined is shown, under the name given there
    let who = whoami(&james).await;
    assert_eq!(who["member"]["id"], second);
    assert_eq!(who["member"]["name"], "Jim");
    assert_eq!(who["member"]["username"], "james");
    assert_eq!(who["partner"]["name"], "Sam");
    let list = who["households"].as_array().unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(list[0]["member"]["name"], "James");
    assert_eq!(list[0]["partner"]["name"], "Alex");
    assert_eq!(list[0]["current"], false);
    assert_eq!(list[1]["current"], true);

    // what is asked in one is only there
    let boots = id(&ask(&james, "boots", 2_500).await);
    let bag = id(&ask(&alex, "bag", 3_000).await);
    let titles_of = |v: &Value| -> Vec<String> {
        let list = v.as_array().unwrap();
        list.iter()
            .map(|r| r["title"].as_str().unwrap().to_string())
            .collect()
    };
    assert_eq!(titles_of(&home(&sam).await["decide"]), ["boots"]);
    assert_eq!(titles_of(&home(&alex).await["decide"]), ["hat"]);
    assert_eq!(titles_of(&home(&james).await["mine"]), ["boots"]);
    let there: Value = get_as(&james, first, "/api/home").await.json();
    assert_eq!(titles_of(&there["mine"]), ["hat"]);
    assert_eq!(titles_of(&there["decide"]), ["bag"]);
    let who = whoami(&james).await;
    assert_eq!(who["to_decide"], 0);
    assert_eq!(who["households"][0]["to_decide"], 1);
    // nor can one be reached from the other
    act(&james, bag, "decide", json!({ "decision": "yes" }))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    sam.get(&format!("/api/requests/{bag}"))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    let resp = get_as(&james, first, &format!("/api/requests/{boots}")).await;
    resp.assert_status(StatusCode::NOT_FOUND);

    // a page goes on in its own household whatever another one switched to
    let path = format!("/api/requests/{bag}/decide");
    post_as(&james, first, &path, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    assert_eq!(whoami(&james).await["member"]["id"], second);
    let switch = "/api/household/switch";
    post(&james, switch, json!({ "member": first }))
        .await
        .assert_status_ok();
    assert_eq!(whoami(&james).await["partner"]["name"], "Alex");
    // a download says it in its address
    let copy: Value = james
        .get(&format!("/api/export.json?member={second}"))
        .await
        .json();
    assert_eq!(copy["you"]["name"], "Jim");
    assert_eq!(copy["you"]["username"], "james");
    assert_eq!(titles_of(&copy["requests"]), ["boots"]);
    assert_eq!(copy["devices"].as_array().unwrap().len(), 1);

    // someone else's is out of reach
    let alexs = me(&alex).await;
    for other in [alexs.to_string(), "0".to_string(), "x".to_string()] {
        let resp = james
            .get("/api/home")
            .add_header("x-nod-member", other)
            .await;
        resp.assert_status(StatusCode::CONFLICT);
        assert_eq!(code(&resp), "household");
    }
    post(&james, switch, json!({ "member": alexs }))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    get_as(&client(&state), first, "/api/home")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);

    // a new sign in shows the one shown last
    post(&james, switch, json!({ "member": second }))
        .await
        .assert_status_ok();
    let phone = client(&state);
    let login = json!({ "username": "james", "password": "password1" });
    post(&phone, "/api/login", login).await.assert_status_ok();
    assert_eq!(whoami(&phone).await["member"]["id"], second);

    // neither partner is told that there is another household
    for (partner, secrets) in [
        (&alex, ["Jim", "Sam", "boots"]),
        (&sam, ["James", "Alex", "hat"]),
    ] {
        for path in [
            "me",
            "home",
            "rules",
            "account",
            "history?who=partner",
            "export.json",
        ] {
            let said = partner.get(&format!("/api/{path}")).await.text();
            for secret in secrets {
                assert!(!said.contains(secret), "{path} says {secret}: {said}");
            }
        }
        assert_eq!(
            whoami(partner).await["households"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
    assert_apart(&state).await;
}

#[tokio::test]
async fn test_a_partner_cant_get_into_the_other_household() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let link = |v: Value| token_of(v["url"].as_str().unwrap());
    let made: Value = post(&alex, "/api/reset", json!({})).await.json();
    let old = link(made);
    let another = json!({ "name": "Al", "tz": "UTC" });
    let resp = post(&alex, "/api/household/another", another).await;
    resp.assert_status_ok();
    // alex joined, so had no recovery code, and gets one as a partner's link
    // isn't there to fall back on
    let recovery = resp.json::<Value>()["recovery_code"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(whoami(&alex).await["member"]["name"], "Al");
    assert_eq!(whoami(&alex).await["tz"], "UTC");

    // alex still makes one for james, who is in one household
    let first = whoami(&alex).await["households"][0]["member"]["id"]
        .as_i64()
        .unwrap();
    let made: Value = post_as(&alex, first, "/api/reset", json!({})).await.json();
    let new = link(made);
    for token in [&old, &new] {
        client(&state)
            .get(&format!("/api/reset/{token}"))
            .await
            .assert_status(if token == &new {
                StatusCode::OK
            } else {
                // the later link for james took its place
                StatusCode::NOT_FOUND
            });
    }
    // but james makes none for alex
    let resp = post(&james, "/api/reset", json!({})).await;
    resp.assert_status(StatusCode::CONFLICT);
    let said = resp.json::<Value>()["message"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(said.starts_with("Alex turned these links off"), "{said}");
    let account: Value = james.get("/api/account").await.json();
    assert_eq!(account["partner_resets"], false);
    assert_eq!(account["resets"], true);
    let links = "/api/account/partner-links";
    post(&alex, links, json!({ "allow": true }))
        .await
        .assert_status(StatusCode::CONFLICT);

    // the recovery code is for all of it
    let body = json!({ "username": "alex", "code": recovery, "password": "password7" });
    let phone = client(&state);
    post(&phone, "/api/recover", body).await.assert_status_ok();
    assert_eq!(
        whoami(&phone).await["households"].as_array().unwrap().len(),
        2
    );

    // someone in one household says so themselves, which ends a link
    post(&james, links, json!({ "allow": false }))
        .await
        .assert_status_ok();
    client(&state)
        .get(&format!("/api/reset/{new}"))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    let resp = post_as(&phone, first, "/api/reset", json!({})).await;
    resp.assert_status(StatusCode::CONFLICT);
    // and allowing them again takes the password
    exec(
        &state,
        "UPDATE sessions SET created = created - make_interval(hours => $1::int)",
        1,
    )
    .await;
    let resp = post(&james, links, json!({ "allow": true })).await;
    resp.assert_status(StatusCode::FORBIDDEN);
    let with = json!({ "allow": true, "password": "password1" });
    post(&james, links, with).await.assert_status_ok();
    post_as(
        &phone,
        first,
        "/api/reset",
        json!({ "password": "password7" }),
    )
    .await
    .assert_status_ok();
}

#[tokio::test]
async fn test_a_link_made_before_joining_another_household_ends() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let made: Value = post(&alex, "/api/reset", json!({})).await.json();
    let link = token_of(made["url"].as_str().unwrap());
    joins_sam(&state, &james, "Jim").await;
    let body = json!({ "token": link, "password": "password9" });
    post(&client(&state), "/api/reset/use", body)
        .await
        .assert_status(StatusCode::NOT_FOUND);
    whoami(&james).await;
}

#[tokio::test]
async fn test_a_household_nobody_used_gives_way_to_the_one_joined() {
    let state = get_state().await;
    let (ira, lou) = (client(&state), client(&state));
    create_household(&ira, "ira", "Ira").await;
    let recovery = create_household(&lou, "lou", "Lou").await;
    give_email(&state, "lou", "lou@mail.test").await;
    let quiet = json!({ "from": "22:00", "to": "07:00", "tz": "UTC" });
    post(&lou, "/api/hearing/quiet", quiet)
        .await
        .assert_status_ok();
    let phone = client(&state);
    let login = |who: &str| json!({ "username": who, "password": "password1" });
    post(&phone, "/api/login", login("lou"))
        .await
        .assert_status_ok();
    // each sent the other an invite
    let (from_ira, from_lou) = (invite(&ira).await, invite(&lou).await);
    let before: Value = lou.get("/api/account").await.json();

    let info: Value = lou.get(&format!("/api/invite/{from_ira}")).await.json();
    assert_eq!(
        info,
        json!({ "from": "Ira", "own": false, "account": true, "replaces": true })
    );
    let body = json!({ "token": from_ira, "name": "Lulu" });
    let resp = post(&lou, "/api/join/as", body).await;
    resp.assert_status_ok();
    let added: Value = resp.json();
    // the code they have and their partner's links are as for anyone who joins
    assert_eq!(added.get("recovery_code"), None);
    for device in [&lou, &phone] {
        let who = whoami(device).await;
        assert_eq!(who["member"]["id"], added["member"]);
        assert_eq!(who["member"]["name"], "Lulu");
        assert_eq!(who["member"]["username"], "lou");
        assert_eq!(who["partner"]["name"], "Ira");
        assert_eq!(who["households"].as_array().unwrap().len(), 1);
    }
    let all = "SELECT count(*) FROM households WHERE id > $1";
    assert_eq!(count(&state, all, 0).await, 1);
    assert_apart(&state).await;
    let after: Value = lou.get("/api/account").await.json();
    for kept in ["email", "resets"] {
        assert_eq!(after[kept], before[kept], "{kept}");
    }
    assert_eq!(after["resets"], true);
    assert_eq!(after["email"]["address"], "lou@mail.test");
    let hearing: Value = lou.get("/api/hearing").await.json();
    assert_eq!(hearing["quiet"]["from"], "22:00");
    post(&ira, "/api/reset", json!({})).await.assert_status_ok();
    // the one to it has ended
    ira.get(&format!("/api/invite/{from_lou}"))
        .await
        .assert_status(StatusCode::NOT_FOUND);

    // and the account is what it was
    for who in ["lou", "lou@mail.test"] {
        post(&client(&state), "/api/login", login(who))
            .await
            .assert_status_ok();
    }
    recover_with(&state, "lou", &recovery, "password8")
        .await
        .assert_status_ok();
    ask(&ira, "hat", 4_000).await;
}

#[tokio::test]
async fn test_a_household_with_something_in_it_stays() {
    let state = get_state().await;
    let sam = client(&state);
    create_household(&sam, "sam", "Sam").await;
    let stays = async |server: &TestServer, why: &str| {
        let token = invite(&sam).await;
        let info: Value = server.get(&format!("/api/invite/{token}")).await.json();
        assert_eq!(info["replaces"], false, "{why}");
        let body = json!({ "token": token, "name": "Me" });
        let resp = post(server, "/api/join/as", body).await;
        resp.assert_status_ok();
        let list = whoami(server).await["households"].clone();
        assert!(list.as_array().unwrap().len() > 1, "{why}");
        // make room for the next one
        leave(server, "password1").await.assert_status_ok();
    };
    for (i, sql) in [
        "INSERT INTO small_buys (member_id, title, price_cents, category) VALUES ($1, 'gum', 100, 'other')",
        "INSERT INTO wants (member_id, title) VALUES ($1, 'hat')",
        "INSERT INTO goals (member_id, title, price_cents) VALUES ($1, 'trip', 100)",
        "INSERT INTO shared_goals (household_id, title, price_cents)
         SELECT household_id, 'trip', 100 FROM members WHERE id = $1",
        "INSERT INTO no_buys (member_id, set_by, first_on, last_on, begun)
         VALUES ($1, $1, CURRENT_DATE, CURRENT_DATE, true)",
        "UPDATE members SET categories = '{pans}' WHERE id = $1",
    ]
    .into_iter()
    .enumerate()
    {
        let one = client(&state);
        create_household(&one, &format!("one{i}"), "One").await;
        exec(&state, sql, me(&one).await).await;
        stays(&one, sql).await;
    }
    // as does one that an agent is connected to
    let one = client(&state);
    create_household(&one, "connected", "One").await;
    Agent::of(&state, "Claude", &one).await;
    stays(&one, "an agent").await;
    // one that someone left
    let (james, alex) = household(&state).await;
    leave(&alex, "password2").await.assert_status_ok();
    stays(&james, "a partner before").await;
    // and one of several
    let another = json!({ "name": "James", "tz": "UTC" });
    post(&james, "/api/household/another", another)
        .await
        .assert_status_ok();
    stays(&james, "another household").await;
    assert_apart(&state).await;
}

#[tokio::test]
async fn test_two_who_join_each_other_at_once_end_up_together() {
    let state = get_state().await;
    for i in 0..5 {
        let (a, b) = (client(&state), client(&state));
        create_household(&a, &format!("ada{i}"), "Ada").await;
        create_household(&b, &format!("bea{i}"), "Bea").await;
        let (to_a, to_b) = (invite(&a).await, invite(&b).await);
        let join = |token: &str| json!({ "token": token, "name": "Me" });
        let (x, y) = tokio::join!(
            post(&a, "/api/join/as", join(&to_b)),
            post(&b, "/api/join/as", join(&to_a))
        );
        let got = [x.status_code(), y.status_code()];
        assert!(got.contains(&StatusCode::OK), "{got:?}");
        for status in got {
            assert!(
                [StatusCode::OK, StatusCode::NOT_FOUND].contains(&status),
                "{got:?}"
            );
        }
        for server in [&a, &b] {
            assert!(whoami(server).await["partner"].is_object());
        }
    }
    assert_apart(&state).await;
}

#[tokio::test]
async fn test_joining_with_an_account_has_limits() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let sam = client(&state);
    create_household(&sam, "sam", "Sam").await;
    let token = invite(&sam).await;
    let join = |token: &str, name: &str| json!({ "token": token, "name": name });
    post(&client(&state), "/api/join/as", join(&token, "X"))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    post(&james, "/api/join/as", join(&token, " "))
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    post(&james, "/api/join/as", join("nonsense", "Jim"))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    // not their own
    let resp = post(&sam, "/api/join/as", join(&token, "Sam")).await;
    resp.assert_status(StatusCode::CONFLICT);

    // a phone left unlocked isn't enough
    let hours = "UPDATE sessions SET created = created - make_interval(hours => $1::int)";
    exec(&state, hours, 1).await;
    post(&james, "/api/join/as", join(&token, "Jim"))
        .await
        .assert_status(StatusCode::FORBIDDEN);
    let mut with = join(&token, "Jim");
    with["password"] = json!("password1");
    post(&james, "/api/join/as", with.clone())
        .await
        .assert_status_ok();
    // the invite is used up
    with["password"] = json!("password2");
    post(&alex, "/api/join/as", with)
        .await
        .assert_status(StatusCode::NOT_FOUND);

    let another = json!({ "name": "James", "tz": "UTC", "password": "password1" });
    for _ in 2..nod::households::MAX_HOUSEHOLDS {
        post(&james, "/api/household/another", another.clone())
            .await
            .assert_status_ok();
    }
    let resp = post(&james, "/api/household/another", another.clone()).await;
    resp.assert_status(StatusCode::CONFLICT);
    // two who are both short of one by one don't both get it
    leave(&james, "password1").await.assert_status_ok();
    let path = "/api/household/another";
    let (a, b) = tokio::join!(
        post(&james, path, another.clone()),
        post(&james, path, another)
    );
    let mut got = [a.status_code(), b.status_code()];
    got.sort();
    assert_eq!(got, [StatusCode::OK, StatusCode::CONFLICT]);
    assert_apart(&state).await;
}

#[tokio::test]
async fn test_leaving_one_household_keeps_the_account_and_the_others() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    give_email(&state, "james", "james@example.test").await;
    let first = me(&james).await;
    ask(&james, "hat", 2_000).await;
    let (sam, second) = joins_sam(&state, &james, "Jim").await;
    let boots = id(&ask(&james, "boots", 2_500).await);
    notes(&alex).await;
    let phone = client(&state);
    let login = json!({ "username": "james", "password": "password1" });
    post(&phone, "/api/login", login.clone())
        .await
        .assert_status_ok();

    let night = json!({ "from": "22:00", "to": "07:00", "tz": "UTC" });
    let v: Value = post(&james, "/api/hearing/quiet", night.clone())
        .await
        .json();
    // the same in either household
    let resp = get_as(&james, first, "/api/hearing").await;
    assert_eq!((resp.json::<Value>(), &v["quiet"]), (v.clone(), &night));
    let off = json!({ "topic": "recap", "on": false });
    post_as(&james, first, "/api/hearing/topic", off)
        .await
        .assert_status_ok();

    // the household that the account began with goes
    let body = json!({ "password": "password1" });
    post_as(&james, first, "/api/account/leave", body)
        .await
        .assert_status_ok();
    let told = notes(&alex).await;
    assert_eq!(told[0]["title"], "James left nod");
    assert_eq!(home(&alex).await["former"], "James");
    let left = "SELECT count(*) FROM members WHERE id = $1 AND left_at IS NOT NULL
                    AND username IS NULL AND account_id IS NULL AND email IS NULL
                    AND password_hash = '' AND recovery_hash IS NULL
                    AND quiet_from IS NULL AND muted = '{}'";
    assert_eq!(count(&state, left, first).await, 1);
    let v: Value = james.get("/api/hearing").await.json();
    assert_eq!(v, json!({ "quiet": night, "muted": ["recap"] }));
    let v = post(&james, "/api/hearing/quiet", json!({})).await;
    v.assert_status_ok();
    // and they are still signed in, everywhere, with all that the account had
    for server in [&james, &phone] {
        let who = whoami(server).await;
        assert_eq!(who["member"]["id"], second);
        assert_eq!(who["member"]["username"], "james");
        assert_eq!(who["households"].as_array().unwrap().len(), 1);
    }
    assert_apart(&state).await;
    let resp = get_as(&james, first, "/api/home").await;
    assert_eq!(code(&resp), "household");
    post(&client(&state), "/api/login", login.clone())
        .await
        .assert_status_ok();
    let sql = "SELECT count(*) FROM members WHERE id = $1 AND email = 'james@example.test'
                   AND recovery_hash IS NOT NULL";
    assert_eq!(count(&state, sql, second).await, 1);
    decide(&sam, boots, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    assert_eq!(notes(&james).await.last().unwrap()["request_id"], boots);

    // one that was added goes too, with its household when nobody else is
    // there
    let another = json!({ "name": "James", "tz": "UTC" });
    post(&james, "/api/household/another", another)
        .await
        .assert_status_ok();
    leave(&james, "password1").await.assert_status_ok();
    assert_eq!(whoami(&james).await["member"]["id"], second);
    let households = "SELECT count(*) FROM households WHERE id > $1";
    assert_eq!(count(&state, households, 0).await, 2);

    // the last one is the account
    leave(&james, "password1").await.assert_status_ok();
    for server in [&james, &phone] {
        server
            .get("/api/me")
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
    }
    post(&client(&state), "/api/login", login)
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(notes(&sam).await.last().unwrap()["title"], "Jim left nod");
    create_household(&client(&state), "james", "Another").await;
}

#[tokio::test]
async fn test_leaving_one_household_while_being_added_to_another_keeps_the_account() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let body = json!({ "password": "password1" });
    // what starting one does, up to where it has the account's row
    let resp = while_waiting(
        &state,
        &[
            "SELECT 1 FROM members WHERE username = 'james' FOR NO KEY UPDATE",
            "INSERT INTO households (tz) VALUES ('UTC')",
            "INSERT INTO members (household_id, account_id, password_hash, name)
             SELECT (SELECT max(id) FROM households), id, '', 'Jim' FROM members
             WHERE username = 'james'",
        ],
        post(&james, "/api/account/leave", body),
    )
    .await;
    resp.assert_status_ok();
    assert_apart(&state).await;
    let who = whoami(&james).await;
    assert_eq!(who["member"]["name"], "Jim");
    assert_eq!(who["member"]["username"], "james");
    assert_eq!(home(&alex).await["former"], "James");
}

#[tokio::test]
async fn test_two_that_wait_for_each_other_are_told_to_try_again() {
    let state = get_state().await;
    let (james, _alex) = household(&state).await;
    let mut tx = state.db.begin().await.unwrap();
    sqlx::query("SELECT 1 FROM members WHERE username = 'alex' FOR UPDATE")
        .execute(&mut *tx)
        .await
        .unwrap();
    // james has his own row and waits for alex's, to tell alex
    let crossing = async {
        until_one_waits(&state).await;
        sqlx::query("SELECT 1 FROM members WHERE name = 'James' FOR UPDATE")
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
    };
    // whoever waited first is who postgres ends
    let (resp, ()) = tokio::join!(leave(&james, "password1"), crossing);
    resp.assert_status(StatusCode::CONFLICT);
    assert_eq!(
        resp.json::<Value>()["message"],
        "something else changed at the same time, try again"
    );
    leave(&james, "password1").await.assert_status_ok();
}

#[tokio::test]
async fn test_switching_to_a_household_while_leaving_it_locks_nobody_out() {
    let state = get_state().await;
    let (james, _alex) = household(&state).await;
    let first = me(&james).await;
    let (_sam, second) = joins_sam(&state, &james, "Jim").await;
    let switch = "/api/household/switch";
    post(&james, switch, json!({ "member": first }))
        .await
        .assert_status_ok();
    // what leaving the second one does on another device
    let resp = while_waiting(
        &state,
        &[
            "SELECT 1 FROM members WHERE name IN ('James', 'Jim') ORDER BY id FOR UPDATE",
            "UPDATE members SET left_at = now(), account_id = NULL WHERE name = 'Jim'",
        ],
        post(&james, switch, json!({ "member": second })),
    )
    .await;
    resp.assert_status(StatusCode::NOT_FOUND);
    assert_eq!(whoami(&james).await["member"]["id"], first);

    // nor does a session that still shows one they left, on any device
    exec(&state, "UPDATE sessions SET acting_id = $1", second).await;
    assert_eq!(whoami(&james).await["member"]["id"], first);
    let phone = client(&state);
    let login = json!({ "username": "james", "password": "password1" });
    post(&phone, "/api/login", login).await.assert_status_ok();
    assert_eq!(whoami(&phone).await["member"]["id"], first);
}

#[tokio::test]
async fn test_leaving_two_households_at_once_leaves_an_account_or_none() {
    let state = get_state().await;
    let (james, _alex) = household(&state).await;
    let first = me(&james).await;
    let (_sam, second) = joins_sam(&state, &james, "Jim").await;
    let body = || json!({ "password": "password1" });
    let (a, b) = tokio::join!(
        post_as(&james, first, "/api/account/leave", body()),
        post_as(&james, second, "/api/account/leave", body())
    );
    let statuses = [a.status_code(), b.status_code()];
    assert!(statuses.contains(&StatusCode::OK), "{statuses:?}");
    assert!(
        statuses.iter().all(|s| !s.is_server_error()),
        "{statuses:?}"
    );
    assert_apart(&state).await;
    let gone = statuses == [StatusCode::OK; 2];
    let resp = james.get("/api/me").await;
    resp.assert_status(if gone {
        StatusCode::UNAUTHORIZED
    } else {
        StatusCode::OK
    });
}

#[tokio::test]
async fn test_a_new_password_ends_what_the_old_one_gave_in_every_household() {
    let state = get_state().await;
    let (james, _alex) = household(&state).await;
    let first = me(&james).await;
    let near = App::new(&state, "Near", CLAUDE, "none").await;
    let near_tokens = near.connect(&james).await;
    let (sam, second) = joins_sam(&state, &james, "Jim").await;
    let far = App::new(&state, "Far", CLAUDE, "none").await;
    let far_tokens = far.connect(&james).await;

    // each app acts in the household it was connected in
    let params = json!({ "name": "overview", "arguments": {} });
    for (app, tokens, partner) in [(&near, &near_tokens, "Alex"), (&far, &far_tokens, "Sam")] {
        let said: Value = app
            .rpc(&tokens.0, "tools/call", params.clone())
            .await
            .json();
        let text = said["result"]["content"][0]["text"].as_str().unwrap();
        let page: Value = serde_json::from_str(text).unwrap();
        assert_eq!(page["partner"], partner);
    }
    // and either is on the account page, with where that is
    let account: Value = james.get("/api/account").await.json();
    let agents = account["agents"].as_array().unwrap();
    let with = |name: &str| {
        let a = agents.iter().find(|a| a["name"] == name).unwrap();
        (a["with"].clone(), a["here"].clone())
    };
    assert_eq!(with("Near"), (json!("Alex"), json!(false)));
    assert_eq!(with("Far"), (json!("Sam"), json!(true)));
    let end = agents.iter().find(|a| a["name"] == "Near").unwrap()["id"].clone();
    let disconnect = "/api/account/disconnect-agent";
    post(&sam, disconnect, json!({ "id": end }))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    post(&james, disconnect, json!({ "id": end }))
        .await
        .assert_status_ok();
    near.assert_out(&near_tokens).await;

    // an invite made in one ends with a password changed in the other
    leave(&sam, "password1").await.assert_status_ok();
    let token = invite(&james).await;
    let body = json!({ "current": "password1", "new": "password8" });
    post_as(&james, first, "/api/account/password", body)
        .await
        .assert_status_ok();
    far.assert_out(&far_tokens).await;
    client(&state)
        .get(&format!("/api/invite/{token}"))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    // the page it was changed on is still of its household
    assert_eq!(whoami(&james).await["member"]["id"], first);
    let login = json!({ "username": "james", "password": "password8" });
    post(&client(&state), "/api/login", login)
        .await
        .assert_status_ok();
    assert_ne!(first, second);
}

#[tokio::test]
async fn test_a_device_hears_of_every_household() {
    let push = PushService::start().await;
    let state = get_state_with(push_config()).await;
    let (james, alex) = household(&state).await;
    let first = me(&james).await;
    subscribe(&james, &push.endpoint("phone"))
        .await
        .assert_status_ok();
    // with one household there is no need to say which
    let bag = id(&ask(&alex, "bag", 3_000).await);
    push.wait_for(1).await;
    let n = notes(&james).await;
    assert_eq!(n[0]["member"], first);
    assert_eq!(n[0]["with"], Value::Null);

    let (sam, second) = joins_sam(&state, &james, "Jim").await;
    settled(&state).await;
    let before = push.hits().len();
    act(&alex, bag, "comment", json!({ "text": "please" }))
        .await
        .assert_status_ok();
    push.wait_for(before + 1).await;
    ask(&sam, "lamp", 4_000).await;
    settled(&state).await;
    let hits = push.wait_for(before + 2).await;
    assert!(hits.iter().all(|h| h.0 == "phone"));
    let n = notes(&james).await;
    let said: Vec<_> = n.iter().map(|n| (&n["member"], &n["with"])).collect();
    assert_eq!(
        said,
        [
            (&json!(first), &json!("Alex")),
            (&json!(second), &json!("Sam"))
        ]
    );
    assert!(notes(&james).await.is_empty());

    // a device without a subscription gets them the same
    let laptop = client(&state);
    let login = json!({ "username": "james", "password": "password1" });
    post(&laptop, "/api/login", login).await.assert_status_ok();
    ask(&sam, "rug", 4_500).await;
    ask(&alex, "pan", 4_500).await;
    assert_eq!(notes(&laptop).await.len(), 2);
    // nobody to name once a partner left, and still not the only household
    leave(&alex, "password2").await.assert_status_ok();
    let left = notes(&james).await.pop().unwrap();
    assert_eq!(left["member"], first);
    assert_eq!(left["with"], "", "{left}");

    // it stays subscribed when the account moves to the other household
    let body = json!({ "password": "password1" });
    post_as(&james, first, "/api/account/leave", body)
        .await
        .assert_status_ok();
    settled(&state).await;
    let before = push.hits().len();
    ask(&sam, "vase", 4_500).await;
    push.wait_for(before + 1).await;
    post(
        &james,
        "/api/push/unsubscribe",
        json!({ "endpoint": push.endpoint("phone") }),
    )
    .await
    .assert_status_ok();
    assert!(subs(&state).await.is_empty());
}

#[tokio::test]
async fn test_a_household_added_and_never_used_is_deleted_and_the_account_is_not() {
    let state = get_state().await;
    // the account began in a household that nobody joined
    let james = client(&state);
    create_household(&james, "james", "James").await;
    let another = json!({ "name": "James", "tz": "UTC" });
    post(&james, "/api/household/another", another)
        .await
        .assert_status_ok();
    let (_sam, second) = joins_sam(&state, &james, "Jim").await;
    let month = i64::from(nod::accounts::UNJOINED_DAYS) + 1;
    let age = async |sql: &str| exec(&state, sql, month).await;
    age("UPDATE households SET created = created - make_interval(days => $1::int)").await;
    age("UPDATE members SET last_seen = last_seen - make_interval(days => $1::int)").await;
    let households = "SELECT count(*) FROM households WHERE id > $1";
    // used in any of them, all stay
    nod::sweep::cleanup(&state.db).await.unwrap();
    assert_eq!(count(&state, households, 0).await, 3);
    age("UPDATE sessions SET last_used = last_used - make_interval(days => $1::int)").await;
    nod::sweep::cleanup(&state.db).await.unwrap();
    nod::sweep::cleanup(&state.db).await.unwrap();
    // the one with Sam stays, and so does what they sign in as
    assert_eq!(count(&state, households, 0).await, 2);
    let login = json!({ "username": "james", "password": "password1" });
    let phone = client(&state);
    post(&phone, "/api/login", login).await.assert_status_ok();
    get_as(&phone, second, "/api/home").await.assert_status_ok();
}

/// Everything nod has about a member, as they'd download it.
async fn everything(server: &TestServer) -> Value {
    let resp = server.get("/api/export.json").await;
    resp.assert_status_ok();
    resp.assert_header("cache-control", "private, no-store");
    let name = format!("attachment; filename=\"nod-everything-{}.json\"", day(0));
    resp.assert_header("content-disposition", name.as_str());
    resp.json()
}

/// The lines of what a member paid, as they'd download it.
async fn paid(server: &TestServer) -> Vec<String> {
    let resp = server.get("/api/export.csv").await;
    resp.assert_status_ok();
    resp.assert_header("content-type", "text/csv; charset=utf-8");
    let name = format!("attachment; filename=\"nod-payments-{}.csv\"", day(0));
    resp.assert_header("content-disposition", name.as_str());
    let text = resp.text();
    let text = text
        .strip_prefix("\u{feff}date,what,kind,category,for,amount\r\n")
        .unwrap();
    text.split_terminator("\r\n").map(str::to_string).collect()
}

#[tokio::test]
async fn test_a_member_downloads_everything_about_them_and_no_secrets() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    limited(&james, &alex).await;
    Agent::of(&state, "Claude", &james).await;

    // refused, with a word on it, and a surprise
    let hat = id(&ask(&james, "hat", 2_000).await);
    act(&alex, hat, "comment", json!({ "text": "you have three" }))
        .await
        .assert_status_ok();
    decide(&alex, hat, json!({ "decision": "no", "note": "enough" }))
        .await
        .assert_status_ok();
    act(&alex, hat, "gift", json!({ "gift": true }))
        .await
        .assert_status_ok();
    let sub = subscribed(&state, &james, &alex, 1_500).await;
    exec(&state, DUE, sub).await;
    sweep(&state).await;
    let gum = json!({ "title": "gum", "price_cents": 200, "category": "home" });
    post(&james, "/api/small-buys", gum)
        .await
        .assert_status_ok();
    let pen = want(&james, json!({ "title": "Pen", "note": "blue" })).await;
    let path = format!("/api/wants/{pen}/gift");
    post(&alex, &path, json!({ "gift": true }))
        .await
        .assert_status_ok();
    let trip = json!({ "title": "A trip", "price_cents": 120_000 });
    post(&james, "/api/goal", trip).await.assert_status_ok();
    no_buy(&alex, &[me(&james).await], 3, 5).await;

    // what alex asked for: one james said something on and bought, and one he
    // has nothing to do with
    let bag = id(&ask(&alex, "bag", 3_000).await);
    act(&james, bag, "comment", json!({ "text": "nice" }))
        .await
        .assert_status_ok();
    act(&james, bag, "buy-for", json!({ "actual_cents": 2_950 }))
        .await
        .assert_status_ok();
    ask(&alex, "lamp", 4_000).await;

    let v = everything(&james).await;
    assert_eq!(v["you"]["username"], "james");
    assert_eq!(v["you"]["name"], "James");
    assert_eq!(v["you"]["time_zone"], "America/New_York");
    assert_eq!(v["you"]["rules"]["allowance_cents"], 20_000);
    assert_eq!(v["you"]["notifications"]["muted"], json!([]));
    assert!(v["you"]["joined"].is_string());
    assert_eq!(v["partner"]["name"], "Alex");
    assert_eq!(v["saving_for"]["title"], "A trip");
    assert_eq!(titles(&v["requests"]), ["hat", "Netflix"]);
    let asked = &v["requests"][0];
    assert_eq!(asked["state"], "refused");
    assert_eq!(asked["why"], "the old one broke");
    assert_eq!(asked["link"], Value::Null);
    let history: Vec<_> = asked["history"].as_array().unwrap().iter().collect();
    let what: Vec<_> = history
        .iter()
        .map(|e| e["what"].as_str().unwrap())
        .collect();
    assert_eq!(what, ["asked", "comment", "refused"]);
    assert_eq!(history[1]["by"], "Alex");
    assert_eq!(history[1]["data"]["text"], "you have three");
    assert_eq!(history[2]["data"]["note"], "enough");
    assert_eq!(v["requests"][1]["payments"][0]["cents"], 1_500);
    assert_eq!(titles(&v["partner_requests"]), ["bag"]);
    let theirs = &v["partner_requests"][0];
    assert_eq!(theirs["actual_cents"], 2_950);
    assert_eq!(theirs["why"], Value::Null, "what alex wrote is alex's");
    assert_eq!(theirs["you"][0]["data"]["text"], "nice");
    assert_eq!(theirs["you"][1]["what"], "bought_for");
    assert_eq!(titles(&v["small_buys"]), ["gum"]);
    assert_eq!(v["wants"][0]["note"], "blue");
    assert_eq!(v["no_buys"][0]["set_by"], "Alex");
    assert_eq!(v["no_buys"][0]["first_on"], day(3));
    assert_eq!(v["rule_changes"][0]["by"], "Alex");
    assert_eq!(v["rule_changes_you_made"][0]["for"], "Alex");
    assert_eq!(v["devices"].as_array().unwrap().len(), 1);
    assert_eq!(v["agents"][0]["name"], "Claude");

    // nothing to sign in with, and no surprise given away
    let text = v.to_string().to_lowercase();
    for word in ["password", "hash", "token", "recovery", "gift", "secret"] {
        assert!(!text.contains(word), "{word}");
    }
    // nor to alex what james is saving for
    let theirs = everything(&alex).await;
    assert!(!theirs.to_string().contains("A trip"));
    assert_eq!(titles(&theirs["requests"]), ["bag", "lamp"]);
    assert_eq!(titles(&theirs["partner_requests"]), ["hat", "Netflix"]);

    // someone on their own has little, and it's the same shape
    let sam = client(&state);
    create_household(&sam, "sam", "Sam").await;
    let v = everything(&sam).await;
    assert_eq!(v["partner"], Value::Null);
    assert_eq!(v["saving_for"], Value::Null);
    for list in [
        "requests",
        "partner_requests",
        "small_buys",
        "wants",
        "agents",
    ] {
        assert_eq!(v[list], json!([]), "{list}");
    }
    assert!(paid(&sam).await.is_empty());
    for file in ["json", "csv"] {
        client(&state)
            .get(&format!("/api/export.{file}"))
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
    }
}

#[tokio::test]
async fn test_a_download_has_each_payment_that_counts() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let sub = subscribed(&state, &james, &alex, 1_500).await;
    exec(&state, DUE, sub).await;
    sweep(&state).await;
    let bag = id(&ask(&alex, "bag, blue", 3_000).await);
    act(&james, bag, "buy-for", json!({ "actual_cents": 2_950 }))
        .await
        .assert_status_ok();
    let gum = json!({ "title": "=1+1", "price_cents": 205, "category": "home" });
    post(&james, "/api/small-buys", gum)
        .await
        .assert_status_ok();
    record(&james, unasked("Tent", 15_000, json!({})))
        .await
        .assert_status_ok();
    // what it cost before it was added isn't known
    let had = json!({ "every": "year", "next_on": day(9) });
    record(&james, unasked("a domain", 800, had))
        .await
        .assert_status_ok();
    // money that came back isn't spent
    let lamp = returnable(&james, &alex, "lamp", json!(day(30))).await;
    act(&james, lamp, "returned", json!({}))
        .await
        .assert_status_ok();
    ask(&james, "hat", 2_000).await;

    // the renewal is of the start of today, and the rest of since
    let today = day(0);
    let lines = paid(&james).await;
    assert_eq!(
        lines,
        [
            format!("{today},Netflix,subscription payment,tech,,15.00"),
            format!("{today},Netflix,bought,tech,,15.00"),
            format!("{today},\"bag, blue\",bought,tech,Alex,29.50"),
            format!("{today},'=1+1,small buy,home,,2.05"),
            format!("{today},Tent,bought without asking,home,,150.00"),
        ]
    );
    let stats: Value = james.get("/api/stats").await.json();
    let month = stats["mine"]["months"].as_array().unwrap().last().unwrap();
    let counted = month["bought_cents"].as_i64().unwrap() + month["small_cents"].as_i64().unwrap();
    assert_eq!(counted, 1_500 + 1_500 + 2_950 + 205 + 15_000);
    let v = everything(&james).await;
    let asked = v["requests"].as_array().unwrap();
    let not_asked: Vec<_> = asked
        .iter()
        .filter(|r| r["without_asking"] == true)
        .collect();
    assert_eq!(not_asked.len(), 2);
    assert_eq!(not_asked[0]["title"], "Tent");
    assert_eq!(not_asked[0]["why"], Value::Null);
    assert!(paid(&alex).await.is_empty(), "alex didn't pay for the bag");
}

#[tokio::test]
async fn test_a_long_history_downloads_whole() {
    let state = get_state().await;
    let (james, _) = household(&state).await;
    let member = me(&james).await;
    let socks = id(&ask(&james, "socks", 3_200).await);
    // more than is read at once, with the last read full, and all at the same
    // moment, so only their ids tell them apart
    exec(&state, &copies(29), socks).await;
    let many = "INSERT INTO small_buys (member_id, title, price_cents, category, at)
         SELECT $1, 'Gum ' || n, 100, 'other', '2026-03-01T12:00:00Z' FROM generate_series(1, 1000) n";
    exec(&state, many, member).await;
    let v = everything(&james).await;
    let requests = v["requests"].as_array().unwrap();
    let ids: std::collections::BTreeSet<_> = requests.iter().map(id).collect();
    assert_eq!((requests.len(), ids.len()), (30, 30));
    let gums: Vec<_> = (1..=1000).map(|n| format!("Gum {n}")).collect();
    assert_eq!(titles(&v["small_buys"]), gums);
    let lines = paid(&james).await;
    assert_eq!(lines.len(), 1000);
    for (line, gum) in lines.iter().zip(gums) {
        assert_eq!(*line, format!("2026-03-01,{gum},small buy,other,,1.00"));
    }
}

#[tokio::test]
async fn test_a_member_downloads_only_so_many_copies() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    for _ in 0..(nod::export::BURST as usize) / 2 {
        everything(&james).await;
        paid(&james).await;
    }
    let resp = james.get("/api/export.json").await;
    resp.assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(code(&resp), "slow_down");
    everything(&alex).await;
}

#[tokio::test]
async fn test_mutations_need_a_json_body() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let socks = id(&ask(&james, "socks", 3_200).await);
    // a form post can't stand in for json
    alex.post(&format!("/api/requests/{socks}/decide"))
        .form(&[("decision", "yes")])
        .await
        .assert_status(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    james
        .post(&format!("/api/requests/{socks}/withdraw"))
        .await
        .assert_status(StatusCode::UNSUPPORTED_MEDIA_TYPE);
}

// ---------------------------------------------------------------------------
// Agents (NOD-67 to NOD-69)
// ---------------------------------------------------------------------------

const CLAUDE: &str = "https://claude.ai/api/mcp/auth_callback";
const GEMINI: &str =
    "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-b30361641";
const CHATGPT: &str = "https://chatgpt.com/connector_platform_oauth_redirect";
const VERIFIER: &str = "only-the-app-that-asked-knows-this-verifier";

/// The site as an app sees it: whole paths, and no cookies.
fn site(state: &State) -> TestServer {
    TestServer::new(
        axum::Router::new()
            .nest("/nod", service::router(state.clone()))
            .merge(service::well_known(state.clone()))
            .with_state(state.clone()),
    )
}

async fn register(site: &TestServer, body: Value) -> TestResponse {
    site.post("/nod/oauth/register").json(&body).await
}

async fn run_sql(state: &State, sql: &'static str) {
    sqlx::query(sql).execute(&state.db).await.unwrap();
}

/// A query parameter of the address in `url`.
fn query_of(url: &Value, key: &str) -> Option<String> {
    let url = reqwest::Url::parse(url.as_str().unwrap()).unwrap();
    let found = url.query_pairs().find(|(k, _)| k == key);
    found.map(|(_, v)| v.to_string())
}

/// The access and refresh tokens an app was given.
fn tokens(resp: &TestResponse) -> (String, String) {
    resp.assert_status_ok();
    let body: Value = resp.json();
    let token = |key: &str| body[key].as_str().unwrap().to_string();
    (token("access_token"), token("refresh_token"))
}

fn oauth_error(resp: &TestResponse) -> String {
    resp.assert_status(StatusCode::BAD_REQUEST);
    resp.json::<Value>()["error"].as_str().unwrap().to_string()
}

/// An app that registered itself.
struct App {
    site: TestServer,
    callback: &'static str,
    id: String,
    secret: Option<String>,
}

impl App {
    async fn new(state: &State, name: &str, callback: &'static str, auth: &str) -> App {
        let site = site(state);
        let resp = register(
            &site,
            json!({ "client_name": name, "redirect_uris": [callback],
                    "token_endpoint_auth_method": auth }),
        )
        .await;
        resp.assert_status(StatusCode::CREATED);
        let body: Value = resp.json();
        App {
            site,
            callback,
            id: body["client_id"].as_str().unwrap().to_string(),
            secret: body["client_secret"].as_str().map(String::from),
        }
    }

    /// What it sends a member to the page that asks them with.
    fn asked(&self) -> Value {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
        let challenge = B64.encode(common::crypto::sha256(VERIFIER.as_bytes()));
        json!({ "client_id": self.id, "redirect_uri": self.callback, "response_type": "code",
                "code_challenge": challenge, "code_challenge_method": "S256",
                "state": "a b&c", "resource": "https://nod.test/nod/mcp" })
    }

    /// The code it gets when `member` allows it.
    async fn allowed(&self, member: &TestServer) -> String {
        let mut answer = self.asked();
        answer["allow"] = json!(true);
        let resp = post(member, "/api/connect", answer).await;
        resp.assert_status_ok();
        query_of(&resp.json::<Value>()["to"], "code").unwrap()
    }

    async fn token(&self, fields: &[(&str, &str)]) -> TestResponse {
        let mut form = vec![("client_id", self.id.as_str())];
        if let Some(secret) = &self.secret {
            form.push(("client_secret", secret));
        }
        form.extend(fields);
        self.site.post("/nod/oauth/token").form(&form).await
    }

    async fn trade(&self, code: &str) -> TestResponse {
        self.token(&[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("code_verifier", VERIFIER),
            ("redirect_uri", self.callback),
        ])
        .await
    }

    async fn refresh(&self, token: &str) -> TestResponse {
        self.token(&[("grant_type", "refresh_token"), ("refresh_token", token)])
            .await
    }

    async fn connect(&self, member: &TestServer) -> (String, String) {
        let code = self.allowed(member).await;
        tokens(&self.trade(&code).await)
    }

    async fn rpc(&self, access: &str, method: &str, params: Value) -> TestResponse {
        self.site
            .post("/nod/mcp")
            .authorization_bearer(access)
            .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }))
            .await
    }

    /// Neither of its tokens works any more.
    async fn assert_out(&self, (access, refresh): &(String, String)) {
        self.rpc(access, "ping", json!({}))
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
        assert_eq!(oauth_error(&self.refresh(refresh).await), "invalid_grant");
    }
}

/// An app connected for a member.
struct Agent {
    app: App,
    access: String,
}

impl Agent {
    async fn of(state: &State, name: &str, member: &TestServer) -> Agent {
        let app = App::new(state, name, CLAUDE, "none").await;
        let (access, _) = app.connect(member).await;
        Agent { app, access }
    }

    async fn result(&self, method: &str, params: Value) -> Value {
        let resp = self.app.rpc(&self.access, method, params).await;
        resp.assert_status_ok();
        let body: Value = resp.json();
        assert_eq!(body["id"], 1);
        assert!(body["result"].is_object(), "{method}: {body}");
        body["result"].clone()
    }

    async fn call(&self, tool: &str, args: Value) -> (bool, String) {
        let params = json!({ "name": tool, "arguments": args });
        let result = self.result("tools/call", params).await;
        let text = result["content"][0]["text"].as_str().unwrap().to_string();
        (result["isError"].as_bool().unwrap(), text)
    }

    /// What `tool` says.
    async fn does(&self, tool: &str, args: Value) -> Value {
        let (failed, text) = self.call(tool, args).await;
        assert!(!failed, "{tool}: {text}");
        serde_json::from_str(&text).unwrap()
    }

    /// Why `tool` refuses.
    async fn cant(&self, tool: &str, args: Value) -> String {
        let (failed, text) = self.call(tool, args).await;
        assert!(failed, "{tool}: {text}");
        text
    }
}

fn titles(list: &Value) -> Vec<&str> {
    let list = list.as_array().unwrap();
    list.iter().map(|v| v["title"].as_str().unwrap()).collect()
}

#[tokio::test]
async fn test_an_app_finds_out_how_to_connect() {
    let state = get_state().await;
    let (james, _) = household(&state).await;
    let site = site(&state);
    for path in [
        "/.well-known/oauth-authorization-server",
        "/.well-known/oauth-authorization-server/nod/mcp",
        "/nod/mcp/.well-known/oauth-authorization-server",
    ] {
        let resp = site.get(path).await;
        resp.assert_status_ok();
        let body: Value = resp.json();
        assert_eq!(body["issuer"], "https://nod.test", "{path}");
        for (key, at) in [
            ("authorization_endpoint", "/nod/connect"),
            ("token_endpoint", "/nod/oauth/token"),
            ("registration_endpoint", "/nod/oauth/register"),
            ("revocation_endpoint", "/nod/oauth/revoke"),
        ] {
            assert_eq!(body[key], format!("https://nod.test{at}"));
        }
        assert_eq!(body["response_types_supported"], json!(["code"]));
        assert_eq!(body["code_challenge_methods_supported"], json!(["S256"]));
    }
    for path in [
        "/.well-known/oauth-protected-resource",
        "/.well-known/oauth-protected-resource/nod/mcp",
    ] {
        let resp = site.get(path).await;
        resp.assert_status_ok();
        let body: Value = resp.json();
        assert_eq!(body["resource"], "https://nod.test/nod/mcp", "{path}");
        assert_eq!(body["authorization_servers"], json!(["https://nod.test"]));
    }

    let ping = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" });
    let how = "Bearer resource_metadata=\"https://nod.test/.well-known/oauth-protected-resource/nod/mcp\", scope=\"nod\"";
    // a member's own session is no token
    let resp = james.post("/mcp").json(&ping).await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    resp.assert_header("www-authenticate", how);
    let resp = site
        .post("/nod/mcp")
        .authorization_bearer("nope")
        .json(&ping)
        .await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    resp.assert_header(
        "www-authenticate",
        format!("{how}, error=\"invalid_token\""),
    );
    // an app may ask whether nod sends anything by itself, as Gemini does; the
    // last is what java sends when it isn't told
    for accept in [
        "text/event-stream",
        "*/*",
        "text/html, image/gif, image/jpeg, */*; q=0.2",
    ] {
        let resp = site.get("/nod/mcp").add_header("accept", accept).await;
        resp.assert_status(StatusCode::METHOD_NOT_ALLOWED);
        resp.assert_header("allow", "POST");
    }
    // and a person who opened the address is told what it's for
    let resp = site
        .get("/nod/mcp")
        .add_header("accept", "text/html,application/xhtml+xml,*/*;q=0.8")
        .add_header("sec-fetch-dest", "document")
        .await;
    resp.assert_status(StatusCode::SEE_OTHER);
    resp.assert_header("location", "/nod/agents");
    // nobody can put the page that asks in a frame of theirs
    site.get("/nod/connect")
        .await
        .assert_header("x-frame-options", "DENY");
}

// ---------------------------------------------------------------------------
// nod's own host (NOD-73)
// ---------------------------------------------------------------------------

async fn get_state_with_own_host() -> State {
    get_state_with(Config {
        own_origin: "https://own.test".to_string(),
        ..config()
    })
    .await
}

/// A fresh browser at nod's own host.
fn own(state: &State) -> TestServer {
    let site = service::own_site(state.on_own_host().unwrap());
    TestServer::builder().save_cookies().build(site)
}

#[tokio::test]
async fn test_own_host_serves_pages_at_its_root() {
    let state = get_state_with_own_host().await;
    let site = own(&state);
    for page in ["/sign-in", "/ask", "/r/12", "/join/abc", "/agents"] {
        let resp = site.get(page).await;
        resp.assert_status_ok();
        resp.assert_header("x-robots-tag", "noindex");
        resp.assert_header("x-frame-options", "DENY");
        resp.assert_header("cache-control", "private, no-store");
        resp.assert_header("strict-transport-security", "max-age=31536000");
        let html = resp.text();
        assert!(html.contains("<title>Need a Nod</title>"), "{page}");
        assert!(!html.contains("\"/nod"), "{page}");
    }
    for file in ["/static/app.js", "/static/app.css", "/static/icon-192.png"] {
        site.get(file).await.assert_status_ok();
    }
    let manifest: Value = site.get("/static/needanod.webmanifest").await.json();
    assert_eq!(manifest["start_url"], "/");
    let worker = site.get("/sw.js").await;
    worker.assert_status_ok();
    worker.assert_header("service-worker-allowed", "/");

    for nowhere in ["/nowhere", "/nod", "/status", "/spot"] {
        let resp = site.get(nowhere).await;
        resp.assert_status(StatusCode::NOT_FOUND);
        resp.assert_header("x-frame-options", "DENY");
        assert!(resp.text().contains("<title>Need a Nod</title>"));
    }

    assert!(get_state().await.on_own_host().is_none());
}

#[tokio::test]
async fn test_public_page_is_the_first_one_for_someone_signed_out() {
    let public = "<h1>Spend less by asking each other first.</h1>";
    let state = get_state_with_own_host().await;
    let site = own(&state);
    for page in ["/", "/about", "/?from=a-friend"] {
        let resp = site.get(page).await;
        resp.assert_status_ok();
        resp.assert_header("x-robots-tag", "all");
        resp.assert_header("x-frame-options", "DENY");
        resp.assert_header("cache-control", "private, no-store");
        let html = resp.text();
        assert!(html.contains(public), "{page}");
        assert!(html.contains("<link rel=\"canonical\" href=\"https://own.test\">"));
        assert!(!html.contains("\"/nod"), "{page}");
        assert!(!html.contains("noindex"), "{page}");
        assert!(!html.contains("<script"), "{page}");
    }
    for (file, kind) in [
        ("about.css", "text/css"),
        ("card.png", "image/png"),
        ("phone.webp", "image/webp"),
    ] {
        let resp = site.get(&format!("/static/{file}")).await;
        resp.assert_status_ok();
        resp.assert_header("content-type", kind);
    }

    create_household(&site, "james", "James").await;
    let first = site.get("/").await;
    first.assert_header("x-robots-tag", "noindex");
    assert!(first.text().contains("id=\"view\""));
    let again = site.get("/about").await;
    assert!(again.text().contains(public), "still there to read");

    // the same page on a host nod shares, which isn't its address
    let shared = client(&get_state().await).get("/").await;
    shared.assert_header("x-robots-tag", "noindex");
    let html = shared.text();
    assert!(html.contains(public));
    assert!(html.contains("href=\"/nod/start\""));
}

#[tokio::test]
async fn test_font_is_kept_and_what_changes_is_checked() {
    let state = get_state_with_own_host().await;
    let font = "/static/fonts/recursive-latin.woff2";
    let old = site(&state).get(&format!("/nod{font}")).await;
    for resp in [own(&state).get(font).await, old] {
        resp.assert_status_ok();
        resp.assert_header("content-type", "font/woff2");
        resp.assert_header("cache-control", "public, max-age=31536000, immutable");
        resp.assert_header("x-content-type-options", "nosniff");
    }
    // a machine that a deploy hasn't reached yet may not have it
    let none = own(&state).get("/static/fonts/none.woff2").await;
    none.assert_status(StatusCode::NOT_FOUND);
    none.assert_header("cache-control", "no-cache");
    let styles = own(&state).get("/static/app.css").await;
    styles.assert_status_ok();
    styles.assert_header("cache-control", "no-cache");
}

/// The addresses of the script and styles that a page names.
fn client_files(html: &str) -> Vec<String> {
    html.split('"')
        .filter(|s| s.contains("/static/app.") || s.contains("/static/about."))
        .map(String::from)
        .collect()
}

#[tokio::test]
async fn test_page_names_the_client_it_goes_with() {
    let state = get_state_with_own_host().await;
    let (own, shared) = (own(&state), client(&get_state().await));
    for (server, page, names) in [
        (&own, "/sign-in", vec!["/static/app.css", "/static/app.js"]),
        (&own, "/", vec!["/static/app.css", "/static/about.css"]),
        (
            &shared,
            "/sign-in",
            vec!["/nod/static/app.css", "/nod/static/app.js"],
        ),
    ] {
        let files = client_files(&server.get(page).await.text());
        assert_eq!(files.len(), names.len(), "{files:?}");
        for (file, name) in files.iter().zip(names) {
            let (path, version) = file.split_once("?v=").unwrap();
            assert_eq!(path, name);
            // it is the version of what this address answers with
            let local = path.strip_prefix("/nod").unwrap_or(path);
            let resp = server.get(local).add_query_param("v", version).await;
            resp.assert_status_ok();
            resp.assert_header("cache-control", "no-cache");
            let hash = common::auth::token_hash(&resp.text());
            assert!(hash.starts_with(version) && version.len() == 12, "{file}");
            // a page that another machine served asks for another one, which
            // isn't kept as that
            let other = server.get(local).add_query_param("v", "0123456789ab").await;
            other.assert_status_ok();
            other.assert_header("cache-control", "no-store");
            assert_eq!(other.text(), resp.text());
        }
    }
    let icon = own.get("/static/icon-192.png").add_query_param("v", "1");
    icon.await.assert_header("cache-control", "no-cache");
}

#[tokio::test]
async fn test_pages_move_to_the_own_host() {
    let state = get_state_with_own_host().await;
    let old = site(&state);
    for (page, to) in [
        ("/nod", "/"),
        ("/nod/ask", "/ask"),
        (
            "/nod/ask?title=A%20lamp&url=https%3A%2F%2Fshop.test%2F1",
            "/ask?title=A%20lamp&url=https%3A%2F%2Fshop.test%2F1",
        ),
        ("/nod/r/12?bought=1", "/r/12?bought=1"),
        ("/nod/join/abc", "/join/abc"),
        ("/nod/reset/abc", "/reset/abc"),
        ("/nod/agents", "/agents"),
        ("/nod/about", "/about"),
        ("/nod/sign-in", "/sign-in"),
    ] {
        let resp = old.get(page).await;
        resp.assert_status(StatusCode::PERMANENT_REDIRECT);
        resp.assert_header("location", format!("https://own.test{to}"));
        // so it can be taken back
        resp.assert_header("cache-control", "private, no-store");
    }

    // what devices and apps set up there still use answers there
    let worker = old.get("/nod/sw.js").await;
    worker.assert_status_ok();
    worker.assert_header("service-worker-allowed", "/nod");
    for file in ["app.js", "app.css", "manifest.webmanifest", "badge-96.png"] {
        let path = format!("/nod/static/{file}");
        old.get(&path).await.assert_status_ok();
    }
    let asks = old.get("/nod/connect?client_id=x").await;
    asks.assert_status_ok();
    assert!(asks.text().contains("\"/nod/static/app.js?v="));
    let (james, _) = household(&state).await;
    ask(&james, "lamp", 4_500).await;
    let app = App::new(&state, "Claude", CLAUDE, "none").await;
    let (access, _) = app.connect(&james).await;
    let resp = app.rpc(&access, "ping", json!({})).await;
    resp.assert_status_ok();
}

#[tokio::test]
async fn test_own_host_is_the_same_nod() {
    let state = get_state_with_own_host().await;
    let (james, alex) = household(&state).await;
    let site = own(&state);
    site.get("/api/me")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    let resp = post(
        &site,
        "/api/login",
        json!({ "username": "alex", "password": "password2" }),
    )
    .await;
    resp.assert_status_ok();
    let cookie = resp.header("set-cookie");
    let cookie = cookie.to_str().unwrap();
    assert!(cookie.contains("Path=/;") || cookie.ends_with("Path=/"));

    // what they hear of has the page's address where they asked
    let mug = id(&ask(&james, "mug", 3_000).await);
    assert_eq!(notes(&alex).await[0]["url"], format!("/nod/r/{mug}"));
    let lamp = id(&ask(&james, "lamp", 4_500).await);
    assert_eq!(notes(&site).await[0]["url"], format!("/r/{lamp}"));
    let yes = json!({ "decision": "yes", "price_cents": 4_500 });
    decide(&site, lamp, yes).await.assert_status_ok();
    let lamp: Value = james.get(&format!("/api/requests/{lamp}")).await.json();
    assert_eq!(lamp["state"], "approved");

    let acct: Value = site.get("/api/account").await.json();
    assert_eq!(acct["agent_url"], "https://own.test/mcp");
    let reset: Value = post(&site, "/api/reset", json!({ "password": "password2" }))
        .await
        .json();
    let url = reset["url"].as_str().unwrap();
    assert!(url.starts_with("https://own.test/reset/"), "{url}");

    // signing out there leaves the other one signed in
    post(&site, "/api/logout", json!({}))
        .await
        .assert_status_ok();
    site.get("/api/me")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    alex.get("/api/me").await.assert_status_ok();
}

#[tokio::test]
async fn test_apps_connect_at_the_own_host() {
    let state = get_state_with_own_host().await;
    let (james, _) = household(&state).await;
    let site = own(&state);
    for path in [
        "/.well-known/oauth-authorization-server",
        "/.well-known/oauth-authorization-server/mcp",
        "/mcp/.well-known/oauth-authorization-server",
    ] {
        let body: Value = site.get(path).await.json();
        assert_eq!(body["issuer"], "https://own.test", "{path}");
        assert_eq!(body["authorization_endpoint"], "https://own.test/connect");
        assert_eq!(body["token_endpoint"], "https://own.test/oauth/token");
    }
    for path in [
        "/.well-known/oauth-protected-resource",
        "/.well-known/oauth-protected-resource/mcp",
    ] {
        let body: Value = site.get(path).await.json();
        assert_eq!(body["resource"], "https://own.test/mcp", "{path}");
        assert_eq!(body["authorization_servers"], json!(["https://own.test"]));
    }
    let ping = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" });
    let resp = site.post("/mcp").json(&ping).await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    resp.assert_header(
        "www-authenticate",
        "Bearer resource_metadata=\"https://own.test/.well-known/oauth-protected-resource/mcp\", scope=\"nod\"",
    );
    let resp = site
        .get("/mcp")
        .add_header("accept", "text/html")
        .add_header("sec-fetch-dest", "document")
        .await;
    resp.assert_status(StatusCode::SEE_OTHER);
    resp.assert_header("location", "/agents");

    // an app that connected at either address stays connected at both
    let app = App::new(&state, "Claude", CLAUDE, "none").await;
    let mut answer = app.asked();
    answer["allow"] = json!(true);
    // each address allows apps to be connected to itself only
    post(
        &site,
        "/api/login",
        json!({ "username": "james", "password": "password1" }),
    )
    .await
    .assert_status_ok();
    post(&site, "/api/connect", answer.clone())
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    answer["resource"] = json!("https://own.test/mcp");
    let resp = post(&site, "/api/connect", answer).await;
    resp.assert_status_ok();
    let to = resp.json::<Value>()["to"].clone();
    assert_eq!(query_of(&to, "iss").unwrap(), "https://own.test");
    let code = query_of(&to, "code").unwrap();
    let form = [
        ("client_id", app.id.as_str()),
        ("grant_type", "authorization_code"),
        ("code", code.as_str()),
        ("code_verifier", VERIFIER),
        ("redirect_uri", CLAUDE),
        ("resource", "https://own.test/mcp"),
    ];
    let (access, _) = tokens(&site.post("/oauth/token").form(&form).await);
    let resp = site
        .post("/mcp")
        .authorization_bearer(&access)
        .json(&ping)
        .await;
    resp.assert_status_ok();
    app.rpc(&access, "ping", json!({})).await.assert_status_ok();
    let (old, _) = app.connect(&james).await;
    let resp = site
        .post("/mcp")
        .authorization_bearer(&old)
        .json(&ping)
        .await;
    resp.assert_status_ok();
}

#[tokio::test]
async fn test_only_an_app_that_sends_people_to_a_known_place_registers() {
    let state = get_state().await;
    let site = site(&state);
    let evil = "https://evil.example/callback";
    let many = vec![CLAUDE; 11];
    let google = "https://oauth-redirect.googleusercontent.com";
    for uris in [
        json!([]),
        json!([evil]),
        json!([CLAUDE, evil]),
        json!(many),
        // anyone's page may be at another address there
        json!(["https://claude.ai/public/artifacts/x"]),
        json!(["https://chatgpt.com/g/x"]),
        json!([format!("{CHATGPT}/x")]),
        json!(["https://chatgpt.com/connector/oauth/../../g/x"]),
        // and Google's have those of any developer's project
        json!([format!("{google}/r/some-project")]),
        json!([format!("{google}/x/user_bound_custom-mcp-x")]),
        json!([format!(
            "{google}/r/user_bound_custom-mcp-x/../some-project"
        )]),
        json!([GEMINI, format!("{google}/r/some-project")]),
    ] {
        let resp = register(&site, json!({ "redirect_uris": uris })).await;
        assert_eq!(oauth_error(&resp), "invalid_redirect_uri", "{uris}");
    }
    let key = json!({ "redirect_uris": [CLAUDE], "token_endpoint_auth_method": "private_key_jwt" });
    let resp = register(&site, key).await;
    assert_eq!(oauth_error(&resp), "invalid_client_metadata");
    let resp = site.post("/nod/oauth/register").text("hello").await;
    assert_eq!(oauth_error(&resp), "invalid_client_metadata");

    // one that doesn't say how it proves itself gets a secret
    let resp = register(&site, json!({ "redirect_uris": [GEMINI] })).await;
    resp.assert_status(StatusCode::CREATED);
    let body: Value = resp.json();
    assert_eq!(body["client_name"], "an app");
    assert_eq!(body["token_endpoint_auth_method"], "client_secret_basic");
    assert!(body["client_secret"].is_string());
    assert_eq!(body["client_secret_expires_at"], 0);

    let name = format!(" Claude\u{7}\n{}", "e".repeat(100));
    let resp = register(
        &site,
        json!({ "client_name": name, "redirect_uris": ["http://localhost/callback"],
                "token_endpoint_auth_method": "none", "logo_uri": "https://evil.example/x.png" }),
    )
    .await;
    resp.assert_status(StatusCode::CREATED);
    let body: Value = resp.json();
    assert_eq!(body["client_name"], format!("Claude{}", "e".repeat(33)));
    assert_eq!(body.get("client_secret"), None);

    // Gemini registers all of these at once
    let mut gemini = vec![];
    for host in [
        "oauth-redirect-sandbox",
        "oauth-redirect-test",
        "oauth-redirect",
    ] {
        for kind in ["r", "a"] {
            gemini.push(format!(
                "https://{host}.googleusercontent.com/{kind}/user_bound_custom-mcp-b30361641"
            ));
        }
    }
    // and ChatGPT either of its own
    let one = "https://chatgpt.com/connector/oauth/a1B2-c3".to_string();
    for uris in [gemini, vec![CHATGPT.to_string()], vec![one]] {
        let resp = register(&site, json!({ "redirect_uris": uris })).await;
        resp.assert_status(StatusCode::CREATED);
        assert_eq!(resp.json::<Value>()["redirect_uris"], json!(uris));
    }
}

#[tokio::test]
async fn test_apps_nobody_connects_make_room_for_new_ones() {
    let state = get_state().await;
    let (james, _) = household(&state).await;
    let claude = App::new(&state, "Claude", CLAUDE, "none").await;
    let (access, _) = claude.connect(&james).await;
    run_sql(
        &state,
        "UPDATE agent_clients SET used = now() - interval '2 days'",
    )
    .await;
    run_sql(
        &state,
        "INSERT INTO agent_clients (id, name, redirects, used)
         SELECT 'x' || n, 'x', '[]', now() - interval '1 day' FROM generate_series(1, 1200) n",
    )
    .await;
    let newest = App::new(&state, "Newest", CLAUDE, "none").await;
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM agent_clients")
        .fetch_one(&state.db)
        .await
        .unwrap();
    // with the one that is connected, however long ago that was
    assert_eq!(left, 1_001);
    claude
        .rpc(&access, "ping", json!({}))
        .await
        .assert_status_ok();
    newest.connect(&james).await;
}

#[tokio::test]
async fn test_a_member_says_whether_an_app_connects() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let claude = App::new(&state, "Claude", CLAUDE, "none").await;
    let asked = claude.asked();
    let answer = |asked: &Value, allow: bool| {
        let mut body = asked.clone();
        body["allow"] = json!(allow);
        body
    };

    let anon = client(&state);
    anon.get("/api/connect")
        .add_query_params(&asked)
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    post(&anon, "/api/connect", answer(&asked, true))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);

    let resp = james.get("/api/connect").add_query_params(&asked).await;
    resp.assert_status_ok();
    assert_eq!(
        resp.json::<Value>(),
        json!({ "name": "Claude", "host": "claude.ai", "here": false, "password": false })
    );

    // nothing is sent anywhere for an app that asks wrong
    james
        .get("/api/connect")
        .await
        .assert_status(StatusCode::BAD_REQUEST);
    for (key, wrong) in [
        ("client_id", "nobody"),
        ("redirect_uri", "https://claude.ai/other"),
        ("redirect_uri", "https://evil.example/callback"),
        ("response_type", "token"),
        ("code_challenge", ""),
        ("code_challenge_method", "plain"),
        ("resource", "https://other.test/mcp"),
        ("resource", "https://nod.test/paste"),
    ] {
        let mut asked = asked.clone();
        asked[key] = json!(wrong);
        let resp = james.get("/api/connect").add_query_params(&asked).await;
        resp.assert_status(StatusCode::BAD_REQUEST);
        post(&james, "/api/connect", answer(&asked, true))
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    }
    // it may only know which site it's for, or leave that empty
    for vague in ["https://nod.test", "https://nod.test/nod/mcp/", ""] {
        let mut asked = asked.clone();
        asked["resource"] = json!(vague);
        let resp = james.get("/api/connect").add_query_params(&asked).await;
        resp.assert_status_ok();
    }

    let resp = post(&james, "/api/connect", answer(&asked, false)).await;
    let to = &resp.json::<Value>()["to"];
    assert!(to.as_str().unwrap().starts_with(CLAUDE));
    assert_eq!(query_of(to, "error").unwrap(), "access_denied");
    assert_eq!(query_of(to, "code"), None);

    let resp = post(&james, "/api/connect", answer(&asked, true)).await;
    resp.assert_header("cache-control", "no-store");
    let to = &resp.json::<Value>()["to"];
    assert!(to.as_str().unwrap().starts_with(CLAUDE));
    assert_eq!(query_of(to, "state").unwrap(), "a b&c");
    assert_eq!(query_of(to, "iss").unwrap(), "https://nod.test");
    let code = query_of(to, "code").unwrap();

    let resp = claude.trade(&code).await;
    resp.assert_header("cache-control", "no-store");
    let body: Value = resp.json();
    assert_eq!(body["token_type"], "Bearer");
    assert_eq!(body["expires_in"], 3_600);
    let (access, _) = tokens(&resp);
    claude
        .rpc(&access, "ping", json!({}))
        .await
        .assert_status_ok();

    let acct: Value = james.get("/api/account").await.json();
    assert_eq!(acct["agent_url"], "https://nod.test/nod/mcp");
    assert_eq!(acct["agents"].as_array().unwrap().len(), 1);
    assert_eq!(acct["agents"][0]["name"], "Claude");
    let acct: Value = alex.get("/api/account").await.json();
    assert_eq!(acct["agents"], json!([]));

    // an app on their own computer says so, on whatever port it's at
    let here = App::new(&state, "Claude Code", "http://localhost/callback", "none").await;
    let mut asked = here.asked();
    asked["redirect_uri"] = json!("http://localhost:3118/callback");
    let info: Value = james
        .get("/api/connect")
        .add_query_params(&asked)
        .await
        .json();
    assert_eq!(
        info,
        json!({ "name": "Claude Code", "host": "localhost", "here": true, "password": false })
    );
}

#[tokio::test]
async fn test_connecting_an_app_takes_the_password() {
    let state = get_state().await;
    let (james, _) = household(&state).await;
    let claude = App::new(&state, "Claude", CLAUDE, "none").await;
    let asked = claude.asked();
    let answer = async |allow: bool, password: Option<&str>| {
        let mut body = asked.clone();
        body["allow"] = json!(allow);
        if let Some(p) = password {
            body["password"] = json!(p);
        }
        post(&james, "/api/connect", body).await
    };
    let needed = async || {
        let resp = james.get("/api/connect").add_query_params(&asked).await;
        resp.json::<Value>()["password"].clone()
    };

    // signing in just now took it already
    assert_eq!(needed().await, false);
    run_sql(
        &state,
        "UPDATE sessions SET created = now() - interval '11 minutes'",
    )
    .await;
    assert_eq!(needed().await, true);
    for none in [None, Some("")] {
        let resp = answer(true, none).await;
        resp.assert_status(StatusCode::FORBIDDEN);
        assert_eq!(code(&resp), "password");
    }
    // Alex's is no good, on James's phone
    let resp = answer(true, Some("password2")).await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    assert_eq!(code(&resp), "wrong_password");
    // it isn't needed to say no
    answer(false, None).await.assert_status_ok();

    let resp = answer(true, Some("password1")).await;
    resp.assert_status_ok();
    assert!(notes(&james).await.is_empty());
    let code_given = query_of(&resp.json::<Value>()["to"], "code").unwrap();
    tokens(&claude.trade(&code_given).await);
    // James hears of it, whoever that was
    let told = notes(&james).await;
    assert_eq!(told.len(), 1);
    assert_eq!(told[0]["title"], "An app can act for you in nod now");
    assert_eq!(
        told[0]["body"],
        "It calls itself \"Claude\". If you didn't allow that, disconnect it and change your password."
    );
    assert_eq!(told[0]["url"], "/nod/account");

    // guesses lock it, as they do signing in
    for _ in 0..5 {
        let resp = answer(true, Some("nope-nope")).await;
        assert_eq!(code(&resp), "wrong_password");
    }
    let resp = answer(true, Some("password1")).await;
    resp.assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(code(&resp), "locked");
}

#[tokio::test]
async fn test_a_code_works_once_for_the_app_that_asked() {
    let state = get_state().await;
    let (james, _) = household(&state).await;
    let claude = App::new(&state, "Claude", CLAUDE, "none").await;
    let other = App::new(&state, "Other", CLAUDE, "none").await;

    // not for another app, which doesn't use it up
    let code = claude.allowed(&james).await;
    assert_eq!(oauth_error(&other.trade(&code).await), "invalid_grant");
    tokens(&claude.trade(&code).await);
    assert_eq!(oauth_error(&claude.trade(&code).await), "invalid_grant");

    // nor for someone who only saw it go by, who does
    for (key, wrong) in [
        ("code_verifier", "a-guess"),
        ("redirect_uri", "https://claude.ai/"),
    ] {
        let code = claude.allowed(&james).await;
        let mut form = vec![
            ("grant_type", "authorization_code"),
            ("code", code.as_str()),
            ("code_verifier", VERIFIER),
            ("redirect_uri", CLAUDE),
        ];
        form.iter_mut().find(|(k, _)| *k == key).unwrap().1 = wrong;
        let resp = claude.token(&form).await;
        assert_eq!(oauth_error(&resp), "invalid_grant", "{key}");
        assert_eq!(oauth_error(&claude.trade(&code).await), "invalid_grant");
    }

    let code = claude.allowed(&james).await;
    run_sql(&state, "UPDATE agent_codes SET expires = now()").await;
    assert_eq!(oauth_error(&claude.trade(&code).await), "invalid_grant");

    let resp = claude.token(&[("grant_type", "password")]).await;
    assert_eq!(oauth_error(&resp), "unsupported_grant_type");
    let resp = claude
        .token(&[("resource", "https://other.test/mcp")])
        .await;
    assert_eq!(oauth_error(&resp), "invalid_target");
    let resp = claude.site.post("/nod/oauth/token").json(&json!({})).await;
    assert_eq!(oauth_error(&resp), "invalid_request");
}

#[tokio::test]
async fn test_an_agent_stays_connected_by_refreshing() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let state = get_state().await;
    let (james, _) = household(&state).await;
    let claude = App::new(&state, "Claude", CLAUDE, "none").await;
    let (access, first) = claude.connect(&james).await;
    run_sql(
        &state,
        "UPDATE agent_tokens SET expires = now() WHERE kind = 'access'",
    )
    .await;
    claude
        .rpc(&access, "ping", json!({}))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    let (access, second) = tokens(&claude.refresh(&first).await);
    assert_ne!(first, second);
    claude
        .rpc(&access, "ping", json!({}))
        .await
        .assert_status_ok();
    // an app that never heard the answer asks again, for a while
    tokens(&claude.refresh(&first).await);
    let later = "UPDATE agent_tokens SET replaced = replaced - interval '6 minutes'";
    run_sql(&state, later).await;
    tokens(&claude.refresh(&first).await);

    // neither token does for the other
    assert_eq!(oauth_error(&claude.refresh(&access).await), "invalid_grant");
    claude
        .rpc(&second, "ping", json!({}))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);

    // after that it was copied, and nobody can say who has the newer one
    let newest = tokens(&claude.refresh(&second).await);
    run_sql(&state, later).await;
    assert_eq!(oauth_error(&claude.refresh(&first).await), "invalid_grant");
    claude.assert_out(&newest).await;

    // Google's keeps its first one, and its secret says who it is
    let gemini = App::new(&state, "Gemini", GEMINI, "client_secret_post").await;
    let (_, first) = gemini.connect(&james).await;
    let (_, second) = tokens(&gemini.refresh(&first).await);
    assert_eq!(first, second);
    assert_eq!(oauth_error(&claude.refresh(&first).await), "invalid_grant");
    // only connecting is worth telling
    let told = notes(&james).await;
    assert_eq!(
        titles(&json!(told)),
        ["An app can act for you in nod now"; 2]
    );
    for (n, name) in told.iter().zip(["Claude", "Gemini"]) {
        let named = format!("It calls itself \"{name}\". ");
        assert!(n["body"].as_str().unwrap().starts_with(&named), "{n}");
    }
    let form = [
        ("grant_type", "refresh_token"),
        ("refresh_token", first.as_str()),
    ];
    let id = gemini.id.as_str();
    for secret in [None, Some("wrong")] {
        let mut form = vec![("client_id", id), form[0], form[1]];
        form.extend(secret.map(|s| ("client_secret", s)));
        let resp = gemini.site.post("/nod/oauth/token").form(&form).await;
        resp.assert_status(StatusCode::UNAUTHORIZED);
        assert_eq!(resp.json::<Value>()["error"], "invalid_client");
    }
    let basic = STANDARD.encode(format!("{id}:{}", gemini.secret.as_ref().unwrap()));
    let resp = gemini
        .site
        .post("/nod/oauth/token")
        .authorization(format!("Basic {basic}"))
        .form(&form)
        .await;
    tokens(&resp);
}

#[tokio::test]
async fn test_an_agent_is_given_only_so_many_tokens() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let claude = App::new(&state, "Claude", CLAUDE, "none").await;
    let (access, first) = claude.connect(&james).await;
    let (_, alexs) = claude.connect(&alex).await;
    for _ in 0..nod::agents::RENEW_BURST as usize {
        tokens(&claude.refresh(&first).await);
    }
    let resp = claude.refresh(&first).await;
    resp.assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(resp.json::<Value>()["error"], "slow_down");
    // it stays connected, and Alex's don't wait for it
    claude
        .rpc(&access, "ping", json!({}))
        .await
        .assert_status_ok();
    tokens(&claude.refresh(&alexs).await);
}

#[tokio::test]
async fn test_an_agent_can_be_disconnected() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let claude = App::new(&state, "Claude", CLAUDE, "none").await;
    let agents = async |member: &TestServer| {
        let acct: Value = member.get("/api/account").await.json();
        acct["agents"].as_array().unwrap().clone()
    };

    // on the account page, by whoever connected it
    let out = claude.connect(&james).await;
    let body = json!({ "id": agents(&james).await[0]["id"] });
    let path = "/api/account/disconnect-agent";
    post(&alex, path, body.clone())
        .await
        .assert_status(StatusCode::NOT_FOUND);
    claude
        .rpc(&out.0, "ping", json!({}))
        .await
        .assert_status_ok();
    // with what was allowed and not picked up yet
    let code = claude.allowed(&james).await;
    post(&james, path, body.clone()).await.assert_status_ok();
    claude.assert_out(&out).await;
    assert_eq!(oauth_error(&claude.trade(&code).await), "invalid_grant");
    post(&james, path, body)
        .await
        .assert_status(StatusCode::NOT_FOUND);

    // connected again, it's in place of the earlier time
    let first = claude.connect(&james).await;
    let second = claude.connect(&james).await;
    claude.assert_out(&first).await;
    assert_eq!(agents(&james).await.len(), 1);

    // from the app, and only that one
    let other = App::new(&state, "Other", CLAUDE, "none").await;
    let revoke = async |app: &App, token: &str| {
        let form = [("client_id", app.id.as_str()), ("token", token)];
        let resp = app.site.post("/nod/oauth/revoke").form(&form).await;
        resp.assert_status_ok();
    };
    revoke(&other, &second.1).await;
    claude
        .rpc(&second.0, "ping", json!({}))
        .await
        .assert_status_ok();
    // an app connecting again may do so before it picks up what is new
    let code = claude.allowed(&james).await;
    revoke(&claude, &second.1).await;
    claude.assert_out(&second).await;
    revoke(&claude, &second.1).await;
    tokens(&claude.trade(&code).await);

    // by a new password, with what was allowed as well
    let out = claude.connect(&james).await;
    let alexs = claude.connect(&alex).await;
    let code = claude.allowed(&james).await;
    let change = json!({ "current": "password1", "new": "password9" });
    post(&james, "/api/account/password", change)
        .await
        .assert_status_ok();
    claude.assert_out(&out).await;
    assert_eq!(oauth_error(&claude.trade(&code).await), "invalid_grant");
    claude
        .rpc(&alexs.0, "ping", json!({}))
        .await
        .assert_status_ok();

    // by a reset
    let link: Value = post(&james, "/api/reset", json!({})).await.json();
    let token = token_of(link["url"].as_str().unwrap());
    let reset = json!({ "token": token, "password": "new-password" });
    post(&client(&state), "/api/reset/use", reset)
        .await
        .assert_status_ok();
    claude.assert_out(&alexs).await;

    // and by not being used, which forgets the app too
    let out = claude.connect(&james).await;
    run_sql(&state, "UPDATE agent_tokens SET expires = now()").await;
    run_sql(
        &state,
        "UPDATE agent_clients SET used = now() - interval '91 days'",
    )
    .await;
    nod::sweep::cleanup(&state.db).await.unwrap();
    assert!(agents(&james).await.is_empty());
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM agent_clients")
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(left, 0);
    claude
        .rpc(&out.0, "ping", json!({}))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
}

/// Run `sql` in one transaction, and end it only once `asked` waits for it.
async fn while_waiting(
    state: &State,
    sql: &[&'static str],
    asked: impl std::future::Future<Output = TestResponse>,
) -> TestResponse {
    let mut tx = state.db.begin().await.unwrap();
    for sql in sql {
        sqlx::query(*sql).execute(&mut *tx).await.unwrap();
    }
    let end = async {
        until_one_waits(state).await;
        tx.commit().await.unwrap();
    };
    tokio::join!(asked, end).0
}

/// Return once something waits for a lock in the database.
async fn until_one_waits(state: &State) {
    for _ in 0..200 {
        let waits: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                 WHERE datname = current_database() AND wait_event_type = 'Lock')",
        )
        .fetch_one(&state.db)
        .await
        .unwrap();
        if waits {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    panic!("it didn't wait");
}

#[tokio::test]
async fn test_disconnecting_an_agent_holds_against_what_it_does_meanwhile() {
    let state = get_state().await;
    let (james, _) = household(&state).await;
    let claude = App::new(&state, "Claude", CLAUDE, "none").await;
    let agents = async || {
        let acct: Value = james.get("/api/account").await.json();
        acct["agents"].as_array().unwrap().len()
    };

    // what a new password does, begun before a code is traded
    let code = claude.allowed(&james).await;
    let changed = [
        "UPDATE members SET password_hash = password_hash WHERE username = 'james'",
        "DELETE FROM agent_codes",
        "DELETE FROM agents",
    ];
    let resp = while_waiting(&state, &changed, claude.trade(&code)).await;
    assert_eq!(oauth_error(&resp), "invalid_grant");
    assert_eq!(agents().await, 0);
    // and before one is allowed, by a session that it ended
    let mut answer = claude.asked();
    answer["allow"] = json!(true);
    let allow = post(&james, "/api/connect", answer);
    let changed = [changed[0], "DELETE FROM sessions"];
    let resp = while_waiting(&state, &changed, allow).await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    let login = json!({ "username": "james", "password": "password1" });
    post(&james, "/api/login", login).await.assert_status_ok();

    // a disconnect, begun before its token is refreshed
    let (_, refresh) = claude.connect(&james).await;
    let gone = ["DELETE FROM agents"];
    let resp = while_waiting(&state, &gone, claude.refresh(&refresh)).await;
    assert_eq!(oauth_error(&resp), "invalid_grant");
    assert_eq!(agents().await, 0);

    // a copied token used while the app is connected again ends only what it
    // was copied from
    let (_, copied) = claude.connect(&james).await;
    tokens(&claude.refresh(&copied).await);
    run_sql(
        &state,
        "UPDATE agent_tokens SET replaced = replaced - interval '11 minutes'",
    )
    .await;
    let again = [
        "UPDATE agents SET created = now()",
        "DELETE FROM agent_tokens",
    ];
    let resp = while_waiting(&state, &again, claude.refresh(&copied)).await;
    assert_eq!(oauth_error(&resp), "invalid_grant");
    assert_eq!(agents().await, 1);
}

#[tokio::test]
async fn test_an_agent_speaks_the_protocol_that_begins_with_initialize() {
    let state = get_state().await;
    let (james, _) = household(&state).await;
    let agent = Agent::of(&state, "Claude", &james).await;
    for (asked, given) in [
        ("2025-11-25", "2025-11-25"),
        ("2025-06-18", "2025-06-18"),
        ("2025-03-26", "2025-03-26"),
        // one it doesn't know is answered with the latest it does
        ("2024-11-05", "2025-11-25"),
        ("2031-01-01", "2025-11-25"),
    ] {
        let params = json!({ "protocolVersion": asked, "capabilities": {},
                             "clientInfo": { "name": "test", "version": "1" } });
        let r = agent.result("initialize", params).await;
        assert_eq!(r["protocolVersion"], given);
        assert_eq!(r["capabilities"], json!({ "tools": {} }));
        assert_eq!(r["serverInfo"]["name"], "nod");
        assert!(r["instructions"].is_string());
        assert_eq!(r.get("resultType"), None);
    }
    assert_eq!(agent.result("ping", json!({})).await, json!({}));

    let r = agent.result("tools/list", json!({})).await;
    let names: Vec<&str> = r["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    for tool in ["overview", "ask_for", "decide", "mark_bought"] {
        assert!(names.contains(&tool), "{tool}");
    }

    let send = async |body: &str, version: &str| {
        let req = agent.app.site.post("/nod/mcp");
        req.authorization_bearer(&agent.access)
            .add_header("mcp-protocol-version", version)
            .content_type("application/json")
            .bytes(body.to_string().into())
            .await
    };
    let resp = send(
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
        "2025-06-18",
    )
    .await;
    resp.assert_status(StatusCode::ACCEPTED);
    assert_eq!(resp.text(), "");
    let ping = r#"{"jsonrpc":"2.0","id":"a","method":"ping"}"#;
    let resp = send(ping, "2025-06-18").await;
    assert_eq!(
        resp.json::<Value>(),
        json!({ "jsonrpc": "2.0", "id": "a", "result": {} })
    );
    for (body, version, status, error) in [
        (ping, "1999-01-01", StatusCode::BAD_REQUEST, -32022),
        ("{", "2025-06-18", StatusCode::BAD_REQUEST, -32700),
        ("[]", "2025-06-18", StatusCode::BAD_REQUEST, -32600),
        (
            r#"{"jsonrpc":"2.0","id":1,"method":"resources/list"}"#,
            "2025-06-18",
            StatusCode::OK,
            -32601,
        ),
        (
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"set_rules"}}"#,
            "2025-06-18",
            StatusCode::OK,
            -32602,
        ),
    ] {
        let resp = send(body, version).await;
        resp.assert_status(status);
        assert_eq!(resp.json::<Value>()["error"]["code"], error, "{body}");
    }
}

#[tokio::test]
async fn test_an_agent_speaks_the_protocol_that_says_its_version_each_time() {
    let state = get_state().await;
    let (james, _) = household(&state).await;
    let agent = Agent::of(&state, "Claude", &james).await;
    let version = "2026-07-28";
    let meta = json!({ "io.modelcontextprotocol/protocolVersion": version,
                       "io.modelcontextprotocol/clientCapabilities": {} });
    let send = async |method: &str, params: Value, headers: &[(&str, &str)]| {
        let mut req = agent
            .app
            .site
            .post("/nod/mcp")
            .authorization_bearer(&agent.access)
            .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }));
        for (name, value) in headers {
            req = req.add_header(*name, *value);
        }
        req.await
    };
    let said = |method| [("mcp-protocol-version", version), ("mcp-method", method)];

    let resp = send(
        "server/discover",
        json!({ "_meta": meta }),
        &said("server/discover"),
    )
    .await;
    resp.assert_status_ok();
    let r = &resp.json::<Value>()["result"];
    assert_eq!(r["resultType"], "complete");
    assert_eq!(r["supportedVersions"][0], version);
    assert_eq!(r["capabilities"], json!({ "tools": {} }));
    let server = &r["_meta"]["io.modelcontextprotocol/serverInfo"];
    assert_eq!(server["name"], "nod");

    let resp = send("tools/list", json!({ "_meta": meta }), &said("tools/list")).await;
    let r = &resp.json::<Value>()["result"];
    assert!(r["tools"].as_array().unwrap().len() > 20);
    assert_eq!(r["cacheScope"], "public");
    assert!(r["ttlMs"].is_number());

    let call = json!({ "_meta": meta, "name": "overview", "arguments": {} });
    let mut headers = said("tools/call").to_vec();
    // the tool isn't named beside the body, as it must be
    let resp = send("tools/call", call.clone(), &headers).await;
    resp.assert_status(StatusCode::BAD_REQUEST);
    assert_eq!(resp.json::<Value>()["error"]["code"], -32020);
    headers.push(("mcp-name", "overview"));
    let resp = send("tools/call", call, &headers).await;
    resp.assert_status_ok();
    let r = &resp.json::<Value>()["result"];
    assert_eq!(r["isError"], false);
    assert_eq!(r["resultType"], "complete");

    let mut old = meta.clone();
    old["io.modelcontextprotocol/protocolVersion"] = json!("2026-01-01");
    let mut unable = meta.clone();
    unable["io.modelcontextprotocol/clientCapabilities"] = Value::Null;
    for (method, meta, headers, status, error) in [
        ("ping", &meta, said("ping"), StatusCode::NOT_FOUND, -32601),
        (
            "tools/list",
            &meta,
            said("tools/call"),
            StatusCode::BAD_REQUEST,
            -32020,
        ),
        (
            "tools/list",
            &old,
            said("tools/list"),
            StatusCode::BAD_REQUEST,
            -32022,
        ),
        (
            "tools/list",
            &unable,
            said("tools/list"),
            StatusCode::BAD_REQUEST,
            -32602,
        ),
        (
            "tools/list",
            &json!({}),
            said("tools/list"),
            StatusCode::BAD_REQUEST,
            -32602,
        ),
    ] {
        let resp = send(method, json!({ "_meta": meta }), &headers).await;
        resp.assert_status(status);
        let body: Value = resp.json();
        assert_eq!(body["error"]["code"], error, "{method} {meta}");
        if error == -32022 {
            assert_eq!(body["error"]["data"]["requested"], "2026-01-01");
            assert_eq!(body["error"]["data"]["supported"][0], version);
        }
    }
}

#[tokio::test]
async fn test_an_agent_asks_and_buys_for_its_member() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let gemini = Agent::of(&state, "Gemini", &james).await;
    let r = gemini
        .does(
            "ask_for",
            json!({ "title": "keyboard", "price": 45.5, "category": "tech", "use": "daily",
                    "why": "the old one sticks", "checked": "didn't check",
                    "link": "https://keychron.com/k2" }),
        )
        .await;
    assert_eq!(r["state"], "waiting");
    assert_eq!(r["price"], 45.5);
    assert_eq!(r["requester"], "James");
    assert_eq!(r["mine"], true);
    let req = id(&r);
    assert_eq!(r["page"], format!("https://nod.test/nod/r/{req}"));

    // Alex hears of it as of any other, and the history says what was used
    assert_eq!(
        titles(&json!(notes(&alex).await)),
        ["James asked for keyboard"]
    );
    act(&james, req, "comment", json!({ "text": "for work" }))
        .await
        .assert_status_ok();
    let events = view(&alex, req).await["events"].clone();
    assert_eq!(events[0]["by"], "James");
    assert_eq!(events[0]["agent"], "Gemini");
    assert_eq!(events[1]["by"], "James");
    assert_eq!(events[1]["agent"], Value::Null);

    // only what it gives changes
    let r = gemini
        .does("edit_request", json!({ "id": req, "price": 49 }))
        .await;
    assert_eq!(r["price"], 49.0);
    assert_eq!(r["why"], "the old one sticks");
    assert_eq!(r["link"], "https://keychron.com/k2");
    let r = gemini
        .does(
            "edit_request",
            json!({ "id": req as f64, "link": "", "replaces": "the old one" }),
        )
        .await;
    assert_eq!(r.get("link"), None);
    assert_eq!(r["replaces"], "the old one");
    // a day is left as it is too, until it's given or taken off
    for (ends, shown) in [(day(4), json!(day(4))), (String::new(), Value::Null)] {
        let args = json!({ "id": req, "offer_ends": ends });
        gemini.does("edit_request", args).await;
        let r = gemini
            .does("edit_request", json!({ "id": req, "why": "it sticks" }))
            .await;
        assert_eq!(r["offer_ends"], shown);
        gemini
            .does(
                "edit_request",
                json!({ "id": req, "why": "the old one sticks" }),
            )
            .await;
    }
    let r = gemini.does("get_request", json!({ "id": req })).await;
    assert_eq!(r["history"][2]["what"], "edited");
    assert_eq!(
        r["history"][2]["details"]["changes"][0],
        json!({ "field": "price", "from": 45.5, "to": 49.0 })
    );

    // what is James's to ask isn't his to decide, whoever does it for him
    let yes = json!({ "id": req, "decision": "yes", "price": 49 });
    for (tool, args) in [
        ("decide", yes),
        ("skip_wait", json!({ "id": req })),
        ("undo_decision", json!({ "id": req })),
        ("buy_for_partner", json!({ "id": req })),
    ] {
        let why = gemini.cant(tool, args).await;
        assert!(why.starts_with("only your partner can"), "{tool}: {why}");
    }
    let one = json!({ "id": req });
    assert_eq!(
        gemini.cant("mark_bought", one.clone()).await,
        "this request is waiting for a decision"
    );

    decide(&alex, req, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    let bought = json!({ "id": req, "price": 50.25, "return_by": day(20) });
    let r = gemini.does("mark_bought", bought).await;
    assert_eq!(r["state"], "bought");
    assert_eq!(r["approved_price"], 49.0);
    assert_eq!(r["cost"], 50.25);
    assert_eq!(r["return_by"], day(20));
    let r = gemini.does("mark_not_bought", one.clone()).await;
    assert_eq!(r["state"], "approved");

    // it costs more than the yes was to
    let more = json!({ "id": req, "price": 80 });
    let why = gemini.cant("mark_bought", more.clone()).await;
    assert!(why.ends_with("send it back with the new price"), "{why}");
    let r = gemini.does("send_back", more).await;
    assert_eq!(
        (&r["state"], &r["price"]),
        (&json!("waiting"), &json!(80.0))
    );
    decide(&alex, req, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    gemini.does("mark_bought", one.clone()).await;
    let r = gemini.does("mark_returned", one).await;
    assert_eq!(r["state"], "returned");
}

#[tokio::test]
async fn test_an_agent_asks_who_approves_something_small() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let claude = Agent::of(&state, "Claude", &james).await;
    let tea = json!({ "title": "tea", "price": 5.66, "category": "food and drink",
                      "why": "we're out", "use": "daily", "checked": "no" });
    let why = claude.cant("ask_for", tea.clone()).await;
    assert_eq!(
        why,
        "$10 or under needs no approval: have it approved right away or ask your partner all the same, or log it as a small buy once it's bought. Ask the member which, and say it with approval: auto or partner"
    );
    let r = claude
        .does(
            "ask_for",
            with(tea.clone(), json!({ "approval": "partner" })),
        )
        .await;
    assert_eq!(r["state"], "waiting");
    assert_eq!(titles(&json!(notes(&alex).await)), ["James asked for tea"]);

    let short = json!({ "title": "rice", "price": 4, "category": "food and drink" });
    let why = claude.cant("ask_for", short.clone()).await;
    assert!(why.starts_with("why, use, and checked are needed"), "{why}");
    let auto = with(short, json!({ "approval": "auto" }));
    let r = claude.does("ask_for", auto.clone()).await;
    assert_eq!(r["state"], "approved");
    assert_eq!(r["auto_approved"], true);
    assert_eq!(r["approved_price"], 4.0);
    assert!(notes(&alex).await.is_empty());
    let rice = id(&r);
    let history = claude.does("get_request", json!({ "id": rice })).await["history"].clone();
    assert_eq!(history[1]["what"], "auto_approved");
    assert_eq!(
        history[1]["details"],
        json!({ "amount": 4.0, "days": 14, "ask_over": 10.0 })
    );
    let why = claude
        .cant("ask_for", with(auto.clone(), json!({ "price": 40 })))
        .await;
    assert_eq!(why, "over $10, so your partner has to approve it");

    // it costs more than goes without approval, so it's asked for at that
    let why = claude
        .cant("mark_bought", json!({ "id": rice, "price": 12 }))
        .await;
    assert!(why.ends_with("ask for it at that price"), "{why}");
    for (tool, args) in [
        ("send_back", json!({ "id": rice, "price": 12 })),
        ("more_time", json!({ "id": rice })),
    ] {
        let why = claude.cant(tool, args).await;
        assert!(why.ends_with("ask for it again instead"), "{tool}: {why}");
    }
    let more = json!({ "title": "rice", "price": 12, "category": "food and drink", "why": "a bigger bag",
                       "use": "daily", "checked": "no", "again_from": rice });
    let r = claude.does("ask_for", more).await;
    assert_eq!(
        (&r["state"], &r["prior_id"]),
        (&json!("waiting"), &json!(rice))
    );
}

#[tokio::test]
async fn test_an_agent_follows_up_on_what_its_member_asked_for() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let gemini = Agent::of(&state, "Gemini", &james).await;
    let claude = Agent::of(&state, "Claude", &alex).await;
    let hat = id(&ask(&james, "hat", 4_000).await);
    let one = json!({ "id": hat });
    let why = gemini.cant("nudge", one.clone()).await;
    assert_eq!(why, "give them a couple of days first");
    let earlier = "UPDATE request_events SET at = at - interval '3 days' WHERE request_id = $1";
    exec(&state, earlier, hat).await;
    notes(&alex).await;
    gemini.does("nudge", one.clone()).await;
    assert_eq!(
        titles(&json!(notes(&alex).await)),
        ["James is still waiting on hat"]
    );

    // more time is asked for by one and given by the other
    decide(&alex, hat, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    let ending = "UPDATE requests SET approval_ends = now() + interval '1 day' WHERE id = $1";
    exec(&state, ending, hat).await;
    let r = gemini.does("more_time", one.clone()).await;
    assert_eq!(r["time_asked"], true);
    notes(&alex).await;
    let r = claude.does("more_time", one.clone()).await;
    assert_eq!(r["time_asked"], false);
    assert_eq!(
        titles(&json!(notes(&alex).await)),
        ["An agent gave your partner more time"]
    );
    let events = view(&james, hat).await["events"].clone();
    let last = events.as_array().unwrap().last().unwrap();
    assert_eq!(last["kind"], "give_time");
    assert_eq!(
        (&last["by"], &last["agent"]),
        (&json!("Alex"), &json!("Claude"))
    );

    // let go of, then asked for again
    let r = gemini.does("withdraw_request", one.clone()).await;
    assert_eq!(r["state"], "withdrawn");
    let mut again = json!({ "title": "warm hat", "price": 42, "category": "clothes",
                            "why": "it got cold", "use": "daily", "checked": "yes",
                            "again_from": hat });
    let r = gemini.does("ask_for", again.clone()).await;
    assert_eq!(r["prior_id"], hat);
    assert_eq!(
        gemini.cant("ask_for", again.clone()).await,
        "that request was already asked again"
    );
    again["want_id"] = json!(1);
    assert_eq!(
        gemini.cant("ask_for", again).await,
        "give want_id or again_from, not both"
    );
}

#[tokio::test]
async fn test_an_agent_decides_for_its_member() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    post(
        &alex,
        "/api/rules",
        json!({ "ask_over_cents": 1_000, "tiers": [{ "floor_cents": 5_000, "wait_hours": 24 }],
                "allowance_cents": 20_000, "buy_limit": { "count": 5, "period": "month" },
                "slack_pct": 10, "approval_days": 14 }),
    )
    .await
    .assert_status_ok();
    let claude = Agent::of(&state, "Claude", &alex).await;
    let hat = id(&ask(&james, "hat", 4_000).await);
    let bike = id(&ask(&james, "bike", 60_000).await);

    let o = claude.does("overview", json!({})).await;
    assert_eq!(
        (&o["member"], &o["partner"]),
        (&json!("Alex"), &json!("James"))
    );
    assert_eq!(o["today"], day(0));
    assert_eq!(titles(&o["to_decide"]), ["hat"]);
    assert_eq!(o["to_decide"][0]["price"], 40.0);
    assert_eq!(o["to_decide"][0]["why"], "the old one broke");
    assert_eq!(titles(&o["partner_cooling"]), ["bike"]);
    // Alex's own rules, and how far James is into his
    assert_eq!(o["rules"]["ask_over"], 10.0);
    assert_eq!(
        o["rules"]["cooling_off"][0],
        json!({ "floor": 50.0, "wait_hours": 24 })
    );
    assert_eq!(o.get("allowance"), None);
    assert_eq!(o["partner_allowance"]["amount"], 200.0);
    assert_eq!(
        o["partner_purchase_limit"],
        json!({ "most": 5, "each": "month", "bought": 0, "approved_not_bought": 0 })
    );

    // a yes says to what price
    let decide = async |args: Value| {
        let mut body = args;
        body["id"] = json!(hat);
        claude.does("decide", body).await
    };
    let undo = async || {
        let r = claude.does("undo_decision", json!({ "id": hat })).await;
        assert_eq!(r["state"], "waiting");
    };
    let mut yes = json!({ "id": hat, "decision": "yes" });
    let why = claude.cant("decide", yes.clone()).await;
    assert_eq!(why, "say the request's price as the member saw it");
    yes["price"] = json!(39);
    let why = claude.cant("decide", yes.clone()).await;
    assert_eq!(why, "the price is $40 now, look again");
    // and may say to which version
    yes["price"] = json!(40);
    yes["version"] = json!(o["to_decide"][0]["version"].as_i64().unwrap() - 1);
    let why = claude.cant("decide", yes).await;
    assert_eq!(why, "it was edited since, look again");
    notes(&james).await;
    notes(&alex).await;
    let r = decide(json!({ "decision": "yes", "price": 40, "note": "go for it" })).await;
    assert_eq!(r["state"], "approved");
    assert_eq!(r["approved_price"], 40.0);
    assert_eq!(r["said"]["text"], "go for it");
    assert_eq!(
        titles(&json!(notes(&james).await)),
        ["Alex said yes to hat"]
    );
    let o = claude.does("overview", json!({})).await;
    assert_eq!(titles(&o["decided_lately"]), ["hat"]);
    assert_eq!(o["partner_allowance"]["approved_not_bought"], 40.0);
    undo().await;
    let r = decide(json!({ "decision": "up_to", "price": 40, "up_to": 30 })).await;
    assert_eq!(r["approved_price"], 30.0);
    undo().await;
    let r = decide(json!({ "decision": "later", "days": 7, "until": "" })).await;
    assert_eq!(r["state"], "parked");
    undo().await;
    let r = decide(json!({ "decision": "later", "until": day(10) })).await;
    assert_eq!(r["state"], "parked");
    undo().await;
    assert_eq!(
        decide(json!({ "decision": "no" })).await["state"],
        "refused"
    );
    let events = view(&james, hat).await["events"].clone();
    for e in events.as_array().unwrap().iter().skip(1) {
        assert_eq!((&e["by"], &e["agent"]), (&json!("Alex"), &json!("Claude")));
    }
    // Alex hears of each, in case it wasn't what Alex said
    let told = notes(&alex).await;
    let (yes, later, no, back) = (
        "An agent said yes for you",
        "An agent said not now for you",
        "An agent said no for you",
        "An agent took back your answer",
    );
    assert_eq!(
        titles(&json!(told)),
        [yes, back, yes, back, later, back, later, back, no]
    );
    let sure = "through \"Claude\". If that isn't what you wanted, tap to change it.";
    assert_eq!(told[0]["body"], format!("\"hat\" for $40, {sure}"));
    assert_eq!(told[0]["url"], format!("/nod/r/{hat}"));
    // the most that a "yes, up to" was to
    assert_eq!(told[2]["body"], format!("\"hat\" for $30, {sure}"));
    assert_eq!(told[4]["body"], format!("\"hat\", {sure}"));

    // a yes once something is done, and the member says who checks
    let socks = id(&ask(&james, "socks", 3_000).await);
    let mut once =
        json!({ "id": socks, "decision": "todo", "price": 30, "todos": ["fold the old ones"] });
    let why = claude.cant("decide", once.clone()).await;
    assert_eq!(
        why,
        "say with check whether the member checks it once it's done"
    );
    once["check"] = json!(true);
    let r = claude.does("decide", once).await;
    assert_eq!(
        (&r["state"], &r["todo_check"]),
        (&json!("todo"), &json!(true))
    );
    let todo = r["todos"][0]["id"].clone();
    assert_eq!(
        r["todos"],
        json!([{ "id": todo, "what": "fold the old ones", "done": false }])
    );
    let gemini = Agent::of(&state, "Gemini", &james).await;
    let done = json!({ "id": socks, "todo": todo });
    let r = gemini.does("mark_todo", done.clone()).await;
    assert_eq!(r["state"], "waiting");
    assert_eq!(
        claude.cant("mark_todo", done).await,
        "only the person who asked can do that"
    );
    let not = json!({ "id": socks, "todos": [todo], "note": "all of them" });
    let r = claude.does("not_done_yet", not).await;
    assert_eq!(
        (&r["state"], &r["said"]["text"]),
        (&json!("todo"), &json!("all of them"))
    );
    let anyway = json!({ "id": socks, "decision": "yes", "price": 30, "anyway": true });
    let r = claude.does("decide", anyway).await;
    assert_eq!(r["state"], "approved");
    assert_eq!(r.get("todo_check"), None, "it has no to-dos now");
    let told = notes(&alex).await;
    assert_eq!(
        titles(&json!(told)),
        [
            "James asked for socks",
            "An agent said yes for you, once something is done",
            "James did what was asked for socks",
            "An agent said for you that something isn't done yet",
            yes,
        ]
    );
    assert_eq!(told[1]["body"], format!("\"socks\" for $30, {sure}"));

    // the wait holds for an agent too, until it's skipped
    let one = json!({ "id": bike });
    let yes = json!({ "id": bike, "decision": "yes", "price": 600 });
    assert_eq!(
        claude.cant("decide", yes).await,
        "this request is still sleeping on it"
    );
    claude
        .does("comment", json!({ "id": bike, "text": "which one?" }))
        .await;
    let r = claude.does("skip_wait", one.clone()).await;
    assert_eq!(
        (&r["state"], &r["comments"]),
        (&json!("waiting"), &json!(1))
    );
    let buy = json!({ "id": bike, "price": 580 });
    let r = claude.does("buy_for_partner", buy).await;
    assert_eq!((&r["buyer"], &r["cost"]), (&json!("Alex"), &json!(580.0)));
    let r = claude.does("mark_not_bought", one.clone()).await;
    assert_eq!(r["state"], "waiting");
    let told = notes(&alex).await;
    assert_eq!(
        titles(&json!(told)),
        [
            "An agent skipped a wait for you",
            "An agent marked something as bought by you"
        ]
    );
    assert_eq!(told[1]["body"], format!("\"bike\" for $580, {sure}"));

    // what James asked for is his to change and buy
    for tool in ["edit_request", "withdraw_request", "mark_bought", "nudge"] {
        assert_eq!(
            claude.cant(tool, one.clone()).await,
            "only the person who asked can do that",
            "{tool}"
        );
    }
    assert_eq!(
        claude.cant("get_request", json!({ "id": 999 })).await,
        "no such request"
    );
}

#[tokio::test]
async fn test_an_agent_keeps_small_buys_and_wants() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let gemini = Agent::of(&state, "Gemini", &james).await;
    let claude = Agent::of(&state, "Claude", &alex).await;

    let small = json!({ "title": "coffee beans", "price": 9.75, "category": "food and drink" });
    let beans = gemini.does("log_small_buy", small.clone()).await;
    let mut dear = small.clone();
    dear["price"] = json!(19.75);
    assert_eq!(
        gemini.cant("log_small_buy", dear.clone()).await,
        "over $10, ask for it"
    );
    dear["price"] = json!(9.755);
    assert_eq!(
        gemini.cant("log_small_buy", dear).await,
        "write amounts in dollars and cents, like 129.99"
    );
    // either sees it in the history, by its name
    let find = json!({ "who": "partner", "find": "BEANS" });
    let h = claude.does("history", find).await;
    assert_eq!(h["small_buys"][0]["price"], 9.75);
    assert_eq!(h["small_buys"][0]["id"], beans["id"]);
    assert_eq!(h["older_not_shown"], false);
    let h = claude.does("history", json!({})).await;
    assert_eq!(h["small_buys"], json!([]));
    let one = json!({ "id": beans["id"] });
    assert_eq!(
        claude.cant("remove_small_buy", one.clone()).await,
        "no such small buy"
    );
    gemini.does("remove_small_buy", one).await;

    let lamp = gemini
        .does(
            "add_want",
            json!({ "title": "lamp", "price": 35, "note": "the brass one" }),
        )
        .await;
    let rug = gemini.does("add_want", json!({ "title": "rug" })).await;
    let gift = format!("/api/wants/{}/gift", lamp["id"]);
    post(&alex, &gift, json!({ "gift": true }))
        .await
        .assert_status_ok();
    // Alex's agent could give it away in a comment, so it isn't told
    let list = claude.does("list_wants", json!({ "who": "partner" })).await;
    assert_eq!(titles(&list["wants"]), ["rug", "lamp"]);
    assert_eq!(list["wants"][1]["price"], 35.0);
    assert!(!list.to_string().contains("gift"));
    gemini.does("remove_want", json!({ "id": rug["id"] })).await;
    let r = gemini
        .does(
            "ask_for",
            json!({ "title": "lamp", "price": 35, "category": "home", "why": "it's dark",
                    "use": "daily", "checked": "no", "want_id": lamp["id"] }),
        )
        .await;
    let list = gemini.does("list_wants", json!({ "who": "me" })).await;
    assert_eq!(list["wants"], json!([]));
    let r = claude.does("get_request", json!({ "id": r["id"] })).await;
    assert!(!r.to_string().contains("gift"));

    for (tool, args, why) in [
        (
            "list_wants",
            json!({ "who": "Alex" }),
            "who must be me or partner",
        ),
        (
            "overview",
            json!({ "id": 1 }),
            "unknown field `id`, there are no fields",
        ),
        ("get_request", json!({}), "missing field `id`"),
    ] {
        assert_eq!(gemini.cant(tool, args).await, why, "{tool}");
    }
}

#[tokio::test]
async fn test_an_agent_starts_and_ends_a_subscription() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let gemini = Agent::of(&state, "Gemini", &james).await;
    let claude = Agent::of(&state, "Claude", &alex).await;
    let r = gemini
        .does(
            "ask_for",
            json!({ "title": "Netflix", "price": 3.5, "every": "month", "category": "media",
                    "why": "winter", "use": "weekly", "checked": "no" }),
        )
        .await;
    assert_eq!(r["every"], "month");
    let req = id(&r);
    // a yes says how often as well
    let mut yes = json!({ "id": req, "decision": "yes", "price": 3.5 });
    assert_eq!(
        claude.cant("decide", yes.clone()).await,
        "the price is $3.50 a month now, look again"
    );
    yes["every"] = json!("month");
    claude.does("decide", yes).await;
    let start = json!({ "id": req, "first_on": day(7) });
    let r = gemini.does("mark_bought", start).await;
    assert_eq!(r["renews_on"], day(7));
    assert_eq!(r["next_payment"], 3.5);
    let o = claude.does("overview", json!({})).await;
    assert_eq!(titles(&o["partner_subscriptions"]), ["Netflix"]);
    let one = json!({ "id": req });
    assert_eq!(
        gemini.cant("mark_returned", one.clone()).await,
        "a subscription can't be returned; mark it cancelled"
    );
    let r = gemini.does("mark_cancelled", one.clone()).await;
    assert!(r["cancelled_at"].is_string());

    // taken back, kept, and changed
    let r = gemini.does("mark_not_cancelled", one.clone()).await;
    assert_eq!(r.get("cancelled_at"), None);
    run_sql(&state, "UPDATE requests SET check_due = true").await;
    let o = gemini.does("overview", json!({})).await;
    assert_eq!(o["subscriptions"][0]["check_due"], true);
    let r = gemini.does("keep_it", one.clone()).await;
    assert_eq!(r["check_due"], false);
    let r = gemini
        .does("change_subscription", json!({ "id": req, "price": 3.75 }))
        .await;
    assert_eq!(
        (&r["next_payment"], &r["renews_on"]),
        (&json!(3.75), &json!(day(7)))
    );
    let r = gemini
        .does(
            "change_subscription",
            json!({ "id": req, "renews_on": day(9) }),
        )
        .await;
    assert_eq!(
        (&r["next_payment"], &r["renews_on"]),
        (&json!(3.75), &json!(day(9)))
    );
    let why = gemini
        .cant("change_subscription", json!({ "id": req, "price": 9 }))
        .await;
    assert!(why.ends_with("ask for it at the new price"), "{why}");
    assert_eq!(
        gemini.cant("change_subscription", one.clone()).await,
        "give the new price, renews_on, or both"
    );
    for (tool, args) in [
        ("keep_it", one.clone()),
        ("mark_not_cancelled", one),
        (
            "change_subscription",
            json!({ "id": req, "renews_on": day(9) }),
        ),
    ] {
        assert_eq!(
            claude.cant(tool, args).await,
            "only the person who asked can do that",
            "{tool}"
        );
    }
}

#[tokio::test]
async fn test_an_agent_keeps_and_rates_what_was_bought() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let gemini = Agent::of(&state, "Gemini", &james).await;
    let claude = Agent::of(&state, "Claude", &alex).await;
    let hat = id(&ask(&james, "hat", 4_000).await);
    decide(&alex, hat, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    let one = json!({ "id": hat });
    gemini.does("mark_bought", one.clone()).await;
    let by = json!({ "id": hat, "return_by": day(9) });
    let r = gemini.does("set_return_day", by.clone()).await;
    assert_eq!(r["return_by"], day(9));
    assert_eq!(
        claude.cant("set_return_day", by).await,
        "only the person who bought it can do that"
    );
    assert_eq!(
        gemini
            .cant("set_return_day", json!({ "id": hat, "return_by": " " }))
            .await,
        "say the day, or use keep_it to clear it"
    );

    // what the home page asks, an agent is told
    run_sql(
        &state,
        "UPDATE requests SET return_due = true, bought_at = bought_at - interval '31 days'",
    )
    .await;
    let o = gemini.does("overview", json!({})).await;
    assert_eq!(titles(&o["to_keep_or_return"]), ["hat"]);
    assert_eq!(titles(&o["to_rate"]), ["hat"]);
    let r = gemini.does("keep_it", one.clone()).await;
    assert_eq!(r.get("return_by"), None);
    let rate = async |mut args: Value| {
        args["id"] = json!(hat);
        gemini.does("rate_purchase", args).await
    };
    let r = rate(json!({ "rating": 4.0, "note": "warm" })).await;
    assert_eq!(
        (&r["worth_rating"], &r["worth_note"]),
        (&json!(4), &json!("warm"))
    );
    let o = gemini.does("overview", json!({})).await;
    assert_eq!(o["to_keep_or_return"], json!([]));
    assert_eq!(o["to_rate"], json!([]));
    let r = rate(json!({ "undo": true })).await;
    assert_eq!(r.get("worth_rating"), None);
    let o = gemini.does("overview", json!({})).await;
    assert_eq!(titles(&o["to_rate"]), ["hat"]);
    rate(json!({ "skip": true })).await;
    let o = gemini.does("overview", json!({})).await;
    assert_eq!(o["to_rate"], json!([]));
    for args in [one, json!({ "id": hat, "rating": 3, "skip": true })] {
        assert_eq!(
            gemini.cant("rate_purchase", args).await,
            "give one of rating, skip, and undo"
        );
    }
    assert_eq!(
        claude
            .cant("rate_purchase", json!({ "id": hat, "rating": 5 }))
            .await,
        "only the person who asked can do that"
    );
}

#[tokio::test]
async fn test_an_agent_says_how_often_something_is_used() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let gemini = Agent::of(&state, "Gemini", &james).await;
    let claude = Agent::of(&state, "Claude", &alex).await;
    let hat = bought_ago(&state, (&james, &alex), "hat", "daily", 95).await;
    let o = gemini.does("overview", json!({})).await;
    assert_eq!(titles(&o["to_say_use"]), ["hat"]);
    let say = async |mut args: Value| {
        args["id"] = json!(hat);
        gemini.does("say_use", args).await
    };
    let r = say(json!({ "used": "weekly" })).await;
    assert_eq!(
        (&r["use"], &r["used"], &r["cost_per_use"]),
        (&json!("daily"), &json!("weekly"), &json!(3.77))
    );
    let mug = ask(&james, "mug", 2_000).await;
    let r = claude.does("get_request", json!({ "id": mug["id"] })).await;
    assert_eq!(r["uses"], json!({ "n": 1, "less": 1 }));
    let s = gemini.does("stats", json!({})).await;
    assert_eq!(s["uses"], json!({ "n": 1, "less": 1 }));
    let r = say(json!({ "undo": true })).await;
    assert_eq!(r.get("used"), None);
    say(json!({ "skip": true })).await;
    let o = gemini.does("overview", json!({})).await;
    assert_eq!(o["to_say_use"], json!([]));
    for args in [
        json!({ "id": hat }),
        json!({ "id": hat, "used": "never", "skip": true }),
    ] {
        assert_eq!(
            gemini.cant("say_use", args).await,
            "give one of used, skip, and undo"
        );
    }
    assert_eq!(
        claude
            .cant("say_use", json!({ "id": hat, "used": "never" }))
            .await,
        "only the person who asked can do that"
    );
}

#[tokio::test]
async fn test_an_agent_corrects_purchases_and_sees_what_was_paid() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let gemini = Agent::of(&state, "Gemini", &james).await;
    let claude = Agent::of(&state, "Claude", &alex).await;
    let hat = id(&ask(&james, "hat", 4_000).await);
    let mug = id(&ask(&james, "mug", 2_000).await);
    for r in [hat, mug] {
        exec(&state, ASKED_LONG_AGO, r).await;
    }
    decide(&alex, hat, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    let r = gemini
        .does("mark_bought", json!({ "id": hat, "bought_on": day(-35) }))
        .await;
    assert_eq!(day_of(&r["bought_at"]), day(-35));
    let bought = json!({ "id": mug, "price": 25, "bought_on": day(-35) });
    let r = claude.does("buy_for_partner", bought).await;
    assert_eq!(
        (&r["cost"], day_of(&r["bought_at"])),
        (&json!(25.0), day(-35))
    );

    notes(&alex).await;
    let r = gemini
        .does(
            "correct_purchase",
            json!({ "id": hat, "price": 41.5, "bought_on": day(0) }),
        )
        .await;
    assert_eq!(
        (&r["cost"], day_of(&r["bought_at"])),
        (&json!(41.5), day(0))
    );
    assert_eq!(
        notes(&alex).await[0]["title"],
        "James corrected what hat cost"
    );
    let r = claude.does("get_request", json!({ "id": hat })).await;
    let last = r["history"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["agent"], "Gemini");
    assert_eq!(
        last["details"],
        json!({ "from": 40.0, "cost": 41.5, "from_day": day(-35), "day": day(0) })
    );
    assert_eq!(
        gemini.cant("correct_purchase", json!({ "id": hat })).await,
        "give the price, bought_on, or both"
    );
    assert_eq!(
        gemini
            .cant("correct_purchase", json!({ "id": mug, "price": 1 }))
            .await,
        "only the person who bought it can do that"
    );

    let gum = json!({ "title": "gum", "price": 3, "category": "other", "bought_on": day(-1) });
    let gum = gemini.does("log_small_buy", gum).await["id"].clone();
    gemini
        .does("edit_small_buy", json!({ "id": gum, "price": 3.5 }))
        .await;
    let h = gemini.does("history", json!({})).await["small_buys"][0].clone();
    assert_eq!((&h["title"], &h["price"]), (&json!("gum"), &json!(3.5)));
    assert_eq!(day_of(&h["at"]), day(-1));

    let paid = gemini
        .does("list_payments", json!({ "category": "tech" }))
        .await;
    assert_eq!(paid["total"], 41.5);
    assert_eq!(paid["older_not_shown"], false);
    assert_eq!(paid["payments"][0]["what"], "purchase");
    assert_eq!(paid["payments"][0]["amount"], 41.5);
    let month = json!({ "who": "partner", "month": day(-35)[..7] });
    let paid = gemini.does("list_payments", month).await;
    assert_eq!(titles(&paid["payments"]), ["mug"]);
    assert_eq!(paid["payments"][0]["for"], "James");
    assert_eq!(paid["not_spent"], 0.0);
}

#[tokio::test]
async fn test_an_agent_splits_what_is_for_both() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let gemini = Agent::of(&state, "Gemini", &james).await;
    let claude = Agent::of(&state, "Claude", &alex).await;
    let rug = json!({ "title": "rug", "price": 45, "category": "home", "why": "a cold floor",
                      "use": "daily", "checked": "no", "own_share": 30 });
    let r = gemini.does("ask_for", rug.clone()).await;
    assert_eq!(
        r["split"],
        json!({ "with": "Alex", "your_percent": 30, "you_pay": 13.5, "they_pay": 31.5 })
    );
    let one = json!({ "id": r["id"] });
    let r = claude.does("get_request", one.clone()).await;
    assert_eq!(
        r["split"],
        json!({ "with": "James", "your_percent": 70, "you_pay": 31.5, "they_pay": 13.5 })
    );
    let why = claude.cant("buy_for_partner", one.clone()).await;
    assert!(why.starts_with("it's split between you"), "{why}");

    let edit = json!({ "id": r["id"], "own_share": 50 });
    let r = gemini.does("edit_request", edit).await;
    assert_eq!(r["split"]["you_pay"], 22.5);
    let yes = json!({ "decision": "yes", "price": 45 });
    claude.does("decide", with(one.clone(), yes)).await;
    let r = gemini
        .does("mark_bought", with(one.clone(), json!({ "price": 40 })))
        .await;
    assert_eq!(
        (&r["cost"], &r["split"]["they_pay"]),
        (&json!(40.0), &json!(20.0))
    );
    for agent in [&gemini, &claude] {
        let paid = agent.does("list_payments", json!({})).await;
        assert_eq!(paid["total"], 20.0);
        let rug = &paid["payments"][0];
        assert_eq!(
            (&rug["amount"], &rug["of"], &rug["for"]),
            (&json!(20.0), &json!(40.0), &Value::Null)
        );
    }

    let alone = with(rug, json!({ "title": "mat", "own_share": 100 }));
    let r = gemini.does("ask_for", alone).await;
    assert_eq!(r["split"], Value::Null);
}

#[tokio::test]
async fn test_an_agent_records_what_was_never_asked_for() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let gemini = Agent::of(&state, "Gemini", &james).await;
    let claude = Agent::of(&state, "Claude", &alex).await;
    notes(&james).await;
    notes(&alex).await;
    let lens = want(&james, json!({ "title": "Lens" })).await;
    let bought = json!({ "title": "Lens", "price": 89.5, "category": "hobby", "bought_on": day(-3),
                         "why": "It was the last one.", "want_id": lens });
    let r = gemini.does("record_purchase", bought).await;
    assert_eq!((&r["cost"], &r["unasked"]), (&json!(89.5), &json!(true)));
    assert_eq!(day_of(&r["bought_at"]), day(-3));
    assert!(wants(&james).await.is_empty());
    let small = json!({ "title": "gum", "price": 2, "category": "other" });
    let why = gemini.cant("record_purchase", small).await;
    assert!(why.contains("log it as a small buy"), "{why}");
    let music = json!({ "title": "Music", "price": 15, "every": "month", "category": "media",
                        "renews_on": day(9) });
    let sub = gemini.does("add_subscription", music).await;
    assert_eq!(
        (&sub["renews_on"], &sub["next_payment"]),
        (&json!(day(9)), &json!(15.0))
    );
    assert_eq!(
        said(&notes(&alex).await)
            .iter()
            .map(|n| n.0)
            .collect::<Vec<_>>(),
        [
            "James bought Lens without asking",
            "James added Music to their subscriptions"
        ]
    );

    let o = claude.does("overview", json!({})).await;
    assert_eq!(titles(&o["partner_bought_without_asking"]), ["Lens"]);
    let h = claude
        .does("history", json!({ "who": "partner", "outcome": "unasked" }))
        .await;
    assert_eq!(titles(&h["requests"]), ["Lens"]);
    let month = json!({ "who": "partner", "month": day(-3)[..7] });
    let paid = claude.does("list_payments", month).await;
    assert_eq!(paid["payments"][0]["without_asking"], true);

    for r in [&r, &sub] {
        let gone = gemini
            .does("mark_not_bought", json!({ "id": r["id"] }))
            .await;
        assert_eq!(gone, json!({ "removed": r["id"] }));
    }
    let why = gemini.cant("get_request", json!({ "id": r["id"] })).await;
    assert_eq!(why, "no such request");
}

#[tokio::test]
async fn test_an_agent_keeps_a_gift_from_whom_its_for() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let gemini = Agent::of(&state, "Gemini", &james).await;
    let claude = Agent::of(&state, "Claude", &alex).await;
    notes(&james).await;
    notes(&alex).await;
    let shears = json!({ "title": "Garden shears", "price": 49, "category": "hobby" });
    let why = gemini.cant("ask_for", shears.clone()).await;
    assert!(why.contains("needed for anything but a gift"), "{why}");
    let hidden = with(shears, json!({ "hidden_until": day(20) }));
    let r = gemini.does("ask_for", hidden).await;
    assert_eq!(
        (&r["title"], &r["hidden_until"]),
        (&json!("Garden shears"), &json!(day(20)))
    );
    let r = id(&r);
    let edit = json!({ "id": r, "title": "Felco shears" });
    let v = gemini.does("edit_request", edit).await;
    assert_eq!(v["title"], "Felco shears");
    let rake = json!({ "title": "Rake", "price": 60, "category": "hobby",
                       "hidden_until": day(20) });
    let rake = id(&gemini.does("record_purchase", rake).await);

    for (tool, args) in [
        ("overview", json!({})),
        ("get_request", json!({ "id": r })),
        ("get_request", json!({ "id": rake })),
        ("history", json!({ "who": "partner" })),
        ("stats", json!({ "who": "partner" })),
        ("list_payments", json!({ "who": "partner" })),
        ("gift_ideas", json!({})),
        ("list_wants", json!({ "who": "partner" })),
    ] {
        let (_, text) = claude.call(tool, args).await;
        let text = text.replace("\"hobby\"", "");
        assert_kept(tool, &text);
    }
    let v = claude.does("get_request", json!({ "id": r })).await;
    assert_eq!(v["title"], "A gift for you");
    let yes = json!({ "id": r, "decision": "yes", "price": 49 });
    claude.does("decide", yes).await;
    let n = notes(&alex).await;
    let last = n.last().unwrap();
    assert_eq!(last["title"], "An agent said yes for you");
    let body = last["body"].as_str().unwrap();
    assert!(body.starts_with("\"A gift for you\" for $49"), "{body}");
    let why = claude.cant("buy_for_partner", json!({ "id": r })).await;
    assert_eq!(why, "it's a gift for you, so they buy it");

    for bad in [
        json!({ "id": r }),
        json!({ "id": r, "until": day(9), "show_now": true }),
        json!({ "id": r, "until": " " }),
    ] {
        let why = gemini.cant("set_gift_day", bad).await;
        assert_eq!(why, "give until, or show_now as true");
    }
    let later = json!({ "id": r, "until": day(30) });
    let v = gemini.does("set_gift_day", later).await;
    assert_eq!(v["hidden_until"], json!(day(30)));
    let now = json!({ "id": r, "show_now": true });
    let v = gemini.does("set_gift_day", now).await;
    assert_eq!(v["hidden_until"], Value::Null);
    let v = claude.does("get_request", json!({ "id": r })).await;
    assert_eq!(v["title"], "Felco shears");
}

#[tokio::test]
async fn test_an_agent_asks_for_a_few_things_and_changes_them() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let gemini = Agent::of(&state, "Gemini", &james).await;
    let mut trip = json!({ "title": "Camping", "price": 40, "category": "hobby",
        "why": "a trip in May", "use": "rarely", "checked": "no",
        "items": [{ "title": "Tent", "price": 25.5, "link": "https://rei.test/tent" },
                  { "title": "Stove" }] });
    let r = gemini.does("ask_for", trip.clone()).await;
    let both = json!([
        { "title": "Tent", "price": 25.5, "link": "https://rei.test/tent" },
        { "title": "Stove" },
    ]);
    assert_eq!(r["items"], both);
    let trip_id = r["id"].clone();
    trip["items"] = json!([{ "title": "Tent", "cost": 1 }, { "title": "Stove" }]);
    let why = gemini.cant("ask_for", trip).await;
    assert!(why.contains("cost"), "{why}");

    // other things have another price, or the same one said again
    let mut less = json!({ "id": trip_id, "title": "Tent", "items": [] });
    let why = gemini.cant("edit_request", less.clone()).await;
    assert_eq!(
        why,
        "give the price of all of it too, even if it's the same"
    );
    let named = json!({ "id": trip_id, "title": "Camping trip" });
    let r = gemini.does("edit_request", named).await;
    assert_eq!(r["items"], both);
    less["price"] = json!(25.5);
    let r = gemini.does("edit_request", less).await;
    assert_eq!((&r["price"], r.get("items")), (&json!(25.5), None));

    // and what it's sorted into, for either
    let r = gemini.does("overview", json!({})).await;
    assert_eq!(r["categories"], json!(nod::categories::DEFAULTS));
    notes(&alex).await;
    notes(&james).await;
    let change = json!({ "who": "partner", "add": ["garden"],
                         "rename": [{ "from": "tech", "to": "gear" }] });
    let r = gemini.does("change_categories", change).await;
    let theirs = r["categories"]["partner"].as_array().unwrap();
    assert!(theirs.contains(&json!("garden")) && theirs.contains(&json!("gear")));
    assert_eq!(
        titles(&json!(notes(&alex).await)),
        ["James changed your categories"]
    );
    let told = notes(&james).await;
    assert_eq!(
        titles(&json!(told)),
        ["An agent changed your partner's categories for you"]
    );
    let body = told[0]["body"].as_str().unwrap();
    assert!(body.contains("added garden; tech is now gear"), "{body}");
    assert!(body.contains("through \"Gemini\""), "{body}");
    let r = gemini.does("get_rules", json!({})).await;
    assert_eq!(r["categories"]["partner"], json!(theirs));
    let why = gemini
        .cant("change_categories", json!({ "remove": ["garden"] }))
        .await;
    assert_eq!(why, "there's no category called garden, look again");
}

#[tokio::test]
async fn test_an_agent_sets_the_partners_rules_and_no_buys() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let claude = Agent::of(&state, "Claude", &alex).await;
    let gemini = Agent::of(&state, "Gemini", &james).await;
    notes(&james).await;
    notes(&alex).await;
    let r = claude
        .does(
            "set_partner_rules",
            json!({ "allowance": 200, "cooling_off": [{ "floor": 80, "wait_hours": 48 }] }),
        )
        .await;
    assert_eq!(r["partner"]["allowance"], 200.0);
    assert_eq!(
        r["partner"]["cooling_off"],
        json!([{ "floor": 80.0, "wait_hours": 48 }])
    );
    // what wasn't given is as it was, and so are Alex's own
    assert_eq!(r["partner"]["ask_over"], 10.0);
    assert_eq!(r["mine"].get("allowance"), None);
    assert_eq!(r["changed"].as_array().unwrap().len(), 2);
    assert_eq!(
        titles(&json!(notes(&james).await)),
        ["Alex changed your rules"]
    );
    let told = notes(&alex).await;
    assert_eq!(
        titles(&json!(told)),
        ["An agent changed your partner's rules for you"]
    );
    let body = told[0]["body"].as_str().unwrap();
    assert!(body.contains("allowance $200 (was off)"), "{body}");
    assert!(body.contains("through \"Claude\""), "{body}");
    assert_eq!(told[0]["url"], "/nod/settings");
    let r = gemini.does("get_rules", json!({})).await;
    assert_eq!(r["mine"]["allowance"], 200.0);
    assert_eq!(r["changes_to_mine"][0]["by"], "Alex");
    // the same again changes nothing and tells nobody
    let r = claude
        .does("set_partner_rules", json!({ "allowance": 200 }))
        .await;
    assert_eq!(r["changed"], json!([]));
    assert!(notes(&alex).await.is_empty());
    assert_eq!(
        claude
            .cant("set_partner_rules", json!({ "slack_pct": 101 }))
            .await,
        "how far a price can go over must be from 0% to 100%"
    );

    // two at once both count
    let (a, b) = tokio::join!(
        claude.does("set_partner_rules", json!({ "ask_over": 25 })),
        claude.does("set_partner_rules", json!({ "approval_days": 7 })),
    );
    assert_eq!(
        (a["changed"].is_array(), b["changed"].is_array()),
        (true, true)
    );
    let r = gemini.does("get_rules", json!({})).await;
    assert_eq!(
        (&r["mine"]["ask_over"], &r["mine"]["approval_days"]),
        (&json!(25.0), &json!(7))
    );
    notes(&james).await;
    notes(&alex).await;

    let span = |who: &str| json!({ "who": who, "first_day": day(0), "last_day": day(6) });
    let r = claude.does("set_no_buy", span("both")).await;
    assert_eq!(r["mine"]["last_day"], day(6));
    assert_eq!(r["partner"]["can"], "call it off");
    assert_eq!(
        titles(&json!(notes(&alex).await)),
        ["An agent set a no-buy for both of you"]
    );
    let theirs = json!({ "id": r["partner"]["id"] });
    assert_eq!(
        claude.cant("set_no_buy", span("James")).await,
        "who must be me, partner, or both"
    );
    // whoever it's for can't end it, whoever does it for them
    assert_eq!(
        gemini.cant("end_no_buy", theirs.clone()).await,
        "only your partner can end your no-buy"
    );
    run_sql(
        &state,
        "UPDATE no_buys SET created = created - interval '2 hours'",
    )
    .await;
    let r = claude.does("no_buys", json!({})).await;
    assert_eq!(r["partner"]["can"], "end it early");
    assert_eq!(r["mine"].get("can"), None);
    let r = claude.does("end_no_buy", theirs).await;
    assert_eq!(r.get("partner"), None);
    assert_eq!(
        (&r["over"][0]["whose"], &r["over"][0]["ended_early"]),
        (&json!("partner"), &json!(true))
    );
    assert_eq!(
        titles(&json!(notes(&alex).await)),
        ["An agent ended your partner's no-buy for you"]
    );

    let r = claude
        .does("set_time_zone", json!({ "time_zone": "Europe/Paris" }))
        .await;
    assert_eq!(r["time_zone"], "Europe/Paris");
    let o = gemini.does("overview", json!({})).await;
    assert_eq!(o["time_zone"], "Europe/Paris");
}

#[tokio::test]
async fn test_an_agent_sets_what_its_member_is_notified_of() {
    let state = get_state().await;
    let (_, alex) = household(&state).await;
    let claude = Agent::of(&state, "Claude", &alex).await;
    notes(&alex).await;
    let v = claude.does("notification_settings", json!({})).await;
    assert_eq!(v["quiet_hours"], "none");
    assert_eq!(v["topics"].as_object().unwrap().len(), 7);
    assert_eq!(v["topics"]["recap"], true);
    // hours that take up the whole day still don't hide that it set them
    let v = claude
        .does("set_quiet_hours", json!({ "from": "00:00", "to": "23:59" }))
        .await;
    assert_eq!(
        v["quiet_hours"],
        json!({ "from": "00:00", "to": "23:59", "time_zone": "America/New_York" })
    );
    let told = notes(&alex).await;
    assert_eq!(
        titles(&json!(told)),
        ["An agent changed your quiet hours for you"]
    );
    let body = told[0]["body"].as_str().unwrap();
    assert!(
        body.starts_with("Quiet hours from 12 am to 11:59 pm, through \"Claude\"."),
        "{body}"
    );
    assert_eq!(told[0]["url"], "/nod/settings");
    assert_eq!(
        claude
            .cant("set_quiet_hours", json!({ "from": "22:00" }))
            .await,
        "quiet hours need a start and an end"
    );
    let v = claude.does("set_quiet_hours", json!({})).await;
    assert_eq!(v["quiet_hours"], "none");
    sweep(&state).await;
    notes(&alex).await;
    let off = json!({ "topic": "recap", "on": false });
    let v = claude.does("set_notification_topic", off).await;
    assert_eq!(v["topics"]["recap"], false);
    assert_eq!(v["topics"]["comments"], true);
    let told = notes(&alex).await;
    assert_eq!(
        titles(&json!(told)),
        ["An agent turned off some notifications for you"]
    );
    let v = claude
        .does("history", json!({ "outcome": "small_buys" }))
        .await;
    assert_eq!(v["requests"], json!([]));
}

#[tokio::test]
async fn test_an_agent_sees_gift_ideas_the_goal_and_stats_of_its_member_alone() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let gemini = Agent::of(&state, "Gemini", &james).await;
    let claude = Agent::of(&state, "Claude", &alex).await;
    let hat = id(&ask(&james, "hat", 4_000).await);
    decide(&alex, hat, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    let lamp = gemini
        .does("add_want", json!({ "title": "lamp", "price": 35 }))
        .await;

    // only what is given changes
    let lamp = lamp["id"].clone();
    gemini
        .does("edit_want", json!({ "id": lamp, "note": "the brass one" }))
        .await;
    let list = gemini.does("list_wants", json!({})).await;
    assert_eq!(list["wants"][0]["price"], 35.0);
    assert_eq!(list["wants"][0]["note"], "the brass one");
    gemini
        .does("edit_want", json!({ "id": lamp, "price": 0, "note": "" }))
        .await;
    let list = gemini.does("list_wants", json!({})).await;
    assert_eq!(list["wants"][0]["title"], "lamp");
    assert_eq!(list["wants"][0].get("price"), None);
    assert_eq!(list["wants"][0].get("note"), None);
    let one = json!({ "id": lamp });
    gemini.does("remove_want", one.clone()).await;
    assert_eq!(gemini.cant("edit_want", one.clone()).await, "no such want");
    gemini.does("restore_want", one.clone()).await;
    assert_eq!(claude.cant("edit_want", one).await, "no such want");

    for (id, from) in [(lamp, "wants"), (json!(hat), "requests")] {
        let args = json!({ "id": id, "from": from });
        claude.does("mark_gift", args).await;
        let ideas = claude.does("gift_ideas", json!({})).await;
        assert_eq!(ideas[from][0]["gift"], true, "{from}");
        // whose gift it is hears nothing of it
        let r = gemini.does("get_request", json!({ "id": hat })).await;
        let list = gemini.does("list_wants", json!({})).await;
        assert!(!format!("{r}{list}").contains("gift"), "{from}");
        let args = json!({ "id": id, "from": from, "gift": false });
        claude.does("mark_gift", args.clone()).await;
        let ideas = claude.does("gift_ideas", json!({})).await;
        assert_eq!(ideas[from][0]["gift"], false, "{from}");
        gemini.cant("mark_gift", args).await;
    }

    let goal = json!({ "title": "canoe", "price": 900 });
    let g = gemini.does("set_goal", goal).await;
    assert_eq!(g["saving_for"]["price"], 900.0);
    let bag = id(&ask(&james, "bag", 6_000).await);
    gemini.does("withdraw_request", json!({ "id": bag })).await;
    let o = gemini.does("overview", json!({})).await;
    assert_eq!(o["saving_for"]["title"], "canoe");
    assert_eq!(o["saving_for"]["not_spent"], 60.0);
    assert_eq!(o["not_spent_this_year"], 100.0);
    let o = claude.does("overview", json!({})).await;
    assert!(!o.to_string().contains("canoe"));
    // the goal of both is no secret, and is told of
    notes(&james).await;
    notes(&alex).await;
    let couch = json!({ "title": "couch", "price": 1_400, "shared": true });
    let g = gemini.does("set_goal", couch).await;
    assert_eq!(g["saving_for_together"]["price"], 1_400.0);
    assert_eq!(g.get("saving_for"), None);
    assert_eq!(
        notes(&alex).await[0]["title"],
        "James set a goal for both of you"
    );
    let own = notes(&james).await;
    assert_eq!(own[0]["title"], "An agent set your shared goal for you");
    assert!(own[0]["body"]
        .as_str()
        .unwrap()
        .starts_with("couch, $1,400, through \"Gemini\"."));
    let o = claude.does("overview", json!({})).await;
    assert_eq!(o["saving_for_together"]["title"], "couch");
    claude.does("remove_goal", json!({ "shared": true })).await;
    let o = gemini.does("overview", json!({})).await;
    assert_eq!(o.get("saving_for_together"), None);
    assert_eq!(o["saving_for"]["title"], "canoe");

    gemini.does("remove_goal", json!({})).await;
    let o = gemini.does("overview", json!({})).await;
    assert_eq!(o.get("saving_for"), None);

    let small = json!({ "title": "gum", "price": 3, "category": "other" });
    gemini.does("log_small_buy", small).await;
    for (agent, who) in [(&gemini, "me"), (&claude, "partner")] {
        let s = agent.does("stats", json!({ "who": who })).await;
        let months = s["months"].as_array().unwrap();
        assert_eq!(months.len(), 12);
        assert_eq!(months[11]["small_buys"], 3.0);
        assert_eq!(months[11]["not_spent"], 100.0);
        assert_eq!(months[11]["refused"], 1);
        assert_eq!(s["categories"][0]["spent"], 3.0);
    }
}

#[tokio::test]
async fn test_an_agent_goes_back_through_a_long_history() {
    let state = get_state().await;
    let (james, _alex) = household(&state).await;
    let gemini = Agent::of(&state, "Gemini", &james).await;
    sqlx::query(
        "INSERT INTO small_buys (member_id, title, price_cents, category, at)
         SELECT $1, 'gum ' || n, 300, 'other', now() - make_interval(hours => n)
         FROM generate_series(1, 130) n",
    )
    .bind(me(&james).await)
    .execute(&state.db)
    .await
    .unwrap();
    for (skip, first, shown, more) in [
        (0, "gum 1", 30, true),
        (90, "gum 91", 30, true),
        (100, "gum 101", 30, false),
        (120, "gum 121", 10, false),
    ] {
        let h = gemini.does("history", json!({ "skip": skip })).await;
        assert_eq!(h["small_buys"][0]["title"], first);
        assert_eq!(h["small_buys"].as_array().unwrap().len(), shown, "{skip}");
        assert_eq!(h["older_not_shown"], more, "{skip}");
    }
    let h = gemini.does("history", json!({ "skip": 5000 })).await;
    assert_eq!(h["small_buys"], json!([]));
}

// ---------------------------------------------------------------------------
// Web Push (NOD-26, NOD-28)
// ---------------------------------------------------------------------------

/// The P-256 key pair of RFC 6979 A.2.5, base64url.
fn vapid_keys() -> (String, String) {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
    let hex = |s: &str| -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    };
    let private = hex("C9AFA9D845BA75166B5C215767B1D6934E50C3DB36E89B127B8A622B120F6721");
    let public = hex(concat!(
        "04",
        "60FED4BA255A9D31C961EB74C6356D68C049B8923B61FA6CE669622E60F29FB6",
        "7903FE1008B8BC99A41AE9E95628BC64F2F1B20C2D7E9F5177A3C294D4462299"
    ));
    (B64.encode(private), B64.encode(public))
}

fn push_config() -> Config {
    let (private, public) = vapid_keys();
    Config {
        vapid_private_key: private,
        vapid_public_key: public,
        push_hosts: vec!["127.0.0.1".to_string()],
        push_allow_http: true,
        ..config()
    }
}

/// What a push service was sent: the path's last part, the headers, and the
/// body's length.
type Hit = (String, axum::http::HeaderMap, usize);

#[derive(Clone)]
struct PushService {
    origin: String,
    hits: std::sync::Arc<std::sync::Mutex<Vec<Hit>>>,
    status: std::sync::Arc<std::sync::atomic::AtomicU16>,
}

impl PushService {
    async fn start() -> Self {
        use axum::{body::Bytes, extract::Path, http::HeaderMap, routing::post};
        let service = PushService {
            origin: String::new(),
            hits: Default::default(),
            status: std::sync::Arc::new(std::sync::atomic::AtomicU16::new(201)),
        };
        let s = service.clone();
        let app = axum::Router::new().route(
            "/push/{id}",
            post(
                move |Path(id): Path<String>, headers: HeaderMap, body: Bytes| {
                    let s = s.clone();
                    async move {
                        s.hits.lock().unwrap().push((id, headers, body.len()));
                        StatusCode::from_u16(s.status.load(std::sync::atomic::Ordering::SeqCst))
                            .unwrap()
                    }
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        PushService {
            origin: format!("http://{addr}"),
            ..service
        }
    }

    fn endpoint(&self, id: &str) -> String {
        format!("{}/push/{id}", self.origin)
    }

    fn answer(&self, status: u16) {
        self.status
            .store(status, std::sync::atomic::Ordering::SeqCst);
    }

    fn hits(&self) -> Vec<Hit> {
        self.hits.lock().unwrap().clone()
    }

    /// Wait for at least `n` pushes in all.
    async fn wait_for(&self, n: usize) -> Vec<Hit> {
        for _ in 0..100 {
            if self.hits().len() >= n {
                return self.hits();
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        panic!("expected {n} pushes, got {}", self.hits().len());
    }
}

async fn subscribe(server: &TestServer, endpoint: &str) -> TestResponse {
    post(
        server,
        "/api/push/subscribe",
        json!({ "endpoint": endpoint }),
    )
    .await
}

/// Wait until the pusher has claimed every notification written so far.
async fn settled(state: &State) {
    for _ in 0..100 {
        // the pusher leaves one a fetch holds just then for its next look,
        // which is a while off
        nod::push::run(state).await.unwrap();
        let sql = "SELECT count(*) FROM notifications WHERE NOT pushed AND hold_until IS NULL";
        let left: i64 = sqlx::query_scalar(sql).fetch_one(&state.db).await.unwrap();
        if left == 0 {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("notifications were never pushed");
}

async fn subs(state: &State) -> Vec<String> {
    sqlx::query_scalar("SELECT endpoint FROM push_subs ORDER BY endpoint")
        .fetch_all(&state.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn test_pushes_are_off_without_keys() {
    let state = get_state().await;
    let (james, _) = household(&state).await;
    let resp = james.get("/api/push/key").await;
    resp.assert_status(StatusCode::NOT_FOUND);
    assert_eq!(code(&resp), "push_off");
    let resp = subscribe(&james, "https://fcm.googleapis.com/fcm/send/x").await;
    resp.assert_status(StatusCode::NOT_FOUND);
    assert_eq!(nod::push::run(&state).await.unwrap(), 0);
}

#[tokio::test]
async fn test_the_service_worker_may_control_all_of_nod() {
    let state = get_state().await;
    let resp = client(&state).get("/sw.js").await;
    resp.assert_status_ok();
    assert_eq!(
        resp.header("content-type").to_str().unwrap(),
        "text/javascript; charset=utf-8"
    );
    assert_eq!(resp.header("service-worker-allowed"), "/nod");
    assert_eq!(resp.header("cache-control"), "no-cache");
    assert!(resp.text().contains("showNotification"));
    let manifest = client(&state).get("/static/manifest.webmanifest").await;
    manifest.assert_status_ok();
    // kept, but checked each time
    manifest.assert_header("cache-control", "no-cache");
    let manifest: Value = manifest.json();
    assert_eq!(manifest["start_url"], "/nod");
    // what the manifest opens is a page of the app (NOD-41)
    let target = manifest["share_target"]["action"].as_str().unwrap();
    let shortcuts = manifest["shortcuts"].as_array().unwrap();
    for url in shortcuts
        .iter()
        .map(|s| s["url"].as_str().unwrap())
        .chain([target])
    {
        client(&state)
            .get(url.strip_prefix("/nod").unwrap())
            .await
            .assert_status_ok();
    }
}

#[tokio::test]
async fn test_subscriptions_must_point_at_a_push_service() {
    let push = PushService::start().await;
    let state = get_state_with(push_config()).await;
    let (james, _) = household(&state).await;
    let resp = james.get("/api/push/key").await;
    resp.assert_status_ok();
    assert_eq!(resp.json::<Value>()["key"], vapid_keys().1);
    for bad in [
        "https://example.com/push/a",
        "http://localhost/push/a",
        "file:///etc/passwd",
        "nonsense",
    ] {
        subscribe(&james, bad)
            .await
            .assert_status(StatusCode::BAD_REQUEST);
    }
    // only a signed in member subscribes
    subscribe(&client(&state), &push.endpoint("a"))
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    subscribe(&james, &push.endpoint("a"))
        .await
        .assert_status_ok();
    assert_eq!(subs(&state).await, vec![push.endpoint("a")]);
}

#[tokio::test]
async fn test_a_push_wakes_each_device_which_shows_each_notification_once() {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
    let push = PushService::start().await;
    let state = get_state_with(push_config()).await;
    let (james, alex) = household(&state).await;
    // a second device of Alex's
    let phone = client(&state);
    post(
        &phone,
        "/api/login",
        json!({ "username": "alex", "password": "password2" }),
    )
    .await
    .assert_status_ok();
    // what was written before a device subscribed isn't shown on it
    ask(&james, "socks", 3_200).await;
    settled(&state).await;
    subscribe(&alex, &push.endpoint("laptop"))
        .await
        .assert_status_ok();
    subscribe(&phone, &push.endpoint("phone"))
        .await
        .assert_status_ok();
    assert!(notes(&alex).await.is_empty());
    assert!(push.hits().is_empty());

    ask(&james, "hat", 4_000).await;
    let hits = push.wait_for(2).await;
    let mut ids: Vec<&str> = hits.iter().map(|h| h.0.as_str()).collect();
    ids.sort();
    assert_eq!(ids, vec!["laptop", "phone"]);
    for (_, headers, len) in &hits {
        assert_eq!(*len, 0, "a push carries nothing");
        assert_eq!(headers["ttl"], "172800");
        // heard now, and replaced by the next if it's still undelivered
        assert_eq!(headers["urgency"], "high");
        assert_eq!(headers["topic"], "nod");
        let auth = headers["authorization"].to_str().unwrap();
        let (token, k) = auth
            .strip_prefix("vapid t=")
            .unwrap()
            .split_once(", k=")
            .unwrap();
        assert_eq!(k, vapid_keys().1);
        let parts: Vec<&str> = token.split('.').collect();
        let claims: Value = serde_json::from_slice(&B64.decode(parts[1]).unwrap()).unwrap();
        assert_eq!(claims["aud"], push.origin);
        assert_eq!(claims["sub"], "https://nod.test/nod");
        ring::signature::UnparsedPublicKey::new(
            &ring::signature::ECDSA_P256_SHA256_FIXED,
            B64.decode(k).unwrap(),
        )
        .verify(
            format!("{}.{}", parts[0], parts[1]).as_bytes(),
            &B64.decode(parts[2]).unwrap(),
        )
        .expect("the push is signed with the vapid key");
    }

    // each device fetches the new notification once
    let laptop = notes(&alex).await;
    assert_eq!(laptop.len(), 1);
    assert_eq!(laptop[0]["title"], "James asked for hat");
    assert_eq!(
        laptop[0]["url"],
        format!("/nod/r/{}", laptop[0]["request_id"])
    );
    assert!(notes(&alex).await.is_empty());
    assert_eq!(notes(&phone).await.len(), 1);
    assert!(notes(&phone).await.is_empty());
    // James has no device, so nothing went to him
    settled(&state).await;
    assert_eq!(push.hits().len(), 2);

    // subscribing again keeps the device's place
    subscribe(&alex, &push.endpoint("laptop"))
        .await
        .assert_status_ok();
    assert!(notes(&alex).await.is_empty());
}

#[tokio::test]
async fn test_gone_subscriptions_and_signed_out_devices_are_forgotten() {
    let push = PushService::start().await;
    let state = get_state_with(push_config()).await;
    let (james, alex) = household(&state).await;
    subscribe(&alex, &push.endpoint("old"))
        .await
        .assert_status_ok();
    // a new endpoint from the same session replaces the old one
    subscribe(&alex, &push.endpoint("new"))
        .await
        .assert_status_ok();
    assert_eq!(subs(&state).await, vec![push.endpoint("new")]);

    push.answer(410);
    ask(&james, "socks", 3_200).await;
    push.wait_for(1).await;
    for _ in 0..50 {
        if subs(&state).await.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(subs(&state).await.is_empty());

    push.answer(201);
    subscribe(&alex, &push.endpoint("again"))
        .await
        .assert_status_ok();
    post(
        &alex,
        "/api/push/unsubscribe",
        json!({ "endpoint": push.endpoint("again") }),
    )
    .await
    .assert_status_ok();
    assert!(subs(&state).await.is_empty());

    subscribe(&alex, &push.endpoint("again"))
        .await
        .assert_status_ok();
    post(&alex, "/api/logout", json!({}))
        .await
        .assert_status_ok();
    assert!(subs(&state).await.is_empty());
}

#[tokio::test]
async fn test_a_slow_device_holds_up_no_other() {
    // takes a connection and never answers
    let stuck = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let push = PushService::start().await;
    let state = get_state_with(push_config()).await;
    let (james, alex) = household(&state).await;
    let phone = client(&state);
    post(
        &phone,
        "/api/login",
        json!({ "username": "alex", "password": "password2" }),
    )
    .await
    .assert_status_ok();
    settled(&state).await;
    let slow = format!("http://{}/push/slow", stuck.local_addr().unwrap());
    subscribe(&alex, &slow).await.assert_status_ok();
    subscribe(&phone, &push.endpoint("phone"))
        .await
        .assert_status_ok();
    ask(&james, "socks", 3_200).await;
    // well before the slow one has had its time
    assert_eq!(push.wait_for(1).await[0].0, "phone");
}

#[tokio::test]
async fn test_more_notifications_than_one_claim_are_all_pushed() {
    let push = PushService::start().await;
    let state = get_state_with(push_config()).await;
    let (_, alex) = household(&state).await;
    settled(&state).await;
    subscribe(&alex, &push.endpoint("phone"))
        .await
        .assert_status_ok();
    let me = home(&alex).await["member"]["id"].as_i64().unwrap();
    let many = "INSERT INTO notifications (member_id, kind, title, body, url)
         SELECT $1, 'waiting', 'Note ' || n, '', '/nod' FROM generate_series(1, 450) n";
    exec(&state, many, me).await;
    // one push for each claim
    assert_eq!(nod::push::CLAIM_LIMIT, 200);
    assert_eq!(nod::push::run(&state).await.unwrap(), 3);
    assert_eq!(push.hits().len(), 3);
    assert_eq!(nod::push::run(&state).await.unwrap(), 0);
}

// ---------------------------------------------------------------------------
// Many households (NOD-72)
// ---------------------------------------------------------------------------

/// Copy the request `$1` `n` times, as it is.
fn copies(n: i64) -> String {
    format!(
        "INSERT INTO requests SELECT (jsonb_populate_record(r,
             jsonb_build_object('id', nextval(pg_get_serial_sequence('requests', 'id'))))).*
         FROM requests r, generate_series(1, {n}) WHERE r.id = $1"
    )
}

#[tokio::test]
async fn test_another_household_is_out_of_reach() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    // Sam and Kim are the other one
    let (sam, kim) = (client(&state), client(&state));
    create_household(&sam, "sam", "Sam").await;
    let url = post(&sam, "/api/invite", json!({})).await.json::<Value>()["url"].clone();
    post(
        &kim,
        "/api/join",
        json!({ "token": token_of(url.as_str().unwrap()), "username": "kim",
                "password": "password3", "name": "Kim" }),
    )
    .await
    .assert_status_ok();

    let waiting = id(&ask(&james, "socks", 3_200).await);
    let approved = id(&ask(&james, "hat", 2_000).await);
    decide(&alex, approved, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    let bought = returnable(&james, &alex, "lamp", json!(day(30))).await;
    let refused = id(&ask(&james, "drone", 2_000).await);
    decide(&alex, refused, json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    let sub = subscribed(&state, &james, &alex, 1_500).await;
    let all = [waiting, approved, bought, refused, sub];
    let gum = json!({ "title": "gum", "price_cents": 300, "category": "other" });
    let gum = id(&post(&james, "/api/small-buys", gum).await.json());
    let tent = want(&james, json!({ "title": "tent" })).await;
    let set = no_buy(&james, &[me(&james).await], 80, 81).await["set"][0].clone();
    let mut before = vec![];
    for r in all {
        before.push(view(&james, r).await);
    }

    let mut tries = vec![];
    for r in all {
        for (what, body) in [
            ("edit", draft("mine now", 5_000)),
            ("withdraw", json!({})),
            ("decide", json!({ "decision": "yes" })),
            ("decide", json!({ "decision": "todo", "todos": ["dance"] })),
            ("todo", json!({ "todo": 1, "done": true })),
            ("not-done", json!({ "todos": [1] })),
            ("reopen", json!({})),
            ("skip-wait", json!({})),
            ("nudge", json!({})),
            ("ask-time", json!({})),
            ("give-time", json!({})),
            ("bought", json!({})),
            ("buy-for", json!({})),
            ("not-bought", json!({})),
            ("correct", json!({ "actual_cents": 100 })),
            ("returned", json!({})),
            ("return-by", json!({ "return_by": null })),
            ("change", json!({ "price_cents": 1_400 })),
            ("keep", json!({})),
            ("cancel", json!({})),
            ("resume", json!({})),
            ("send-back", json!({ "price_cents": 2_500 })),
            ("again", json!({})),
            ("comment", json!({ "text": "hello" })),
            ("worth", json!({ "rating": 1 })),
            ("use", json!({ "used": "daily" })),
            ("gift", json!({ "gift": true })),
        ] {
            tries.push((format!("/api/requests/{r}/{what}"), body));
        }
    }
    tries.push((format!("/api/small-buys/{gum}/remove"), json!({})));
    let edit = json!({ "title": "mine now" });
    tries.push((format!("/api/small-buys/{gum}/edit"), edit));
    for (what, body) in [
        ("edit", json!({ "title": "mine now" })),
        ("remove", json!({})),
        ("restore", json!({})),
        ("gift", json!({ "gift": true })),
    ] {
        tries.push((format!("/api/wants/{tent}/{what}"), body));
    }
    let james_is = james.get("/api/account").await.json::<Value>();
    let device = json!({ "id": james_is["devices"][0]["id"] });
    tries.push(("/api/account/sign-out-device".to_string(), device));
    tries.push((format!("/api/no-buy/{set}/end"), json!({})));
    for (path, body) in tries {
        let resp = post(&sam, &path, body).await;
        assert_eq!(resp.status_code(), StatusCode::NOT_FOUND, "{path}");
    }
    for r in all {
        sam.get(&format!("/api/requests/{r}"))
            .await
            .assert_status(StatusCode::NOT_FOUND);
    }
    // naming someone else's want does nothing to it
    let mut from = draft("tent", 9_000);
    from["want"] = json!(tent);
    post(&sam, "/api/requests", from).await.assert_status_ok();

    // nor does an app of theirs
    let agent = Agent::of(&state, "Claude", &sam).await;
    for (tool, args) in [
        ("get_request", json!({ "id": waiting })),
        ("withdraw_request", json!({ "id": waiting })),
        ("decide", json!({ "id": waiting, "decision": "no" })),
        ("comment", json!({ "id": waiting, "text": "hello" })),
        ("mark_bought", json!({ "id": approved })),
        ("mark_returned", json!({ "id": bought })),
        ("correct_purchase", json!({ "id": bought, "price": 1 })),
        ("mark_cancelled", json!({ "id": sub })),
        ("remove_small_buy", json!({ "id": gum })),
        ("edit_small_buy", json!({ "id": gum, "price": 1 })),
        ("remove_want", json!({ "id": tent })),
    ] {
        let why = agent.cant(tool, args).await;
        assert!(why.starts_with("no such "), "{tool}: {why}");
    }

    for (r, was) in all.into_iter().zip(before) {
        assert_eq!(view(&james, r).await, was);
    }
    assert_eq!(wants(&james).await[0]["title"], "tent");
    let v: Value = james.get("/api/history").await.json();
    assert_eq!(titles(&v["small_buys"]), ["gum"]);
    for other in [&sam, &kim] {
        assert_eq!(home(other).await["decide"].as_array().unwrap().len(), 0);
        let v: Value = other.get("/api/history?who=partner").await.json();
        assert_eq!(v["requests"], json!([]));
        let v: Value = other.get("/api/spent?who=partner").await.json();
        assert_eq!(v["payments"], json!([]));
    }
}

#[tokio::test]
async fn test_too_many_requests_at_once_slow_only_who_makes_them() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let agent = Agent::of(&state, "Claude", &james).await;
    let mut slowed = None;
    // some come back while it asks
    for _ in 0..(service::PACE_BURST as usize) * 2 {
        let resp = james.get("/api/push/key").await;
        if resp.status_code() == StatusCode::TOO_MANY_REQUESTS {
            slowed = Some(resp);
            break;
        }
    }
    let slowed = slowed.expect("nothing slowed them down");
    assert_eq!(code(&slowed), "slow_down");
    alex.get("/api/me").await.assert_status_ok();
    // what their agents ask is counted apart
    agent.result("ping", json!({})).await;
    let slowed = async {
        for _ in 0..(service::PACE_BURST as usize) * 2 {
            let resp = agent.app.rpc(&agent.access, "ping", json!({})).await;
            if resp.status_code() == StatusCode::TOO_MANY_REQUESTS {
                return true;
            }
        }
        false
    };
    assert!(slowed.await);

    // going on for hours at less than that is too much as well
    let key = format!("member {}", me(&alex).await);
    let limit = &state.long_pace;
    while limit.take(&key, std::time::Instant::now()) {}
    let slowed = alex.get("/api/me").await;
    slowed.assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(code(&slowed), "slow_down");
}

#[tokio::test]
async fn test_there_is_a_most_of_everything() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let me = home(&james).await["member"]["id"].as_i64().unwrap();
    let refused = |resp: TestResponse| {
        resp.assert_status(StatusCode::CONFLICT);
        assert_eq!(code(&resp), "full");
    };

    // open requests
    let socks = id(&ask(&james, "socks", 3_200).await);
    let last_week = "UPDATE requests SET asked_at = now() - interval '7 days' WHERE id = $1";
    exec(&state, last_week, socks).await;
    exec(&state, &copies(nod::requests::MAX_OPEN - 1), socks).await;
    refused(post(&james, "/api/requests", draft("hat", 2_000)).await);
    act(&james, socks, "withdraw", json!({}))
        .await
        .assert_status_ok();
    ask(&james, "hat", 2_000).await;

    // those asked for in a day, even if taken back
    let taken_back = "UPDATE requests SET state = 'withdrawn', ended_at = now(), asked_at = now()
         WHERE requester_id = $1";
    exec(&state, taken_back, me).await;
    refused(post(&james, "/api/requests", draft("mug", 2_000)).await);
    refused(act(&james, socks, "again", json!({})).await);
    // which is James's alone to wait out
    ask(&alex, "mug", 2_000).await;

    // small buys logged in a day, whenever they were bought
    let gum = json!({ "title": "gum", "price_cents": 300, "category": "other" });
    let many = format!(
        "INSERT INTO small_buys (member_id, title, price_cents, category, at)
         SELECT $1, 'gum', 300, 'other', now() - interval '20 days' FROM generate_series(1, {})",
        nod::requests::MAX_SMALL_A_DAY - 1
    );
    exec(&state, &many, me).await;
    post(&james, "/api/small-buys", gum.clone())
        .await
        .assert_status_ok();
    refused(post(&james, "/api/small-buys", gum).await);

    // wants, and those taken off the list
    let many = format!(
        "INSERT INTO wants (member_id, title, ended)
         SELECT $1, 'want ' || n, CASE WHEN n > {} THEN now() - make_interval(hours => n) END
         FROM generate_series(1, {}) n",
        nod::wants::MAX_WANTS - 1,
        nod::wants::MAX_WANTS + nod::wants::MAX_OFF + 50
    );
    exec(&state, &many, me).await;
    want(&james, json!({ "title": "tent" })).await;
    refused(post(&james, "/api/wants", json!({ "title": "boat" })).await);
    let off: i64 = sqlx::query_scalar("SELECT count(*) FROM wants WHERE ended IS NOT NULL")
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(off, nod::wants::MAX_OFF);
    // the ones longest off it are gone
    let left: i64 = sqlx::query_scalar(
        "SELECT max(substr(title, 6)::bigint) FROM wants WHERE ended IS NOT NULL",
    )
    .fetch_one(&state.db)
    .await
    .unwrap();
    assert_eq!(
        left,
        nod::wants::MAX_WANTS - 1 + nod::wants::MAX_OFF,
        "the latest off the list are kept"
    );
}

#[tokio::test]
async fn test_a_request_holds_only_so_much_history() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let socks = id(&ask(&james, "socks", 3_200).await);
    let add = |kind: &str, n: i64| {
        format!(
            "INSERT INTO request_events (request_id, member_id, kind, data)
             SELECT r.id, r.requester_id, '{kind}', '{{\"text\": \"hi\"}}'
             FROM requests r, generate_series(1, {n}) WHERE r.id = $1"
        )
    };
    exec(&state, &add("comment", nod::requests::MAX_COMMENTS), socks).await;
    let resp = act(&james, socks, "comment", json!({ "text": "one more" })).await;
    resp.assert_status(StatusCode::CONFLICT);
    assert_eq!(code(&resp), "full");
    // each has their own, so Alex can still say something and decide
    act(&alex, socks, "comment", json!({ "text": "enough" }))
        .await
        .assert_status_ok();
    decide(&alex, socks, json!({ "decision": "yes" }))
        .await
        .assert_status_ok();
    exec(&state, &add("edited", nod::requests::MAX_COMMENTS), socks).await;
    let resp = act(&james, socks, "bought", json!({})).await;
    assert_eq!(code(&resp), "full");
    assert_eq!(view(&james, socks).await["state"], "approved");
    act(&alex, socks, "comment", json!({ "text": "still here" }))
        .await
        .assert_status_ok();
    // what happens by itself still does
    let over = "UPDATE requests SET approval_ends = now() - interval '1 minute' WHERE id = $1";
    exec(&state, over, socks).await;
    assert_eq!(sweep(&state).await.expired, 1);
}

#[tokio::test]
async fn test_a_long_history_stops_at_what_a_page_can_hold() {
    let state = get_state().await;
    let (james, _) = household(&state).await;
    let me = home(&james).await["member"]["id"].as_i64().unwrap();
    let most = nod::summary::MAX_HISTORY_ROWS;
    let many = format!(
        "INSERT INTO small_buys (member_id, title, price_cents, category, at)
         SELECT $1, 'Gum ' || n, 100, 'other', now() - make_interval(hours => n)
         FROM generate_series(1, {}) n",
        most + 1
    );
    exec(&state, &many, me).await;
    let v: Value = james.get("/api/history?rows=99999").await.json();
    assert_eq!(v["small_buys"].as_array().unwrap().len() as i64, most);
    // nothing more to press for, but words still find it
    assert_eq!(v["more"]["small_buys"], false);
    let path = format!("/api/history?q=gum%20{}", most + 1);
    let v: Value = james.get(&path).await.json();
    assert_eq!(v["small_buys"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn test_a_sweep_gets_to_everything_a_batch_at_a_time() {
    let state = get_state().await;
    let (james, alex) = household(&state).await;
    let more = nod::sweep::BATCH + 50;
    let keyboard = id(&ask(&james, "keyboard", 18_000).await);
    let sub = subscribed(&state, &james, &alex, 1_500).await;
    let hat = returnable(&james, &alex, "hat", json!(day(30))).await;
    let due = "UPDATE requests SET decide_after = now() - interval '1 minute' WHERE id = $1";
    for (sql, r) in [(due, keyboard), (DUE, sub), (ASK_TO_KEEP, hat)] {
        exec(&state, sql, r).await;
        exec(&state, &copies(more - 1), r).await;
    }
    let swept = sweep(&state).await;
    assert_eq!(swept.ready as i64, more);
    assert_eq!(swept.renewed as i64, more);
    assert_eq!(swept.keeping as i64, more);
    assert_eq!(sweep(&state).await.total(), 0);
}

#[tokio::test]
async fn test_a_member_has_only_so_many_sessions() {
    let state = get_state().await;
    let (james, _) = household(&state).await;
    let me = home(&james).await["member"]["id"].as_i64().unwrap();
    let many = format!(
        "INSERT INTO sessions (token_hash, member_id, expires, last_used)
         SELECT 'old ' || n, $1, now() + interval '1 day', now() - make_interval(hours => n)
         FROM generate_series(1, {}) n",
        nod::accounts::MAX_SESSIONS + 5
    );
    exec(&state, &many, me).await;
    let other = client(&state);
    post(
        &other,
        "/api/login",
        json!({ "username": "james", "password": "password1" }),
    )
    .await
    .assert_status_ok();
    let v: Value = other.get("/api/account").await.json();
    assert_eq!(
        v["devices"].as_array().unwrap().len() as i64,
        nod::accounts::MAX_SESSIONS
    );
    // the ones in use stay
    james.get("/api/me").await.assert_status_ok();
}

#[tokio::test]
async fn test_no_statement_runs_for_long() {
    let state = get_state().await;
    let most: String = sqlx::query_scalar("SHOW statement_timeout")
        .fetch_one(&state.db)
        .await
        .unwrap();
    assert_eq!(most, "15s");
}
