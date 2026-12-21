//! detente: pull request review for a phone, on its own hostname. See `spec/detente-web.md`.

pub mod config;
pub mod github;
pub mod service;
pub mod session;

pub use config::Config;
use std::collections::HashMap;
use std::sync::Arc;

pub type State = Arc<Resources>;

pub struct Resources {
    pub config: Config,
    pub key: common::crypto::Key,
    pub http: reqwest::Client,
    /// Sessions refreshed lately, by the hash of the refresh token they used up (DWEB-7).
    pub refreshed: tokio::sync::Mutex<HashMap<String, (std::time::Instant, session::Session)>>,
    /// How many of the larger reads each login made in the minute under way (DWEB-38).
    pub reads: std::sync::Mutex<HashMap<String, (std::time::Instant, u32)>>,
}
