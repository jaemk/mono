use axum::{
    extract::{DefaultBodyLimit, FromRef},
    http::{header, HeaderValue},
    middleware::from_fn,
    response::Response,
    routing::{get, post},
    Router,
};
use sqlx::postgres::PgConnection;
use sqlx::Connection;
use std::time::Duration;
use tower_http::services::ServeDir;
use tower_http::set_header::SetResponseHeaderLayer;
use tracing::{debug, error, info};

use crate::{accounts, agents, client, email, export, handlers, mcp, sweep, State};

/// Pages of the app, all served the same shell (NOD-1), as is the first page
/// to someone signed in.
const PAGES: [&str; 20] = [
    "/sign-in",
    "/start",
    "/recover",
    "/ask",
    "/decide",
    "/settings",
    "/history",
    "/stats",
    "/spent",
    "/bought",
    "/gifts",
    "/goal",
    "/no-buy",
    "/wants",
    "/more",
    "/account",
    "/agents",
    "/r/{id}",
    "/join/{token}",
    "/reset/{token}",
];

/// The most that may be sent at once: over the longest request, with the most
/// items and every field as long as it can be (NOD-72).
const MAX_BODY_BYTES: usize = 128 * 1024;

pub fn router<S>(_state: S) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
    State: axum::extract::FromRef<S>,
{
    // an app that was given the address of nod on a shared host is answered
    // there, so its page doesn't move with the others (NOD-73)
    let mut pages = Router::new()
        .route("/connect", get(handlers::index))
        .route("/", get(handlers::first_page))
        .route("/about", get(handlers::about));
    for page in PAGES {
        pages = pages.route(page, get(handlers::page));
    }
    // no other site may frame a page and have its buttons pressed (NOD-68)
    pages = pages.layer(SetResponseHeaderLayer::overriding(
        header::X_FRAME_OPTIONS,
        HeaderValue::from_static("DENY"),
    ));
    let api = Router::new()
        .route("/api/me", get(handlers::me))
        .route("/api/household", post(handlers::create_household))
        .route("/api/household/tz", post(handlers::set_tz))
        .route("/api/household/another", post(handlers::start_another))
        .route("/api/household/switch", post(handlers::switch_household))
        .route("/api/join/as", post(handlers::join_as))
        .route("/api/account/partner-links", post(handlers::partner_links))
        .route("/api/login", post(handlers::login))
        .route("/api/logout", post(handlers::logout))
        .route(
            "/api/invite",
            get(handlers::invite_status).post(handlers::make_invite),
        )
        .route("/api/invite/{token}", get(handlers::invite_info))
        .route("/api/join", post(handlers::join))
        .route("/api/reset", post(handlers::make_reset))
        .route("/api/reset/{token}", get(handlers::reset_info))
        .route("/api/reset/use", post(handlers::use_reset))
        .route(
            "/api/recover",
            get(handlers::ways_to_recover).post(handlers::recover),
        )
        .route("/api/recover/email", post(handlers::email_reset))
        .route("/api/account", get(handlers::account))
        .route("/api/account/email", post(handlers::ask_email))
        .route("/api/account/email/confirm", post(handlers::confirm_email))
        .route("/api/account/email/remove", post(handlers::remove_email))
        .route("/api/account/recovery", post(handlers::new_recovery))
        .route("/api/account/password", post(handlers::change_password))
        .route("/api/account/leave", post(handlers::leave))
        .route("/api/export.json", get(handlers::export_everything))
        .route("/api/export.csv", get(handlers::export_payments))
        .route("/api/account/name", post(handlers::rename))
        .route(
            "/api/account/sign-out-device",
            post(handlers::sign_out_device),
        )
        .route(
            "/api/account/sign-out-others",
            post(handlers::sign_out_others),
        )
        .route(
            "/api/account/disconnect-agent",
            post(handlers::disconnect_agent),
        )
        .route(
            "/api/connect",
            get(handlers::connect_info).post(handlers::connect),
        )
        .route(
            "/api/rules",
            get(handlers::get_rules).post(handlers::set_partner_rules),
        )
        .route("/api/categories", post(handlers::change_categories))
        .route("/api/home", get(handlers::home))
        .route("/api/requests", post(handlers::create_request))
        .route("/api/requests/record", post(handlers::record))
        .route("/api/requests/{id}", get(handlers::get_request))
        .route("/api/requests/{id}/edit", post(handlers::edit_request))
        .route("/api/requests/{id}/withdraw", post(handlers::withdraw))
        .route("/api/requests/{id}/decide", post(handlers::decide))
        .route("/api/requests/{id}/reopen", post(handlers::reopen))
        .route("/api/requests/{id}/skip-wait", post(handlers::skip_wait))
        .route("/api/requests/{id}/todo", post(handlers::mark_todo))
        .route("/api/requests/{id}/not-done", post(handlers::not_done))
        .route("/api/requests/{id}/nudge", post(handlers::nudge))
        .route("/api/requests/{id}/ask-time", post(handlers::ask_time))
        .route("/api/requests/{id}/give-time", post(handlers::give_time))
        .route("/api/requests/{id}/bought", post(handlers::bought))
        .route("/api/requests/{id}/buy-for", post(handlers::buy_for))
        .route("/api/requests/{id}/not-bought", post(handlers::not_bought))
        .route("/api/requests/{id}/correct", post(handlers::correct))
        .route("/api/requests/{id}/hidden", post(handlers::keep_hidden))
        .route("/api/requests/{id}/returned", post(handlers::returned))
        .route("/api/requests/{id}/return-by", post(handlers::return_by))
        .route(
            "/api/requests/{id}/change",
            post(handlers::change_subscription),
        )
        .route("/api/requests/{id}/keep", post(handlers::keep_subscription))
        .route(
            "/api/requests/{id}/cancel",
            post(handlers::cancel_subscription),
        )
        .route(
            "/api/requests/{id}/resume",
            post(handlers::resume_subscription),
        )
        .route("/api/requests/{id}/send-back", post(handlers::send_back))
        .route("/api/requests/{id}/again", post(handlers::again))
        .route("/api/requests/{id}/comment", post(handlers::comment))
        .route("/api/requests/{id}/worth", post(handlers::worth))
        .route("/api/requests/{id}/use", post(handlers::say_use))
        .route("/api/requests/{id}/gift", post(handlers::gift))
        .route("/api/small-buys", post(handlers::log_small))
        .route("/api/small-buys/{id}/edit", post(handlers::edit_small))
        .route("/api/small-buys/{id}/remove", post(handlers::remove_small))
        .route("/api/history", get(handlers::history))
        .route("/api/stats", get(handlers::stats))
        .route("/api/spent", get(handlers::spent))
        .route("/api/gifts", get(handlers::gifts))
        .route("/api/goal", get(handlers::goal).post(handlers::set_goal))
        .route("/api/goal/remove", post(handlers::remove_goal))
        .route("/api/goal/shared", post(handlers::set_shared_goal))
        .route(
            "/api/goal/shared/remove",
            post(handlers::remove_shared_goal),
        )
        .route(
            "/api/no-buy",
            get(handlers::no_buy).post(handlers::set_no_buy),
        )
        .route("/api/no-buy/{id}/end", post(handlers::end_no_buy))
        .route("/api/wants", get(handlers::wants).post(handlers::add_want))
        .route("/api/wants/{id}/edit", post(handlers::edit_want))
        .route("/api/wants/{id}/remove", post(handlers::remove_want))
        .route("/api/wants/{id}/restore", post(handlers::restore_want))
        .route("/api/wants/{id}/gift", post(handlers::gift_want))
        .route("/api/notifications", get(handlers::notifications))
        .route("/api/hearing", get(handlers::hearing))
        .route("/api/hearing/quiet", post(handlers::set_quiet_hours))
        .route("/api/hearing/topic", post(handlers::set_topic))
        .route("/api/push/key", get(handlers::push_key))
        .route("/api/push/subscribe", post(handlers::push_subscribe))
        .route("/api/push/unsubscribe", post(handlers::push_unsubscribe))
        .layer(from_fn(handlers::same_site));
    // for apps, which may ask from a page of their own
    let apps = Router::new()
        .route("/oauth/register", post(agents::register))
        .route("/oauth/token", post(agents::give_token))
        .route("/oauth/revoke", post(agents::revoke))
        // an app may look next to the address it was given
        .route(
            "/mcp/.well-known/oauth-authorization-server",
            get(agents::server_metadata),
        )
        .route("/mcp", get(mcp::visit).post(mcp::answer));
    // no page or answer is for caches, and nothing for search engines (NOD-3)
    // but the public page (NOD-77), which says so itself
    pages
        .merge(api)
        .merge(apps)
        .route("/sw.js", get(handlers::service_worker))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        ))
        .nest_service("/static/fonts", fonts())
        .nest_service("/static", files())
        // scripts and styles may be kept but are checked each time. Not when a
        // phone brings a page back, so pages name their versions too.
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-cache"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::HeaderName::from_static("x-robots-tag"),
            HeaderValue::from_static("noindex"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
}

