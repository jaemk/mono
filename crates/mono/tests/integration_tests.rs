use axum::http::{header, StatusCode};
use axum_extra::extract::cookie::Cookie;
use axum_test::TestServer;
use mono::{app, CONFIG};

/// Build the full app using ephemeral config loaded from the current
/// environment (set by bin/test-db.sh during `make test`).
async fn get_server() -> TestServer {
    let workspace_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent() // crates/
        .unwrap()
        .parent() // workspace root
        .unwrap();
    std::env::set_current_dir(workspace_root).unwrap();

    let spot_state = spot::service::init(spot::Config::load())
        .await
        .expect("failed to initialize spot state");

    let paste_state = paste::service::init(paste::Config::load())
        .await
        .expect("failed to initialize paste state");

    let mapour_state = mapour::service::init(mapour::Config::load())
        .await
        .expect("failed to initialize mapour state");

    let komino_state = komino::service::init(komino::Config::load())
        .await
        .expect("failed to initialize komino state");

    let nod_state = nod::service::init(nod::Config::load())
        .await
        .expect("failed to initialize nod state");

    TestServer::new(app(
        spot_state,
        paste_state,
        Some(mapour_state),
        Some(komino_state),
        Some(nod_state),
    ))
}

#[tokio::test]
async fn test_status() {
    let server = get_server().await;
    let response = server.get("/status").await;
    response.assert_status_ok();
    response.assert_json(&serde_json::json!({
        "version": CONFIG.version,
        "ok": "ok"
    }));
}

#[tokio::test]
async fn test_robots_txt() {
    let server = get_server().await;
    let response = server.get("/robots.txt").await;
    response.assert_status_ok();
}

#[tokio::test]
async fn test_flip_spa_serves_on_both_routes() {
    let server = get_server().await;
    for path in ["/flip", "/flip/", "/flip/odds", "/flip/odds/"] {
        let response = server.get(path).await;
        response.assert_status_ok();
        response.assert_header(header::CONTENT_TYPE, "text/html");
        let body = response.text();
        assert!(body.contains("view-flip"), "{path} should serve the spa");
        assert!(body.contains("view-odds"), "{path} should serve the spa");
    }
}

#[tokio::test]
async fn test_flip_odds_default_is_fair() {
    let server = get_server().await;
    let response = server.get("/flip/api/odds").await;
    response.assert_status_ok();
    let body: serde_json::Value = response.json();
    assert_eq!(body["heads_pct"], 50);
    assert_eq!(body["step"], 10);
}

#[tokio::test]
async fn test_flip_returns_a_side() {
    let server = get_server().await;
    let response = server.post("/flip/api/flip").await;
    response.assert_status_ok();
    let result = response.json::<serde_json::Value>()["result"]
        .as_str()
        .expect("result should be a string")
        .to_string();
    assert!(result == "heads" || result == "tails", "got {result}");
}

/// Saving the odds hands back a persistent, unreadable cookie scoped to the
/// flip pages.
#[tokio::test]
async fn test_flip_odds_sets_a_persistent_cookie() {
    let server = get_server().await;
    let response = server
        .post("/flip/api/odds")
        .json(&serde_json::json!({"heads_pct": 70}))
        .await;
    response.assert_status_ok();
    assert_eq!(response.json::<serde_json::Value>()["heads_pct"], 70);

    let cookie = response.cookie("flip_odds");
    assert_eq!(cookie.value(), "70");
    assert_eq!(cookie.http_only(), Some(true));
    assert_eq!(cookie.path(), Some("/flip"));
    assert!(cookie.max_age().is_some(), "should outlive the session");
}

