//! Calls to Spotify: its account service for tokens, and its web api.

use std::time::Duration;

use common::{crypto, utils, Result};
use reqwest::header::RETRY_AFTER;
use reqwest::StatusCode;

use crate::{models, SpotResources};

/// One client for every call, with timeouts: the listening poll asks about one
/// user at a time, so a call that hangs would stop everybody's history.
pub fn client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .build()?)
}

/// An answer from Spotify that isn't a success.
#[derive(Debug)]
pub struct SpotifyError {
    call: &'static str,
    pub status: StatusCode,
    /// How long a 429 says to wait.
    pub retry_after: Option<Duration>,
    body: String,
}

impl SpotifyError {
    /// The user took back their permission, or changed their password.
    fn is_revoked(&self) -> bool {
        serde_json::from_str::<serde_json::Value>(&self.body)
            .is_ok_and(|b| b["error"] == "invalid_grant")
    }
}

impl std::fmt::Display for SpotifyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let body: String = self.body.chars().take(200).collect();
        write!(
            f,
            "{}: spotify answered {}: {body}",
            self.call,
            self.status.as_u16()
        )
    }
}
impl std::error::Error for SpotifyError {}

/// Send a request, turning any answer but a success into a [`SpotifyError`].
async fn send(call: &'static str, request: reqwest::RequestBuilder) -> Result<reqwest::Response> {
    let asked = common::trace::upstream("Spotify", request.send());
    let resp = asked.await.map_err(|e| format!("{call}: {e}"))?;
    let status = resp.status();
    if status.is_success() {
        return Ok(resp);
    }
    let retry_after = resp
        .headers()
        .get(RETRY_AFTER)
        .and_then(|v| v.to_str().ok()?.parse().ok())
        .map(Duration::from_secs);
    Err(Box::new(SpotifyError {
        call,
        status,
        retry_after,
        body: resp.text().await.unwrap_or_default(),
    }))
}

async fn json<T: serde::de::DeserializeOwned>(
    call: &'static str,
    resp: reqwest::Response,
) -> Result<T> {
    Ok(resp
        .json()
        .await
        .map_err(|e| format!("{call}: unexpected answer: {e}"))?)
}

#[derive(serde::Deserialize, Debug)]
pub struct SpotifyAccess {
    pub access_token: String,
    pub scope: String,
    pub expires_in: u64,
    pub refresh_token: Option<String>,
}

/// Ask the account service for tokens, with a sign in's code or a refresh token.
async fn token(
    state: &SpotResources,
    call: &'static str,
    form: &[(&str, &str)],
) -> Result<SpotifyAccess> {
    let config = &state.config;
    let request = state
        .http
        .post(format!("{}/api/token", config.spotify_accounts_url))
        .basic_auth(&config.spotify_client_id, Some(&config.spotify_secret_id))
        .form(form);
    json(call, send(call, request).await?).await
}

pub async fn new_spotify_access_token(state: &SpotResources, code: &str) -> Result<SpotifyAccess> {
    let form = [
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", &state.config.spotify_redirect_url()),
    ];
    token(state, "new access token", &form).await
}

async fn refresh_access_token(state: &SpotResources, refresh_token: &str) -> Result<SpotifyAccess> {
    let form = [
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_token),
    ];
    let access = token(state, "refresh access token", &form).await;
    match &access {
        Err(e)
            if e.downcast_ref::<SpotifyError>()
                .is_some_and(SpotifyError::is_revoked) =>
        {
            Err(Box::new(crate::UserAccessRevokedError))
        }
        _ => access,
    }
}

#[derive(serde::Deserialize)]
pub struct SpotifyNameEmail {
    /// Not every account has one.
    pub display_name: Option<String>,
    pub email: String,
}

pub async fn get_new_user_name_email(
    state: &SpotResources,
    access: &SpotifyAccess,
) -> Result<SpotifyNameEmail> {
    let call = "get user";
    let request = state
        .http
        .get(format!("{}/v1/me", state.config.spotify_api_url))
        .bearer_auth(&access.access_token);
    json(call, send(call, request).await?).await
}

/// When to stop using a token that lasts `expires_in` seconds, as epoch
/// seconds: a minute early, so that none runs out on its way.
pub fn access_expires(expires_in: u64) -> Result<i64> {
    Ok(utils::now_seconds()? + expires_in.saturating_sub(60) as i64)
}

/// What the user is playing, or `None` when it is nothing.
pub async fn get_currently_playing(
    state: &SpotResources,
    user: &models::User,
) -> Result<Option<serde_json::Value>> {
    let call = "get currently playing";
    let access_token = get_user_access_token(state, user).await?;
    let request = state
        .http
        .get(format!(
            "{}/v1/me/player/currently-playing",
            state.config.spotify_api_url
        ))
        .bearer_auth(access_token);
    let resp = send(call, request).await?;
    if resp.status() == StatusCode::NO_CONTENT {
        return Ok(None);
    }
    json(call, resp).await.map(Some)
}

pub async fn get_user_access_token(state: &SpotResources, user: &models::User) -> Result<String> {
    let enc_key = state.config.enc_key.as_key_ref();
    let decrypt = |token: &str| -> Result<String> {
        let bytes = crypto::decrypt(&crypto::Encrypted::decode(token)?, &[enc_key])?;
        Ok(String::from_utf8(bytes)?)
    };
    if user.access_expires > utils::now_seconds()? {
        return decrypt(&user.access_token);
    }

    tracing::info!(user_id = %user.id, "refreshing access token for user");
    let access = refresh_access_token(state, &decrypt(&user.refresh_token)?).await?;
    let enc_access = crypto::encrypt(access.access_token.as_bytes(), enc_key)?;
    // Spotify may hand out a new refresh token, and then the old one stops working
    let enc_refresh = match &access.refresh_token {
        Some(token) => Some(crypto::encrypt(token.as_bytes(), enc_key)?.encode()),
        None => None,
    };
    sqlx::query(
        "update spot.users
            set access_token = $1,
                access_expires = $2,
                refresh_token = coalesce($3, refresh_token),
                modified = now()
            where id = $4",
    )
    .bind(enc_access.encode())
    .bind(access_expires(access.expires_in)?)
    .bind(enc_refresh)
    .bind(user.id)
    .execute(&state.pool)
    .await
    .map_err(|e| format!("error saving refreshed access token: {e}"))?;

    Ok(access.access_token)
}

pub async fn get_history(state: &SpotResources, user: &models::User) -> Result<serde_json::Value> {
    let call = "get history";
    let access_token = get_user_access_token(state, user).await?;
    let request = state
        .http
        .get(format!(
            "{}/v1/me/player/recently-played?limit=50",
            state.config.spotify_api_url
        ))
        .bearer_auth(access_token);
    json(call, send(call, request).await?).await
}
