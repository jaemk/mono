use axum::{
    routing::{get, post},
    Router,
};
use std::sync::Arc;
use std::time::Duration;
use tower_http::services::ServeFile;
use tracing::{error, info};

use crate::{accounts, handlers, recordings, State};

/// The static page with the account page and api (TACCT-1).
pub fn router<S>(_state: S) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
    State: axum::extract::FromRef<S>,
{
    crate::router()
        .route_service(
            "/account",
            ServeFile::new("crates/tick/assets/account.html"),
        )
        .route("/api/me", get(handlers::me))
        .route("/api/signup", post(handlers::signup))
        .route("/api/login", post(handlers::login))
        .route("/api/logout", post(handlers::logout))
        .route("/api/account", get(handlers::account))
        .route("/api/account/password", post(handlers::change_password))
        .route("/api/account/username", post(handlers::change_username))
        .route("/api/account/recover", post(handlers::recover))
        .route("/api/account/recovery", post(handlers::new_recovery))
        .route(
            "/api/account/sign-out-others",
            post(handlers::sign_out_others),
        )
        .route(
            "/api/account/sign-out-device",
            post(handlers::sign_out_device),
        )
        .route("/api/account/delete", post(handlers::delete_account))
        .route("/api/settings", post(handlers::settings))
        .route(
            "/api/watches",
            get(handlers::list_watches).post(handlers::add_watch),
        )
        .route("/api/watches/{id}", post(handlers::rename_watch))
        .route("/api/watches/{id}/delete", post(handlers::delete_watch))
        .route(
            "/api/watches/{id}/timings",
            get(handlers::list_timings).post(handlers::add_timing),
        )
        .route("/api/timings/{id}/delete", post(handlers::delete_timing))
        .route(
            "/api/recordings",
            get(handlers::list_recordings).post(handlers::upload_recording),
        )
        .route("/api/recordings/{id}", get(handlers::download_recording))
        .route(
            "/api/recordings/{id}/delete",
            post(handlers::delete_recording),
        )
}

/// Every machine sweeps on its own: the deletes are idempotent.
const SWEEP_EVERY: Duration = Duration::from_secs(3600);

/// Drop expired sessions and quiet login locks hourly (TACCT-6, TACCT-8).
pub fn init_sweeper(state: State) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(SWEEP_EVERY);
        loop {
            interval.tick().await;
            match accounts::sweep(&state.db).await {
                Ok((0, 0)) => {}
                Ok((s, l)) => info!("tick swept {s} expired sessions and {l} login locks"),
                Err(e) => error!("tick sweep error: {e:?}"),
            }
        }
    });
}

pub async fn init(config: crate::Config) -> anyhow::Result<State> {
    let db = common::db::init_pool(&config.database_url).await?;
    info!(" ** Established tick database connection pool **");
    let s3 = recordings::create_client(&config.s3_endpoint, &config.s3_region).await;
    let state = Arc::new(crate::Resources {
        db,
        config,
        s3,
        limiter: Default::default(),
    });
    init_sweeper(state.clone());
    Ok(state)
}
