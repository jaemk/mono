//! The account api under `/tick/api` (tick-accounts.md).

use crate::accounts::{self, Account};
use crate::error::{ApiError, Result};
use crate::{data, recordings, State};
use axum::body::Body;
use axum::{
    extract::{Path, Query, State as AxumState},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use common::accounts::Client;
use serde::Deserialize;
use serde_json::{json, Value};

pub const SESSION_COOKIE: &str = "tick_session";

/// The client's address as the fly proxy saw it, which it sets on every
/// request it forwards.
pub const CLIENT_IP_HEADER: &str = "fly-client-ip";

/// The session token cookie (TACCT-6).
fn session_cookie(token: &str) -> Cookie<'static> {
    Cookie::build((SESSION_COOKIE, token.to_string()))
        .secure(true)
        .http_only(true)
        .same_site(SameSite::Lax)
        .max_age(time::Duration::days(accounts::SESSION_DAYS))
        .path("/tick")
        .build()
}

/// A cookie to pass to [`CookieJar::remove`], matching the path it was set
/// on.
fn expired() -> Cookie<'static> {
    Cookie::build(SESSION_COOKIE).path("/tick").build()
}

fn session_token(jar: &CookieJar) -> Option<String> {
    jar.get(SESSION_COOKIE).map(|c| c.value().to_string())
}

/// The account behind the session cookie, if it is live. A dead one is
/// dropped from the jar, and a live one sent again when it was extended.
async fn session(state: &State, jar: CookieJar) -> Result<(Option<Account>, CookieJar)> {
    let Some(token) = session_token(&jar) else {
        return Ok((None, jar));
    };
    Ok(match accounts::session_account(&state.db, &token).await? {
        Some((account, true)) => (Some(account), jar.add(session_cookie(&token))),
        Some((account, false)) => (Some(account), jar),
        None => (None, jar.remove(expired())),
    })
}

/// The signed in account, or `401 sign in first`.
async fn require(state: &State, jar: CookieJar) -> Result<(Account, CookieJar)> {
    match session(state, jar).await? {
        (Some(account), jar) => Ok((account, jar)),
        (None, _) => Err(ApiError::sign_in_first()),
    }
}

fn client_addr(headers: &HeaderMap) -> Option<&str> {
    headers.get(CLIENT_IP_HEADER).and_then(|v| v.to_str().ok())
}

/// Count a password check against the client's address (TACCT-9), and say
/// who the client is for the lock (TACCT-8) and its session's device.
fn limit(state: &State, headers: &HeaderMap) -> Result<Client> {
    accounts::check_limit(&state.limiter, client_addr(headers))?;
    let agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok());
    Ok(Client::new(client_addr(headers), agent))
}

