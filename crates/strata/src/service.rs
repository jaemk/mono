use axum::{
    extract::{FromRequestParts, Path, Query, State as AxumState},
    http::{header, request::Parts, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Redirect, Response},
    routing::{get, post},
    Json, Router,
};
use axum_extra::extract::cookie::CookieJar;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tower_http::{
    compression::CompressionLayer, services::ServeDir, set_header::SetResponseHeaderLayer,
};

use crate::{
    github::{self, Error},
    pack,
    session::{self, Session, SigningIn},
    Config, Resources, State,
};

/// Only the site's own scripts and its wasm run (STRATA-3).
const POLICY: &str = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; \
    style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; \
    worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/// How many packs pass through at once, from everyone, and how long one waits for its turn.
const PASSING: usize = 4;
const TURN: Duration = Duration::from_secs(20);

pub fn init(config: Config) -> Result<State, String> {
    if let Some(missing) = config.missing() {
        return Err(format!("{missing} is not set, or too short"));
    }
    let http = reqwest::Client::builder()
        .user_agent("strata-web")
        .timeout(github::WAIT)
        .read_timeout(github::WAIT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    Ok(Arc::new(Resources {
        key: common::crypto::Key::parse(&format!("strata:{}", config.session_key)),
        config,
        http,
        refreshed: Default::default(),
        reads: common::auth::Limiter::new(60.0, 2.0),
        packs: common::auth::Limiter::new(12.0, 60.0),
        passing: Arc::new(tokio::sync::Semaphore::new(PASSING)),
    }))
}

/// The page, from the npm package that `bin/strata-page.sh` installs.
const PAGE: &str = "crates/strata/web/node_modules/@jaemk/strata/web";

/// The page and its examples, which need nothing of the server but files (STRATA-1).
fn files() -> Router {
    let examples = ServeDir::new("crates/strata/assets");
    Router::new().fallback_service(ServeDir::new(PAGE).fallback(examples))
}

/// The site where nobody can sign in, as the page learns from `api/me`.
pub fn without_sign_in() -> Router {
    files().route("/api/me", get(|| async { Json(Value::Null) }))
}

pub fn router(state: State) -> Router {
    let set = |name: HeaderName, value| {
        SetResponseHeaderLayer::if_not_present(name, HeaderValue::from_static(value))
    };
    let own = Router::new()
        .route("/login", get(login))
        .route("/callback", get(callback))
        .route("/logout", post(logout))
        .route("/api/me", get(me))
        .route("/api/repos", get(repos))
        .route("/api/repo/{owner}/{repo}", get(repo))
        .layer(CompressionLayer::new())
        // A pack is compressed already.
        .route("/api/pack/{owner}/{repo}/{head}", get(history))
        .layer(set(header::CACHE_CONTROL, "private, no-store"))
        .with_state(state);
    let files = files()
        .layer(CompressionLayer::new())
        .layer(set(header::CACHE_CONTROL, "no-cache"));
    own.merge(files)
        .layer(set(header::CONTENT_SECURITY_POLICY, POLICY))
        .layer(set(header::REFERRER_POLICY, "no-referrer"))
        .layer(set(header::X_CONTENT_TYPE_OPTIONS, "nosniff"))
        // The session cookie is only sent over https; this keeps the first request there too.
        .layer(set(header::STRICT_TRANSPORT_SECURITY, "max-age=31536000"))
}

// ---------------------------------------------------------------------------
// Signing in
// ---------------------------------------------------------------------------

/// `next` when it is a path of this site, else the first page.
fn own_path(next: Option<String>) -> String {
    let own = |n: &String| {
        n.starts_with('/')
            && !n.starts_with("//")
            && !n.contains(['\\', '\r', '\n', '\t'])
            // It is kept in a cookie, which browsers drop over 4096 bytes.
            && n.len() <= 500
    };
    next.filter(own).unwrap_or_else(|| "/".into())
}

#[derive(Deserialize)]
struct Login {
    next: Option<String>,
    /// `oauth` to sign in through the OAuth app, where that is offered (STRATA-8).
    with: Option<String>,
}

async fn login(
    AxumState(state): AxumState<State>,
    Query(query): Query<Login>,
    jar: CookieJar,
) -> Response {
    let random = || common::crypto::rand_bytes(32).map(|b| URL_SAFE_NO_PAD.encode(b));
    let (Ok(nonce), Ok(verifier)) = (random(), random()) else {
        return said(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not start signing in.",
        );
    };
    let challenge = URL_SAFE_NO_PAD.encode(common::crypto::sha256(verifier.as_bytes()));
    let config = &state.config;
    let wide = config.wider() && query.with.as_deref() == Some("oauth");
    let mut url = reqwest::Url::parse(&config.github_url).expect("GitHub's url");
    url.set_path("/login/oauth/authorize");
    url.query_pairs_mut()
        .append_pair("client_id", config.client(wide).0)
        .append_pair("redirect_uri", &format!("{}/callback", config.origin))
        .append_pair("state", &nonce)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256");
    if wide {
        // The only scope that reads private repositories. It writes too, which nothing here does.
        url.query_pairs_mut().append_pair("scope", "repo");
    }
    let signing_in = SigningIn {
        state: nonce,
        verifier,
        next: own_path(query.next),
        since: session::now(),
        wide,
    };
    match session::put_signing_in(&state, jar, &signing_in) {
        Ok(jar) => (jar, Redirect::to(url.as_str())).into_response(),
        Err(e) => {
            tracing::error!("strata sign in cookie: {e}");
            said(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not start signing in.",
            )
        }
    }
}

#[derive(Deserialize)]
struct Callback {
    code: Option<String>,
    state: Option<String>,
}

async fn callback(
    AxumState(state): AxumState<State>,
    Query(query): Query<Callback>,
    jar: CookieJar,
) -> Response {
    let (signing_in, jar) = session::take_signing_in(&state, jar);
    let signing_in = signing_in.filter(|s| query.state.as_ref() == Some(&s.state));
    let (Some(signing_in), Some(code)) = (signing_in, query.code) else {
        // Still signed in, as when going back in the browser: nothing failed.
        if session::session(&state, &jar).is_some() {
            return (jar, Redirect::to("/")).into_response();
        }
        let failed = "The sign in was cancelled or took too long.";
        return (jar, said(StatusCode::BAD_REQUEST, failed)).into_response();
    };
    let signed_in = async {
        let wide = signing_in.wide;
        let grant = github::exchange(&state, wide, &code, &signing_in.verifier).await?;
        let user = github::get(&state, grant.token(), "/user").await?;
        let login = user["login"].as_str().unwrap_or_default().to_owned();
        Ok::<_, Error>(grant.session(login, wide))
    };
    let session = match signed_in.await {
        Ok(session) => session,
        Err(e) => {
            tracing::warn!("strata sign in: {e:?}");
            let failed = "GitHub couldn't sign you in. Please try again.";
            return (jar, said(StatusCode::BAD_GATEWAY, failed)).into_response();
        }
    };
    if !state.config.allows(&session.login) {
        tracing::warn!("strata refused {}", session.login);
        let _ = github::revoke(&state, session.wide, &session.token).await;
        let failed = "This GitHub account isn't allowed to use strata.";
        return (jar, said(StatusCode::FORBIDDEN, failed)).into_response();
    }
    match session::put_session(&state, jar, &session) {
        Ok(jar) => {
            // Without an installation there is no repository to choose from yet (STRATA-7).
            let installed = match session.wide || signing_in.next != "/" {
                true => true,
                false => has_installation(&state, &session.token).await,
            };
            let next = match (state.config.install_url(), installed) {
                (Some(install), false) => install,
                _ => signing_in.next,
            };
            (jar, Redirect::to(&next)).into_response()
        }
        Err(e) => {
            tracing::error!("strata session cookie: {e}");
            said(StatusCode::INTERNAL_SERVER_ERROR, "Could not sign in.")
        }
    }
}

async fn has_installation(state: &Resources, token: &str) -> bool {
    let found = github::get(state, token, "/user/installations?per_page=1").await;
    // When GitHub does not say, the page does.
    found.map_or(true, |found| found["total_count"] != 0)
}

/// A page saying what went wrong with signing in. `said` is written here, not by a visitor.
fn said(status: StatusCode, said: &'static str) -> Response {
    let html = [(header::CONTENT_TYPE, "text/html; charset=utf-8")];
    let page = format!(
        "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <title>strata</title><link rel=\"stylesheet\" href=\"/style.css\">\
         <p id=\"trouble\">{said} <a href=\"/\">Back to strata</a></p></html>"
    );
    (status, html, page).into_response()
}

/// Whether a request that changes something came from the site's own page.
fn own_origin(state: &State, headers: &HeaderMap) -> bool {
    let origin = headers.get(header::ORIGIN).and_then(|o| o.to_str().ok());
    origin == Some(state.config.origin.as_str())
}

async fn logout(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: CookieJar,
) -> Response {
    if !own_origin(&state, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if let Some(session) = session::session(&state, &jar) {
        if let Err(e) = github::revoke(&state, session.wide, &session.token).await {
            tracing::warn!("strata sign out: {e:?}");
        }
    }
    (session::end(&state, jar), StatusCode::NO_CONTENT).into_response()
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/// The session of an api request, refreshed when it was due, and the cookies to answer with.
struct SignedIn {
    session: Session,
    jar: CookieJar,
}

impl FromRequestParts<State> for SignedIn {
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &State) -> Result<Self, Response> {
        let jar = CookieJar::from_headers(&parts.headers);
        let Some(old) = session::session(state, &jar) else {
            return Err(refused(state, jar, Error::SignedOut));
        };
        let was = old.token.clone();
        let session = match session::fresh(state, old).await {
            Ok(session) => session,
            Err(e) => return Err(refused(state, jar, e)),
        };
        if !state.reads.take(&session.login, Instant::now()) {
            return Err(refused(state, jar, Error::RateLimited));
        }
        let renewed = session.renewed(session::now());
        let jar = match renewed.is_none() && session.token == was {
            true => jar,
            false => session::put_session(state, jar, renewed.as_ref().unwrap_or(&session))
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?,
        };
        Ok(SignedIn { session, jar })
    }
}

/// The answer to a request that failed: what went wrong in words (`error`), and of what `kind`.
fn refused(state: &State, jar: CookieJar, error: Error) -> Response {
    let (status, kind, said) = match error {
        Error::SignedOut => {
            let said = json!({ "error": "You've been signed out.", "kind": "signed_out" });
            let jar = session::end(state, jar);
            return (StatusCode::UNAUTHORIZED, jar, Json(said)).into_response();
        }
        Error::NotFound => (
            StatusCode::NOT_FOUND,
            "not_found",
            "This repo doesn't exist, or strata doesn't have access to it.".to_owned(),
        ),
        Error::Empty => (
            StatusCode::NOT_FOUND,
            "empty",
            "This repo doesn't have any commits yet.".to_owned(),
        ),
        Error::RateLimited => (
            StatusCode::TOO_MANY_REQUESTS,
            "rate_limited",
            "You've made a lot of requests. Try again in a few minutes.".to_owned(),
        ),
        Error::Failed(said) => {
            tracing::warn!("strata: {said}");
            (StatusCode::BAD_GATEWAY, "failed", said)
        }
    };
    (status, jar, Json(json!({ "error": said, "kind": kind }))).into_response()
}

fn answer(state: &State, jar: CookieJar, read: Result<Value, Error>) -> Response {
    match read {
        Ok(value) => (jar, Json(value)).into_response(),
        Err(e) => refused(state, jar, e),
    }
}

/// Who is signed in, without asking GitHub, or how one can.
async fn me(AxumState(state): AxumState<State>, jar: CookieJar) -> Json<Value> {
    Json(match session::session(&state, &jar) {
        Some(session) => json!({
            "login": session.login, "wide": session.wide, "install": state.config.install_url(),
        }),
        None => json!({ "wider": state.config.wider() }),
    })
}

async fn repos(AxumState(state): AxumState<State>, by: SignedIn) -> Response {
    let read = github::repos(&state, &by.session.token, by.session.wide).await;
    answer(&state, by.jar, read.map(Value::Array))
}

/// Whether `part` can be an owner or a repository's name, and nothing else in a path.
fn part_ok(part: &str) -> bool {
    let plain = |b: u8| b.is_ascii_alphanumeric() || b"-_.".contains(&b);
    (1..=100).contains(&part.len()) && part.bytes().all(plain) && !matches!(part, "." | "..")
}

/// What the page has to know of a repository to read its pack: `About` in strata's
/// `src/pack.rs`, with the full name it goes by now.
async fn repo(
    AxumState(state): AxumState<State>,
    Path((owner, name)): Path<(String, String)>,
    by: SignedIn,
) -> Response {
    let token = &by.session.token;
    let read = async {
        if !part_ok(&owner) || !part_ok(&name) {
            return Err(Error::NotFound);
        }
        let found = github::get(&state, token, &format!("/repos/{owner}/{name}")).await?;
        // It may have been renamed or moved, which git is not told about.
        let full = found["full_name"].as_str().unwrap_or_default();
        let (owner, name) = full.split_once('/').unwrap_or_default();
        if !part_ok(owner) || !part_ok(name) {
            return Err(Error::Failed("GitHub's answer was not understood".into()));
        }
        let refs = pack::refs(&state, token, full).await?;
        Ok(json!({
            "repo": full, "name": name, "url": found["html_url"],
            "head": refs.head, "tags": refs.tags,
        }))
    };
    let read = read.await;
    answer(&state, by.jar, read)
}

/// The history up to a commit, passed on from GitHub as it comes in (STRATA-10).
async fn history(
    AxumState(state): AxumState<State>,
    Path((owner, name, head)): Path<(String, String, String)>,
    by: SignedIn,
) -> Response {
    let SignedIn { session, jar } = by;
    let read = async {
        if !part_ok(&owner) || !part_ok(&name) || !pack::id_ok(&head) {
            return Err(Error::NotFound);
        }
        if !state.packs.take(&session.login, Instant::now()) {
            return Err(Error::RateLimited);
        }
        let turn = tokio::time::timeout(TURN, state.passing.clone().acquire_owned());
        let busy = || Error::Failed("The server is busy. Try again in a minute.".into());
        let permit = turn.await.ok().and_then(Result::ok).ok_or_else(busy)?;
        let repo = format!("{owner}/{name}");
        pack::history(&state, &session.token, &repo, &head, permit).await
    };
    match read.await {
        Ok(body) => {
            let kind = [(header::CONTENT_TYPE, "application/octet-stream")];
            (jar, kind, body).into_response()
        }
        Err(e) => refused(&state, jar, e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_path_of_the_site_is_gone_back_to() {
        let to = |next: &str| own_path(Some(next.to_owned()));
        assert_eq!(to("/?repo=a/b"), "/?repo=a/b");
        for other in ["", "https://x.y", "//x.y", "/\\x.y", "/a\nb"] {
            assert_eq!(to(other), "/", "{other}");
        }
        assert_eq!(to(&format!("/{}", "a".repeat(500))), "/");
    }

    #[test]
    fn a_name_is_one_part_of_a_path() {
        for good in ["jaemk", "a.b", ".github", "a_b-c"] {
            assert!(part_ok(good), "{good}");
        }
        for bad in ["", ".", "..", "a/b", "a%2fb", "a b", "a?b", "a#b", "é"] {
            assert!(!part_ok(bad), "{bad}");
        }
        assert!(!part_ok(&"a".repeat(101)));
    }
}
