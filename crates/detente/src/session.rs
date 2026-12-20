//! Who is signed in, kept in encrypted cookies: there is no database (DWEB-5).

use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use common::crypto::{decrypt_with_aad, encrypt_with_aad, Encrypted};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::time::{Duration, Instant};

use crate::{github, Config, Resources};

const SESSION: &str = "detente";
const SIGNING_IN: &str = "detente-signing-in";

/// How long a session cookie lasts, and one of signing in.
const SESSION_SECS: i64 = 30 * 24 * 60 * 60;
const SIGNING_IN_SECS: i64 = 10 * 60;

/// How long a refreshed session is given to requests still holding the old one.
const REFRESHED_FOR: Duration = Duration::from_secs(120);

#[derive(Clone, Serialize, Deserialize)]
pub struct Session {
    pub login: String,
    pub token: String,
    /// When the token stops working, in unix seconds. `None` when it does not expire.
    pub expires: Option<i64>,
    pub refresh: Option<String>,
    /// When the user signed in, in unix seconds.
    pub since: i64,
}

/// A sign in sent to GitHub and not back yet (DWEB-4).
#[derive(Serialize, Deserialize)]
pub struct SigningIn {
    pub state: String,
    pub verifier: String,
    pub next: String,
    pub since: i64,
}

pub fn now() -> i64 {
    common::utils::now_seconds().unwrap_or(i64::MAX)
}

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

fn put<T: Serialize>(
    state: &Resources,
    jar: CookieJar,
    of: &'static str,
    value: &T,
    secs: i64,
) -> Result<CookieJar, String> {
    let json = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    // Bound to the cookie's name, so one cannot stand in for the other.
    let sealed = encrypt_with_aad(&json, state.key.as_key_ref(), of.as_bytes())
        .map_err(|e| e.to_string())?;
    let sealed = sealed.encode().replace('+', "-").replace('/', "_");
    Ok(jar.add(cookie(&state.config, of, sealed, secs)))
}

fn read<T: DeserializeOwned>(state: &Resources, jar: &CookieJar, of: &'static str) -> Option<T> {
    let value = jar.get(&name(&state.config, of))?.value();
    let sealed = Encrypted::decode(&value.replace('-', "+").replace('_', "/")).ok()?;
    let json = decrypt_with_aad(&sealed, &[state.key.as_key_ref()], of.as_bytes()).ok()?;
    serde_json::from_slice(&json).ok()
}

pub fn put_session(state: &Resources, jar: CookieJar, s: &Session) -> Result<CookieJar, String> {
    put(state, jar, SESSION, s, SESSION_SECS)
}

pub fn put_signing_in(
    state: &Resources,
    jar: CookieJar,
    s: &SigningIn,
) -> Result<CookieJar, String> {
    put(state, jar, SIGNING_IN, s, SIGNING_IN_SECS)
}

/// The sign in under way, and the cookies without it: it is used once.
pub fn take_signing_in(state: &Resources, jar: CookieJar) -> (Option<SigningIn>, CookieJar) {
    let signing_in: Option<SigningIn> = read(state, &jar, SIGNING_IN);
    let signing_in = signing_in.filter(|s| now() - s.since < SIGNING_IN_SECS);
    let jar = jar.add(cookie(&state.config, SIGNING_IN, String::new(), 0));
    (signing_in, jar)
}

pub fn end(state: &Resources, jar: CookieJar) -> CookieJar {
    jar.add(cookie(&state.config, SESSION, String::new(), 0))
}

/// The session of the request's cookies, when its user may still sign in.
pub fn session(state: &Resources, jar: &CookieJar) -> Option<Session> {
    let session: Session = read(state, jar, SESSION)?;
    let fresh = now() - session.since < SESSION_SECS;
    (fresh && state.config.allows(&session.login)).then_some(session)
}

/// `session`, or when its token has expired or is about to, the one its refresh token gives. A
/// refresh token works once, so requests sent together share what the first one got (DWEB-7).
pub async fn fresh(state: &Resources, session: Session) -> Result<Session, github::Error> {
    if session.expires.is_none_or(|at| at - now() > 60) {
        return Ok(session);
    }
    let Some(refresh) = &session.refresh else {
        return Err(github::Error::SignedOut);
    };
    let used = common::auth::token_hash(refresh);
    let mut refreshed = state.refreshed.lock().await;
    refreshed.retain(|_, (at, _)| at.elapsed() < REFRESHED_FOR);
    if let Some((_, session)) = refreshed.get(&used) {
        return Ok(session.clone());
    }
    let grant = github::refresh(state, refresh).await?;
    let session = grant.session(session.login, session.since);
    refreshed.insert(used, (Instant::now(), session.clone()));
    Ok(session)
}
