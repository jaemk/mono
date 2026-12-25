//! strata: a git repo's history drawn as layers of rock, on its own hostname once people can
//! sign in with GitHub to draw theirs. See `spec/strata.md`.
//!
//! The page and the wasm that reads a repo are the `@jaemk/strata` npm package, installed in
//! `web/`. The server signs people in and passes git's own answer from GitHub on to their
//! browser. It does not read or keep it.

pub mod config;
pub mod github;
pub mod pack;
pub mod service;
pub mod session;

pub use config::Config;
use std::{collections::HashMap, sync::Arc};

pub type State = Arc<Resources>;

pub struct Resources {
    pub config: Config,
    /// What the session cookies are encrypted with.
    pub key: common::crypto::Key,
    pub http: reqwest::Client,
    /// Sessions refreshed lately, by the hash of the refresh token they used up (STRATA-6).
    pub refreshed: std::sync::Mutex<HashMap<String, (std::time::Instant, session::Refreshed)>>,
    /// The requests each login may make of GitHub, and the packs among them (STRATA-12).
    pub reads: common::auth::Limiter,
    pub packs: common::auth::Limiter,
    /// Held while a pack passes through.
    pub passing: Arc<tokio::sync::Semaphore>,
}
