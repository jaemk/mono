//! What is asked of GitHub, as the signed in user (DWEB-8).

use common::trace::upstream;
use reqwest::Response;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    borrow::Cow,
    future::{poll_fn, Future},
    task::Poll,
    time::Duration,
};

use crate::{
    session::{now, Session},
    Resources,
};

/// How long GitHub may take to answer, and to go on with an answer.
pub const WAIT: Duration = Duration::from_secs(30);

#[derive(Debug)]
pub enum Error {
    /// GitHub no longer takes the token.
    SignedOut,
    NotFound,
    /// More than the site reads into memory.
    TooLarge,
    /// The GitHub App is not installed where it was asked to act, or lacks the permission.
    NotInstalled,
    /// The same, with what is said of the permission it lacks.
    NoPermission(&'static str),
    /// GitHub's limit is used up, with the seconds until it takes requests again when it says.
    RateLimited(Option<u64>),
    /// GitHub gave up on the answer (a 502 or a 504), and what it said: it may have it when asked for less.
    GaveUp(String),
    /// What was asked for was sent and no answer came, or only a part of one.
    Lost,
    /// The same of a write, or GitHub gave up on it: it may have been done. With what to say.
    Unsure(String),
    /// What the site itself does not do as things stand, and why.
    Held(String),
    /// GitHub could not be reached or refused, and what it said.
    Failed(String),
}

impl From<reqwest::Error> for Error {
    fn from(e: reqwest::Error) -> Self {
        // Without the URL, whose query can hold what should not be logged.
        let e = e.without_url();
        if e.is_connect() || e.is_builder() {
            return Error::Failed(format!("GitHub could not be reached: {e}"));
        }
        tracing::warn!("detente: no answer from GitHub: {e}");
        Error::Lost
    }
}

/// What the page says of an answer that did not come.
pub const NO_ANSWER: &str = "GitHub did not answer.";

/// How a write went: one without an answer may have been done (DWEB-16).
fn wrote<T>(done: Result<T, Error>) -> Result<T, Error> {
    let look = "This may have gone through: look before you try again.";
    done.map_err(|error| match error {
        Error::Lost => Error::Unsure(format!("{NO_ANSWER} {look}")),
        Error::GaveUp(said) => Error::Unsure(format!("{said}. {look}")),
        error => error,
    })
}

/// What GitHub says when the app is not installed where it is asked about (DWEB-22).
const NOT_INSTALLED: &str = "Resource not accessible by integration";
/// What it says when the scopes of an OAuth app's token do not allow what was asked.
pub const NOT_IN_SCOPE: &str = "has not been granted the required scopes";
/// What it says of a comment on a line or a file while the user has a review not submitted
/// (DWEB-100).
const BEGUN_ALREADY: &str = "can only have one pending review";

fn refused(said: &str, how: &str) -> Error {
    if said.contains(NOT_INSTALLED) {
        return Error::NotInstalled;
    }
    if said.contains(BEGUN_ALREADY) {
        return Error::Failed(
            "You began a review on GitHub and did not submit it. Add this to your review, or \
             send your review first."
                .into(),
        );
    }
    // What GraphQL says of either limit, in a 200.
    match said.to_ascii_lowercase().contains("rate limit") {
        true => Error::RateLimited(None),
        false => Error::Failed(format!("{how}: {said}")),
    }
}

/// Whether a response with `status` and these headers says a limit is used up, with the
/// seconds until it is not when they say: `Retry-After` (the limit on bursts), else the time
/// the account's hourly limit starts again.
pub fn limited(
    status: u16,
    header: impl Fn(&str) -> Option<String>,
    now: u64,
) -> Option<Option<u64>> {
    if status != 403 && status != 429 {
        return None;
    }
    let number = |name: &str| header(name).and_then(|value| value.trim().parse::<u64>().ok());
    if let Some(wait) = number("retry-after") {
        return Some(Some(wait));
    }
    match number("x-ratelimit-remaining") {
        Some(0) => Some(number("x-ratelimit-reset").map(|at| at.saturating_sub(now))),
        _ => (status == 429).then_some(None),
    }
}

/// The repository permissions the site uses, each with whether it writes, its name on GitHub,
/// and what it is for: those `bin/detente-setup.sh` says to register the app with (DWEB-66).
const PERMISSIONS: &[(&str, bool, &str, &str)] = &[
    (
        "pull_requests",
        true,
        "Pull requests",
        "reviewing and merging",
    ),
    (
        "contents",
        true,
        "Contents",
        "reading code, committing edits and suggestions",
    ),
    ("issues", true, "Issues", "comments, labels, and assignees"),
    (
        "actions",
        true,
        "Actions",
        "runs, their logs, and starting them again",
    ),
    ("deployments", true, "Deployments", "approving releases"),
    ("checks", false, "Checks", "showing checks"),
    ("statuses", false, "Commit statuses", "showing checks"),
];

/// The installations of the app the user can use.
#[derive(Default)]
pub struct Installed {
    pub count: u64,
    /// Those not given every permission the site uses, as the page shows them: `account`,
    /// `url` where that is changed, and `permissions` with the `name` and use (`what`) of each.
    pub missing: Vec<Value>,
}

pub async fn installations(state: &Resources, token: &str) -> Result<Installed, Error> {
    let found = get(state, token, "/user/installations?per_page=100").await?;
    let all = found["installations"].as_array();
    let missing = (all.into_iter().flatten())
        .filter_map(|installation| missing(installation, &state.config.github_url));
    Ok(Installed {
        count: found["total_count"].as_u64().unwrap_or(0),
        missing: missing.collect(),
    })
}

/// What `installation` was not given. An app that starts asking for a permission has it only
/// where someone accepted that.
fn missing(installation: &Value, github: &str) -> Option<Value> {
    let given = installation["permissions"].as_object()?;
    let lacks = |(key, writes, ..): &&(&str, bool, &str, &str)| {
        let level = given.get(*key).and_then(Value::as_str);
        !matches!(
            (level, writes),
            (Some("write" | "admin"), _) | (Some("read"), false)
        )
    };
    let permissions: Vec<Value> = (PERMISSIONS.iter().filter(lacks))
        .map(|(_, _, name, what)| json!({ "name": name, "what": what }))
        .collect();
    let url = installation["html_url"].as_str()?;
    let there = !permissions.is_empty() && url.starts_with(&format!("{github}/"));
    there.then(|| {
        json!({ "account": installation["account"]["login"], "url": url, "permissions": permissions })
    })
}

/// The tokens GitHub gives for a code or a refresh token.
#[derive(Deserialize)]
pub struct Grant {
    access_token: String,
    expires_in: Option<i64>,
    refresh_token: Option<String>,
}

impl Grant {
    pub fn token(&self) -> &str {
        &self.access_token
    }

