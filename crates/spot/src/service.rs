use axum::{
    extract::{Query, State},
    http::{header, StatusCode},
    response::{IntoResponse, Redirect, Response},
    routing::{get, post},
    Router,
};
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use base64::Engine as _;
use jiff::tz::{TimeZone, TimeZoneDatabase};
use jiff::{SignedDuration, Timestamp};
use jiff_sqlx::ToSqlx;
use sqlx::PgPool;
use tower_http::services::{ServeDir, ServeFile};

use crate::{models, spotify, SpotState};
use common::crypto;
use common::utils;
use common::Result;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

const ASSETS: &str = "crates/spot/assets";
const AUTH_COOKIE: &str = "auth_token";
/// How long someone has to get through Spotify's sign in.
const LOGIN_SECONDS: i64 = 600;

macro_rules! user_or_redirect {
    ($state:expr, $jar:expr, $path:expr) => {{
        match get_auth_user(&$state.pool, &$jar, &$state.config).await {
            Ok(Some(user)) => user,
            Ok(None) => return to_login(&$state, $path),
            Err(e) => return failed("looking up a session", e),
        }
    }};
}

/// Build the database pool and the client that calls Spotify.
pub async fn init(config: crate::Config) -> Result<SpotState> {
    let pool = common::db::init_pool(&config.db_url)?;
    let http = spotify::client()?;
    Ok(Arc::new(crate::SpotResources { pool, config, http }))
}

/// Begin the background work, which needs the database.
pub fn start(state: &SpotState) {
    common::trace::spawn(background_currently_playing_poll(state.clone()));
}

pub fn router<S>(state: S) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
    SpotState: axum::extract::FromRef<S>,
{
    Router::new()
        .route("/", get(index))
        .route_service(
            "/favicon.ico",
            ServeFile::new(format!("{ASSETS}/favicon.ico")),
        )
        .nest_service("/static", ServeDir::new(format!("{ASSETS}/static")))
        .route("/status", get(status))
        .route("/login", get(login))
        .route("/logout", post(logout))
        .route("/auth", get(auth_callback))
        .route("/current", get(current_user))
        .route("/top", get(user_top))
        .route("/recent", get(recent))
        .route("/summary", get(summary))
        // api versions
        .route("/api/token", get(auth_token))
        .route("/api/status", get(status))
        .route("/api/login", get(login))
        .route("/api/auth", get(auth_callback))
        .route("/api/current", get(current_user))
        .route("/api/top", get(user_top))
        .route("/api/recent", get(recent))
        .route("/api/summary", get(summary))
        .route("/api/songs", get(top_songs))
        .route("/api/settings", get(settings).post(change_settings))
        .with_state(state)
}

/// Log what went wrong and answer 500, without the details.
fn failed(doing: &str, e: impl std::fmt::Display) -> Response {
    tracing::error!(error = %e, "error {doing}");
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        axum::Json(serde_json::json!({ "error": format!("error {doing}") })),
    )
        .into_response()
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

/// The player, or what this is for someone who isn't signed in.
async fn index(State(state): State<SpotState>, jar: CookieJar) -> Response {
    match get_auth_user(&state.pool, &jar, &state.config).await {
        Ok(Some(_)) => page(StatusCode::OK, "index.html", "").await,
        Ok(None) => welcome(StatusCode::OK, "").await,
        Err(e) => {
            tracing::error!(error = %e, "error looking up a session");
            welcome(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Something went wrong here. Try again in a minute.",
            )
            .await
        }
    }
}

/// The page for someone who isn't signed in. `notice` is html, and says why a
/// sign in didn't work.
async fn welcome(status: StatusCode, notice: &'static str) -> Response {
    page(status, "welcome.html", notice).await
}

