use axum::http::{header, HeaderValue, Method, StatusCode};
use axum_test::TestServer;
use paste::{service, Config, State};

fn set_workspace_root() {
    let workspace_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap();
    std::env::set_current_dir(workspace_root).ok();
}

const TOKEN_HEADER: &str = paste::handlers::WRITE_TOKEN_HEADER;
const KEY_HEADER: &str = paste::handlers::ENCRYPTION_KEY_HEADER;
const TEST_TOKEN: &str = "test write token";

/// Initialise the paste service returning both the TestServer and the shared
/// State (needed for DB/S3 cleanup between tests).
async fn get_server() -> (TestServer, State) {
    get_server_with_token(Some(TEST_TOKEN)).await
}

/// A create request carrying the write token.
fn create(server: &TestServer) -> axum_test::TestRequest {
    server.post("/new").add_header(TOKEN_HEADER, TEST_TOKEN)
}

async fn get_server_with_token(token: Option<&str>) -> (TestServer, State) {
    set_workspace_root();
    let mut config = Config::load();
    config.database_url = common::test_utils::own_database(&config.database_url);
    config.write_token = token.map(String::from);
    get_server_with(config).await
}

async fn get_server_with(config: Config) -> (TestServer, State) {
    let state = service::init(config)
        .await
        .expect("failed to initialize paste state");
    service::start(&state);
    let router = service::router(state.clone()).with_state(state.clone());
    (TestServer::new(router), state)
}

/// Wipe paste DB rows and their S3 objects.  Called at the **start** of every
/// DB-touching test so that prior-test debris is removed even after a panic.
async fn setup(state: &State) {
    paste::test_utils::clean_paste_db(&state.db, &state.s3, &state.config).await;
}

/// Returns `true` (and prints a message) when S3 credentials are absent.
fn skip_if_no_s3() -> bool {
    let has_creds = std::env::var("AWS_ACCESS_KEY_ID")
        .map(|v| !v.is_empty())
        .unwrap_or(false);
    if !has_creds {
        eprintln!("Skipping test: AWS_ACCESS_KEY_ID not set (S3 integration required)");
    }
    !has_creds
}
// ---------------------------------------------------------------------------
// Non-DB / non-S3 tests
// ---------------------------------------------------------------------------

#[tokio::test]
async fn test_status() {
    let (server, state) = get_server().await;
    let response = server.get("/status").await;
    response.assert_status_ok();
    let body: serde_json::Value = response.json();
    assert_eq!(body["hash"], state.config.version);
}

#[tokio::test]
async fn test_home_returns_html() {
    let (server, _state) = get_server().await;
    let response = server.get("/").await;
    response.assert_status_ok();
    assert!(response.text().contains("html"));
}