    pub fn session(self, login: String, since: i64) -> Session {
        Session {
            login,
            token: self.access_token,
            expires: self.expires_in.map(|secs| now() + secs),
            refresh: self.refresh_token,
            since,
            first: Some(since),
            wide: false,
        }
    }
}

async fn grant(state: &Resources, wide: bool, with: &[(&str, &str)]) -> Result<Grant, Error> {
    let (id, secret) = state.config.client(wide);
    let mut form = vec![("client_id", id), ("client_secret", secret)];
    form.extend_from_slice(with);
    let url = format!("{}/login/oauth/access_token", state.config.github_url);
    let sent = state.http.post(url).header("accept", "application/json");
    let answer = upstream("GitHub", sent.form(&form).send()).await?;
    let answer: Value = answer.json().await?;
    // A refused code or token is answered 200 with an error.
    if let Some(error) = answer["error"].as_str() {
        return Err(match error {
            "bad_refresh_token" | "bad_verification_code" => Error::SignedOut,
            _ => Error::Failed(format!("GitHub refused the sign in: {error}")),
        });
    }
    serde_json::from_value(answer)
        .map_err(|_| Error::Failed("GitHub's answer to the sign in was not understood".into()))
}

pub async fn exchange(
    state: &Resources,
    wide: bool,
    code: &str,
    verifier: &str,
) -> Result<Grant, Error> {
    let redirect = format!("{}/callback", state.config.origin);
    grant(
        state,
        wide,
        &[
            ("code", code),
            ("code_verifier", verifier),
            ("redirect_uri", &redirect),
        ],
    )
    .await
}

pub async fn refresh(state: &Resources, token: &str) -> Result<Grant, Error> {
    // Only the GitHub App's tokens expire.
    grant(
        state,
        false,
        &[("grant_type", "refresh_token"), ("refresh_token", token)],
    )
    .await
}

/// Ends `token` at GitHub, as the app it was given to (the OAuth app for a `wide` one).
pub async fn revoke(state: &Resources, wide: bool, token: &str) -> Result<(), Error> {
    let config = &state.config;
    let (id, secret) = config.client(wide);
    let url = format!("{}/applications/{id}/token", config.api_url);
    let sent = (state.http.delete(url)).basic_auth(id, Some(secret));
    let answer = sent.json(&json!({ "access_token": token })).send().await?;
    match answer.status().is_success() {
        true => Ok(()),
        false => Err(Error::Failed(format!("GitHub said {}", answer.status()))),
    }
}

/// Asks for comments' HTML, rendered from their Markdown.
const HTML: &str = "application/vnd.github.html+json";
/// Asks for their HTML and for what was written: [`HTML`] leaves that out.
const FULL: &str = "application/vnd.github.full+json";
const JSON: &str = "application/vnd.github+json";
const MATCHED: &str = "application/vnd.github.text-match+json";

/// Sends `sent`. GitHub answers for a repository that was renamed or moved with where it is by
/// its id, at the same API: that is asked instead, in the same way (reqwest would make a POST
/// a GET). Any other redirect is the caller's.
async fn reach(state: &Resources, sent: reqwest::RequestBuilder) -> Result<Response, Error> {
    let request = sent.build()?;
    let again = request.try_clone();
    let answer = upstream("GitHub", state.http.execute(request)).await?;
    if !matches!(answer.status().as_u16(), 301 | 302 | 307 | 308) {
        return Ok(answer);
    }
    let to = (answer.headers().get("location")).and_then(|to| to.to_str().ok());
    let by_id = format!("{}/repositories/", state.config.api_url);
    let to = to.filter(|to| to.starts_with(&by_id));
    match (to.and_then(|to| to.parse().ok()), again) {
        (Some(to), Some(mut again)) => {
            *again.url_mut() = to;
            Ok(upstream("GitHub", state.http.execute(again)).await?)
        }
        _ => Ok(answer),
    }
}

/// What was wrong, as `body` of GitHub's REST API says: the first of its `errors`, which are texts
/// or say a `message` or a `field` and a `code`, else that it was refused. None when it does not say.
fn reason(body: &Value) -> Option<String> {
    let errors = &body["errors"];
    let first = errors.get(0).unwrap_or(errors);
    if let Some(text) = first.as_str().or(first["message"].as_str()) {
        return Some(text.to_owned());
    }
    let code = first["code"].as_str().map(|code| code.replace('_', " "));
    match (first["field"].as_str(), code) {
        (Some(field), Some(code)) => Some(format!("{field} {code}")),
        _ => body["message"].as_str().map(str::to_owned),
    }
}

/// What `answer`, which is not of a success, says went wrong.
async fn refusal(answer: Response) -> Error {
    let status = answer.status();
    let header = |name: &str| {
        let value = answer.headers().get(name)?.to_str().ok()?;
        Some(value.to_owned())
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let wait = limited(status.as_u16(), header, now);
    match (status.as_u16(), wait) {
        (401, _) => Error::SignedOut,
        (404 | 410, _) => Error::NotFound,
        // It has a diff, of more lines or files than it writes out.
        (406, _) => Error::TooLarge,
        (_, Some(wait)) => Error::RateLimited(wait),
        _ => {
            let body = body_of(answer).await.unwrap_or_default();
            let how = format!("GitHub said {status}");
            let error = match reason(&body) {
                // It says so of a name that is no commit, branch, or tag, with a 422.
                Some(said) if said.starts_with("No commit found for SHA") => Error::NotFound,
                Some(said) => refused(&said, &how),
                None => Error::Failed(how),
            };
            match error {
                Error::Failed(said) if matches!(status.as_u16(), 502 | 504) => Error::GaveUp(said),
                error => error,
            }
        }
    }
}

/// GitHub's answer to `sent`, when it is of a success.
async fn answered(
    state: &Resources,
    sent: reqwest::RequestBuilder,
    token: &str,
    accept: &str,
) -> Result<Response, Error> {
    let sent = sent
        .bearer_auth(token)
        .header("accept", accept)
        // An old comment's id says what it is of too, as a new one's does.
        .header("x-github-next-global-id", "1")
        .header("x-github-api-version", "2022-11-28");
    let answer = reach(state, sent).await?;
    match answer.status().is_success() {
        true => Ok(answer),
        false => Err(refusal(answer).await),
    }
}

async fn read(
    state: &Resources,
    sent: reqwest::RequestBuilder,
    token: &str,
    accept: &str,
) -> Result<Value, Error> {
    body_of(answered(state, sent, token, accept).await?).await
}

/// Asks for one of the calls that came with a later version of the API, or say more in it: those
/// of stacked pull requests (DWEB-69), and the one that starts a workflow (DWEB-152). A 409 that
/// names the merge already under way is an answer, not a refusal.
pub async fn stacked(
    state: &Resources,
    token: &str,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
) -> Result<Value, Error> {
    let reads = method == reqwest::Method::GET;
    let mut sent = (state.http)
        .request(method, format!("{}{path}", state.config.api_url))
        .bearer_auth(token)
        .header("accept", JSON)
        .header("x-github-api-version", "2026-03-10");
    if let Some(body) = body {
        sent = sent.json(&body);
    }
    let done = async {
        let answer = reach(state, sent).await?;
        match answer.status().as_u16() {
            200..=299 => body_of(answer).await,
            409 => {
                let body = body_of(answer).await.unwrap_or_default();
                match body["details"]["uuid"].is_string() {
                    true => Ok(body),
                    false => {
                        let said = body["message"].as_str().unwrap_or("it is being changed");
                        Err(refused(said, "GitHub said 409 Conflict"))
                    }
                }
            }
            _ => Err(refusal(answer).await),
        }
    };
    match reads {
        true => done.await,
        false => wrote(done.await),
    }
}

/// The most of an answer in JSON that is read (DWEB-38).
pub const JSON_LIMIT: usize = 16 * 1024 * 1024;

async fn body_of(answer: Response) -> Result<Value, Error> {
    let body = all_of(answer, JSON_LIMIT).await?;
    // Some are answered with nothing (a branch deleted, a run started again); one cut short
    // must not pass for that.
    match body.is_empty() {
        true => Ok(Value::Null),
        false => understood(&body),
    }
}

/// `answer`'s bytes, when they are no more than `most`.
async fn all_of(mut answer: Response, most: usize) -> Result<Vec<u8>, Error> {
    let length = answer.content_length().unwrap_or(0);
    if length > most as u64 {
        return Err(Error::TooLarge);
    }
    let mut bytes = Vec::with_capacity(length as usize);
    // The length may be unsaid.
    while let Some(chunk) = answer.chunk().await? {
        if bytes.len() + chunk.len() > most {
            return Err(Error::TooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

/// What an answer in JSON says.
pub fn understood<'a, T: Deserialize<'a>>(body: &'a [u8]) -> Result<T, Error> {
    serde_json::from_slice(body)
        .map_err(|_| Error::Failed("GitHub's answer was not understood".into()))
}

pub async fn get(state: &Resources, token: &str, path: &str) -> Result<Value, Error> {
    let url = format!("{}{path}", state.config.api_url);
    read(state, state.http.get(url), token, JSON).await
}

/// What each of `asked` comes to, in their order, waiting for all of them at once.
pub async fn together<F: Future>(asked: impl IntoIterator<Item = F>) -> Vec<F::Output> {
    let asked = asked.into_iter().map(|one| (Box::pin(one), None));
    let mut asked: Vec<_> = asked.collect();
    poll_fn(|cx| {
        for (one, done) in asked.iter_mut().filter(|(_, done)| done.is_none()) {
            if let Poll::Ready(output) = one.as_mut().poll(cx) {
                *done = Some(output);
            }
        }
        match asked.iter().all(|(_, done)| done.is_some()) {
            true => Poll::Ready(()),
            false => Poll::Pending,
        }
    })
    .await;
    asked.into_iter().filter_map(|(_, done)| done).collect()
}

/// The number of a list's last page, as the `Link` header of its first says when there are more.
fn last_page(link: &str) -> Option<u32> {
    let last = link.split(',').find(|to| to.contains("rel=\"last\""))?;
    let page = last
        .split(['?', '&', '>'])
        .find_map(|part| part.strip_prefix("page="))?;
    page.parse().ok()
}

/// The `rows` of each page of the list at `path`, of `most` hundreds: the first page says how many
/// there are, and the others are asked for at once.
pub async fn get_all<F: Fn(Value) -> Vec<Value>>(
    state: &Resources,
    token: &str,
    path: &str,
    most: u32,
    rows: F,
) -> Result<Vec<Value>, Error> {
    let rows = &rows;
    let page = |number: u32| async move {
        let url = format!("{}{path}?per_page=100&page={number}", state.config.api_url);
        let answer = answered(state, state.http.get(url), token, JSON).await?;
        let link = answer
            .headers()
            .get("link")
            .and_then(|link| link.to_str().ok());
        let last = link.and_then(last_page).unwrap_or(number);
        Ok::<_, Error>((rows(body_of(answer).await?), last))
    };
    let (mut all, last) = page(1).await?;
    for next in together((2..=last.min(most)).map(page)).await {
        all.extend(next?.0);
    }
    Ok(all)
}

/// As [`get`], with what people wrote as the HTML GitHub makes of it (`body_html`).
pub async fn get_drawn(state: &Resources, token: &str, path: &str) -> Result<Value, Error> {
    let url = format!("{}{path}", state.config.api_url);
    read(state, state.http.get(url), token, HTML).await
}

/// As [`get`] for a search, with the pieces of text that match (`text_matches`).
pub async fn get_matched(state: &Resources, token: &str, path: &str) -> Result<Value, Error> {
    let url = format!("{}{path}", state.config.api_url);
    read(state, state.http.get(url), token, MATCHED).await
}

pub async fn post(state: &Resources, token: &str, path: &str, body: Value) -> Result<Value, Error> {
    let url = format!("{}{path}", state.config.api_url);
    wrote(read(state, state.http.post(url).json(&body), token, FULL).await)
}

/// `text` (GitHub's Markdown) as the HTML GitHub makes of it in repository `context`
/// (`OWNER/NAME`), where `#12` and `@name` are links (DWEB-54).
pub async fn markdown(
    state: &Resources,
    token: &str,
    text: &str,
    context: &str,
) -> Result<String, Error> {
    let url = format!("{}/markdown", state.config.api_url);
    let body = json!({ "text": text, "mode": "gfm", "context": context });
    let sent = state.http.post(url).bearer_auth(token).json(&body);
    let answer = sent.header("accept", JSON).send().await?;
    match answer.status().is_success() {
        true => Ok(answer.text().await?),
        false => Err(refusal(answer).await),
    }
}

/// The most of a file that is read (DWEB-38).
pub const RAW_LIMIT: usize = 10 * 1024 * 1024;
/// How much of the end of a job's log is read.
pub const LOG_TAIL: usize = 256 * 1024;

/// The end of a text GitHub gives, such as a job's log: its last `LOG_TAIL` bytes. Its
/// redirect to where the text is kept is followed without the token, asking for the end
/// alone; when all of it is sent anyway, only the end is kept.
pub async fn get_tail(state: &Resources, token: &str, path: &str) -> Result<String, Error> {
    let url = format!("{}{path}", state.config.api_url);
    let sent = state
        .http
        .get(url)
        .bearer_auth(token)
        .header("accept", JSON);
    let mut answer = reach(state, sent).await?;
    if answer.status().is_redirection() {
        let to = answer
            .headers()
            .get("location")
            .and_then(|l| l.to_str().ok());
        let to = match to {
            Some(to) if to.starts_with("https://") => to.to_owned(),
            Some(to) if to.starts_with('/') => format!("{}{to}", state.config.api_url),
            _ => return Err(Error::NotFound),
        };
        let end = format!("bytes=-{LOG_TAIL}");
        answer = state.http.get(to).header("range", end).send().await?;
    }
    match answer.status().as_u16() {
        200..=299 => {
            let mut tail: Vec<u8> = Vec::new();
            while let Some(chunk) = answer.chunk().await? {
                tail.extend_from_slice(&chunk);
                if tail.len() > 2 * LOG_TAIL {
                    tail.drain(..tail.len() - LOG_TAIL);
                }
            }
            let from = tail.len().saturating_sub(LOG_TAIL);
            Ok(String::from_utf8_lossy(&tail[from..]).into_owned())
        }
        _ => Err(refusal(answer).await),
    }
}

/// The most of a repository's tree that is read. GitHub gives up to 100,000 entries.
pub const TREE_LIMIT: usize = 24 * 1024 * 1024;
/// How long a file may take to pass through to a slow phone.
const PASSING: Duration = Duration::from_secs(600);

/// A file as GitHub keeps it, when it is no more than `RAW_LIMIT`: passed on as it arrives.
pub async fn get_raw(state: &Resources, token: &str, path: &str) -> Result<reqwest::Body, Error> {
    let answer = get_as(state, token, path, "application/vnd.github.raw", PASSING).await?;
    match answer.content_length() {
        // No more than that arrives.
        Some(length) if length <= RAW_LIMIT as u64 => Ok(answer.into()),
        _ => {
            let _held = state.whole.acquire().await;
            Ok(all_of(answer, RAW_LIMIT).await?.into())
        }
    }
}

/// A text that may be megabytes, and the leave to have it in memory (`Resources::whole`), which is to be
/// kept until the answer is made of it (DWEB-38).
pub type Held<'a> = (String, Option<tokio::sync::SemaphorePermit<'a>>);

/// The text at `path` as `accept`, when it is no more than `RAW_LIMIT`.
async fn get_held<'a>(
    state: &'a Resources,
    token: &str,
    path: &str,
    accept: &str,
) -> Result<Held<'a>, Error> {
    let answer = get_as(state, token, path, accept, WAIT).await?;
    let leave = state.whole.acquire().await.ok();
    let text = String::from_utf8(all_of(answer, RAW_LIMIT).await?);
    let text = text.unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
    Ok((text, leave))
}

/// The HTML GitHub makes of a file written in Markdown or another markup, which it has cleaned.
pub async fn get_html<'a>(
    state: &'a Resources,
    token: &str,
    path: &str,
) -> Result<Held<'a>, Error> {
    get_held(state, token, path, "application/vnd.github.html").await
}

/// The changes of the pull request at `path` as git writes them.
pub async fn get_diff<'a>(
    state: &'a Resources,
    token: &str,
    path: &str,
) -> Result<Held<'a>, Error> {
    get_held(state, token, path, "application/vnd.github.diff").await
}