async fn page(status: StatusCode, name: &str, notice: &'static str) -> Response {
    let html = match tokio::fs::read_to_string(format!("{ASSETS}/{name}")).await {
        Ok(html) => html,
        Err(e) => return failed("reading a page", format!("{name}: {e}")),
    };
    let html = match notice {
        "" => html,
        text => html.replacen(
            "<!-- notice -->",
            &format!(r#"<p class="notice" role="alert">{text}</p>"#),
            1,
        ),
    };
    let headers = [
        (header::CONTENT_TYPE, "text/html; charset=utf-8"),
        // the same address is another page once signed in
        (header::CACHE_CONTROL, "no-cache"),
    ];
    (status, headers, html).into_response()
}

async fn status(State(state): State<SpotState>) -> impl IntoResponse {
    let version = state.config.version.clone();
    axum::Json(serde_json::json!({ "ok": "ok", "version": version }))
}

// ---------------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------------

fn to_login(state: &SpotState, path: &str) -> Response {
    let host = state.config.redirect_host();
    Redirect::temporary(&format!("{host}/spot/login?redirect={path}")).into_response()
}

#[derive(serde::Deserialize)]
struct MaybeRedirect {
    redirect: Option<String>,
}

/// Where a sign in may lead: a path on this site, and not back to a sign in.
/// The host goes in front of it, so without the slash `.example.com` would be
/// somebody else's.
fn is_site_path(path: &str) -> bool {
    path.starts_with('/') && !path.starts_with("//") && !path.contains("login")
}

async fn login(
    State(state): State<SpotState>,
    Query(maybe_redirect): Query<MaybeRedirect>,
) -> Response {
    let redirect = maybe_redirect.redirect.filter(|path| is_site_path(path));
    let token = match new_one_time_login_token(&state.pool, redirect).await {
        Ok(t) => t,
        Err(e) => {
            tracing::error!(error = %e, "error starting a sign in");
            return welcome(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Something went wrong here. Try again in a minute.",
            )
            .await;
        }
    };
    let authorize = reqwest::Url::parse_with_params(
        &format!("{}/authorize", state.config.spotify_accounts_url),
        [
            ("client_id", state.config.spotify_client_id.as_str()),
            ("response_type", "code"),
            ("redirect_uri", &state.config.spotify_redirect_url()),
            (
                "scope",
                "user-read-private user-read-email user-read-recently-played \
                 user-read-currently-playing user-read-playback-state \
                 user-modify-playback-state streaming",
            ),
            ("state", &token),
        ],
    );
    match authorize {
        Ok(url) => Redirect::temporary(url.as_str()).into_response(),
        Err(e) => failed("building the sign in address", e),
    }
}

/// How Spotify sends someone back: with a code, or with an error when they
/// pressed cancel.
#[derive(Debug, Default, serde::Deserialize)]
struct SpotifyAuthCallback {
    #[serde(default)]
    state: String,
    code: Option<String>,
    error: Option<String>,
}

async fn auth_callback(
    State(state): State<SpotState>,
    jar: CookieJar,
    Query(spotify_auth): Query<SpotifyAuthCallback>,
) -> Response {
    if !is_valid_one_time_login_token(&state.pool, &spotify_auth).await {
        return welcome(
            StatusCode::BAD_REQUEST,
            "That sign in ran out of time or was already used. Try again.",
        )
        .await;
    }
    let Some(code) = spotify_auth.code else {
        tracing::info!(error = ?spotify_auth.error, "spotify sign in not approved");
        return welcome(StatusCode::OK, "Sign in was canceled.").await;
    };
    let auth_token = match sign_in(&state, &code).await {
        Ok(token) => token,
        Err(e) => {
            let refused = e
                .downcast_ref::<spotify::SpotifyError>()
                .is_some_and(|e| e.status == StatusCode::FORBIDDEN);
            // an app Spotify hasn't reviewed only works for accounts its owner added
            if refused {
                tracing::warn!(error = %e, "spotify account can't use this app");
                return welcome(
                    StatusCode::FORBIDDEN,
                    "This Spotify account can't use spotie yet. Spotify only lets in accounts \
                     that were added to it.",
                )
                .await;
            }
            tracing::error!(error = %e, "error signing in with spotify");
            return welcome(
                StatusCode::BAD_GATEWAY,
                "Signing in with Spotify didn't work. Try again in a minute.",
            )
            .await;
        }
    };

    let cookie = Cookie::build((AUTH_COOKIE, auth_token))
        .domain(state.config.domain())
        .secure(true)
        .http_only(true)
        .same_site(SameSite::Lax)
        // as long as the session itself
        .max_age(time::Duration::seconds(
            state.config.auth_expiration_seconds.into(),
        ))
        .path("/")
        .build();
    let redirect = login_redirect(&spotify_auth.state).unwrap_or_else(|| "/spot".to_string());
    (
        jar.add(cookie),
        Redirect::temporary(&format!("{}{redirect}", state.config.redirect_host())),
    )
        .into_response()
}

/// Exchange a sign in's code for tokens, save the user, and return the token
/// for their cookie.
async fn sign_in(state: &SpotState, code: &str) -> Result<String> {
    let access = spotify::new_spotify_access_token(state, code).await?;
    let name_email = spotify::get_new_user_name_email(state, &access).await?;
    let auth_token = get_new_auth_token(&name_email.email);
    let user = upsert_user(
        &state.pool,
        &state.config,
        &access,
        &name_email,
        &auth_token,
    )
    .await?;
    let is_new = user.created == user.modified;
    tracing::info!(user_id = %user.id, is_new = %is_new, "completing user login");
    if is_new {
        // it is only done once, so it goes on for a browser that left
        let state = state.clone();
        let loaded = common::trace::spawn(async move {
            if let Err(e) = load_history(&state, &user).await {
                tracing::error!(user_id = %user.id, error = %e, "error loading recently played for new user");
            }
        });
        loaded.await.ok();
    }
    Ok(auth_token)
}

/// End this browser's session.
async fn logout(State(state): State<SpotState>, jar: CookieJar) -> Response {
    if let Some(cookie) = jar.get(AUTH_COOKIE) {
        let hash = crypto::hmac_sign(cookie.value(), state.config.enc_key.as_key_ref().key);
        let deleted = sqlx::query("delete from spot.auth_tokens where hash = $1")
            .bind(&hash)
            .execute(&state.pool)
            .await;
        if let Err(e) = deleted {
            return failed("signing out", e);
        }
    }
    let gone = Cookie::build(AUTH_COOKIE)
        .domain(state.config.domain())
        .path("/");
    (jar.remove(gone), Redirect::to("/spot")).into_response()
}

// ---------------------------------------------------------------------------
// Api
// ---------------------------------------------------------------------------

#[derive(sqlx::FromRow, Debug, serde::Serialize, serde::Deserialize)]
pub struct CurrentUser {
    pub user_id: i64,
    pub user_name: String,
    pub play_id: i64,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub played_at: jiff::Timestamp,
    #[sqlx(try_from = "jiff_sqlx::Timestamp")]
    pub played_at_minute: jiff::Timestamp,
    pub track_name: String,
    pub track_artist_names: Vec<String>,
    #[sqlx(try_from = "common::sql_time::NullableTimestamp")]
    pub last_known_listen: Option<jiff::Timestamp>,
    pub is_listening: Option<bool>,
}

#[derive(serde::Serialize)]
struct CurrentUserResponse {
    user: CurrentUser,
}

async fn current_user(State(state): State<SpotState>, jar: CookieJar) -> Response {
    let user = user_or_redirect!(state, jar, "/spot/current");
    let current = sqlx::query_as::<_, CurrentUser>(
        "select
            distinct on(u.id) u.id as user_id,
            u.name as user_name,
            p.id as play_id,
            p.played_at,
            p.played_at_minute,
            p.name as track_name,
            p.artist_names as track_artist_names,
            p.last_known_listen,
            extract(epoch from(now() - p.last_known_listen)) < 60 as is_listening
        from spot.users u inner join spot.plays p on u.id = p.user_id
        where u.id = $1
        order by u.id, p.played_at desc, p.id",
    )
    .bind(user.id)
    .fetch_optional(&state.pool)
    .await;

    match current {
        Ok(Some(user)) => axum::Json(CurrentUserResponse { user }).into_response(),
        Ok(None) => (
            StatusCode::NOT_FOUND,
            axum::Json(serde_json::json!({ "error": "no plays yet" })),
        )
            .into_response(),
        Err(e) => failed("fetching current user", e),
    }
}

#[derive(serde::Serialize)]
struct AuthTokenResponse {
    token: String,
}

async fn auth_token(State(state): State<SpotState>, jar: CookieJar) -> Response {
    let user = user_or_redirect!(state, jar, "/spot/api/token");
    match spotify::get_user_access_token(&state, &user).await {
        Ok(token) => axum::Json(AuthTokenResponse { token }).into_response(),
        // signing in again is what gives the permission back
        Err(e) if e.downcast_ref::<crate::UserAccessRevokedError>().is_some() => {
            to_login(&state, "/spot")
        }
        Err(e) => failed("fetching access token", e),
    }
}

#[derive(sqlx::FromRow, Debug, serde::Serialize, serde::Deserialize)]
pub struct UserTop {
    pub artist_names: Vec<String>,
    pub count: Option<i64>,
}

#[derive(serde::Serialize)]
struct TopResponse {
    top: Vec<UserTop>,
}

async fn user_top(State(state): State<SpotState>, jar: CookieJar) -> Response {
    let user = user_or_redirect!(state, jar, "/spot/top");
    let top = sqlx::query_as::<_, UserTop>(
        "with src as (
            select artist_names, count(*)
            from spot.plays
            where user_id = $1
            group by artist_names
        )
        select artist_names, count
        from src
        order by count desc
        limit 10",
    )
    .bind(user.id)
    .fetch_all(&state.pool)
    .await;

    match top {
        Ok(top) => axum::Json(TopResponse { top }).into_response(),
        Err(e) => failed("fetching user top", e),
    }
}

#[derive(sqlx::FromRow, serde::Serialize)]
struct TopSong {
    spotify_id: String,
    name: String,
    artist_names: Vec<String>,
    count: i64,
}

#[derive(serde::Serialize)]
struct SongsResponse {
    songs: Vec<TopSong>,
}

