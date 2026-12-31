//! Signing in with GitHub, sessions, and deleting an account (WAY-8, WAY-9, WAY-11, WAY-13).

use axum::{
    extract::{FromRequestParts, Query, State as AxumState},
    http::{header, request::Parts, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Redirect, Response},
    Json,
};
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use common::auth::{new_token, token_hash, CLIENT_IP_HEADER};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Instant;

use crate::{service::Failed, Config, Resources, State};

const SESSION: &str = "threeway";
const SIGNING_IN: &str = "threeway-signing-in";
const SESSION_SECS: i64 = 365 * 24 * 60 * 60;
const SIGNING_IN_SECS: i64 = 10 * 60;

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

/// A cookie's name: with https, one only this host can set.
fn name(config: &Config, name: &'static str) -> String {
    match config.secure() {
        true => format!("__Host-{name}"),
        false => name.to_owned(),
    }
}

fn cookie(config: &Config, of: &'static str, value: String, secs: i64) -> Cookie<'static> {
    // Lax, as GitHub's redirect back is from another site.
    Cookie::build((name(config, of), value))
        .path("/")
        .http_only(true)
        .secure(config.secure())
        .same_site(SameSite::Lax)
        .max_age(time::Duration::seconds(secs))
        .build()
}

fn without(config: &Config, jar: CookieJar, of: &'static str) -> CookieJar {
    jar.add(cookie(config, of, String::new(), 0))
}

fn read(config: &Config, jar: &CookieJar, of: &'static str) -> Option<String> {
    let value = jar.get(&name(config, of))?.value();
    (!value.is_empty()).then(|| value.to_owned())
}

// ---------------------------------------------------------------------------
// The signed in player
// ---------------------------------------------------------------------------

#[derive(Clone, sqlx::FromRow)]
pub struct Player {
    /// GitHub's id, which stays when a login is changed.
    pub id: i64,
    pub login: String,
}

async fn player(state: &Resources, jar: &CookieJar) -> Result<Option<Player>, sqlx::Error> {
    let Some(token) = read(&state.config, jar, SESSION) else {
        return Ok(None);
    };
    sqlx::query_as(
        "SELECT players.id, players.login FROM sessions JOIN players ON players.id = player_id
         WHERE token_hash = $1 AND expires_at > now()",
    )
    .bind(token_hash(&token))
    .fetch_optional(&state.db)
    .await
}

/// Whether a request that changes something came from the site's own page.
fn own_origin(state: &Resources, headers: &HeaderMap) -> bool {
    let origin = headers.get(header::ORIGIN).and_then(|o| o.to_str().ok());
    origin == Some(state.config.origin())
}

impl FromRequestParts<State> for Player {
    type Rejection = Failed;

    async fn from_request_parts(parts: &mut Parts, state: &State) -> Result<Self, Failed> {
        if parts.method != Method::GET && !own_origin(state, &parts.headers) {
            return Err(Failed::Refused(
                StatusCode::FORBIDDEN,
                "This did not come from the page.".into(),
            ));
        }
        let jar = CookieJar::from_headers(&parts.headers);
        let player = player(state, &jar).await?.ok_or(Failed::SignedOut)?;
        match state.pace.take(&player.id.to_string(), Instant::now()) {
            true => Ok(player),
            false => Err(Failed::Refused(
                StatusCode::TOO_MANY_REQUESTS,
                "That was a lot at once. Try again in a minute.".into(),
            )),
        }
    }
}

/// Who is signed in, and whether one can be.
pub async fn me(AxumState(state): AxumState<State>, jar: CookieJar) -> Result<Json<Value>, Failed> {
    let login = player(&state, &jar).await?.map(|player| player.login);
    Ok(Json(
        json!({ "offered": state.config.offers_sign_in(), "login": login }),
    ))
}

/// Deletes the player with their plays and sessions.
pub async fn delete(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    player: Player,
) -> Result<Response, Failed> {
    sqlx::query("DELETE FROM players WHERE id = $1")
        .bind(player.id)
        .execute(&state.db)
        .await?;
    let jar = without(&state.config, jar, SESSION);
    Ok((jar, StatusCode::NO_CONTENT).into_response())
}

pub async fn logout(
    AxumState(state): AxumState<State>,
    jar: CookieJar,
    _: Player,
) -> Result<Response, Failed> {
    let token = read(&state.config, &jar, SESSION).unwrap_or_default();
    sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
        .bind(token_hash(&token))
        .execute(&state.db)
        .await?;
    let jar = without(&state.config, jar, SESSION);
    Ok((jar, StatusCode::NO_CONTENT).into_response())
}

// ---------------------------------------------------------------------------
// Signing in
// ---------------------------------------------------------------------------

/// The page, on the day `n` when there is one.
fn page(config: &Config, n: Option<u32>) -> String {
    let day = n.map(|n| format!("?n={n}")).unwrap_or_default();
    format!("{}/{day}", config.url)
}

/// A page saying what went wrong with signing in.
fn said(status: StatusCode, said: &'static str) -> Response {
    let html = [(header::CONTENT_TYPE, "text/html; charset=utf-8")];
    let page = format!(
        "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <title>Threeway</title><link rel=\"stylesheet\" href=\"style.css\">\
         <p id=\"trouble\">{said} <a href=\"./\">Back to Threeway</a></p></html>"
    );
    (status, html, page).into_response()
}

fn too_fast(state: &Resources, headers: &HeaderMap) -> bool {
    let address = headers.get(CLIENT_IP_HEADER).and_then(|a| a.to_str().ok());
    !state.sign_ins.allow(address)
}

#[derive(Deserialize)]
pub struct Login {
    /// The day to come back to.
    n: Option<u32>,
}

pub async fn login(
    AxumState(state): AxumState<State>,
    Query(query): Query<Login>,
    headers: HeaderMap,
    jar: CookieJar,
) -> Response {
    let config = &state.config;
    if !config.offers_sign_in() {
        return said(StatusCode::NOT_FOUND, "Signing in is not set up.");
    }
    if too_fast(&state, &headers) {
        let failed = "That was a lot at once. Try again in a minute.";
        return said(StatusCode::TOO_MANY_REQUESTS, failed);
    }
    // The page is on other hosts too, where GitHub does not lead back to and the cookie is not.
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok());
    if host.is_some_and(|host| host != config.host()) {
        let day = query.n.map(|n| format!("?n={n}")).unwrap_or_default();
        return Redirect::to(&format!("{}/login{day}", config.url)).into_response();
    }
    let (Ok(nonce), Ok(verifier)) = (new_token(), new_token()) else {
        let failed = "Could not start signing in.";
        return said(StatusCode::INTERNAL_SERVER_ERROR, failed);
    };
    let challenge = URL_SAFE_NO_PAD.encode(common::crypto::sha256(verifier.as_bytes()));
    let mut url = reqwest::Url::parse(&config.github_url).expect("GitHub's url");
    url.set_path("/login/oauth/authorize");
    url.query_pairs_mut()
        .append_pair("client_id", &config.client_id)
        .append_pair("redirect_uri", &format!("{}/callback", config.url))
        .append_pair("state", &nonce)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256");
    let day = query.n.map(|n| n.to_string()).unwrap_or_default();
    let kept = format!("{nonce}.{verifier}.{day}");
    let jar = jar.add(cookie(config, SIGNING_IN, kept, SIGNING_IN_SECS));
    (jar, Redirect::to(url.as_str())).into_response()
}