#[tokio::test]
async fn test_new_paste_too_large_returns_413() {
    // This test never reaches S3 (size check happens first) — no guard needed.
    let (server, _state) = get_server().await;
    let big_body = "x".repeat(2 * 1_000_001);
    let response = create(&server).text(big_body).await;
    response.assert_status(StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(
        response.json::<serde_json::Value>()["error"],
        "Upload too large"
    );
}

#[tokio::test]
async fn test_new_paste_needs_the_write_token() {
    // rejected before the body is stored, so no S3 guard needed
    let (server, _state) = get_server().await;
    for given in [None, Some("wrong phrase"), Some("")] {
        let mut req = server.method(Method::POST, "/new");
        if let Some(t) = given {
            req = req.add_header(TOKEN_HEADER, t);
        }
        let response = req.text("hello").await;
        response.assert_status(StatusCode::UNAUTHORIZED);
        assert_eq!(
            response.json::<serde_json::Value>()["error"],
            "write_token_required",
            "{given:?}"
        );
    }
    // even an oversized body is refused for the token first
    let response = server
        .method(Method::POST, "/new")
        .text("x".repeat(2 * 1_000_001))
        .await;
    response.assert_status(StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_without_a_configured_token_nothing_can_be_created() {
    let (server, _state) = get_server_with_token(None).await;
    for given in ["", "test write token", "anything"] {
        server
            .method(Method::POST, "/new")
            .add_header(TOKEN_HEADER, given)
            .text("hello")
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
        server
            .get("/token")
            .add_header(TOKEN_HEADER, given)
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
    }
}

#[tokio::test]
async fn test_token_check_answers_for_the_page() {
    let (server, _state) = get_server().await;
    server
        .get("/token")
        .add_header(TOKEN_HEADER, TEST_TOKEN)
        .await
        .assert_status(StatusCode::NO_CONTENT);
    // surrounding whitespace from typing is ignored
    server
        .get("/token")
        .add_header(TOKEN_HEADER, format!("  {TEST_TOKEN} "))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    server
        .get("/token")
        .add_header(TOKEN_HEADER, "test write")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    server
        .get("/token")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn test_cors_allows_the_token_header() {
    let (server, _state) = get_server().await;
    let response = server
        .method(Method::OPTIONS, "/new")
        .add_header("origin", "https://example.com")
        .add_header("access-control-request-method", "POST")
        .add_header("access-control-request-headers", TOKEN_HEADER)
        .await;
    let allowed = response
        .header("access-control-allow-headers")
        .to_str()
        .unwrap()
        .to_lowercase();
    assert!(allowed.contains(TOKEN_HEADER), "{allowed}");
}

#[tokio::test]
async fn test_editor_page_has_the_token_prompt() {
    let (server, _state) = get_server().await;
    let text = server.get("/").await.text();
    // a new paste asks for the token as soon as the page opens
    assert!(text.contains("id=\"token-dialog\""));
    assert!(text.contains("data-open-on-load"));
}

#[tokio::test]
async fn test_fetch_paste_json_not_found() {
    let (server, _state) = get_server().await;
    let response = server.get("/json/definitely-does-not-exist-xyz999").await;
    response.assert_status(StatusCode::NOT_FOUND);
    assert_eq!(
        response.json::<serde_json::Value>()["error"],
        "Paste not found"
    );
}

#[tokio::test]
async fn test_fetch_paste_raw_not_found() {
    let (server, _state) = get_server().await;
    let response = server.get("/raw/definitely-does-not-exist-xyz998").await;
    response.assert_status(StatusCode::NOT_FOUND);
    assert_eq!(
        response.json::<serde_json::Value>()["error"],
        "Paste not found"
    );
}

#[tokio::test]
async fn test_view_paste_html_not_found_says_so() {
    let (server, _state) = get_server().await;
    let response = server.get("/definitely-does-not-exist-xyz997").await;
    response.assert_status(StatusCode::NOT_FOUND);
    let text = response.text();
    assert!(text.contains("There is no paste here"));
    assert!(text.contains("href=\"/paste\""), "a way to start a new one");
    assert!(!text.contains("id=\"token-dialog\""));
}

#[tokio::test]
async fn test_a_key_that_cant_be_read_is_refused() {
    // not taken for no key, which would save the paste unlocked
    let bad = HeaderValue::from_bytes(b"caf\xe9").unwrap();
    let (server, _state) = get_server().await;
    for request in [
        create(&server).text("secret"),
        server.get("/ptzyx"),
        server.get("/raw/ptzyx"),
        server.get("/json/ptzyx"),
    ] {
        let response = request.add_header(KEY_HEADER, bad.clone()).await;
        response.assert_status(StatusCode::BAD_REQUEST);
        assert_eq!(
            response.json::<serde_json::Value>()["error"],
            "bad_encryption_key"
        );
    }
}

#[tokio::test]
async fn test_an_address_can_only_try_so_many_keys() {
    let (server, _state) = get_server().await;
    let read = |path: &str, address: &str, key: Option<&str>| {
        let request = server
            .get(path)
            .add_header(common::auth::CLIENT_IP_HEADER, address);
        match key {
            Some(key) => request.add_header(KEY_HEADER, key),
            None => request,
        }
    };
    let (here, elsewhere) = ("203.0.113.7", "203.0.113.8");
    for _ in 0..common::auth::AUTH_BURST as usize {
        read("/json/ptzyx", here, Some("guess"))
            .await
            .assert_status(StatusCode::NOT_FOUND);
    }
    // one may come back while this asks, so more than one is tried
    let mut refused = 0;
    for _ in 0..5 {
        let answer = read("/json/ptzyx", here, Some("guess")).await;
        if answer.status_code() == StatusCode::TOO_MANY_REQUESTS {
            refused += 1;
            let body: serde_json::Value = answer.json();
            assert_eq!(body["error"], "too_many_keys");
            let page = read("/ptzyx", here, Some("guess")).await;
            page.assert_status(StatusCode::TOO_MANY_REQUESTS);
            assert!(page.text().contains("Too many keys were tried."));
        }
    }
    assert!(refused > 0);
    // without a key there is nothing to guess, and others are not held up
    for (address, key) in [(here, None), (elsewhere, Some("guess"))] {
        read("/json/ptzyx", address, key)
            .await
            .assert_status(StatusCode::NOT_FOUND);
    }
}

#[tokio::test]
async fn test_pages_find_their_script_and_styles() {
    let (server, _state) = get_server().await;
    let text = server.get("/").await.text();
    assert!(text.starts_with("<!doctype html>"));
    for path in [
        "/static/app.js",
        "/static/app.css",
        "/static/js/ace-editor/ace.js",
        "/favicon.ico",
    ] {
        assert!(text.contains(&format!("\"/paste{path}\"")), "{path}");
        server.get(path).await.assert_status_ok();
    }
}

// ---------------------------------------------------------------------------
// S3-backed paste tests (require AWS credentials)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn test_new_paste_returns_key() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let response = create(&server).text("hello, world").await;
    response.assert_status_ok();
    let body: serde_json::Value = response.json();
    assert_eq!(body["message"], "success");
    assert!(!body["key"].as_str().unwrap_or("").is_empty());
    setup(&state).await;
}

#[tokio::test]
async fn test_new_paste_with_content_type_query() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let response = create(&server)
        .add_query_params([("type", "rust")])
        .text("fn main() {}")
        .await;
    response.assert_status_ok();
    let key = response.json::<serde_json::Value>()["key"]
        .as_str()
        .unwrap()
        .to_string();
    let fetch = server.get(&format!("/json/{}", key)).await;
    fetch.assert_status_ok();
    assert_eq!(
        fetch.json::<serde_json::Value>()["paste"]["content_type"],
        "rust"
    );
    setup(&state).await;
}

#[tokio::test]
async fn test_fetch_paste_json() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let create = create(&server).text("test content").await;
    create.assert_status_ok();
    let key = create.json::<serde_json::Value>()["key"]
        .as_str()
        .unwrap()
        .to_string();
    let fetch = server.get(&format!("/json/{}", key)).await;
    fetch.assert_status_ok();
    let body: serde_json::Value = fetch.json();
    assert_eq!(body["paste"]["content"], "test content");
    assert_eq!(body["paste"]["key"], key);
    setup(&state).await;
}

#[tokio::test]
async fn test_fetch_paste_raw() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let create = create(&server).text("raw content here").await;
    create.assert_status_ok();
    let key = create.json::<serde_json::Value>()["key"]
        .as_str()
        .unwrap()
        .to_string();
    let fetch = server.get(&format!("/raw/{}", key)).await;
    fetch.assert_status_ok();
    assert_eq!(fetch.text(), "raw content here");
    setup(&state).await;
}