/// A browser holding the cookie gets its odds back and has its flips steered;
/// the same server flips fair for a browser without one.
#[tokio::test]
async fn test_flip_odds_follow_the_browser() {
    let mut server = get_server().await;
    server.save_cookies();

    server
        .post("/flip/api/odds")
        .json(&serde_json::json!({"heads_pct": 100}))
        .await
        .assert_status_ok();

    let response = server.get("/flip/api/odds").await;
    assert_eq!(response.json::<serde_json::Value>()["heads_pct"], 100);
    for _ in 0..20 {
        let response = server.post("/flip/api/flip").await;
        assert_eq!(response.json::<serde_json::Value>()["result"], "heads");
    }

    server
        .post("/flip/api/odds")
        .json(&serde_json::json!({"heads_pct": 0}))
        .await
        .assert_status_ok();
    for _ in 0..20 {
        let response = server.post("/flip/api/flip").await;
        assert_eq!(response.json::<serde_json::Value>()["result"], "tails");
    }

    // nothing was stored server side, so a fresh browser is still fair
    let fresh = get_server().await;
    assert_eq!(
        fresh
            .get("/flip/api/odds")
            .await
            .json::<serde_json::Value>()["heads_pct"],
        50
    );
}

/// The odds come out of the request's own cookie, so two browsers hitting the
/// same server don't see each other's.
#[tokio::test]
async fn test_flip_odds_are_per_browser() {
    let server = get_server().await;

    let rigged = server
        .get("/flip/api/odds")
        .add_cookie(Cookie::new("flip_odds", "100"))
        .await;
    assert_eq!(rigged.json::<serde_json::Value>()["heads_pct"], 100);

    let untouched = server.get("/flip/api/odds").await;
    assert_eq!(untouched.json::<serde_json::Value>()["heads_pct"], 50);
}

/// A hand edited cookie can't push the draw off the steps or out of range.
#[tokio::test]
async fn test_flip_tampered_cookie_falls_back_to_fair() {
    let server = get_server().await;
    for bad in ["abc", "55", "-10", "110"] {
        let response = server
            .get("/flip/api/odds")
            .add_cookie(Cookie::new("flip_odds", bad))
            .await;
        response.assert_status_ok();
        assert_eq!(response.json::<serde_json::Value>()["heads_pct"], 50);

        let response = server
            .post("/flip/api/flip")
            .add_cookie(Cookie::new("flip_odds", bad))
            .await;
        response.assert_status_ok();
    }
}

/// Naming and coloring the coin hands back a cookie alongside the normalized
/// values.
#[tokio::test]
async fn test_coin_customization_round_trips() {
    let mut server = get_server().await;
    server.save_cookies();

    let response = server
        .post("/flip/api/coin")
        .json(&serde_json::json!({
            "heads_name": "  yes  ",
            "tails_name": "no",
            "heads_color": "#112233",
            "tails_color": "#FFEE00",
        }))
        .await;
    response.assert_status_ok();
    let body: serde_json::Value = response.json();
    assert_eq!(body["heads"]["name"], "yes");
    assert_eq!(body["heads"]["color"], "#112233");
    assert_eq!(body["tails"]["color"], "#ffee00");
    // a dark face takes light text and a bright one takes dark text
    assert_eq!(body["heads"]["ink"], "#f4f2ef");
    assert_eq!(body["tails"]["ink"], "#241a04");

    let cookie = response.cookie("flip_coin");
    assert_eq!(cookie.http_only(), Some(true));
    assert_eq!(cookie.path(), Some("/flip"));
    assert!(cookie.max_age().is_some(), "should outlive the session");

    // the page comes back already wearing it, on both routes
    for path in ["/flip", "/flip/odds"] {
        let page = server.get(path).await;
        page.assert_status_ok();
        let html = page.text();
        assert!(
            html.contains("--heads-bg: #112233;"),
            "{path} misses the color"
        );
        assert!(html.contains("yes"), "{path} misses the heads name");
        assert!(html.contains("no"), "{path} misses the tails name");
    }
}

/// The names reach the odds page's own labels, not just the coin.
#[tokio::test]
async fn test_coin_names_label_the_odds_page() {
    let server = get_server().await;
    let coin = server
        .post("/flip/api/coin")
        .json(&serde_json::json!({
            "heads_name": "sun",
            "tails_name": "moon",
            "heads_color": "#112233",
            "tails_color": "#ffee00",
        }))
        .await
        .cookie("flip_coin");

    let page = server.get("/flip/odds").add_cookie(coin).await;
    page.assert_status_ok();
    let html = page.text();
    assert!(html.contains("id=\"odds-heads-label\">sun<"));
    assert!(html.contains("id=\"odds-tails-label\">moon<"));
}

