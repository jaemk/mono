//! What is asked of GitHub's sign in and its API, as the signed in user. Git is in `pack`.

use common::trace::upstream;
use reqwest::Response;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

use crate::{
    session::{now, Session},
    Resources,
};

/// How long GitHub may take to answer, and to go on with an answer.
pub const WAIT: Duration = Duration::from_secs(30);
/// The most of an answer that is read into memory.
const ANSWER_LIMIT: usize = 8 * 1024 * 1024;

#[derive(Debug)]
pub enum Error {
    /// GitHub no longer takes the token.
    SignedOut,
    NotFound,
    /// The repository has no commits.
    Empty,
    /// GitHub's limit for the account, or the site's own, is used up.
    RateLimited,
    /// GitHub could not be reached or refused, and what it said.
    Failed(String),
}

impl From<reqwest::Error> for Error {
    fn from(e: reqwest::Error) -> Self {
        // Without the URL, whose query can hold what should not be logged.
        Error::Failed(format!("GitHub could not be reached: {}", e.without_url()))
    }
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

    pub fn session(self, login: String, wide: bool) -> Session {
        let now = now();
        Session {
            login,
            token: self.access_token,
            expires: self.expires_in.map(|secs| now + secs),
            refresh: self.refresh_token,
            since: now,
            first: now,
            wide,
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
    let with = [
        ("code", code),
        ("code_verifier", verifier),
        ("redirect_uri", &redirect),
    ];
    grant(state, wide, &with).await
}

/// Only the GitHub App's tokens expire.
pub async fn refresh(state: &Resources, token: &str) -> Result<Grant, Error> {
    let with = [("grant_type", "refresh_token"), ("refresh_token", token)];
    grant(state, false, &with).await
}

/// Ends `token` at GitHub, as the app it was given to.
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

pub async fn get(state: &Resources, token: &str, path: &str) -> Result<Value, Error> {
    let ask = |url: String| {
        let sent = (state.http.get(url).bearer_auth(token))
            .header("accept", "application/vnd.github+json")
            .header("x-github-api-version", "2022-11-28");
        upstream("GitHub", sent.send())
    };
    let mut answer = ask(format!("{}{path}", state.config.api_url)).await?;
    // A repository that was renamed or moved is answered with where it is by its id.
    if answer.status().is_redirection() {
        let to = (answer.headers().get("location")).and_then(|to| to.to_str().ok());
        let by_id = format!("{}/repositories/", state.config.api_url);
        if let Some(to) = to.filter(|to| to.starts_with(&by_id)) {
            answer = ask(to.to_owned()).await?;
        }
    }
    let status = answer.status();
    if status.is_success() {
        let body = all_of(answer).await?;
        return serde_json::from_slice(&body)
            .map_err(|_| Error::Failed("GitHub's answer was not understood".into()));
    }
    let left = answer.headers().get("x-ratelimit-remaining");
    let limited = left.is_some_and(|left| left == "0")
        || answer.headers().contains_key("retry-after")
        || status.as_u16() == 429;
    Err(match status.as_u16() {
        401 => Error::SignedOut,
        403 | 429 if limited => Error::RateLimited,
        // A private repository the sign in does not reach is told apart from none in some
        // answers. Here they are the same.
        403 | 404 | 410 | 451 => Error::NotFound,
        _ => Error::Failed(format!("GitHub said {status}")),
    })
}

/// `answer`'s bytes, when they are not too many.
pub async fn all_of(mut answer: Response) -> Result<Vec<u8>, Error> {
    let mut bytes = Vec::new();
    while let Some(chunk) = answer.chunk().await? {
        if bytes.len() + chunk.len() > ANSWER_LIMIT {
            return Err(Error::Failed("GitHub's answer was too long".into()));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

/// How many installations' repositories are read, and how many hundreds of each.
const INSTALLATIONS: usize = 5;
const REPO_PAGES: u32 = 3;

/// The repositories the sign in reaches, the ones pushed to last first (STRATA-9): those the GitHub
/// App is installed on, or with the OAuth app the user's own.
pub async fn repos(state: &Resources, token: &str, wide: bool) -> Result<Vec<Value>, Error> {
    let mut found = Vec::new();
    if wide {
        pages(state, token, "/user/repos?sort=pushed&", None, &mut found).await?;
    } else {
        let installed = get(state, token, "/user/installations?per_page=100").await?;
        let installations = installed["installations"].as_array().into_iter().flatten();
        let mut refused = None;
        for id in (installations.filter_map(|one| one["id"].as_u64())).take(INSTALLATIONS) {
            let path = format!("/user/installations/{id}/repositories?");
            // One that is refused (its organization wants a single sign on, say) leaves the others.
            let read = pages(state, token, &path, Some("repositories"), &mut found).await;
            refused = read.err().or(refused);
        }
        if let Some(refused) = refused.filter(|_| found.is_empty()) {
            return Err(refused);
        }
    }
    // Dates in GitHub's form sort as text.
    found.sort_by(|a, b| b["pushed_at"].as_str().cmp(&a["pushed_at"].as_str()));
    let row = |repo: Value| json!({ "name": repo["full_name"], "private": repo["private"] });
    Ok(found.into_iter().map(row).collect())
}

async fn pages(
    state: &Resources,
    token: &str,
    path: &str,
    under: Option<&str>,
    found: &mut Vec<Value>,
) -> Result<(), Error> {
    for page in 1..=REPO_PAGES {
        let mut read = get(state, token, &format!("{path}per_page=100&page={page}")).await?;
        let list = match under {
            Some(key) => read[key].take(),
            None => read,
        };
        let Value::Array(list) = list else { break };
        let last = list.len() < 100;
        found.extend(list);
        if last {
            break;
        }
    }
    Ok(())
}