/// The tree at `path` as GitHub writes it, when it is no more than `TREE_LIMIT`.
pub async fn get_tree(state: &Resources, token: &str, path: &str) -> Result<Vec<u8>, Error> {
    all_of(get_as(state, token, path, JSON, WAIT).await?, TREE_LIMIT).await
}

async fn get_as(
    state: &Resources,
    token: &str,
    path: &str,
    accept: &str,
    within: Duration,
) -> Result<Response, Error> {
    let url = format!("{}{path}", state.config.api_url);
    answered(state, state.http.get(url).timeout(within), token, accept).await
}

pub async fn delete(state: &Resources, token: &str, path: &str) -> Result<Value, Error> {
    let url = format!("{}{path}", state.config.api_url);
    wrote(read(state, state.http.delete(url), token, JSON).await)
}

pub async fn delete_with(
    state: &Resources,
    token: &str,
    path: &str,
    body: Value,
) -> Result<Value, Error> {
    let url = format!("{}{path}", state.config.api_url);
    wrote(read(state, state.http.delete(url).json(&body), token, JSON).await)
}

/// Changes what is at `path`, answered with its text as written and as HTML.
pub async fn patch(
    state: &Resources,
    token: &str,
    path: &str,
    body: Value,
) -> Result<Value, Error> {
    let url = format!("{}{path}", state.config.api_url);
    wrote(read(state, state.http.patch(url).json(&body), token, FULL).await)
}

pub async fn put(state: &Resources, token: &str, path: &str, body: Value) -> Result<Value, Error> {
    let url = format!("{}{path}", state.config.api_url);
    wrote(read(state, state.http.put(url).json(&body), token, JSON).await)
}

async fn ask(
    state: &Resources,
    token: &str,
    query: &str,
    variables: Value,
) -> Result<Value, Error> {
    let url = format!("{}/graphql", state.config.api_url);
    let body = json!({ "query": query, "variables": variables });
    read(state, state.http.post(url).json(&body), token, JSON).await
}

