//! Plume over its api, on a database of its own. Time is moved by changing what is in the tables.

use axum::http::{header, HeaderMap, StatusCode};
use axum_test::{TestResponse, TestServer};
use plume::{admin, service, sweep, Config, State};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn set_workspace_root() {
    let crates = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent();
    std::env::set_current_dir(crates.unwrap().parent().unwrap()).unwrap();
}

fn config() -> Config {
    let config = Config::load();
    Config {
        enabled: true,
        real_hostname: "https://plume.test/".to_string(),
        sweep: false,
        resend_api_key: String::new(),
        database_url: common::test_utils::own_database(&config.database_url),
        ..config
    }
}

async fn start_with(config: Config) -> State {
    set_workspace_root();
    let state = service::init(config).await.unwrap();
    plume::test_utils::clean_plume_db(&state.db).await;
    state
}

async fn start() -> State {
    start_with(config()).await
}

/// A browser without cookies yet, which it keeps.
fn browser(state: &State) -> TestServer {
    let router = service::router::<()>(state.clone());
    TestServer::builder().save_cookies().build(router)
}

fn code(resp: &TestResponse) -> (u16, String) {
    let said = resp.json::<Value>()["code"].as_str().unwrap().to_string();
    (resp.status_code().as_u16(), said)
}

async fn run_sql(state: &State, sql: &'static str) {
    sqlx::query(sql).execute(&state.db).await.unwrap();
}

async fn number(state: &State, sql: &'static str) -> i64 {
    sqlx::query_scalar(sql).fetch_one(&state.db).await.unwrap()
}

/// Someone who is signed in.
struct Person {
    id: i64,
    server: TestServer,
}

impl Person {
    /// Someone new, whose username is their name in lower case. They have no password, as hashing
    /// one takes long.
    async fn new(state: &State, name: &str) -> Person {
        let token = common::auth::new_token().unwrap();
        let id = sqlx::query_scalar(
            "WITH m AS (
                 INSERT INTO members (username, password_hash, recovery_hash, name, unsubscribe)
                 VALUES (lower($1), '', '', $1, 'stop-' || lower($1)) RETURNING id
             )
             INSERT INTO sessions (token_hash, member_id, expires)
             SELECT $2, id, now() + make_interval(days => 30) FROM m RETURNING member_id",
        )
        .bind(name)
        .bind(common::auth::token_hash(&token))
        .fetch_one(&state.db)
        .await
        .unwrap();
        let mut server = TestServer::new(service::router::<()>(state.clone()));
        server.add_header(header::COOKIE, format!("plume_session={token}"));
        Person { id, server }
    }

    async fn get(&self, path: &str) -> Value {
        let resp = self.server.get(path).await;
        assert_eq!(resp.status_code(), 200, "{path}: {}", resp.text());
        resp.json()
    }

    async fn post(&self, path: &str, body: Value) -> Value {
        let resp = self.server.post(path).json(&body).await;
        assert_eq!(resp.status_code(), 200, "{path}: {}", resp.text());
        resp.json()
    }

    /// That `path` isn't there for them.
    async fn cant_see(&self, path: &str) {
        let resp = self.server.get(path).await;
        assert_eq!(code(&resp), (404, "not_found".to_string()), "{path}");
    }

    /// That posting `body` is refused with the code `why`.
    async fn refused(&self, path: &str, body: Value, why: &str) {
        let resp = self.server.post(path).json(&body).await;
        assert_eq!(code(&resp).1, why, "{path} {body}");
    }

    async fn thread(&self, id: i64) -> Value {
        self.get(&format!("/api/threads/{id}")).await
    }

    async fn group(&self, id: i64) -> Value {
        self.get(&format!("/api/groups/{id}")).await
    }

    async fn in_group(&self, id: i64, what: &str, body: Value) -> Value {
        self.post(&format!("/api/groups/{id}/{what}"), body).await
    }

    /// Send a letter that starts with `start`.
    async fn write(&self, thread: i64, start: &str) {
        let path = format!("/api/threads/{thread}/send");
        self.post(&path, letter(start)).await;
    }

    /// How much is new: letters, groups.
    async fn new_things(&self) -> (i64, i64) {
        let me = self.get("/api/me").await;
        let count = |what| me["new"][what].as_i64().unwrap();
        (count("letters"), count("groups"))
    }
}

fn letter(start: &str) -> Value {
    json!({ "body": format!("{start}{}", ", et voil\u{e0}".repeat(20)) })
}

fn settings() -> Value {
    json!({ "name": "Les amis", "description": "On s'\u{e9}crit.", "language": "fr",
            "tz": "America/New_York", "cadence": "weekly", "weekday": 1, "hour": 18,
            "delay_hours": 24 })
}

/// A group of `owner` and `members`.
async fn group_of(state: &State, owner: &Person, members: &[&Person]) -> i64 {
    let made = owner.post("/api/groups", settings()).await;
    let group = made["id"].as_i64().unwrap();
    for member in members {
        sqlx::query(
            "INSERT INTO memberships (group_id, member_id, role) VALUES ($1, $2, 'member')",
        )
        .bind(group)
        .bind(member.id)
        .execute(&state.db)
        .await
        .unwrap();
    }
    group
}

/// Ana and Ben write to each other in a group that Cleo owns and sits out of.
struct Pair {
    ana: Person,
    ben: Person,
    cleo: Person,
    group: i64,
    thread: i64,
}

async fn pair(state: &State) -> Pair {
    let ana = Person::new(state, "Ana").await;
    let ben = Person::new(state, "Ben").await;
    let cleo = Person::new(state, "Cleo").await;
    let group = group_of(state, &cleo, &[&ana, &ben]).await;
    cleo.in_group(group, "sit-out", json!({ "rounds": "always" }))
        .await;
    cleo.in_group(group, "start", json!({})).await;
    let partners = ana.group(group).await["round"]["partners"].clone();
    assert_eq!(partners.as_array().unwrap().len(), 1);
    assert_eq!(partners[0]["name"], "Ben");
    let thread = partners[0]["thread"].as_i64().unwrap();
    Pair {
        ana,
        ben,
        cleo,
        group,
        thread,
    }
}

/// Have every letter that is on its way arrive.
async fn arrive(state: &State) {
    run_sql(
        state,
        "UPDATE letters SET deliver_at = now() - interval '1 second', sent = sent - interval '1 day'
         WHERE deliver_at > now()",
    )
    .await;
}

fn list(value: &Value) -> &Vec<Value> {
    value.as_array().unwrap()
}

fn names(value: &Value) -> Vec<&str> {
    let names = list(value).iter().map(|v| v["name"].as_str().unwrap());
    names.collect()
}

// --- pages ---

#[tokio::test]
async fn test_pages_are_for_nobody_else() {
    let state = start().await;
    let server = browser(&state);
    for page in [
        "/",
        "/sign-in",
        "/recover",
        "/join/abc",
        "/groups",
        "/group/1",
        "/letters",
        "/thread/1",
        "/member/1",
        "/profile",
        "/account",
        "/unsubscribe/abc",
    ] {
        let resp = server.get(page).await;
        resp.assert_status_ok();
        resp.assert_header(header::CONTENT_TYPE, "text/html; charset=utf-8");
        resp.assert_header(header::CACHE_CONTROL, "private, no-store");
        resp.assert_header("x-robots-tag", "noindex");
        resp.assert_header("x-frame-options", "DENY");
        resp.assert_header("referrer-policy", "same-origin");
        let policy = resp.header("content-security-policy");
        assert!(policy
            .to_str()
            .unwrap()
            .starts_with("default-src 'none'; script-src 'self'; style-src 'self';"));
    }
    for (file, kind) in [
        ("app.js", "text/javascript"),
        ("plume.css", "text/css"),
        ("words/fr.json", "application/json"),
        ("fonts/andika-400.woff2", "font/woff2"),
    ] {
        let resp = server.get(&format!("/static/{file}")).await;
        resp.assert_status_ok();
        resp.assert_header(header::CONTENT_TYPE, kind);
        resp.assert_header(header::CACHE_CONTROL, "no-cache");
        resp.assert_header("x-content-type-options", "nosniff");
    }
    for (path, status) in [("/static/none.js", 404), ("/none", 404), ("/api/none", 404)] {
        assert_eq!(server.get(path).await.status_code(), status, "{path}");
    }

    // nobody is signed in, and without that there is nothing to see
    let me = server.get("/api/me").await;
    me.assert_json(&json!({ "member": null, "email": false }));
    me.assert_header(header::CACHE_CONTROL, "private, no-store");
    for path in [
        "account",
        "export.json",
        "profile",
        "members/1",
        "groups",
        "groups/1",
        "threads",
        "threads/1",
    ] {
        let resp = server.get(&format!("/api/{path}")).await;
        assert_eq!(code(&resp), (401, "signed_out".to_string()), "{path}");
    }
}

#[tokio::test]
async fn test_another_site_cant_have_a_browser_ask_the_api() {
    let state = start().await;
    let p = pair(&state).await;
    p.ana.write(p.thread, "Bonjour").await;
    arrive(&state).await;
    let path = format!("/api/threads/{}", p.thread);
    let from = |site: &'static str| p.ben.server.get(&path).add_header("sec-fetch-site", site);
    assert_eq!(
        code(&from("cross-site").await),
        (403, "cross_site".to_string())
    );
    assert_eq!(p.ben.new_things().await.0, 1, "still unread");
    from("same-origin").await.assert_status_ok();
    assert_eq!(p.ben.new_things().await.0, 0);
}

#[tokio::test]
async fn test_requests_have_a_size_and_a_pace() {
    let state = start().await;
    let ana = Person::new(&state, "Ana").await;
    let long = json!({ "name": "Ana", "bio": "a".repeat(140_000) });
    let resp = ana.server.post("/api/profile").json(&long).await;
    resp.assert_status(StatusCode::PAYLOAD_TOO_LARGE);
    // one of the burst is gone
    for _ in 1..service::PACE_BURST as usize {
        ana.server.get("/api/me").await.assert_status_ok();
    }
    let mut refused = false;
    for _ in 0..20 {
        refused |= ana.server.get("/api/me").await.status_code() == 429;
    }
    assert!(refused, "more than {} at once", service::PACE_BURST);
    // of others nothing is taken
    let ben = Person::new(&state, "Ben").await;
    ben.get("/api/me").await;
}

// --- accounts ---

fn new_member(username: &str) -> Value {
    json!({ "name": "Ana Lucia", "username": username, "password": "password1", "adult": true,
            "locale": "fr" })
}

async fn run_admin(state: &State, args: &[&str]) -> Result<String, String> {
    let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
    let said = admin::run(&state.config, &args).await;
    said.map_err(|e| e.to_string())
}

