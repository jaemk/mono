//! detente: pull request review for a phone, on its own hostname. See `spec/detente-web.md`.

pub mod config;
pub mod github;
pub mod service;
pub mod session;
mod workflow;

pub use config::Config;
use std::collections::HashMap;
use std::sync::Arc;

pub type State = Arc<Resources>;

pub struct Resources {
    pub config: Config,
    /// What the session cookies are encrypted with: the first seals, any of them opens, so
    /// the key can change without signing everyone out (DWEB-50).
    pub keys: Vec<common::crypto::Key>,
    pub http: reqwest::Client,
    /// Sessions refreshed lately, by the hash of the refresh token they used up (DWEB-7).
    pub refreshed: std::sync::Mutex<HashMap<String, (std::time::Instant, session::Refreshed)>>,
    /// How many of the larger reads each login made in the minute under way (DWEB-38).
    pub reads: std::sync::Mutex<HashMap<String, (std::time::Instant, u32)>>,
    /// Held while a tree or a file is in memory whole, which is megabytes: two at once (DWEB-38).
    pub whole: tokio::sync::Semaphore,
    /// How many reports of errors in the page were logged in the minute under way (DWEB-51).
    pub reports: std::sync::Mutex<(std::time::Instant, u32)>,
    /// The reports each address may still send (DWEB-51).
    pub reporting: common::auth::Limiter,
    /// The steps of a sign in each address may still take (DWEB-4).
    pub signing_in: common::auth::Limiter,
    /// Sign ins since the server started (DWEB-56).
    pub counts: Counts,
}

/// How many sign ins went through, were refused by the allowlist, and failed at GitHub.
#[derive(Default)]
pub struct Counts {
    pub signed_in: std::sync::atomic::AtomicU64,
    pub refused: std::sync::atomic::AtomicU64,
    pub failed: std::sync::atomic::AtomicU64,
}