/// The songs played most, each named as in its last play. Of those played as
/// often, the one heard last is first.
async fn top_songs(State(state): State<SpotState>, jar: CookieJar) -> Response {
    let user = user_or_redirect!(state, jar, "/spot");
    let songs = sqlx::query_as::<_, TopSong>(
        "with ranked as (
            select spotify_id, name, artist_names, played_at,
                count(*) over (partition by spotify_id) as count,
                row_number() over (partition by spotify_id order by played_at desc, id desc) as nth
            from spot.plays
            where user_id = $1
        )
        select spotify_id, name, artist_names, count
        from ranked
        where nth = 1
        order by count desc, played_at desc
        limit 10",
    )
    .bind(user.id)
    .fetch_all(&state.pool)
    .await;

    match songs {
        Ok(songs) => axum::Json(SongsResponse { songs }).into_response(),
        Err(e) => failed("fetching top songs", e),
    }
}

#[derive(serde::Serialize)]
struct RecentResponse {
    count: usize,
    recent: Vec<models::Play>,
}

#[derive(Default, serde::Deserialize, serde::Serialize)]
struct RecentParams {
    days: Option<u64>,
    /// The most plays to list, all of them without one.
    limit: Option<u32>,
    /// An IANA time zone, for which day a play falls on.
    tz: Option<String>,
}
impl RecentParams {
    fn range_days(&self) -> i64 {
        self.days.unwrap_or(7) as i64
    }
    fn range_start(&self) -> Timestamp {
        SignedDuration::from_hours(24)
            .checked_mul(self.range_days().try_into().unwrap_or(i32::MAX))
            .and_then(|range| Timestamp::now().checked_sub(range).ok())
            // 2021-03-01T00:00:00Z
            .unwrap_or(Timestamp::constant(1_614_556_800, 0))
    }
    /// The zone asked for, or UTC without one that exists. Browsers report some
    /// old names, which the zone data of a system may leave out.
    fn zone(&self) -> TimeZone {
        self.tz
            .as_ref()
            .and_then(|tz| TimeZoneDatabase::bundled().get(tz).ok())
            .unwrap_or(TimeZone::UTC)
    }
}

async fn recent(
    State(state): State<SpotState>,
    jar: CookieJar,
    Query(params): Query<RecentParams>,
) -> Response {
    let user = user_or_redirect!(state, jar, "/spot/recent");
    let recent = sqlx::query_as::<_, models::Play>(
        "select *
        from spot.plays
        where user_id = $1
            and played_at > $2
        order by played_at desc
        limit $3",
    )
    .bind(user.id)
    .bind(params.range_start().to_sqlx())
    .bind(params.limit.map(i64::from))
    .fetch_all(&state.pool)
    .await;

    match recent {
        Ok(recent) => axum::Json(RecentResponse {
            count: recent.len(),
            recent,
        })
        .into_response(),
        Err(e) => failed("fetching recent plays", e),
    }
}

#[derive(serde::Serialize)]
struct SummaryResponse {
    summary: Vec<models::PlaySummary>,
}

async fn summary(
    State(state): State<SpotState>,
    jar: CookieJar,
    Query(params): Query<RecentParams>,
) -> Response {
    let user = user_or_redirect!(state, jar, "/spot/summary");
    let played = sqlx::query_scalar::<_, jiff_sqlx::Timestamp>(
        "select played_at from spot.plays
        where user_id = $1
            and played_at > $2
        order by played_at desc",
    )
    .bind(user.id)
    .bind(params.range_start().to_sqlx())
    .fetch_all(&state.pool)
    .await;

    match played {
        Ok(played) => {
            let played = played.into_iter().map(|at| at.to_jiff());
            let summary = plays_per_day(played, &params.zone());
            axum::Json(SummaryResponse { summary }).into_response()
        }
        Err(e) => failed("fetching play summary", e),
    }
}

/// Count plays, latest first, by the day each started on in `tz`.
fn plays_per_day(
    played: impl Iterator<Item = Timestamp>,
    tz: &TimeZone,
) -> Vec<models::PlaySummary> {
    let mut days: Vec<models::PlaySummary> = vec![];
    for at in played {
        let date = at.to_zoned_datetime(tz.clone()).date();
        match days.last_mut() {
            Some(day) if day.date == date => day.count += 1,
            _ => days.push(models::PlaySummary { date, count: 1 }),
        }
    }
    days
}

/// What a user decides about their account.
#[derive(serde::Serialize, serde::Deserialize)]
struct Settings {
    /// Whether the poll saves what they play.
    save_plays: bool,
}

async fn settings(State(state): State<SpotState>, jar: CookieJar) -> Response {
    let user = user_or_redirect!(state, jar, "/spot");
    axum::Json(Settings {
        save_plays: user.poll_enabled,
    })
    .into_response()
}

/// Answers with the settings as they are now. Only takes json, which another
/// site can't send here.
async fn change_settings(
    State(state): State<SpotState>,
    jar: CookieJar,
    axum::Json(wanted): axum::Json<Settings>,
) -> Response {
    let user = user_or_redirect!(state, jar, "/spot");
    let changed =
        sqlx::query("update spot.users set poll_enabled = $2, modified = now() where id = $1")
            .bind(user.id)
            .bind(wanted.save_plays)
            .execute(&state.pool)
            .await;
    match changed {
        Ok(_) => {
            tracing::info!(user_id = %user.id, save_plays = %wanted.save_plays, "changed settings");
            axum::Json(wanted).into_response()
        }
        Err(e) => failed("changing settings", e),
    }
}

// ---------------------------------------------------------------------------
// Tokens and users
// ---------------------------------------------------------------------------

/// What travels to Spotify and back as the `state` of a sign in.
#[derive(Debug, serde::Serialize, serde::Deserialize)]
struct OneTimeLoginToken {
    token: String,
    redirect: Option<String>,
}

async fn new_one_time_login_token(pool: &PgPool, redirect: Option<String>) -> Result<String> {
    let mut buffer = uuid::Uuid::encode_buffer();
    let s = uuid::Uuid::new_v4()
        .simple()
        .encode_lower(&mut buffer)
        .to_string();
    let s = serde_json::to_string(&OneTimeLoginToken { token: s, redirect })
        .map_err(|e| crate::StringError(format!("token json error {}", e)))?;
    let token = base64::engine::general_purpose::URL_SAFE.encode(&s);
    insert_one_time_token(pool, &token).await?;
    Ok(token)
}

/// Where the sign in that made this token was headed.
fn login_redirect(token: &str) -> Option<String> {
    let bytes = base64::engine::general_purpose::URL_SAFE
        .decode(token)
        .ok()?;
    let token: OneTimeLoginToken = serde_json::from_slice(&bytes).ok()?;
    token.redirect.filter(|path| is_site_path(path))
}