/// The client's files, the script and styles in the version a page was made for
/// (NOD-3).
fn files() -> Router {
    Router::new()
        .fallback_service(ServeDir::new(client::DIR))
        .layer(from_fn(client::store_own_version))
}

/// nod's font, which is kept for a year without checking it, so that text is in
/// it from the start. A newer version of it needs files with other names.
fn fonts() -> Router {
    Router::new()
        .fallback_service(ServeDir::new(format!("{}/fonts", client::DIR)))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CACHE_CONTROL,
            // not one that isn't there yet, on a machine a deploy hasn't reached
            |resp: &Response| {
                let there = resp.status().is_success() || resp.status().is_redirection();
                there.then(|| HeaderValue::from_static("public, max-age=31536000, immutable"))
            },
        ))
}

/// nod on its own host, all of it (NOD-73). `state` is one from
/// [`State::on_own_host`].
pub fn own_site(state: State) -> Router {
    router(state.clone())
        .merge(well_known(state.clone()))
        .fallback(handlers::not_found)
        .layer(SetResponseHeaderLayer::overriding(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("DENY"),
        ))
        // a year, for this host alone (NOD-80)
        .layer(SetResponseHeaderLayer::overriding(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=31536000"),
        ))
        .with_state(state)
}

/// Where apps look for how to connect (NOD-68), at the host's root even where
/// nod is under `/nod`.
pub fn well_known<S>(state: S) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
    State: axum::extract::FromRef<S>,
{
    let mcp = State::from_ref(&state).site.path("/mcp");
    let mut router = Router::new();
    for of in ["", mcp.as_str()] {
        router = router
            .route(
                &format!("/.well-known/oauth-authorization-server{of}"),
                get(agents::server_metadata),
            )
            .route(
                &format!("/.well-known/oauth-protected-resource{of}"),
                get(agents::resource_metadata),
            );
    }
    router
}

