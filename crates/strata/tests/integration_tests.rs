//! Drives the site against a fake GitHub (spec/strata.md).

use axum::{
    body::{Body, Bytes},
    extract::{Form, Path, State as AxumState},
    http::{header, HeaderMap, Request, StatusCode, Uri},
    response::{IntoResponse, Redirect, Response},
    routing::{delete, get, post},
    Json, Router,
};
use axum_test::{TestResponse, TestServer};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use strata::{pack::PACK_LIMIT, service, Config};
use tower::ServiceExt;

const ORIGIN: &str = "http://strata.example";
const HEAD: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TAG: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

/// What the fake was asked, and how it answers.
#[derive(Default)]
struct Fake {
    asked: Vec<(String, Value)>,
    login: String,
    /// How long the token of a sign in works.
    expires_in: i64,
    /// What it says to every read.
    refuse: Option<StatusCode>,
    /// Installations of the app the user can use.
    installations: u64,
    /// Where it is.
    url: String,
}
type GitHub = Arc<Mutex<Fake>>;

async fn token(
    AxumState(fake): AxumState<GitHub>,
    Form(form): Form<HashMap<String, String>>,
) -> Json<Value> {
    let refreshed = form.contains_key("refresh_token");
    (fake.lock().unwrap().asked).push(("token".into(), json!(form)));
    if refreshed {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let expires_in = fake.lock().unwrap().expires_in;
    // An OAuth app's token does not expire, and has no refresh token.
    if form["client_id"] == "Ov1.wide" {
        return Json(json!({ "access_token": "wide", "scope": "repo", "token_type": "bearer" }));
    }
    Json(match (form.get("code").map(String::as_str), refreshed) {
        (_, true) => {
            json!({ "access_token": "second", "expires_in": 28800, "refresh_token": "r2" })
        }
        (Some("good"), _) => {
            json!({ "access_token": "first", "expires_in": expires_in, "refresh_token": "r1" })
        }
        _ => json!({ "error": "bad_verification_code" }),
    })
}

async fn revoke(
    AxumState(fake): AxumState<GitHub>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> StatusCode {
    let revoked = json!({ "as": id, "token": body["access_token"] });
    (fake.lock().unwrap().asked).push(("revoke".into(), revoked));
    StatusCode::NO_CONTENT
}

/// The API's reads.
async fn api(AxumState(fake): AxumState<GitHub>, headers: HeaderMap, uri: Uri) -> Response {
    let mut fake = fake.lock().unwrap();
    let by = headers[header::AUTHORIZATION].to_str().unwrap();
    let read = json!({ "at": uri.to_string(), "by": by });
    fake.asked.push(("api".into(), read));
    if let Some(status) = fake.refuse {
        return (status, Json(json!({ "message": "no" }))).into_response();
    }
    let repo = |name: &str, pushed: &str| {
        json!({
            "full_name": name, "private": name.ends_with("secret"), "pushed_at": pushed,
            "html_url": format!("https://github.com/{name}"), "description": "not passed on",
        })
    };
    let some = |repos: Vec<Value>| Json(json!({ "repositories": repos })).into_response();
    match uri.path() {
        "/user" => Json(json!({ "login": fake.login })).into_response(),
        "/user/repos" => Json(json!([repo("ann/own", "2026-12-01T00:00:00Z")])).into_response(),
        "/user/installations" => {
            let ids: Vec<Value> = (1..=fake.installations)
                .map(|id| json!({ "id": id }))
                .collect();
            Json(json!({ "total_count": ids.len(), "installations": ids })).into_response()
        }
        "/user/installations/1/repositories" => match uri.query() {
            // A whole page, so there may be another.
            Some("per_page=100&page=1") => some(vec![repo("o/old", "2026-01-01T00:00:00Z"); 100]),
            _ => some(vec![repo("o/secret", "2026-12-24T00:00:00Z")]),
        },
        "/user/installations/2/repositories" => {
            let said = json!({ "message": "Resource protected by organization SAML enforcement." });
            (StatusCode::FORBIDDEN, Json(said)).into_response()
        }
        "/user/installations/3/repositories" => some(vec![repo("p/mid", "2026-06-01T00:00:00Z")]),
        "/repos/o/new" | "/repositories/7" => {
            Json(repo("o/new", "2026-12-24T00:00:00Z")).into_response()
        }
        "/repos/o/empty" => Json(repo("o/empty", "2026-12-24T00:00:00Z")).into_response(),
        "/repos/o/renamed" => {
            Redirect::permanent(&format!("{}/repositories/7", fake.url)).into_response()
        }
        // The same address, by another name.
        "/repos/o/astray" => {
            let elsewhere = fake.url.replace("127.0.0.1", "localhost");
            Redirect::permanent(&format!("{elsewhere}/repositories/7")).into_response()
        }
        _ => (
            StatusCode::NOT_FOUND,
            Json(json!({ "message": "Not Found" })),
        )
            .into_response(),
    }
}

fn line(text: &str) -> String {
    format!("{:04x}{text}\n", text.len() + 5)
}

/// Git's own protocol.
async fn git(
    AxumState(fake): AxumState<GitHub>,
    Path((owner, repo)): Path<(String, String)>,
    headers: HeaderMap,
    body: String,
) -> Response {
    assert_eq!(headers["git-protocol"], "version=2");
    let by = headers[header::AUTHORIZATION].to_str().unwrap();
    let refs = body.contains("command=ls-refs");
    let read = json!({ "repo": format!("{owner}/{repo}"), "by": by, "body": body });
    (fake.lock().unwrap().asked).push(("git".into(), read));
    match (repo.as_str(), refs) {
        ("empty.git", true) => "0000".into_response(),
        (_, true) => [
            line(&format!("{HEAD} HEAD symref-target:refs/heads/main")),
            line(&format!("{HEAD} refs/tags/v1.0")),
            line(&format!("{TAG} refs/tags/v2.0 peeled:{HEAD}")),
            "0000".to_owned(),
        ]
        .concat()
        .into_response(),
        ("large.git", _) => vec![0; PACK_LIMIT + 1].into_response(),
        ("gone.git", _) => StatusCode::UNAUTHORIZED.into_response(),
        _ => "000dpackfile\nthe pack".into_response(),
    }
}

fn config(origin: &str) -> Config {
    Config {
        enabled: true,
        origin: origin.into(),
        client_id: "Iv1.test".into(),
        client_secret: "secret".into(),
        oauth_client_id: String::new(),
        oauth_client_secret: String::new(),
        app_slug: "strata-test".into(),
        session_key: "k".repeat(32),
        allowed_users: Vec::new(),
        github_url: String::new(),
        api_url: String::new(),
    }
}

async fn routes_with(mut config: Config) -> (Router, GitHub) {
    // The page's files are found from the workspace, as they are in production.
    let workspace = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    std::env::set_current_dir(workspace).unwrap();

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let github = GitHub::new(Mutex::new(Fake {
        login: "Ann".into(),
        expires_in: 28800,
        installations: 1,
        url: url.clone(),
        ..Default::default()
    }));
    let fake = Router::new()
        .route("/login/oauth/access_token", post(token))
        .route("/applications/{id}/token", delete(revoke))
        .route("/{owner}/{repo}/git-upload-pack", post(git))
        .fallback(get(api))
        .with_state(github.clone());
    tokio::spawn(async { axum::serve(listener, fake).await.unwrap() });
    config.github_url = url.clone();
    config.api_url = url;
    let state = service::init(config).ok().unwrap();
    (service::router(state), github)
}

async fn site_with(config: Config) -> (TestServer, GitHub) {
    let (routes, github) = routes_with(config).await;
    let mut server = TestServer::new(routes);
    server.save_cookies();
    (server, github)
}

async fn site() -> (TestServer, GitHub) {
    site_with(config(ORIGIN)).await
}

fn location(response: &TestResponse) -> String {
    response.header("location").to_str().unwrap().to_owned()
}

/// The query of the GitHub page `/login` goes to.
async fn login(server: &TestServer, with: &str, next: &str) -> HashMap<String, String> {
    let to = (server.get("/login").add_query_param("with", with)).add_query_param("next", next);
    let response = to.await;
    response.assert_status(StatusCode::SEE_OTHER);
    let url = reqwest::Url::parse(&location(&response)).unwrap();
    assert_eq!(url.path(), "/login/oauth/authorize");
    url.query_pairs().into_owned().collect()
}

async fn callback(server: &TestServer, code: &str, state: &str) -> TestResponse {
    let back = server.get("/callback").add_query_param("code", code);
    back.add_query_param("state", state).await
}

async fn sign_in(server: &TestServer) {
    let sent = login(server, "app", "/").await;
    let back = callback(server, "good", &sent["state"]).await;
    back.assert_status(StatusCode::SEE_OTHER);
}

fn asked(github: &GitHub, what: &str) -> Vec<Value> {
    let fake = github.lock().unwrap();
    let of = fake.asked.iter().filter(|(asked, _)| asked == what);
    of.map(|(_, with)| with.clone()).collect()
}

/// Whether `response` is a refusal of this kind, in words.
fn assert_refused(response: &TestResponse, status: StatusCode, kind: &str) {
    response.assert_status(status);
    let said: Value = response.json();
    assert_eq!(said["kind"], kind);
    assert!(said["error"].as_str().unwrap().ends_with('.'), "{said}");
}

/// STRATA-2
#[test]
fn a_site_missing_a_setting_does_not_start() {
    assert!(service::init(config(ORIGIN)).is_ok());
    type Change = fn(&mut Config);
    let without: [(&str, Change); 3] = [
        ("CLIENT_ID", |c| c.client_id.clear()),
        ("CLIENT_SECRET", |c| c.client_secret.clear()),
        ("SESSION_KEY", |c| c.session_key = "short".into()),
    ];
    for (name, change) in without {
        let mut config = config(ORIGIN);
        change(&mut config);
        let said = service::init(config).err().unwrap();
        assert!(said.contains(name), "{said}");
    }
}

/// STRATA-1, STRATA-3
#[tokio::test]
async fn anyone_gets_the_page_and_its_examples() {
    let (server, github) = site().await;
    for (path, kind) in [
        ("/", "text/html"),
        ("/app.js", "text/javascript"),
        ("/strata.wasm", "application/wasm"),
        ("/data/index.json", "application/json"),
    ] {
        let response = server.get(path).await;
        response.assert_status_ok();
        assert_eq!(response.header("content-type"), kind, "{path}");
        assert_eq!(response.header("cache-control"), "no-cache", "{path}");
        let policy = response.header("content-security-policy");
        let own = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval';";
        assert!(policy.to_str().unwrap().starts_with(own), "{path}");
        assert_eq!(response.header("referrer-policy"), "no-referrer");
        assert_eq!(response.header("x-content-type-options"), "nosniff");
    }
    let examples: Vec<String> = server.get("/data/index.json").await.json();
    assert!(!examples.is_empty());
    for example in examples {
        let section = server.get(&format!("/data/{example}.json")).await;
        section.assert_status_ok();
        assert_eq!(section.json::<Value>()["name"], json!(example));
    }

    let me = server.get("/api/me").await;
    me.assert_json(&json!({ "wider": false }));
    assert_eq!(me.header("cache-control"), "private, no-store");
    let pack = format!("/api/pack/o/new/{HEAD}");
    for path in ["/api/repos", "/api/repo/o/new", &pack] {
        let refused = server.get(path).await;
        assert_refused(&refused, StatusCode::UNAUTHORIZED, "signed_out");
    }
    assert!(github.lock().unwrap().asked.is_empty());
}

/// STRATA-4
#[tokio::test]
async fn signing_in_goes_to_github_and_back_to_the_page() {
    let (server, github) = site().await;
    let sent = login(&server, "app", "/?repo=o%2Fnew").await;
    assert_eq!(sent["client_id"], "Iv1.test");
    assert_eq!(sent["redirect_uri"], format!("{ORIGIN}/callback"));
    assert_eq!(sent["code_challenge_method"], "S256");
    assert!(!sent.contains_key("scope"));

    let back = callback(&server, "good", &sent["state"]).await;
    back.assert_status(StatusCode::SEE_OTHER);
    assert_eq!(location(&back), "/?repo=o%2Fnew");
    let exchanged = &asked(&github, "token")[0];
    assert_eq!(exchanged["client_secret"], "secret");
    let verifier = exchanged["code_verifier"].as_str().unwrap();
    let challenge = URL_SAFE_NO_PAD.encode(common::crypto::sha256(verifier.as_bytes()));
    assert_eq!(sent["code_challenge"], challenge);

    let me: Value = server.get("/api/me").await.json();
    assert_eq!((&me["login"], &me["wide"]), (&json!("Ann"), &json!(false)));
    let choose = me["install"].as_str().unwrap();
    assert!(choose.ends_with("/apps/strata-test/installations/new"));

    // Used once: coming back to it, as with the browser's back button, is no failure while
    // signed in.
    let again = callback(&server, "good", &sent["state"]).await;
    assert_eq!(location(&again), "/");
    assert_eq!(asked(&github, "token").len(), 1);
}

/// STRATA-4
#[tokio::test]
async fn an_answer_to_another_sign_in_is_refused() {
    let (server, github) = site().await;
    let refused = callback(&server, "good", "x").await;
    refused.assert_status_bad_request();
    login(&server, "app", "/").await;
    let refused = callback(&server, "good", "x").await;
    refused.assert_status_bad_request();
    assert!(asked(&github, "token").is_empty());

    let sent = login(&server, "app", "/").await;
    let refused = callback(&server, "bad", &sent["state"]).await;
    refused.assert_status(StatusCode::BAD_GATEWAY);
    assert_eq!(refused.header("content-type"), "text/html; charset=utf-8");
    assert!(server
        .get("/api/me")
        .await
        .json::<Value>()
        .get("login")
        .is_none());
}

/// STRATA-5
#[tokio::test]
async fn the_session_cookie_is_the_hosts_own_and_holds_no_readable_token() {
    let (server, _) = site_with(config("https://strata.example")).await;
    let sent = login(&server, "app", "/").await;
    let back = callback(&server, "good", &sent["state"]).await;
    let cookies: Vec<String> = back
        .headers()
        .get_all("set-cookie")
        .iter()
        .map(|cookie| cookie.to_str().unwrap().to_owned())
        .collect();
    let session = cookies
        .iter()
        .find(|cookie| cookie.starts_with("__Host-strata="))
        .unwrap();
    for flag in ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"] {
        assert!(session.contains(flag), "{session}");
    }
    assert!(!session.contains("Domain"));
    let value = session.split([';', '=']).nth(1).unwrap();
    let bytes = STANDARD.decode(value).unwrap_or_default();
    for held in [value.as_bytes(), &bytes] {
        assert!(!held.windows(5).any(|part| part == b"first"));
    }
}

/// STRATA-5
#[tokio::test]
async fn only_the_listed_logins_sign_in_when_there_is_a_list() {
    let mut listed = config(ORIGIN);
    listed.allowed_users = vec!["bo".into()];
    let (server, github) = site_with(listed).await;
    let sent = login(&server, "app", "/").await;
    let refused = callback(&server, "good", &sent["state"]).await;
    refused.assert_status_forbidden();
    let revoked = json!({ "as": "Iv1.test", "token": "first" });
    assert_eq!(asked(&github, "revoke"), [revoked]);
    let me: Value = server.get("/api/me").await.json();
    assert!(me.get("login").is_none());
}

/// STRATA-6
#[tokio::test]
async fn an_expired_token_is_refreshed_once_for_requests_sent_together() {
    let (server, github) = site().await;
    github.lock().unwrap().expires_in = 1;
    sign_in(&server).await;
    let (a, b) = tokio::join!(server.get("/api/repos"), server.get("/api/repo/o/new"));
    a.assert_status_ok();
    b.assert_status_ok();
    let used = asked(&github, "token");
    let refreshes = used.iter().filter(|form| form["refresh_token"] == "r1");
    assert_eq!(refreshes.count(), 1);
    let last = asked(&github, "api").pop().unwrap();
    assert_eq!(last["by"], "Bearer second");
}

/// STRATA-6
#[tokio::test]
async fn a_token_github_no_longer_takes_signs_out() {
    let (server, github) = site().await;
    sign_in(&server).await;
    github.lock().unwrap().refuse = Some(StatusCode::UNAUTHORIZED);
    let refused = server.get("/api/repos").await;
    assert_refused(&refused, StatusCode::UNAUTHORIZED, "signed_out");
    let me: Value = server.get("/api/me").await.json();
    assert!(me.get("login").is_none());
}

/// STRATA-7
#[tokio::test]
async fn without_an_installation_signing_in_goes_to_install_it() {
    let (server, github) = site().await;
    github.lock().unwrap().installations = 0;
    let sent = login(&server, "app", "/").await;
    let back = callback(&server, "good", &sent["state"]).await;
    assert!(location(&back).ends_with("/apps/strata-test/installations/new"));
    // One who asked for a repo goes back to it.
    let sent = login(&server, "app", "/?repo=o%2Fnew").await;
    let back = callback(&server, "good", &sent["state"]).await;
    assert_eq!(location(&back), "/?repo=o%2Fnew");
}

/// STRATA-8
#[tokio::test]
async fn signing_in_with_oauth_reaches_the_users_own_repos() {
    // Not offered, it is the usual sign in.
    let (server, _) = site().await;
    let sent = login(&server, "oauth", "/").await;
    assert_eq!(sent["client_id"], "Iv1.test");

    let mut wider = config(ORIGIN);
    wider.oauth_client_id = "Ov1.wide".into();
    wider.oauth_client_secret = "secret too".into();
    let (server, github) = site_with(wider).await;
    let me = server.get("/api/me").await;
    me.assert_json(&json!({ "wider": true }));
    let sent = login(&server, "oauth", "/").await;
    assert_eq!((&*sent["client_id"], &*sent["scope"]), ("Ov1.wide", "repo"));
    let back = callback(&server, "good", &sent["state"]).await;
    assert_eq!(location(&back), "/");
    let repos = server.get("/api/repos").await;
    repos.assert_json(&json!([{ "name": "ann/own", "private": false }]));
    let out = server.post("/logout").add_header("origin", ORIGIN).await;
    out.assert_status(StatusCode::NO_CONTENT);
    let revoked = json!({ "as": "Ov1.wide", "token": "wide" });
    assert_eq!(asked(&github, "revoke"), [revoked]);
}

/// STRATA-9
#[tokio::test]
async fn the_repos_the_app_is_on_are_listed_the_last_pushed_first() {
    let (server, github) = site().await;
    github.lock().unwrap().installations = 3;
    sign_in(&server).await;
    let repos: Vec<Value> = server.get("/api/repos").await.json();
    // The second installation is refused, which leaves the others.
    assert_eq!(repos.len(), 102);
    assert_eq!(repos[0], json!({ "name": "o/secret", "private": true }));
    assert_eq!(repos[1], json!({ "name": "p/mid", "private": false }));
    assert_eq!(repos[2]["name"], "o/old");
}

/// STRATA-9
#[tokio::test]
async fn a_refusal_is_said_when_there_is_nothing_else_to_list() {
    let (server, github) = site().await;
    sign_in(&server).await;
    github.lock().unwrap().refuse = Some(StatusCode::TOO_MANY_REQUESTS);
    let refused = server.get("/api/repos").await;
    assert_refused(&refused, StatusCode::TOO_MANY_REQUESTS, "rate_limited");
}

/// STRATA-10
#[tokio::test]
async fn a_repo_is_read_where_it_is_now() {
    let (server, github) = site().await;
    sign_in(&server).await;
    let about = json!({
        "repo": "o/new", "name": "new", "url": "https://github.com/o/new",
        "head": HEAD, "tags": [[HEAD, "v1.0"], [HEAD, "v2.0"]],
    });
    server.get("/api/repo/o/new").await.assert_json(&about);
    server.get("/api/repo/o/renamed").await.assert_json(&about);
    let empty = server.get("/api/repo/o/empty").await;
    assert_refused(&empty, StatusCode::NOT_FOUND, "empty");
    for path in ["/api/repo/o/none", "/api/repo/o/a%2Fb", "/api/repo/../user"] {
        let refused = server.get(path).await;
        refused.assert_status_not_found();
    }

    // The token is not taken anywhere else.
    let astray = server.get("/api/repo/o/astray").await;
    astray.assert_status(StatusCode::BAD_GATEWAY);
    let last = asked(&github, "api").pop().unwrap();
    assert_eq!(last["at"], "/repos/o/astray");
}

/// STRATA-10
#[tokio::test]
async fn a_pack_is_asked_for_in_the_servers_own_words_and_passed_on() {
    let (server, github) = site().await;
    sign_in(&server).await;
    let pack = server
        .get(&format!("/api/pack/o/new/{HEAD}"))
        .add_header("accept-encoding", "gzip")
        .await;
    pack.assert_status_ok();
    assert_eq!(pack.header("content-type"), "application/octet-stream");
    assert!(pack.maybe_header("content-encoding").is_none());
    assert_eq!(pack.as_bytes(), &Bytes::from("000dpackfile\nthe pack"));

    let body = [
        line("command=fetch"),
        "0001".into(),
        line("no-progress"),
        line("ofs-delta"),
        line("filter blob:limit=524288"),
        line(&format!("want {HEAD}")),
        line("done"),
        "0000".into(),
    ]
    .concat();
    let by = format!("Basic {}", STANDARD.encode("x-access-token:first"));
    let read = json!({ "repo": "o/new.git", "by": by, "body": body });
    assert_eq!(asked(&github, "git"), [read]);

    // What is not a commit's id goes no further.
    let short = &HEAD[1..];
    let upper = HEAD.to_uppercase();
    for id in [short, &upper, "HEAD", &format!("{short}%0A")] {
        let refused = server.get(&format!("/api/pack/o/new/{id}")).await;
        refused.assert_status_not_found();
    }
    assert_eq!(asked(&github, "git").len(), 1);
    let gone = server.get(&format!("/api/pack/o/gone/{HEAD}")).await;
    assert_refused(&gone, StatusCode::NOT_FOUND, "not_found");
}

/// STRATA-12
#[tokio::test]
async fn a_pack_over_the_limit_is_cut_off() {
    let (routes, _) = routes_with(config(ORIGIN)).await;
    let mut server = TestServer::new(routes.clone());
    server.save_cookies();
    let sent = login(&server, "app", "/").await;
    let back = callback(&server, "good", &sent["state"]).await;
    let cookies: Vec<&str> = (back.headers().get_all("set-cookie").iter())
        .filter_map(|cookie| cookie.to_str().unwrap().split(';').next())
        .collect();
    let request = Request::get(format!("/api/pack/o/large/{HEAD}"))
        .header("cookie", cookies.join("; "))
        .body(Body::empty())
        .unwrap();
    let response = routes.oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let read = axum::body::to_bytes(response.into_body(), usize::MAX).await;
    assert!(read.is_err());
}

/// STRATA-12
#[tokio::test]
async fn packs_are_counted_for_each_login() {
    let (server, _) = site().await;
    sign_in(&server).await;
    let path = format!("/api/pack/o/new/{HEAD}");
    for _ in 0..12 {
        server.get(&path).await.assert_status_ok();
    }
    let refused = server.get(&path).await;
    assert_refused(&refused, StatusCode::TOO_MANY_REQUESTS, "rate_limited");
    server.get("/api/repos").await.assert_status_ok();
}

/// STRATA-11
#[tokio::test]
async fn signing_out_ends_the_token_and_only_from_the_site() {
    let (server, github) = site().await;
    sign_in(&server).await;
    server.post("/logout").await.assert_status_forbidden();
    let elsewhere = server.post("/logout").add_header("origin", "https://x.y");
    elsewhere.await.assert_status_forbidden();
    assert!(asked(&github, "revoke").is_empty());

    let out = server.post("/logout").add_header("origin", ORIGIN).await;
    out.assert_status(StatusCode::NO_CONTENT);
    let revoked = json!({ "as": "Iv1.test", "token": "first" });
    assert_eq!(asked(&github, "revoke"), [revoked]);
    let me: Value = server.get("/api/me").await.json();
    assert!(me.get("login").is_none());
}
