use axum::http::StatusCode;
use axum_test::{TestResponse, TestServer};
use nod::{service, Config, State};
use serde_json::{json, Value};

const CODE: &str = "test-signup-code";

fn set_workspace_root() {
    let workspace_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap();
    std::env::set_current_dir(workspace_root).ok();
}

fn config() -> Config {
    Config {
        enabled: true,
        signup_code: CODE.to_string(),
        real_hostname: "https://nod.test".to_string(),
        sweep: false,
        ..Config::load()
    }
}

async fn get_state_with(config: Config) -> State {
    set_workspace_root();
    let state = service::init(config)
        .await
        .expect("failed to initialize nod state");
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

async fn create_household(server: &TestServer, username: &str, name: &str) {
    post(
        server,
        "/api/household",
        json!({ "code": CODE, "username": username, "password": "password1",
                "name": name, "tz": "America/New_York" }),
    )
    .await
    .assert_status_ok();
}

fn token_of(url: &str) -> String {
    url.rsplit('/').next().unwrap().to_string()
}

/// James creates a household and Alex joins it.
async fn household(state: &State) -> (TestServer, TestServer) {
    let james = client(state);
    create_household(&james, "james", "James").await;
    let url = post(&james, "/api/invite", json!({})).await.json::<Value>()["url"]
        .as_str()
        .unwrap()
        .to_string();
    let alex = client(state);
    post(
        &alex,
        "/api/join",
        json!({ "token": token_of(&url), "username": "alex", "password": "password2",
                "name": "Alex" }),
    )
    .await
    .assert_status_ok();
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

/// Sweep, with the quiet hours told it is `now`.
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
        "/ask",
        "/goal",
        "/wants",
        "/more",
        "/settings",
        "/r/12",
        "/join/abc",
        "/reset/abc",
    ] {
        let resp = server.get(page).await;
        resp.assert_status_ok();
        resp.assert_header("x-robots-tag", "noindex");
        resp.assert_header("cache-control", "private, no-store");
    }
    let resp = server.get("/api/me").await;
    resp.assert_status(StatusCode::UNAUTHORIZED);
    resp.assert_header("cache-control", "private, no-store");
    server
        .get("/api/home")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_a_household_needs_the_signup_code() {
    let state = get_state_with(Config {
        signup_code: String::new(),
        ..config()
    })
    .await;
    let server = client(&state);
    let body = json!({ "code": "", "username": "james", "password": "password1",
                       "name": "James", "tz": "UTC" });
    let resp = post(&server, "/api/household", body).await;
    resp.assert_status(StatusCode::FORBIDDEN);
    assert_eq!(resp.json::<Value>()["message"], "sign up is closed");

    let state = get_state().await;
    let server = client(&state);
    let mut body = json!({ "code": "nope", "username": "james", "password": "password1",
                           "name": "James", "tz": "America/New_York" });
    post(&server, "/api/household", body.clone())
        .await
        .assert_status(StatusCode::FORBIDDEN);
    body["code"] = json!(CODE);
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

    // at or under the ask-over amount needs no request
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
    act(&james, kb, "edit", draft("keyboard", 900))
        .await
        .assert_status(StatusCode::BAD_REQUEST);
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
    assert_eq!(
        n[0]["decide"],
        json!({ "price_cents": 2_550, "every": null, "price": "$25.50" })
    );
    assert!(n[0].get("price_cents").is_none());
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
        "UPDATE requests SET bought_at = now() - interval '25 hours' WHERE id = $1",
        hat,
    )
    .await;
    let late = act(&james, hat, "not-bought", json!({})).await;
    late.assert_status(StatusCode::CONFLICT);
    assert_eq!(
        late.json::<Value>()["message"],
        "that was bought over a day ago; mark it returned instead"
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

#[tokio::test]
async fn test_what_ends_at_night_is_said_in_the_morning() {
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
        let sql = "UPDATE requests SET decide_after = now() - interval '1 minute' WHERE id = $1";
        exec(&state, sql, r).await;
        asked.push(r);
    }
    // half past two at night in New York: they can be decided on, quietly
    assert_eq!(sweep_at(&state, "2030-01-15T07:30:00Z").await.ready, 3);
    assert_eq!(home(&alex).await["decide"].as_array().unwrap().len(), 3);
    assert!(notes(&alex).await.is_empty());
    assert!(notes(&james).await.is_empty());
    assert_eq!(nod::push::run(&state).await.unwrap(), 0);
    assert!(push.hits().is_empty());

    // what a person does still goes out at once, and moves the device past
    // the ones held
    ask(&james, "socks", 3_200).await;
    push.wait_for(1).await;
    assert_eq!(notes(&alex).await[0]["title"], "James asked for socks");
    // settled before morning, so there is nothing left to say about them
    decide(&alex, asked[1], json!({ "decision": "no" }))
        .await
        .assert_status_ok();
    act(&james, asked[2], "withdraw", json!({}))
        .await
        .assert_status_ok();
    assert_eq!(notes(&james).await[0]["title"], "Alex said no to mug");

    assert_eq!(sweep_at(&state, "2030-01-15T12:59:59Z").await.total(), 0);
    assert_eq!(sweep_at(&state, "2030-01-15T13:00:00Z").await.released, 2);
    assert_eq!(sweep_at(&state, "2030-01-15T13:00:15Z").await.total(), 0);
    nod::push::run(&state).await.unwrap();
    push.wait_for(2).await;
    let n = notes(&alex).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["title"], "James asked for keyboard");
    assert_eq!(n[0]["decide"]["price"], "$180");
    let n = notes(&james).await;
    assert_eq!(n.len(), 1);
    assert_eq!(n[0]["title"], "Still want keyboard?");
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

    // paid once a year instead, it's $5 and needs no asking; at $40, no wait
    let mut e = draft("Spotify", 500);
    e["every"] = json!("year");
    assert_eq!(code(&act(&james, r, "edit", e.clone()).await), "small");
    e["price_cents"] = json!(4_000);
    let v: Value = act(&james, r, "edit", e.clone()).await.json();
    assert_eq!(v["state"], "waiting");
    let n = notes(&alex).await;
    assert_eq!(n[0]["title"], "James asked for Spotify");
    assert_eq!(n[0]["body"], "$40 a year");
    assert_eq!(
        n[0]["decide"],
        json!({ "price_cents": 4_000, "every": "year", "price": "$40 a year" })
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
    let old = "UPDATE requests SET renews_on = (now() AT TIME ZONE 'America/New_York')::date
         - interval '70 days' WHERE id = $1";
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
        json!({ "cents": 1_600, "every": "month" })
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
    let _server = service::init(Config {
        sweep: true,
        ..config()
    })
    .await
    .unwrap();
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
                 WHERE NOT granted AND relation = 'requests'::regclass)",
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
        // its own rating is not part of what it's compared to
        let v: Value = act(&james, r, "worth", json!({ "rating": rating }))
            .await
            .json();
        let others = if title == "lamp" {
            Value::Null
        } else {
            // a whole average comes back from postgres as an integer
            json!({ "n": 1, "avg": 2 })
        };
        assert_eq!(v["rated"], others, "{title}");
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