pub(crate) async fn insert_one_time_token(pool: &PgPool, token: &str) -> Result<()> {
    // sign ins nobody finished
    sqlx::query("delete from spot.one_time_tokens where expires <= now()")
        .execute(pool)
        .await
        .map_err(|e| crate::StringError(format!("failed to delete old one-time tokens: {e}")))?;
    let expires = Timestamp::now()
        .checked_add(SignedDuration::from_secs(LOGIN_SECONDS))
        .map_err(|e| crate::StringError(format!("error computing token expiry: {e}")))?;
    sqlx::query("insert into spot.one_time_tokens (token, expires) values ($1, $2)")
        .bind(token)
        .bind(expires.to_sqlx())
        .execute(pool)
        .await
        .map_err(|e| crate::StringError(format!("failed to insert one-time token: {:?}", e)))?;
    Ok(())
}

async fn is_valid_one_time_login_token(pool: &PgPool, auth: &SpotifyAuthCallback) -> bool {
    consume_one_time_token(pool, &auth.state)
        .await
        .unwrap_or_else(|e| {
            tracing::error!(error = %e, "error checking a sign in");
            false
        })
}

pub(crate) async fn consume_one_time_token(pool: &PgPool, token: &str) -> Result<bool> {
    let row = sqlx::query(
        "delete from spot.one_time_tokens
         where token = $1 and expires > now()
         returning token",
    )
    .bind(token)
    .fetch_optional(pool)
    .await
    .map_err(|e| crate::StringError(format!("failed to consume one-time token: {:?}", e)))?;
    Ok(row.is_some())
}

fn get_new_auth_token(email: &str) -> String {
    let mut buffer = uuid::Uuid::encode_buffer();
    let s = uuid::Uuid::new_v4()
        .simple()
        .encode_lower(&mut buffer)
        .to_string();
    let s = format!("{}:{}", email, s);
    let b = crypto::sha256(s.as_bytes());
    hex::encode(&b)
}

async fn upsert_user(
    pool: &PgPool,
    config: &crate::config::Config,
    access: &spotify::SpotifyAccess,
    name_email: &spotify::SpotifyNameEmail,
    new_auth_token: &str,
) -> Result<models::User> {
    let scopes = access
        .scope
        .split_whitespace()
        .map(|s| s.to_string())
        .collect::<Vec<_>>();
    let access_expires = spotify::access_expires(access.expires_in)?;

    let enc_key = config.enc_key.as_key_ref();
    let access_token = crypto::encrypt(access.access_token.as_bytes(), enc_key)?;
    let refresh_token = crypto::encrypt(
        access
            .refresh_token
            .as_ref()
            .ok_or_else(|| crate::StringError("missing refresh token".to_string()))?
            .as_bytes(),
        enc_key,
    )?;
    let auth_token = crypto::hmac_sign(new_auth_token, config.enc_key.as_key_ref().key);
    let mut tr = pool
        .begin()
        .await
        .map_err(|e| format!("error starting user transaction {:?}", e))?;
    // sessions that ran out, anyone's
    sqlx::query("delete from spot.auth_tokens where expires <= now()")
        .execute(&mut *tr)
        .await
        .map_err(|e| format!("failed to delete old auth tokens {:?}", e))?;
    let user = sqlx::query_as::<_, models::User>(
        "insert into
        spot.users (
            email, name, scopes,
            access_token,
            refresh_token,
            access_expires,
            auth_token
        )
        values ($1, $2, $3, $4, $5, $6, $7)
        on conflict (email) do update set name = excluded.name, scopes = excluded.scopes,
        access_token = excluded.access_token,
        refresh_token = excluded.refresh_token,
        access_expires = excluded.access_expires, auth_token = excluded.auth_token,
        modified = now(), revoked = false
        returning *",
    )
    .bind(&name_email.email)
    .bind(
        name_email
            .display_name
            .as_ref()
            .unwrap_or(&name_email.email),
    )
    .bind(scopes.as_slice())
    .bind(access_token.encode())
    .bind(refresh_token.encode())
    .bind(access_expires)
    .bind(&auth_token)
    .fetch_one(&mut *tr)
    .await
    .map_err(|e| format!("error upserting user {:?}", e))?;
    let expires = Timestamp::now()
        .checked_add(SignedDuration::from_secs(
            config.auth_expiration_seconds as i64,
        ))
        .map_err(|e| format!("error creating expiration timestamp: {e}"))?;
    sqlx::query(
        "insert into
        spot.auth_tokens (
            hash, user_id, expires
        )
        values ($1, $2, $3)",
    )
    .bind(&auth_token)
    .bind(user.id)
    .bind(expires.to_sqlx())
    .execute(&mut *tr)
    .await
    .map_err(|e| format!("failed to insert user auth token {:?}", e))?;
    tr.commit()
        .await
        .map_err(|e| format!("error committing user insert {:?}", e))?;

    Ok(user)
}

/// Who a browser is signed in as. That it can't be looked up is an error, as
/// it says nothing about whether they are.
async fn get_auth_user(
    pool: &PgPool,
    jar: &CookieJar,
    config: &crate::config::Config,
) -> Result<Option<models::User>> {
    let Some(cookie) = jar.get(AUTH_COOKIE) else {
        return Ok(None);
    };
    let hash = crypto::hmac_sign(cookie.value(), config.enc_key.as_key_ref().key);
    let user = sqlx::query_as::<_, models::User>(
        "select u.*
        from spot.users u
            inner join spot.auth_tokens at
            on u.id = at.user_id
        where hash = $1 and expires > now()",
    )
    .bind(&hash)
    .fetch_optional(pool)
    .await?;
    Ok(user)
}

// ---------------------------------------------------------------------------
// Plays
// ---------------------------------------------------------------------------

/// What is kept of a Spotify track.
#[derive(Debug, PartialEq)]
struct Track {
    spotify_id: String,
    name: String,
    artist_names: Vec<String>,
    artist_ids: Vec<String>,
    album_name: String,
    album_id: String,
    album_images: serde_json::Value,
    duration: SignedDuration,
}

impl Track {
    /// `None` for what isn't in Spotify's catalog: a local file or an ad has no id.
    fn parse(track: &serde_json::Value) -> Result<Option<Self>> {
        if track["id"].is_null() {
            return Ok(None);
        }
        let text = |value: &serde_json::Value, what: &str| -> Result<String> {
            Ok(value
                .as_str()
                .ok_or_else(|| format!("track {what}: unexpected shape {track}"))?
                .to_string())
        };
        let album_images = track["album"]["images"].clone();
        if album_images.is_null() {
            return Err(format!("track album images: unexpected shape {track}").into());
        }
        let artists = track["artists"]
            .as_array()
            .ok_or_else(|| format!("track artists: unexpected shape {track}"))?;
        let duration_ms = track["duration_ms"]
            .as_i64()
            .ok_or_else(|| format!("track duration: unexpected shape {track}"))?;
        Ok(Some(Track {
            spotify_id: text(&track["id"], "id")?,
            name: text(&track["name"], "name")?,
            artist_names: artists
                .iter()
                .map(|a| text(&a["name"], "artist name"))
                .collect::<Result<_>>()?,
            artist_ids: artists
                .iter()
                .map(|a| text(&a["id"], "artist id"))
                .collect::<Result<_>>()?,
            album_name: text(&track["album"]["name"], "album name")?,
            album_id: text(&track["album"]["id"], "album id")?,
            album_images,
            duration: SignedDuration::from_millis(duration_ms),
        }))
    }
}

