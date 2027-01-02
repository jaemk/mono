use axum::{
    extract::DefaultBodyLimit,
    http::{header, HeaderName, HeaderValue},
    middleware::from_fn,
    routing::{get, post},
    Router,
};
use common::auth::Limiter;
use sqlx::postgres::PgConnection;
use sqlx::Connection;
use std::time::Duration;
use tower_http::services::ServeDir;
use tower_http::set_header::SetResponseHeaderLayer;
use tracing::{debug, error, info};

use crate::{email, export, handlers, sweep, Config, State};

/// The folder of plume's files, from the one the server runs in.
pub const DIR: &str = "crates/plume/assets";

/// The pages, which are all the same document. Its script shows the one at the address.
const PAGES: [&str; 12] = [
    "/",
    "/sign-in",
    "/recover",
    "/join/{token}",
    "/groups",
    "/group/{id}",
    "/letters",
    "/thread/{id}",
    "/member/{id}",
    "/profile",
    "/account",
    "/unsubscribe/{token}",
];

const MAX_BODY_BYTES: usize = 128 * 1024;

pub fn router<S: Clone + Send + Sync + 'static>(state: State) -> Router<S> {
    let mut pages = Router::new();
    for page in PAGES {
        pages = pages.route(page, get(handlers::page));
    }
    let api = Router::new()
        .route("/api/me", get(handlers::me))
        .route("/api/login", post(handlers::login))
        .route("/api/logout", post(handlers::logout))
        .route("/api/recover", post(handlers::recover))
        .route("/api/recover/email", post(handlers::email_reset))
        .route("/api/join/{token}", get(handlers::join_info))
        .route("/api/join/{token}/sign-up", post(handlers::sign_up))
        .route("/api/join/{token}/accept", post(handlers::accept_link))
        .route("/api/account", get(handlers::account))
        .route("/api/account/username", post(handlers::change_username))
        .route("/api/account/password", post(handlers::change_password))
        .route("/api/account/recovery", post(handlers::new_recovery))
        .route("/api/account/locale", post(handlers::set_locale))
        .route("/api/account/email", post(handlers::ask_email))
        .route("/api/account/email/confirm", post(handlers::confirm_email))
        .route("/api/account/email/remove", post(handlers::remove_email))
        .route("/api/account/mail", post(handlers::set_mail))
        .route(
            "/api/account/sign-out-device",
            post(handlers::sign_out_device),
        )
        .route(
            "/api/account/sign-out-others",
            post(handlers::sign_out_others),
        )
        .route("/api/account/delete", post(handlers::delete_account))
        .route("/api/export.json", get(handlers::export_all))
        .route(
            "/api/profile",
            get(handlers::profile).post(handlers::save_profile),
        )
        .route("/api/members/{id}", get(handlers::member))
        .route("/api/members/{id}/block", post(handlers::block))
        .route("/api/members/{id}/unblock", post(handlers::unblock))
        .route(
            "/api/groups",
            get(handlers::groups).post(handlers::create_group),
        )
        .route(
            "/api/groups/{id}",
            get(handlers::group).post(handlers::edit_group),
        )
        .route("/api/groups/{id}/start", post(handlers::start_round))
        .route("/api/groups/{id}/pause", post(handlers::pause_group))
        .route("/api/groups/{id}/sit-out", post(handlers::sit_out))
        .route("/api/groups/{id}/leave", post(handlers::leave_group))
        .route("/api/groups/{id}/delete", post(handlers::delete_group))
        .route("/api/groups/{id}/transfer", post(handlers::transfer_group))
        .route("/api/groups/{id}/manager", post(handlers::set_manager))
        .route("/api/groups/{id}/remove", post(handlers::remove_member))
        .route("/api/groups/{id}/link", post(handlers::make_link))
        .route("/api/groups/{id}/invite", post(handlers::invite))
        .route("/api/groups/{id}/revoke", post(handlers::revoke))
        .route("/api/invitations/{id}", post(handlers::answer_invitation))
        .route("/api/threads", get(handlers::threads))
        .route("/api/threads/{id}", get(handlers::thread))
        .route("/api/threads/{id}/draft", post(handlers::save_draft))
        .route("/api/threads/{id}/send", post(handlers::send))
        .route("/api/letters/{id}/recall", post(handlers::recall))
        .route("/api/letters/{id}/correct", post(handlers::correct))
        .route("/api/reports", post(handlers::report))
        .layer(from_fn(handlers::same_site));
    // no page or answer is for caches or search engines (PLUME-41)
    pages
        .merge(api)
        // a mail service asks this by itself, from nowhere (RFC 8058)
        .route("/unsubscribe/{token}", post(handlers::unsubscribe))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        ))
        .nest_service("/static", ServeDir::new(format!("{DIR}/static")))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-cache"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("DENY"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static("x-robots-tag"),
            HeaderValue::from_static("noindex"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .with_state(state)
}