/// The path of the api for a link that an operator made.
async fn operator_link(state: &State) -> String {
    let url = run_admin(state, &["invite"]).await.unwrap();
    let token = url.strip_prefix("https://plume.test/plume/join/");
    format!("/api/join/{}", token.unwrap())
}

/// PLUME-7, PLUME-17
#[tokio::test]
async fn test_a_link_makes_one_account() {
    let state = start().await;
    let link = operator_link(&state).await;
    let server = browser(&state);
    let shown: Value = server.get(&link).await.json();
    assert_eq!(shown["group"], Value::Null);

    let sign_up = format!("{link}/sign-up");
    for (field, value, why) in [
        ("adult", json!(false), "adults_only"),
        ("name", json!(" "), "name_empty"),
        ("username", json!("a b c"), "username_characters"),
        ("password", json!("short"), "password_short"),
        ("locale", json!("de"), "locale"),
    ] {
        let mut wrong = new_member("ana");
        wrong[field] = value;
        let resp = server.post(&sign_up).json(&wrong).await;
        assert_eq!(code(&resp), (400, why.to_string()));
    }
    Person::new(&state, "Ben").await;
    let resp = server.post(&sign_up).json(&new_member("Ben")).await;
    assert_eq!(code(&resp), (409, "username_taken".to_string()));

    let resp = server.post(&sign_up).json(&new_member("Ana")).await;
    resp.assert_status_ok();
    let cookie = resp.header(header::SET_COOKIE);
    let cookie = cookie.to_str().unwrap();
    for part in ["HttpOnly", "Secure", "SameSite=Lax", "Path=/plume"] {
        assert!(cookie.contains(part), "{cookie}");
    }
    let recovery = resp.json::<Value>()["recovery_code"].clone();
    assert!(recovery.as_str().unwrap().len() > 15);
    let me: Value = server.get("/api/me").await.json();
    assert_eq!(me["member"]["username"], "ana");
    assert_eq!(me["member"]["locale"], "fr");

    // it is used up
    let other = browser(&state);
    for resp in [
        other.get(&link).await,
        other.post(&sign_up).json(&new_member("cleo")).await,
        other.get("/api/join/none").await,
    ] {
        assert_eq!(code(&resp), (404, "dead_invitation".to_string()));
    }
    let old = operator_link(&state).await;
    run_sql(&state, "UPDATE invitations SET expires = now()").await;
    assert_eq!(code(&other.get(&old).await).0, 404);
}

/// Sign `username` up with the password `password1`, giving their browser and recovery code.
async fn signed_up(state: &State, username: &str) -> (TestServer, String) {
    let server = browser(state);
    let sign_up = format!("{}/sign-up", operator_link(state).await);
    let resp = server.post(&sign_up).json(&new_member(username)).await;
    resp.assert_status_ok();
    let recovery = resp.json::<Value>()["recovery_code"].clone();
    (server, recovery.as_str().unwrap().to_string())
}

async fn login(server: &TestServer, username: &str, password: &str) -> TestResponse {
    let body = json!({ "username": username, "password": password });
    server.post("/api/login").json(&body).await
}

async fn is_signed_in(server: &TestServer) -> bool {
    !server.get("/api/me").await.json::<Value>()["member"].is_null()
}

#[tokio::test]
async fn test_signing_in_takes_the_password() {
    let state = start().await;
    let (server, _) = signed_up(&state, "ana").await;
    assert!(is_signed_in(&server).await);
    server
        .post("/api/logout")
        .json(&json!({}))
        .await
        .assert_status_ok();
    assert!(!is_signed_in(&server).await);

    let wrong = (401, "wrong_login".to_string());
    assert_eq!(code(&login(&server, "nobody", "password1").await), wrong);
    for _ in 0..plume::accounts::MAX_FAILED_LOGINS {
        assert_eq!(code(&login(&server, "ana", "password2").await), wrong);
    }
    let locked = login(&server, "ana", "password1").await;
    assert_eq!(code(&locked), (429, "locked".to_string()));
    run_sql(&state, "UPDATE login_locks SET locked_until = now()").await;
    login(&server, " ANA ", "password1")
        .await
        .assert_status_ok();
    assert!(is_signed_in(&server).await);
}

#[tokio::test]
async fn test_a_new_password_ends_what_the_old_one_gave() {
    let state = start().await;
    let (phone, first) = signed_up(&state, "ana").await;
    let laptop = browser(&state);
    login(&laptop, "ana", "password1").await.assert_status_ok();
    let account: Value = laptop.get("/api/account").await.json();
    assert_eq!(list(&account["devices"]).len(), 2);
    assert_eq!(account["devices"][0]["current"], true);

    let change = json!({ "current": "password2", "new": "password3" });
    let resp = laptop.post("/api/account/password").json(&change).await;
    assert_eq!(code(&resp).1, "wrong_password");
    let change = json!({ "current": "password1", "new": "password3" });
    let resp = laptop.post("/api/account/password").json(&change).await;
    resp.assert_status_ok();
    let second = resp.json::<Value>()["recovery_code"].clone();
    assert!(is_signed_in(&laptop).await && !is_signed_in(&phone).await);

    // a recovery code works once, and the first was replaced
    let recover = async |code: &str| {
        let body = json!({ "username": "ana", "code": code, "password": "password4" });
        phone.post("/api/recover").json(&body).await
    };
    assert_eq!(code(&recover(&first).await).1, "wrong_recovery");
    let second = second.as_str().unwrap();
    recover(second).await.assert_status_ok();
    assert_eq!(code(&recover(second).await).1, "wrong_recovery");
    assert!(is_signed_in(&phone).await && !is_signed_in(&laptop).await);

    let rename = json!({ "username": "Ana.2", "password": "password4" });
    let resp = phone.post("/api/account/username").json(&rename).await;
    assert_eq!(resp.json::<Value>()["username"], "ana.2");
}

#[tokio::test]
async fn test_other_devices_can_be_signed_out() {
    let state = start().await;
    let ana = Person::new(&state, "Ana").await;
    run_sql(
        &state,
        "INSERT INTO sessions (token_hash, member_id, agent, expires)
         SELECT n::text, 1, 'browser ' || n, now() + interval '1 day' FROM generate_series(1, 3) n",
    )
    .await;
    let devices = ana.get("/api/account").await["devices"].clone();
    assert_eq!(list(&devices).len(), 4);
    let (mine, other) = (&devices[0]["id"], &devices[1]["id"]);
    let end = "/api/account/sign-out-device";
    ana.refused(end, json!({ "id": mine }), "not_found").await;
    ana.post(end, json!({ "id": other })).await;
    let ended = ana.post("/api/account/sign-out-others", json!({})).await;
    assert_eq!(ended["ended"], 2);
    assert_eq!(
        list(&ana.get("/api/account").await["devices"]),
        &[devices[0].clone()]
    );
}

/// PLUME-8, PLUME-9
#[tokio::test]
async fn test_a_profile_is_seen_by_those_in_a_group_with_them() {
    let state = start().await;
    let p = pair(&state).await;
    let stranger = Person::new(&state, "Dora").await;
    let profile = json!({ "name": "Ana Lucia", "bio": "J'aime lire.\n\nEt cuisiner.",
        "interests": ["cooking", "books"], "country": "US", "region": "RI",
        "languages": [{ "language": "fr", "level": "A2" }, { "language": "en", "level": "native" }] });
    p.ana.post("/api/profile", profile.clone()).await;
    let mut shown = profile.clone();
    shown["id"] = json!(p.ana.id);
    shown["interests"] = json!(["books", "cooking"]);
    shown["languages"] = json!([profile["languages"][1], profile["languages"][0]]);
    let path = format!("/api/members/{}", p.ana.id);
    assert_eq!(p.ben.get(&path).await, shown);
    assert_eq!(p.ana.get("/api/profile").await, shown);
    p.ana.cant_see(&path).await;
    stranger.cant_see(&path).await;
    let members = p.ben.group(p.group).await["members"].clone();
    assert_eq!(names(&members), ["Cleo", "Ana Lucia", "Ben"]);
    assert_eq!(members[1]["level"], "A2");
    assert_eq!(members[2]["me"], true);
    assert_eq!(
        members[2].get("sitting_out"),
        None,
        "only for who manages it"
    );

    for (field, value, why) in [
        ("name", json!("a".repeat(41)), "name_long"),
        ("bio", json!("a".repeat(1_001)), "bio_long"),
        ("interests", json!(["war"]), "interests"),
        ("country", json!("usa"), "country"),
        ("region", json!("a".repeat(61)), "region_long"),
        (
            "languages",
            json!([{ "language": "xx", "level": "A1" }]),
            "languages",
        ),
        (
            "languages",
            json!([{ "language": "fr", "level": "A7" }]),
            "languages",
        ),
    ] {
        let mut wrong = profile.clone();
        wrong[field] = value;
        p.ana.refused("/api/profile", wrong, why).await;
    }
    // only the name is needed, and a region of no country isn't kept
    let bare = json!({ "name": "Ana", "region": "RI" });
    p.ana.post("/api/profile", bare).await;
    let shown = p.ana.get("/api/profile").await;
    assert_eq!(
        (&shown["country"], &shown["region"]),
        (&Value::Null, &json!(""))
    );

    p.ana
        .post("/api/account/locale", json!({ "locale": "fr" }))
        .await;
    assert_eq!(p.ana.get("/api/me").await["member"]["locale"], "fr");
}

// --- invitations ---

/// The path of the api for a link to a group.
fn api_of(link: &Value) -> String {
    let url = link["url"].as_str().unwrap();
    let token = url.strip_prefix("https://plume.test/plume/join/").unwrap();
    format!("/api/join/{token}")
}

/// PLUME-14
#[tokio::test]
async fn test_a_link_to_a_group_brings_someone_in() {
    let state = start().await;
    let (ana, ben) = (
        Person::new(&state, "Ana").await,
        Person::new(&state, "Ben").await,
    );
    let group = group_of(&state, &ana, &[]).await;
    let note = json!({ "note": "Viens !" });
    let link = api_of(&ana.in_group(group, "link", note.clone()).await);
    let server = browser(&state);
    let shown: Value = server.get(&link).await.json();
    assert_eq!(
        (&shown["group"], &shown["from"], &shown["note"]),
        (&json!("Les amis"), &json!("Ana"), &json!("Viens !"))
    );
    let sign_up = server.post(&format!("{link}/sign-up"));
    sign_up.json(&new_member("dora")).await.assert_status_ok();
    let groups: Value = server.get("/api/groups").await.json();
    assert_eq!(names(&groups["groups"]), ["Les amis"]);

    // and someone who has an account
    let link = api_of(&ana.in_group(group, "link", note).await);
    let accept = format!("{link}/accept");
    ana.refused(&accept, json!({}), "already_member").await;
    assert_eq!(ben.post(&accept, json!({})).await["group"], group);
    ben.refused(&accept, json!({}), "dead_invitation").await;
    assert_eq!(list(&ana.group(group).await["members"]).len(), 3);

    // an operator's is for someone without one, and isn't used up
    let link = operator_link(&state).await;
    let accept = format!("{link}/accept");
    ben.refused(&accept, json!({}), "has_account").await;
    server.get(&link).await.assert_status_ok();
}