#[tokio::test]
async fn test_coin_rejects_bad_names_and_colors() {
    let server = get_server().await;
    let cases = [
        serde_json::json!({"heads_name": "", "tails_name": "no", "heads_color": "#112233", "tails_color": "#ffee00"}),
        serde_json::json!({"heads_name": "seventeen chars!!", "tails_name": "no", "heads_color": "#112233", "tails_color": "#ffee00"}),
        serde_json::json!({"heads_name": "yes", "tails_name": "no", "heads_color": "red", "tails_color": "#ffee00"}),
        serde_json::json!({"heads_name": "yes", "tails_name": "no", "heads_color": "#112233", "tails_color": "#aabbcc; } body { display: none"}),
    ];
    for body in cases {
        let response = server.post("/flip/api/coin").json(&body).await;
        response.assert_status(StatusCode::BAD_REQUEST);
        assert_eq!(response.json::<serde_json::Value>()["code"], 400);
        // a rejected edit must not touch the browser's coin
        assert!(response.maybe_cookie("flip_coin").is_none());
    }
}

/// A hand edited coin cookie still renders a usable page.
#[tokio::test]
async fn test_tampered_coin_cookie_renders_defaults() {
    let server = get_server().await;
    let page = server
        .get("/flip")
        .add_cookie(Cookie::new("flip_coin", "not-base64!!"))
        .await;
    page.assert_status_ok();
    let html = page.text();
    assert!(html.contains("--heads-bg: #e0b354;"));
    assert!(html.contains("id=\"face-heads\">heads<"));
}

/// The two cookies are independent: rigging the odds leaves the coin's look
/// alone, and naming the coin leaves the odds alone.
#[tokio::test]
async fn test_coin_and_odds_cookies_coexist() {
    let mut server = get_server().await;
    server.save_cookies();

    server
        .post("/flip/api/odds")
        .json(&serde_json::json!({"heads_pct": 100}))
        .await
        .assert_status_ok();
    server
        .post("/flip/api/coin")
        .json(&serde_json::json!({
            "heads_name": "sun",
            "tails_name": "moon",
            "heads_color": "#112233",
            "tails_color": "#ffee00",
        }))
        .await
        .assert_status_ok();

    // odds survived the coin edit, and still steer the draw
    assert_eq!(
        server
            .get("/flip/api/odds")
            .await
            .json::<serde_json::Value>()["heads_pct"],
        100
    );
    for _ in 0..10 {
        let response = server.post("/flip/api/flip").await;
        assert_eq!(response.json::<serde_json::Value>()["result"], "heads");
    }
    // and the coin survived alongside it
    assert!(server
        .get("/flip")
        .await
        .text()
        .contains("id=\"face-heads\">sun<"));
}

#[tokio::test]
async fn test_flip_odds_rejects_off_step_values() {
    let server = get_server().await;
    for bad in [55, 101, -10] {
        let response = server
            .post("/flip/api/odds")
            .json(&serde_json::json!({"heads_pct": bad}))
            .await;
        response.assert_status(StatusCode::BAD_REQUEST);
        assert_eq!(response.json::<serde_json::Value>()["code"], 400);
        // a rejected update must not touch the browser's cookie
        assert!(response.maybe_cookie("flip_odds").is_none());
    }
}

#[tokio::test]
async fn test_not_found() {
    let server = get_server().await;
    let response = server.get("/some-random-path").await;
    response.assert_status(StatusCode::NOT_FOUND);
    response.assert_json(&serde_json::json!({
        "code": 404,
        "message": "NOT_FOUND"
    }));
}

#[tokio::test]
async fn test_homepage_host() {
    let server = get_server().await;
    let response = server
        .get("/")
        .add_header(header::HOST, "kominick.com")
        .await;
    response.assert_status_ok();
    response.assert_header(header::CONTENT_TYPE, "text/html");
    let text = response.text();
    for section in [
        "about",
        "projects",
        "sites",
        "technology",
        "experience",
        "education",
    ] {
        assert!(text.contains(&format!("id=\"{section}\"")), "{section}");
        assert!(
            text.contains(&format!("href=\"#{section}\"")),
            "{section} nav"
        );
    }
    for site in [
        "https://kominick.com/komino",
        "https://kominick.com/tick",
        "https://kominick.com/santa-run/2026",
        "https://kominick.com/flip",
        "https://spotie.app",
        "https://outside.kominick.com",
        "https://ip.kominick.com",
    ] {
        assert!(text.contains(&format!("href=\"{site}\"")), "{site}");
    }
    // paste is private, so the homepage does not advertise it
    assert!(!text.contains("paste.kominick.com"));
    // entries that pass an org and dates show them
    assert!(text.contains("Senior Design"));
    assert!(text.contains("2013 to 2015"));
    assert!(text.contains("Magna Cum Laude"));
}

