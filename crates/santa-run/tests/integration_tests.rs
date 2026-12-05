use axum::http::{header, StatusCode};
use axum::Router;
use axum_test::TestServer;

/// Serve the santa-run router nested the way mono mounts it. The asset paths
/// are relative to the workspace root.
fn get_server() -> TestServer {
    let workspace_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent() // crates/
        .unwrap()
        .parent() // workspace root
        .unwrap();
    std::env::set_current_dir(workspace_root).unwrap();
    TestServer::new(Router::new().nest("/santa-run", santa_run::router()))
}

#[tokio::test]
async fn test_2026_serves_the_page() {
    let server = get_server();
    let response = server.get("/santa-run/2026").await;
    response.assert_status_ok();
    assert!(response
        .header(header::CONTENT_TYPE)
        .to_str()
        .unwrap()
        .starts_with("text/html"));
    assert!(response
        .text()
        .contains("<title>CRFD Santa Run Interactive Route Map"));
}

#[tokio::test]
async fn test_2026_serves_the_reviewed_routes() {
    let server = get_server();
    let response = server.get("/santa-run/2026/routes.json").await;
    response.assert_status_ok();
    assert!(response
        .header(header::CONTENT_TYPE)
        .to_str()
        .unwrap()
        .starts_with("application/json"));
    let body: serde_json::Value = response.json();
    // the page only uses the file when every run has a drawable route
    for run in ["1", "2", "3", "4", "5"] {
        let coords = body["routes"][run]["coords"].as_array().unwrap();
        assert!(coords.len() >= 2, "run {run} has {} points", coords.len());
    }
}

#[tokio::test]
async fn test_redirects() {
    let server = get_server();
    let response = server.get("/santa-run").await;
    response.assert_status(StatusCode::TEMPORARY_REDIRECT);
    assert_eq!(response.header("location"), "/santa-run/2026");

    let response = server.get("/santa-run/2026/").await;
    response.assert_status(StatusCode::PERMANENT_REDIRECT);
    assert_eq!(response.header("location"), "/santa-run/2026");
}

#[tokio::test]
async fn test_unknown_paths_are_not_found() {
    let server = get_server();
    for path in [
        "/santa-run/2025",
        "/santa-run/2026/x",
        "/santa-run/static/x",
    ] {
        let response = server.get(path).expect_failure().await;
        response.assert_status(StatusCode::NOT_FOUND);
    }
}