/// A response that holds a secret, so no cache keeps it.
fn no_store() -> [(header::HeaderName, &'static str); 1] {
    [(header::CACHE_CONTROL, "no-store")]
}

/// The account and its new recovery code, shown once (TACCT-13).
fn signed_json(signed: &accounts::Signed) -> Value {
    let mut body = signed.account.json();
    body["recovery_code"] = json!(signed.recovery_code);
    body
}

/// Replace a session this browser held before, so it is not left behind.
async fn drop_old_session(state: &State, jar: &CookieJar) -> Result<()> {
    if let Some(old) = session_token(jar) {
        accounts::logout(&state.db, &old).await?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

/// The signed in account, or `{"username": null}` (TACCT-2, TACCT-17).
pub async fn me(AxumState(state): AxumState<State>, jar: CookieJar) -> Result<Response> {
    let (account, jar) = session(&state, jar).await?;
    let body = account.map_or_else(|| json!({ "username": null }), |a| a.json());
    Ok((jar, Json(body)).into_response())
}

#[derive(Deserialize)]
pub struct Credentials {
    pub username: String,
    pub password: String,
}

/// Create an account and sign it in (TACCT-5).
pub async fn signup(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<Credentials>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let signed = accounts::signup(&state.db, &req.username, &req.password, &client).await?;
    drop_old_session(&state, &jar).await?;
    let jar = jar.add(session_cookie(&signed.token));
    Ok((jar, no_store(), Json(signed_json(&signed))).into_response())
}

/// Sign in (TACCT-5).
pub async fn login(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<Credentials>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let (account, token) =
        accounts::login(&state.db, &req.username, &req.password, &client).await?;
    drop_old_session(&state, &jar).await?;
    let jar = jar.add(session_cookie(&token));
    Ok((jar, Json(account.json())).into_response())
}

/// End this browser's session (TACCT-7).
pub async fn logout(AxumState(state): AxumState<State>, jar: CookieJar) -> Result<Response> {
    drop_old_session(&state, &jar).await?;
    let jar = jar.remove(expired());
    Ok((jar, Json(json!({ "ok": true }))).into_response())
}

/// The account page's details (TACCT-16).
pub async fn account(AxumState(state): AxumState<State>, jar: CookieJar) -> Result<Response> {
    let (account, jar) = require(&state, jar).await?;
    let token = session_token(&jar).unwrap_or_default();
    let body = accounts::account_info(&state.db, &account, &token).await?;
    Ok((jar, Json(body)).into_response())
}

#[derive(Deserialize)]
pub struct PasswordRequest {
    pub current: String,
    pub new: String,
}

/// Change the password (TACCT-11); this browser gets a new session.
pub async fn change_password(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<PasswordRequest>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let (account, jar) = require(&state, jar).await?;
    let token =
        accounts::change_password(&state.db, &account, &req.current, &req.new, &client).await?;
    let jar = jar.add(session_cookie(&token));
    Ok((jar, Json(account.json())).into_response())
}

/// Change the username (TACCT-15).
pub async fn change_username(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<Credentials>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let (account, jar) = require(&state, jar).await?;
    let account =
        accounts::change_username(&state.db, &account, &req.username, &req.password, &client)
            .await?;
    Ok((jar, Json(account.json())).into_response())
}

#[derive(Deserialize)]
pub struct RecoverRequest {
    pub username: String,
    pub code: String,
    pub password: String,
}

/// Set a new password with a recovery code and sign in (TACCT-13).
pub async fn recover(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<RecoverRequest>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let signed =
        accounts::recover(&state.db, &req.username, &req.code, &req.password, &client).await?;
    drop_old_session(&state, &jar).await?;
    let jar = jar.add(session_cookie(&signed.token));
    Ok((jar, no_store(), Json(signed_json(&signed))).into_response())
}

#[derive(Deserialize)]
pub struct PasswordOnly {
    pub password: String,
}

/// Replace the recovery code (TACCT-13).
pub async fn new_recovery(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<PasswordOnly>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let (account, jar) = require(&state, jar).await?;
    let code = accounts::new_recovery(&state.db, &account, &req.password, &client).await?;
    Ok((jar, no_store(), Json(json!({ "recovery_code": code }))).into_response())
}

/// Sign out everywhere but this browser (TACCT-14).
pub async fn sign_out_others(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
) -> Result<Response> {
    let (account, jar) = require(&state, jar).await?;
    let token = session_token(&jar).unwrap_or_default();
    let ended = accounts::end_other_sessions(&state.db, &account, &token).await?;
    Ok((jar, Json(json!({ "ended": ended }))).into_response())
}

#[derive(Deserialize)]
pub struct IdRequest {
    pub id: i64,
}

/// Sign out one other device (TACCT-14).
pub async fn sign_out_device(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Json(req): Json<IdRequest>,
) -> Result<Response> {
    let (account, jar) = require(&state, jar).await?;
    let token = session_token(&jar).unwrap_or_default();
    accounts::end_session(&state.db, &account, req.id, &token).await?;
    Ok((jar, Json(json!({ "ok": true }))).into_response())
}

/// Delete the account and everything it holds (TACCT-12).
pub async fn delete_account(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<PasswordOnly>,
) -> Result<Response> {
    let client = limit(&state, &headers)?;
    let (account, jar) = require(&state, jar).await?;
    let keys = accounts::delete_account(&state.db, &account, &req.password, &client).await?;
    recordings::delete_best_effort(&state, &keys).await;
    let jar = jar.remove(expired());
    Ok((jar, Json(json!({ "ok": true }))).into_response())
}

// ---------------------------------------------------------------------------
// Settings, watches, and timings
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct SettingsRequest {
    pub settings: Value,
}

/// Save the page settings to the account (TACCT-18).
pub async fn settings(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Json(req): Json<SettingsRequest>,
) -> Result<Response> {
    let (account, jar) = require(&state, jar).await?;
    let settings = data::save_settings(&state.db, &account, &req.settings).await?;
    Ok((jar, Json(json!({ "settings": settings }))).into_response())
}

pub async fn list_watches(AxumState(state): AxumState<State>, jar: CookieJar) -> Result<Response> {
    let (account, jar) = require(&state, jar).await?;
    let body = data::list_watches(&state.db, &account).await?;
    Ok((jar, Json(body)).into_response())
}

#[derive(Deserialize)]
pub struct NameRequest {
    pub name: String,
}

pub async fn add_watch(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    Json(req): Json<NameRequest>,
) -> Result<Response> {
    let (account, jar) = require(&state, jar).await?;
    let body = data::add_watch(&state.db, &account, &req.name).await?;
    Ok((jar, Json(body)).into_response())
}

pub async fn rename_watch(
    AxumState(state): AxumState<State>,
    Path(id): Path<i64>,
    jar: CookieJar,
    Json(req): Json<NameRequest>,
) -> Result<Response> {
    let (account, jar) = require(&state, jar).await?;
    let body = data::rename_watch(&state.db, &account, id, &req.name).await?;
    Ok((jar, Json(body)).into_response())
}

pub async fn delete_watch(
    AxumState(state): AxumState<State>,
    Path(id): Path<i64>,
    jar: CookieJar,
) -> Result<Response> {
    let (account, jar) = require(&state, jar).await?;
    data::delete_watch(&state.db, &account, id).await?;
    Ok((jar, Json(json!({ "ok": true }))).into_response())
}

pub async fn list_timings(
    AxumState(state): AxumState<State>,
    Path(id): Path<i64>,
    jar: CookieJar,
) -> Result<Response> {
    let (account, jar) = require(&state, jar).await?;
    let body = data::list_timings(&state.db, &account, id).await?;
    Ok((jar, Json(body)).into_response())
}

#[derive(Deserialize)]
pub struct TimingRequest {
    pub positions: Value,
    pub note: Option<String>,
}

pub async fn add_timing(
    AxumState(state): AxumState<State>,
    Path(id): Path<i64>,
    jar: CookieJar,
    Json(req): Json<TimingRequest>,
) -> Result<Response> {
    let (account, jar) = require(&state, jar).await?;
    let body =
        data::add_timing(&state.db, &account, id, &req.positions, req.note.as_deref()).await?;
    Ok((jar, Json(body)).into_response())
}

pub async fn delete_timing(
    AxumState(state): AxumState<State>,
    Path(id): Path<i64>,
    jar: CookieJar,
) -> Result<Response> {
    let (account, jar) = require(&state, jar).await?;
    data::delete_timing(&state.db, &account, id).await?;
    Ok((jar, Json(json!({ "ok": true }))).into_response())
}

// ---------------------------------------------------------------------------
// Recordings
// ---------------------------------------------------------------------------

pub async fn list_recordings(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
) -> Result<Response> {
    let (account, jar) = require(&state, jar).await?;
    let body = recordings::list(&state, &account).await?;
    Ok((jar, Json(body)).into_response())
}

#[derive(Deserialize)]
pub struct UploadQuery {
    pub name: Option<String>,
    pub watch: Option<i64>,
}

/// Whether a request says its body is `audio/wav` (TACCT-10).
fn is_wav(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("audio/wav"))
}

/// Upload a recording, for an account allowed to (TACCT-21). The body is
/// read only once the account may upload, so nobody else can make the
/// server hold one.
pub async fn upload_recording(
    AxumState(state): AxumState<State>,
    Query(q): Query<UploadQuery>,
    headers: HeaderMap,
    jar: CookieJar,
    body: Body,
) -> Result<Response> {
    if !is_wav(&headers) {
        return Err(ApiError::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported",
            "send the recording as audio/wav",
        ));
    }
    let (account, jar) = require(&state, jar).await?;
    recordings::check_allowed(&account)?;
    // one byte over the limit, so a body past it reads as too large
    let body = axum::body::to_bytes(body, recordings::MAX_BYTES + 1)
        .await
        .map_err(|_| recordings::too_large())?;
    let body = recordings::upload(&state, &account, q.name.as_deref(), q.watch, &body).await?;
    Ok((jar, Json(body)).into_response())
}

/// A recording's audio as a download (TACCT-22).
pub async fn download_recording(
    AxumState(state): AxumState<State>,
    Path(id): Path<i64>,
    jar: CookieJar,
) -> Result<Response> {
    let (account, jar) = require(&state, jar).await?;
    let (name, bytes) = recordings::download(&state, &account, id).await?;
    let disposition = format!(
        "attachment; filename=\"{}\"",
        recordings::download_name(&name)
    );
    Ok((
        jar,
        [
            (header::CONTENT_TYPE, "audio/wav".to_string()),
            (header::CONTENT_DISPOSITION, disposition),
            (header::CACHE_CONTROL, "private, no-store".to_string()),
        ],
        bytes,
    )
        .into_response())
}

pub async fn delete_recording(
    AxumState(state): AxumState<State>,
    Path(id): Path<i64>,
    jar: CookieJar,
) -> Result<Response> {
    let (account, jar) = require(&state, jar).await?;
    recordings::delete(&state, &account, id).await?;
    Ok((jar, Json(json!({ "ok": true }))).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_cookie_attributes() {
        let c = session_cookie("tok");
        assert_eq!(c.name(), SESSION_COOKIE);
        assert_eq!(c.value(), "tok");
        assert_eq!(c.http_only(), Some(true));
        assert_eq!(c.secure(), Some(true));
        assert_eq!(c.same_site(), Some(SameSite::Lax));
        assert_eq!(c.path(), Some("/tick"));
        assert_eq!(c.max_age(), Some(time::Duration::days(30)));
    }

    #[test]
    fn only_audio_wav_is_a_wav() {
        let with = |v: &str| {
            let mut h = HeaderMap::new();
            h.insert(header::CONTENT_TYPE, v.parse().unwrap());
            h
        };
        assert!(is_wav(&with("audio/wav")));
        assert!(is_wav(&with("Audio/WAV; codecs=1")));
        assert!(!is_wav(&with("text/plain")));
        assert!(!is_wav(&with("audio/wave")));
        assert!(!is_wav(&HeaderMap::new()));
    }
}