#[tokio::test]
async fn test_ugh_host_index_text() {
    let server = get_server().await;
    let response = server
        .get("/")
        .add_header(header::HOST, "ugh.kominick.com")
        .await;
    response.assert_status_ok();
    assert!(response.text().contains("business days left"));
}

#[tokio::test]
async fn test_ip_host() {
    let server = get_server().await;
    let response = server
        .get("/")
        .add_header(header::HOST, "ip.kominick.com")
        .add_header("fly-client-ip", "1.2.3.4")
        .await;
    response.assert_status_ok();
    assert_eq!(response.text(), "1.2.3.4\n");
}

#[tokio::test]
async fn test_spotie_host() {
    let server = get_server().await;
    let response = server.get("/").add_header(header::HOST, "spotie.app").await;
    response.assert_status(StatusCode::TEMPORARY_REDIRECT);
    response.assert_header(header::LOCATION, "/spot");

    let response = server.get("/spot").await;
    response.assert_status_ok();
    assert!(response.text().contains("Sign in with Spotify"));

    server
        .get("/favicon.ico")
        .add_header(header::HOST, "spotie.app")
        .await
        .assert_status_ok();
}

#[tokio::test]
async fn test_mapour_host_redirect() {
    let server = get_server().await;
    let response = server.get("/").add_header(header::HOST, "mapour.org").await;
    response.assert_status(StatusCode::TEMPORARY_REDIRECT);
    response.assert_header(header::LOCATION, "/mapour");
}

#[tokio::test]
async fn test_mapour_app_serves() {
    let server = get_server().await;
    let response = server.get("/mapour").await;
    response.assert_status_ok();
    assert!(response.text().contains("mapour"));
}

#[tokio::test]
async fn test_komino_app_serves() {
    let server = get_server().await;
    let response = server.get("/komino").await;
    response.assert_status_ok();
    assert!(response.text().contains("komino"));

    let response = server.get("/komino/").await;
    response.assert_status(StatusCode::PERMANENT_REDIRECT);
    assert_eq!(response.header("location"), "/komino");
}

#[tokio::test]
async fn test_nod_app_serves() {
    let server = get_server().await;
    let response = server.get("/nod").await;
    response.assert_status_ok();
    assert!(response.text().contains("nod"));
    response.assert_header("x-robots-tag", "noindex");

    let response = server.get("/nod/").await;
    response.assert_status(StatusCode::PERMANENT_REDIRECT);
    assert_eq!(response.header("location"), "/nod");

    server
        .get("/nod/api/me")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);

    // agents look for how to connect at the site's root
    for path in NOD_WELL_KNOWN {
        server.get(path).await.assert_status_ok();
    }
    server
        .post("/nod/mcp")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
}

const NOD_WELL_KNOWN: [&str; 4] = [
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-authorization-server/nod/mcp",
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/nod/mcp",
];

#[tokio::test]
async fn test_tick_app_serves() {
    let server = get_server().await;
    let response = server.get("/tick").await;
    response.assert_status_ok();
    assert!(response.text().contains("<title>tick</title>"));

    let response = server.get("/tick/").await;
    response.assert_status(StatusCode::PERMANENT_REDIRECT);
    assert_eq!(response.header("location"), "/tick");

    let response = server.get("/tick/static/detector.js").await;
    response.assert_status_ok();
    assert!(response.text().contains("createDetector"));
}

