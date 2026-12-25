//! santa-run: a static page per year's santa run. The server only serves the
//! page and its reviewed routes (SANTA-1, SANTA-2).

use axum::{response::Redirect, routing::get, Router};
use tower_http::services::ServeFile;

/// The year `/santa-run` sends visitors to.
pub const CURRENT_YEAR: &str = "2026";

pub fn router<S>() -> Router<S>
where
    S: Clone + Send + Sync + 'static,
{
    Router::new()
        .route(
            "/",
            get(|| async { Redirect::temporary(&format!("/santa-run/{CURRENT_YEAR}")) }),
        )
        .route_service(
            "/2026",
            ServeFile::new("crates/santa-run/assets/2026/index.html"),
        )
        .route_service(
            "/2026/page.css",
            ServeFile::new("crates/santa-run/assets/2026/page.css"),
        )
        .route_service(
            "/2026/routes.json",
            ServeFile::new("crates/santa-run/assets/2026/routes.json"),
        )
        .route(
            "/2026/",
            get(|| async { Redirect::permanent("/santa-run/2026") }),
        )
}
