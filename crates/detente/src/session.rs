//! Who is signed in, kept in encrypted cookies: there is no database (DWEB-5).

use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use common::crypto::{decrypt_with_aad, encrypt_with_aad, Encrypted};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use crate::{github, Config, Resources, State};

const SESSION: &str = "detente";
const SIGNING_IN: &str = "detente-signing-in";
const WAY: &str = "detente-way";

/// How long a session cookie lasts unused, how long a sign in lasts however much it is used
/// (a refresh token's life), and how long one of signing in lasts.
const SESSION_SECS: i64 = 30 * 24 * 60 * 60;
const SIGNED_IN_SECS: i64 = 180 * 24 * 60 * 60;
const SIGNING_IN_SECS: i64 = 10 * 60;
/// How long the way last signed in with is remembered.
const WAY_SECS: i64 = 365 * 24 * 60 * 60;
/// How old a session whose token is never refreshed gets before its cookie is renewed.
const RENEW_SECS: i64 = 24 * 60 * 60;

/// How long a refreshed session is given to requests still holding the old one: a phone that
/// lost the answer with the new cookie asks again with the old.
const REFRESHED_FOR: Duration = Duration::from_secs(600);

/// What a refresh token gives, once it is here.
pub type Refreshed = Arc<tokio::sync::OnceCell<Session>>;

#[derive(Clone, Serialize, Deserialize)]
pub struct Session {
    pub login: String,
    pub token: String,
    /// When the token stops working, in unix seconds. `None` when it does not expire.
    pub expires: Option<i64>,
    pub refresh: Option<String>,
    /// When the session was last renewed, in unix seconds: at sign in, then with each new
    /// token.
    pub since: i64,
    /// When the user signed in, in unix seconds; `since` in cookies from before it was kept.
    #[serde(default)]
    pub first: Option<i64>,
    /// Whether the token is the OAuth app's, which acts wherever the user can (DWEB-48).
    #[serde(default)]
    pub wide: bool,
}

impl Session {
    /// Whether the session still stands at `now`: used in the last 30 days, and signed in
    /// within 180.
    fn stands(&self, now: i64) -> bool {
        now - self.since < SESSION_SECS && now - self.first.unwrap_or(self.since) < SIGNED_IN_SECS
    }

    /// The session used at `now`, when its cookie is to be put again so that it lasts on from
    /// there: a token that is refreshed does that by itself, an OAuth app's never is (DWEB-5).
    pub fn renewed(&self, now: i64) -> Option<Session> {
        let due = self.expires.is_none() && now - self.since >= RENEW_SECS;
        due.then(|| Session {
            first: Some(self.first.unwrap_or(self.since)),
            since: now,
            ..self.clone()
        })
    }
}

/// A sign in sent to GitHub and not back yet (DWEB-4).
#[derive(Serialize, Deserialize)]
pub struct SigningIn {
    pub state: String,
    pub verifier: String,
    pub next: String,
    pub since: i64,
    /// Whether it is a sign in with wider access, through the OAuth app.
    #[serde(default)]
    pub wide: bool,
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
    let sealed = encrypt_with_aad(&json, state.keys[0].as_key_ref(), of.as_bytes())
        .map_err(|e| e.to_string())?;
    let sealed = sealed.encode().replace('+', "-").replace('/', "_");
    Ok(jar.add(cookie(&state.config, of, sealed, secs)))
}

fn read<T: DeserializeOwned>(state: &Resources, jar: &CookieJar, of: &'static str) -> Option<T> {
    let value = jar.get(&name(&state.config, of))?.value();
    let sealed = Encrypted::decode(&value.replace('-', "+").replace('_', "/")).ok()?;
    // The keys share a name, so each is tried: the one that sealed it opens it.
    let opened = |key: &common::crypto::Key| {
        decrypt_with_aad(&sealed, &[key.as_key_ref()], of.as_bytes()).ok()
    };
    let json = state.keys.iter().find_map(opened)?;
    serde_json::from_slice(&json).ok()
}

