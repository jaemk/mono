use axum::{
    body::Body,
    extract::{FromRequestParts, Path, Query, State as AxumState},
    http::{
        header, request::Parts, HeaderMap, HeaderName, HeaderValue, Method, Request, StatusCode,
        Uri,
    },
    middleware::{from_fn_with_state, Next},
    response::{IntoResponse, Redirect, Response},
    routing::{get, post},
    Json, Router,
};
use axum_extra::extract::cookie::CookieJar;
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use common::auth::{Limiter, CLIENT_IP_HEADER};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    borrow::Cow,
    collections::BTreeMap,
    sync::{atomic::Ordering, Arc, LazyLock},
    time::Duration,
};
use tower::ServiceExt;
use tower_http::set_header::SetResponseHeaderLayer;

use crate::{
    config::without_port,
    github,
    session::{self, Session, SigningIn},
    Config, Resources, State,
};

mod accounts;
mod branch;
mod changed;
mod editing;
mod finding;
mod inbox;
mod moved;
mod opening;
mod past;
mod runs;
mod stacks;

use changed::changed;

/// Only the site's own script runs, so one in a comment would not (DWEB-3).
const POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self'; \
    img-src 'self' https: data:; media-src https:; connect-src 'self'; manifest-src 'self'; \
    worker-src 'self'; \
    base-uri 'none'; \
    form-action 'self'; \
    frame-ancestors 'none'";

/// The most files GitHub lists of a pull request, a hundred at a time.
const FILE_PAGES: u32 = 30;

pub fn init(config: Config) -> Result<State, String> {
    if let Some(missing) = config.missing() {
        return Err(format!("{missing} is not set, or too short"));
    }
    let http = reqwest::Client::builder()
        .user_agent("detente-web")
        .timeout(github::WAIT)
        .read_timeout(github::WAIT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    Ok(Arc::new(Resources {
        keys: (config.session_keys())
            .map(|key| common::crypto::Key::parse(&format!("detente:{key}")))
            .collect(),
        reports: std::sync::Mutex::new((std::time::Instant::now(), 0)),
        // As many as 3 pages send, and then one every 6 seconds.
        reporting: Limiter::new(9.0, 6.0),
        // Those behind one address sign in together at times: 15 of them, and then one every 4 seconds.
        signing_in: Limiter::new(30.0, 2.0),
        config,
        http,
        refreshed: Default::default(),
        counts: Default::default(),
        reads: Default::default(),
        whole: tokio::sync::Semaphore::new(2),
    }))
}

pub fn router(state: State) -> Router {
    let version = HeaderValue::from_static(VERSION.as_str());
    let site = Router::new()
        .route("/", get(first))
        .route("/about", get(about))
        .route(
            "/shot-pull.png",
            get(|| png(include_bytes!("../assets/shot-pull.png"))),
        )
        .route(
            "/shot-files.png",
            get(|| png(include_bytes!("../assets/shot-files.png"))),
        )
        .route("/api/who", get(who))
        .route("/status", get(status))
        .route("/api/repos", get(repos))
        .route("/api/report", post(report))
        .route("/api/preview", post(preview))
        .route("/pr/{owner}/{repo}/{number}", get(index))
        .route("/pr/{owner}/{repo}", get(index))
        .route("/issue/{owner}/{repo}/{number}", get(index))
        .route("/issue/{owner}/{repo}", get(github_issues_path))
        .route("/issues/{owner}/{repo}", get(index))
        .route("/{owner}/{repo}/issues", get(github_issues_path))
        .route("/{owner}/{repo}/issues/{number}", get(github_issue_path))
        .route("/api/issue/{owner}/{repo}/{number}", get(issue))
        .route("/search", get(index))
        .route("/api/search", get(search))
        .route("/manifest.webmanifest", get(manifest))
        .route("/icon.svg", get(icon_svg))
        .route(
            "/icon.png",
            get(|| png(include_bytes!("../assets/icon.png"))),
        )
        .route(
            "/icon-192.png",
            get(|| png(include_bytes!("../assets/icon-192.png"))),
        )
        .route(
            "/icon-512.png",
            get(|| png(include_bytes!("../assets/icon-512.png"))),
        )
        .route(
            "/icon-maskable.png",
            get(|| png(include_bytes!("../assets/icon-maskable.png"))),
        )
        .route("/sw.js", get(worker))
        .route("/{owner}/{repo}/pulls", get(github_repo_path))
        .route("/api/repo/{owner}/{repo}/changes", get(changes))
        .route("/api/repo/{owner}/{repo}/tree", get(tree))
        .route("/api/repo/{owner}/{repo}/files", get(all_files))
        .route("/api/repo/{owner}/{repo}/rendered", get(rendered))
        .route("/api/repo/{owner}/{repo}/latest", get(latest))
        .route("/api/repo/{owner}/{repo}/refs", get(refs))
        .route("/api/repo/{owner}/{repo}/owners/{sha}", get(owners))
        .route("/api/repo/{owner}/{repo}/labels", get(repo_labels))
        .route("/api/repo/{owner}/{repo}/raw", get(repo_raw))
        .route("/commit/{owner}/{repo}/{sha}", get(index))
        .route("/compare/{owner}/{repo}/{*range}", get(index))
        .route("/code/{owner}/{repo}", get(index))
        .route("/{owner}/{repo}", get(github_code_path))
        .route("/{owner}/{repo}/tree/{*rest}", get(github_file_path))
        .route("/{owner}/{repo}/blob/{*rest}", get(github_file_path))
        .route("/{owner}/{repo}/commit/{sha}", get(github_commit_path))
        .route("/{owner}/{repo}/issues/new", get(github_new_issue_path))
        .route("/{owner}/{repo}/compare/{*range}", get(github_compare_path))
        .route("/{owner}/{repo}/pull/{number}", get(github_path))
        .route(
            "/{owner}/{repo}/pull/{number}/{*rest}",
            get(github_path_within),
        )
        .merge(accounts::routes())
        .merge(editing::routes())
        .merge(finding::routes())
        .merge(inbox::routes())
        .merge(opening::routes())
        .merge(past::routes())
        .merge(runs::routes())
        .merge(stacks::routes())
        .route("/app.js", get(script))
        .route("/app.css", get(styles))
        .route("/login", get(login))
        .route("/callback", get(callback))
        .route("/logout", post(logout))
        .route("/forget", post(forget))
        .route("/api/me", get(me))
        .route("/api/replies", get(replies))
        .route("/api/pulls", get(pulls))
        .route("/api/pull/{owner}/{repo}/{number}", get(pull))
        .route("/api/pull/{owner}/{repo}/{number}/said", get(pull_said))
        .route("/api/pull/{owner}/{repo}/{number}/older", get(older))
        .route("/api/issue/{owner}/{repo}/{number}/head", get(issue_head))
        .route("/api/pull/{owner}/{repo}/{number}/files", get(files))
        .route(
            "/api/pull/{owner}/{repo}/{number}/patch",
            get(changed::patch),
        )
        .route("/api/pull/{owner}/{repo}/{number}/viewed", get(viewed))
        .route("/api/pull/{owner}/{repo}/{number}/commits", get(commits))
        .route(
            "/api/pull/{owner}/{repo}/{number}/commits/checks",
            get(commit_checks),
        )
        .route("/api/pull/{owner}/{repo}/{number}/threads", get(threads))
        .route("/api/pull/{owner}/{repo}/{number}/range", get(range))
        .route("/api/pull/{owner}/{repo}/{number}/base", get(merge_base))
        .route("/api/pull/{owner}/{repo}/{number}/comment", post(comment))
        .route("/api/pull/{owner}/{repo}/{number}/review", post(review))
        .route("/api/pull/{owner}/{repo}/{number}/line", post(line))
        .route("/api/pull/{owner}/{repo}/{number}/file", post(file))
        .route("/api/thread/{id}/reply", post(reply))
        .route("/api/thread/{id}/resolve", post(resolve))
        .route("/api/viewed", post(mark_viewed))
        .route("/api/viewed/all", post(mark_all_viewed))
        .route(
            "/api/pull/{owner}/{repo}/{number}/suggestions",
            post(suggestions),
        )
        .route("/api/pull/{owner}/{repo}/{number}/act", post(act))
        .route("/api/pull/{owner}/{repo}/{number}/head", get(head))
        .route("/api/pull/{owner}/{repo}/{number}/raw", get(raw))
        .route("/api/pull/{owner}/{repo}/{number}/labels", get(labels))
        .route("/api/pull/{owner}/{repo}/{number}/people", get(people))
        .route("/api/pull/{owner}/{repo}/{number}/log/{job}", get(log))
        .route("/api/comment/{id}/edit", post(edit))
        .route("/api/comment/{id}/delete", post(delete))
        .route("/api/comment/{id}/react", post(react))
        .route("/api/comment/{id}/reactors", get(reactors))
        .route("/api/comment/{id}/hide", post(hide))
        .route("/api/repo/{owner}/{repo}/issue", post(new_issue))
        .route("/api/repo/{owner}/{repo}/templates", get(templates))
        .route(
            "/api/pull/{owner}/{repo}/{number}/milestones",
            get(milestones),
        )
        .layer(from_fn_with_state(state.clone(), nothing_here))
        .layer(tower_http::compression::CompressionLayer::new());
    guarded(site)
        .layer(SetResponseHeaderLayer::if_not_present(
            VERSION_HEADER,
            version,
        ))
        .with_state(state)
}

/// `site`, saying what a browser may do with its answers (DWEB-3).
fn guarded<S: Clone + Send + Sync + 'static>(site: Router<S>) -> Router<S> {
    let set = |name: HeaderName, value| {
        SetResponseHeaderLayer::if_not_present(name, HeaderValue::from_static(value))
    };
    site.layer(set(header::CACHE_CONTROL, "private, no-store"))
        .layer(set(header::CONTENT_SECURITY_POLICY, POLICY))
        .layer(set(header::REFERRER_POLICY, "no-referrer"))
        .layer(set(header::X_CONTENT_TYPE_OPTIONS, "nosniff"))
        // The session cookie is only sent over https; this keeps the first request there too.
        .layer(set(header::STRICT_TRANSPORT_SECURITY, "max-age=31536000"))
        .layer(set(HeaderName::from_static("x-robots-tag"), "noindex"))
}

