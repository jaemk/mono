//! A merge conflict a day, at `/threeway/`. See `spec/threeway.md`.

pub mod accounts;
pub mod config;
pub mod plays;
pub mod puzzles;
pub mod service;

pub use config::Config;
use std::sync::Arc;

pub type State = Arc<Resources>;

pub struct Resources {
    pub config: Config,
    pub db: common::db::DbPool,
    pub http: reqwest::Client,
    /// Sign ins per client address.
    pub sign_ins: common::auth::Limiter,
    /// Requests per player.
    pub pace: common::auth::Limiter,
}