/// PLUME-14 to PLUME-16
#[tokio::test]
async fn test_someone_is_invited_by_username() {
    let state = start().await;
    let (ana, ben) = (
        Person::new(&state, "Ana").await,
        Person::new(&state, "Ben").await,
    );
    let group = group_of(&state, &ana, &[]).await;
    let invite = format!("/api/groups/{group}/invite");
    let to = |username: &str| json!({ "username": username, "note": "Coucou" });
    ana.refused(&invite, to("nobody"), "no_such_username").await;
    ana.refused(&invite, to("ana"), "already_member").await;
    ana.post(&invite, to(" BEN ")).await;
    ana.refused(&invite, to("ben"), "already_invited").await;
    assert_eq!(ben.new_things().await, (0, 1));
    let has = ben.get("/api/groups").await["invitations"].clone();
    assert_eq!(
        (&has[0]["group"], &has[0]["from"]),
        (&json!("Les amis"), &json!("Ana"))
    );
    let answer = format!("/api/invitations/{}", has[0]["id"]);
    ana.refused(&answer, json!({ "accept": true }), "dead_invitation")
        .await;
    ben.post(&answer, json!({ "accept": false })).await;
    ben.cant_see(&format!("/api/groups/{group}")).await;

    // taken back before the answer, then asked again
    ana.post(&invite, to("ben")).await;
    let pending = ana.group(group).await["invitations"].clone();
    assert_eq!(pending[0]["username"], "ben");
    let which = json!({ "id": pending[0]["id"] });
    ana.in_group(group, "revoke", which.clone()).await;
    ana.refused(&format!("/api/groups/{group}/revoke"), which, "not_found")
        .await;
    ana.post(&invite, to("ben")).await;
    let has = ben.get("/api/groups").await["invitations"].clone();
    let answer = format!("/api/invitations/{}", has[0]["id"]);
    ben.post(&answer, json!({ "accept": true })).await;
    assert_eq!(ben.group(group).await["role"], "member");
    assert_eq!(ana.group(group).await["invitations"], json!([]));

    // someone who blocked her is nobody to her
    ben.post(&format!("/api/members/{}/block", ana.id), json!({}))
        .await;
    ben.in_group(group, "leave", json!({})).await;
    ana.refused(&invite, to("ben"), "no_such_username").await;
    ben.post(&format!("/api/members/{}/unblock", ana.id), json!({}))
        .await;
    ana.post(&invite, to("ben")).await;
}

/// PLUME-10, PLUME-15
#[tokio::test]
async fn test_groups_and_invitations_have_limits() {
    let state = start().await;
    let (ana, ben) = (
        Person::new(&state, "Ana").await,
        Person::new(&state, "Ben").await,
    );
    let group = group_of(&state, &ana, &[]).await;
    let link = format!("/api/groups/{group}/link");
    for _ in 0..plume::invitations::MAX_PENDING {
        ana.post(&link, json!({})).await;
    }
    ana.refused(&link, json!({}), "too_many_invitations").await;
    let invite = format!("/api/groups/{group}/invite");
    ana.refused(
        &invite,
        json!({ "username": "ben" }),
        "too_many_invitations",
    )
    .await;
    // those that ended don't count
    run_sql(
        &state,
        "UPDATE invitations SET expires = now() WHERE id > 15",
    )
    .await;
    run_sql(
        &state,
        "WITH m AS (
             INSERT INTO members (username, password_hash, recovery_hash, name, unsubscribe)
             SELECT 'm' || n, '', '', 'M', n::text FROM generate_series(1, 33) n RETURNING id)
         INSERT INTO memberships (group_id, member_id, role) SELECT 1, id, 'member' FROM m",
    )
    .await;
    // 34 members and 15 invitations
    ana.post(&link, json!({})).await;
    ana.refused(&link, json!({}), "group_full").await;

    for _ in 0..plume::groups::MAX_GROUPS {
        ben.post("/api/groups", settings()).await;
    }
    ben.refused("/api/groups", settings(), "too_many_groups")
        .await;
    let pending = ana.group(group).await["invitations"].clone();
    ana.in_group(group, "revoke", json!({ "id": pending[0]["id"] }))
        .await;
    let link = api_of(&ana.in_group(group, "link", json!({})).await);
    ben.refused(&format!("{link}/accept"), json!({}), "too_many_groups")
        .await;
    browser(&state).get(&link).await.assert_status_ok();
}

/// PLUME-16
#[tokio::test]
async fn test_invitations_end_with_the_right_to_make_them() {
    let state = start().await;
    let ana = Person::new(&state, "Ana").await;
    let ben = Person::new(&state, "Ben").await;
    let cleo = Person::new(&state, "Cleo").await;
    let dora = Person::new(&state, "Dora").await;
    let group = group_of(&state, &ana, &[&ben, &cleo]).await;
    let manager = async |p: &Person, manager: bool| {
        let body = json!({ "id": p.id, "manager": manager });
        ana.in_group(group, "manager", body).await;
    };
    let link = async |p: &Person| api_of(&p.in_group(group, "link", json!({})).await);
    let status = async |link: &str| browser(&state).get(link).await.status_code().as_u16();
    manager(&ben, true).await;
    manager(&cleo, true).await;
    let hers = link(&ana).await;

    let bens = link(&ben).await;
    assert_eq!(status(&bens).await, 200);
    manager(&ben, false).await;
    assert_eq!(status(&bens).await, 404, "a member again");

    manager(&ben, true).await;
    let bens = link(&ben).await;
    ana.in_group(group, "remove", json!({ "id": ben.id })).await;
    assert_eq!(status(&bens).await, 404, "removed");
    ben.refused(&format!("{bens}/accept"), json!({}), "dead_invitation")
        .await;

    // and they don't work while who made them is suspended
    let cleos = link(&cleo).await;
    cleo.in_group(group, "invite", json!({ "username": "dora" }))
        .await;
    let invitation = dora.get("/api/groups").await["invitations"][0].clone();
    run_admin(&state, &["suspend", "cleo"]).await.unwrap();
    assert_eq!(status(&cleos).await, 404, "suspended");
    dora.refused(&format!("{cleos}/accept"), json!({}), "dead_invitation")
        .await;
    assert_eq!(dora.new_things().await.1, 0);
    assert_eq!(dora.get("/api/groups").await["invitations"], json!([]));
    let answer = format!("/api/invitations/{}", invitation["id"]);
    dora.refused(&answer, json!({ "accept": true }), "dead_invitation")
        .await;
    run_admin(&state, &["unsuspend", "cleo"]).await.unwrap();
    assert_eq!(status(&cleos).await, 200);
    // somebody else may ask the same person meanwhile
    run_admin(&state, &["suspend", "cleo"]).await.unwrap();
    ana.in_group(group, "invite", json!({ "username": "dora" }))
        .await;
    assert_eq!(dora.new_things().await.1, 1);
    assert_eq!(status(&hers).await, 200);
}

/// PLUME-31, PLUME-33
#[tokio::test]
async fn test_who_is_invited_can_block_or_report_who_did() {
    let state = start().await;
    let ana = Person::new(&state, "Ana").await;
    let ben = Person::new(&state, "Ben").await;
    let cleo = Person::new(&state, "Cleo").await;
    let group = group_of(&state, &ana, &[]).await;
    let invite = json!({ "username": "ben", "note": "Un mot" });
    ana.in_group(group, "invite", invite.clone()).await;
    let has = ben.get("/api/groups").await["invitations"][0].clone();
    assert_eq!(has["from_id"], ana.id);

    let about = json!({ "kind": "invitation", "id": has["id"], "reason": "spam" });
    let block = format!("/api/members/{}/block", ana.id);
    cleo.refused("/api/reports", about.clone(), "not_found")
        .await;
    cleo.refused(&block, json!({}), "not_found").await;
    // the invitation shows no more of her than it says
    ben.cant_see(&format!("/api/members/{}", ana.id)).await;

    ben.post("/api/reports", about).await;
    let shown = run_admin(&state, &["report", "1"]).await.unwrap();
    for part in ["invitation (spam)", "about: ana", "by: ben", "Un mot"] {
        assert!(shown.contains(part), "{shown}");
    }
    ben.post(&block, json!({})).await;
    assert_eq!(ben.get("/api/groups").await["invitations"], json!([]));
    let again = format!("/api/groups/{group}/invite");
    ana.refused(&again, invite, "no_such_username").await;
    let account = ben.get("/api/account").await;
    assert_eq!(names(&account["blocks"]), ["Ana"]);
}

/// PLUME-39
#[tokio::test]
async fn test_some_things_can_be_done_so_often_a_day() {
    use plume::limits::Act;
    let state = start().await;
    let (ana, ben) = (
        Person::new(&state, "Ana").await,
        Person::new(&state, "Ben").await,
    );
    let _cleo = Person::new(&state, "Cleo").await;
    for _ in 1..Act::Group.a_day() {
        let made = ana.post("/api/groups", settings()).await["id"].clone();
        ana.post(&format!("/api/groups/{made}/delete"), json!({}))
            .await;
    }
    let group = group_of(&state, &ana, &[&ben]).await;
    ana.refused("/api/groups", settings(), "too_many_today")
        .await;

    for _ in 0..Act::Round.a_day() {
        ana.in_group(group, "start", json!({})).await;
    }
    let all = |what: &str| format!("/api/groups/{group}/{what}");
    ana.refused(&all("start"), json!({}), "too_many_today")
        .await;
    assert_eq!(
        ana.group(group).await["round"]["number"],
        Act::Round.a_day()
    );

    let who = json!({ "username": "cleo" });
    for _ in 0..Act::Invitation.a_day() {
        ana.in_group(group, "invite", who.clone()).await;
        let made = ana.group(group).await["invitations"][0]["id"].clone();
        ana.in_group(group, "revoke", json!({ "id": made })).await;
    }
    ana.refused(&all("invite"), who.clone(), "too_many_today")
        .await;
    assert_eq!(ana.group(group).await["invitations"], json!([]));

    // what was done yesterday is done
    run_sql(&state, "UPDATE acts SET at = at - interval '1 day'").await;
    ana.in_group(group, "invite", who).await;
}

// --- groups ---