const POOL_SIZE: u32 = 4;
/// The longest one statement may take, so none keeps a connection from everyone else.
const STATEMENT_TIMEOUT: Duration = Duration::from_secs(15);
/// Requests a member may make at once, and how fast they get more after (PLUME-39).
pub const PACE_BURST: f64 = 240.0;
const PACE_REFILL_SECS: f64 = 1.0;

pub async fn init(config: Config) -> anyhow::Result<State> {
    let mailer = common::email::Mailer::new(
        &config.resend_api_key,
        &config.email_from,
        &config.resend_url,
    )
    .map_err(|e| anyhow::anyhow!("plume mailer: {e}"))?;
    if mailer.is_none() {
        info!("plume email is off: no PLUME_RESEND_API_KEY or PLUME_EMAIL_FROM");
    }
    let db = common::db::init_pool_timed(&config.database_url, POOL_SIZE, STATEMENT_TIMEOUT)?;
    Ok(State::new(crate::Resources {
        db,
        config,
        limiter: Default::default(),
        codes: Limiter::new(email::ASK_BURST, email::ASK_REFILL_SECS),
        pace: Limiter::new(PACE_BURST, PACE_REFILL_SECS),
        copies: Limiter::new(export::BURST, export::REFILL_SECS),
        mailer,
    }))
}

/// Begin the background work, which needs the database.
pub fn start(state: &State) {
    if !state.config.sweep {
        return;
    }
    let state = state.clone();
    common::trace::spawn(async move {
        loop {
            if let Err(e) = lead(&state).await {
                error!("plume sweeper error: {e}");
            }
            tokio::time::sleep(LEADER_RETRY).await;
        }
    });
}

/// Advisory-lock id for the sweeper: "plumswep" as big-endian bytes.
const SWEEP_LOCK_ID: i64 = 0x706c_756d_7377_6570_u64 as i64;
/// How often a machine that isn't the sweeper tries to become it.
const LEADER_RETRY: Duration = Duration::from_secs(5);
/// How often the sweeper sweeps: a round starts and a letter is announced within that.
const SWEEP_EVERY: Duration = Duration::from_secs(15);
/// Sweeps between hourly cleanups.
const CLEANUP_SWEEPS: u64 = 240;

/// Sweep, one machine at a time: it takes the advisory lock on a dedicated connection and keeps it
/// while that connection lives.
async fn lead(state: &State) -> Result<(), sqlx::Error> {
    let opts = common::db::connect_options(&state.config.database_url)?;
    let mut conn = PgConnection::connect_with(&opts).await?;
    loop {
        let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
            .bind(SWEEP_LOCK_ID)
            .fetch_one(&mut conn)
            .await?;
        if locked {
            break;
        }
        debug!("plume sweeper lock held elsewhere");
        tokio::time::sleep(LEADER_RETRY).await;
    }
    info!("plume sweeper lock taken");
    let mut interval = tokio::time::interval(SWEEP_EVERY);
    let mut sweeps: u64 = 0;
    loop {
        interval.tick().await;
        sweeps += 1;
        // the lock dies with its connection; stop sweeping if it did
        sqlx::query("SELECT 1").execute(&mut conn).await?;
        match sweep::run(state).await {
            Ok(swept) if swept != sweep::Swept::default() => info!("plume sweep: {swept:?}"),
            Ok(_) => {}
            Err(e) => error!("plume sweep error: {e:?}"),
        }
        if sweeps % CLEANUP_SWEEPS == 1 {
            match sweep::cleanup(state).await {
                Ok(0) => {}
                Ok(n) => info!("plume cleanup removed {n} rows"),
                Err(e) => error!("plume cleanup error: {e:?}"),
            }
        }
    }
}