#[tokio::test]
async fn test_view_paste_html() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let create = create(&server).text("html test content").await;
    create.assert_status_ok();
    let key = create.json::<serde_json::Value>()["key"]
        .as_str()
        .unwrap()
        .to_string();
    let view = server.get(&format!("/{}", key)).await;
    view.assert_status_ok();
    let text = view.text();
    // the parser drops the newline after <pre>, so the paste starts after it
    assert!(text.contains("<pre id=\"editor\">\nhtml test content</pre>"));
    assert!(
        !text.contains("data-open-on-load"),
        "reading needs no token"
    );
    setup(&state).await;
}

/// The seconds from now until the page of `key` says that its paste expires.
async fn seconds_left(server: &TestServer, key: &str) -> i64 {
    let text = server.get(&format!("/{key}")).await.text();
    let (_, rest) = text
        .split_once("id=\"expires\" datetime=\"")
        .expect("the page says until when");
    let at: jiff::Timestamp = rest.split_once('"').unwrap().0.parse().unwrap();
    at.duration_since(jiff::Timestamp::now()).as_secs()
}

const DAY: i64 = 24 * 60 * 60;

/// Make a paste as old as if it had been saved `seconds` ago.
async fn age(state: &State, key: &str, seconds: i64) {
    sqlx::query(
        "UPDATE pastes SET date_created = date_created - $1 * INTERVAL '1 second' WHERE key = $2",
    )
    .bind(seconds)
    .bind(key)
    .execute(&state.db)
    .await
    .unwrap();
}