/// PLUME-11
#[tokio::test]
async fn test_what_someone_may_do_goes_by_their_role() {
    let state = start().await;
    let owner = Person::new(&state, "Owner").await;
    let manager = Person::new(&state, "Manager").await;
    let other = Person::new(&state, "Other").await;
    let member = Person::new(&state, "Member").await;
    let stranger = Person::new(&state, "Stranger").await;
    let group = group_of(&state, &owner, &[&manager, &other, &member]).await;
    let to = |p: &Person, manager: bool| json!({ "id": p.id, "manager": manager });
    owner.in_group(group, "manager", to(&manager, true)).await;
    owner.in_group(group, "manager", to(&other, true)).await;

    let all = |what: &str| format!("/api/groups/{group}/{what}");
    let for_owner = [
        (format!("/api/groups/{group}"), settings()),
        (all("start"), json!({})),
        (all("pause"), json!({ "paused": true })),
        (all("delete"), json!({})),
        (all("transfer"), json!({ "id": member.id })),
        (all("manager"), to(&member, true)),
    ];
    let for_managers = [
        (all("link"), json!({})),
        (all("invite"), json!({ "username": "stranger" })),
        (all("revoke"), json!({ "id": 1 })),
        (all("remove"), json!({ "id": other.id })),
    ];
    for (path, body) in &for_owner {
        manager.refused(path, body.clone(), "not_allowed").await;
    }
    for (path, body) in for_owner.iter().chain(&for_managers) {
        member.refused(path, body.clone(), "not_allowed").await;
        stranger.refused(path, body.clone(), "not_found").await;
    }
    stranger
        .refused(&all("sit-out"), json!({ "rounds": "next" }), "not_found")
        .await;
    for who in [&owner, &other, &manager] {
        manager
            .refused(&all("remove"), json!({ "id": who.id }), "not_allowed")
            .await;
    }
    owner
        .refused(&all("remove"), json!({ "id": owner.id }), "not_allowed")
        .await;
    owner
        .refused(&all("leave"), json!({}), "owner_cant_leave")
        .await;
    assert_eq!(member.group(group).await.get("invitations"), None);

    // who may, does
    manager.in_group(group, "link", json!({})).await;
    manager
        .in_group(group, "remove", json!({ "id": member.id }))
        .await;
    member.cant_see(&format!("/api/groups/{group}")).await;
    owner.in_group(group, "manager", to(&other, false)).await;
    owner
        .in_group(group, "transfer", json!({ "id": manager.id }))
        .await;
    assert_eq!(owner.group(group).await["role"], "manager");
    assert_eq!(manager.group(group).await["role"], "owner");
    owner.in_group(group, "leave", json!({})).await;
    manager.in_group(group, "delete", json!({})).await;
    manager.cant_see(&format!("/api/groups/{group}")).await;
}

/// PLUME-18
#[tokio::test]
async fn test_a_groups_settings_are_checked_and_move_its_next_round() {
    let state = start().await;
    let (ana, ben) = (
        Person::new(&state, "Ana").await,
        Person::new(&state, "Ben").await,
    );
    for (field, value, why) in [
        ("name", json!(" "), "group_name_empty"),
        ("name", json!("a".repeat(81)), "group_name_long"),
        ("description", json!("a".repeat(1_001)), "description_long"),
        ("language", json!("en"), "languages"),
        ("tz", json!("Mars/Base"), "time_zone"),
        ("cadence", json!("daily"), "round_settings"),
        ("weekday", json!(0), "round_settings"),
        ("hour", json!(24), "round_settings"),
        ("delay_hours", json!(1), "round_settings"),
    ] {
        let mut wrong = settings();
        wrong[field] = value;
        ana.refused("/api/groups", wrong, why).await;
    }
    let group = group_of(&state, &ana, &[&ben]).await;
    let next = async || {
        let next = ana.group(group).await["next_round"].clone();
        next.as_str().map(|n| n.parse::<jiff::Timestamp>().unwrap())
    };
    let now = jiff::Timestamp::now();
    let days = |at: jiff::Timestamp| (at.as_second() - now.as_second()) as f64 / 86_400.0;
    let first = next().await.unwrap();
    assert!((0.0..7.1).contains(&days(first)));

    // the name alone moves nothing
    let edit = format!("/api/groups/{group}");
    let mut other = settings();
    other["name"] = json!("Les amies");
    ana.post(&edit, other.clone()).await;
    assert_eq!(next().await, Some(first));
    other["hour"] = json!(7);
    ana.post(&edit, other.clone()).await;
    assert_ne!(next().await, Some(first));
    other["cadence"] = json!("manual");
    ana.post(&edit, other.clone()).await;
    assert_eq!(next().await, None);

    // counted from the round that runs
    ana.in_group(group, "start", json!({})).await;
    other["cadence"] = json!("biweekly");
    ana.post(&edit, other.clone()).await;
    assert!((10.9..18.1).contains(&days(next().await.unwrap())));

    ana.in_group(group, "pause", json!({ "paused": true }))
        .await;
    let shown = ana.group(group).await;
    assert_eq!(
        (&shown["paused"], &shown["next_round"], &shown["round"]),
        (&json!(true), &Value::Null, &Value::Null)
    );
    ana.refused(&format!("{edit}/start"), json!({}), "paused")
        .await;
    ana.post(&edit, other).await;
    assert_eq!(next().await, None, "still paused");
    ana.in_group(group, "pause", json!({ "paused": false }))
        .await;
    assert!(next().await.is_some());
}

// --- rounds ---

/// Who writes to whom now, each pair once, by name.
async fn pairs(state: &State) -> Vec<(String, String)> {
    sqlx::query_as(
        "SELECT least(a.name, b.name), greatest(a.name, b.name)
         FROM threads t JOIN members a ON a.id = t.a_id JOIN members b ON b.id = t.b_id
         WHERE t.open ORDER BY 1, 2",
    )
    .fetch_all(&state.db)
    .await
    .unwrap()
}

/// PLUME-19 to PLUME-21
#[tokio::test]
async fn test_rounds_rotate_the_pairs() {
    let state = start().await;
    let mut people = Vec::new();
    for name in ["Ana", "Ben", "Cleo", "Dora"] {
        people.push(Person::new(&state, name).await);
    }
    let (ana, rest) = people.split_first().unwrap();
    let group = group_of(&state, ana, &rest.iter().collect::<Vec<_>>()).await;
    let mut met = std::collections::BTreeSet::new();
    for _ in 0..3 {
        ana.in_group(group, "start", json!({})).await;
        let now = pairs(&state).await;
        assert_eq!(now.len(), 2);
        met.extend(now);
    }
    assert_eq!(met.len(), 6, "everyone has written to everyone: {met:?}");
    let threads = number(&state, "SELECT count(*) FROM threads").await;
    ana.in_group(group, "start", json!({})).await;
    let again = number(&state, "SELECT count(*) FROM threads").await;
    assert_eq!(again, threads, "the same threads open again");

    // one sits out the next round, so somebody of the three has two partners
    rest[2]
        .in_group(group, "sit-out", json!({ "rounds": "next" }))
        .await;
    assert_eq!(rest[2].group(group).await["sitting_out"], "next");
    ana.in_group(group, "start", json!({})).await;
    let now = pairs(&state).await;
    assert_eq!(now.len(), 2);
    assert!(!format!("{now:?}").contains("Dora"), "{now:?}");
    assert_eq!(rest[2].group(group).await["round"]["partners"], json!([]));
    assert_eq!(rest[2].group(group).await["sitting_out"], "no");

    // and two who sit out every one leave a pair, then nobody
    for who in [&rest[1], &rest[2]] {
        who.in_group(group, "sit-out", json!({ "rounds": "always" }))
            .await;
    }
    ana.in_group(group, "start", json!({})).await;
    assert_eq!(pairs(&state).await, [("Ana".into(), "Ben".into())]);
    rest[0]
        .in_group(group, "sit-out", json!({ "rounds": "always" }))
        .await;
    let start = format!("/api/groups/{group}/start");
    ana.refused(&start, json!({}), "too_few_members").await;
    assert_eq!(
        pairs(&state).await,
        [("Ana".into(), "Ben".into())],
        "it goes on"
    );
    ana.refused(
        &format!("/api/groups/{group}/sit-out"),
        json!({ "rounds": "some" }),
        "round_settings",
    )
    .await;
}

/// PLUME-22
#[tokio::test]
async fn test_a_scheduled_round_starts_by_itself() {
    let state = start().await;
    let (ana, ben) = (
        Person::new(&state, "Ana").await,
        Person::new(&state, "Ben").await,
    );
    let group = group_of(&state, &ana, &[&ben]).await;
    assert_eq!(sweep::run(&state).await.unwrap(), sweep::Swept::default());
    run_sql(&state, "UPDATE groups SET next_round = now()").await;
    assert_eq!(sweep::run(&state).await.unwrap().rounds, 1);
    assert_eq!(sweep::run(&state).await.unwrap().rounds, 0);
    assert_eq!(ben.new_things().await, (0, 1));
    let shown = ben.group(group).await;
    assert_eq!(shown["round"]["number"], 1);
    assert_eq!(names(&shown["round"]["partners"]), ["Ana"]);
    assert_eq!(ben.new_things().await, (0, 0), "seen");

    // alone there is none, and the one that runs goes on
    ben.in_group(group, "sit-out", json!({ "rounds": "always" }))
        .await;
    run_sql(&state, "UPDATE groups SET next_round = now()").await;
    assert_eq!(sweep::run(&state).await.unwrap().rounds, 0);
    let shown = ana.group(group).await;
    assert_eq!(shown["round"]["number"], 1);
    let next: jiff::Timestamp = shown["next_round"].as_str().unwrap().parse().unwrap();
    assert!(next > jiff::Timestamp::now());
}

/// PLUME-22
#[tokio::test]
async fn test_a_group_whose_round_fails_keeps_no_other_from_starting() {
    let state = start().await;
    let (ana, ben) = (
        Person::new(&state, "Ana").await,
        Person::new(&state, "Ben").await,
    );
    let broken = group_of(&state, &ana, &[&ben]).await;
    let group = group_of(&state, &ana, &[&ben]).await;
    sqlx::query(
        "UPDATE groups SET next_round = now() - make_interval(hours => CASE WHEN id = $1 THEN 2 ELSE 1 END),
             tz = CASE WHEN id = $1 THEN 'Nowhere/Town' ELSE tz END",
    )
    .bind(broken)
    .execute(&state.db)
    .await
    .unwrap();
    assert_eq!(sweep::run(&state).await.unwrap().rounds, 1);
    assert_eq!(ana.group(group).await["round"]["number"], 1);
    assert_eq!(ana.group(broken).await["round"], json!(null));
}