/// Save a play that is going on, along with its track.
async fn insert_play(
    pool: &PgPool,
    user: &models::User,
    track: &Track,
    played_at: Timestamp,
) -> Result<()> {
    sqlx::query(
        "insert into spot.tracks
        (spotify_id, name, artist_names, artist_ids, album_name, album_id, album_images)
        values
        ($1, $2, $3, $4, $5, $6, $7)
        on conflict (spotify_id) do update set
        name = excluded.name, artist_names = excluded.artist_names,
        artist_ids = excluded.artist_ids,
        album_name = excluded.album_name, album_id = excluded.album_id,
        album_images = excluded.album_images,
        modified = now()",
    )
    .bind(&track.spotify_id)
    .bind(&track.name)
    .bind(track.artist_names.as_slice())
    .bind(track.artist_ids.as_slice())
    .bind(&track.album_name)
    .bind(&track.album_id)
    .bind(&track.album_images)
    .execute(pool)
    .await
    .map_err(|e| format!("failed to upsert track {e}"))?;
    let new_play = sqlx::query_as::<_, models::NewPlay>(
        "insert into spot.plays
        (user_id, spotify_id, played_at, played_at_minute, name, artist_names, last_known_listen)
        values
        ($1, $2, $3, $4, $5, $6, now())
        on conflict (user_id, spotify_id, played_at_minute) do update set
        modified = now(),
        last_known_listen = excluded.last_known_listen
        returning id, created, modified",
    )
    .bind(user.id)
    .bind(&track.spotify_id)
    .bind(played_at.to_sqlx())
    .bind(utils::truncate_to_minute(played_at)?.to_sqlx())
    .bind(&track.name)
    .bind(track.artist_names.as_slice())
    .fetch_one(pool)
    .await
    .map_err(|e| format!("failed to insert play {e}"))?;
    if new_play.created == new_play.modified {
        tracing::info!(user_id = %user.id, track_name = %track.name, "new play");
    }
    Ok(())
}

/// An entry of Spotify's recently played list, and when the song started.
fn parse_history_item(item: &serde_json::Value) -> Result<Option<(Track, Timestamp)>> {
    let Some(track) = Track::parse(&item["track"])? else {
        return Ok(None);
    };
    let ended_at = item["played_at"]
        .as_str()
        .ok_or_else(|| format!("played_at: unexpected shape {item}"))?
        .parse::<Timestamp>()?;
    let played_at = ended_at - track.duration;
    Ok(Some((track, played_at)))
}

/// Save the last songs a new user played before they signed in.
async fn load_history(state: &SpotState, user: &models::User) -> Result<()> {
    let recent = spotify::get_history(state, user).await?;
    let items = recent["items"]
        .as_array()
        .ok_or_else(|| format!("items: unexpected shape {recent}"))?;
    let mut plays: Vec<(Track, Timestamp)> = vec![];
    for item in items {
        let (track, played_at) = match parse_history_item(item) {
            Ok(Some(parsed)) => parsed,
            Ok(None) => continue,
            // one entry nobody can read is no reason to lose the others
            Err(e) => {
                tracing::warn!(user_id = %user.id, error = %e, "skipping a recently played entry");
                continue;
            }
        };
        let listed = plays.iter().any(|(other, at)| {
            other.spotify_id == track.spotify_id
                && played_at.duration_since(*at).abs() <= same_play(&track)
        });
        if !listed {
            plays.push((track, played_at));
        }
    }
    insert_history(&state.pool, user, &plays).await
}

/// Two starts of a song that are this close are of one play.
fn same_play(track: &Track) -> SignedDuration {
    track.duration * 9 / 10
}

/// Save plays from before, latest first, but those the poll has seen the end
/// of already. In one statement, as the database is far from one of the servers.
async fn insert_history(
    pool: &PgPool,
    user: &models::User,
    plays: &[(Track, Timestamp)],
) -> Result<()> {
    let mut items = vec![];
    for (track, played_at) in plays {
        items.push(serde_json::json!({
            "spotify_id": track.spotify_id,
            "name": track.name,
            "artist_names": track.artist_names,
            "artist_ids": track.artist_ids,
            "album_name": track.album_name,
            "album_id": track.album_id,
            "album_images": track.album_images,
            "played_at": played_at,
            "played_at_minute": utils::truncate_to_minute(*played_at)?,
            "since": *played_at - same_play(track),
            "until": *played_at + same_play(track),
        }));
    }
    sqlx::query(
        "with items as (
            select * from jsonb_to_recordset($2) as item(
                spotify_id text, name text, artist_names text[], artist_ids text[],
                album_name text, album_id text, album_images jsonb,
                played_at timestamptz, played_at_minute timestamptz,
                since timestamptz, until timestamptz
            )
        ), fresh as (
            select * from items where not exists (
                select 1 from spot.plays
                where plays.user_id = $1
                    and plays.spotify_id = items.spotify_id
                    and plays.played_at between items.since and items.until
            )
        ), saved as (
            insert into spot.tracks
            (spotify_id, name, artist_names, artist_ids, album_name, album_id, album_images)
            select distinct on (spotify_id)
                spotify_id, name, artist_names, artist_ids, album_name, album_id, album_images
            from fresh
            order by spotify_id, played_at desc
            on conflict (spotify_id) do update set
            name = excluded.name, artist_names = excluded.artist_names,
            artist_ids = excluded.artist_ids,
            album_name = excluded.album_name, album_id = excluded.album_id,
            album_images = excluded.album_images,
            modified = now()
        )
        insert into spot.plays
        (user_id, spotify_id, played_at, played_at_minute, name, artist_names)
        select $1, spotify_id, played_at, played_at_minute, name, artist_names
        from fresh
        on conflict (user_id, spotify_id, played_at_minute) do nothing",
    )
    .bind(user.id)
    .bind(serde_json::Value::Array(items))
    .execute(pool)
    .await
    .map_err(|e| format!("failed to insert recently played {e}"))?;
    Ok(())
}

async fn revoke_user(pool: &PgPool, user: &models::User) -> Result<()> {
    tracing::info!(user_id = %user.id, "revoking user");
    sqlx::query(
        "update spot.users
            set revoked = true
            where id = $1",
    )
    .bind(user.id)
    .execute(pool)
    .await
    .map_err(|e| crate::StringError(format!("failed updating user revoked status {:?}", e)))?;
    Ok(())
}

/// After this long without hearing a song, it is being played again.
const AWAY: SignedDuration = SignedDuration::from_mins(30);
/// A song this far in has just started.
const JUST_STARTED: SignedDuration = SignedDuration::from_secs(30);

