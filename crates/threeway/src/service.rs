use axum::{
    http::{header, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tower_http::{
    services::{ServeDir, ServeFile},
    set_header::SetResponseHeaderLayer,
};

use crate::{accounts, plays, puzzles, Config, Resources, State};

/// The page, copied from its own repository by `bin/side-projects.sh`.
const PAGE: &str = "static/threeway";

/// The page's own scripts run, and can't evaluate code.
const POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; \
    img-src data:; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; \
    frame-ancestors 'none'";
/// The worker evaluates what the player typed and the puzzle's tests, and reaches nothing (WAY-6).
const WORKER_POLICY: &str = "default-src 'none'; script-src 'self' 'unsafe-eval'";

const CONNECTIONS: u32 = 3;
const STATEMENT: Duration = Duration::from_secs(5);
const GITHUB: Duration = Duration::from_secs(20);

pub async fn init(config: Config) -> common::Result<State> {
    let db = common::db::init_pool_timed(&config.database_url, CONNECTIONS, STATEMENT).await?;
    let http = reqwest::Client::builder()
        .user_agent("threeway-web")
        .timeout(GITHUB)
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    Ok(Arc::new(Resources {
        config,
        db,
        http,
        sign_ins: Default::default(),
        pace: common::auth::Limiter::new(60.0, 1.0),
    }))
}

fn set(name: HeaderName, value: &'static str) -> SetResponseHeaderLayer<HeaderValue> {
    SetResponseHeaderLayer::if_not_present(name, HeaderValue::from_static(value))
}

/// The page's files, and its api when there is a `state`.
pub fn router(state: Option<State>) -> Router {
    let worker = Router::new()
        .route_service("/worker.js", ServeFile::new(format!("{PAGE}/worker.js")))
        .layer(set(header::CONTENT_SECURITY_POLICY, WORKER_POLICY));
    let files = Router::new()
        .merge(worker)
        .fallback_service(ServeDir::new(PAGE))
        .layer(set(header::CACHE_CONTROL, "no-cache"));
    let own = state.map_or_else(Router::new, |state| {
        Router::new()
            .route("/login", get(accounts::login))
            .route("/callback", get(accounts::callback))
            .route("/api/logout", post(accounts::logout))
            .route("/api/me", get(accounts::me).delete(accounts::delete))
            .route("/api/plays", get(plays::all).put(plays::keep))
            .route("/api/days", get(puzzles::days))
            .route("/api/stock", get(puzzles::stock))
            .route("/api/puzzles", put(puzzles::add))
            .route("/api/puzzles/{number}", get(puzzles::puzzle))
            .layer(set(header::CACHE_CONTROL, "private, no-store"))
            .with_state(state)
    });
    own.merge(files)
        .layer(set(header::CONTENT_SECURITY_POLICY, POLICY))
        .layer(set(header::REFERRER_POLICY, "no-referrer"))
        .layer(set(header::X_CONTENT_TYPE_OPTIONS, "nosniff"))
}

/// Why an api request has no answer.
#[derive(Debug)]
pub enum Failed {
    SignedOut,
    NotFound,
    /// Refused, and what the page or the script is told.
    Refused(StatusCode, String),
    /// The site's own fault, which is logged.
    Broken(String),
}

impl Failed {
    pub fn bad(said: &str) -> Self {
        Failed::Refused(StatusCode::BAD_REQUEST, said.into())
    }
}

impl From<sqlx::Error> for Failed {
    fn from(e: sqlx::Error) -> Self {
        Failed::Broken(e.to_string())
    }
}

impl IntoResponse for Failed {
    fn into_response(self) -> Response {
        let (status, said) = match self {
            Failed::SignedOut => (StatusCode::UNAUTHORIZED, "You are signed out.".into()),
            Failed::NotFound => (StatusCode::NOT_FOUND, "There is no such puzzle.".into()),
            Failed::Refused(status, said) => (status, said),
            Failed::Broken(e) => {
                tracing::error!("threeway: {e}");
                let said = "Something went wrong here. Try again.".into();
                (StatusCode::INTERNAL_SERVER_ERROR, said)
            }
        };
        (status, Json(json!({ "error": said }))).into_response()
    }
}