/// Advisory-lock id for the sweeper: "nod_swep" as big-endian bytes.
const NOD_SWEEP_LOCK_ID: i64 = 0x6e6f645f73776570_u64 as i64;
/// How often a machine that isn't the sweeper tries to become it.
const LEADER_RETRY: Duration = Duration::from_secs(5);
/// How often the sweeper sweeps; a due change lands within a minute
/// (NOD-37).
const SWEEP_EVERY: Duration = Duration::from_secs(15);
/// Sweeps between hourly cleanups.
const CLEANUP_SWEEPS: u64 = 240;

/// Sweep due requests, one machine at a time: it takes the advisory lock
/// on a dedicated connection and keeps it while that connection lives.
pub fn init_sweeper(state: State) {
    common::trace::spawn(async move {
        loop {
            if let Err(e) = lead(&state).await {
                error!("nod sweeper error: {e}");
            }
            tokio::time::sleep(LEADER_RETRY).await;
        }
    });
}

async fn lead(state: &State) -> Result<(), sqlx::Error> {
    let opts = common::db::connect_options(&state.config.database_url)?;
    let mut conn = PgConnection::connect_with(&opts).await?;
    loop {
        let locked: bool = sqlx::query_scalar("select pg_try_advisory_lock($1)")
            .bind(NOD_SWEEP_LOCK_ID)
            .fetch_one(&mut conn)
            .await?;
        if locked {
            break;
        }
        debug!("nod sweeper lock held elsewhere");
        tokio::time::sleep(LEADER_RETRY).await;
    }
    info!("nod sweeper lock taken");
    let mut interval = tokio::time::interval(SWEEP_EVERY);
    let mut sweeps: u64 = 0;
    loop {
        interval.tick().await;
        sweeps += 1;
        // the lock dies with its connection; stop sweeping if it did
        sqlx::query("select 1").execute(&mut conn).await?;
        match sweep::run(&state.db, jiff::Timestamp::now()).await {
            Ok(s) if s.total() > 0 => {
                info!("nod sweep: {s:?}");
                state.kick();
            }
            Ok(_) => {}
            Err(e) => error!("nod sweep error: {e:?}"),
        }
        match sweep::recaps(&state.db, jiff::Timestamp::now()).await {
            Ok(0) => {}
            Ok(n) => {
                info!("nod recaps sent: {n}");
                state.kick();
            }
            Err(e) => error!("nod recap error: {e:?}"),
        }
        if sweeps % CLEANUP_SWEEPS == 1 {
            match sweep::cleanup(&state.db).await {
                Ok(0) => {}
                Ok(n) => info!("nod cleanup removed {n} rows"),
                Err(e) => error!("nod cleanup error: {e:?}"),
            }
        }
    }
}

