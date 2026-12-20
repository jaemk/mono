use axum::{
    body::Body,
    extract::{FromRequestParts, Path, Query, State as AxumState},
    http::{header, request::Parts, HeaderMap, HeaderName, HeaderValue, Request, StatusCode},
    response::{IntoResponse, Redirect, Response},
    routing::{get, post},
    Json, Router,
};
use axum_extra::extract::cookie::CookieJar;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};
use tower::ServiceExt;
use tower_http::set_header::SetResponseHeaderLayer;

use crate::{
    config::without_port,
    github,
    session::{self, Session, SigningIn},
    Config, Resources, State,
};

/// Only the site's own script runs, so one in a comment would not (DWEB-3).
const POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self'; \
    img-src 'self' https: data:; connect-src 'self'; base-uri 'none'; form-action 'self'; \
    frame-ancestors 'none'";

/// The most files GitHub lists of a pull request, a hundred at a time.
const FILE_PAGES: u32 = 30;

pub fn init(config: Config) -> Result<State, String> {
    if let Some(missing) = config.missing() {
        return Err(format!("{missing} is not set, or too short"));
    }
    let http = reqwest::Client::builder()
        .user_agent("detente-web")
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    Ok(Arc::new(Resources {
        // The whole value is the secret, whatever it holds.
        key: common::crypto::Key::parse(&format!("detente:{}", config.session_key)),
        config,
        http,
        refreshed: Default::default(),
    }))
}

pub fn router(state: State) -> Router {
    let set = |name: HeaderName, value| {
        SetResponseHeaderLayer::if_not_present(name, HeaderValue::from_static(value))
    };
    Router::new()
        .route("/", get(index))
        .route("/pr/{owner}/{repo}/{number}", get(index))
        .route("/app.js", get(script))
        .route("/app.css", get(styles))
        .route("/login", get(login))
        .route("/callback", get(callback))
        .route("/logout", post(logout))
        .route("/api/me", get(me))
        .route("/api/pulls", get(pulls))
        .route("/api/pull/{owner}/{repo}/{number}", get(pull))
        .route("/api/pull/{owner}/{repo}/{number}/files", get(files))
        .route("/api/pull/{owner}/{repo}/{number}/viewed", get(viewed))
        .layer(set(header::CACHE_CONTROL, "private, no-store"))
        .layer(set(header::CONTENT_SECURITY_POLICY, POLICY))
        .layer(set(header::REFERRER_POLICY, "no-referrer"))
        .layer(set(header::X_CONTENT_TYPE_OPTIONS, "nosniff"))
        .layer(set(HeaderName::from_static("x-robots-tag"), "noindex"))
        .with_state(state)
}

/// `others`, with requests to the site's host answered by the site alone (DWEB-2).
pub fn by_host(others: Router, host: String, site: Router) -> Router {
    Router::new().fallback(move |request: Request<Body>| {
        let asked = request.headers().get(header::HOST);
        let asked = asked.and_then(|h| h.to_str().ok()).or(request.uri().host());
        let to = match asked.is_some_and(|asked| without_port(asked) == host) {
            true => site.clone(),
            false => others.clone(),
        };
        to.oneshot(request)
    })
}

async fn index() -> impl IntoResponse {
    let html = [(header::CONTENT_TYPE, "text/html; charset=utf-8")];
    (html, include_str!("../assets/index.html"))
}

async fn script() -> impl IntoResponse {
    let js = [
        (header::CONTENT_TYPE, "text/javascript; charset=utf-8"),
        (header::CACHE_CONTROL, "no-cache"),
    ];
    (js, include_str!("../assets/app.js"))
}

async fn styles() -> impl IntoResponse {
    let css = [
        (header::CONTENT_TYPE, "text/css; charset=utf-8"),
        (header::CACHE_CONTROL, "no-cache"),
    ];
    (css, include_str!("../assets/app.css"))
}

// ---------------------------------------------------------------------------
// Signing in
// ---------------------------------------------------------------------------

/// `next` when it is a path of this site, else the first page.
fn own_path(next: Option<String>) -> String {
    let own = |n: &String| {
        n.starts_with('/') && !n.starts_with("//") && !n.contains(['\\', '\r', '\n', '\t'])
    };
    next.filter(own).unwrap_or_else(|| "/".into())
}

#[derive(Deserialize)]
struct Login {
    next: Option<String>,
}

