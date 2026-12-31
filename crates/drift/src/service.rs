use axum::{
    http::{header, HeaderValue},
    routing::{get, post},
    Router,
};
use std::{sync::Arc, time::Duration};
use tower_http::{services::ServeDir, set_header::SetResponseHeaderLayer};

use crate::{cells, flow, views, work, Clock, Config, Resources, State};

/// The page's files.
const PAGE: &str = "static/drift";

const CONNECTIONS: u32 = 6;
const STATEMENT: Duration = Duration::from_secs(10);
const SOURCE: Duration = Duration::from_secs(20);

pub async fn init(config: Config) -> common::Result<State> {
    init_with(config, Arc::new(jiff::Timestamp::now)).await
}

/// The same with a clock of its own, which tests move.
pub async fn init_with(config: Config, clock: Clock) -> common::Result<State> {
    let db = common::db::init_pool_timed(&config.database_url, CONNECTIONS, STATEMENT)?;
    // no name of the project and nothing of a person goes to the services that are asked
    let http = reqwest::Client::builder()
        .user_agent("web-client/1.0")
        .timeout(SOURCE)
        .build()?;
    Ok(Arc::new(Resources {
        config,
        db,
        http,
        clock,
        store: cells::Store::default(),
        sea: Default::default(),
        forecasting: Default::default(),
        tracks: Default::default(),
        flowing: Default::default(),
        flow_retry: Default::default(),
    }))
}

/// Begins the background work, which needs the database: the fleet, then the hour's work.
pub fn start(state: &State) {
    let state = state.clone();
    common::trace::spawn(async move {
        match state.import_fleet().await {
            Ok(0) => {}
            Ok(n) => tracing::info!("drift: {n} bottles of the fleet are in the sea"),
            Err(e) => tracing::error!("drift could not import its fleet: {e}"),
        }
        work::run(state);
    });
}

/// The page's files, and its api when there is a `state`.
pub fn router(state: Option<State>) -> Router {
    let own = state.map_or_else(Router::new, |state| {
        Router::new()
            .route("/api/sea", get(views::sea))
            .route("/api/bottles/{id}", get(views::bottle))
            .route("/api/bottles/{id}/forecast", get(views::forecast))
            .route("/api/bottles", post(views::drop_bottle))
            .route("/api/tracks", get(views::tracks))
            .route("/api/preview", get(views::preview))
            .route("/api/flow", get(flow::flow))
            .route("/api/words", get(views::words))
            .layer(SetResponseHeaderLayer::if_not_present(
                header::CACHE_CONTROL,
                HeaderValue::from_static("no-store"),
            ))
            .with_state(state)
    });
    own.fallback_service(ServeDir::new(PAGE))
}