/// Whether a song that was also the last play is another play of it, and not
/// the rest of the same one: nobody heard it for a while, or it is back at its
/// start with enough time gone by to have finished. Spotify only says what is
/// playing and how far in it is.
fn plays_again(
    latest: &models::Play,
    duration: SignedDuration,
    progress: Option<SignedDuration>,
    now: Timestamp,
) -> bool {
    let last_heard = latest.last_known_listen.unwrap_or(latest.played_at);
    if now.duration_since(last_heard) > AWAY {
        return true;
    }
    progress.is_some_and(|progress| {
        let earlier = now.duration_since(latest.played_at) - progress;
        progress < JUST_STARTED && earlier >= duration * 9 / 10
    })
}

/// Save what the user is playing now.
async fn poll_user(state: &SpotState, user: &models::User) -> Result<()> {
    let pool = &state.pool;
    let current = match spotify::get_currently_playing(state, user).await {
        Ok(Some(current)) => current,
        Ok(None) => return Ok(()),
        Err(e) if e.downcast_ref::<crate::UserAccessRevokedError>().is_some() => {
            return revoke_user(pool, user).await;
        }
        Err(e) => return Err(e),
    };
    if current["is_playing"] != true {
        return Ok(());
    }
    let Some(track) = Track::parse(&current["item"])? else {
        tracing::debug!(user_id = %user.id, "currently playing for user is not a track");
        return Ok(());
    };

    sqlx::query(
        "update spot.users
            set last_known_listen = now()
            where id = $1",
    )
    .bind(user.id)
    .execute(pool)
    .await
    .map_err(|e| format!("failed updating user last known listen {e}"))?;
    let latest = sqlx::query_as::<_, models::Play>(
        "select * from spot.plays where user_id = $1
        order by played_at desc
        limit 1",
    )
    .bind(user.id)
    .fetch_optional(pool)
    .await
    .map_err(|e| format!("failed fetching latest play {e}"))?;

    let now = Timestamp::now();
    let progress = current["progress_ms"]
        .as_i64()
        .map(SignedDuration::from_millis);
    let played_at = match latest.filter(|play| play.spotify_id == track.spotify_id) {
        Some(play) if !plays_again(&play, track.duration, progress, now) => {
            sqlx::query(
                "update spot.plays
                    set modified = now(),
                        last_known_listen = now()
                    where id = $1",
            )
            .bind(play.id)
            .execute(pool)
            .await
            .map_err(|e| format!("failed updating play last known listen {e}"))?;
            return Ok(());
        }
        // Spotify's timestamp may still be the last play's
        Some(_) => now - progress.unwrap_or_default(),
        None => {
            let millis = current["timestamp"].as_i64().ok_or_else(|| {
                format!("currently playing timestamp: unexpected shape {current}")
            })?;
            Timestamp::from_millisecond(millis)?
        }
    };
    insert_play(pool, user, &track, played_at).await
}

/// Save what everyone is playing. Returns how long to hold off when Spotify
/// says there were too many calls.
pub async fn poll_users(state: &SpotState) -> Result<Option<Duration>> {
    let pool = &state.pool;
    let now = Timestamp::now();
    let ago = |secs: i64| {
        now.checked_sub(SignedDuration::from_secs(secs))
            .map(|t| t.to_sqlx())
            .map_err(|e| crate::StringError(format!("error subtracting {secs}s from now: {e}")))
    };
    let two_minutes_ago = ago(120)?;
    let ten_seconds_ago = ago(10)?;
    let thirty_seconds_ago = ago(30)?;

    let active_users = sqlx::query_as::<_, models::User>(
        "select * from spot.users
        where
            revoked is false
            and poll_enabled is true
            and (
                (last_known_listen >= $1 and last_poll < $2)
                or last_known_listen is null
                or last_poll is null
            )",
    )
    .bind(two_minutes_ago)
    .bind(ten_seconds_ago)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("error getting active users for poll {:?}", e))?;

    let inactive_users = sqlx::query_as::<_, models::User>(
        "select * from spot.users
        where last_known_listen < $1
            and last_poll < $2
            and revoked is false
            and poll_enabled is true",
    )
    .bind(two_minutes_ago)
    .bind(thirty_seconds_ago)
    .fetch_all(pool)
    .await
    .map_err(|e| format!("error getting inactive users for poll {:?}", e))?;

    let active_users_count = active_users.len();
    let inactive_users_count = inactive_users.len();

    let mut users = HashMap::with_capacity(active_users.len() + inactive_users.len());
    for u in active_users.into_iter().chain(inactive_users) {
        users.insert(u.id, u);
    }

    tracing::debug!(
        users_count = %users.len(),
        active_users = %active_users_count,
        inactive_users = %inactive_users_count,
        "polling users"
    );
    for user in users.values() {
        let mut conn = match pool.acquire().await {
            Ok(c) => c,
            Err(e) => {
                tracing::error!(error = ?e, "error acquiring connection for user poll");
                continue;
            }
        };

        // pg_try_advisory_lock never waits, so no lock timeout is needed
        use sqlx::Row;
        let locked: bool = match sqlx::query("select pg_try_advisory_lock($1)")
            .bind(user.id)
            .fetch_one(&mut *conn)
            .await
        {
            Ok(row) => row.get(0),
            Err(e) => {
                tracing::error!(user_id = %user.id, error = ?e, "error acquiring advisory lock for user poll");
                continue;
            }
        };

        if !locked {
            tracing::debug!(user_id = %user.id, "could not acquire advisory lock, skipping");
            continue;
        }

        let mut hold_off = None;
        if let Err(e) = poll_user(state, user).await {
            tracing::error!(
                user_id = %user.id,
                error = %e,
                "error polling currently playing for user"
            );
            hold_off = e
                .downcast_ref::<spotify::SpotifyError>()
                .and_then(|e| e.retry_after);
        }

        if let Err(e) = sqlx::query(
            "update spot.users
                set last_poll = now(), modified = now()
                where id = $1",
        )
        .bind(user.id)
        .execute(pool)
        .await
        {
            tracing::error!(user_id = %user.id, error = ?e, "error setting last_poll for user")
        }

        let _ = sqlx::query("select pg_advisory_unlock($1)")
            .bind(user.id)
            .execute(&mut *conn)
            .await;

        // the limit is the app's, not the user's
        if hold_off.is_some() {
            return Ok(hold_off);
        }
    }
    Ok(None)
}

/// The longest wait taken from Spotify, whatever it asks for.
const MAX_HOLD_OFF: Duration = Duration::from_secs(60 * 60);

