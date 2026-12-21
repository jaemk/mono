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
        .route("/pr/{owner}/{repo}", get(index))
        .route("/{owner}/{repo}/pulls", get(github_repo_path))
        .route("/api/repo/{owner}/{repo}/pulls", get(repo_pulls))
        .route("/{owner}/{repo}/pull/{number}", get(github_path))
        .route("/{owner}/{repo}/pull/{number}/{*rest}", get(github_path))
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
        .route("/api/pull/{owner}/{repo}/{number}/commits", get(commits))
        .route("/api/pull/{owner}/{repo}/{number}/range", get(range))
        .route("/api/pull/{owner}/{repo}/{number}/comment", post(comment))
        .route("/api/pull/{owner}/{repo}/{number}/review", post(review))
        .route("/api/pull/{owner}/{repo}/{number}/line", post(line))
        .route("/api/thread/{id}/reply", post(reply))
        .route("/api/thread/{id}/resolve", post(resolve))
        .route("/api/viewed", post(mark_viewed))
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

/// A repository's pull requests on GitHub, as when only the host of their link is changed.
async fn github_repo_path(Path(repo): Path<Repo>) -> Response {
    match repo.named().ok() {
        true => Redirect::to(&format!("/pr/{}/{}", repo.owner, repo.repo)).into_response(),
        false => StatusCode::NOT_FOUND.into_response(),
    }
}

