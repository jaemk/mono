//! tick: a mechanical watch timegrapher. Capture, beat detection, and the
//! rate and beat error fit all run in the browser (`assets/static`), so
//! without accounts the server only serves the page and its assets (TICK-1,
//! TICK-2). With accounts on, it also keeps watches, timings, settings, and
//! recordings for signed in accounts (tick-accounts.md).

pub mod accounts;
pub mod config;
pub mod data;
pub mod error;
pub mod handlers;
pub mod recordings;
pub mod service;
pub mod test_utils;

use axum::Router;
use std::sync::Arc;
use tower_http::services::{ServeDir, ServeFile};

pub use config::Config;

pub type State = Arc<Resources>;

pub struct Resources {
    pub db: common::db::DbPool,
    pub config: Config,
    /// Uploaded recordings' audio (TACCT-21).
    pub s3: aws_sdk_s3::Client,
    /// Password checks per client address (TACCT-9).
    pub limiter: common::accounts::Limiter,
}

/// The page and its assets, with no account routes.
pub fn router<S>() -> Router<S>
where
    S: Clone + Send + Sync + 'static,
{
    Router::new()
        .route_service("/", ServeFile::new("crates/tick/assets/index.html"))
        .nest_service("/static", ServeDir::new("crates/tick/assets/static"))
}