/// Marks the lines of a query that ask for what GitHub has in preview. One it no longer knows
/// would have it refuse the whole query.
const PREVIEW: &str = "# preview";

/// Marks the lines of a query that ask for what a team is called. GitHub refuses the whole query
/// of an OAuth app's token for one, without the `read:org` scope and whether or not there is a team.
const TEAMS: &str = "# teams";

/// `query` without the lines that have `mark`, when it has any.
fn without(query: &str, mark: &str) -> Option<String> {
    query.contains(mark).then(|| {
        let lines: Vec<&str> = (query.lines())
            .filter(|line| !line.ends_with(mark))
            .collect();
        lines.join("\n")
    })
}

/// `query` as the token of a sign in may ask it: an OAuth app's (`wide`) not for teams.
pub fn allowed(query: &str, wide: bool) -> Cow<'_, str> {
    let less = if wide { without(query, TEAMS) } else { None };
    less.map_or(Cow::Borrowed(query), Cow::Owned)
}

/// Whether `data` holds nothing of what was asked for.
fn nothing(data: &Value) -> bool {
    match data {
        Value::Null => true,
        Value::Object(parts) => parts.values().all(nothing),
        _ => false,
    }
}

/// `query`'s data. Parts GitHub refuses (checks the app may not read, say) are null in it, and
/// what is in preview is left out when it is why the query is refused. What it does not find is
/// null too; when that is all, for another reason (an organization's single sign on, say), it is
/// refused with that.
pub async fn graphql(
    state: &Resources,
    token: &str,
    query: &str,
    variables: Value,
) -> Result<Value, Error> {
    let mut answer = ask(state, token, query, variables.clone()).await?;
    let mut data = answer["data"].take();
    let unknown = answer["errors"][0]["extensions"]["code"].is_string();
    if let Some(settled) = without(query, PREVIEW).filter(|_| data.is_null() && unknown) {
        tracing::warn!(
            "detente: asked without the preview: {}",
            answer["errors"][0]
        );
        answer = ask(state, token, &settled, variables).await?;
        data = answer["data"].take();
    }
    let errors = answer["errors"].as_array();
    let mut errors = errors.into_iter().flatten();
    let refusal = errors.find(|error| error["type"] != "NOT_FOUND");
    if data.is_null() || (refusal.is_some() && nothing(&data)) {
        let error = refusal.unwrap_or(&answer["errors"][0]);
        let said = error["message"].as_str().unwrap_or("no reason given");
        return Err(refused(said, "GitHub refused"));
    }
    Ok(data)
}

/// `mutation`'s data, when all of it was done.
pub async fn mutate(
    state: &Resources,
    token: &str,
    mutation: &str,
    variables: Value,
) -> Result<Value, Error> {
    let mut answer = wrote(ask(state, token, mutation, variables).await)?;
    if let Some(said) = answer["errors"][0]["message"].as_str() {
        return Err(refused(said, "GitHub refused"));
    }
    Ok(answer["data"].take())
}

/// Marks the files `paths` of the pull request `id` viewed, or not, in one request: those it was
/// done for, each with the pull request's last commit, and why the others were not.
pub async fn mark_all(
    state: &Resources,
    token: &str,
    id: &str,
    paths: &[String],
    viewed: bool,
) -> Result<(Vec<(String, String)>, Option<Error>), Error> {
    let field = if viewed {
        "markFileAsViewed"
    } else {
        "unmarkFileAsViewed"
    };
    let (mut takes, mut does) = (String::new(), String::new());
    let mut variables = json!({ "id": id });
    for (i, path) in paths.iter().enumerate() {
        takes += &format!(", $p{i}: String!");
        does += &format!(
            "  m{i}: {field}(input: {{ pullRequestId: $id, path: $p{i} }}) {{ pullRequest {{ headRefOid }} }}\n"
        );
        variables[format!("p{i}")] = path.as_str().into();
    }
    let mutation = format!("mutation($id: ID!{takes}) {{\n{does}}}");
    let answer = wrote(ask(state, token, &mutation, variables).await)?;
    let done = (paths.iter().enumerate())
        .filter_map(|(i, path)| {
            let of = &answer["data"][format!("m{i}")];
            let head = of["pullRequest"]["headRefOid"].as_str().unwrap_or_default();
            (!of.is_null()).then(|| (path.clone(), head.to_owned()))
        })
        .collect::<Vec<_>>();
    let said = answer["errors"][0]["message"].as_str();
    let error = said.map(|said| refused(said, "GitHub refused"));
    match error {
        Some(error) if done.is_empty() => Err(error),
        error => Ok((done, error)),
    }
}

/// The branches that `repository`, an answer to [`REFS`] or [`BRANCHES`], has: the default one,
/// the first by name, and the last, each once; and whether there are others.
pub fn branches(repository: &Value) -> (Vec<Value>, bool) {
    let some = |of: &str| {
        let nodes = repository[of]["nodes"].as_array();
        nodes.cloned().unwrap_or_default()
    };
    let default = &repository["defaultBranchRef"];
    let mut seen = std::collections::HashSet::new();
    let found: Vec<Value> = (std::iter::once(default.clone()))
        .chain(some("branches"))
        .chain(some("last"))
        .filter(|branch| (branch["name"].as_str()).is_some_and(|name| seen.insert(name.to_owned())))
        .collect();
    let total = repository["branches"]["totalCount"].as_u64().unwrap_or(0);
    let more = total > found.len() as u64;
    (found, more)
}

/// Puts in `rollup`, as [`PULL`] and [`HEAD`] ask for a commit's checks, what changes whenever one
/// of them does (`tally`), and whether any is yet to end (`running`), in place of how many are in
/// each state (DWEB-31).
pub fn tally(rollup: &mut Value) {
    let Some(rollup) = rollup.as_object_mut() else {
        return;
    };
    let mut tally = rollup["state"].as_str().unwrap_or("").to_owned();
    let mut running = tally == "PENDING";
    let mut contexts = (rollup.get_mut("contexts")).and_then(Value::as_object_mut);
    for of in ["checkRunCountsByState", "statusContextCountsByState"] {
        let counts = contexts.as_mut().and_then(|all| all.remove(of));
        for counted in counts
            .as_ref()
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let (state, count) = (counted["state"].as_str(), counted["count"].as_u64());
            if let (Some(state), Some(1..)) = (state, count) {
                running |=
                    ["EXPECTED", "IN_PROGRESS", "PENDING", "QUEUED", "WAITING"].contains(&state);
                tally += &format!(" {state}:{}", counted["count"]);
            }
        }
    }
    rollup.insert("tally".into(), tally.into());
    rollup.insert("running".into(), running.into());
}

/// Leaves `rollup`, what [`PULL`] says of a commit's checks, with those of the last run of each
/// workflow: one started again for the same commit replaces the run before it, whose cancelled
/// checks GitHub still counts as failed. Its state is then of the checks left, when all are known.
pub fn latest_checks(rollup: &mut Value) {
    let run = |check: &Value| {
        let run = &check["checkSuite"]["workflowRun"];
        let of = (
            check["name"].as_str()?.to_owned(),
            // Two workflows can have the same name.
            run["workflow"]["id"].as_str()?.to_owned(),
            run["event"].as_str()?.to_owned(),
        );
        Some((of, run["databaseId"].as_u64()?))
    };
    let total = rollup["contexts"]["totalCount"].as_u64().unwrap_or(0);
    let checks = rollup.pointer_mut("/contexts/nodes");
    let Some(checks) = checks.and_then(Value::as_array_mut) else {
        return;
    };
    let known = checks.len() as u64;
    let mut latest = std::collections::HashMap::new();
    for (of, id) in checks.iter().filter_map(run) {
        let last = latest.entry(of).or_insert(id);
        *last = id.max(*last);
    }
    checks.retain(|check| run(check).is_none_or(|(of, id)| latest.get(&of) == Some(&id)));
    let replaced = known - checks.len() as u64;
    if replaced == 0 {
        return;
    }
    let went = |check: &Value| {
        let unfinished = check["__typename"] == "CheckRun" && check["status"] != "COMPLETED";
        let how = check["conclusion"].as_str().or(check["state"].as_str());
        match how.filter(|_| !unfinished) {
            Some("SUCCESS" | "NEUTRAL" | "SKIPPED") => 0,
            None | Some("PENDING" | "EXPECTED") => 1,
            Some(_) => 2,
        }
    };
    let worst = checks.iter().map(went).max().unwrap_or(0);
    rollup["contexts"]["totalCount"] = total.saturating_sub(replaced).into();
    if total <= known {
        rollup["state"] = ["SUCCESS", "PENDING", "FAILURE"][worst].into();
    }
}