#[derive(Deserialize)]
pub struct Callback {
    code: Option<String>,
    state: Option<String>,
}

pub async fn callback(
    AxumState(state): AxumState<State>,
    Query(query): Query<Callback>,
    jar: CookieJar,
) -> Result<Response, Failed> {
    let config = &state.config;
    let kept = read(config, &jar, SIGNING_IN).unwrap_or_default();
    let jar = without(config, jar, SIGNING_IN);
    let mut kept = kept.split('.');
    let nonce = kept.next().filter(|nonce| !nonce.is_empty());
    let verifier = kept.next().unwrap_or_default();
    let day = kept.next().and_then(|day| day.parse().ok());
    let right = nonce.is_some() && query.state.as_deref() == nonce;
    let Some(code) = query.code.filter(|_| right) else {
        // Still signed in, as when going back in the browser: nothing failed.
        if player(&state, &jar).await?.is_some() {
            return Ok((jar, Redirect::to(&page(config, None))).into_response());
        }
        let failed = "The sign in was cancelled or took too long.";
        return Ok((jar, said(StatusCode::BAD_REQUEST, failed)).into_response());
    };
    let asked = common::trace::upstream("GitHub for a sign in", who(&state, &code, verifier));
    let player = match asked.await {
        Ok(player) => player,
        Err(e) => {
            tracing::warn!("threeway sign in: {e}");
            let failed = "GitHub couldn't sign you in. Please try again.";
            return Ok((jar, said(StatusCode::BAD_GATEWAY, failed)).into_response());
        }
    };
    let token = new_token().map_err(|e| Failed::Broken(e.to_string()))?;
    let mut db = state.db.begin().await?;
    sqlx::query(
        "INSERT INTO players (id, login) VALUES ($1, $2)
         ON CONFLICT (id) DO UPDATE SET login = excluded.login",
    )
    .bind(player.id)
    .bind(&player.login)
    .execute(&mut *db)
    .await?;
    sqlx::query("DELETE FROM sessions WHERE expires_at < now()")
        .execute(&mut *db)
        .await?;
    sqlx::query(
        "INSERT INTO sessions (token_hash, player_id, expires_at)
         VALUES ($1, $2, now() + make_interval(secs => $3))",
    )
    .bind(token_hash(&token))
    .bind(player.id)
    .bind(SESSION_SECS as f64)
    .execute(&mut *db)
    .await?;
    db.commit().await?;
    let jar = jar.add(cookie(config, SESSION, token, SESSION_SECS));
    Ok((jar, Redirect::to(&page(config, day))).into_response())
}