#[tokio::test]
async fn test_a_paste_is_kept_30_days_at_most() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    for (ttl, kept) in [
        (None, 30 * DAY),
        (Some(DAY), DAY),
        (Some(30 * DAY), 30 * DAY),
        (Some(31 * DAY), 30 * DAY),
        (Some(u32::MAX.into()), 30 * DAY),
    ] {
        let mut request = create(&server);
        if let Some(ttl) = ttl {
            request = request.add_query_params([("ttl_seconds", ttl)]);
        }
        let created = request.text("kept a while").await;
        created.assert_status_ok();
        let body: serde_json::Value = created.json();
        let left = seconds_left(&server, body["key"].as_str().unwrap()).await;
        assert!((kept - 60..=kept).contains(&left), "{ttl:?}: {left}");
    }
    setup(&state).await;
}

#[tokio::test]
async fn test_reading_a_paste_does_not_keep_it_longer() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let key = saved(&server, "read every day").await;
    age(&state, &key, 30 * DAY - 60).await;
    assert!((0..=60).contains(&seconds_left(&server, &key).await));
    server.get(&format!("/raw/{key}")).await.assert_status_ok();

    age(&state, &key, 60).await;
    for path in ["", "raw/", "json/"] {
        server
            .get(&format!("/{path}{key}"))
            .await
            .assert_status(StatusCode::NOT_FOUND);
    }
    // it is deleted with its text
    assert!(!paste::models::Paste::exists(&state.db, &key).await.unwrap());
    let text = paste::storage::get_object(&state.s3, &state.config.s3_bucket, &key).await;
    assert!(text.unwrap().is_none());
    setup(&state).await;
}

#[tokio::test]
async fn test_the_sweep_goes_by_when_a_paste_was_saved() {
    set_workspace_root();
    let mut config = Config::load();
    config.database_url = common::test_utils::own_database(&config.database_url);
    // not started, as its own sweep would take them first
    let state = service::init(config).await.unwrap();
    setup(&state).await;
    for (key, saved, read, ttl) in [
        ("old-and-read", 31, 0, None),
        ("old", 31, 31, None),
        ("young", 29, 29, None),
        ("young-and-over", 2, 0, Some(1)),
        ("young-and-not-over", 2, 2, Some(3)),
    ] {
        sqlx::query(
            "INSERT INTO pastes (key, storage_uri, content_type, date_created, date_viewed, exp_date)
             SELECT $1, $1, 'text', saved, now() - $3 * INTERVAL '1 day', saved + $4 * INTERVAL '1 day'
             FROM (SELECT now() - $2 * INTERVAL '1 day' AS saved) AS paste",
        )
        .bind(key)
        .bind(saved)
        .bind(read)
        .bind(ttl)
        .execute(&state.db)
        .await
        .unwrap();
    }
    let (queue, mut queued) = tokio::sync::mpsc::channel(10);
    let now = jiff::Timestamp::now();
    let cutoff = now - jiff::SignedDuration::from_secs(state.config.max_paste_age_seconds);
    let count =
        paste::models::Paste::queue_outdated_for_deletion(&state.db, &queue, cutoff, now).await;
    assert_eq!(count.unwrap(), 3);
    drop(queue);
    let mut keys = Vec::new();
    while let Some(request) = queued.recv().await {
        keys.push(request.storage_uri);
    }
    keys.sort();
    assert_eq!(keys, ["old", "old-and-read", "young-and-over"]);
    // these have no text in the store to delete
    sqlx::query("TRUNCATE pastes")
        .execute(&state.db)
        .await
        .unwrap();
}

/// Save `content` and return its key.
async fn saved(server: &TestServer, content: &str) -> String {
    let created = create(server).text(content).await;
    created.assert_status_ok();
    created.json::<serde_json::Value>()["key"]
        .as_str()
        .unwrap()
        .to_string()
}

#[tokio::test]
async fn test_an_empty_paste_opens_as_a_paste() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let key = saved(&server, "").await;
    let text = server.get(&format!("/{key}")).await.text();
    assert!(text.contains("id=\"edit-paste\""));
    assert!(!text.contains("data-open-on-load"));
    setup(&state).await;
}