/// A repository's branches and tags, the latest tags first (DWEB-58). GitHub sorts branches by
/// name alone and gives 100 at once, so both ends are asked for ([`branches`]).
pub const REFS: &str = r#"
query($owner: String!, $name: String!) {
  about: repository(owner: $owner, name: $name) { ...repositoryRow parent { nameWithOwner } }
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name } viewerPermission isArchived
    branches: refs(refPrefix: "refs/heads/", first: 100) { totalCount nodes { name } }
    last: refs(refPrefix: "refs/heads/", last: 100) { nodes { name } }
    tags: refs(refPrefix: "refs/tags/", first: 50, orderBy: { field: TAG_COMMIT_DATE, direction: DESC }) { totalCount nodes { name } }
  }
}"#;

/// The replies the user saved, which takes the `read:user` scope (DWEB-155).
pub const REPLIES: &str = r#"
query { viewer { savedReplies(first: 100) { nodes { title body } } } }"#;

/// Where GitHub looks for who owns which files, in its order (DWEB-154).
pub const OWNERS: &str = r#"
query($owner: String!, $name: String!, $hub: String!, $root: String!, $docs: String!) {
  repository(owner: $owner, name: $name) {
    hub: object(expression: $hub) { ... on Blob { text } }
    root: object(expression: $root) { ... on Blob { text } }
    docs: object(expression: $docs) { ... on Blob { text } }
  }
}"#;

/// The workflow files at `$at`, a ref and their folder (DWEB-152).
pub const WORKFLOW_FILES: &str = r#"
query($owner: String!, $name: String!, $at: String!) {
  repository(owner: $owner, name: $name) {
    viewerPermission isArchived
    object(expression: $at) { ... on Tree { entries { name object { ... on Blob { text } } } } }
  }
}"#;

/// A branch's last commit, and what is at the paths `$from` and `$to` in it (DWEB-92).
pub const FILE_NOW: &str = r#"
query($owner: String!, $name: String!, $branch: String!, $from: String!, $to: String!) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: $branch) { target { oid ... on Commit {
      from: file(path: $from) { oid mode }
      to: file(path: $to) { oid }
    } } }
  }
}"#;

/// What an issue of a repository can start from (DWEB-81).
pub const TEMPLATES: &str = r#"
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    viewerPermission isBlankIssuesEnabled contactLinks { name about url }
    issueTemplates { name filename title about body labels(first: 20) { nodes { name } } }
  }
}"#;

/// A repository's node id, to open an issue there.
pub const REPOSITORY_ID: &str = r#"
query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id } }"#;

/// Opens an issue from a template, whose labels and assignees GitHub adds itself (DWEB-81).
pub const ISSUE_FROM_TEMPLATE: &str = r#"
mutation($id: ID!, $title: String!, $body: String!, $template: String!) {
  createIssue(input: { repositoryId: $id, title: $title, body: $body, issueTemplate: $template }) {
    issue { number }
  }
}"#;

/// The branches a pull request can be opened from, as in [`REFS`], those one is open from or was
/// merged from lately (each branch's own takes GitHub seconds), and what its description starts
/// with (DWEB-80).
pub const BRANCHES: &str = r#"
fragment branch on Ref {
  name
  target { oid ... on Commit { committedDate messageHeadline author { name user { login avatarUrl } } } }
}
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { ...branch }
    pullRequestTemplates { filename body }
    branches: refs(refPrefix: "refs/heads/", first: 100) { totalCount nodes { ...branch } }
    last: refs(refPrefix: "refs/heads/", last: 100) { nodes { ...branch } }
    pullRequests(first: 100, states: OPEN, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { number headRefName isCrossRepository }
    }
    merged: pullRequests(first: 100, states: MERGED, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { number headRefName headRefOid isCrossRepository }
    }
  }
}"#;

/// The commit that last changed each run of a file's lines (DWEB-78).
pub const BLAME: &str = r#"
query($owner: String!, $name: String!, $at: String!, $path: String!) {
  repository(owner: $owner, name: $name) {
    object(expression: $at) {
      ... on Commit {
        blame(path: $path) {
          ranges {
            startingLine endingLine
            commit {
              oid messageHeadline committedDate author { name user { login avatarUrl } }
              parents(first: 1) { nodes { oid } }
            }
          }
        }
      }
    }
  }
}"#;

/// The pull requests a commit is of, how its checks went (DWEB-57), and what was said of it
/// (DWEB-156).
pub const COMMIT_OF: &str = r#"
query($owner: String!, $name: String!, $at: String!) {
  repository(owner: $owner, name: $name) {
    object(expression: $at) {
      ... on Commit {
        comments(last: 50) { totalCount nodes { ...said } }
        statusCheckRollup { state }
        associatedPullRequests(first: 10) {
          nodes { number title state baseRepository { nameWithOwner } }
        }
      }
    }
  }
}"#;

pub const SEARCH: &str = r#"
query($found: String!, $first: Int!, $after: String) {
  found: search(type: ISSUE, query: $found, first: $first, after: $after) {
    issueCount pageInfo { hasNextPage endCursor } nodes { __typename ...row ...issueRow }
  }
}"#;

/// A person or an organization, and the repositories that are theirs.
pub const ACCOUNT: &str = r#"
query($login: String!, $after: String) {
  account: repositoryOwner(login: $login) {
    __typename login avatarUrl
    ... on User { name bio pronouns company location }
    ... on Organization { name bio: description location }
    repositories(first: 50, after: $after, ownerAffiliations: [OWNER], orderBy: { field: PUSHED_AT, direction: DESC }) {
      totalCount pageInfo { hasNextPage endCursor } nodes { ...repositoryRow }
    }
  }
}"#;

pub const SEARCH_REPOSITORIES: &str = r#"
query($repositories: String!, $after: String) {
  found: search(type: REPOSITORY, query: $repositories, first: 50, after: $after) {
    totalCount: repositoryCount pageInfo { hasNextPage endCursor } nodes { ...repositoryRow }
  }
}"#;

/// What a list shows of each repository, added to the queries listing them.
pub const REPOSITORY_ROW: &str = r#"
fragment repositoryRow on Repository {
  nameWithOwner description isPrivate isFork isArchived pushedAt stargazerCount
  primaryLanguage { name color }
}"#;

pub const ISSUE_ROW: &str = r#"
fragment issueRow on Issue {
  number title url state createdAt updatedAt
  repository { nameWithOwner }
  author { login avatarUrl }
  comments { totalCount }
  labels(first: 5) { nodes { name color } }
}"#;

/// What a list shows of each pull request, added to the queries listing them.
pub const ROW: &str = r#"
fragment row on PullRequest {
  number title state isDraft createdAt updatedAt additions deletions changedFiles reviewDecision
  baseRefName headRefName isCrossRepository
  repository { nameWithOwner defaultBranchRef { name } }
  author { login avatarUrl }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  labels(first: 5) { nodes { name color } }
  headRefOid viewerDidAuthor viewerLatestReview { commit { oid } }
  stackEntry { position stack { size } } # preview
}"#;