/// PLUME-13, PLUME-23, PLUME-25
#[tokio::test]
async fn test_what_was_written_stays_when_a_round_ends() {
    let state = start().await;
    let p = pair(&state).await;
    let (thread, path) = (p.thread, format!("/api/threads/{}", p.thread));
    p.ana.write(thread, "Bonjour").await;
    p.ben
        .post(&format!("{path}/draft"), json!({ "body": "Chère Ana" }))
        .await;
    p.cleo
        .in_group(p.group, "pause", json!({ "paused": true }))
        .await;
    assert_eq!(number(&state, "SELECT count(*) FROM drafts").await, 0);
    let send = format!("{path}/send");
    p.ben.refused(&send, letter("Salut"), "thread_closed").await;
    p.ben
        .refused(
            &format!("{path}/draft"),
            json!({ "body": "x" }),
            "thread_closed",
        )
        .await;
    // what was sent still arrives
    arrive(&state).await;
    let shown = p.ben.thread(thread).await;
    assert_eq!(
        (&shown["open"], list(&shown["letters"]).len()),
        (&json!(false), 1)
    );
    assert_eq!(shown["group"]["past"], false);

    // the same two again, in the same thread
    p.cleo
        .in_group(p.group, "pause", json!({ "paused": false }))
        .await;
    p.cleo.in_group(p.group, "start", json!({})).await;
    p.ben.write(thread, "Salut").await;
    assert_eq!(list(&p.ben.thread(thread).await["letters"]).len(), 2);

    // someone leaves, and the thread closes
    p.ana.in_group(p.group, "leave", json!({})).await;
    let shown = p.ben.group(p.group).await;
    assert_eq!(shown["round"]["partners"][0]["open"], false);
    p.ben
        .refused(&send, letter("Encore"), "thread_closed")
        .await;
    assert_eq!(p.ana.thread(thread).await["group"]["past"], true);

    // the group is gone, and its letters aren't
    p.cleo.in_group(p.group, "delete", json!({})).await;
    let listed = p.ben.get("/api/threads").await["threads"].clone();
    assert_eq!(list(&listed).len(), 1);
    assert_eq!(listed[0]["group"]["past"], true);
    assert_eq!(listed[0]["group"]["name"], "Les amis");
    assert_eq!(p.ben.get("/api/groups").await["groups"], json!([]));
}

// --- letters ---

/// PLUME-24, PLUME-27
#[tokio::test]
async fn test_a_letter_takes_its_time() {
    let state = start().await;
    let p = pair(&state).await;
    let path = format!("/api/threads/{}", p.thread);
    let (send, draft) = (format!("{path}/send"), format!("{path}/draft"));

    // a draft is the writer's alone
    let begun = json!({ "body": "Cher Ben,\r\n", "corrections_welcome": false, "language": "en" });
    p.ana.post(&draft, begun).await;
    let kept = p.ana.thread(p.thread).await["draft"].clone();
    assert_eq!(
        (&kept["body"], &kept["language"]),
        (&json!("Cher Ben,\n"), &json!("en"))
    );
    assert_eq!(kept["corrections_welcome"], false);
    assert_eq!(p.ben.thread(p.thread).await["draft"], Value::Null);
    let of_ben = p.ben.get("/api/threads").await["threads"][0].clone();
    assert_eq!(of_ben["draft"], false);
    p.ana.post(&draft, json!({ "body": " " })).await;
    assert_eq!(p.ana.thread(p.thread).await["draft"], Value::Null);

    for (body, why) in [
        (json!({ "body": "Salut" }), "letter_short"),
        (json!({ "body": " ".repeat(300) }), "letter_short"),
        (json!({ "body": "a".repeat(10_001) }), "letter_long"),
        (
            json!({ "body": "a".repeat(200), "language": "xx" }),
            "languages",
        ),
    ] {
        p.ana.refused(&send, body, why).await;
    }
    p.ana.post(&draft, json!({ "body": "Cher Ben," })).await;
    p.ana.write(p.thread, "Cher Ben").await;

    // the writer sees it all, and the other only that it is on its way
    let mine = p.ana.thread(p.thread).await;
    assert_eq!(mine["draft"], Value::Null);
    assert_eq!(mine["letters"][0]["delivered"], false);
    assert_eq!(mine["letters"][0]["language"], "fr");
    assert_eq!(mine["letters"][0]["corrections_welcome"], true);
    assert!(mine["leaves"].is_string() && mine["arrives"].is_null());
    let theirs = p.ben.thread(p.thread).await;
    assert_eq!(theirs["letters"], json!([]));
    assert!(theirs["arrives"].is_string() && theirs["leaves"].is_null());
    assert!(!theirs.to_string().contains("Cher Ben"));
    assert_eq!(p.ben.new_things().await.0, 0);

    // one at a time
    p.ana
        .refused(&send, letter("Encore"), "letter_on_its_way")
        .await;
    p.ana
        .refused(&draft, json!({ "body": "Encore" }), "letter_on_its_way")
        .await;

    // taken back, it is a draft again
    let recall = format!("/api/letters/{}/recall", mine["letters"][0]["id"]);
    p.ben.refused(&recall, json!({}), "already_delivered").await;
    p.cleo.refused(&recall, json!({}), "not_found").await;
    assert_eq!(p.ana.post(&recall, json!({})).await["draft"], true);
    let back = p.ana.thread(p.thread).await;
    let text = back["draft"]["body"].as_str().unwrap();
    assert!(text.starts_with("Cher Ben, et voil"));
    assert!(p.ben.thread(p.thread).await["arrives"].is_null());

    p.ana.write(p.thread, "Cher Ben").await;
    arrive(&state).await;
    assert_eq!(sweep::run(&state).await.unwrap().letters, 1);
    assert_eq!(p.ben.new_things().await.0, 1);
    let listed = p.ben.get("/api/threads").await["threads"][0].clone();
    assert_eq!(
        (&listed["unread"], &listed["letters"]),
        (&json!(1), &json!(1))
    );
    let theirs = p.ben.thread(p.thread).await;
    assert_eq!(theirs["letters"][0]["new"], true);
    assert_eq!(theirs["letters"][0]["mine"], false);
    assert_eq!(p.ben.new_things().await.0, 0);
    assert_eq!(p.ben.thread(p.thread).await["letters"][0]["new"], false);
    // that it was read is nowhere for the writer
    let mine = p.ana.thread(p.thread).await;
    assert!(!mine.to_string().contains("read"), "{mine}");
    let recall = format!("/api/letters/{}/recall", mine["letters"][0]["id"]);
    p.ana.refused(&recall, json!({}), "already_delivered").await;
    p.ana.write(p.thread, "Encore").await;

    // after the round a letter taken back is gone
    p.cleo
        .in_group(p.group, "pause", json!({ "paused": true }))
        .await;
    let mine = p.ana.thread(p.thread).await;
    let recall = format!("/api/letters/{}/recall", mine["letters"][1]["id"]);
    assert_eq!(p.ana.post(&recall, json!({})).await["draft"], false);
    assert_eq!(list(&p.ana.thread(p.thread).await["letters"]).len(), 1);
}

/// PLUME-32
#[tokio::test]
async fn test_nobody_but_the_two_sees_a_letter() {
    let state = start().await;
    let p = pair(&state).await;
    let stranger = Person::new(&state, "Dora").await;
    p.ana.write(p.thread, "Un secret").await;
    arrive(&state).await;
    let id = p.ana.thread(p.thread).await["letters"][0]["id"].clone();
    let fix = json!({ "corrections": [{ "from": 0, "to": 2, "replacement": "x" }] });
    let report = json!({ "kind": "letter", "id": id, "reason": "other" });
    for other in [&p.cleo, &stranger] {
        other.cant_see(&format!("/api/threads/{}", p.thread)).await;
        assert_eq!(
            other.get("/api/threads").await["threads"],
            json!([]),
            "not listed"
        );
        for (path, body) in [
            (format!("/api/threads/{}/send", p.thread), letter("Moi")),
            (
                format!("/api/threads/{}/draft", p.thread),
                json!({ "body": "x" }),
            ),
            (format!("/api/letters/{id}/correct"), fix.clone()),
            (format!("/api/letters/{id}/recall"), json!({})),
            ("/api/reports".to_string(), report.clone()),
        ] {
            other.refused(&path, body, "not_found").await;
        }
    }
    let group = p.cleo.group(p.group).await;
    assert!(!group.to_string().contains("secret"));
    // nor does who runs the site, by their commands
    for args in [&["reports"][..], &["groups"]] {
        assert!(!run_admin(&state, args).await.unwrap().contains("secret"));
    }
}

#[tokio::test]
async fn test_someone_sends_so_many_letters_a_day() {
    let state = start().await;
    let p = pair(&state).await;
    run_sql(
        &state,
        "INSERT INTO letters (thread_id, author_id, language, body, corrections_welcome, deliver_at)
         SELECT 1, 1, 'fr', 'x', true, now() FROM generate_series(1, 50)",
    )
    .await;
    let send = format!("/api/threads/{}/send", p.thread);
    p.ana
        .refused(&send, letter("Encore"), "too_many_letters")
        .await;
    run_sql(&state, "UPDATE letters SET sent = now() - interval '1 day'").await;
    p.ana.write(p.thread, "Encore").await;
}

/// PLUME-26
#[tokio::test]
async fn test_a_letter_is_corrected() {
    let state = start().await;
    let p = pair(&state).await;
    p.ana.write(p.thread, "J'ai \u{e9}t\u{e9} au mer").await;
    let id = p.ana.thread(p.thread).await["letters"][0]["id"].clone();
    let path = format!("/api/letters/{id}/correct");
    let fix = |from: usize, to: usize, replacement: &str, comment: &str| json!({ "from": from, "to": to, "replacement": replacement, "comment": comment });
    let all = |fixes: &[Value]| json!({ "corrections": fixes });
    let sea = all(&[
        fix(9, 11, "\u{e0} la", "La mer est f\u{e9}minin."),
        fix(0, 1, "J", "Bravo"),
    ]);
    p.ben.refused(&path, sea.clone(), "not_found").await;
    arrive(&state).await;
    p.ana.refused(&path, sea.clone(), "not_found").await;
    for (wrong, why) in [
        (all(&[]), "corrections_count"),
        (all(&[fix(5, 5, "x", "")]), "correction_span"),
        (all(&[fix(0, 9_999, "x", "")]), "correction_span"),
        (
            all(&[fix(0, 4, "x", ""), fix(3, 6, "x", "")]),
            "correction_span",
        ),
        (all(&[fix(0, 1, "J", "")]), "correction_same"),
        (all(&[fix(0, 1, &"x".repeat(501), "")]), "correction_long"),
        (all(&[fix(0, 1, "x", &"x".repeat(301))]), "comment_long"),
    ] {
        p.ben.refused(&path, wrong, why).await;
    }
    p.ben.post(&path, sea).await;
    assert_eq!(p.ana.new_things().await.0, 1);
    let listed = p.ana.get("/api/threads").await["threads"][0].clone();
    assert_eq!(listed["corrected"], true);
    let shown = p.ana.thread(p.thread).await["letters"][0].clone();
    assert!(shown["body"]
        .as_str()
        .unwrap()
        .starts_with("J'ai \u{e9}t\u{e9} au mer"));
    let fixes = list(&shown["corrections"]);
    assert_eq!(
        (&fixes[0]["from"], &fixes[1]["from"]),
        (&json!(0), &json!(9))
    );
    assert_eq!(fixes[1]["replacement"], "\u{e0} la");
    assert_eq!(fixes[1]["new"], true);
    assert_eq!(p.ana.new_things().await.0, 0);
    // what has one can't have another
    p.ben
        .refused(&path, all(&[fix(10, 12, "x", "")]), "correction_span")
        .await;

    // after the round too, but not once one blocked the other
    p.cleo
        .in_group(p.group, "pause", json!({ "paused": true }))
        .await;
    p.ben.post(&path, all(&[fix(12, 15, "plage", "")])).await;
    p.ana
        .post(&format!("/api/members/{}/block", p.ben.id), json!({}))
        .await;
    p.ben
        .refused(&path, all(&[fix(16, 17, "x", "")]), "no_corrections")
        .await;
}