#[tokio::test]
async fn test_raw_is_never_sniffed_as_html() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let key = saved(&server, "<script>alert(1)</script>").await;
    let raw = server.get(&format!("/raw/{key}")).await;
    raw.assert_status_ok();
    raw.assert_header(header::CONTENT_TYPE, "text/plain; charset=utf-8");
    raw.assert_header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    let page = server.get(&format!("/{key}")).await.text();
    assert!(!page.contains("<script>alert(1)"));
    setup(&state).await;
}

#[tokio::test]
async fn test_a_paste_whose_content_is_gone_is_missing() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let key = saved(&server, "short lived").await;
    paste::storage::delete_object(&state.s3, &state.config.s3_bucket, &key)
        .await
        .unwrap();
    for path in ["", "raw/", "json/"] {
        server
            .get(&format!("/{path}{key}"))
            .await
            .assert_status(StatusCode::NOT_FOUND);
    }
    setup(&state).await;
}

#[tokio::test]
async fn test_a_store_that_fails_is_not_a_missing_paste() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let key = saved(&server, "still here").await;
    let mut config = state.config.clone();
    config.s3_bucket = "no-such-bucket-here".to_string();
    let (broken, _state) = get_server_with(config).await;
    for path in ["", "raw/", "json/"] {
        broken
            .get(&format!("/{path}{key}"))
            .await
            .assert_status(StatusCode::INTERNAL_SERVER_ERROR);
    }
    let text = broken.get(&format!("/{key}")).await.text();
    assert!(text.contains("This paste didn&#39;t load"), "{text}");
    setup(&state).await;
}

#[tokio::test]
async fn test_encrypted_paste_fetch_json_with_correct_key() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let create = create(&server)
        .add_header("x-paste-encryption-key", "my-secret-password")
        .text("secret content")
        .await;
    create.assert_status_ok();
    let key = create.json::<serde_json::Value>()["key"]
        .as_str()
        .unwrap()
        .to_string();
    let fetch = server
        .get(&format!("/json/{}", key))
        .add_header("x-paste-encryption-key", "my-secret-password")
        .await;
    fetch.assert_status_ok();
    assert_eq!(
        fetch.json::<serde_json::Value>()["paste"]["content"],
        "secret content"
    );
    setup(&state).await;
}

#[tokio::test]
async fn test_encrypted_paste_json_without_key_returns_404() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let create = create(&server)
        .add_header("x-paste-encryption-key", "my-secret-password")
        .text("hidden content")
        .await;
    create.assert_status_ok();
    let key = create.json::<serde_json::Value>()["key"]
        .as_str()
        .unwrap()
        .to_string();
    server
        .get(&format!("/json/{}", key))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    setup(&state).await;
}

#[tokio::test]
async fn test_encrypted_paste_raw_without_key_returns_400() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let create = create(&server)
        .add_header("x-paste-encryption-key", "my-secret-password")
        .text("hidden raw content")
        .await;
    create.assert_status_ok();
    let key = create.json::<serde_json::Value>()["key"]
        .as_str()
        .unwrap()
        .to_string();
    let fetch = server.get(&format!("/raw/{}", key)).await;
    fetch.assert_status(StatusCode::BAD_REQUEST);
    assert_eq!(
        fetch.json::<serde_json::Value>()["error"],
        "decryption_key_required"
    );
    setup(&state).await;
}

#[tokio::test]
async fn test_encrypted_paste_raw_with_wrong_key_returns_404() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let create = create(&server)
        .add_header("x-paste-encryption-key", "correct-password")
        .text("hidden raw content 2")
        .await;
    create.assert_status_ok();
    let key = create.json::<serde_json::Value>()["key"]
        .as_str()
        .unwrap()
        .to_string();
    let fetch = server
        .get(&format!("/raw/{}", key))
        .add_header("x-paste-encryption-key", "wrong-password")
        .await;
    fetch.assert_status(StatusCode::NOT_FOUND);
    setup(&state).await;
}