pub const PULL: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id number title url state isDraft createdAt updatedAt body bodyHTML viewerCanUpdate
      reactionGroups { content viewerHasReacted reactors { totalCount } }
      assignees(first: 20) { nodes { login avatarUrl } }
      author { login avatarUrl }
      baseRefName baseRefOid headRefName headRefOid additions deletions changedFiles
      headRepository { nameWithOwner } viewerCanEditFiles
      reviewDecision mergeable mergeStateStatus isCrossRepository viewerCanUpdateBranch
      viewerCanEnableAutoMerge viewerDidAuthor locked viewerSubscription viewerCanSubscribe
      isMergeQueueEnabled isInMergeQueue mergeQueueEntry { position }
      milestone { number title }
      linked: closingIssuesReferences(first: 20) {
        nodes { number title state stateReason repository { nameWithOwner } }
      }
      viewerLatestReview { commit { oid } }
      headRef { id }
      stackEntry { position stack { number size } } # preview
      autoMergeRequest { mergeMethod }
      labels(first: 30) { nodes { name color } }
      repository {
        mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed autoMergeAllowed viewerPermission
        viewerDefaultMergeMethod deleteBranchOnMerge allowUpdateBranch
      }
      reviewRequests(first: 30) {
        nodes { requestedReviewer {
          __typename
          ... on User { login avatarUrl } ... on Bot { login avatarUrl }
          ... on Mannequin { login avatarUrl }
          ... on Team { name combinedSlug avatarUrl } # teams
        } }
      }
      latestReviews(first: 30) { nodes { databaseId state author { __typename login avatarUrl } } }
      latestOpinionatedReviews(first: 30) {
        nodes { databaseId state authorCanPushToRepository author { __typename login avatarUrl } }
      }
      commits(last: 1) { totalCount nodes { commit { statusCheckRollup {
        state
        contexts(first: 100) {
          totalCount
          checkRunCountsByState { state count } statusContextCountsByState { state count }
          nodes {
            __typename
            ... on CheckRun {
              name status conclusion detailsUrl databaseId startedAt completedAt
              checkSuite { workflowRun { databaseId event workflow { id } } }
            }
            ... on StatusContext { context state targetUrl }
          }
        }
      } } } }
      deployed: commits(last: 1) { nodes { commit { deployments(last: 20) {
        nodes { environment latestStatus { state environmentUrl } }
      } } } }
      # Apart from them, so the checks are there where this is refused.
      required: commits(last: 1) { nodes { commit { statusCheckRollup {
        contexts(first: 100) { nodes {
          ... on CheckRun { databaseId isRequired(pullRequestNumber: $number) }
          ... on StatusContext { context isRequired(pullRequestNumber: $number) }
        } }
      } } } }
    }
  }
}"#;

/// What was said on a pull request and happened to it, read beside `PULL` so its header does
/// not wait for this, the larger part (DWEB-61).
pub const PULL_SAID: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(last: 50) {
        totalCount pageInfo { hasPreviousPage startCursor } nodes { ...said }
      }
      reviews(last: 50) { totalCount nodes { submittedAt state ...said } }
      timelineItems(last: 80, itemTypes: [
        PULL_REQUEST_COMMIT, HEAD_REF_FORCE_PUSHED_EVENT, REVIEW_REQUESTED_EVENT, LABELED_EVENT,
        UNLABELED_EVENT, MERGED_EVENT, CLOSED_EVENT, REOPENED_EVENT, READY_FOR_REVIEW_EVENT,
        CONVERT_TO_DRAFT_EVENT, RENAMED_TITLE_EVENT, REVIEW_DISMISSED_EVENT, BASE_REF_CHANGED_EVENT,
        AUTO_MERGE_ENABLED_EVENT, AUTO_SQUASH_ENABLED_EVENT, AUTO_REBASE_ENABLED_EVENT,
        AUTO_MERGE_DISABLED_EVENT, ADDED_TO_MERGE_QUEUE_EVENT, REMOVED_FROM_MERGE_QUEUE_EVENT
        ADDED_TO_STACK_EVENT, REMOVED_FROM_STACK_EVENT # preview
      ]) {
        pageInfo { hasPreviousPage }
        nodes {
          __typename
          ... on AddedToStackEvent { createdAt actor { login } stackNumber } # preview
          ... on RemovedFromStackEvent { createdAt actor { login } stackNumber } # preview
          ... on PullRequestCommit {
            commit { oid abbreviatedOid messageHeadline committedDate author { name user { login } } }
          }
          ... on HeadRefForcePushedEvent {
            createdAt actor { login }
            beforeCommit { oid abbreviatedOid } afterCommit { oid abbreviatedOid }
          }
          ... on ReviewRequestedEvent {
            createdAt actor { login }
            requestedReviewer {
              ... on User { login } ... on Bot { login } ... on Mannequin { login }
              ... on Team { name } # teams
            }
          }
          ... on LabeledEvent { createdAt actor { login } label { name } }
          ... on UnlabeledEvent { createdAt actor { login } label { name } }
          ... on MergedEvent { createdAt actor { login } mergeRefName }
          ... on ClosedEvent { createdAt actor { login } }
          ... on ReopenedEvent { createdAt actor { login } }
          ... on ReadyForReviewEvent { createdAt actor { login } }
          ... on ConvertToDraftEvent { createdAt actor { login } }
          ... on RenamedTitleEvent { createdAt actor { login } previousTitle currentTitle }
          ... on ReviewDismissedEvent {
            createdAt actor { login } dismissalMessage review { author { login } }
          }
          ... on BaseRefChangedEvent { createdAt actor { login } previousRefName currentRefName }
          ... on AutoMergeEnabledEvent { createdAt actor { login } }
          ... on AutoSquashEnabledEvent { createdAt actor { login } }
          ... on AutoRebaseEnabledEvent { createdAt actor { login } }
          ... on AutoMergeDisabledEvent { createdAt actor { login } reason }
          ... on AddedToMergeQueueEvent { createdAt actor { login } }
          ... on RemovedFromMergeQueueEvent { createdAt actor { login } reason }
        }
      }
      reviewThreads(first: 100) { totalCount pageInfo { hasNextPage endCursor } }
    }
  }
}"#;

/// A pull request's review threads, 100 after `$after`: by far the slowest of what was said, so
/// they are read beside the rest, which says where the second 100 begin.
pub const PULL_THREADS: &str = r#"
query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated path line startLine diffSide startDiffSide subjectType
          hunk: comments(first: 1) { nodes { diffHunk pullRequestReview { id } } }
          comments(first: 50) { totalCount nodes { ...said } }
        }
      }
    }
  }
}"#;

/// How the checks of a pull request's last commits went (DWEB-93).
pub const COMMIT_CHECKS: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(last: 100) { nodes { commit { oid statusCheckRollup { state } } } }
    }
  }
}"#;

/// A pull request with the stack it is in, and the branch most are merged into (DWEB-69).
pub const STACK: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    pullRequest(number: $number) {
      ...layer
      headRef { id }
      stackEntry { stack { number baseRefName entries(first: 100) { nodes { pullRequest { ...layer } } } } }
    }
  }
}"#;

/// The open pull requests from a branch, those that merged it, and where it is; and the open ones
/// into one.
pub const BELOW: &str = r#"
query($owner: String!, $name: String!, $branch: String!, $at: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(headRefName: $branch, states: OPEN, first: 10) { nodes { ...layer } }
    landed: pullRequests(headRefName: $branch, states: MERGED, first: 10) {
      nodes { number baseRefName headRefOid isCrossRepository }
    }
    ref(qualifiedName: $at) { target { oid } }
  }
}"#;
pub const ABOVE: &str = r#"
query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(baseRefName: $branch, states: OPEN, first: 10) { nodes { ...layer } }
  }
}"#;

/// What a stack shows of each pull request in it.
pub const LAYER: &str = r#"
fragment layer on PullRequest {
  number title state isDraft baseRefName headRefName isCrossRepository
  reviewDecision mergeable mergeStateStatus isInMergeQueue
  commits(last: 1) { totalCount nodes { commit { statusCheckRollup { state } } } }
  stackEntry { position stack { number size } }
}"#;

/// How many commits of each layer's base are not in it, by the branches in the variables `b0` and
/// `h0`, and so on.
pub fn behind(layers: usize) -> String {
    let (mut given, mut asked) = (String::new(), String::new());
    for n in 0..layers {
        given += &format!(", $b{n}: String!, $h{n}: String!");
        asked += &format!(
            "    c{n}: ref(qualifiedName: $b{n}) {{ compare(headRef: $h{n}) {{ behindBy }} }}\n"
        );
    }
    format!(
        "query($owner: String!, $name: String!{given}) {{\n  \
         repository(owner: $owner, name: $name) {{\n{asked}  }}\n}}"
    )
}

/// How far each of the branches in the variables `b0`, `b1`, and so on is from the default one, as
/// `c0` and so on, and the last pull requests from it, as `p0` and so on (DWEB-124).
pub fn pushed(branches: usize) -> String {
    let (mut given, mut ahead, mut pulls) = (String::new(), String::new(), String::new());
    for n in 0..branches {
        given += &format!(", $b{n}: String!");
        ahead += &format!(" c{n}: compare(headRef: $b{n}) {{ aheadBy headTarget {{ oid }} }}");
        pulls += &format!(
            "    p{n}: pullRequests(headRefName: $b{n}, last: 5) {{ nodes {{ state headRefOid isCrossRepository }} }}\n"
        );
    }
    format!(
        "query($owner: String!, $name: String!{given}) {{\n  \
         repository(owner: $owner, name: $name) {{\n    \
         defaultBranchRef {{ name{ahead} }}\n{pulls}  }}\n}}"
    )
}