/// Keeps who is signed in, and apart from it by which way, which outlasts the session.
pub fn put_session(state: &Resources, jar: CookieJar, s: &Session) -> Result<CookieJar, String> {
    let way = if s.wide { "oauth" } else { "app" };
    let jar = jar.add(cookie(&state.config, WAY, way.to_owned(), WAY_SECS));
    put(state, jar, SESSION, s, SESSION_SECS)
}

/// Whether this browser last signed in through the OAuth app (DWEB-48).
pub fn was_wide(state: &Resources, jar: &CookieJar) -> bool {
    jar.get(&name(&state.config, WAY))
        .is_some_and(|c| c.value() == "oauth")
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

/// Whether the request came with a session, also one that is over.
pub fn had(state: &Resources, jar: &CookieJar) -> bool {
    jar.get(&name(&state.config, SESSION))
        .is_some_and(|session| !session.value().is_empty())
}

pub fn end(state: &Resources, jar: CookieJar) -> CookieJar {
    jar.add(cookie(&state.config, SESSION, String::new(), 0))
}

/// The session of the request's cookies, when its user may still sign in.
pub fn session(state: &Resources, jar: &CookieJar) -> Option<Session> {
    let session: Session = read(state, jar, SESSION)?;
    (session.stands(now()) && state.config.allows(&session.login)).then_some(session)
}

/// `session`, or when its token has expired or is about to, the one its refresh token gives. A
/// refresh token works once, so requests sent together share what the first one got, and what it
/// got is kept though the browser went away before the answer (DWEB-7).
pub async fn fresh(state: &State, session: Session) -> Result<Session, github::Error> {
    if session.expires.is_none_or(|at| at - now() > 60) {
        return Ok(session);
    }
    let Some(refresh) = &session.refresh else {
        return Err(github::Error::SignedOut);
    };
    let used = common::auth::token_hash(refresh);
    let made = {
        let mut refreshed = state.refreshed.lock().unwrap_or_else(|e| e.into_inner());
        refreshed.retain(|_, (at, _)| at.elapsed() < REFRESHED_FOR);
        let (_, made) = (refreshed.entry(used)).or_insert_with(|| (Instant::now(), Arc::default()));
        made.clone()
    };
    let (state, refresh) = (state.clone(), refresh.clone());
    let ask = async move {
        let made = made.get_or_try_init(|| async {
            let grant = github::refresh(&state, &refresh).await?;
            // A session in use lasts on from here (DWEB-5).
            let first = session.first.unwrap_or(session.since);
            let mut made = grant.session(session.login, now());
            made.first = Some(first);
            Ok(made)
        });
        made.await.cloned()
    };
    // In a task of its own: a request is dropped when its browser goes away.
    let asked = tokio::spawn(ask).await;
    asked.unwrap_or_else(|e| Err(github::Error::Failed(format!("refreshing: {e}"))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_lasts_30_days_unused_and_180_in_all() {
        let day = 24 * 60 * 60;
        let session = |since: i64, first: Option<i64>| Session {
            login: "ann".into(),
            token: "t".into(),
            expires: None,
            refresh: None,
            since: since * day,
            first: first.map(|f| f * day),
            wide: false,
        };
        assert!(session(0, None).stands(29 * day));
        assert!(!session(0, None).stands(30 * day), "unused for 30 days");
        assert!(session(170, Some(0)).stands(179 * day), "renewed by use");
        assert!(
            !session(170, Some(0)).stands(180 * day),
            "signed in 180 days ago"
        );

        // A token that does not expire is not refreshed: the session is renewed by use itself.
        let used = session(10, None);
        assert!(used.renewed(10 * day + 60).is_none());
        let renewed = used.renewed(35 * day).unwrap();
        assert_eq!(
            (renewed.since, renewed.first),
            (35 * day, Some(10 * day)),
            "from its first day"
        );
        let mut expiring = session(10, None);
        expiring.expires = Some(20 * day);
        assert!(expiring.renewed(15 * day).is_none());
    }
}
