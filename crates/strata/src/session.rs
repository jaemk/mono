//! Who is signed in, kept in encrypted cookies: there is no database (STRATA-5). The rules are
//! those of detente's sessions (`crates/detente/src/session.rs`).

use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use common::crypto::{decrypt_with_aad, encrypt_with_aad, Encrypted};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use crate::{github, Config, Resources, State};

const SESSION: &str = "strata";
const SIGNING_IN: &str = "strata-signing-in";

const DAY: i64 = 24 * 60 * 60;
/// How long a session lasts unused, and however much it is used (a refresh token's life).
const UNUSED_SECS: i64 = 30 * DAY;
const SIGNED_IN_SECS: i64 = 180 * DAY;
const SIGNING_IN_SECS: i64 = 10 * 60;

/// How long a refreshed session is given to requests still holding the old one.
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
    /// When the session was last renewed and when the user signed in, in unix seconds.
    pub since: i64,
    pub first: i64,
    /// Whether the token is the OAuth app's (STRATA-8).
    pub wide: bool,
}

impl Session {
    fn stands(&self, now: i64) -> bool {
        now - self.since < UNUSED_SECS && now - self.first < SIGNED_IN_SECS
    }

    /// The session used at `now`, when its cookie is to be put again so that it lasts on from
    /// there. A token that is refreshed does that by itself.
    pub fn renewed(&self, now: i64) -> Option<Session> {
        let due = self.expires.is_none() && now - self.since >= DAY;
        due.then(|| Session {
            since: now,
            ..self.clone()
        })
    }
}

/// A sign in sent to GitHub and not back yet (STRATA-4).
#[derive(Serialize, Deserialize)]
pub struct SigningIn {
    pub state: String,
    pub verifier: String,
    pub next: String,
    pub since: i64,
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
    put(state, jar, SESSION, s, UNUSED_SECS)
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
    (session.stands(now()) && state.config.allows(&session.login)).then_some(session)
}

/// `session`, or when its token has expired or is about to, the one its refresh token gives. A
/// refresh token works once, so requests sent together share what the first one got (STRATA-6).
pub async fn fresh(state: &State, session: Session) -> Result<Session, github::Error> {
    if session.expires.is_none_or(|at| at - now() > 60) {
        return Ok(session);
    }
    let Some(refresh) = session.refresh.clone() else {
        return Err(github::Error::SignedOut);
    };
    let used = common::auth::token_hash(&refresh);
    let made = {
        let mut refreshed = state.refreshed.lock().unwrap_or_else(|e| e.into_inner());
        refreshed.retain(|_, (at, _)| at.elapsed() < REFRESHED_FOR);
        let (_, made) = (refreshed.entry(used)).or_insert_with(|| (Instant::now(), Arc::default()));
        made.clone()
    };
    let state = state.clone();
    let ask = async move {
        let made = made.get_or_try_init(|| async {
            let grant = github::refresh(&state, &refresh).await?;
            let mut made = grant.session(session.login, false);
            made.first = session.first;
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
        let session = |since: i64, first: i64| Session {
            login: "ann".into(),
            token: "t".into(),
            expires: None,
            refresh: None,
            since: since * DAY,
            first: first * DAY,
            wide: false,
        };
        assert!(session(0, 0).stands(29 * DAY));
        assert!(!session(0, 0).stands(30 * DAY), "unused for 30 days");
        assert!(session(170, 0).stands(179 * DAY), "renewed by use");
        assert!(!session(170, 0).stands(180 * DAY), "signed in 180 days ago");

        let used = session(10, 10);
        assert!(used.renewed(10 * DAY + 60).is_none());
        let renewed = used.renewed(35 * DAY).unwrap();
        assert_eq!((renewed.since, renewed.first), (35 * DAY, 10 * DAY));
        let mut expiring = session(10, 10);
        expiring.expires = Some(20 * DAY);
        assert!(expiring.renewed(15 * DAY).is_none(), "refreshed instead");
    }
}
