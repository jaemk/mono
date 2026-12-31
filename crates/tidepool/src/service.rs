use axum::{
    http::{header, HeaderValue},
    routing::get,
    Router,
};
use std::{sync::Arc, time::Duration};
use tower_http::{services::ServeDir, set_header::SetResponseHeaderLayer};

use crate::{britain::Coastal, checkpoints, readings, Config, Resources, State};

/// The page. Its simulation is built from `crates/tidepool-sim` by `make tidepool-wasm`.
const PAGE: &str = "static/tidepool";

const CONNECTIONS: u32 = 3;
const STATEMENT: Duration = Duration::from_secs(5);
const SOURCE: Duration = Duration::from_secs(15);

pub async fn init(config: Config) -> common::Result<State> {
    let db = common::db::init_pool_timed(&config.database_url, CONNECTIONS, STATEMENT)?;
    let client = || {
        reqwest::Client::builder()
            .user_agent("tidepool-web")
            .timeout(SOURCE)
    };
    Ok(Arc::new(Resources {
        config,
        db,
        http: client().build()?,
        coastal: Coastal::new(client())?,
    }))
}

/// Begins the background work, which needs the database.
pub fn start(state: &State) {
    readings::init(state.clone());
    checkpoints::init(state.clone());
}

/// The page's files, and its api when there is a `state`.
pub fn router(state: Option<State>) -> Router {
    let own = state.map_or_else(Router::new, |state| {
        Router::new()
            .route("/api/pool", get(checkpoints::pool))
            .route("/api/checkpoints/{place}/{from}", get(checkpoints::state))
            .route("/api/inputs", get(readings::inputs))
            .layer(SetResponseHeaderLayer::if_not_present(
                header::CACHE_CONTROL,
                HeaderValue::from_static("no-store"),
            ))
            .with_state(state)
    });
    own.fallback_service(ServeDir::new(PAGE))
}