/// Who `code` is for, asked with a token that is given back right after. An error is only logged.
async fn who(state: &Resources, code: &str, verifier: &str) -> Result<Player, String> {
    let (http, config) = (&state.http, &state.config);
    // Without the URL, whose query can hold what should not be logged.
    let failed = |e: reqwest::Error| e.without_url().to_string();
    let form = [
        ("client_id", config.client_id.as_str()),
        ("client_secret", &config.client_secret),
        ("code", code),
        ("code_verifier", verifier),
        ("redirect_uri", &format!("{}/callback", config.url)),
    ];
    let sent = http
        .post(format!("{}/login/oauth/access_token", config.github_url))
        .header("accept", "application/json")
        .form(&form)
        .send();
    let grant: Value = sent.await.map_err(failed)?.json().await.map_err(failed)?;
    let Some(token) = grant["access_token"].as_str() else {
        // A refused code is answered 200 with an error.
        return Err(format!("GitHub gave no token: {}", grant["error"]));
    };
    let asked = http
        .get(format!("{}/user", config.api_url))
        .bearer_auth(token)
        .header("accept", "application/vnd.github+json")
        .send()
        .await
        .and_then(|answer| answer.error_for_status());
    let user: Result<Value, _> = match asked {
        Ok(answer) => answer.json().await,
        Err(e) => Err(e),
    };
    let revoked = http
        .delete(format!(
            "{}/applications/{}/token",
            config.api_url, config.client_id
        ))
        .basic_auth(&config.client_id, Some(&config.client_secret))
        .json(&json!({ "access_token": token }))
        .send()
        .await
        .and_then(|answer| answer.error_for_status());
    if let Err(e) = revoked {
        tracing::warn!("threeway could not give a token back: {}", failed(e));
    }
    let user = user.map_err(failed)?;
    match (user["id"].as_i64(), user["login"].as_str()) {
        (Some(id), Some(login)) => Ok(Player {
            id,
            login: login.to_owned(),
        }),
        _ => Err("GitHub did not say who it is".into()),
    }
}