/// A pull request's GitHub path, as when only the host of its link is changed (DWEB-21).
async fn github_path(Path(named): Path<Named>) -> Response {
    match named.ok() {
        true => Redirect::to(&format!(
            "/pr/{}/{}/{}",
            named.owner, named.repo, named.number
        ))
        .into_response(),
        false => StatusCode::NOT_FOUND.into_response(),
    }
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
        Ok(jar) => {
            // Without an installation, nothing private shows and nothing can be changed (DWEB-22).
            let next = match (
                install_url(&state.config),
                github::installations(&state, &session.token).await,
            ) {
                (Some(install), Ok(0)) => install,
                _ => signing_in.next,
            };
            (jar, Redirect::to(&next)).into_response()
        }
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
    if !own_origin(&state, &headers) {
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

/// Where the app is installed on repositories, when its name is known.
fn install_url(config: &Config) -> Option<String> {
    let slug = &config.app_slug;
    (!slug.is_empty()).then(|| format!("{}/apps/{slug}/installations/new", config.github_url))
}

async fn me(AxumState(state): AxumState<State>, signed_in: SignedIn) -> Response {
    let token = &signed_in.session.token;
    let installed = github::installations(&state, token)
        .await
        .ok()
        .map(|n| n > 0);
    let repositories = install_url(&state.config);
    let me = json!({
        "login": signed_in.session.login, "repositories": repositories, "installed": installed,
    });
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
    let query = format!("{}{}", github::PULLS, github::ROW);
    let read = github::graphql(&state, &session.token, &query, variables).await;
    answer(&state, jar, read)
}

/// A repository named in a path.
#[derive(Deserialize)]
struct Repo {
    owner: String,
    repo: String,
}

impl Repo {
    fn named(&self) -> Named {
        let (owner, repo) = (self.owner.clone(), self.repo.clone());
        Named {
            owner,
            repo,
            number: 0,
        }
    }
}

/// The open pull requests of a repository (DWEB-23).
async fn repo_pulls(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !repo.named().ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let open = format!(
        "repo:{}/{} is:pr is:open archived:false sort:updated-desc",
        repo.owner, repo.repo
    );
    let query = format!("{}{}", github::REPO_PULLS, github::ROW);
    let read = github::graphql(&state, &session.token, &query, json!({ "open": open })).await;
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

    fn repo_path(&self) -> String {
        format!("/repos/{}/{}", self.owner, self.repo)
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
    answer(&state, jar, read.map(|files| files_of(&files)))
}

/// The changed files GitHub lists, as the page shows them.
fn files_of(files: &Value) -> Value {
    let none = Vec::new();
    let files = files.as_array().unwrap_or(&none).iter();
    let file = |f: &Value| {
        json!({
            "path": f["filename"], "from": f["previous_filename"], "status": f["status"],
            "additions": f["additions"], "deletions": f["deletions"], "patch": f["patch"],
        })
    };
    files.map(file).collect()
}

/// A commit named in a query: 7 to 40 hex digits.
fn sha_ok(sha: &str) -> bool {
    (7..=40).contains(&sha.len()) && sha.chars().all(|c| c.is_ascii_hexdigit())
}

/// The pull request's commits, newest first (DWEB-24).
async fn commits(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let mut found = Vec::new();
    // GitHub lists 250 at most.
    for page in 1..=3 {
        let path = format!(
            "{}/pulls/{}/commits?per_page=100&page={page}",
            named.repo_path(),
            named.number
        );
        let read = match github::get(&state, &session.token, &path).await {
            Ok(read) => read,
            Err(e) => return refused(&state, jar, e),
        };
        let listed = read.as_array().cloned().unwrap_or_default();
        let last = listed.len() < 100;
        found.extend(listed.into_iter().map(|c| {
            let message = c["commit"]["message"].as_str().unwrap_or_default();
            let author = c["author"]["login"].as_str();
            let author = author.or(c["commit"]["author"]["name"].as_str());
            json!({
                "sha": c["sha"], "message": message.lines().next().unwrap_or_default(),
                "author": author, "date": c["commit"]["author"]["date"],
            })
        }));
        if last {
            break;
        }
    }
    found.reverse();
    (jar, Json(Value::Array(found))).into_response()
}

#[derive(Deserialize)]
struct Range {
    from: Option<String>,
    to: String,
}

/// The files changed from one commit to another, or by one commit (DWEB-24).
async fn range(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    Query(Range { from, to }): Query<Range>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !named.ok() || !sha_ok(&to) || from.as_deref().is_some_and(|f| !sha_ok(f)) {
        return refused(&state, jar, github::Error::NotFound);
    }
    let path = match &from {
        Some(from) => format!("{}/compare/{from}...{to}", named.repo_path()),
        None => format!("{}/commits/{to}", named.repo_path()),
    };
    let read = github::get(&state, &session.token, &path).await;
    answer(&state, jar, read.map(|r| files_of(&r["files"])))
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

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/// Whether a request was sent by the site's own pages.
fn own_origin(state: &State, headers: &HeaderMap) -> bool {
    let origin = headers.get(header::ORIGIN).and_then(|o| o.to_str().ok());
    origin == Some(state.config.origin.as_str())
}

/// The session of a request changing something on GitHub, which only the site's own pages may
/// send (DWEB-16).
struct Writer(SignedIn);

impl FromRequestParts<State> for Writer {
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &State) -> Result<Self, Response> {
        if !own_origin(state, &parts.headers) {
            let said = json!({ "error": "Not sent from this site." });
            return Err((StatusCode::FORBIDDEN, Json(said)).into_response());
        }
        SignedIn::from_request_parts(parts, state).await.map(Writer)
    }
}

fn bad(jar: CookieJar, said: &str) -> Response {
    (StatusCode::BAD_REQUEST, jar, Json(json!({ "error": said }))).into_response()
}

/// The most GitHub takes in a comment.
const LONGEST: usize = 65536;

fn text_ok(text: &str) -> bool {
    !text.trim().is_empty() && text.chars().count() <= LONGEST
}

fn commit_ok(commit: &str) -> bool {
    commit.len() == 40 && commit.chars().all(|c| c.is_ascii_hexdigit())
}

/// Whether `id` could be one of GitHub's node ids.
fn id_ok(id: &str) -> bool {
    let plain = |c: char| c.is_ascii_alphanumeric() || "_-=".contains(c);
    !id.is_empty() && id.len() <= 100 && id.chars().all(plain)
}

/// A comment as GitHub's REST api gives it, in the shape of its GraphQL one.
fn comment_of(c: Value) -> Value {
    let author = json!({ "login": c["user"]["login"] });
    json!({ "createdAt": c["created_at"], "bodyHTML": c["body_html"], "author": author })
}

#[derive(Deserialize)]
struct Text {
    body: String,
}

/// A comment on the whole pull request (DWEB-17).
async fn comment(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    Writer(SignedIn { session, jar }): Writer,
    Json(text): Json<Text>,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    if !text_ok(&text.body) {
        return bad(jar, "Write something first.");
    }
    let path = format!("{}/issues/{}/comments", named.repo_path(), named.number);
    let sent = json!({ "body": text.body });
    let posted = github::post(&state, &session.token, &path, sent).await;
    answer(&state, jar, posted.map(comment_of))
}

#[derive(Deserialize)]
struct Review {
    event: String,
    #[serde(default)]
    body: String,
    commit: String,
}

/// Approving or requesting changes, of the commit that was read (DWEB-19).
async fn review(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    Writer(SignedIn { session, jar }): Writer,
    Json(review): Json<Review>,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let needs_text = match review.event.as_str() {
        "APPROVE" => false,
        "REQUEST_CHANGES" => true,
        _ => return bad(jar, "Not a kind of review."),
    };
    let empty = review.body.trim().is_empty();
    if (needs_text || !empty) && !text_ok(&review.body) {
        return bad(jar, "Write something first.");
    }
    if !commit_ok(&review.commit) {
        return bad(jar, "Not a commit.");
    }
    let path = format!("{}/pulls/{}/reviews", named.repo_path(), named.number);
    let mut sent = json!({ "event": review.event, "commit_id": review.commit });
    if !empty {
        sent["body"] = review.body.into();
    }
    let posted = github::post(&state, &session.token, &path, sent).await;
    answer(&state, jar, posted.map(|r| json!({ "state": r["state"] })))
}

#[derive(Deserialize)]
struct Line {
    body: String,
    path: String,
    line: u32,
    side: String,
    commit: String,
}

/// A comment on a line of the diff, starting a thread (DWEB-18).
async fn line(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    Writer(SignedIn { session, jar }): Writer,
    Json(line): Json<Line>,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    if !text_ok(&line.body) {
        return bad(jar, "Write something first.");
    }
    let side_ok = ["LEFT", "RIGHT"].contains(&line.side.as_str());
    if !side_ok || line.line == 0 || line.path.is_empty() || !commit_ok(&line.commit) {
        return bad(jar, "Not a line of this pull request.");
    }
    let path = format!("{}/pulls/{}/comments", named.repo_path(), named.number);
    let sent = json!({
        "body": line.body, "path": line.path, "line": line.line, "side": line.side,
        "commit_id": line.commit,
    });
    let posted = github::post(&state, &session.token, &path, sent).await;
    answer(&state, jar, posted.map(comment_of))
}

/// A reply to a review thread (DWEB-17).
async fn reply(
    AxumState(state): AxumState<State>,
    Path(id): Path<String>,
    Writer(SignedIn { session, jar }): Writer,
    Json(text): Json<Text>,
) -> Response {
    if !id_ok(&id) {
        return refused(&state, jar, github::Error::NotFound);
    }
    if !text_ok(&text.body) {
        return bad(jar, "Write something first.");
    }
    let variables = json!({ "id": id, "body": text.body });
    let done = github::mutate(&state, &session.token, github::REPLY, variables).await;
    let comment = done.map(|mut d| d["addPullRequestReviewThreadReply"]["comment"].take());
    answer(&state, jar, comment)
}

#[derive(Deserialize)]
struct Resolve {
    resolved: bool,
}

/// Resolving a review thread, or opening it again (DWEB-17).
async fn resolve(
    AxumState(state): AxumState<State>,
    Path(id): Path<String>,
    Writer(SignedIn { session, jar }): Writer,
    Json(Resolve { resolved }): Json<Resolve>,
) -> Response {
    if !id_ok(&id) {
        return refused(&state, jar, github::Error::NotFound);
    }
    let (mutation, field) = match resolved {
        true => (github::RESOLVE, "resolveReviewThread"),
        false => (github::UNRESOLVE, "unresolveReviewThread"),
    };
    let done = github::mutate(&state, &session.token, mutation, json!({ "id": id })).await;
    answer(&state, jar, done.map(|mut d| d[field]["thread"].take()))
}

#[derive(Deserialize)]
struct Viewed {
    pull: String,
    path: String,
    viewed: bool,
}

/// Marking a file viewed, or not (DWEB-20).
async fn mark_viewed(
    AxumState(state): AxumState<State>,
    Writer(SignedIn { session, jar }): Writer,
    Json(marked): Json<Viewed>,
) -> Response {
    if !id_ok(&marked.pull) || marked.path.is_empty() {
        return bad(jar, "Not a file of a pull request.");
    }
    let mutation = match marked.viewed {
        true => github::MARK_VIEWED,
        false => github::UNMARK_VIEWED,
    };
    let variables = json!({ "id": marked.pull, "path": marked.path });
    let done = github::mutate(&state, &session.token, mutation, variables).await;
    answer(
        &state,
        jar,
        done.map(|_| json!({ "viewed": marked.viewed })),
    )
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