#[tokio::test]
async fn test_santa_run_app_serves() {
    let server = get_server().await;
    let response = server.get("/santa-run/2026").await;
    response.assert_status_ok();
    assert!(response
        .text()
        .contains("<title>CRFD Santa Run Interactive Route Map"));

    let response = server.get("/santa-run/2026/").await;
    response.assert_status(StatusCode::PERMANENT_REDIRECT);
    assert_eq!(response.header("location"), "/santa-run/2026");

    for path in ["/santa-run", "/santa-run/"] {
        let response = server.get(path).await;
        response.assert_status(StatusCode::TEMPORARY_REDIRECT);
        assert_eq!(response.header("location"), "/santa-run/2026");
    }
}

/// What a site logs is dropped in production unless `LOG_LEVEL` names it.
#[test]
fn test_production_logs_what_the_sites_it_enables_say() {
    let fly = include_str!("../../../fly.toml");
    let vars: Vec<(&str, &str)> = fly
        .lines()
        .filter_map(|line| line.split_once(" = "))
        .map(|(name, value)| (name.trim(), value.trim().trim_matches('"')))
        .collect();
    let levels = vars
        .iter()
        .find(|(name, _)| *name == "LOG_LEVEL")
        .unwrap()
        .1;
    let enabled: Vec<String> = vars
        .iter()
        .filter(|(_, value)| *value == "true")
        .filter_map(|(name, _)| name.strip_suffix("_ENABLED"))
        .map(str::to_lowercase)
        .collect();
    assert!(enabled.contains(&"nod".to_string()), "{enabled:?}");
    for site in enabled {
        let level = format!("{site}=info");
        assert!(levels.split(',').any(|l| l == level), "{site}: {levels}");
    }
}

/// With mapour disabled (state None) the router is not mounted and the rest
/// of the app still works.
#[tokio::test]
async fn test_mapour_disabled() {
    let workspace_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap();
    std::env::set_current_dir(workspace_root).unwrap();

    let spot_state = spot::service::init(spot::Config::load())
        .await
        .expect("failed to initialize spot state");
    let paste_state = paste::service::init(paste::Config::load())
        .await
        .expect("failed to initialize paste state");
    let server = TestServer::new(app(spot_state, paste_state, None, None, None));

    server
        .get("/mapour")
        .await
        .assert_status(StatusCode::NOT_FOUND);
    server
        .get("/komino")
        .await
        .assert_status(StatusCode::NOT_FOUND);
    server
        .get("/nod")
        .await
        .assert_status(StatusCode::NOT_FOUND);
    for path in NOD_WELL_KNOWN {
        server.get(path).await.assert_status(StatusCode::NOT_FOUND);
    }
    server.get("/status").await.assert_status_ok();
}

#[tokio::test]
async fn test_git_redirect() {
    let server = get_server().await;
    let response = server
        .get("/some-repo")
        .add_header(header::HOST, "git.jaemk.me")
        .await;
    response.assert_status(StatusCode::TEMPORARY_REDIRECT);
    response.assert_header(header::LOCATION, "https://github.com/jaemk/some-repo");
}

#[tokio::test]
async fn test_favicon_ugh() {
    let server = get_server().await;
    let response = server
        .get("/favicon.ico")
        .add_header(header::HOST, "ugh.kominick.com")
        .await;
    response.assert_status_ok();
}

#[tokio::test]
async fn test_favicon_default() {
    let server = get_server().await;
    let response = server
        .get("/favicon.ico")
        .add_header(header::HOST, "kominick.com")
        .await;
    response.assert_status_ok();
}

#[tokio::test]
async fn test_static_css() {
    let server = get_server().await;
    let response = server.get("/static/css/site.css").await;
    response.assert_status_ok();
    response.assert_header(header::CONTENT_TYPE, "text/css");
}

#[tokio::test]
async fn test_default_host_behavior() {
    let server = get_server().await;
    let response = server
        .get("/")
        .add_header(header::HOST, "unknown.com")
        .await;
    response.assert_status_ok();
    response.assert_header(header::CONTENT_TYPE, "text/html");
}

#[tokio::test]
async fn test_outside_host() {
    let server = get_server().await;
    let response = server
        .get("/")
        .add_header(header::HOST, "outside.kominick.com")
        .await;
    // This might fail if network is not available, but let's see.
    // In the real environment it might fail with "Something went wrong..."
    response.assert_status_ok();
}
