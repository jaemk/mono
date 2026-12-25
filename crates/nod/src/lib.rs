//! nod: purchase approval for two people at `/nod`. See `spec/nod.md`.

pub mod accounts;
pub mod agents;
pub mod config;
pub mod error;
pub mod goals;
pub mod handlers;
pub mod mcp;
pub mod money;
pub mod notify;
pub mod push;
pub mod requests;
pub mod returns;
pub mod rules;
pub mod service;
pub mod subs;
pub mod summary;
pub mod sweep;
pub mod test_utils;
pub mod wants;

pub use config::Config;
use std::sync::Arc;
use tokio::sync::Notify;

pub type State = Arc<Resources>;

pub struct Resources {
    pub db: common::db::DbPool,
    pub config: Config,
    /// Password checks per client address.
    pub limiter: common::auth::Limiter,
    /// Requests per member, and those of their agents apart (NOD-72).
    pub pace: common::auth::Limiter,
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