#[tokio::test]
async fn test_a_letter_can_ask_for_no_corrections() {
    let state = start().await;
    let p = pair(&state).await;
    let mut body = letter("Bonjour");
    body["corrections_welcome"] = json!(false);
    p.ana
        .post(&format!("/api/threads/{}/send", p.thread), body)
        .await;
    arrive(&state).await;
    let shown = p.ben.thread(p.thread).await["letters"][0].clone();
    assert_eq!(shown["corrections_welcome"], false);
    let fix = json!({ "corrections": [{ "from": 0, "to": 2, "replacement": "x" }] });
    let path = format!("/api/letters/{}/correct", shown["id"]);
    p.ben.refused(&path, fix, "no_corrections").await;
}

// --- safety ---

/// PLUME-31
#[tokio::test]
async fn test_a_block_parts_two_people() {
    let state = start().await;
    let p = pair(&state).await;
    p.ben.write(p.thread, "Bonjour").await;
    let ben = format!("/api/members/{}", p.ben.id);
    p.ana.post(&format!("{ben}/block"), json!({})).await;
    p.ana
        .refused(&format!("{ben}/block"), json!({}), "not_found")
        .await;

    // his letter doesn't arrive, and nothing tells him
    arrive(&state).await;
    assert_eq!(sweep::run(&state).await.unwrap().letters, 0);
    assert_eq!(p.ana.new_things().await.0, 0);
    let hers = p.ana.thread(p.thread).await;
    assert_eq!(
        (&hers["letters"], &hers["open"]),
        (&json!([]), &json!(false))
    );
    let his = p.ben.thread(p.thread).await;
    assert_eq!(his["letters"][0]["delivered"], true);
    assert!(!his.to_string().contains("block") && !his.to_string().contains("withheld"));

    // they don't see each other, but whoever manages the group sees both
    assert_eq!(
        names(&p.ana.group(p.group).await["members"]),
        ["Cleo", "Ana"]
    );
    assert_eq!(
        names(&p.ben.group(p.group).await["members"]),
        ["Cleo", "Ben"]
    );
    assert_eq!(
        names(&p.cleo.group(p.group).await["members"]),
        ["Cleo", "Ana", "Ben"]
    );
    assert!(!p.cleo.group(p.group).await.to_string().contains("block"));
    // nor does a number tell
    for (who, members) in [(&p.ana, 2), (&p.ben, 2), (&p.cleo, 3)] {
        let groups = who.get("/api/groups").await;
        assert_eq!(groups["groups"][0]["members"], members);
    }
    p.ana.cant_see(&ben).await;
    p.ben.cant_see(&format!("/api/members/{}", p.ana.id)).await;

    // no round has them together
    let start = format!("/api/groups/{}/start", p.group);
    p.cleo.refused(&start, json!({}), "too_few_members").await;
    p.cleo
        .in_group(p.group, "sit-out", json!({ "rounds": "no" }))
        .await;
    p.cleo.post(&start, json!({})).await;
    assert_eq!(
        pairs(&state).await,
        [("Ana".into(), "Cleo".into()), ("Ben".into(), "Cleo".into())]
    );

    let account = p.ana.get("/api/account").await;
    assert_eq!(names(&account["blocks"]), ["Ben"]);
    assert_eq!(p.ben.get("/api/account").await["blocks"], json!([]));
    p.ana.post(&format!("{ben}/unblock"), json!({})).await;
    p.ana.get(&ben).await;
}

/// PLUME-33, PLUME-34
#[tokio::test]
async fn test_a_report_goes_to_whoever_runs_the_site() {
    let state = start().await;
    let p = pair(&state).await;
    p.ben.write(p.thread, "Pas gentil").await;
    p.ana.write(p.thread, "Autre chose").await;
    let (his, hers) = (
        p.ben.thread(p.thread).await["letters"][0]["id"].clone(),
        p.ana.thread(p.thread).await["letters"][0]["id"].clone(),
    );
    let about = |kind: &str, id: &Value, reason: &str| json!({ "kind": kind, "id": id, "reason": reason, "note": "Voil\u{e0}" });
    let path = "/api/reports";
    let letter = about("letter", &his, "harassment");
    p.ana.refused(path, letter.clone(), "not_found").await;
    arrive(&state).await;
    for (wrong, why) in [
        (about("letter", &his, "boring"), "report_reason"),
        (about("group", &his, "other"), "report_reason"),
        (about("letter", &hers, "other"), "not_found"),
        (about("member", &json!(99), "other"), "not_found"),
    ] {
        p.ana.refused(path, wrong, why).await;
    }
    p.ana.post(path, letter).await;

    // the owner knows that there was one, and nobody else
    assert!(p.cleo.group(p.group).await["reported"].is_string());
    assert_eq!(p.ben.group(p.group).await.get("reported"), None);
    let listed = run_admin(&state, &["reports"]).await.unwrap();
    assert!(
        listed.contains("letter (harassment)  about ben"),
        "{listed}"
    );
    assert!(!listed.contains("gentil"));
    let shown = run_admin(&state, &["report", "1"]).await.unwrap();
    for part in ["by: ana", "about: ben", "group: Les amis", "Pas gentil"] {
        assert!(shown.contains(part), "{shown}");
    }
    assert!(!shown.contains("Autre chose"), "only what was reported");
    run_admin(&state, &["close", "1"]).await.unwrap();
    let listed = run_admin(&state, &["reports"]).await.unwrap();
    assert_eq!(listed, "no open reports");
    assert!(run_admin(&state, &["close", "1"]).await.is_err());

    // one that says that someone is under 18 keeps them out until it is looked at
    p.ana
        .post(path, about("profile", &json!(p.ben.id), "under_18"))
        .await;
    let listed = run_admin(&state, &["reports"]).await.unwrap();
    assert!(listed.ends_with("about ben, suspended"), "{listed}");
    let me: Value = p.ben.server.get("/api/me").await.json();
    assert_eq!(me["member"], Value::Null);
    let start = format!("/api/groups/{}/start", p.group);
    p.cleo.refused(&start, json!({}), "too_few_members").await;
    run_admin(&state, &["unsuspend", "ben"]).await.unwrap();
    p.cleo.post(&start, json!({})).await;

    run_sql(
        &state,
        "INSERT INTO reports (reporter_id, kind, reason, item)
         SELECT 1, 'member', 'other', '{}' FROM generate_series(1, 18)",
    )
    .await;
    p.ana
        .refused(
            path,
            about("member", &json!(p.ben.id), "other"),
            "too_many_reports",
        )
        .await;
}

#[tokio::test]
async fn test_a_suspended_member_cant_sign_in() {
    let state = start().await;
    let (server, recovery) = signed_up(&state, "ana").await;
    run_admin(&state, &["suspend", "Ana"]).await.unwrap();
    assert!(!is_signed_in(&server).await);
    let resp = login(&server, "ana", "password1").await;
    assert_eq!(code(&resp), (403, "suspended".to_string()));
    // who doesn't have the password isn't told
    let resp = login(&server, "ana", "password2").await;
    assert_eq!(code(&resp).1, "wrong_login");
    let recover = json!({ "username": "ana", "code": recovery, "password": "password2" });
    let resp = server.post("/api/recover").json(&recover).await;
    assert_eq!(code(&resp).1, "suspended");
    run_admin(&state, &["unsuspend", "ana"]).await.unwrap();
    login(&server, "ana", "password1").await.assert_status_ok();
}

#[tokio::test]
async fn test_an_operator_deletes_accounts_and_groups() {
    let state = start().await;
    let p = pair(&state).await;
    let groups = run_admin(&state, &["groups"]).await.unwrap();
    assert_eq!(groups, "1  Les amis  owned by cleo, 3 members");
    let owns = run_admin(&state, &["delete", "cleo"]).await.unwrap_err();
    assert!(owns.contains("owns a group"), "{owns}");
    run_admin(&state, &["delete", "ana"]).await.unwrap();
    assert_eq!(
        names(&p.cleo.group(p.group).await["members"]),
        ["Cleo", "Ben"]
    );
    run_admin(&state, &["delete-group", "1"]).await.unwrap();
    assert_eq!(run_admin(&state, &["groups"]).await.unwrap(), "no groups");
    for (args, says) in [
        (&["delete", "ana"][..], "no member ana"),
        (&["suspend", "nobody"], "no member nobody"),
        (&["delete-group", "1"], "no group 1"),
        (&["report", "x"], "x is no id"),
        (&["report", "7"], "no report 7"),
        (&["dance"], "usage"),
        (&[], "usage"),
    ] {
        let said = run_admin(&state, args).await.unwrap_err();
        assert!(said.contains(says), "{args:?}: {said}");
    }
}

/// PLUME-35
#[tokio::test]
async fn test_who_was_just_made_the_owner_cant_go() {
    let state = start().await;
    let p = pair(&state).await;
    let mut tx = state.db.begin().await.unwrap();
    for sql in [
        "SELECT 1 FROM groups FOR UPDATE",
        "UPDATE memberships SET role = 'manager' WHERE role = 'owner'",
        "UPDATE memberships SET role = 'owner' WHERE member_id = 2",
    ] {
        sqlx::query(sql).execute(&mut *tx).await.unwrap();
    }
    let (said, _) = tokio::join!(run_admin(&state, &["delete", "ben"]), async {
        // long enough that the other waits for the group
        tokio::time::sleep(Duration::from_millis(500)).await;
        tx.commit().await.unwrap();
    });
    assert!(said.unwrap_err().contains("owns a group"));
    assert_eq!(p.ben.group(p.group).await["role"], "owner");
}