/// An issue with its comments and what happened to it (DWEB-42).
pub const ISSUE: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      id number title url state stateReason createdAt updatedAt body bodyHTML viewerCanUpdate
      locked viewerSubscription viewerCanSubscribe
      duplicateOf { number repository { nameWithOwner } }
      milestone { number title }
      parent { number title state stateReason repository { nameWithOwner } }
      subIssues(first: 50) {
        totalCount nodes { number title state stateReason repository { nameWithOwner } }
      }
      linkedBranches(first: 10) { nodes { ref { name repository { nameWithOwner } } } }
      linked: closedByPullRequestsReferences(first: 20, includeClosedPrs: true) {
        nodes { number title state isDraft repository { nameWithOwner } }
      }
      repository { viewerPermission }
      author { login avatarUrl }
      assignees(first: 20) { nodes { login avatarUrl } }
      labels(first: 30) { nodes { name color } }
      issueType { name }
      reactionGroups { content viewerHasReacted reactors { totalCount } }
      blockedBy(first: 20) {
        totalCount nodes { number title state stateReason repository { nameWithOwner } }
      }
      comments(last: 50) {
        totalCount pageInfo { hasPreviousPage startCursor } nodes { ...said }
      }
      timelineItems(last: 60, itemTypes: [
        CLOSED_EVENT, REOPENED_EVENT, LABELED_EVENT, UNLABELED_EVENT, RENAMED_TITLE_EVENT,
        CROSS_REFERENCED_EVENT, ASSIGNED_EVENT, UNASSIGNED_EVENT, MILESTONED_EVENT,
        DEMILESTONED_EVENT, MARKED_AS_DUPLICATE_EVENT, TRANSFERRED_EVENT, LOCKED_EVENT, UNLOCKED_EVENT
      ]) {
        pageInfo { hasPreviousPage }
        nodes {
          __typename
          ... on ClosedEvent {
            createdAt actor { login } stateReason
            closer {
              __typename
              ... on PullRequest { number repository { nameWithOwner } }
              ... on Commit { oid abbreviatedOid repository { nameWithOwner } }
            }
          }
          ... on ReopenedEvent { createdAt actor { login } }
          ... on LabeledEvent { createdAt actor { login } label { name } }
          ... on UnlabeledEvent { createdAt actor { login } label { name } }
          ... on RenamedTitleEvent { createdAt actor { login } previousTitle currentTitle }
          ... on AssignedEvent { createdAt actor { login } assignee { ...named } }
          ... on UnassignedEvent { createdAt actor { login } assignee { ...named } }
          ... on MilestonedEvent { createdAt actor { login } milestoneTitle }
          ... on DemilestonedEvent { createdAt actor { login } milestoneTitle }
          ... on MarkedAsDuplicateEvent {
            createdAt actor { login }
            canonical {
              __typename
              ... on PullRequest { number repository { nameWithOwner } }
              ... on Issue { number repository { nameWithOwner } }
            }
          }
          ... on TransferredEvent { createdAt actor { login } fromRepository { nameWithOwner } }
          ... on LockedEvent { createdAt actor { login } }
          ... on UnlockedEvent { createdAt actor { login } }
          ... on CrossReferencedEvent {
            createdAt actor { login }
            source {
              __typename
              ... on PullRequest { number title url repository { nameWithOwner } }
              ... on Issue { number title url repository { nameWithOwner } }
            }
          }
        }
      }
    }
  }
}
fragment named on Assignee {
  ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Organization { login }
}"#;

/// The comments of an issue or a pull request before those read already (DWEB-90).
pub const OLDER: &str = r#"
query($owner: String!, $name: String!, $number: Int!, $before: String!) {
  repository(owner: $owner, name: $name) {
    it: issueOrPullRequest(number: $number) {
      ... on Issue { comments(last: 50, before: $before) { ...page } }
      ... on PullRequest { comments(last: 50, before: $before) { ...page } }
    }
  }
}
fragment page on IssueCommentConnection {
  totalCount pageInfo { hasPreviousPage startCursor } nodes { ...said }
}"#;

/// An issue's id, which is what GitHub's mutations take.
pub const ISSUE_ID: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $number) { id } }
}"#;

/// What an issue is now, to tell of what is new on it while it is shown (DWEB-31).
pub const ISSUE_HEAD: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      state comments(last: 10) { nodes { id viewerDidAuthor author { login } } }
    }
  }
}"#;

/// What a page shows of a comment, and may do to it, added to the queries giving them.
pub const SAID: &str = r#"
fragment said on Comment {
  id createdAt body bodyHTML author { login avatarUrl }
  ... on Updatable { viewerCanUpdate }
  ... on Deletable { viewerCanDelete }
  ... on Reactable { reactionGroups { content viewerHasReacted reactors { totalCount } } }
  ... on Minimizable { isMinimized minimizedReason viewerCanMinimize }
  ... on IssueComment { url }
  ... on PullRequestReviewComment { url commentState: state }
  ... on PullRequestReview { url }
  ... on CommitComment { url path position }
}"#;

/// Where GitHub's REST api has a comment on a commit, which GraphQL can not change, and what it says.
pub const COMMIT_COMMENT: &str = r#"
query($id: ID!) {
  node(id: $id) {
    ... on CommitComment { databaseId body repository { nameWithOwner } }
  }
}"#;

/// Who reacted to a comment or a description. It is asked for one at a time: with every comment
/// of a page it would take a hundredth of what GitHub allows a sign in per hour.
pub const REACTORS: &str = r#"
query($id: ID!) {
  node(id: $id) {
    ... on Reactable {
      reactionGroups { content reactors(first: 30) { totalCount nodes { ... on Actor { login } } } }
    }
  }
}"#;

/// The review threads started lately, by their first comment: a comment posted on a line
/// comes back without its thread (DWEB-18).
pub const THREADS: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(last: 50) { nodes { id comments(first: 1) { nodes { id } } } }
    }
  }
}"#;

pub const VIEWED: &str = r#"
query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      files(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { path viewerViewedState }
      }
    }
  }
}"#;

pub const REPLY: &str = r#"
mutation($id: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) {
    comment { ...said }
  }
}"#;

/// The head, and the review the user began and did not submit, which GitHub gives no one else.
pub const BEGUN: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { headRefOid reviews(states: PENDING, first: 1) { nodes { id } } }
  }
}"#;

/// Adds a comment on a line, or on those `$from` it, to a review not submitted.
pub const ADD_COMMENT: &str = r#"
mutation($review: ID!, $body: String!, $path: String!, $line: Int!, $side: DiffSide!, $from: Int, $fromSide: DiffSide) {
  addPullRequestReviewThread(input: {
    pullRequestReviewId: $review, body: $body, path: $path, line: $line, side: $side, startLine: $from, startSide: $fromSide
  }) { thread { comments(first: 1) { nodes { id } } } }
}"#;

pub const SUBMIT_REVIEW: &str = r#"
mutation($review: ID!, $event: PullRequestReviewEvent!, $body: String) {
  submitPullRequestReview(input: { pullRequestReviewId: $review, event: $event, body: $body }) {
    pullRequestReview { state }
  }
}"#;

/// The comments of a review not submitted, the last ones.
pub const REVIEW_COMMENTS: &str = r#"
query($id: ID!) { node(id: $id) { ... on PullRequestReview {
  comments(last: 100) { nodes { id body path } }
} } }"#;

pub const REVIEW_STATE: &str = r#"
query($id: ID!) { node(id: $id) { ... on PullRequestReview { state } } }"#;

/// Drops a review not submitted, with its comments.
pub const DISCARD_REVIEW: &str = r#"
mutation($id: ID!) {
  deletePullRequestReview(input: { pullRequestReviewId: $id }) { clientMutationId }
}"#;

pub const RESOLVE: &str = r#"
mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }"#;

pub const UNRESOLVE: &str = r#"
mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }"#;

pub const MARK_VIEWED: &str = r#"
mutation($id: ID!, $path: String!) {
  markFileAsViewed(input: { pullRequestId: $id, path: $path }) { pullRequest { headRefOid } }
}"#;

pub const UNMARK_VIEWED: &str = r#"
mutation($id: ID!, $path: String!) {
  unmarkFileAsViewed(input: { pullRequestId: $id, path: $path }) { clientMutationId }
}"#;