const POOL_SIZE: u32 = 5;
/// The longest one statement may take, so none keeps a connection from
/// everyone else (NOD-72).
const STATEMENT_TIMEOUT: Duration = Duration::from_secs(15);
/// Requests a member may make at once, and how fast they get more after
/// (NOD-72).
pub const PACE_BURST: f64 = 240.0;
const PACE_REFILL_SECS: f64 = 1.0;
/// The same over a day, which holds what one can write to the database by
/// going at that pace all along. A page left open asks once a minute.
const LONG_PACE_BURST: f64 = 3_000.0;
const LONG_PACE_REFILL_SECS: f64 = 20.0;

pub async fn init(config: crate::Config) -> anyhow::Result<State> {
    let push = crate::push::Pusher::new(&config)?;
    let mailer = common::email::Mailer::new(
        &config.resend_api_key,
        &config.email_from,
        &config.resend_url,
    )
    .map_err(|e| anyhow::anyhow!("nod mailer: {e}"))?;
    if mailer.is_none() {
        info!("nod email is off: no NOD_RESEND_API_KEY or NOD_EMAIL_FROM");
    }
    let db = common::db::init_pool_timed(&config.database_url, POOL_SIZE, STATEMENT_TIMEOUT)?;
    Ok(State::new(crate::Resources {
        db,
        config,
        limiter: Default::default(),
        signups: common::auth::Limiter::new(accounts::SIGNUP_BURST, accounts::SIGNUP_REFILL_SECS),
        pace: common::auth::Limiter::new(PACE_BURST, PACE_REFILL_SECS),
        long_pace: common::auth::Limiter::new(LONG_PACE_BURST, LONG_PACE_REFILL_SECS),
        renewals: common::auth::Limiter::new(agents::RENEW_BURST, agents::RENEW_REFILL_SECS),
        copies: common::auth::Limiter::new(export::BURST, export::REFILL_SECS),
        codes: common::auth::Limiter::new(email::ASK_BURST, email::ASK_REFILL_SECS)
            .with_wide(email::WIDE),
        signup_codes: common::auth::Limiter::new(email::SIGNUP_BURST, email::SIGNUP_REFILL_SECS)
            .with_wide(email::WIDE),
        mailer,
        pushes: Default::default(),
        push,
    }))
}

/// Begin the background work, which needs the database.
pub fn start(state: &State) {
    if state.config.sweep {
        init_sweeper(state.clone());
    }
    crate::push::init_pusher(state.clone());
}