/// PLUME-35
#[tokio::test]
async fn test_deleting_an_account_takes_its_letters_along() {
    let state = start().await;
    let p = pair(&state).await;
    p.ben.write(p.thread, "De Ben").await;
    p.ana.write(p.thread, "De Ana").await;
    arrive(&state).await;
    let gone = "/api/account/delete";
    let password = json!({ "password": "password1" });
    p.ana
        .refused(gone, password.clone(), "wrong_password")
        .await;
    let hash = common::auth::hash_password("password1".to_string()).await;
    sqlx::query("UPDATE members SET password_hash = $1")
        .bind(hash.ok().unwrap())
        .execute(&state.db)
        .await
        .unwrap();
    p.cleo.refused(gone, password.clone(), "owns_a_group").await;
    p.ana.post(gone, password.clone()).await;
    let me: Value = p.ana.server.get("/api/me").await.json();
    assert_eq!(me["member"], Value::Null);

    let left = p.ben.thread(p.thread).await;
    assert_eq!(
        (&left["partner"], &left["open"]),
        (&Value::Null, &json!(false))
    );
    assert_eq!(list(&left["letters"]).len(), 1);
    assert_eq!(left["letters"][0]["mine"], true);
    assert!(!left.to_string().contains("De Ana"));
    let round = p.ben.group(p.group).await["round"].clone();
    assert_eq!(round["partners"][0]["name"], Value::Null);
    let rest = number(
        &state,
        "SELECT (SELECT count(*) FROM members WHERE username = 'ana')
             + (SELECT count(*) FROM letters WHERE body LIKE 'De Ana%')
             + (SELECT count(*) FROM sessions WHERE member_id = 1)",
    )
    .await;
    assert_eq!(rest, 0);
    // nobody is left to read it
    p.ben.post(gone, password).await;
    assert_eq!(number(&state, "SELECT count(*) FROM threads").await, 0);
}

/// PLUME-38
#[tokio::test]
async fn test_a_copy_has_what_someone_can_see() {
    let state = start().await;
    let p = pair(&state).await;
    p.ana.write(p.thread, "De Ana").await;
    arrive(&state).await;
    p.ben.write(p.thread, "De Ben").await;
    let resp = p.ana.server.get("/api/export.json").await;
    let filename = "attachment; filename=\"plume.json\"";
    resp.assert_header(header::CONTENT_DISPOSITION, filename);
    let all: Value = resp.json();
    assert_eq!(all["account"]["username"], "ana");
    assert_eq!(all["profile"]["name"], "Ana");
    assert_eq!(names(&all["groups"]), ["Les amis"]);
    assert_eq!(all["threads"][0]["partner"], "Ben");
    let text = all.to_string();
    assert!(text.contains("De Ana") && !text.contains("De Ben"));
    arrive(&state).await;
    let text = p.ana.get("/api/export.json").await.to_string();
    assert!(text.contains("De Ben"));
    for _ in 2..plume::export::BURST as usize {
        p.ana.get("/api/export.json").await;
    }
    let resp = p.ana.server.get("/api/export.json").await;
    assert_eq!(code(&resp), (429, "slow_down".to_string()));
}

#[tokio::test]
async fn test_what_ended_is_cleaned_up() {
    let state = start().await;
    let p = pair(&state).await;
    p.cleo.in_group(p.group, "link", json!({})).await;
    for sql in [
        "INSERT INTO reports (kind, reason, item, closed)
         VALUES ('member', 'other', '{}', now() - interval '91 days'),
             ('member', 'other', '{}', now())",
        "INSERT INTO login_locks (member_id, addr, updated) VALUES (1, 'x', now() - interval '2 days')",
        "INSERT INTO email_codes (member_id, kind, address, code_hash, expires)
         VALUES (1, 'reset', 'a@b.co', 'x', now())",
        "INSERT INTO emails_sent (member_id, kind, at) VALUES (1, 'notice', now() - interval '1 day')",
        "INSERT INTO acts (member_id, kind, at) VALUES (1, 'group', now() - interval '1 day')",
        "INSERT INTO mails (member_id, kind, about, created) VALUES (1, 'round', 1, now() - interval '3 days')",
        "UPDATE invitations SET expires = now()",
        "UPDATE sessions SET expires = now() WHERE member_id = 2",
    ] {
        sqlx::query(sql).execute(&state.db).await.unwrap();
    }
    assert_eq!(sweep::cleanup(&state).await.unwrap(), 8);
    assert_eq!(sweep::cleanup(&state).await.unwrap(), 0);
    assert_eq!(number(&state, "SELECT count(*) FROM reports").await, 1);
}

/// PLUME-13
#[tokio::test]
async fn test_a_deleted_group_stays_while_it_has_letters() {
    let state = start().await;
    let p = pair(&state).await;
    p.ana.write(p.thread, "Bonjour").await;
    let empty = group_of(&state, &p.cleo, &[&p.ana]).await;
    p.cleo.in_group(empty, "start", json!({})).await;
    for group in [p.group, empty] {
        p.cleo.in_group(group, "delete", json!({})).await;
    }
    assert_eq!(sweep::cleanup(&state).await.unwrap(), 1);
    assert_eq!(number(&state, "SELECT count(*) FROM groups").await, 1);
    arrive(&state).await;
    let shown = p.ben.thread(p.thread).await;
    assert_eq!(list(&shown["letters"]).len(), 1);
}

// --- email ---

/// A stand-in for Resend, with what it was asked to send.
#[derive(Clone)]
struct MailService {
    origin: String,
    sent: Arc<Mutex<Vec<(HeaderMap, Value)>>>,
    status: Arc<AtomicU16>,
}