pub const COMMIT: &str = r#"
mutation($repo: String!, $branch: String!, $headline: String!, $head: GitObjectID!, $files: [FileAddition!]!, $gone: [FileDeletion!]) {
  createCommitOnBranch(input: {
    branch: { repositoryNameWithOwner: $repo, branchName: $branch }
    message: { headline: $headline }, expectedHeadOid: $head, fileChanges: { additions: $files, deletions: $gone }
  }) { commit { oid } }
}"#;

/// What a comment or a review says.
pub const SAYS: &str = r#"
query($id: ID!) { node(id: $id) { ... on Comment { body } } }"#;

pub const EDIT_ISSUE_COMMENT: &str = r#"
mutation($id: ID!, $body: String!) {
  updateIssueComment(input: { id: $id, body: $body }) { issueComment { body bodyHTML } }
}"#;

pub const EDIT_REVIEW_COMMENT: &str = r#"
mutation($id: ID!, $body: String!) {
  updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $body }) {
    pullRequestReviewComment { body bodyHTML }
  }
}"#;

pub const EDIT_REVIEW: &str = r#"
mutation($id: ID!, $body: String!) {
  updatePullRequestReview(input: { pullRequestReviewId: $id, body: $body }) {
    pullRequestReview { body bodyHTML }
  }
}"#;

pub const DELETE_ISSUE_COMMENT: &str = r#"
mutation($id: ID!) { deleteIssueComment(input: { id: $id }) { clientMutationId } }"#;

pub const DELETE_REVIEW_COMMENT: &str = r#"
mutation($id: ID!) { deletePullRequestReviewComment(input: { id: $id }) { clientMutationId } }"#;

/// Folds a comment for everyone, as what `$why` says of it.
pub const HIDE: &str = r#"
mutation($id: ID!, $why: ReportedContentClassifiers!) {
  minimizeComment(input: { subjectId: $id, classifier: $why }) {
    minimizedComment { isMinimized minimizedReason }
  }
}"#;

pub const UNHIDE: &str = r#"
mutation($id: ID!) {
  unminimizeComment(input: { subjectId: $id }) {
    unminimizedComment { isMinimized minimizedReason }
  }
}"#;

/// The commit a new branch begins at, and the branch that has it.
pub const BEGINNING: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) { id }
    defaultBranchRef { name target { oid } }
  }
}"#;

/// Makes a branch for an issue: none when there is one of that name.
pub const BEGIN: &str = r#"
mutation($issue: ID!, $name: String!, $at: GitObjectID!) {
  createLinkedBranch(input: { issueId: $issue, name: $name, oid: $at }) {
    linkedBranch { ref { name repository { nameWithOwner } } }
  }
}"#;

pub const SUBSCRIBE: &str = r#"
mutation($id: ID!, $state: SubscriptionState!) {
  updateSubscription(input: { subscribableId: $id, state: $state }) {
    subscribable { viewerSubscription }
  }
}"#;

/// Opens a pull request taking back what a merged one changed.
pub const REVERT: &str = r#"
mutation($id: ID!) {
  revertPullRequest(input: { pullRequestId: $id }) { revertPullRequest { number } }
}"#;

pub const ENQUEUE: &str = r#"
mutation($id: ID!, $head: GitObjectID!) {
  enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) {
    mergeQueueEntry { position }
  }
}"#;

pub const DEQUEUE: &str = r#"
mutation($id: ID!) {
  dequeuePullRequest(input: { id: $id }) { mergeQueueEntry { position } }
}"#;

const GROUPS: &str = "reactionGroups { content viewerHasReacted reactors { totalCount } }";

pub fn react(add: bool) -> String {
    let field = if add { "addReaction" } else { "removeReaction" };
    format!(
        "mutation($id: ID!, $content: ReactionContent!) {{ {field}(input: {{ subjectId: $id, content: $content }}) \
         {{ subject {{ {GROUPS} }} }} }}"
    )
}

/// The branch it is opened into.
pub const INTO: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { baseRefName } }
}"#;

pub const HEAD: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      headRefOid state baseRefName isDraft reviewDecision mergeStateStatus isInMergeQueue
      comments(last: 10) { nodes { id viewerDidAuthor author { login } } }
      # One on a line, or a reply to it, is in a review of its own.
      reviews(last: 10) { nodes { id state viewerDidAuthor author { login } } }
      commits(last: 1) { nodes { commit { statusCheckRollup {
        state
        contexts { checkRunCountsByState { state count } statusContextCountsByState { state count } }
      } } } }
    }
  }
}"#;

pub const AUTO_MERGE: &str = r#"
mutation($id: ID!, $method: PullRequestMergeMethod!) {
  enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method }) {
    pullRequest { autoMergeRequest { mergeMethod } }
  }
}"#;

pub const NO_AUTO_MERGE: &str = r#"
mutation($id: ID!) {
  disablePullRequestAutoMerge(input: { pullRequestId: $id }) {
    pullRequest { autoMergeRequest { mergeMethod } }
  }
}"#;

pub const REBASE: &str = r#"
mutation($id: ID!, $head: GitObjectID!) {
  updatePullRequestBranch(
    input: { pullRequestId: $id, expectedHeadOid: $head, updateMethod: REBASE }
  ) { clientMutationId }
}"#;

pub const READY: &str = r#"
mutation($id: ID!) {
  markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } }
}"#;

pub const TO_DRAFT: &str = r#"
mutation($id: ID!) {
  convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { isDraft } }
}"#;

/// Closes an issue as a duplicate of another.
pub const DUPLICATE: &str = r#"
mutation($id: ID!, $of: ID!) {
  closeIssue(input: { issueId: $id, stateReason: DUPLICATE, duplicateIssueId: $of }) {
    issue { state stateReason duplicateOf { number repository { nameWithOwner } } }
  }
}"#;

/// The branch of a pull request, which has none once it is deleted, with the commit it is at and the
/// last one of the pull request, and what it goes into.
pub const BRANCH: &str = r#"
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      state baseRefName headRefName headRefOid isCrossRepository headRef { id target { oid } }
      stackEntry { stack { baseRefName } } # preview
    }
  }
}"#;

/// The open pull requests into a branch, also those from forks.
pub const ON_BRANCH: &str = r#"
query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(baseRefName: $branch, states: OPEN, first: 100) { totalCount nodes { id number } }
  }
}"#;

/// Opens a pull request into another branch.
pub const SET_BASE: &str = r#"
mutation($id: ID!, $base: String!) {
  updatePullRequest(input: { pullRequestId: $id, baseRefName: $base }) { clientMutationId }
}"#;

pub const DELETE_REF: &str = r#"
mutation($id: ID!) { deleteRef(input: { refId: $id }) { clientMutationId } }"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn what_is_asked_together_does_not_wait_for_one_another() {
        let both = tokio::sync::Barrier::new(2);
        let one = |name: &'static str| {
            let both = &both;
            async move {
                both.wait().await;
                name
            }
        };
        assert_eq!(together([one("a"), one("b")]).await, ["a", "b"]);
    }

    #[test]
    fn the_last_page_of_a_list_is_the_one_its_link_names() {
        let to = |page: u32, rel: &str| {
            format!("<https://api.github.com/repositories/5/labels?per_page=100&page={page}>; rel=\"{rel}\"")
        };
        let more = [to(2, "next"), to(11, "last")].join(", ");
        assert_eq!(last_page(&more), Some(11));
        assert_eq!(last_page(&to(1, "first")), None);
        assert_eq!(last_page("<https://x/labels>; rel=\"last\""), None);
    }

    #[test]
    fn a_refusal_says_what_was_wrong() {
        let said =
            |errors: Value| reason(&json!({ "message": "Refused", "errors": errors })).unwrap();
        assert_eq!(said(json!([{ "message": "not a line" }])), "not a line");
        assert_eq!(said(json!(["one at a time", "x"])), "one at a time");
        assert_eq!(said(json!("not now")), "not now");
        let coded = json!([{ "resource": "Label", "field": "name", "code": "already_exists" }]);
        assert_eq!(said(coded), "name already exists");
        for nothing in [
            Value::Null,
            json!([]),
            json!([{ "code": "custom" }]),
            json!([7]),
        ] {
            assert_eq!(said(nothing), "Refused");
        }
        assert_eq!(reason(&Value::Null), None);
    }
}