/// `others`, with the site on its host, and that host with `www.` and those it was on before
/// leading there (DWEB-2, DWEB-151). Each is made `with` what the others already have.
pub fn on_hosts(others: Router, state: State, with: impl Fn(Router) -> Router) -> Router {
    let (host, origin) = (state.config.host(), state.config.origin.clone());
    let others = state.config.moved_from.iter().fold(others, |others, was| {
        by_host(others, was.clone(), with(moved::router(&origin)))
    });
    let www = Router::new().fallback(move |uri: Uri| async move { moved::on(&origin, &uri) });
    let others = by_host(others, format!("www.{host}"), with(www));
    by_host(others, host, with(router(state)))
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

const DOCUMENT: &str = include_str!("../assets/index.html");
const APP_SCRIPT: &str = include_str!("../assets/app.js");
const APP_STYLES: &str = include_str!("../assets/app.css");

/// The version of the app's document, script, and styles, by what they say (DWEB-41). Every answer
/// carries it, so a page tells that it is of another.
static VERSION: LazyLock<String> =
    LazyLock::new(|| tag_of([DOCUMENT, APP_SCRIPT, APP_STYLES].concat().as_bytes()));
const VERSION_HEADER: HeaderName = HeaderName::from_static("x-detente-version");

/// The app's document, which every page of it is. It names its script and styles by their
/// version, so the browser holds those without asking about them again.
async fn index(headers: HeaderMap) -> Response {
    static HTML: LazyLock<String> = LazyLock::new(|| DOCUMENT.replace("{{version}}", &VERSION));
    let app = [(HeaderName::from_static("x-detente-page"), "app")];
    (app, asset(&headers, "text/html; charset=utf-8", &HTML)).into_response()
}

/// A page for anyone, which a search engine may list (DWEB-45): `html` with the site's origin.
fn open_page(state: &State, html: &str, cache: &'static str) -> Response {
    let headers = [
        (header::CONTENT_TYPE, "text/html; charset=utf-8"),
        (header::CACHE_CONTROL, cache),
        (HeaderName::from_static("x-robots-tag"), "all"),
    ];
    (headers, html.replace("{{origin}}", &state.config.origin)).into_response()
}

/// The other sign in, on the first page where it is offered (DWEB-48).
const WIDER: &str =
    "<p><a class=\"button\" href=\"/login?with=oauth\">Sign in with OAuth</a></p>\n\
    <p class=\"small muted\">With OAuth it acts in every repository your account can, without \
    installing the app, and shows your notifications.</p>";

/// The first page: the app to one signed in, and what the site is to anyone else (DWEB-45).
async fn first(AxumState(state): AxumState<State>, headers: HeaderMap, jar: CookieJar) -> Response {
    match session::session(&state, &jar) {
        Some(_) => index(headers).await,
        // Asked for anew each time: signed in, the same address is the app.
        None => {
            let page = include_str!("../assets/landing.html");
            let page = page.replace("{{wider}}", if state.config.wider() { WIDER } else { "" });
            open_page(&state, &page, "no-cache")
        }
    }
}

/// What is stored, what the GitHub App may do, and how to take its access away (DWEB-45).
async fn about(AxumState(state): AxumState<State>) -> Response {
    open_page(&state, include_str!("../assets/about.html"), "max-age=3600")
}

/// The filter in the address of a list on GitHub.
#[derive(Deserialize)]
struct Filter {
    #[serde(default)]
    q: String,
}

/// Where the list of a repository at GitHub is here: the one under `list`, or with a filter the search that
/// finds the same (DWEB-143).
fn listed_at(repo: &Repo, list: &str, q: &str) -> Response {
    if !repo.named().ok() {
        return StatusCode::NOT_FOUND.into_response();
    }
    let (owner, name) = (&repo.owner, &repo.repo);
    if q.trim().is_empty() {
        return Redirect::to(&format!("/{list}/{owner}/{name}")).into_response();
    }
    let issues = list == "issues" && !q.split_whitespace().any(|word| word == "is:pr");
    let of = if issues { "&issues=true" } else { "" };
    let sought = encoded(&format!("repo:{owner}/{name} {}", q.trim()));
    Redirect::to(&format!("/search?q={sought}{of}")).into_response()
}

/// A repository's pull requests on GitHub, as when only the host of their link is changed.
async fn github_repo_path(Path(repo): Path<Repo>, Query(filter): Query<Filter>) -> Response {
    listed_at(&repo, "pr", &filter.q)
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

/// The GitHub path of a part of a pull request: one of its commits, or the whole (DWEB-93).
async fn github_path_within(
    Path((owner, repo, number, rest)): Path<(String, String, u32, String)>,
) -> Response {
    let named = Named {
        owner,
        repo,
        number,
    };
    let sha = (rest.strip_prefix("commits/")).or_else(|| rest.strip_prefix("changes/"));
    match sha.filter(|sha| named.ok() && sha_ok(sha)) {
        Some(sha) => Redirect::to(&format!(
            "/pr/{}/{}/{number}?commit={sha}",
            named.owner, named.repo
        ))
        .into_response(),
        None => github_path(Path(named)).await,
    }
}

/// A commit's GitHub path, as when only the host of its link is changed, or that of the last commit
/// of a branch or tag (DWEB-57).
async fn github_commit_path(Path((owner, repo, at)): Path<(String, String, String)>) -> Response {
    let named = Repo { owner, repo }.named();
    match ref_path(&at).and_then(|_| segment(&at)) {
        Some(at) if named.ok() => {
            let (owner, repo) = (&named.owner, &named.repo);
            Redirect::to(&format!("/commit/{owner}/{repo}/{at}")).into_response()
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

/// A comparison's GitHub path (DWEB-57).
async fn github_compare_path(
    Path((owner, repo, range)): Path<(String, String, String)>,
) -> Response {
    let named = Repo { owner, repo }.named();
    // As at GitHub, one ref alone is compared with the default branch.
    let ends = range.split_once("...").or_else(|| range.split_once(".."));
    let (from, to) = ends.unwrap_or(("HEAD", &range));
    match end_path(from).zip(end_path(to)) {
        Some((from, to)) if named.ok() => {
            let (owner, repo) = (&named.owner, &named.repo);
            Redirect::to(&format!("/compare/{owner}/{repo}/{from}...{to}")).into_response()
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

/// An issue's GitHub path, as when only the host of its link is changed (DWEB-42).
async fn github_issue_path(Path(named): Path<Named>) -> Response {
    match named.ok() {
        true => Redirect::to(&format!(
            "/issue/{}/{}/{}",
            named.owner, named.repo, named.number
        ))
        .into_response(),
        false => StatusCode::NOT_FOUND.into_response(),
    }
}

/// The first part of the site's own paths, or what is left of a wrong one: not an owner there.
const OWN: [&str; 13] = [
    "api", "branches", "code", "commit", "commits", "compare", "issue", "issues", "pr", "pull",
    "releases", "run", "runs",
];

/// A repository on GitHub, as when only the host of its link is changed (DWEB-58).
async fn github_code_path(Path(repo): Path<Repo>) -> Response {
    match repo.named().ok() && !OWN.contains(&repo.owner.as_str()) {
        true => Redirect::to(&format!("/code/{}/{}", repo.owner, repo.repo)).into_response(),
        false => StatusCode::NOT_FOUND.into_response(),
    }
}

/// A file or directory on GitHub, at a ref without a slash: one with it can not be told from
/// the path after it (DWEB-58).
async fn github_file_path(Path((owner, repo, rest)): Path<(String, String, String)>) -> Response {
    let named = Repo { owner, repo }.named();
    let (at, path) = rest.split_once('/').unwrap_or((&rest, ""));
    match (named.ok(), ref_path(at), path.trim_matches('/')) {
        (true, Some(at), path) => {
            let path = match path {
                "" => String::new(),
                path => format!("&path={}", encoded(path)),
            };
            let (owner, repo) = (&named.owner, &named.repo);
            Redirect::to(&format!("/code/{owner}/{repo}?ref={at}{path}")).into_response()
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

/// A repository's issues on GitHub (DWEB-68).
async fn github_issues_path(Path(repo): Path<Repo>, Query(filter): Query<Filter>) -> Response {
    listed_at(&repo, "issues", &filter.q)
}

/// A new issue's GitHub path, with what the link says it starts as.
async fn github_new_issue_path(
    Path(repo): Path<Repo>,
    axum::extract::RawQuery(query): axum::extract::RawQuery,
) -> Response {
    let query = query.map_or(String::new(), |query| format!("?{query}"));
    match repo.named().ok() {
        true => {
            let (owner, repo) = (&repo.owner, &repo.repo);
            Redirect::to(&format!("/issue/{owner}/{repo}/new{query}")).into_response()
        }
        false => StatusCode::NOT_FOUND.into_response(),
    }
}

/// What tells `content` from other content.
fn tag_of(content: &[u8]) -> String {
    let digest = common::crypto::sha256(content);
    digest.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// A text asset, asked for anew each time and answered 304 while it is what the browser
/// holds: its tag is of its content (DWEB-50).
fn asset(headers: &HeaderMap, kind: &'static str, body: &'static str) -> Response {
    let tag = format!("\"{}\"", tag_of(body.as_bytes()));
    let held = headers.get(header::IF_NONE_MATCH);
    let held = held.and_then(|h| h.to_str().ok()).unwrap_or_default();
    let same = (held.split(',')).any(|t| t.trim().trim_start_matches("W/") == tag);
    let about = [
        (header::CONTENT_TYPE, kind.to_owned()),
        (header::CACHE_CONTROL, "no-cache".to_owned()),
        (header::ETAG, tag),
    ];
    match same {
        true => (StatusCode::NOT_MODIFIED, about).into_response(),
        false => (about, body).into_response(),
    }
}

const SCRIPT: &str = "text/javascript; charset=utf-8";

/// The version of a file of the app that is asked for.
#[derive(Deserialize)]
struct Versioned {
    v: Option<String>,
}

/// [`asset`], held for good by who asked for it by the version it is of. Another version's name
/// gets what there is now, not to be held as that.
fn versioned(
    asked: Versioned,
    headers: &HeaderMap,
    kind: &'static str,
    body: &'static str,
) -> Response {
    let mut answer = asset(headers, kind, body);
    if asked.v.as_deref() == Some(VERSION.as_str()) {
        let held = HeaderValue::from_static("public, max-age=31536000, immutable");
        answer.headers_mut().insert(header::CACHE_CONTROL, held);
    }
    answer
}

async fn script(Query(asked): Query<Versioned>, headers: HeaderMap) -> Response {
    versioned(asked, &headers, SCRIPT, APP_SCRIPT)
}

/// The web app manifest and icon, to add the site to a home screen (DWEB-37).
async fn manifest() -> impl IntoResponse {
    let kind = [(header::CONTENT_TYPE, "application/manifest+json")];
    (kind, include_str!("../assets/manifest.webmanifest"))
}

async fn icon_svg() -> impl IntoResponse {
    let kind = [
        (header::CONTENT_TYPE, "image/svg+xml"),
        (header::CACHE_CONTROL, "max-age=86400"),
    ];
    (kind, include_str!("../assets/icon.svg"))
}

async fn png(bytes: &'static [u8]) -> impl IntoResponse {
    let kind = [
        (header::CONTENT_TYPE, "image/png"),
        (header::CACHE_CONTROL, "max-age=86400"),
    ];
    (kind, bytes)
}

/// The service worker keeping the shell for when the network is away (DWEB-41).
async fn worker(headers: HeaderMap) -> Response {
    asset(&headers, SCRIPT, include_str!("../assets/sw.js"))
}

async fn styles(Query(asked): Query<Versioned>, headers: HeaderMap) -> Response {
    versioned(asked, &headers, "text/css; charset=utf-8", APP_STYLES)
}

/// An error in the page, as the page tells it: what it said and where in the script.
#[derive(Deserialize)]
struct Report {
    message: String,
    #[serde(default)]
    page: String,
    #[serde(default)]
    at: String,
}

/// How many reports are logged in a minute, from everyone.
const REPORTS_A_MINUTE: u32 = 30;

/// Logs an error the page ran into, so breakage on phones shows (DWEB-51). Anyone can send
/// one: they are cut short, kept to one line, and counted.
async fn report(
    AxumState(state): AxumState<State>,
    headers: HeaderMap,
    Json(report): Json<Report>,
) -> StatusCode {
    if !own_origin(&state, &headers) {
        return StatusCode::FORBIDDEN;
    }
    // One address does not use up everyone's.
    if !state.reporting.allow(address(&headers)) {
        return StatusCode::TOO_MANY_REQUESTS;
    }
    let now = std::time::Instant::now();
    {
        let mut reports = state.reports.lock().unwrap_or_else(|e| e.into_inner());
        if now.saturating_duration_since(reports.0) >= Duration::from_secs(60) {
            *reports = (now, 0);
        }
        reports.1 += 1;
        if reports.1 > REPORTS_A_MINUTE {
            return StatusCode::TOO_MANY_REQUESTS;
        }
    }
    let line = |text: &str, most: usize| -> String {
        let plain = text.chars().filter(|c| !c.is_control());
        plain.take(most).collect()
    };
    tracing::warn!(
        page = %line(&report.page, 16),
        at = %line(&report.at, 40),
        "detente page error: {}",
        line(&report.message, 200)
    );
    StatusCode::NO_CONTENT
}

// ---------------------------------------------------------------------------
// Signing in
// ---------------------------------------------------------------------------

/// The longest address gone back to: it is kept in a cookie, which browsers drop over 4096 bytes.
const NEXT_BYTES: usize = 2500;

/// `next` when it is a path of this site, by its path alone when it is too long, else the first
/// page.
fn own_path(next: Option<String>) -> String {
    let own = |n: &&str| {
        n.starts_with('/') && !n.starts_with("//") && !n.contains(['\\', '\r', '\n', '\t'])
    };
    let next = next.as_deref().filter(own).unwrap_or("/");
    let path = next.split(['?', '#']).next().unwrap_or("/");
    // As it is in the cookie.
    let fits = |n: &&str| json!(n).to_string().len() <= NEXT_BYTES;
    let kept = [next, path].into_iter().find(fits);
    kept.unwrap_or("/").to_owned()
}

/// The address a request is from, as the proxy says it, which a client can not.
fn address(headers: &HeaderMap) -> Option<&str> {
    headers.get(CLIENT_IP_HEADER)?.to_str().ok()
}

/// The refusal of a step of `signing_in` when the address it is from took too many (DWEB-4).
fn crowded(state: &State, headers: &HeaderMap, signing_in: &SigningIn) -> Option<Response> {
    if state.signing_in.allow(address(headers)) {
        return None;
    }
    let said = "Too many sign ins from where you are. Try again in a minute.";
    let page = page_error(StatusCode::TOO_MANY_REQUESTS, said, &again(signing_in));
    Some(([(header::RETRY_AFTER, "60")], page).into_response())
}

#[derive(Deserialize)]
struct Login {
    next: Option<String>,
    /// `oauth` to sign in with wider access, where that is offered, or `app` (DWEB-48). The way
    /// last signed in with when it is neither.
    with: Option<String>,
}

async fn login(
    AxumState(state): AxumState<State>,
    Query(query): Query<Login>,
    headers: HeaderMap,
    jar: CookieJar,
) -> Response {
    let random = || common::crypto::rand_bytes(32).map(|b| URL_SAFE_NO_PAD.encode(b));
    let (Ok(nonce), Ok(verifier)) = (random(), random()) else {
        return page_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not start signing in.",
            "/login",
        );
    };
    let challenge = URL_SAFE_NO_PAD.encode(common::crypto::sha256(verifier.as_bytes()));
    let config = &state.config;
    let wide = config.wider()
        && match query.with.as_deref() {
            Some("oauth") => true,
            Some("app") => false,
            _ => session::was_wide(&state, &jar),
        };
    let mut url = reqwest::Url::parse(&config.github_url).expect("GitHub's url");
    url.set_path("/login/oauth/authorize");
    url.query_pairs_mut()
        .append_pair("client_id", config.client(wide).0)
        .append_pair("redirect_uri", &format!("{}/callback", config.origin))
        .append_pair("state", &nonce)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256");
    if wide {
        // An OAuth app asks for what it may do; a GitHub App's permissions are its own.
        url.query_pairs_mut()
            .append_pair("scope", "repo read:user notifications");
    }
    let signing_in = SigningIn {
        state: nonce,
        verifier,
        next: own_path(query.next),
        since: session::now(),
        wide,
    };
    if let Some(refusal) = crowded(&state, &headers, &signing_in) {
        return refusal;
    }
    match session::put_signing_in(&state, jar, &signing_in) {
        Ok(jar) => (jar, Redirect::to(url.as_str())).into_response(),
        Err(e) => {
            tracing::error!("detente sign in cookie: {e}");
            page_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not start signing in.",
                &again(&signing_in),
            )
        }
    }
}

/// Where `signing_in` is started again, the same way and to the same page.
fn again(signing_in: &SigningIn) -> String {
    let way = if signing_in.wide { "oauth" } else { "app" };
    format!("/login?with={way}&next={}", encoded(&signing_in.next))
}

#[derive(Deserialize)]
struct Callback {
    code: Option<String>,
    state: Option<String>,
}

async fn callback(
    AxumState(state): AxumState<State>,
    Query(query): Query<Callback>,
    headers: HeaderMap,
    jar: CookieJar,
) -> Response {
    let (signing_in, jar) = session::take_signing_in(&state, jar);
    let signing_in = signing_in.filter(|s| query.state.as_ref() == Some(&s.state));
    let (signing_in, code) = match (signing_in, query.code) {
        (Some(signing_in), Some(code)) => (signing_in, code),
        // Still signed in, as when going back in the browser or not switching after all: on to
        // the page, as nothing failed.
        (left, _) if session::session(&state, &jar).is_some() => {
            let next = left.map_or("/".into(), |s| s.next);
            return (jar, Redirect::to(&next)).into_response();
        }
        (left, _) => {
            let said = "That sign in was cancelled or took too long.";
            let to = left.as_ref().map_or("/login".into(), again);
            return (jar, page_error(StatusCode::BAD_REQUEST, said, &to)).into_response();
        }
    };
    // Its cookie stays, so this page loaded again goes on with it.
    if let Some(refusal) = crowded(&state, &headers, &signing_in) {
        return refusal;
    }
    let signed_in = async {
        let wide = signing_in.wide;
        let grant = github::exchange(&state, wide, &code, &signing_in.verifier).await?;
        let user = github::get(&state, grant.token(), "/user").await?;
        let login = user["login"].as_str().unwrap_or_default().to_owned();
        let mut session = grant.session(login, session::now());
        session.wide = wide;
        Ok::<_, github::Error>(session)
    };
    let session = match signed_in.await {
        Ok(session) => session,
        Err(e) => {
            state.counts.failed.fetch_add(1, Ordering::Relaxed);
            tracing::warn!("detente sign in: {e:?}");
            let said = "GitHub did not complete the sign in.";
            let to = again(&signing_in);
            return (jar, page_error(StatusCode::BAD_GATEWAY, said, &to)).into_response();
        }
    };
    if !state.config.allows(&session.login) {
        state.counts.refused.fetch_add(1, Ordering::Relaxed);
        tracing::warn!("detente refused {}", session.login);
        let _ = github::revoke(&state, session.wide, &session.token).await;
        let said = "This GitHub account may not use this site.";
        let to = again(&signing_in);
        return (jar, page_error(StatusCode::FORBIDDEN, said, &to)).into_response();
    }
    match session::put_session(&state, jar, &session) {
        Ok(jar) => {
            state.counts.signed_in.fetch_add(1, Ordering::Relaxed);
            // Without an installation, nothing private shows and nothing can be changed
            // (DWEB-22); with wider access there is nothing to install. One on the way to a page
            // is let through to it: a public one shows, and the rest offer the installing.
            let installed = match session.wide || signing_in.next != "/" {
                true => Ok(1),
                false => (github::installations(&state, &session.token).await).map(|i| i.count),
            };
            let next = match (install_url(&state.config), installed) {
                (Some(install), Ok(0)) => install,
                _ => signing_in.next,
            };
            (jar, Redirect::to(&next)).into_response()
        }
        Err(e) => {
            tracing::error!("detente session cookie: {e}");
            let to = again(&signing_in);
            page_error(StatusCode::INTERNAL_SERVER_ERROR, "Could not sign in.", &to)
        }
    }
}

/// A page saying what went wrong, with a button to try again at `again`, a path made here.
fn page_error(status: StatusCode, said: &str, again: &str) -> Response {
    page_said(status, said, (again, "Try again"))
}

/// `text` for a page's HTML, or an attribute of it.
fn escaped(text: &str) -> String {
    let text = text.replace('&', "&amp;").replace('<', "&lt;");
    text.replace('"', "&quot;").replace("{{", "{&#123;")
}

/// A page saying `said`, with a button that leads to an address and is labeled.
fn page_said(status: StatusCode, said: &str, (to, label): (&str, &str)) -> Response {
    let html = [(header::CONTENT_TYPE, "text/html; charset=utf-8")];
    // What was asked for can be in either.
    let page = include_str!("../assets/error.html")
        .replace("{{said}}", &escaped(said))
        .replace("{{label}}", label)
        .replace("{{to}}", &escaped(to));
    (status, html, page).into_response()
}

/// Says so to one who followed a link to a page there is none of here, rather than show an empty
/// one, with the way to it on GitHub, whose paths lead here where they can (DWEB-98).
async fn nothing_here(
    AxumState(state): AxumState<State>,
    request: Request<Body>,
    next: Next,
) -> Response {
    let accept = request.headers().get(header::ACCEPT);
    let reads = accept.is_some_and(|a| a.to_str().is_ok_and(|a| a.contains("text/html")));
    let asked = (request.method() == Method::GET && reads).then(|| request.uri().clone());
    let response = next.run(request).await;
    let empty = response.status() == StatusCode::NOT_FOUND
        && !response.headers().contains_key(header::CONTENT_TYPE);
    let Some(asked) = asked.filter(|_| empty) else {
        return response;
    };
    let path = asked.path();
    let whole = asked.path_and_query().map_or(path, |asked| asked.as_str());
    let owner = path.trim_start_matches('/').split('/').next();
    let github = match OWN.contains(&owner.unwrap_or_default()) {
        true => None,
        false => Some(format!("{}{whole}", state.config.github_url)),
    };
    let button = match &github {
        Some(github) => (github.as_str(), "Open on GitHub"),
        None => ("/", "To the first page"),
    };
    let said = format!("There is no page here for {path}");
    page_said(StatusCode::NOT_FOUND, &said, button)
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
        // A token that has expired can not be ended, and its refresh token would go on: what that gives
        // is ended, also when a request got it that is not answered yet.
        let ended = async {
            let session = session::fresh(&state, session).await?;
            github::revoke(&state, session.wide, &session.token).await
        };
        if let Err(e) = ended.await {
            tracing::warn!("detente sign out: {e:?}");
        }
    }
    (session::end(&state, jar), [FORGET], StatusCode::NO_CONTENT).into_response()
}

/// Files read at a commit are held by the browser for a day (`raw_of`): not past the sign in. This
/// has the page ask for `/forget`, as a browser holds an answer that clears its cache until that is
/// done, which takes many seconds when the cache has much of other sites.
const FORGET: (HeaderName, &str) = (HeaderName::from_static("x-detente-forget"), "1");

/// Has the browser drop the files of the site that it holds.
async fn forget(AxumState(state): AxumState<State>, headers: HeaderMap) -> Response {
    if !own_origin(&state, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let clear = HeaderName::from_static("clear-site-data");
    ([(clear, "\"cache\"")], StatusCode::NO_CONTENT).into_response()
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
        let renewed = session.renewed(session::now());
        let jar = match renewed.is_none() && session.token == was {
            true => jar,
            false => session::put_session(state, jar, renewed.as_ref().unwrap_or(&session))
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?,
        };
        Ok(SignedIn { session, jar })
    }
}

/// How long `seconds` is, said in minutes.
fn minutes(seconds: u64) -> String {
    match seconds.div_ceil(60).max(1) {
        1 => "a minute".to_owned(),
        n => format!("{n} minutes"),
    }
}

/// The answer to a request that failed: what went wrong in words (`error`), and of what
/// `kind`, for the page to offer what helps (DWEB-47).
fn refused(state: &State, jar: CookieJar, error: github::Error) -> Response {
    let wait = match error {
        github::Error::RateLimited(wait) => wait,
        _ => None,
    };
    let (status, kind, said) = told(error);
    if status == StatusCode::UNAUTHORIZED {
        let said = json!({ "error": said, "kind": kind, "wider": state.config.wider() });
        // One who was not signed in has no files to forget, and would load the site again.
        let forget = session::had(state, &jar).then_some([FORGET]);
        let jar = session::end(state, jar);
        return (status, forget, jar, Json(said)).into_response();
    }
    if status == StatusCode::TOO_MANY_REQUESTS {
        let body = json!({ "error": said, "kind": kind, "retry_after": wait });
        let headers = [(header::RETRY_AFTER, wait.unwrap_or(300).to_string())];
        return (status, jar, headers, Json(body)).into_response();
    }
    (status, jar, Json(json!({ "error": said, "kind": kind }))).into_response()
}

/// The status a request that failed is answered with, the kind of what went wrong, and what is
/// said of it.
fn told(error: github::Error) -> (StatusCode, &'static str, String) {
    match error {
        github::Error::SignedOut => (
            StatusCode::UNAUTHORIZED,
            "signed_out",
            "signed out".to_owned(),
        ),
        github::Error::NotFound => (
            StatusCode::NOT_FOUND,
            "not_found",
            "Not found, or your sign in does not reach it.".to_owned(),
        ),
        github::Error::TooLarge => (
            StatusCode::PAYLOAD_TOO_LARGE,
            "too_large",
            "Too large to show here.".to_owned(),
        ),
        github::Error::NotInstalled => (
            StatusCode::FORBIDDEN,
            "not_installed",
            "The GitHub App is not installed on this repository, or lacks the permission. \
             Install it from the first page."
                .to_owned(),
        ),
        github::Error::NoPermission(said) => {
            (StatusCode::FORBIDDEN, "not_installed", said.to_owned())
        }
        github::Error::RateLimited(wait) => {
            let when = wait.map_or("a few minutes".to_owned(), minutes);
            let said =
                format!("GitHub's rate limit for your account is used up. Try again in {when}.");
            (StatusCode::TOO_MANY_REQUESTS, "rate_limited", said)
        }
        github::Error::Lost => (
            StatusCode::BAD_GATEWAY,
            "failed",
            github::NO_ANSWER.to_owned(),
        ),
        github::Error::Held(said) => (StatusCode::CONFLICT, "held", said),
        github::Error::Failed(said) | github::Error::GaveUp(said) => {
            tracing::warn!("detente: {said}");
            (StatusCode::BAD_GATEWAY, "failed", said)
        }
        github::Error::Unsure(said) => {
            tracing::warn!("detente: {said}");
            (StatusCode::BAD_GATEWAY, "unsure", said)
        }
    }
}

fn answer(state: &State, jar: CookieJar, read: Result<impl Serialize, github::Error>) -> Response {
    match read {
        Ok(value) => (jar, Json(value)).into_response(),
        Err(e) => refused(state, jar, e),
    }
}

/// How many of the larger reads (files, logs, searches, ranges) a login may make in a minute.
const READS_A_MINUTE: u32 = 120;

/// Counts one of `login`'s larger reads at `now`; the refusal when it is one too many in the
/// minute under way. The site is open to anyone with a GitHub account, and each of these
/// makes the server fetch for them (DWEB-38).
fn counted(state: &State, login: &str, now: std::time::Instant) -> Result<(), Response> {
    let mut reads = state.reads.lock().unwrap_or_else(|e| e.into_inner());
    let minute = Duration::from_secs(60);
    reads.retain(|_, (since, _)| now.saturating_duration_since(*since) < minute);
    let (_, count) = reads.entry(login.to_ascii_lowercase()).or_insert((now, 0));
    *count += 1;
    if *count <= READS_A_MINUTE {
        return Ok(());
    }
    let said = json!({
        "error": "Too many requests. Try again in a minute.", "kind": "rate_limited", "retry_after": 60,
    });
    let wait = [(header::RETRY_AFTER, "60")];
    Err((StatusCode::TOO_MANY_REQUESTS, wait, Json(said)).into_response())
}

/// Where the app is installed on repositories, when its name is known.
fn install_url(config: &Config) -> Option<String> {
    let slug = &config.app_slug;
    (!slug.is_empty()).then(|| format!("{}/apps/{slug}/installations/new", config.github_url))
}

#[derive(Deserialize)]
struct Me {
    /// Set once the page has seen the app installed with all it needs: it is not asked about
    /// again (DWEB-52).
    #[serde(default)]
    installed: bool,
}

async fn me(
    AxumState(state): AxumState<State>,
    Query(known): Query<Me>,
    signed_in: SignedIn,
) -> Response {
    let session = &signed_in.session;
    // With wider access the app need not be installed anywhere.
    let (installed, missing) = match session.wide || known.installed {
        true => (Some(true), Vec::new()),
        false => match github::installations(&state, &session.token).await {
            Ok(found) => (Some(found.count > 0), found.missing),
            Err(_) => (None, Vec::new()),
        },
    };
    let repositories = install_url(&state.config);
    let me = json!({
        "login": session.login, "repositories": repositories, "installed": installed,
        "missing": missing, "wide": session.wide, "wider": state.config.wider(),
    });
    (signed_in.jar, Json(me)).into_response()
}

/// What is said when the sign in may not change what GitHub tells the user of (DWEB-48).
const SUBSCRIBES: &str = "This sign in may not change your notifications. Sign out, then \
                          sign in with OAuth again.";

/// The replies the user saved on GitHub, the last changed first (DWEB-155): none where the sign in
/// may not read them, as one from before `read:user` was asked for.
async fn replies(
    AxumState(state): AxumState<State>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let read = github::graphql(&state, &session.token, github::REPLIES, json!({})).await;
    let found = match read {
        Err(github::Error::Failed(_) | github::Error::NotInstalled) => Ok(json!([])),
        read => read.map(|read| {
            let saved = &read["viewer"]["savedReplies"]["nodes"];
            let saved = saved.as_array().into_iter().flatten();
            let whole = |r: &&Value| r["body"].as_str().is_some_and(|body| !body.is_empty());
            json!(saved.filter(whole).collect::<Vec<_>>())
        }),
    };
    answer(&state, jar, found)
}

/// How many sign ins there were since the server started, so use and abuse show (DWEB-56).
async fn status(AxumState(state): AxumState<State>) -> Json<Value> {
    let count = |n: &std::sync::atomic::AtomicU64| n.load(Ordering::Relaxed);
    let counts = &state.counts;
    Json(json!({
        "signed_in": count(&counts.signed_in),
        "refused": count(&counts.refused),
        "failed": count(&counts.failed),
    }))
}

/// Who is signed in, without asking GitHub: what the browser keeps is kept for each login.
async fn who(AxumState(state): AxumState<State>, signed_in: SignedIn) -> Response {
    let SignedIn { session, jar } = signed_in;
    let who = json!({
        "login": session.login, "wide": session.wide, "wider": state.config.wider(),
        "repositories": install_url(&state.config),
    });
    (jar, Json(who)).into_response()
}

/// How many installations' repositories are read, how many hundreds of each, as GitHub does not say
/// which were pushed to last, and how many repositories are listed.
const INSTALLATIONS: usize = 5;
const REPO_PAGES: u32 = 5;
const REPOS: usize = 30;

/// The repositories the sign in reaches, the ones pushed to last first (DWEB-52): those the
/// GitHub App is installed on, or with wider access the user's own.
async fn repos(AxumState(state): AxumState<State>, signed_in: SignedIn) -> Response {
    let SignedIn { session, jar } = signed_in;
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let token = &session.token;
    let rows = |listed: &Value| -> Vec<Value> {
        let row = |repo: &Value| {
            json!({
                "name": repo["full_name"], "private": repo["private"],
                "pushedAt": repo["pushed_at"], "description": repo["description"],
            })
        };
        listed.as_array().into_iter().flatten().map(row).collect()
    };
    let read = async {
        if session.wide {
            let path = format!("/user/repos?sort=pushed&per_page={REPOS}");
            return Ok(rows(&github::get(&state, token, &path).await?));
        }
        let installed = github::get(&state, token, "/user/installations?per_page=100").await?;
        let installations = installed["installations"].as_array().into_iter().flatten();
        let ids = installations.filter_map(|one| one["id"].as_u64());
        let each = github::together(ids.take(INSTALLATIONS).map(|id| {
            let (state, rows) = (&state, |page: Value| rows(&page["repositories"]));
            async move {
                let path = format!("/user/installations/{id}/repositories");
                github::get_all(state, token, &path, REPO_PAGES, rows).await
            }
        }));
        // One that is refused (its organization wants a single sign on, say) leaves the others.
        let (read, mut refused): (Vec<_>, Vec<_>) =
            (each.await.into_iter()).partition(Result::is_ok);
        if read.is_empty() {
            refused.pop().unwrap_or(Ok(Vec::new()))
        } else {
            Ok(read.into_iter().flatten().flatten().collect())
        }
    };
    let listed = read.await.map(|mut found| {
        // Dates in GitHub's form sort as text.
        found.sort_by(|a, b| b["pushedAt"].as_str().cmp(&a["pushedAt"].as_str()));
        found.truncate(REPOS);
        found
    });
    answer(&state, jar, listed)
}

async fn pulls(AxumState(state): AxumState<State>, signed_in: SignedIn) -> Response {
    let SignedIn { session, jar } = signed_in;
    let login = &session.login;
    let others = format!("reviewed-by:{login} -author:{login} -review-requested:{login}");
    let lists = [
        ("requested", 50, "pr", format!("review-requested:{login}")),
        ("mine", 30, "pr", format!("author:{login}")),
        ("reviewed", 30, "pr", others),
        (
            "mentioned",
            20,
            "pr",
            format!("mentions:{login} -author:{login}"),
        ),
        ("assigned", 20, "pr", format!("assignee:{login}")),
        ("issues", 20, "issue", format!("involves:{login}")),
    ];
    let query = format!("{}{}{}", github::SEARCH, github::ROW, github::ISSUE_ROW);
    // GitHub does the searches of one query one after the other.
    let each = github::together(lists.map(|(list, first, kind, whose)| {
        let (state, token, query) = (&state, &session.token, &query);
        let found = format!("is:{kind} is:open archived:false sort:updated-desc {whose}");
        async move {
            let variables = json!({ "found": found, "first": first });
            let mut read = github::graphql(state, token, query, variables).await?;
            Ok((list.to_owned(), read["found"].take()))
        }
    }));
    let read: Result<serde_json::Map<_, _>, _> = each.await.into_iter().collect();
    answer(&state, jar, read)
}

#[derive(Deserialize)]
struct Search {
    q: String,
    #[serde(default)]
    issues: bool,
    /// Where the results before these ended, as an earlier answer said.
    after: Option<String>,
}

/// Whether `cursor` could be one GitHub gave for a list.
fn cursor_ok(cursor: &str) -> bool {
    let plain = |c: char| c.is_ascii_alphanumeric() || "+/=_-:".contains(c);
    !cursor.is_empty() && cursor.len() <= 200 && cursor.chars().all(plain)
}

/// Why `q` is not searched for, if it is not: GitHub takes no more than 256 characters.
fn unsought(q: &str) -> Option<&'static str> {
    match q.chars().count() {
        _ if q.trim().is_empty() => Some("Search for something."),
        257.. => Some("A search can have 256 characters at most."),
        _ => None,
    }
}

/// How many results of a search are read at once. GitHub gives up on an answer after 10 seconds, which 50
/// pull requests of many repositories take: fewer of those are, and fewer still once it gave up. Those of one
/// repository are waited for half as long when they are half as many.
const FOUND: u32 = 50;
const FOUND_IN_ONE: u32 = 25;
const FOUND_ANYWHERE: u32 = 20;
const FOUND_AGAIN: u32 = 10;

/// Pull requests or issues found by GitHub's search, with its qualifiers (DWEB-35, DWEB-36).
async fn search(
    AxumState(state): AxumState<State>,
    Query(Search { q, issues, after }): Query<Search>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if let Some(why) = unsought(&q) {
        return bad(jar, why);
    }
    if after.as_deref().is_some_and(|after| !cursor_ok(after)) {
        return bad(jar, "Not a place in the results.");
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let kind = if issues { "is:issue" } else { "is:pr" };
    // What is archived is left out, but not where one repository is asked for: it may be.
    let of_one = q.split_whitespace().any(|word| word.starts_with("repo:"));
    let found = match of_one {
        true => format!("{kind} {q}"),
        false => format!("{kind} archived:false {q}"),
    };
    let query = format!("{}{}{}", github::SEARCH, github::ROW, github::ISSUE_ROW);
    let read = async |first: u32| {
        let variables = json!({ "found": found, "first": first, "after": after });
        github::graphql(&state, &session.token, &query, variables).await
    };
    let first = match (issues, of_one) {
        (true, _) => FOUND,
        (false, true) => FOUND_IN_ONE,
        (false, false) => FOUND_ANYWHERE,
    };
    let mut found = read(first).await;
    if matches!(found, Err(github::Error::GaveUp(_))) {
        if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
            return refusal;
        }
        found = read(FOUND_AGAIN).await;
    }
    let found = found.map_err(|error| match error {
        github::Error::GaveUp(_) => github::Error::Failed(
            "GitHub's search took too long. Try again, or search for less, such as one \
             repository's (repo:owner/name)."
                .into(),
        ),
        error => error,
    });
    answer(&state, jar, found)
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

/// A pull request named in a path.
#[derive(Clone, Deserialize)]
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

/// Where the checks of a pull request's last commit are in it.
const LAST_CHECKS: &str = "/commits/nodes/0/commit/statusCheckRollup";

async fn pull(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let query = github::allowed(github::PULL, session.wide);
    let read = github::graphql(&state, &session.token, &query, named.variables()).await;
    let mut pull = read.and_then(|mut data| match data["repository"]["pullRequest"].take() {
        Value::Null => Err(github::Error::NotFound),
        mut pull => {
            if let Some(last) = pull.pointer_mut(LAST_CHECKS) {
                github::tally(last);
                github::latest_checks(last);
            }
            Ok(pull)
        }
    });
    if let (true, Ok(pull)) = (session.wide, &mut pull) {
        name_teams(&state, &session.token, &named, pull).await;
    }
    answer(&state, jar, pull)
}

/// Names the teams asked to review `pull`, where the query could not ask for that
/// ([`github::allowed`]). They stay without a name when GitHub does not say.
async fn name_teams(state: &State, token: &str, named: &Named, pull: &mut Value) {
    let asked = pull["reviewRequests"]["nodes"].as_array_mut();
    let asked = asked.into_iter().flatten();
    let mut unnamed: Vec<&mut Value> = asked
        .map(|request| &mut request["requestedReviewer"])
        .filter(|reviewer| reviewer["__typename"] == "Team")
        .collect();
    if unnamed.is_empty() {
        return;
    }
    let path = format!(
        "{}/pulls/{}/requested_reviewers",
        named.repo_path(),
        named.number
    );
    let Ok(found) = github::get(state, token, &path).await else {
        return;
    };
    let teams = found["teams"].as_array().into_iter().flatten();
    for (reviewer, team) in unnamed.iter_mut().zip(teams) {
        let slug = team["slug"].as_str().unwrap_or_default();
        reviewer["name"] = team["name"].clone();
        reviewer["combinedSlug"] = json!(format!("{}/{slug}", named.owner));
    }
}

/// How many review threads of a pull request are read, in hundreds.
const THREAD_PAGES: usize = 10;

/// A pull request's comments, reviews, events, and review threads (DWEB-61).
async fn pull_said(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let read = async |query: &str, after: Value| {
        let query = format!("{}{}", github::allowed(query, session.wide), github::SAID);
        let mut variables = named.variables();
        variables["after"] = after;
        let mut data = github::graphql(&state, &session.token, &query, variables).await?;
        match data["repository"]["pullRequest"].take() {
            Value::Null => Err(github::Error::NotFound),
            pull => Ok(pull),
        }
    };
    let rest = async {
        let pull = read(github::PULL_SAID, Value::Null).await?;
        let mut later = Vec::new();
        let mut at = pull["reviewThreads"]["pageInfo"].clone();
        while at["hasNextPage"] == true && later.len() + 1 < THREAD_PAGES {
            // What can not be read is left to GitHub: the page says how many there are.
            let Ok(mut next) = read(github::PULL_THREADS, at["endCursor"].take()).await else {
                break;
            };
            let threads = next["reviewThreads"].take();
            at = threads["pageInfo"].clone();
            later.push(threads);
        }
        Ok((pull, later))
    };
    let said = tokio::try_join!(rest, read(github::PULL_THREADS, Value::Null));
    let pull = said.map(|((mut pull, later), mut first)| {
        let mut threads = vec![first["reviewThreads"].take()];
        threads.extend(later);
        let nodes = threads.iter_mut().filter_map(|t| t["nodes"].as_array_mut());
        let nodes: Vec<Value> = nodes.flat_map(std::mem::take).collect();
        let total = pull["reviewThreads"]["totalCount"].take();
        pull["reviewThreads"] = json!({ "totalCount": total, "nodes": nodes });
        short_hunks(&mut pull);
        off_lines(&mut pull);
        pull
    });
    answer(&state, jar, pull)
}

/// An issue with its comments (DWEB-42).
async fn issue(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let query = format!("{}{}", github::ISSUE, github::SAID);
    let read = github::graphql(&state, &session.token, &query, named.variables()).await;
    let issue = read.and_then(|mut data| match data["repository"]["issue"].take() {
        Value::Null => Err(github::Error::NotFound),
        issue => Ok(issue),
    });
    answer(&state, jar, issue)
}

/// What an issue is now (DWEB-31).
async fn issue_head(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let read = github::graphql(
        &state,
        &session.token,
        github::ISSUE_HEAD,
        named.variables(),
    );
    let read = read.await;
    answer(
        &state,
        jar,
        read.map(|mut d| d["repository"]["issue"].take()),
    )
}

#[derive(Deserialize)]
struct Before {
    before: String,
}

/// The comments of an issue or a pull request before a place in them (DWEB-90).
async fn older(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    Query(Before { before }): Query<Before>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !named.ok() || !cursor_ok(&before) {
        return refused(&state, jar, github::Error::NotFound);
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let query = format!("{}{}", github::OLDER, github::SAID);
    let mut variables = named.variables();
    variables["before"] = before.into();
    let read = github::graphql(&state, &session.token, &query, variables).await;
    let found = read.and_then(
        |mut data| match data["repository"]["it"]["comments"].take() {
            Value::Null => Err(github::Error::NotFound),
            comments => Ok(comments),
        },
    );
    answer(&state, jar, found)
}

/// How many lines of the code a thread was on are sent, for an outdated one to show (DWEB-12).
const HUNK_LINES: usize = 4;

/// Cuts each thread's hunk to its last lines, the ones the thread is on: all the page shows.
fn short_hunks(pull: &mut Value) {
    let threads = pull
        .pointer_mut("/reviewThreads/nodes")
        .and_then(Value::as_array_mut);
    for thread in threads.into_iter().flatten() {
        // A thread may have no comment left.
        let Some(hunk) = thread.pointer_mut("/hunk/nodes/0/diffHunk") else {
            continue;
        };
        if let Some(text) = hunk.as_str() {
            let lines: Vec<&str> = text.lines().collect();
            let last = lines[lines.len().saturating_sub(HUNK_LINES)..].join("\n");
            *hunk = last.into();
        }
    }
}

/// Takes the line off each thread on a whole file: GitHub says line 1 of those.
fn off_lines(pull: &mut Value) {
    let threads = pull
        .pointer_mut("/reviewThreads/nodes")
        .and_then(Value::as_array_mut);
    for thread in threads.into_iter().flatten() {
        if thread["subjectType"] == "FILE" {
            (thread["line"], thread["startLine"]) = (Value::Null, Value::Null);
        }
    }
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
    let path = format!(
        "{}/pulls/{}/files?per_page=100&page={page}",
        named.repo_path(),
        named.number
    );
    let read = match github::get(&state, &session.token, &path).await {
        Ok(files) => Ok(changed(&state, &session.token, &named, &files).await),
        Err(error) => Err(error),
    };
    answer(&state, jar, read)
}

#[derive(Deserialize)]
struct RepoAt {
    owner: String,
    repo: String,
    sha: String,
}

/// The text of the `CODEOWNERS` file at a commit, or null without one (DWEB-154).
async fn owners(
    AxumState(state): AxumState<State>,
    Path(RepoAt { owner, repo, sha }): Path<RepoAt>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = Repo { owner, repo }.named();
    if !named.ok() || !sha_ok(&sha) {
        return refused(&state, jar, github::Error::NotFound);
    }
    let variables = json!({
        "owner": named.owner, "name": named.repo, "hub": format!("{sha}:.github/CODEOWNERS"),
        "root": format!("{sha}:CODEOWNERS"), "docs": format!("{sha}:docs/CODEOWNERS"),
    });
    let read = github::graphql(&state, &session.token, github::OWNERS, variables).await;
    let found = read.map(|read| {
        let texts = ["hub", "root", "docs"].map(|at| read["repository"][at]["text"].as_str());
        json!({ "text": texts.into_iter().flatten().next() })
    });
    answer(&state, jar, found)
}

/// A commit named in a query: 7 to 40 hex digits.
fn sha_ok(sha: &str) -> bool {
    (7..=40).contains(&sha.len()) && sha.chars().all(|c| c.is_ascii_hexdigit())
}

/// In how many hundreds a pull request's commits are read: GitHub lists 250 at most.
const COMMIT_PAGES: u32 = 3;

/// The pull request's commits, newest first (DWEB-24).
async fn commits(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let path = format!("{}/pulls/{}/commits", named.repo_path(), named.number);
    let rows = |page: Value| {
        let commits = page.as_array().into_iter().flatten();
        commits.map(commit_row).collect()
    };
    let read = github::get_all(&state, &session.token, &path, COMMIT_PAGES, rows).await;
    let newest = read.map(|mut found| {
        found.reverse();
        found
    });
    answer(&state, jar, newest)
}

/// How the checks of the pull request's last 100 commits went, by their SHAs (DWEB-93).
async fn commit_checks(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let (token, variables) = (&session.token, named.variables());
    let read = github::graphql(&state, token, github::COMMIT_CHECKS, variables).await;
    let found = read.and_then(|read| {
        let commits = &read["repository"]["pullRequest"]["commits"]["nodes"];
        let commits = commits.as_array().ok_or(github::Error::NotFound)?.iter();
        let checked = |of: &Value| {
            let commit = &of["commit"];
            let went = commit["statusCheckRollup"]["state"].as_str()?;
            Some((commit["oid"].as_str()?.to_owned(), went.into()))
        };
        Ok(Value::Object(commits.filter_map(checked).collect()))
    });
    answer(&state, jar, found)
}

/// A commit GitHub lists, as the page shows it.
fn commit_row(c: &Value) -> Value {
    let message = c["commit"]["message"].as_str().unwrap_or_default();
    let author = c["author"]["login"].as_str();
    let author = author.or(c["commit"]["author"]["name"].as_str());
    let row = json!({
        "sha": c["sha"], "message": message.lines().next().unwrap_or_default(),
        "author": author, "date": c["commit"]["author"]["date"],
    });
    pictured(row, &c["author"]["avatar_url"])
}

/// A commit read by itself: as it is listed, with the rest of its message.
fn commit_whole(c: &Value) -> Value {
    let mut row = commit_row(c);
    let message = c["commit"]["message"].as_str().unwrap_or_default();
    let body = message.split_once('\n').map_or("", |(_, body)| body.trim());
    row["body"] = body.into();
    row
}

/// `row` with its author's picture, where GitHub gives one.
fn pictured(mut row: Value, picture: &Value) -> Value {
    if picture.is_string() {
        row["avatarUrl"] = picture.clone();
    }
    row
}

/// A commit, branch, or tag named in a query, encoded for GitHub's URLs, or none when git
/// would have none of that name (`git check-ref-format`).
fn ref_path(name: &str) -> Option<String> {
    let odd = |c: char| c.is_control() || " ~^:?*[\\".contains(c);
    let none = name.len() > 250 || name.contains(odd) || name.contains("..") || name.contains("@{");
    (!none).then(|| url_path(name)).flatten()
}

/// An end of a comparison: a ref, or one of a fork's as `OWNER:REF`.
fn end_path(name: &str) -> Option<String> {
    match name.split_once(':') {
        Some((owner, name)) if login_ok(owner) => Some(format!("{owner}:{}", ref_path(name)?)),
        Some(_) => None,
        None => ref_path(name),
    }
}

/// A commit's changes, or those from one ref to another, without a pull request (DWEB-57).
async fn changes(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Query(Range { from, to }): Query<Range>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = repo.named();
    let ask = match &from {
        Some(from) => {
            (end_path(from).zip(end_path(&to))).map(|(a, b)| format!("compare/{a}...{b}"))
        }
        None => ref_path(&to).map(|to| format!("commits/{to}")),
    };
    let (Some(ask), true) = (ask, named.ok()) else {
        return refused(&state, jar, github::Error::NotFound);
    };
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let path = format!("{}/{ask}", named.repo_path());
    let read = github::get(&state, &session.token, &path).await;
    let files = read.as_ref().map_or(&Value::Null, |r| &r["files"]);
    let files = changed(&state, &session.token, &named, files).await;
    let found = read.map(|r| match &from {
        Some(from) => {
            let none = Vec::new();
            let commits = r["commits"].as_array().unwrap_or(&none);
            let base = &r["merge_base_commit"]["sha"];
            let head = commits.last().map_or(base, |c| &c["sha"]);
            // What a lone commit says of itself, as the changes are its.
            let body = match commits.as_slice() {
                [one] => one["commit"]["message"]
                    .as_str()
                    .and_then(|m| m.split_once('\n')),
                _ => None,
            };
            let commits: Vec<Value> = commits.iter().rev().map(commit_row).collect();
            json!({
                "body": body.map_or("", |(_, body)| body.trim()),
                "title": format!("{from}...{to}"), "files": files,
                "diverged": r["status"] == "diverged", "url": r["html_url"],
                "base": base, "head": head, "commits": commits, "total": r["total_commits"],
            })
        }
        None => {
            let row = commit_whole(&r);
            let parents = r["parents"].as_array().into_iter().flatten();
            let parents: Vec<&Value> = parents.map(|p| &p["sha"]).collect();
            json!({
                "title": row["message"], "body": row["body"], "files": files,
                "url": r["html_url"], "base": r["parents"][0]["sha"], "head": r["sha"],
                "author": row["author"], "date": row["date"], "commits": [],
                "avatarUrl": row["avatarUrl"], "parents": parents,
            })
        }
    });
    answer(&state, jar, found)
}

#[derive(Deserialize)]
struct Tree {
    #[serde(rename = "ref")]
    at: Option<String>,
    #[serde(default)]
    path: String,
}

/// The largest file whose text is sent to be read.
const SHOWN: u64 = 512 * 1024;

/// A directory's entries or a file's text at a ref, the default branch without one (DWEB-58).
async fn tree(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Query(Tree { at, path }): Query<Tree>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = repo.named();
    let file = match path.trim_matches('/') {
        "" => Some(String::new()),
        path => url_path(path),
    };
    // The ref named, or none; none of that when it can not be one.
    let at = match &at {
        Some(at) => ref_path(at).map(|at| format!("?ref={at}")),
        None => Some(String::new()),
    };
    let (Some(file), Some(at), true) = (file, at, named.ok()) else {
        return refused(&state, jar, github::Error::NotFound);
    };
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let path = format!("{}/contents/{file}{at}", named.repo_path());
    let read = github::get(&state, &session.token, &path).await;
    let found = read.map(|r| match r.as_array() {
        Some(entries) => {
            let entry = |e: &Value| {
                json!({ "name": e["name"], "path": e["path"], "dir": e["type"] == "dir", "size": e["size"] })
            };
            let mut entries: Vec<Value> = entries.iter().map(entry).collect();
            // Directories first, each kind by name.
            entries.sort_by_key(|e| {
                let name = e["name"].as_str().unwrap_or_default().to_lowercase();
                (e["dir"] != true, name)
            });
            json!({ "entries": entries })
        }
        None => {
            let packed: String = r["content"]
                .as_str()
                .unwrap_or_default()
                .split_whitespace()
                .collect();
            let size = r["size"].as_u64().unwrap_or(0);
            let read = || STANDARD.decode(packed).ok();
            let text = (size <= SHOWN && r["encoding"] == "base64")
                .then(read)
                .flatten()
                .and_then(|c| String::from_utf8(c).ok());
            json!({ "file": { "path": r["path"], "size": size, "text": text, "url": r["html_url"], "sha": r["sha"] } })
        }
    });
    answer(&state, jar, found)
}

/// The files of a repository at a ref, all of them in one answer: each one's path and size, no
/// size for a submodule. GitHub cuts a very long list short, which `more` says (DWEB-58).
async fn all_files(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Query(Tree { at, .. }): Query<Tree>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = repo.named();
    let at = ref_path(at.as_deref().unwrap_or("HEAD"));
    let (Some(at), true) = (at, named.ok()) else {
        return refused(&state, jar, github::Error::NotFound);
    };
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let path = format!("{}/git/trees/{at}?recursive=1", named.repo_path());
    let _held = state.whole.acquire().await;
    let read = match github::get_tree(&state, &session.token, &path).await {
        // One larger than is read is as one GitHub cut short.
        Err(github::Error::TooLarge) => br#"{ "truncated": true }"#.to_vec(),
        Err(e) => return refused(&state, jar, e),
        Ok(read) => read,
    };
    answer(&state, jar, github::understood(&read).map(files_in))
}

/// A repository's files, or that there are `more` than are listed at once.
#[derive(Serialize)]
struct Files<'a> {
    files: Vec<(Cow<'a, str>, Option<u64>)>,
    more: bool,
}

/// A tree as GitHub writes it, of which only what is shown is kept.
#[derive(Deserialize)]
struct Listing<'a> {
    truncated: bool,
    #[serde(borrow, default)]
    tree: Vec<Listed<'a>>,
}

#[derive(Deserialize)]
struct Listed<'a> {
    #[serde(borrow)]
    path: Cow<'a, str>,
    #[serde(rename = "type")]
    kind: &'a str,
    size: Option<u64>,
}

fn files_in(Listing { truncated, tree }: Listing) -> Files {
    let files = tree.into_iter().filter(|f| f.kind != "tree" && !truncated);
    Files {
        files: files.map(|f| (f.path, f.size)).collect(),
        more: truncated,
    }
}

/// Where the file or directory `path` is at the ref `at` in GitHub's API, or none when either
/// can not be one.
fn contents_at(named: &Named, path: &str, at: Option<&str>) -> Option<String> {
    let file = url_path(path).filter(|_| named.ok())?;
    let at = match at {
        Some(at) => format!("?ref={}", ref_path(at)?),
        None => String::new(),
    };
    Some(format!("{}/contents/{file}{at}", named.repo_path()))
}

/// What GitHub shows of a file written in Markdown or another markup (DWEB-58).
async fn rendered(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Query(Tree { at, path }): Query<Tree>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let Some(path) = contents_at(&repo.named(), &path, at.as_deref()) else {
        return refused(&state, jar, github::Error::NotFound);
    };
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let (html, _held) = match github::get_html(&state, &session.token, &path).await {
        Ok(read) => read,
        Err(e) => return refused(&state, jar, e),
    };
    answer(&state, jar, Ok(json!({ "html": html })))
}

/// The last commit that changed a file or directory (DWEB-58).
async fn latest(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Query(Tree { at, path }): Query<Tree>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = repo.named();
    let at = match &at {
        Some(at) => ref_path(at).map(|at| format!("&sha={at}")),
        None => Some(String::new()),
    };
    let (Some(at), true) = (at, named.ok()) else {
        return refused(&state, jar, github::Error::NotFound);
    };
    let of = match path.trim_matches('/') {
        "" => String::new(),
        path => format!("&path={}", encoded(path)),
    };
    let path = format!("{}/commits?per_page=1{of}{at}", named.repo_path());
    let read = github::get(&state, &session.token, &path).await;
    let found = read.map(|r| match r[0].is_object() {
        true => commit_row(&r[0]),
        false => Value::Null,
    });
    answer(&state, jar, found)
}

/// What a repository is, and its default branch, branches, and tags, to choose what its code is shown at
/// (DWEB-58).
async fn refs(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = repo.named();
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let variables = json!({ "owner": named.owner, "name": named.repo });
    let query = format!("{}{}", github::REFS, github::REPOSITORY_ROW);
    let read = github::graphql(&state, &session.token, &query, variables).await;
    let found = read.map(|mut read| {
        let about = read["about"].take();
        let r = &read["repository"];
        let names = |of: &[Value]| of.iter().map(|n| n["name"].clone()).collect::<Vec<_>>();
        let (branches, others) = github::branches(r);
        let tags = r["tags"]["nodes"].as_array().cloned().unwrap_or_default();
        json!({
            "about": about,
            "default": r["defaultBranchRef"]["name"], "branches": names(&branches), "tags": names(&tags),
            "more": others || r["tags"]["totalCount"].as_u64() > Some(50),
            "canWrite": r["isArchived"] != true
                && matches!(r["viewerPermission"].as_str(), Some("ADMIN" | "MAINTAIN" | "WRITE")),
        })
    });
    answer(&state, jar, found)
}

#[derive(Deserialize)]
struct Range {
    from: Option<String>,
    to: String,
}

/// The files changed from one commit to another, or by one commit, with that `commit` (DWEB-24).
async fn range(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    Query(Range { from, to }): Query<Range>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !named.ok() || !sha_ok(&to) || from.as_deref().is_some_and(|f| !sha_ok(f)) {
        return refused(&state, jar, github::Error::NotFound);
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let path = match &from {
        Some(from) => format!("{}/compare/{from}...{to}", named.repo_path()),
        None => format!("{}/commits/{to}", named.repo_path()),
    };
    let read = github::get(&state, &session.token, &path).await;
    let files = read.as_ref().map_or(&Value::Null, |r| &r["files"]);
    let files = changed(&state, &session.token, &named, files).await;
    // Diverged, the comparison starts at the merge base: it holds the base's changes too.
    let found = read.map(|r| {
        let base = match from {
            Some(_) => &r["merge_base_commit"]["sha"],
            None => &r["parents"][0]["sha"],
        };
        let mut found = json!({
            "files": files, "diverged": r["status"] == "diverged", "base": base,
        });
        if from.is_none() {
            found["commit"] = commit_whole(&r);
        }
        found
    });
    answer(&state, jar, found)
}

/// The commit the changes from `from` to `to` start at, where both have the same history: the
/// base branch may have moved on since (DWEB-34).
async fn merge_base(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    Query(Range { from, to }): Query<Range>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let Some(from) = from.filter(|from| named.ok() && sha_ok(from) && sha_ok(&to)) else {
        return refused(&state, jar, github::Error::NotFound);
    };
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    // Only the first page holds the files.
    let path = format!(
        "{}/compare/{from}...{to}?per_page=1&page=2",
        named.repo_path()
    );
    let read = github::get(&state, &session.token, &path).await;
    let found = read.map(|r| json!({ "base": r["merge_base_commit"]["sha"] }));
    answer(&state, jar, found)
}

/// The latest review threads, each with its first comment's id, to find the thread of a
/// comment just posted on a line (DWEB-18).
async fn threads(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let read = github::graphql(&state, &session.token, github::THREADS, named.variables()).await;
    let found = read.map(|mut data| {
        let nodes = data["repository"]["pullRequest"]["reviewThreads"]["nodes"].take();
        let threads = nodes.as_array().cloned().unwrap_or_default();
        let thread =
            |t: Value| json!({ "id": t["id"], "comment": t["comments"]["nodes"][0]["id"] });
        Value::Array(threads.into_iter().map(thread).collect())
    });
    answer(&state, jar, found)
}

#[derive(Deserialize)]
struct Marks {
    /// Whether the files changed since they were viewed are told too: a page read before that was
    /// asked for takes the paths alone.
    #[serde(default)]
    changed: bool,
}

/// The paths of the files marked viewed, and of those that changed since they were.
async fn viewed(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    Query(Marks { changed }): Query<Marks>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let mut variables = named.variables();
    let (mut paths, mut stale) = (Vec::new(), Vec::new());
    for _ in 0..FILE_PAGES {
        let read = github::graphql(&state, &session.token, github::VIEWED, variables.clone());
        let mut data = match read.await {
            Ok(data) => data,
            Err(e) => return refused(&state, jar, e),
        };
        let files = data["repository"]["pullRequest"]["files"].take();
        for file in files["nodes"].as_array().into_iter().flatten() {
            match file["viewerViewedState"].as_str() {
                Some("VIEWED") => paths.push(file["path"].clone()),
                Some("DISMISSED") => stale.push(file["path"].clone()),
                _ => {}
            }
        }
        if files["pageInfo"]["hasNextPage"] != true {
            break;
        }
        variables["after"] = files["pageInfo"]["endCursor"].clone();
    }
    let marks = match changed {
        true => json!({ "viewed": paths, "changed": stale }),
        false => Value::Array(paths),
    };
    (jar, Json(marks)).into_response()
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
/// send (DWEB-16), of who is signed in still.
struct Writer(SignedIn);

/// Names who was signed in when the page that sends a request was opened.
const SENT_AS: &str = "x-detente-login";

impl FromRequestParts<State> for Writer {
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &State) -> Result<Self, Response> {
        if !own_origin(state, &parts.headers) {
            let said = json!({ "error": "Not sent from this site." });
            return Err((StatusCode::FORBIDDEN, Json(said)).into_response());
        }
        let signed = SignedIn::from_request_parts(parts, state).await?;
        let now = &signed.session.login;
        let was = parts.headers.get(SENT_AS).and_then(|as_| as_.to_str().ok());
        if let Some(was) = was.filter(|was| !was.eq_ignore_ascii_case(now)) {
            let said =
                format!("You are signed in as {now} now, and this page is {was}'s: reload it.");
            return Err(refused(state, signed.jar, github::Error::Held(said)));
        }
        Ok(Writer(signed))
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
    !id.is_empty() && id.len() <= 500 && id.chars().all(plain)
}

/// A comment as GitHub's REST api gives it, in the shape of its GraphQL one.
fn comment_of(c: Value) -> Value {
    let author = json!({ "login": c["user"]["login"] });
    json!({
        "id": c["node_id"], "createdAt": c["created_at"], "body": c["body"],
        "bodyHTML": c["body_html"], "author": author, "url": c["html_url"],
        "viewerCanUpdate": true, "viewerCanDelete": true, "reactionGroups": [],
    })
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
    #[serde(default)]
    comments: Vec<Draft>,
}

/// A line comment waiting to be sent with a review, on `line` or from `start_line` to it.
#[derive(Deserialize)]
struct Draft {
    body: String,
    path: String,
    line: u32,
    side: String,
    start_line: Option<u32>,
}

impl Draft {
    fn ok(&self) -> bool {
        let side_ok = ["LEFT", "RIGHT"].contains(&self.side.as_str());
        let start_ok = self.start_line.is_none_or(|s| s > 0 && s < self.line);
        side_ok && start_ok && self.line > 0 && !self.path.is_empty() && text_ok(&self.body)
    }

    fn sent(&self) -> Value {
        let mut sent = json!({
            "body": self.body, "path": self.path, "line": self.line, "side": self.side,
        });
        if let Some(start) = self.start_line {
            sent["start_line"] = start.into();
            sent["start_side"] = self.side.clone().into();
        }
        sent
    }
}

/// Submits the review `id`, begun on GitHub, as `review`, with its comments added. When GitHub does
/// not take it those added are taken back, as the page keeps them to be sent again (DWEB-100).
async fn finish(
    state: &State,
    token: &str,
    id: &Value,
    review: &Review,
) -> Result<Value, github::Error> {
    use github::Error::{Failed, Unsure};
    let mut added = Vec::new();
    // The one GitHub gave no answer to, which it may have.
    let mut lost = None;
    let adding = async {
        for on in &review.comments {
            let mut variables = json!({
                "review": id, "body": on.body, "path": on.path, "line": on.line, "side": on.side,
            });
            if let Some(start) = on.start_line {
                variables["from"] = start.into();
                variables["fromSide"] = on.side.clone().into();
            }
            let done = github::mutate(state, token, github::ADD_COMMENT, variables).await;
            if let Err(Unsure(_)) = done {
                lost = Some(on);
            }
            let done = done?;
            let made = &done["addPullRequestReviewThread"]["thread"]["comments"]["nodes"][0]["id"];
            // GitHub makes none on a line it does not have, and does not say so.
            if made.is_null() {
                let (line, path) = (on.line, &on.path);
                let said = format!("GitHub did not take the comment on line {line} of {path}.");
                return Err(Failed(said));
            }
            added.push(made.clone());
        }
        Ok(())
    };
    let mut done = adding.await;
    if done.is_ok() {
        let mut variables = json!({ "review": id, "event": review.event });
        if !review.body.trim().is_empty() {
            variables["body"] = review.body.clone().into();
        }
        match github::mutate(state, token, github::SUBMIT_REVIEW, variables).await {
            Ok(mut d) => return Ok(d["submitPullRequestReview"]["pullRequestReview"].take()),
            Err(e) => done = Err(e),
        }
        // One whose answer did not come may have been taken all the same.
        if let Err(Failed(_) | Unsure(_)) = done {
            let of = json!({ "id": id });
            let read = github::graphql(state, token, github::REVIEW_STATE, of).await;
            let now = read.map_or(Value::Null, |mut d| d["node"].take());
            match now["state"].as_str() {
                Some("PENDING") => {
                    if let Err(Unsure(_)) = done {
                        done = Err(Failed("GitHub did not take the review. Try again.".into()));
                    }
                }
                Some(_) => return Ok(now),
                None => {
                    let said = "It is not known whether GitHub took the review. Look there \
                                before you send it again.";
                    return Err(Unsure(said.into()));
                }
            }
        }
    }
    let mut left = false;
    if let Some(on) = lost {
        let read = github::graphql(state, token, github::REVIEW_COMMENTS, json!({ "id": id }));
        match read.await {
            Ok(read) => {
                let none = Vec::new();
                let there = read["node"]["comments"]["nodes"]
                    .as_array()
                    .unwrap_or(&none);
                let is = |c: &&Value| {
                    c["body"] == on.body && c["path"] == on.path && !added.contains(&c["id"])
                };
                added.extend(there.iter().rev().find(is).map(|c| c["id"].clone()));
                done = Err(Failed("GitHub did not take the review. Try again.".into()));
            }
            Err(_) => left = true,
        }
    }
    for id in added {
        let of = json!({ "id": id });
        let gone = github::mutate(state, token, github::DELETE_REVIEW_COMMENT, of).await;
        left |= gone.is_err();
    }
    if left {
        let said = "GitHub did not take the review, and may have some of its comments in the one \
                    you began there. Look there before you send it again.";
        return Err(Unsure(said.into()));
    }
    done.map(|()| Value::Null)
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
    if !["APPROVE", "REQUEST_CHANGES", "COMMENT"].contains(&review.event.as_str()) {
        return bad(jar, "Not a kind of review.");
    }
    if review.comments.len() > 100 || !review.comments.iter().all(Draft::ok) {
        return bad(jar, "Not a line of this pull request.");
    }
    let empty = review.body.trim().is_empty();
    if (review.event == "REQUEST_CHANGES" || !empty) && !text_ok(&review.body) {
        return bad(jar, "Write something first.");
    }
    if !commit_ok(&review.commit) {
        return bad(jar, "Not a commit.");
    }
    let token = &session.token;
    // GitHub takes no second review beside one that is not submitted.
    let read = match github::graphql(&state, token, github::BEGUN, named.variables()).await {
        Ok(read) => read,
        Err(e) => return refused(&state, jar, e),
    };
    let pull = &read["repository"]["pullRequest"];
    let begun = &pull["reviews"]["nodes"][0]["id"];
    if !begun.is_null() {
        // It is submitted without naming a commit.
        if pull["headRefOid"].as_str() != Some(review.commit.as_str()) {
            return bad(jar, "The branch has new commits. Reload to see them.");
        }
        let done = finish(&state, token, begun, &review).await;
        return answer(&state, jar, done);
    }
    if review.event == "COMMENT" && empty && review.comments.is_empty() {
        return bad(jar, "Write something first.");
    }
    let path = format!("{}/pulls/{}/reviews", named.repo_path(), named.number);
    let mut sent = json!({ "event": review.event, "commit_id": review.commit });
    if !review.comments.is_empty() {
        sent["comments"] = review.comments.iter().map(Draft::sent).collect();
    }
    if !empty {
        sent["body"] = review.body.into();
    }
    let posted = github::post(&state, token, &path, sent).await;
    answer(&state, jar, posted.map(|r| json!({ "state": r["state"] })))
}

#[derive(Deserialize)]
struct Line {
    #[serde(flatten)]
    draft: Draft,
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
    if !text_ok(&line.draft.body) {
        return bad(jar, "Write something first.");
    }
    if !line.draft.ok() || !commit_ok(&line.commit) {
        return bad(jar, "Not a line of this pull request.");
    }
    let path = format!("{}/pulls/{}/comments", named.repo_path(), named.number);
    let mut sent = line.draft.sent();
    sent["commit_id"] = line.commit.into();
    let posted = github::post(&state, &session.token, &path, sent).await;
    answer(&state, jar, posted.map(comment_of))
}

#[derive(Deserialize)]
struct OnFile {
    body: String,
    path: String,
    commit: String,
}

/// A comment on a file of the diff as a whole, starting a thread (DWEB-39).
async fn file(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    Writer(SignedIn { session, jar }): Writer,
    Json(on): Json<OnFile>,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    if !text_ok(&on.body) {
        return bad(jar, "Write something first.");
    }
    if on.path.is_empty() || on.path.len() > 4096 || !commit_ok(&on.commit) {
        return bad(jar, "Not a file of this pull request.");
    }
    let path = format!("{}/pulls/{}/comments", named.repo_path(), named.number);
    let sent = json!({
        "body": on.body, "path": on.path, "commit_id": on.commit, "subject_type": "file",
    });
    let posted = github::post(&state, &session.token, &path, sent).await;
    answer(&state, jar, posted.map(comment_of))
}

#[derive(Deserialize)]
struct Preview {
    body: String,
    /// The repository it is written in, as `OWNER/NAME`.
    repo: String,
}

/// What a comment being written will look like (DWEB-54).
async fn preview(
    AxumState(state): AxumState<State>,
    Writer(SignedIn { session, jar }): Writer,
    Json(preview): Json<Preview>,
) -> Response {
    let named = preview.repo.split_once('/').map(|(owner, repo)| Named {
        owner: owner.to_owned(),
        repo: repo.to_owned(),
        number: 0,
    });
    if !text_ok(&preview.body) || !named.is_some_and(|named| named.ok()) {
        return bad(jar, "Write something first.");
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let made = github::markdown(&state, &session.token, &preview.body, &preview.repo).await;
    answer(&state, jar, made.map(|html| json!({ "bodyHTML": html })))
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
    let mutation = format!("{}{}", github::REPLY, github::SAID);
    let done = github::mutate(&state, &session.token, &mutation, variables).await;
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
    /// The commit whose changes were read.
    commit: Option<String>,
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
    let done = github::mutate(&state, &session.token, mutation, variables.clone()).await;
    // GitHub marks the file of the newest commit, whichever was read.
    if let (true, Ok(done), Some(read)) = (marked.viewed, &done, &marked.commit) {
        let head = done["markFileAsViewed"]["pullRequest"]["headRefOid"].as_str();
        if head.is_some_and(|head| head != read) {
            let back = github::UNMARK_VIEWED;
            let back = github::mutate(&state, &session.token, back, variables).await;
            let said = match back {
                Ok(_) => "New commits were pushed, so this was not marked. Reload to see them.",
                Err(_) => {
                    "New commits were pushed, and the file is marked viewed as they have it. \
                     Reload to see them."
                }
            };
            return refused(&state, jar, github::Error::Held(said.into()));
        }
    }
    answer(
        &state,
        jar,
        done.map(|_| json!({ "viewed": marked.viewed })),
    )
}

#[derive(Deserialize)]
struct AllViewed {
    pull: String,
    paths: Vec<String>,
    viewed: bool,
    /// The commit whose changes were listed.
    commit: Option<String>,
}

/// The most files marked by one request.
const MARKED_AT_ONCE: usize = 25;

/// Marking several files viewed, or not (DWEB-158). Answers with those that were, and why the
/// others were not.
async fn mark_all_viewed(
    AxumState(state): AxumState<State>,
    Writer(SignedIn { session, jar }): Writer,
    Json(marked): Json<AllViewed>,
) -> Response {
    let AllViewed {
        pull,
        paths,
        viewed,
        commit,
    } = marked;
    let some = (1..=MARKED_AT_ONCE).contains(&paths.len()) && paths.iter().all(|p| !p.is_empty());
    if !id_ok(&pull) || !some {
        return bad(jar, "Not files of a pull request.");
    }
    let token = &session.token;
    let (done, error) = match github::mark_all(&state, token, &pull, &paths, viewed).await {
        Ok(done) => done,
        Err(error) => return refused(&state, jar, error),
    };
    // GitHub marks the files of the newest commit, whichever was listed.
    let moved = viewed && (commit.iter()).any(|read| done.iter().any(|(_, head)| head != read));
    let done: Vec<String> = done.into_iter().map(|(path, _)| path).collect();
    if moved {
        let back = github::mark_all(&state, token, &pull, &done, false).await;
        let said = match back {
            Ok((_, None)) => {
                "New commits were pushed, so these were not marked. Reload to see them."
            }
            _ => {
                "New commits were pushed, and some files are marked viewed as they have them. \
                 Reload to see them."
            }
        };
        return refused(&state, jar, github::Error::Held(said.into()));
    }
    let error = error.map(|error| told(error).2);
    (jar, Json(json!({ "marked": done, "error": error }))).into_response()
}

#[derive(Deserialize)]
struct Suggestions {
    commit: String,
    items: Vec<Suggestion>,
}

/// The most suggestions made one commit.
const SUGGESTIONS: usize = 50;
/// How many of the files they change are read at once.
const FILES_AT_ONCE: usize = 4;

/// The text put in place of the lines `start` to `end` of a file: nothing removes them.
#[derive(Deserialize)]
struct Suggestion {
    path: String,
    start: u32,
    end: u32,
    text: String,
}

/// `text` encoded as a value of a url's query.
fn encoded(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'~' | b'.' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// `part` encoded as one segment of a url's path, or none when it would name another path: `.` and
/// `..` do, also when they are encoded.
fn segment(part: &str) -> Option<String> {
    (!["", ".", ".."].contains(&part)).then(|| encoded(part))
}

/// `path` encoded for a url, or none when a part of it would go elsewhere.
fn url_path(path: &str) -> Option<String> {
    let parts: Option<Vec<String>> = path.split('/').map(segment).collect();
    parts.map(|parts| parts.join("/"))
}

/// `content` with its lines `start` to `end` (from 1) put in place of by `text`'s, keeping
/// its line endings; none when it has no such lines.
fn suggested(content: &str, start: u32, end: u32, text: &str) -> Option<String> {
    let lines: Vec<&str> = content.split_inclusive('\n').collect();
    let (start, end) = (start as usize, end as usize);
    if start == 0 || end < start || end > lines.len() {
        return None;
    }
    let ending = match lines[end - 1] {
        l if l.ends_with("\r\n") => "\r\n",
        l if l.ends_with('\n') => "\n",
        _ => "",
    };
    let newline = if ending.is_empty() { "\n" } else { ending };
    let mut made: String = lines[..start - 1].concat();
    if !text.is_empty() {
        // One line break ends the text; more are blank lines of it.
        let text = text.strip_suffix('\n').unwrap_or(text);
        made.push_str(&text.split('\n').collect::<Vec<_>>().join(newline));
        made.push_str(ending);
    }
    made.push_str(&lines[end..].concat());
    Some(made)
}

/// Every one of `items`, all of one file, put in `content`. None when one's lines are not in
/// it or two are of the same lines.
fn all_suggested(content: String, items: &mut [&Suggestion]) -> Option<String> {
    // From the last, so the lines before keep their numbers.
    items.sort_by_key(|s| std::cmp::Reverse(s.start));
    if items.windows(2).any(|two| two[1].end >= two[0].start) {
        return None;
    }
    let put = |content: String, s: &&Suggestion| suggested(&content, s.start, s.end, &s.text);
    items.iter().try_fold(content, put)
}

/// Committing suggestions to the head branch as one commit, when it is still at `commit`
/// (DWEB-25).
async fn suggestions(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    Writer(SignedIn { session, jar }): Writer,
    Json(Suggestions { commit, items }): Json<Suggestions>,
) -> Response {
    let long = |s: &Suggestion| s.text.chars().count() > LONGEST;
    if !named.ok() || !commit_ok(&commit) || items.is_empty() || items.iter().any(long) {
        return bad(jar, "Not a suggestion of this pull request.");
    }
    if items.len() > SUGGESTIONS {
        return bad(jar, "Too many suggestions for one commit.");
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let token = &session.token;
    let path = format!("{}/pulls/{}", named.repo_path(), named.number);
    let pull = match github::get(&state, token, &path).await {
        Ok(pull) => pull,
        Err(e) => return refused(&state, jar, e),
    };
    let head = &pull["head"];
    if head["sha"].as_str() != Some(commit.as_str()) {
        return bad(jar, "The branch has new commits. Reload to see them.");
    }
    let (Some(repo), Some(branch)) = (head["repo"]["full_name"].as_str(), head["ref"].as_str())
    else {
        return bad(jar, "The branch is gone.");
    };
    let mut files: BTreeMap<&str, Vec<&Suggestion>> = BTreeMap::new();
    for item in &items {
        files.entry(&item.path).or_default().push(item);
    }
    let mut paths = Vec::new();
    for path in files.keys() {
        let Some(file) = url_path(path) else {
            return bad(jar, "Not a file of this pull request.");
        };
        paths.push(format!("/repos/{repo}/contents/{file}?ref={commit}"));
    }
    // They are in memory until they are committed (DWEB-38).
    let _held = state.whole.acquire().await;
    let mut additions = Vec::new();
    let mut size = 0;
    let mut files: Vec<_> = files.into_iter().zip(paths).collect();
    for some in files.chunks_mut(FILES_AT_ONCE) {
        let read = some.iter().map(|(_, at)| github::get(&state, token, at));
        let read = github::together(read).await;
        for (((path, items), _), found) in some.iter_mut().zip(read) {
            let found = match found {
                Ok(found) => found,
                Err(e) => return refused(&state, jar, e),
            };
            let packed: String = found["content"]
                .as_str()
                .unwrap_or_default()
                .split_whitespace()
                .collect();
            let content = STANDARD.decode(packed).ok();
            let content = content.and_then(|c| String::from_utf8(c).ok());
            let Some(made) = content.and_then(|c| all_suggested(c, items)) else {
                return bad(
                    jar,
                    "The suggestion's lines are not in the file, or two are of the same lines.",
                );
            };
            size += made.len();
            if size > github::RAW_LIMIT {
                return bad(jar, "These files are too large for one commit: send fewer.");
            }
            additions.push(json!({ "path": path, "contents": STANDARD.encode(made) }));
        }
    }
    let headline = match items.as_slice() {
        [one] => format!("Apply suggestion to {}", one.path),
        many => format!("Apply {} suggestions", many.len()),
    };
    let variables = json!({
        "repo": repo, "branch": branch, "headline": headline, "head": commit, "files": additions,
    });
    let done = github::mutate(&state, token, github::COMMIT, variables).await;
    let commit = |d: Value| json!({ "commit": d["createCommitOnBranch"]["commit"]["oid"] });
    answer(&state, jar, done.map(commit))
}

/// Whether GitHub's text `now` is what the page read, or that is not said.
fn still(was: &Option<String>, now: &Value) -> bool {
    let plain = |text: &str| text.replace("\r\n", "\n");
    let now = now.as_str().unwrap_or_default();
    was.as_deref().is_none_or(|was| plain(was) == plain(now))
}

/// Refuses a change of what someone else changed since the page read it.
fn edited_since(jar: CookieJar) -> Response {
    let said = "It was edited since this page was read. Refresh to see it.";
    (StatusCode::CONFLICT, jar, Json(json!({ "error": said }))).into_response()
}

#[derive(Deserialize)]
struct Edited {
    body: String,
    /// What it said when the edit was begun: nothing is changed unless it still does.
    was: Option<String>,
}

/// Editing a comment, a review comment, or a review's text (DWEB-27).
async fn edit(
    AxumState(state): AxumState<State>,
    Path(id): Path<String>,
    Writer(SignedIn { session, jar }): Writer,
    Json(Edited { body, was }): Json<Edited>,
) -> Response {
    let (mutation, field, kind) = match id.split('_').next() {
        Some("CC") => return past::edit_comment(&state, session, jar, &id, &body, &was).await,
        Some("IC") => (
            github::EDIT_ISSUE_COMMENT,
            "updateIssueComment",
            "issueComment",
        ),
        Some("PRRC") => (
            github::EDIT_REVIEW_COMMENT,
            "updatePullRequestReviewComment",
            "pullRequestReviewComment",
        ),
        Some("PRR") => (
            github::EDIT_REVIEW,
            "updatePullRequestReview",
            "pullRequestReview",
        ),
        _ => return refused(&state, jar, github::Error::NotFound),
    };
    if !id_ok(&id) {
        return refused(&state, jar, github::Error::NotFound);
    }
    if !text_ok(&body) {
        return bad(jar, "Write something first.");
    }
    if was.is_some() {
        let read = json!({ "id": id });
        match github::graphql(&state, &session.token, github::SAYS, read).await {
            // Of one that is gone GitHub says so to the edit.
            Ok(now) if now["node"].is_null() || still(&was, &now["node"]["body"]) => {}
            Ok(_) => return edited_since(jar),
            Err(e) => return refused(&state, jar, e),
        }
    }
    let variables = json!({ "id": id, "body": body });
    let done = github::mutate(&state, &session.token, mutation, variables).await;
    answer(&state, jar, done.map(|mut d| d[field][kind].take()))
}

/// Deleting a comment or a review comment (DWEB-27).
async fn delete(
    AxumState(state): AxumState<State>,
    Path(id): Path<String>,
    Writer(SignedIn { session, jar }): Writer,
) -> Response {
    let mutation = match id.split('_').next() {
        Some("CC") => {
            let done = past::delete_comment(&state, &session.token, &id).await;
            return answer(&state, jar, done);
        }
        Some("IC") => github::DELETE_ISSUE_COMMENT,
        Some("PRRC") => github::DELETE_REVIEW_COMMENT,
        _ => return refused(&state, jar, github::Error::NotFound),
    };
    if !id_ok(&id) {
        return refused(&state, jar, github::Error::NotFound);
    }
    let done = github::mutate(&state, &session.token, mutation, json!({ "id": id })).await;
    answer(&state, jar, done.map(|_| json!({ "deleted": true })))
}

/// Why a comment is folded, or nothing to unfold it.
#[derive(Deserialize)]
struct Hiding {
    why: Option<String>,
}

const WHY_HIDDEN: [&str; 6] = [
    "OUTDATED",
    "RESOLVED",
    "OFF_TOPIC",
    "DUPLICATE",
    "SPAM",
    "ABUSE",
];

/// Folding a comment for everyone, or unfolding it (DWEB-65).
async fn hide(
    AxumState(state): AxumState<State>,
    Path(id): Path<String>,
    Writer(SignedIn { session, jar }): Writer,
    Json(Hiding { why }): Json<Hiding>,
) -> Response {
    if !id_ok(&id) {
        return refused(&state, jar, github::Error::NotFound);
    }
    let token = &session.token;
    let done = match why {
        Some(why) if !WHY_HIDDEN.contains(&why.as_str()) => {
            return bad(jar, "Not a reason to hide a comment.");
        }
        Some(why) => {
            let variables = json!({ "id": id, "why": why });
            let done = github::mutate(&state, token, github::HIDE, variables).await;
            done.map(|mut d| d["minimizeComment"]["minimizedComment"].take())
        }
        None => {
            let done = github::mutate(&state, token, github::UNHIDE, json!({ "id": id })).await;
            done.map(|mut d| d["unminimizeComment"]["unminimizedComment"].take())
        }
    };
    answer(&state, jar, done)
}

/// The open milestones of the repository, to put an issue or a pull request in (DWEB-65).
async fn milestones(state: AxumState<State>, Path(named): Path<Named>, by: SignedIn) -> Response {
    let row = |m: &Value| json!({ "number": m["number"], "title": m["title"] });
    every(state, named, by, "milestones", row).await
}

#[derive(Deserialize)]
struct NewIssue {
    title: String,
    #[serde(default)]
    body: String,
    /// Those of the template it was started from, and those added.
    #[serde(default)]
    labels: Vec<String>,
    #[serde(default)]
    assignees: Vec<String>,
    /// The template it was started from by one who may not label it: GitHub drops the labels they
    /// send, and adds the template's itself.
    template: Option<String>,
}

/// What a repository has for writing issues: its templates, where else it sends people, whether one
/// may start from nothing, and what the reader may do there (DWEB-81).
async fn templates(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = repo.named();
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let variables = json!({ "owner": named.owner, "name": named.repo });
    let read = github::graphql(&state, &session.token, github::TEMPLATES, variables).await;
    let found = read.map(|mut read| {
        let mut read = read["repository"].take();
        let found = read["issueTemplates"].take();
        let row = |mut t: Value| {
            let labels = t["labels"]["nodes"].as_array().cloned().unwrap_or_default();
            t["labels"] = labels.into_iter().map(|mut l| l["name"].take()).collect();
            t
        };
        let all = found.as_array().cloned().unwrap_or_default();
        // The repository says where they lead, so only to a site.
        let mut links = read["contactLinks"].as_array().cloned().unwrap_or_default();
        links.retain(|link| {
            (link["url"].as_str())
                .is_some_and(|url| url.starts_with("https://") || url.starts_with("http://"))
        });
        json!({
            "templates": all.into_iter().map(row).collect::<Vec<_>>(),
            "blank": read["isBlankIssuesEnabled"] != false,
            "links": links,
            "viewerPermission": read["viewerPermission"],
        })
    });
    answer(&state, jar, found)
}

/// Opens an issue (DWEB-65).
async fn new_issue(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Writer(SignedIn { session, jar }): Writer,
    Json(new): Json<NewIssue>,
) -> Response {
    let named = repo.named();
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let NewIssue {
        title,
        body,
        labels,
        assignees,
        template,
    } = new;
    let title = title.trim();
    if !title_ok(title) {
        return bad(jar, "A title is one line.");
    }
    if body.chars().count() > LONGEST {
        return bad(jar, "The description is too long.");
    }
    if labels.len() > 20 || labels.iter().any(|l| l.is_empty() || l.len() > 200) {
        return bad(jar, "Not a label.");
    }
    if assignees.len() > 10 || !assignees.iter().all(|login| login_ok(login)) {
        return bad(jar, "Not a GitHub user.");
    }
    if let Some(template) = template {
        let opened = from_template(&state, &session.token, &named, title, &body, &template).await;
        return answer(&state, jar, opened);
    }
    let mut sent = json!({ "title": title, "body": body });
    if !labels.is_empty() {
        sent["labels"] = labels.into();
    }
    if !assignees.is_empty() {
        sent["assignees"] = assignees.into();
    }
    let path = format!("{}/issues", named.repo_path());
    let done = github::post(&state, &session.token, &path, sent).await;
    answer(&state, jar, done.map(|d| json!({ "number": d["number"] })))
}

/// Opens an issue from the template named `template`.
async fn from_template(
    state: &State,
    token: &str,
    named: &Named,
    title: &str,
    body: &str,
    template: &str,
) -> Result<Value, github::Error> {
    let of = json!({ "owner": named.owner, "name": named.repo });
    let read = github::graphql(state, token, github::REPOSITORY_ID, of).await?;
    let id = &read["repository"]["id"];
    let new = json!({ "id": id, "title": title, "body": body, "template": template });
    let done = github::mutate(state, token, github::ISSUE_FROM_TEMPLATE, new).await?;
    Ok(json!({ "number": done["createIssue"]["issue"]["number"] }))
}

/// Whether GitHub takes `title` for an issue or a pull request.
fn title_ok(title: &str) -> bool {
    !title.is_empty() && title.chars().count() <= 256 && !title.contains('\n')
}

/// Why an issue is closed.
const CLOSED_AS: [&str; 3] = ["completed", "not_planned", "duplicate"];

#[derive(Deserialize)]
struct Reaction {
    content: String,
    on: bool,
}

const REACTIONS: [&str; 8] = [
    "THUMBS_UP",
    "THUMBS_DOWN",
    "LAUGH",
    "HOORAY",
    "CONFUSED",
    "HEART",
    "ROCKET",
    "EYES",
];

/// Who reacted to a comment or a description, by reaction (DWEB-27).
async fn reactors(
    AxumState(state): AxumState<State>,
    Path(id): Path<String>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !id_ok(&id) {
        return refused(&state, jar, github::Error::NotFound);
    }
    let of = json!({ "id": id });
    let read = github::graphql(&state, &session.token, github::REACTORS, of).await;
    let groups = read.and_then(|mut data| match data["node"]["reactionGroups"].take() {
        Value::Null => Err(github::Error::NotFound),
        groups => Ok(groups),
    });
    answer(&state, jar, groups)
}

/// Reacting to a comment, or taking it back (DWEB-27).
async fn react(
    AxumState(state): AxumState<State>,
    Path(id): Path<String>,
    Writer(SignedIn { session, jar }): Writer,
    Json(reaction): Json<Reaction>,
) -> Response {
    if !id_ok(&id) {
        return refused(&state, jar, github::Error::NotFound);
    }
    if !REACTIONS.contains(&reaction.content.as_str()) {
        return bad(jar, "Not a reaction.");
    }
    let field = if reaction.on {
        "addReaction"
    } else {
        "removeReaction"
    };
    let variables = json!({ "id": id, "content": reaction.content });
    let done = github::mutate(
        &state,
        &session.token,
        &github::react(reaction.on),
        variables,
    )
    .await;
    answer(
        &state,
        jar,
        done.map(|mut d| d[field]["subject"]["reactionGroups"].take()),
    )
}

#[derive(Deserialize)]
struct Raw {
    path: String,
    #[serde(rename = "ref")]
    at: String,
}

/// What a file is served as: images as themselves, all else as text.
fn kind_of(path: &str) -> &'static str {
    let ext = path
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => SVG,
        _ => TEXT,
    }
}
const SVG: &str = "image/svg+xml";
const TEXT: &str = "text/plain; charset=utf-8";

/// A file of the pull request at a commit, for unchanged lines and images (DWEB-32, DWEB-34).
/// It is sandboxed, as an svg opened alone could run scripts.
async fn raw(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    Query(raw): Query<Raw>,
    headers: HeaderMap,
    signed_in: SignedIn,
) -> Response {
    if !commit_ok(&raw.at) {
        return refused(&state, signed_in.jar, github::Error::NotFound);
    }
    raw_of(state, named, raw, &headers, signed_in).await
}

/// The same of a repository, for a commit shown without a pull request (DWEB-57), or at a branch
/// or tag for the files browsed there (DWEB-58).
async fn repo_raw(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Query(raw): Query<Raw>,
    headers: HeaderMap,
    signed_in: SignedIn,
) -> Response {
    raw_of(state, repo.named(), raw, &headers, signed_in).await
}

async fn raw_of(
    state: State,
    named: Named,
    raw: Raw,
    headers: &HeaderMap,
    signed_in: SignedIn,
) -> Response {
    let (Raw { path, at }, SignedIn { session, jar }) = (raw, signed_in);
    // By itself an svg is a page at this site's address, with the text and links of who wrote it. A
    // browser that does not say what it is for gets it as it is, or no picture would show there.
    let kind = match (kind_of(&path), headers.get("sec-fetch-dest")) {
        (SVG, Some(shown)) if shown != "image" => TEXT,
        (kind, _) => kind,
    };
    let Some(file) = url_path(&path) else {
        return refused(&state, jar, github::Error::NotFound);
    };
    // What a commit has never changes; what a branch has does.
    let cache = match commit_ok(&at) {
        true => "private, max-age=86400",
        false => "private, no-cache",
    };
    let (Some(at), true) = (ref_path(&at), named.ok()) else {
        return refused(&state, jar, github::Error::NotFound);
    };
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let at = format!("{}/contents/{file}?ref={at}", named.repo_path());
    match github::get_raw(&state, &session.token, &at).await {
        Ok(file) => (
            jar,
            [
                (header::CONTENT_TYPE, kind),
                (
                    header::CONTENT_SECURITY_POLICY,
                    "sandbox; default-src 'none'; frame-ancestors 'none'",
                ),
                (header::CACHE_CONTROL, cache),
                (header::VARY, "sec-fetch-dest"),
            ],
            Body::new(file),
        )
            .into_response(),
        Err(e) => refused(&state, jar, e),
    }
}

/// The head commit and state of a pull request, to see whether it changed (DWEB-31).
async fn head(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let read = github::graphql(&state, &session.token, github::HEAD, named.variables()).await;
    let head = read.map(|mut d| {
        let mut pull = d["repository"]["pullRequest"].take();
        if let Some(last) = pull.pointer_mut(LAST_CHECKS) {
            github::tally(last);
        }
        pull
    });
    answer(&state, jar, head)
}

/// The labels of a pull request's repository (DWEB-30).
async fn labels(state: AxumState<State>, Path(named): Path<Named>, by: SignedIn) -> Response {
    every(state, named, by, "labels", label).await
}

/// The labels a repository's lists can be filtered by (DWEB-75).
async fn repo_labels(state: AxumState<State>, Path(repo): Path<Repo>, by: SignedIn) -> Response {
    every(state, repo.named(), by, "labels", label).await
}

fn label(of: &Value) -> Value {
    json!({ "name": of["name"], "color": of["color"] })
}

/// How many are read of what a repository has to choose from (labels, users, milestones,
/// workflows), in hundreds.
const CHOICES: u32 = 20;

/// All that is `listed` of a repository (its `labels`, say), each as `row` makes it.
async fn every(
    AxumState(state): AxumState<State>,
    named: Named,
    SignedIn { session, jar }: SignedIn,
    listed: &str,
    row: fn(&Value) -> Value,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let path = format!("{}/{listed}", named.repo_path());
    let rows = |page: Value| page.as_array().into_iter().flatten().map(row).collect();
    let read = github::get_all(&state, &session.token, &path, CHOICES, rows).await;
    answer(&state, jar, read)
}

/// The users who can be asked to review: those the repository's issues can be assigned to
/// (DWEB-30).
async fn people(state: AxumState<State>, Path(named): Path<Named>, by: SignedIn) -> Response {
    every(state, named, by, "assignees", |user| user["login"].clone()).await
}

#[derive(Deserialize)]
struct JobPath {
    owner: String,
    repo: String,
    number: u32,
    job: u64,
}

/// How many lines of a job's log are sent; the page shows those around its last error.
const LOG_LINES: usize = 1000;

/// The end of a job's log, without its timestamps (DWEB-29).
async fn log(
    AxumState(state): AxumState<State>,
    Path(JobPath {
        owner,
        repo,
        number,
        job,
    }): Path<JobPath>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = Named {
        owner,
        repo,
        number,
    };
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let path = format!("{}/actions/jobs/{job}/logs", named.repo_path());
    let read = github::get_tail(&state, &session.token, &path).await;
    answer(&state, jar, read.map(|text| json!(log_tail(&text))))
}

/// The last lines of a log.
#[derive(Debug, Default, PartialEq, Serialize)]
struct Log {
    /// As text to read: without timestamps, the terminal's color codes, and the runner's markers;
    /// an `##[error]` line starts with `error:`.
    lines: Vec<String>,
    /// Which of them are the titles of groups, as a step's command is.
    titles: Vec<usize>,
    /// The first the runner marks as an error, which a step that fails ends at.
    failed: Option<usize>,
}

fn log_tail(text: &str) -> Log {
    fn stamped(l: &str) -> Option<&str> {
        let (stamp, rest) = l.split_once(' ')?;
        (stamp.len() >= 20 && stamp.ends_with('Z') && stamp.as_bytes().get(4) == Some(&b'-'))
            .then_some(rest)
    }
    /// `line` without escape sequences: `ESC [ ... letter`.
    fn plain(line: &str) -> String {
        let mut out = String::with_capacity(line.len());
        let mut chars = line.chars();
        while let Some(c) = chars.next() {
            if c != '\u{1b}' {
                out.push(c);
            } else if chars.next() == Some('[') {
                for c in chars.by_ref() {
                    if c.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
        }
        out
    }
    let mut log = Log::default();
    for line in text.lines() {
        let line = line.trim_start_matches('\u{feff}');
        let line = plain(stamped(line).unwrap_or(line));
        let marked = line.strip_prefix("##[").and_then(|l| l.split_once(']'));
        let at = log.lines.len();
        let says = match marked {
            Some(("endgroup", _)) => continue,
            Some(("group", title)) => {
                log.titles.push(at);
                title.to_owned()
            }
            Some(("error", error)) => {
                log.failed.get_or_insert(at);
                format!("error: {error}")
            }
            Some((kind @ ("warning" | "notice" | "debug"), said)) => format!("{kind}: {said}"),
            _ => line.strip_prefix("[command]").unwrap_or(&line).to_owned(),
        };
        log.lines.push(says);
    }
    // The places are of the lines that are left.
    let cut = log.lines.len().saturating_sub(LOG_LINES);
    log.lines.drain(..cut);
    let left = |at: usize| at.checked_sub(cut);
    log.titles = log.titles.into_iter().filter_map(left).collect();
    log.failed = log.failed.and_then(left);
    log
}

/// What can be done to a pull request (DWEB-28, DWEB-29, DWEB-30).
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum Act {
    Merge {
        method: String,
        commit: String,
        /// The branch the page showed it to be opened into.
        into: Option<String>,
        /// The merge or squash commit's title and message, when not GitHub's own.
        title: Option<String>,
        message: Option<String>,
        /// Whether the branch is deleted once it is merged.
        #[serde(default)]
        tidy: bool,
    },
    Edit {
        /// Left out, it stays as it is, and so does the description.
        title: Option<String>,
        body: Option<String>,
        /// Whether it is an issue, not a pull request, that is edited.
        #[serde(default)]
        issue: bool,
        /// The branch a pull request is to be merged into, when that is changed.
        base: Option<String>,
        /// The description the change was made to: nothing is changed unless it is still that.
        was: Option<String>,
        /// The title it was made to, in the same way.
        title_was: Option<String>,
    },
    State {
        open: bool,
        #[serde(default)]
        issue: bool,
        /// Why an issue is closed, one of `CLOSED_AS`.
        reason: Option<String>,
    },
    /// Closes the issue `id` as a duplicate of another (DWEB-42).
    Duplicate {
        id: String,
        of: Named,
    },
    Assignee {
        login: String,
        on: bool,
    },
    AutoMerge {
        id: String,
        method: Option<String>,
    },
    Draft {
        id: String,
        draft: bool,
    },
    Reviewers {
        reviewers: Vec<String>,
        #[serde(default)]
        remove: bool,
    },
    Label {
        name: String,
        on: bool,
    },
    DeleteBranch,
    /// Makes a branch for an issue (DWEB-157).
    BeginBranch {
        name: String,
    },
    UpdateBranch {
        commit: String,
        /// The pull request's id, when its commits are put on the base's instead of merging it in.
        rebase: Option<String>,
    },
    Rerun {
        run: u64,
    },
    /// Dismisses a review, with why (DWEB-56).
    Dismiss {
        review: u64,
        message: String,
    },
    /// Drops the review the user began and did not submit (DWEB-100).
    DiscardReview {
        id: String,
    },
    /// Stops a workflow run that is under way (DWEB-55).
    CancelRun {
        run: u64,
    },
    /// Lets the workflows of a first-time contributor's pull request run.
    ApproveRun {
        run: u64,
    },
    /// Puts it in a milestone, or takes it out of the one it is in (DWEB-65).
    Milestone {
        number: Option<u64>,
    },
    /// Leaves commenting to those who can write, or opens it to all again.
    Lock {
        on: bool,
    },
    /// Whether GitHub tells the user of what happens on it.
    Subscribe {
        id: String,
        on: bool,
    },
    /// Opens a pull request taking back a merged one.
    Revert {
        id: String,
    },
    /// Makes the branch of a merged or closed pull request again, at its last commit.
    RestoreBranch {
        branch: String,
    },
    /// Puts it in the merge queue, or takes it out.
    Queue {
        id: String,
        on: bool,
        commit: String,
    },
}

const METHODS: [&str; 3] = ["MERGE", "SQUASH", "REBASE"];

/// What GitHub is sent to merge a pull request at `commit`, else what is wrong with it.
fn merging(
    method: &str,
    commit: &str,
    title: Option<String>,
    message: Option<String>,
) -> Result<Value, &'static str> {
    if !METHODS.contains(&method) || !commit_ok(commit) {
        return Err("Not a way to merge.");
    }
    let written = |text: Option<String>| {
        let text = text.as_deref().map(str::trim).filter(|t| !t.is_empty());
        text.map(str::to_owned)
    };
    let (title, message) = (written(title), written(message));
    let long = |text: &Option<String>, most: usize| {
        text.as_ref().is_some_and(|t| t.chars().count() > most)
    };
    let lines = title.as_ref().is_some_and(|t| t.contains('\n'));
    if long(&title, 256) || long(&message, LONGEST) || lines {
        return Err("Not a commit message.");
    }
    let mut sent = json!({ "merge_method": method.to_lowercase(), "sha": commit });
    // A rebase keeps each commit's own message.
    if method != "REBASE" {
        if let Some(title) = title {
            sent["commit_title"] = title.into();
        }
        if let Some(message) = message {
            sent["commit_message"] = message.into();
        }
    }
    Ok(sent)
}

/// A user who can be asked to review, or an app that reviews, whose login ends in `[bot]` here.
fn reviewer_ok(login: &str) -> bool {
    login_ok(login.strip_suffix("[bot]").unwrap_or(login))
}

/// The slug of a team written as `OWNER/SLUG`, or nothing: GitHub takes only the owner's.
fn team_of<'a>(owner: &str, name: &'a str) -> Option<&'a str> {
    let (org, slug) = name.split_once('/')?;
    let plain = |c: char| c.is_ascii_alphanumeric() || "-_.".contains(c);
    let ok = !slug.is_empty() && slug.len() <= 100 && slug.chars().all(plain);
    (ok && org.eq_ignore_ascii_case(owner)).then_some(slug)
}

fn login_ok(login: &str) -> bool {
    // An enterprise's users have its name after a `_`.
    let plain = |c: char| c.is_ascii_alphanumeric() || "-_".contains(c);
    !login.is_empty() && login.len() <= 39 && login.chars().all(plain)
}

async fn act(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    Writer(SignedIn { session, jar }): Writer,
    Json(act): Json<Act>,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let token = &session.token;
    let (repo, n) = (named.repo_path(), named.number);
    let mutate = |mutation: &'static str, variables: Value| {
        github::mutate(&state, token, mutation, variables)
    };
    let done = match act {
        Act::Merge {
            method,
            commit,
            into,
            title,
            message,
            tidy,
        } => {
            let sent = match merging(&method, &commit, title, message) {
                Ok(sent) => sent,
                Err(said) => return bad(jar, said),
            };
            branch::merge(&state, token, &named, into.as_deref(), sent, tidy).await
        }
        Act::AutoMerge { id, method } => {
            if !id_ok(&id) || method.as_deref().is_some_and(|m| !METHODS.contains(&m)) {
                return bad(jar, "Not a way to merge.");
            }
            let (done, field) = match method {
                Some(method) => (
                    mutate(github::AUTO_MERGE, json!({ "id": id, "method": method })).await,
                    "enablePullRequestAutoMerge",
                ),
                None => (
                    mutate(github::NO_AUTO_MERGE, json!({ "id": id })).await,
                    "disablePullRequestAutoMerge",
                ),
            };
            done.map(|mut d| d[field]["pullRequest"].take())
        }
        Act::Draft { id, draft } => {
            if !id_ok(&id) {
                return bad(jar, "Not a pull request.");
            }
            let (mutation, field) = match draft {
                true => (github::TO_DRAFT, "convertPullRequestToDraft"),
                false => (github::READY, "markPullRequestReadyForReview"),
            };
            let done = mutate(mutation, json!({ "id": id })).await;
            done.map(|mut d| d[field]["pullRequest"].take())
        }
        Act::Reviewers { reviewers, remove } => {
            let (teams, users): (Vec<_>, Vec<_>) =
                reviewers.iter().partition(|name| name.contains('/'));
            if reviewers.is_empty() || reviewers.len() > 15 || !users.iter().all(|r| reviewer_ok(r))
            {
                return bad(jar, "Not a GitHub user.");
            }
            let slugs = teams.iter().map(|name| team_of(&named.owner, name));
            let Some(slugs) = slugs.collect::<Option<Vec<_>>>() else {
                return bad(jar, "A team is of the repository's owner: owner/team.");
            };
            let path = format!("{repo}/pulls/{n}/requested_reviewers");
            // Taking a request back, GitHub asks for the users even when there are none.
            let mut sent = json!({ "reviewers": users });
            if !slugs.is_empty() {
                sent["team_reviewers"] = json!(slugs);
            }
            let done = match remove {
                true => github::delete_with(&state, token, &path, sent).await,
                false => github::post(&state, token, &path, sent).await,
            };
            done.map(|d| {
                let asked = d["requested_reviewers"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                json!(asked.iter().map(|u| u["login"].clone()).collect::<Vec<_>>())
            })
        }
        // One label at a time: sending the whole list would drop those not read (DWEB-30).
        Act::Label { name, on } => {
            if name.trim().is_empty() || name.chars().count() > 100 {
                return bad(jar, "Not a label.");
            }
            let path = format!("{repo}/issues/{n}/labels");
            let done = match on {
                true => github::post(&state, token, &path, json!({ "labels": [name] })).await,
                false => {
                    // As another path, all of the labels would go.
                    let Some(named) = segment(&name) else {
                        return bad(jar, "This label can only be taken off at GitHub.");
                    };
                    github::delete(&state, token, &format!("{path}/{named}")).await
                }
            };
            done.map(|_| json!({ "name": name, "on": on }))
        }
        Act::DeleteBranch => branch::leave(&state, token, &named).await,
        Act::BeginBranch { name } => {
            if ref_path(&name).is_none() {
                return bad(jar, "That can not be the name of a branch.");
            }
            branch::begin(&state, token, &named, &name).await
        }
        Act::Edit {
            title,
            body,
            issue,
            base,
            was,
            title_was,
        } => {
            let title = title.as_deref().map(str::trim);
            if title.is_some_and(|title| !title_ok(title)) {
                return bad(jar, "A title is one line.");
            }
            let long = |body: &String| body.chars().count() > LONGEST;
            if body.as_ref().is_some_and(long) {
                return bad(jar, "The description is too long.");
            }
            if (base.as_deref()).is_some_and(|base| issue || ref_path(base).is_none()) {
                return bad(jar, "That is not a branch.");
            }
            let mut sent = json!({});
            if let Some(body) = body {
                sent["body"] = body.into();
            }
            if let Some(title) = title {
                sent["title"] = title.into();
            }
            if let Some(base) = base {
                sent["base"] = base.into();
            }
            if was.is_some() || title_was.is_some() {
                match github::get(&state, token, &format!("{repo}/issues/{n}")).await {
                    Ok(now) if still(&was, &now["body"]) && still(&title_was, &now["title"]) => {}
                    Ok(_) => return edited_since(jar),
                    Err(e) => return refused(&state, jar, e),
                }
            }
            let kind = if issue { "issues" } else { "pulls" };
            let done = github::patch(&state, token, &format!("{repo}/{kind}/{n}"), sent).await;
            done.map(
                |d| json!({ "title": d["title"], "body": d["body"], "bodyHTML": d["body_html"] }),
            )
        }
        Act::State {
            open,
            issue,
            reason,
        } => {
            let mut sent = json!({ "state": if open { "open" } else { "closed" } });
            if let Some(reason) = reason {
                if !issue || open || !CLOSED_AS.contains(&reason.as_str()) {
                    return bad(jar, "Not a reason to close.");
                }
                sent["state_reason"] = reason.into();
            }
            let kind = if issue { "issues" } else { "pulls" };
            let done = github::patch(&state, token, &format!("{repo}/{kind}/{n}"), sent).await;
            done.map(|d| json!({ "state": d["state"], "stateReason": d["state_reason"] }))
        }
        Act::Duplicate { id, of } => {
            if !id_ok(&id) || !of.ok() {
                return bad(jar, "Not an issue.");
            }
            let found = github::graphql(&state, token, github::ISSUE_ID, of.variables()).await;
            let found = match found {
                Ok(found) => found,
                Err(e) => return refused(&state, jar, e),
            };
            let first = &found["repository"]["issue"]["id"];
            if first.is_null() {
                let said = format!("There is no issue {}/{}#{}.", of.owner, of.repo, of.number);
                return bad(jar, &said);
            }
            let done = mutate(github::DUPLICATE, json!({ "id": id, "of": first })).await;
            done.map(|mut d| d["closeIssue"]["issue"].take())
        }
        Act::Assignee { login, on } => {
            if !login_ok(&login) {
                return bad(jar, "Not a GitHub user.");
            }
            let path = format!("{repo}/issues/{n}/assignees");
            let sent = json!({ "assignees": [login] });
            let done = match on {
                true => github::post(&state, token, &path, sent).await,
                false => github::delete_with(&state, token, &path, sent).await,
            };
            // The users on it now: GitHub leaves off one who cannot be assigned.
            done.map(|d| {
                let all = d["assignees"].as_array().cloned().unwrap_or_default();
                json!(all.iter().map(|u| u["login"].clone()).collect::<Vec<_>>())
            })
        }
        // Brings the base into the branch, when it is still at the commit that was read.
        Act::UpdateBranch { commit, rebase } => {
            if !commit_ok(&commit) || rebase.as_deref().is_some_and(|id| !id_ok(id)) {
                return bad(jar, "Not a commit.");
            }
            if let Some(id) = rebase {
                let done = mutate(github::REBASE, json!({ "id": id, "head": commit })).await;
                return answer(&state, jar, done.map(|_| json!({ "updating": true })));
            }
            let path = format!("{repo}/pulls/{n}/update-branch");
            let sent = json!({ "expected_head_sha": commit });
            let done = github::put(&state, token, &path, sent).await;
            done.map(|_| json!({ "updating": true }))
        }
        Act::Rerun { run } => {
            let path = format!("{repo}/actions/runs/{run}/rerun-failed-jobs");
            let done = github::post(&state, token, &path, json!({})).await;
            done.map(|_| json!({ "rerun": true }))
        }
        Act::Dismiss { review, message } => {
            if message.trim().is_empty() {
                return bad(jar, "Say why the review is dismissed.");
            }
            let path = format!("{repo}/pulls/{n}/reviews/{review}/dismissals");
            let body = json!({ "message": message.trim(), "event": "DISMISS" });
            let done = github::put(&state, token, &path, body).await;
            done.map(|_| json!({ "dismissed": true }))
        }
        Act::DiscardReview { id } => {
            if !id_ok(&id) || !id.starts_with("PRR_") {
                return bad(jar, "Not a review.");
            }
            let done = mutate(github::DISCARD_REVIEW, json!({ "id": id })).await;
            done.map(|_| json!({ "discarded": true }))
        }
        Act::CancelRun { run } => {
            let path = format!("{repo}/actions/runs/{run}/cancel");
            let done = github::post(&state, token, &path, json!({})).await;
            done.map(|_| json!({ "cancelled": true }))
        }
        Act::ApproveRun { run } => {
            let path = format!("{repo}/actions/runs/{run}/approve");
            let done = github::post(&state, token, &path, json!({})).await;
            done.map(|_| json!({ "approved": true }))
        }
        Act::Milestone { number } => {
            let sent = json!({ "milestone": number });
            let done = github::patch(&state, token, &format!("{repo}/issues/{n}"), sent).await;
            done.map(|d| match &d["milestone"] {
                Value::Null => json!({ "milestone": null }),
                m => json!({ "milestone": { "number": m["number"], "title": m["title"] } }),
            })
        }
        Act::Lock { on } => {
            let path = format!("{repo}/issues/{n}/lock");
            let done = match on {
                true => github::put(&state, token, &path, json!({})).await,
                false => github::delete(&state, token, &path).await,
            };
            done.map(|_| json!({ "locked": on }))
        }
        Act::Subscribe { id, on } => {
            if !id_ok(&id) {
                return bad(jar, "Not a conversation.");
            }
            let to = if on { "SUBSCRIBED" } else { "UNSUBSCRIBED" };
            let done = mutate(github::SUBSCRIBE, json!({ "id": id, "state": to })).await;
            let done = done.map_err(|error| match error {
                // Not for want of an installation: GitHub lets no app's token do this.
                github::Error::NotInstalled if state.config.wider() => {
                    github::Error::Held(SUBSCRIBES.into())
                }
                github::Error::Failed(said) if said.contains(github::NOT_IN_SCOPE) => {
                    github::Error::Held(SUBSCRIBES.into())
                }
                error => error,
            });
            done.map(|mut d| d["updateSubscription"]["subscribable"].take())
        }
        Act::Revert { id } => {
            if !id_ok(&id) {
                return bad(jar, "Not a pull request.");
            }
            let done = mutate(github::REVERT, json!({ "id": id })).await;
            done.map(|mut d| d["revertPullRequest"]["revertPullRequest"].take())
        }
        Act::RestoreBranch { branch } => {
            // GitHub's own rules for a name are checked by it; this keeps to one ref.
            if ref_path(&branch).is_none() {
                return bad(jar, "Not a branch.");
            }
            // The last commit is asked for: more may have been pushed since the page was read.
            let pull = match github::get(&state, token, &format!("{repo}/pulls/{n}")).await {
                Ok(pull) => pull,
                Err(e) => return refused(&state, jar, e),
            };
            let last = &pull["head"]["sha"];
            let sent = json!({ "ref": format!("refs/heads/{branch}"), "sha": last });
            let done = github::post(&state, token, &format!("{repo}/git/refs"), sent).await;
            done.map(|d| json!({ "id": d["node_id"] }))
        }
        Act::Queue { id, on, commit } => {
            if !id_ok(&id) || !commit_ok(&commit) {
                return bad(jar, "Not a pull request.");
            }
            let done = match on {
                true => mutate(github::ENQUEUE, json!({ "id": id, "head": commit })).await,
                false => mutate(github::DEQUEUE, json!({ "id": id })).await,
            };
            done.map(|mut d| match on {
                true => {
                    json!({ "mergeQueueEntry": d["enqueuePullRequest"]["mergeQueueEntry"].take() })
                }
                false => json!({ "mergeQueueEntry": null }),
            })
        }
    };
    answer(&state, jar, done)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_checks_are_of_each_workflows_last_run() {
        let check = |name: &str, run: u32, event: &str, went: &str| {
            let of = json!({ "databaseId": run, "event": event, "workflow": { "id": "W1" } });
            json!({
                "__typename": "CheckRun", "name": name, "checkSuite": { "workflowRun": of },
                "status": if went.is_empty() { "IN_PROGRESS" } else { "COMPLETED" },
                "conclusion": if went.is_empty() { Value::Null } else { went.into() },
            })
        };
        let of = |total: usize, nodes: Vec<Value>| {
            let mut all =
                json!({ "state": "FAILURE", "contexts": { "totalCount": total, "nodes": nodes } });
            github::latest_checks(&mut all);
            let left = all["contexts"]["nodes"].as_array().unwrap().iter();
            let left = left.map(|c| c["checkSuite"]["workflowRun"]["databaseId"].as_u64());
            let left: Vec<_> = left.map(Option::unwrap_or_default).collect();
            let state = all["state"].as_str().unwrap().to_owned();
            (left, state, all["contexts"]["totalCount"].as_u64().unwrap())
        };
        let status =
            |state: &str| json!({ "__typename": "StatusContext", "context": "x", "state": state });
        let replaced = || check("test", 1, "push", "CANCELLED");

        let went = |last: Value| of(2, vec![last, replaced()]);
        for (how, state) in [
            ("SUCCESS", "SUCCESS"),
            ("SKIPPED", "SUCCESS"),
            ("", "PENDING"),
            ("TIMED_OUT", "FAILURE"),
        ] {
            let left = went(check("test", 2, "push", how));
            assert_eq!(left, (vec![2], state.to_owned(), 1), "{how}");
        }
        // The worst of those left is what they all come to, with what no workflow ran.
        for (other, state) in [
            ("SUCCESS", "SUCCESS"),
            ("PENDING", "PENDING"),
            ("ERROR", "FAILURE"),
        ] {
            let nodes = vec![
                replaced(),
                check("test", 2, "push", "SUCCESS"),
                status(other),
            ];
            assert_eq!(of(3, nodes), (vec![2, 0], state.to_owned(), 2), "{other}");
        }
        // One of another name or event is not replaced, and then the state is GitHub's.
        let apart = [
            replaced(),
            check("lint", 2, "push", "SUCCESS"),
            check("test", 2, "pull_request", "SUCCESS"),
        ];
        assert_eq!(
            of(3, apart.to_vec()),
            (vec![1, 2, 2], "FAILURE".to_owned(), 3)
        );
        // Nor is one of another workflow, whatever its name.
        let mut other = check("test", 2, "push", "SUCCESS");
        other["checkSuite"]["workflowRun"]["workflow"]["id"] = "W2".into();
        assert_eq!(went(other), (vec![2, 1], "FAILURE".to_owned(), 2));
        // So it is where some of the checks are not known.
        let some = vec![replaced(), check("test", 2, "push", "SUCCESS")];
        assert_eq!(of(120, some), (vec![2], "FAILURE".to_owned(), 119));
        // None, or none that are said.
        let mut none = json!({ "state": "PENDING" });
        github::latest_checks(&mut none);
        assert_eq!(none, json!({ "state": "PENDING" }));
    }

    #[test]
    fn a_tally_changes_with_any_check_and_says_whether_one_is_running() {
        let of = |state: &str, runs: &[(&str, u32)], statuses: &[(&str, u32)]| {
            let counts = |all: &[(&str, u32)]| -> Value {
                let count =
                    |(state, count): &(&str, u32)| json!({ "state": state, "count": count });
                all.iter().map(count).collect()
            };
            let mut all = json!({ "state": state, "contexts": {
                "checkRunCountsByState": counts(runs), "statusContextCountsByState": counts(statuses),
            } });
            github::tally(&mut all);
            assert_eq!(all["contexts"], json!({}), "not sent on");
            let tally = all["tally"].as_str().unwrap().to_owned();
            (tally, all["running"].as_bool().unwrap())
        };
        // One failed, and the others go on.
        let some = of(
            "FAILURE",
            &[("FAILURE", 1), ("QUEUED", 0), ("IN_PROGRESS", 2)],
            &[],
        );
        assert_eq!(some, ("FAILURE FAILURE:1 IN_PROGRESS:2".to_owned(), true));
        let more = of(
            "FAILURE",
            &[("FAILURE", 1), ("IN_PROGRESS", 1), ("SUCCESS", 1)],
            &[],
        );
        assert!(more.0 != some.0 && more.1);
        let done = of(
            "FAILURE",
            &[("FAILURE", 1), ("QUEUED", 0), ("SUCCESS", 2)],
            &[],
        );
        assert!(done.0 != more.0 && !done.1);
        assert!(of("FAILURE", &[("FAILURE", 1)], &[("PENDING", 1)]).1);
        // Where they are not counted, their state together is what is known.
        let mut plain = json!({ "state": "PENDING" });
        github::tally(&mut plain);
        assert_eq!(
            plain,
            json!({ "state": "PENDING", "tally": "PENDING", "running": true })
        );
        let mut none = Value::Null;
        github::tally(&mut none);
        assert_eq!(none, Value::Null);
    }

    #[test]
    fn branches_are_of_both_ends_and_the_default_one() {
        let named = |names: &[&str]| -> Value {
            names.iter().map(|name| json!({ "name": name })).collect()
        };
        let of = |total: u32, last: &[&str]| {
            let (found, more) = github::branches(&json!({
                "defaultBranchRef": { "name": "main" },
                "branches": { "totalCount": total, "nodes": named(&["a", "b"]) },
                "last": { "nodes": named(last) },
            }));
            let names = found.iter().map(|b| b["name"].as_str().unwrap().to_owned());
            (names.collect::<Vec<_>>().join(" "), more)
        };
        assert_eq!(of(4, &["b", "main", "z"]), ("main a b z".to_owned(), false));
        assert_eq!(of(9, &["y", "z"]), ("main a b y z".to_owned(), true));
        // One without a commit has none.
        assert_eq!(
            github::branches(&json!({ "defaultBranchRef": null })),
            (Vec::new(), false)
        );
    }

    #[test]
    fn a_limit_used_up_is_told_from_other_refusals() {
        let with = |pairs: &'static [(&'static str, &'static str)]| {
            move |name: &str| {
                let found = pairs.iter().find(|(n, _)| *n == name);
                found.map(|(_, value)| (*value).to_owned())
            }
        };
        let limited = github::limited;
        // A burst: GitHub says how long to wait.
        assert_eq!(
            limited(403, with(&[("retry-after", "30")]), 100),
            Some(Some(30))
        );
        // The hour's requests are spent: until the time it gives.
        let spent: &[(&str, &str)] =
            &[("x-ratelimit-remaining", "0"), ("x-ratelimit-reset", "700")];
        assert_eq!(limited(403, with(spent), 100), Some(Some(600)));
        assert_eq!(limited(403, with(spent), 900), Some(Some(0)));
        assert_eq!(
            limited(403, with(&[("x-ratelimit-remaining", "0")]), 100),
            Some(None)
        );
        assert_eq!(limited(429, with(&[]), 100), Some(None));
        // Refused for another reason, or not refused.
        assert_eq!(
            limited(403, with(&[("x-ratelimit-remaining", "12")]), 100),
            None
        );
        assert_eq!(limited(403, with(&[]), 100), None);
        assert_eq!(limited(200, with(&[("retry-after", "30")]), 100), None);
        assert_eq!(limited(500, with(&[("retry-after", "30")]), 100), None);

        assert_eq!(minutes(0), "a minute");
        assert_eq!(minutes(60), "a minute");
        assert_eq!(minutes(61), "2 minutes");
        assert_eq!(minutes(3600), "60 minutes");
    }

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
        let long = "x".repeat(NEXT_BYTES);
        assert_eq!(next(&format!("/issue/a/b/new#{long}")), "/issue/a/b/new");
        assert_eq!(next(&format!("/{long}?a")), "/");
        assert_eq!(own_path(None), "/");
    }

    #[test]
    fn logs_end_without_their_timestamps() {
        let text =
            "2026-12-20T01:02:03.4567890Z one\nplain two\n2026-12-20T01:02:04.0000000Z  three";
        assert_eq!(log_tail(text).lines, ["one", "plain two", " three"]);
        let long: String = (0..1020)
            .map(|n| match n {
                10 | 30 => format!("##[group]{n}\n"),
                40 => "##[error]no\n".to_owned(),
                n => format!("{n}\n"),
            })
            .collect();
        let log = log_tail(&long);
        assert_eq!(log.lines[0], "20");
        assert_eq!((log.titles, log.failed), (vec![10], Some(20)));
        let marked = "\u{feff}2026-12-20T01:02:03.4567890Z ##[group]Run tests\n\
                      2026-12-20T01:02:03.4567890Z \u{1b}[36;1mcargo test\u{1b}[0m\n\
                      ##[endgroup]\n\
                      ##[warning]old\n\
                      2026-12-20T01:02:04.0000000Z ##[error]Process completed with exit code 1.\n\
                      ##[error]and more\n\
                      [command]git status\n\
                      ##[other]a \u{1b}";
        let log = log_tail(marked);
        assert_eq!(
            log.lines,
            [
                "Run tests",
                "cargo test",
                "warning: old",
                "error: Process completed with exit code 1.",
                "error: and more",
                "git status",
                "##[other]a "
            ]
        );
        assert_eq!((log.titles, log.failed), (vec![0], Some(3)));
        assert_eq!(log_tail("short Z\n").lines, ["short Z"]);
        assert_eq!(log_tail(""), Log::default());
    }

    #[test]
    fn a_thread_s_hunk_is_cut_to_its_last_lines() {
        let mut pull = json!({ "reviewThreads": { "nodes": [
            { "hunk": { "nodes": [{ "diffHunk": "@@ -1,6 +1,6 @@\n a\n b\n c\n-d\n+D" }] } },
            { "hunk": { "nodes": [{ "diffHunk": "@@ -1 +1 @@\n+x" }] } },
            { "hunk": { "nodes": [] } },
        ] } });
        short_hunks(&mut pull);
        let hunk =
            |n: usize| pull["reviewThreads"]["nodes"][n]["hunk"]["nodes"][0]["diffHunk"].clone();
        assert_eq!(hunk(0), " b\n c\n-d\n+D");
        assert_eq!(hunk(1), "@@ -1 +1 @@\n+x");
        assert!(hunk(2).is_null());
        short_hunks(&mut json!({ "title": "no threads" }));
    }

    #[test]
    fn a_thread_on_a_whole_file_has_no_line() {
        let on = |what: &str| json!({ "subjectType": what, "line": 1, "startLine": null });
        let mut pull = json!({ "reviewThreads": { "nodes": [on("FILE"), on("LINE")] } });
        off_lines(&mut pull);
        let line = |n: usize| pull["reviewThreads"]["nodes"][n]["line"].clone();
        assert_eq!((line(0), line(1)), (Value::Null, json!(1)));
        off_lines(&mut json!({ "title": "no threads" }));
    }

    #[test]
    fn label_names_are_one_segment_of_a_path() {
        for (name, part) in [
            ("good first issue", Some("good%20first%20issue")),
            ("a/b?c#d", Some("a%2Fb%3Fc%23d")),
            ("v1.2", Some("v1.2")),
            ("...", Some("...")),
            (".", None),
            ("..", None),
            ("", None),
        ] {
            assert_eq!(segment(name).as_deref(), part, "{name}");
        }
    }

    #[test]
    fn refs_are_encoded_and_ones_git_would_not_have_refused() {
        assert_eq!(ref_path("feat/x"), Some("feat/x".into()));
        assert_eq!(
            ref_path("@scope/pkg@1.0.0+b#2"),
            Some("%40scope/pkg%401.0.0%2Bb%232".into())
        );
        for no in [
            "", "a..b", "/a", "a/", "a b", "a?b", "a:b", "a@{1}", "a/../b",
        ] {
            assert_eq!(ref_path(no), None, "{no:?}");
        }
        assert_eq!(end_path("ann_corp:fix/x"), Some("ann_corp:fix/x".into()));
        assert_eq!(end_path("a/b:c"), None);
        assert_eq!(end_path("a:b:c"), None);
    }

    #[test]
    fn suggestions_take_the_place_of_their_lines() {
        let at = |c: &str, s, e, t: &str| suggested(c, s, e, t);
        assert_eq!(at("a\nb\nc\n", 2, 2, "B"), Some("a\nB\nc\n".into()));
        assert_eq!(
            at("a\nb\nc\n", 1, 2, "x\ny\nz"),
            Some("x\ny\nz\nc\n".into())
        );
        assert_eq!(
            at("a\r\nb\r\n", 2, 2, "B\nC"),
            Some("a\r\nB\r\nC\r\n".into())
        );
        assert_eq!(
            at("a\nb", 2, 2, "B"),
            Some("a\nB".into()),
            "no newline at the end"
        );
        assert_eq!(
            at("a\nb\n", 1, 1, ""),
            Some("b\n".into()),
            "lines taken out"
        );
        assert_eq!(at("a\n", 2, 2, "x"), None);
        assert_eq!(at("a\n", 0, 1, "x"), None);
        assert_eq!(url_path("src/a b.rs"), Some("src/a%20b.rs".into()));
        assert_eq!(url_path("../x"), None);
        assert_eq!(url_path("a//b"), None);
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