async fn background_currently_playing_poll(state: SpotState) {
    let interval = Duration::from_secs(state.config.poll_interval_seconds);
    let mut wait = interval;
    loop {
        tokio::time::sleep(wait).await;
        wait = match poll_users(&state).await {
            Ok(hold_off) => interval.max(hold_off.unwrap_or_default().min(MAX_HOLD_OFF)),
            Err(e) => {
                tracing::error!(error = ?e, "error while running background currently playing poll");
                interval
            }
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use common::db::init_pool;

    async fn test_pool() -> PgPool {
        let config = crate::Config::load();
        let url = common::test_utils::own_database(&config.db_url);
        init_pool(&url).expect("the test db's url")
    }

    // ---------------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------------

    /// Wipe all spot schema tables so each test starts from a clean slate.
    async fn clean_spot_db(pool: &PgPool) {
        common::test_utils::truncate_tables(
            pool,
            &[
                "spot.plays",
                "spot.tracks",
                "spot.auth_tokens",
                "spot.one_time_tokens",
                "spot.users",
            ],
        )
        .await;
    }

    // ---------------------------------------------------------------------------
    // RecentParams – pure logic tests (no DB needed)
    // ---------------------------------------------------------------------------

    fn days(days: u64) -> RecentParams {
        RecentParams {
            days: Some(days),
            ..Default::default()
        }
    }

    #[test]
    fn recent_params_default_range_days_is_7() {
        assert_eq!(RecentParams::default().range_days(), 7);
    }

    #[test]
    fn recent_params_custom_range_days() {
        assert_eq!(days(30).range_days(), 30);
    }

    #[test]
    fn recent_params_zone_has_to_exist() {
        let zone = |tz: Option<&str>| {
            let params = RecentParams {
                tz: tz.map(str::to_string),
                ..Default::default()
            };
            params.zone().iana_name().map(str::to_string)
        };
        // the last is an old name, which Chrome still reports
        for tz in ["America/New_York", "Asia/Kolkata", "Asia/Calcutta"] {
            assert_eq!(zone(Some(tz)).as_deref(), Some(tz));
        }
        for tz in [None, Some(""), Some("Mars/Olympus"), Some("../UTC")] {
            assert_eq!(zone(tz).as_deref(), Some("UTC"), "{tz:?}");
        }
    }

    #[test]
    fn plays_count_for_the_day_they_started_on() {
        let played = [
            "2026-12-24T14:00:00Z",
            // 11 at night and 1 in the morning in New York
            "2026-12-24T06:00:00Z",
            "2026-12-24T04:00:00Z",
            "2026-12-22T12:00:00Z",
        ];
        let count = |tz: &str| {
            let played = played.iter().map(|at| at.parse().unwrap());
            let tz = TimeZoneDatabase::bundled().get(tz).unwrap();
            plays_per_day(played, &tz)
                .iter()
                .map(|day| (day.date.to_string(), day.count))
                .collect::<Vec<_>>()
        };
        let days = |days: &[(&str, i64)]| -> Vec<(String, i64)> {
            days.iter().map(|(d, n)| (d.to_string(), *n)).collect()
        };
        assert_eq!(count("UTC"), days(&[("2026-12-24", 3), ("2026-12-22", 1)]));
        assert_eq!(
            count("America/New_York"),
            days(&[("2026-12-24", 2), ("2026-12-23", 1), ("2026-12-22", 1)])
        );
        assert!(plays_per_day(std::iter::empty(), &TimeZone::UTC).is_empty());
    }

    #[test]
    fn recent_params_range_start_is_in_the_past() {
        let params = days(7);
        let start = params.range_start();
        assert!(
            start < Timestamp::now(),
            "range_start should be in the past"
        );
    }

    #[test]
    fn recent_params_range_start_is_approximately_correct() {
        let params = days(7);
        let start = params.range_start();
        let diff_secs = Timestamp::now().duration_since(start).as_secs();
        assert!(
            (604_798..=604_802).contains(&diff_secs),
            "range_start should be approximately 7 days ago, diff={diff_secs}s"
        );
    }

    // ---------------------------------------------------------------------------
    // Tracks and plays - pure logic tests (no DB needed)
    // ---------------------------------------------------------------------------

    fn track_json(id: serde_json::Value) -> serde_json::Value {
        serde_json::json!({
            "id": id,
            "name": "Harbor Lights",
            "duration_ms": 200_000,
            "artists": [{ "name": "Ana", "id": "a1" }, { "name": "Low Field", "id": "a2" }],
            "album": { "name": "Salt Pond", "id": "al1", "images": [] },
        })
    }

    #[test]
    fn tracks_are_read_from_spotifys_shape() {
        let track = Track::parse(&track_json("t1".into())).unwrap().unwrap();
        assert_eq!(track.spotify_id, "t1");
        assert_eq!(track.artist_names, ["Ana", "Low Field"]);
        assert_eq!(track.artist_ids, ["a1", "a2"]);
        assert_eq!(track.album_name, "Salt Pond");
        assert_eq!(track.duration, SignedDuration::from_secs(200));
    }

    #[test]
    fn what_has_no_id_is_not_a_track() {
        // a local file, and an ad
        for item in [track_json(serde_json::Value::Null), serde_json::Value::Null] {
            assert_eq!(Track::parse(&item).unwrap(), None);
        }
    }

    #[test]
    fn a_track_missing_a_part_is_an_error() {
        for part in ["name", "duration_ms", "artists", "album"] {
            let mut track = track_json("t1".into());
            track.as_object_mut().unwrap().remove(part);
            assert!(Track::parse(&track).is_err(), "without {part}");
        }
    }

    #[test]
    fn a_song_heard_again_is_another_play() {
        let now = Timestamp::now();
        let secs = SignedDuration::from_secs;
        // a play that started this long ago, last heard this long ago
        let play = |started: i64, heard: Option<i64>| models::Play {
            id: 1,
            user_id: 1,
            spotify_id: "t1".to_string(),
            played_at: now - secs(started),
            played_at_minute: now - secs(started),
            name: "Harbor Lights".to_string(),
            artist_names: vec![],
            last_known_listen: heard.map(|s| now - secs(s)),
            created: now,
            modified: now,
        };
        let again = |play: models::Play, progress: Option<i64>| {
            plays_again(&play, secs(200), progress.map(secs), now)
        };

        // still going
        assert!(!again(play(60, Some(10)), Some(60)));
        // jumped back before it could have finished
        assert!(!again(play(60, Some(10)), Some(5)));
        // paused for a while, then picked up where it was
        assert!(!again(play(900, Some(780)), Some(125)));
        // on repeat: back at the start a song's length later
        assert!(again(play(205, Some(10)), Some(5)));
        // the second time around is one more play, not one per poll
        assert!(!again(play(15, Some(10)), Some(15)));
        // put on again hours later, wherever it picks up
        assert!(again(play(9000, Some(8800)), Some(100)));
        assert!(again(play(9000, None), None));
        // an answer without the position is taken as the same play
        assert!(!again(play(205, Some(10)), None));
    }

    #[test]
    fn a_sign_in_only_leads_back_here() {
        for path in ["/spot", "/spot/top?days=3", "/"] {
            assert!(is_site_path(path), "{path}");
        }
        for path in [
            "",
            "spot",
            ".example.com/spot",
            "@example.com",
            "//example.com",
            "https://example.com",
            "/spot/login",
        ] {
            assert!(!is_site_path(path), "{path}");
        }
    }

    #[test]
    fn a_login_token_carries_its_redirect() {
        let token = |redirect: Option<&str>| {
            let token = OneTimeLoginToken {
                token: "abc".to_string(),
                redirect: redirect.map(str::to_string),
            };
            base64::engine::general_purpose::URL_SAFE.encode(serde_json::to_string(&token).unwrap())
        };
        // one of these paddings puts a `?` where base64 needs its last two letters
        for path in ["/spot?a=1", "/spot/?a=1", "/spot/a?a=1"] {
            assert_eq!(login_redirect(&token(Some(path))).as_deref(), Some(path));
        }
        assert_eq!(login_redirect(&token(None)), None);
        assert_eq!(login_redirect(&token(Some("//example.com"))), None);
        assert_eq!(login_redirect("not a token"), None);
    }

    // ---------------------------------------------------------------------------
    // get_new_auth_token – pure logic tests (no DB needed)
    // ---------------------------------------------------------------------------

    #[test]
    fn get_new_auth_token_returns_hex_string() {
        let token = get_new_auth_token("test@example.com");
        assert!(!token.is_empty());
        assert!(
            token.chars().all(|c| c.is_ascii_hexdigit()),
            "auth token should be a hex string, got: {token}"
        );
    }

    #[test]
    fn get_new_auth_token_is_not_deterministic() {
        let t1 = get_new_auth_token("user@example.com");
        let t2 = get_new_auth_token("user@example.com");
        assert_ne!(t1, t2, "two calls should produce different tokens");
    }

    #[test]
    fn get_new_auth_token_differs_per_email() {
        let t1 = get_new_auth_token("alice@example.com");
        let t2 = get_new_auth_token("bob@example.com");
        assert_ne!(t1, t2);
    }

    #[test]
    fn get_new_auth_token_length_is_64() {
        let token = get_new_auth_token("len@example.com");
        assert_eq!(token.len(), 64, "hex-encoded SHA-256 must be 64 chars");
    }

    // ---------------------------------------------------------------------------
    // OneTimeLoginToken – serialization tests (no DB needed)
    // ---------------------------------------------------------------------------

    #[test]
    fn one_time_login_token_serializes_without_redirect() {
        let t = OneTimeLoginToken {
            token: "abc123".to_string(),
            redirect: None,
        };
        let json = serde_json::to_string(&t).unwrap();
        let back: OneTimeLoginToken = serde_json::from_str(&json).unwrap();
        assert_eq!(back.token, "abc123");
        assert!(back.redirect.is_none());
    }

    #[test]
    fn one_time_login_token_serializes_with_redirect() {
        let t = OneTimeLoginToken {
            token: "xyz789".to_string(),
            redirect: Some("/spot/top".to_string()),
        };
        let json = serde_json::to_string(&t).unwrap();
        let back: OneTimeLoginToken = serde_json::from_str(&json).unwrap();
        assert_eq!(back.token, "xyz789");
        assert_eq!(back.redirect.as_deref(), Some("/spot/top"));
    }

    // ---------------------------------------------------------------------------
    // DB tests – one_time_token lifecycle
    // ---------------------------------------------------------------------------

    #[tokio::test]
    async fn test_insert_and_consume_token() {
        let pool = test_pool().await;
        clean_spot_db(&pool).await;

        let token = "test-insert-consume-token";
        insert_one_time_token(&pool, token)
            .await
            .expect("insert should succeed");

        let consumed = consume_one_time_token(&pool, token)
            .await
            .expect("consume should not error");
        assert!(consumed, "first consume should return true");
    }

    #[tokio::test]
    async fn test_token_can_only_be_consumed_once() {
        let pool = test_pool().await;
        clean_spot_db(&pool).await;

        let token = "test-consume-once-token";
        insert_one_time_token(&pool, token)
            .await
            .expect("insert should succeed");

        let first = consume_one_time_token(&pool, token)
            .await
            .expect("first consume should not error");
        assert!(first, "first consume should return true");

        let second = consume_one_time_token(&pool, token)
            .await
            .expect("second consume should not error");
        assert!(
            !second,
            "second consume should return false (already consumed)"
        );
    }

    #[tokio::test]
    async fn test_consume_nonexistent_token() {
        let pool = test_pool().await;
        clean_spot_db(&pool).await;

        let consumed = consume_one_time_token(&pool, "never-inserted-token-xyz")
            .await
            .expect("consume should not error");
        assert!(
            !consumed,
            "consuming a nonexistent token should return false"
        );
    }

    #[tokio::test]
    async fn test_consume_expired_token() {
        let pool = test_pool().await;
        clean_spot_db(&pool).await;

        let token = "test-expired-token";
        let past = Timestamp::now() - SignedDuration::from_secs(10);
        sqlx::query("insert into spot.one_time_tokens (token, expires) values ($1, $2)")
            .bind(token)
            .bind(past.to_sqlx())
            .execute(&pool)
            .await
            .expect("inserting expired token should succeed");

        let consumed = consume_one_time_token(&pool, token)
            .await
            .expect("consume should not error");
        assert!(!consumed, "an expired token should not be consumable");
    }

    #[tokio::test]
    async fn test_new_one_time_login_token_round_trip() {
        let pool = test_pool().await;
        clean_spot_db(&pool).await;

        let tok = new_one_time_login_token(&pool, None)
            .await
            .expect("generating token should succeed");

        let auth = SpotifyAuthCallback {
            state: tok,
            ..Default::default()
        };

        assert!(
            is_valid_one_time_login_token(&pool, &auth).await,
            "token should be valid immediately after creation"
        );

        assert!(
            !is_valid_one_time_login_token(&pool, &auth).await,
            "token should not be valid after it has been consumed"
        );
    }

    #[tokio::test]
    async fn test_new_one_time_login_token_with_redirect() {
        let pool = test_pool().await;
        clean_spot_db(&pool).await;

        let tok = new_one_time_login_token(&pool, Some("/spot/top".to_string()))
            .await
            .expect("generating token with redirect should succeed");

        let bytes = base64::engine::general_purpose::URL_SAFE
            .decode(&tok)
            .expect("token should be valid base64");
        let json: OneTimeLoginToken =
            serde_json::from_slice(&bytes).expect("token payload should deserialise");
        assert_eq!(json.redirect.as_deref(), Some("/spot/top"));

        let auth = SpotifyAuthCallback {
            state: tok,
            ..Default::default()
        };
        assert!(
            is_valid_one_time_login_token(&pool, &auth).await,
            "redirect token should be valid"
        );
    }

    // ---------------------------------------------------------------------------
    // DB tests – token count after truncate
    // ---------------------------------------------------------------------------

    #[tokio::test]
    async fn test_clean_spot_db_wipes_tokens() {
        let pool = test_pool().await;
        clean_spot_db(&pool).await;

        insert_one_time_token(&pool, "tok-a").await.unwrap();
        insert_one_time_token(&pool, "tok-b").await.unwrap();

        let count: i64 = sqlx::query_scalar("select count(*) from spot.one_time_tokens")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 2);

        clean_spot_db(&pool).await;

        let after: i64 = sqlx::query_scalar("select count(*) from spot.one_time_tokens")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(after, 0, "clean_spot_db should truncate all tokens");
    }
}