#[tokio::test]
async fn test_encrypted_paste_html_without_key_shows_placeholder() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let create = create(&server)
        .add_header("x-paste-encryption-key", "my-html-password")
        .text("secret html content")
        .await;
    create.assert_status_ok();
    let key = create.json::<serde_json::Value>()["key"]
        .as_str()
        .unwrap()
        .to_string();
    let view = server.get(&format!("/{}", key)).await;
    view.assert_status_ok();
    let text = view.text();
    assert!(text.contains("id=\"unlock-form\""), "asks for the key");
    assert!(!text.contains("data-wrong-key"));
    assert!(
        !text.contains("secret html content"),
        "should not expose content"
    );
    // a wrong key says so instead of opening the page for a new paste
    let wrong = server
        .post(&format!("/{}", key))
        .json(&serde_json::json!({ "encryption_key": "something else" }))
        .await;
    wrong.assert_status_ok();
    let text = wrong.text();
    assert!(text.contains("id=\"unlock-form\"") && text.contains("data-wrong-key"));
    setup(&state).await;
}

#[tokio::test]
async fn test_view_paste_html_post_with_enc_key_in_body() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let create = create(&server)
        .add_header("x-paste-encryption-key", "body-key-password")
        .text("body key content")
        .await;
    create.assert_status_ok();
    let key = create.json::<serde_json::Value>()["key"]
        .as_str()
        .unwrap()
        .to_string();
    let view = server
        .post(&format!("/{}", key))
        .json(&serde_json::json!({ "encryption_key": "body-key-password" }))
        .await;
    view.assert_status_ok();
    assert!(view.text().contains("body key content"));
    setup(&state).await;
}

#[tokio::test]
async fn test_paste_zero_ttl_expired_on_fetch() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let create = create(&server)
        .add_query_params([("ttl_seconds", "0")])
        .text("ephemeral content")
        .await;
    create.assert_status_ok();
    let key = create.json::<serde_json::Value>()["key"]
        .as_str()
        .unwrap()
        .to_string();
    server
        .get(&format!("/json/{}", key))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    setup(&state).await;
}

#[tokio::test]
async fn test_paste_future_ttl_is_accessible() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let create = create(&server)
        .add_query_params([("ttl_seconds", "3600")])
        .text("not yet expired")
        .await;
    create.assert_status_ok();
    let key = create.json::<serde_json::Value>()["key"]
        .as_str()
        .unwrap()
        .to_string();
    let fetch = server.get(&format!("/json/{}", key)).await;
    fetch.assert_status_ok();
    assert_eq!(
        fetch.json::<serde_json::Value>()["paste"]["content"],
        "not yet expired"
    );
    let text = server.get(&format!("/{}", key)).await.text();
    assert!(text.contains("id=\"expires\" datetime=\"20"));
    setup(&state).await;
}

#[tokio::test]
async fn test_fetch_paste_json_response_shape() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let create = create(&server)
        .add_query_params([("type", "python")])
        .text("print(\"hi\")")
        .await;
    create.assert_status_ok();
    let key = create.json::<serde_json::Value>()["key"]
        .as_str()
        .unwrap()
        .to_string();
    let fetch = server.get(&format!("/json/{}", key)).await;
    fetch.assert_status_ok();
    let body = fetch.json::<serde_json::Value>();
    assert_eq!(body["paste"]["content"], "print(\"hi\")");
    assert_eq!(body["paste"]["content_type"], "python");
    assert_eq!(body["paste"]["key"], key);
    setup(&state).await;
}

// ---------------------------------------------------------------------------
// Direct model / DB tests (no HTTP layer)
// ---------------------------------------------------------------------------

#[tokio::test]
async fn test_paste_exists_returns_false_on_empty_db() {
    if skip_if_no_s3() {
        return;
    }
    let (_server, state) = get_server().await;
    setup(&state).await;
    let exists = paste::models::Paste::exists(&state.db, "no-such-key")
        .await
        .expect("exists query should not fail");
    assert!(!exists, "fresh DB should have no pastes");
}

#[tokio::test]
async fn test_paste_exists_returns_true_after_insert() {
    if skip_if_no_s3() {
        return;
    }
    let (server, state) = get_server().await;
    setup(&state).await;
    let create = create(&server).text("exists check").await;
    create.assert_status_ok();
    let key = create.json::<serde_json::Value>()["key"]
        .as_str()
        .unwrap()
        .to_string();
    let exists = paste::models::Paste::exists(&state.db, &key)
        .await
        .expect("exists query should not fail");
    assert!(exists, "paste should exist after creation");
    setup(&state).await;
}