impl MailService {
    async fn start() -> Self {
        use axum::{routing::post, Json, Router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let service = MailService {
            origin: format!("http://{}", listener.local_addr().unwrap()),
            sent: Default::default(),
            status: Arc::new(AtomicU16::new(200)),
        };
        let s = service.clone();
        let take = async move |headers: HeaderMap, Json(body): Json<Value>| {
            s.sent.lock().unwrap().push((headers, body));
            StatusCode::from_u16(s.status.load(Ordering::SeqCst)).unwrap()
        };
        let app = Router::new().route("/emails", post(take));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        service
    }

    fn config(&self) -> Config {
        Config {
            resend_api_key: "re_test".to_string(),
            email_from: "Plume <plume@mail.test>".to_string(),
            resend_url: self.origin.clone(),
            operator_email: "operator@mail.test".to_string(),
            ..config()
        }
    }

    /// The emails so far, once there are `n`.
    async fn sent(&self, n: usize) -> Vec<Value> {
        for _ in 0..100 {
            if self.sent.lock().unwrap().len() >= n {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let sent = self.sent.lock().unwrap();
        assert_eq!(sent.len(), n, "{sent:?}");
        sent.iter().map(|(_, body)| body.clone()).collect()
    }
}

/// The code in an email in English.
fn code_in(email: &Value) -> String {
    let text = email["text"].as_str().unwrap();
    let code = text.strip_prefix("Your code is ").unwrap();
    code.split('.').next().unwrap().to_string()
}

/// PLUME-7, PLUME-40
#[tokio::test]
async fn test_an_address_is_confirmed_and_sets_a_new_password() {
    let service = MailService::start().await;
    let state = start_with(service.config()).await;
    let (server, _) = signed_up(&state, "ana").await;
    run_sql(&state, "UPDATE members SET locale = 'en'").await;
    let post = async |path: &str, body: Value| server.post(path).json(&body).await;
    let wants =
        json!({ "rounds": true, "letters": true, "corrections": true, "invitations": true });
    assert_eq!(
        code(&post("/api/account/mail", wants.clone()).await).1,
        "no_email"
    );
    let ask = |address: &str, password: &str| json!({ "address": address, "password": password });
    for (body, why) in [
        (ask("ana@mail.test", "password2"), "wrong_password"),
        (ask("ana", "password1"), "email_address"),
    ] {
        assert_eq!(code(&post("/api/account/email", body).await).1, why);
    }
    post("/api/account/email", ask("ana@mail.test", "password1"))
        .await
        .assert_status_ok();
    let email = service.sent(1).await[0].clone();
    assert_eq!(email["to"], json!(["ana@mail.test"]));
    assert_eq!(email["from"], "Plume <plume@mail.test>");
    let account: Value = server.get("/api/account").await.json();
    assert_eq!(
        (&account["email"]["address"], &account["email"]["pending"]),
        (&Value::Null, &json!("ana@mail.test"))
    );

    // five guesses, and then not even the right one
    let confirm = "/api/account/email/confirm";
    for _ in 0..plume::email::MAX_TRIES {
        let resp = post(confirm, json!({ "code": "0000-0000" })).await;
        assert_eq!(code(&resp).1, "wrong_code");
    }
    let resp = post(confirm, json!({ "code": code_in(&email) })).await;
    assert_eq!(code(&resp).1, "wrong_code");
    post("/api/account/email", ask("ana@mail.test", "password1"))
        .await
        .assert_status_ok();
    let email = service.sent(2).await[1].clone();
    post(confirm, json!({ "code": code_in(&email) }))
        .await
        .assert_status_ok();
    post("/api/account/mail", wants).await.assert_status_ok();
    let account: Value = server.get("/api/account").await.json();
    assert_eq!(account["email"]["address"], "ana@mail.test");
    assert_eq!(account["email"]["letters"], true);

    // the answer is the same whether there is such a member
    let other = browser(&state);
    for username in ["nobody", "ana"] {
        let body = json!({ "username": username });
        let resp = other.post("/api/recover/email").json(&body).await;
        resp.assert_json(&json!({ "ok": true }));
    }
    let email = service.sent(3).await[2].clone();
    let text = email["text"].as_str().unwrap();
    assert!(text.contains("https://plume.test/plume/recover"), "{text}");
    let recover = json!({ "username": "ana", "code": code_in(&email), "password": "password9" });
    other
        .post("/api/recover")
        .json(&recover)
        .await
        .assert_status_ok();
    assert!(is_signed_in(&other).await && !is_signed_in(&server).await);

    // the service turns one down
    service.status.store(500, Ordering::SeqCst);
    let resp = other
        .post("/api/account/email")
        .json(&ask("new@mail.test", "password9"))
        .await;
    assert_eq!(code(&resp), (502, "email_not_sent".to_string()));
    let remove = json!({ "password": "password9" });
    let resp = other.post("/api/account/email/remove").json(&remove).await;
    resp.assert_status_ok();
    let account: Value = other.get("/api/account").await.json();
    assert_eq!(account["email"]["address"], Value::Null);
}

#[tokio::test]
async fn test_without_a_mail_service_there_is_no_email() {
    let state = start().await;
    let ana = Person::new(&state, "Ana").await;
    assert_eq!(ana.get("/api/me").await["email"], false);
    assert_eq!(ana.get("/api/account").await["email"], Value::Null);
    let ask = json!({ "address": "ana@mail.test", "password": "password1" });
    ana.refused("/api/account/email", ask, "email_off").await;
    let who = json!({ "username": "ana" });
    ana.refused("/api/recover/email", who, "email_off").await;
}

/// PLUME-28, PLUME-30
#[tokio::test]
async fn test_what_happens_is_emailed_to_who_wants_it() {
    let service = MailService::start().await;
    let state = start_with(service.config()).await;
    let p = pair(&state).await;
    run_sql(
        &state,
        "UPDATE members SET email = username || '@mail.test', mail_rounds = id = 1,
             mail_letters = id = 2, mail_corrections = id = 1, mail_invitations = id = 1,
             locale = CASE WHEN id = 1 THEN 'fr' ELSE 'en' END",
    )
    .await;
    let sweep = async || sweep::run(&state).await.unwrap();
    assert_eq!(sweep().await.mails, 0, "nothing from before");
    p.cleo.in_group(p.group, "start", json!({})).await;
    assert_eq!(sweep().await.mails, 1);
    let round = service.sent(1).await[0].clone();
    assert_eq!(round["to"], json!(["ana@mail.test"]));
    let said = format!("{} {}", round["subject"], round["text"]);
    for part in ["Les amis", "Ben", "https://plume.test/plume/group/1"] {
        assert!(said.contains(part), "{said}");
    }
    // in her language, with a way to stop them (RFC 8058)
    assert!(!said.contains("A new round"), "{said}");
    let stop = "https://plume.test/plume/unsubscribe/stop-ana";
    assert!(said.contains(stop));
    assert_eq!(
        round["headers"],
        json!({ "List-Unsubscribe": format!("<{stop}>"),
                "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" })
    );
    // only one a day about the same
    p.cleo.in_group(p.group, "start", json!({})).await;
    assert_eq!(sweep().await.mails, 0);

    // a letter that arrived, without a word of it
    p.ana.write(p.thread, "Un secret").await;
    assert_eq!(sweep().await.mails, 0);
    arrive(&state).await;
    assert_eq!(sweep().await.mails, 1);
    let mail = service.sent(2).await[1].clone();
    assert_eq!(mail["subject"], "A letter from Ana");
    assert_eq!(mail["to"], json!(["ben@mail.test"]));
    assert!(!mail.to_string().contains("secret"));

    // its corrections
    let id = p.ana.thread(p.thread).await["letters"][0]["id"].clone();
    let fix = json!({ "corrections": [{ "from": 0, "to": 2, "replacement": "Le" }] });
    p.ben.post(&format!("/api/letters/{id}/correct"), fix).await;
    assert_eq!(sweep().await.mails, 1);

    // the round ends in a day, and Ben hasn't written but doesn't want these
    p.ana.write(p.thread, "Encore").await;
    run_sql(
        &state,
        "UPDATE groups SET next_round = now() + interval '20 hours'",
    )
    .await;
    let swept = sweep().await;
    assert_eq!((swept.reminders, swept.mails), (1, 0));
    run_sql(&state, "UPDATE assignments SET reminded = NULL").await;
    run_sql(&state, "DELETE FROM letters WHERE deliver_at > now()").await;
    run_sql(
        &state,
        "UPDATE letters SET sent = now() - interval '9 days'",
    )
    .await;
    let swept = sweep().await;
    assert_eq!((swept.reminders, swept.mails), (2, 1));
    assert_eq!(sweep().await.reminders, 0, "once");

    // an invitation by username
    let dora = Person::new(&state, "Dora").await;
    let other = group_of(&state, &dora, &[]).await;
    dora.in_group(
        other,
        "invite",
        json!({ "username": "ana", "note": "Un mot" }),
    )
    .await;
    assert_eq!(sweep().await.mails, 1);
    let mail = service.sent(5).await[4].clone();
    assert!(mail["subject"].as_str().unwrap().contains("Dora"));

    // one click, by a mail service, which has no session
    let anyone = browser(&state);
    let resp = anyone
        .post("/unsubscribe/stop-ana")
        .add_header("sec-fetch-site", "cross-site")
        .form(&[("List-Unsubscribe", "One-Click")])
        .await;
    resp.assert_status_ok();
    assert_eq!(p.ana.get("/api/account").await["email"]["rounds"], false);
    let resp = anyone.post("/unsubscribe/none").await;
    assert_eq!(code(&resp).0, 404);
}

/// PLUME-28
#[tokio::test]
async fn test_what_was_queued_is_not_sent_to_who_stopped_it() {
    let service = MailService::start().await;
    let state = start_with(service.config()).await;
    let p = pair(&state).await;
    for stop in ["mail_rounds = false", "email = NULL", "suspended = now()"] {
        run_sql(
            &state,
            "UPDATE members SET email = username || '@mail.test', mail_rounds = true,
                 suspended = NULL",
        )
        .await;
        run_sql(&state, "DELETE FROM mails").await;
        p.cleo.in_group(p.group, "start", json!({})).await;
        assert_eq!(number(&state, "SELECT count(*) FROM mails").await, 2);
        let sql = format!("UPDATE members SET {stop}");
        sqlx::query(sqlx::AssertSqlSafe(sql))
            .execute(&state.db)
            .await
            .unwrap();
        assert_eq!(sweep::run(&state).await.unwrap().mails, 0, "{stop}");
        assert_eq!(number(&state, "SELECT count(*) FROM mails").await, 0);
        run_sql(&state, "UPDATE members SET suspended = NULL").await;
    }
    service.sent(0).await;
}

/// PLUME-40
#[tokio::test]
async fn test_notifications_leave_room_for_others() {
    let service = MailService::start().await;
    let config = Config {
        emails_a_day: 4,
        ..service.config()
    };
    let state = start_with(config).await;
    let p = pair(&state).await;
    let _dora = Person::new(&state, "Dora").await;
    run_sql(
        &state,
        "INSERT INTO memberships (group_id, member_id, role) VALUES (1, 4, 'member')",
    )
    .await;
    run_sql(
        &state,
        "UPDATE members SET email = username || '@mail.test', mail_rounds = true",
    )
    .await;
    p.cleo
        .in_group(p.group, "sit-out", json!({ "rounds": "no" }))
        .await;
    p.cleo.in_group(p.group, "start", json!({})).await;
    assert_eq!(number(&state, "SELECT count(*) FROM mails").await, 4);
    assert_eq!(sweep::run(&state).await.unwrap().mails, 3);
    assert_eq!(sweep::run(&state).await.unwrap().mails, 0);
    let who = json!({ "username": "ana" });
    browser(&state)
        .post("/api/recover/email")
        .json(&who)
        .await
        .assert_status_ok();
    service.sent(4).await;

    // one member has so many a day at most
    run_sql(&state, "DELETE FROM mails").await;
    sqlx::query(
        "INSERT INTO mails (member_id, kind, about) SELECT 1, 'letter', generate_series(1, $1)",
    )
    .bind(plume::mails::MEMBER_NOTICES_A_DAY)
    .execute(&state.db)
    .await
    .unwrap();
    p.cleo.in_group(p.group, "start", json!({})).await;
    let rounds = "SELECT count(*) FROM mails WHERE kind = 'round'";
    assert_eq!(number(&state, rounds).await, 3);
}

#[tokio::test]
async fn test_an_email_that_fails_is_tried_later() {
    let service = MailService::start().await;
    let state = start_with(service.config()).await;
    let p = pair(&state).await;
    run_sql(
        &state,
        "UPDATE members SET email = 'ana@mail.test', mail_rounds = true WHERE id = 1",
    )
    .await;
    p.cleo.in_group(p.group, "start", json!({})).await;
    service.status.store(500, Ordering::SeqCst);
    let sweep = async || sweep::run(&state).await.unwrap().mails;
    assert_eq!(sweep().await, 0);
    service.status.store(200, Ordering::SeqCst);
    assert_eq!(sweep().await, 0, "not again at once");
    service.sent(1).await;
    run_sql(
        &state,
        "UPDATE mails SET created = created - interval '31 minutes'",
    )
    .await;
    assert_eq!(sweep().await, 1);
    assert_eq!(sweep().await, 0);
    service.sent(2).await;
}

#[tokio::test]
async fn test_so_many_emails_go_out_a_day() {
    let service = MailService::start().await;
    let config = Config {
        emails_a_day: 4,
        ..service.config()
    };
    let state = start_with(config).await;
    let p = pair(&state).await;
    run_sql(
        &state,
        "UPDATE members SET email = username || '@mail.test', mail_rounds = true",
    )
    .await;
    // half of them may be codes
    let server = browser(&state);
    for username in ["ana", "ben", "cleo"] {
        let body = json!({ "username": username });
        let resp = server.post("/api/recover/email").json(&body).await;
        resp.assert_status_ok();
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    service.sent(2).await;
    // and the rest notifications
    p.cleo
        .in_group(p.group, "sit-out", json!({ "rounds": "no" }))
        .await;
    p.cleo.in_group(p.group, "start", json!({})).await;
    assert_eq!(sweep::run(&state).await.unwrap().mails, 2);
    assert_eq!(sweep::run(&state).await.unwrap().mails, 0);
    run_sql(&state, "UPDATE emails_sent SET at = at - interval '1 day'").await;
    assert_eq!(sweep::run(&state).await.unwrap().mails, 1);
}

#[tokio::test]
async fn test_the_operator_is_told_of_a_report_and_nothing_of_it() {
    let service = MailService::start().await;
    let state = start_with(service.config()).await;
    let p = pair(&state).await;
    let report = json!({ "kind": "member", "id": p.ben.id, "reason": "spam", "note": "Un secret" });
    let sweep = async || sweep::run(&state).await.unwrap();
    sweep().await;
    p.ana.post("/api/reports", report.clone()).await;
    sweep().await;
    let mail = service.sent(1).await[0].clone();
    assert_eq!(mail["to"], json!(["operator@mail.test"]));
    for word in ["Ben", "Ana", "secret", "spam"] {
        assert!(!mail.to_string().contains(word), "{mail}");
    }
    // once about each, and together those that come soon after
    for _ in 0..2 {
        p.ana.post("/api/reports", report.clone()).await;
        sweep().await;
    }
    service.sent(1).await;
    let later = "UPDATE emails_sent SET at = at - interval '3 hours'";
    run_sql(&state, later).await;
    sweep().await;
    service.sent(2).await;
    run_sql(&state, later).await;
    sweep().await;
    service.sent(2).await;
}
