//! nod: purchase approval for two people, at `/nod` and on its own host. See
//! `spec/nod.md`.

pub mod accounts;
pub mod agents;
pub mod categories;
pub mod client;
pub mod config;
pub mod email;
pub mod error;
pub mod export;
pub mod goals;
pub mod handlers;
pub mod hearing;
pub mod households;
pub mod items;
pub mod mcp;
pub mod money;
pub mod no_buy;
pub mod notify;
pub mod offers;
pub mod purchases;
pub mod push;
pub mod requests;
pub mod returns;
pub mod rules;
pub mod service;
pub mod site;
pub mod split;
pub mod subs;
pub mod summary;
pub mod surprise;
pub mod sweep;
pub mod test_utils;
pub mod todos;
pub mod uses;
pub mod wants;

pub use config::Config;
pub use site::Site;
use std::ops::Deref;
use std::sync::Arc;
use tokio::sync::Notify;

/// What handlers are given: everything nod holds, and where the request
/// found it.
#[derive(Clone)]
pub struct State {
    resources: Arc<Resources>,
    pub site: Arc<Site>,
}

impl State {
    /// nod on the host it shares.
    pub fn new(resources: Resources) -> Self {
        let site = Arc::new(Site::shared(&resources.config));
        Self {
            resources: Arc::new(resources),
            site,
        }
    }

    /// The same nod on its own host, if it has one (NOD-73).
    pub fn on_own_host(&self) -> Option<Self> {
        Some(Self {
            resources: self.resources.clone(),
            site: Arc::new(Site::own(&self.config)?),
        })
    }

    /// Where the pages are instead, if they aren't here: at nod's own host
    /// once it has one.
    pub fn moved_to(&self) -> Option<Site> {
        Site::own(&self.config).filter(|own| *own != *self.site)
    }
}

impl Deref for State {
    type Target = Resources;

    fn deref(&self) -> &Resources {
        &self.resources
    }
}

pub struct Resources {
    pub db: common::db::DbPool,
    pub config: Config,
    /// Password checks per client address.
    pub limiter: common::auth::Limiter,
    /// Households created per client address (NOD-72).
    pub signups: common::auth::Limiter,
    /// Requests per member at once, and those of their agents apart (NOD-72).
    pub pace: common::auth::Limiter,
    /// The same over a day.
    pub long_pace: common::auth::Limiter,
    /// Times that a member's agents are given new tokens (NOD-72).
    pub renewals: common::auth::Limiter,
    /// Copies of their data per member (NOD-72).
    pub copies: common::auth::Limiter,
    /// Emailed codes to set a password asked for per client address (NOD-83).
    pub codes: common::auth::Limiter,
    /// Emailed codes to sign up asked for per client address (NOD-83).
    pub signup_codes: common::auth::Limiter,
    /// What sends email, or none where that is off (NOD-81).
    pub mailer: Option<common::email::Mailer>,
    /// Woken when notifications were written, so they are pushed soon.
    pub pushes: Notify,
    pub push: push::Pusher,
}

impl Resources {
    /// Say that notifications may be waiting to be pushed.
    pub fn kick(&self) {
        self.pushes.notify_one();
    }
}
