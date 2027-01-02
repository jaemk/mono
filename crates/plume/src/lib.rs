//! Plume: letters in French between pen pals in groups, at `/plume`. See `spec/plume.md`.

pub mod accounts;
pub mod admin;
pub mod config;
pub mod email;
pub mod error;
pub mod export;
pub mod groups;
pub mod handlers;
pub mod invitations;
pub mod letters;
pub mod limits;
pub mod mails;
pub mod pairing;
pub mod profiles;
pub mod rounds;
pub mod safety;
pub mod schedule;
pub mod service;
pub mod sweep;
pub mod test_utils;
pub mod words;

use common::auth::Limiter;
pub use config::Config;
use std::ops::Deref;
use std::sync::Arc;

/// Everything plume holds, for its handlers.
#[derive(Clone)]
pub struct State(Arc<Resources>);

impl State {
    pub fn new(resources: Resources) -> Self {
        Self(Arc::new(resources))
    }
}

impl Deref for State {
    type Target = Resources;

    fn deref(&self) -> &Resources {
        &self.0
    }
}

pub struct Resources {
    pub db: common::db::DbPool,
    pub config: Config,
    /// Password checks per client address.
    pub limiter: Limiter,
    /// Emailed codes to set a password asked for per client address (PLUME-40).
    pub codes: Limiter,
    /// Requests per member (PLUME-39).
    pub pace: Limiter,
    /// Copies of their data per member (PLUME-38).
    pub copies: Limiter,
    /// What sends email, or none where that is off (PLUME-40).
    pub mailer: Option<common::email::Mailer>,
}
