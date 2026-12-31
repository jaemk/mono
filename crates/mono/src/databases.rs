//! Whether each site's database answers, for the watcher (WATCH-1).

use crate::{startup::Waiting, CONFIG};
use axum::{extract::State, http::StatusCode, response::IntoResponse, routing::get, Json, Router};
use common::{db::DbPool, trace};
use std::{
    collections::BTreeMap,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{sync::Mutex, task::JoinSet};
use tracing::Instrument;

/// A healthy one takes milliseconds.
const LONGEST: Duration = Duration::from_secs(5);
/// How long an answer is given again. Anyone can ask, so asking often must not
/// take the sites' connections.
const KEPT: Duration = Duration::from_secs(10);

type Answers = BTreeMap<&'static str, bool>;

struct Databases {
    sites: Vec<(&'static str, DbPool)>,
    waiting: Waiting,
    last: Mutex<Option<(Instant, Answers)>>,
}

/// `/status/databases`, about `sites`: their names and pools. One that is `waiting` isn't fine
/// though its database may answer, as its migrations can have failed.
pub fn router<S>(sites: Vec<(&'static str, DbPool)>, waiting: Waiting) -> Router<S> {
    let databases = Arc::new(Databases {
        sites,
        waiting,
        last: Mutex::new(None),
    });
    Router::new()
        .route("/status/databases", get(answer))
        .with_state(databases)
}

async fn answer(State(databases): State<Arc<Databases>>) -> impl IntoResponse {
    let sites = databases.answers().await;
    let status = if sites.values().all(|ok| *ok) {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    let body = serde_json::json!({ "version": CONFIG.version, "sites": sites });
    (status, Json(body))
}

impl Databases {
    async fn answers(&self) -> Answers {
        // held while they are asked, so those who come meanwhile get the same answer
        let mut last = self.last.lock().await;
        if let Some((at, answers)) = &*last {
            if at.elapsed() < KEPT {
                return answers.clone();
            }
        }
        let mut asked = JoinSet::new();
        for (name, db) in self.sites.clone() {
            let waits = self.waiting.has(name);
            let ask = async move { (name, !waits && common::db::writable(&db, LONGEST).await) };
            asked.spawn(ask.instrument(trace::site(name)));
        }
        let answers: Answers = asked.join_all().await.into_iter().collect();
        *last = Some((Instant::now(), answers.clone()));
        answers
    }
}
