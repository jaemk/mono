use axum::{
    http::{header, HeaderValue},
    routing::get,
    Router,
};
use std::{sync::Arc, time::Duration};
use tower_http::{services::ServeDir, set_header::SetResponseHeaderLayer};

use crate::{hours, Config, Resources, State};

/// The page's files.
const PAGE: &str = "static/herring";

const CONNECTIONS: u32 = 2;
const STATEMENT: Duration = Duration::from_secs(5);
const SOURCE: Duration = Duration::from_secs(20);

pub async fn init(config: Config) -> common::Result<State> {
    let db = common::db::init_pool_timed(&config.database_url, CONNECTIONS, STATEMENT)?;
    let http = reqwest::Client::builder()
        .user_agent("kominick.com")
        .timeout(SOURCE)
        .build()?;
    Ok(Arc::new(Resources { config, db, http }))
}

/// Begins the background work, which needs the database.
pub fn start(state: &State) {
    hours::init(state.clone());
}

/// The page's files, and its api when there is a `state`.
pub fn router(state: Option<State>) -> Router {
    let own = state.map_or_else(Router::new, |state| {
        Router::new()
            .route("/api/hours/{year}", get(hours::year))
            .layer(SetResponseHeaderLayer::if_not_present(
                header::CACHE_CONTROL,
                HeaderValue::from_static("no-store"),
            ))
            .with_state(state)
    });
    own.fallback_service(ServeDir::new(PAGE))
}