async fn login(
    AxumState(state): AxumState<State>,
    Query(query): Query<Login>,
    jar: CookieJar,
) -> Response {
    let random = || common::crypto::rand_bytes(32).map(|b| URL_SAFE_NO_PAD.encode(b));
    let (Ok(nonce), Ok(verifier)) = (random(), random()) else {
        return page_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not start signing in.",
        );
    };
    let challenge = URL_SAFE_NO_PAD.encode(common::crypto::sha256(verifier.as_bytes()));
    let config = &state.config;
    let mut url = reqwest::Url::parse(&config.github_url).expect("GitHub's url");
    url.set_path("/login/oauth/authorize");
    url.query_pairs_mut()
        .append_pair("client_id", &config.client_id)
        .append_pair("redirect_uri", &format!("{}/callback", config.origin))
        .append_pair("state", &nonce)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256");
    let signing_in = SigningIn {
        state: nonce,
        verifier,
        next: own_path(query.next),
        since: session::now(),
    };
    match session::put_signing_in(&state, jar, &signing_in) {
        Ok(jar) => (jar, Redirect::to(url.as_str())).into_response(),
        Err(e) => {
            tracing::error!("detente sign in cookie: {e}");
            page_error(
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
        let said = "That sign in was cancelled or took too long.";
        return (jar, page_error(StatusCode::BAD_REQUEST, said)).into_response();
    };
    let signed_in = async {
        let grant = github::exchange(&state, &code, &signing_in.verifier).await?;
        let user = github::get(&state, grant.token(), "/user").await?;
        let login = user["login"].as_str().unwrap_or_default().to_owned();
        Ok::<_, github::Error>(grant.session(login, session::now()))
    };
    let session = match signed_in.await {
        Ok(session) => session,
        Err(e) => {
            tracing::warn!("detente sign in: {e:?}");
            let said = "GitHub did not complete the sign in.";
            return (jar, page_error(StatusCode::BAD_GATEWAY, said)).into_response();
        }
    };
    if !state.config.allows(&session.login) {
        tracing::warn!("detente refused {}", session.login);
        let _ = github::revoke(&state, &session.token).await;
        let said = "This GitHub account may not use this site.";
        return (jar, page_error(StatusCode::FORBIDDEN, said)).into_response();
    }
    match session::put_session(&state, jar, &session) {
        Ok(jar) => (jar, Redirect::to(&signing_in.next)).into_response(),
        Err(e) => {
            tracing::error!("detente session cookie: {e}");
            page_error(StatusCode::INTERNAL_SERVER_ERROR, "Could not sign in.")
        }
    }
}

fn page_error(status: StatusCode, said: &str) -> Response {
    let html = [(header::CONTENT_TYPE, "text/html; charset=utf-8")];
    let page = include_str!("../assets/error.html").replace("{{said}}", said);
    (status, html, page).into_response()
}

async fn logout(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    jar: CookieJar,
) -> Response {
    let origin = headers.get(header::ORIGIN).and_then(|o| o.to_str().ok());
    if origin != Some(state.config.origin.as_str()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if let Some(session) = session::session(&state, &jar) {
        if let Err(e) = github::revoke(&state, &session.token).await {
            tracing::warn!("detente sign out: {e:?}");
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
            return Err(refused(state, jar, github::Error::SignedOut));
        };
        let was = old.token.clone();
        let session = match session::fresh(state, old).await {
            Ok(session) => session,
            Err(e) => return Err(refused(state, jar, e)),
        };
        let jar = match session.token == was {
            true => jar,
            false => session::put_session(state, jar, &session)
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?,
        };
        Ok(SignedIn { session, jar })
    }
}

fn refused(state: &State, jar: CookieJar, error: github::Error) -> Response {
    let (status, said) = match error {
        github::Error::SignedOut => {
            let said = json!({ "error": "signed out" });
            let jar = session::end(state, jar);
            return (StatusCode::UNAUTHORIZED, jar, Json(said)).into_response();
        }
        github::Error::NotFound => (
            StatusCode::NOT_FOUND,
            "Not found, or the GitHub App is not installed on its repository.".to_owned(),
        ),
        github::Error::Failed(said) => {
            tracing::warn!("detente: {said}");
            (StatusCode::BAD_GATEWAY, said)
        }
    };
    (status, jar, Json(json!({ "error": said }))).into_response()
}

fn answer(state: &State, jar: CookieJar, read: Result<Value, github::Error>) -> Response {
    match read {
        Ok(value) => (jar, Json(value)).into_response(),
        Err(e) => refused(state, jar, e),
    }
}

async fn me(AxumState(state): AxumState<State>, signed_in: SignedIn) -> Response {
    let slug = &state.config.app_slug;
    let repositories = (!slug.is_empty())
        .then(|| format!("{}/apps/{slug}/installations/new", state.config.github_url));
    let me = json!({ "login": signed_in.session.login, "repositories": repositories });
    (signed_in.jar, Json(me)).into_response()
}

async fn pulls(AxumState(state): AxumState<State>, signed_in: SignedIn) -> Response {
    let SignedIn { session, jar } = signed_in;
    let login = &session.login;
    let open = "is:pr is:open archived:false sort:updated-desc";
    let variables = json!({
        "requested": format!("{open} review-requested:{login}"),
        "mine": format!("{open} author:{login}"),
        "reviewed": format!("{open} reviewed-by:{login} -author:{login} -review-requested:{login}"),
    });
    let read = github::graphql(&state, &session.token, github::PULLS, variables).await;
    answer(&state, jar, read)
}

/// A pull request named in a path.
#[derive(Deserialize)]
struct Named {
    owner: String,
    repo: String,
    number: u32,
}

impl Named {
    /// Whether the names are ones GitHub could have given: they go in its URLs.
    fn ok(&self) -> bool {
        [&self.owner, &self.repo].into_iter().all(|name| {
            let plain = |c: char| c.is_ascii_alphanumeric() || "-_.".contains(c);
            !name.is_empty() && name != "." && name != ".." && name.chars().all(plain)
        })
    }

    fn variables(&self) -> Value {
        json!({ "owner": self.owner, "name": self.repo, "number": self.number })
    }
}

async fn pull(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let read = github::graphql(&state, &session.token, github::PULL, named.variables()).await;
    let pull = read.and_then(|mut data| match data["repository"]["pullRequest"].take() {
        Value::Null => Err(github::Error::NotFound),
        pull => Ok(pull),
    });
    answer(&state, jar, pull)
}

#[derive(Deserialize)]
struct Page {
    page: u32,
}

async fn files(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    Query(Page { page }): Query<Page>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !named.ok() || !(1..=FILE_PAGES).contains(&page) {
        return refused(&state, jar, github::Error::NotFound);
    }
    let Named {
        owner,
        repo,
        number,
    } = named;
    let path = format!("/repos/{owner}/{repo}/pulls/{number}/files?per_page=100&page={page}");
    let read = github::get(&state, &session.token, &path).await;
    let files = read.map(|files| {
        let none = Vec::new();
        let files = files.as_array().unwrap_or(&none).iter();
        files
            .map(|f| {
                json!({
                    "path": f["filename"], "from": f["previous_filename"], "status": f["status"],
                    "additions": f["additions"], "deletions": f["deletions"], "patch": f["patch"],
                })
            })
            .collect()
    });
    answer(&state, jar, files)
}

/// The paths of the files marked viewed.
async fn viewed(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let mut variables = named.variables();
    let mut paths = Vec::new();
    for _ in 0..FILE_PAGES {
        let read = github::graphql(&state, &session.token, github::VIEWED, variables.clone());
        let mut data = match read.await {
            Ok(data) => data,
            Err(e) => return refused(&state, jar, e),
        };
        let files = data["repository"]["pullRequest"]["files"].take();
        let nodes = files["nodes"].as_array().cloned().unwrap_or_default();
        let viewed = nodes
            .into_iter()
            .filter(|f| f["viewerViewedState"] == "VIEWED");
        paths.extend(viewed.map(|mut f| f["path"].take()));
        if files["pageInfo"]["hasNextPage"] != true {
            break;
        }
        variables["after"] = files["pageInfo"]["endCursor"].clone();
    }
    (jar, Json(Value::Array(paths))).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_paths_of_the_site_are_gone_to_after_signing_in() {
        let next = |n: &str| own_path(Some(n.into()));
        assert_eq!(next("/pr/a/b/1"), "/pr/a/b/1");
        for other in [
            "//evil.example",
            "/\\evil.example",
            "https://evil.example",
            "",
            "/\t/x",
        ] {
            assert_eq!(next(other), "/", "{other:?}");
        }
        assert_eq!(own_path(None), "/");
    }

    #[test]
    fn names_that_would_change_the_url_are_refused() {
        let ok = |owner: &str, repo: &str| {
            let (owner, repo) = (owner.into(), repo.into());
            let number = 1;
            Named {
                owner,
                repo,
                number,
            }
            .ok()
        };
        assert!(ok("jaemk", "self_update.rs"));
        for (owner, repo) in [
            ("..", "a"),
            ("a", "b/c"),
            ("a", "b?c"),
            ("", "a"),
            ("a", "%2e"),
        ] {
            assert!(!ok(owner, repo), "{owner}/{repo}");
        }
    }
}
