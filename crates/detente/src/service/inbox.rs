//! The user's notifications on GitHub (DWEB-83), which it gives to an OAuth app's token only.

use super::*;

/// How many are read at a time (the most GitHub gives).
const LISTED: usize = 50;

pub fn routes() -> Router<State> {
    Router::new()
        .route("/notifications", get(index))
        .route("/api/notifications", get(listed).post(read_all))
        .route("/api/notifications/several", post(act_on_several))
        .route("/api/notifications/{id}", post(act))
}

/// The answer to one signed in through the GitHub App.
fn needs_oauth(jar: CookieJar) -> Response {
    let said = json!({
        "error": "GitHub gives notifications only to an OAuth sign in.", "kind": "needs_oauth",
    });
    (StatusCode::FORBIDDEN, jar, Json(said)).into_response()
}

#[derive(Deserialize)]
struct Which {
    /// Those already read too.
    #[serde(default)]
    all: bool,
    /// Only those the user takes part in or is mentioned in.
    #[serde(default)]
    participating: bool,
    #[serde(default)]
    page: u32,
    /// Only those of this repository (`owner/name`).
    repo: Option<String>,
    /// Without how each stands, to count them.
    #[serde(default)]
    brief: bool,
}

/// The last part of a URL of GitHub's API when it is a number, and the part before it.
fn numbered(url: &str) -> Option<(&str, u64)> {
    let mut parts = url.rsplit('/');
    let number = parts.next()?.parse().ok()?;
    Some((parts.next()?, number))
}

/// Where the notification `node` leads: `path` here, or `url` on GitHub.
fn leads(node: &Value, github: &str) -> (Option<String>, Option<String>) {
    let repo = node["repository"]["full_name"].as_str().unwrap_or_default();
    let subject = &node["subject"];
    let about = subject["url"].as_str().unwrap_or_default();
    // The comment it is for, by the name it has in an address.
    let latest = subject["latest_comment_url"].as_str().unwrap_or_default();
    let comment = match numbered(latest) {
        Some(("comments", id)) if latest.contains("/pulls/") => format!("#discussion_r{id}"),
        Some(("comments", id)) if latest.contains("/issues/") => format!("#issuecomment-{id}"),
        _ => String::new(),
    };
    let here = match (
        subject["type"].as_str().unwrap_or_default(),
        numbered(about),
    ) {
        ("PullRequest", Some((_, number))) => format!("/pr/{repo}/{number}{comment}"),
        ("Issue", Some((_, number))) => format!("/issue/{repo}/{number}{comment}"),
        ("Commit", _) => match about.rsplit('/').next() {
            Some(sha) if commit_ok(sha) => format!("/commit/{repo}/{sha}"),
            _ => format!("/commits/{repo}"),
        },
        ("Release", Some((_, id))) => format!("/releases/{repo}?id={id}"),
        ("CheckSuite" | "WorkflowRun", Some(("runs", id))) => format!("/run/{repo}/{id}"),
        // Of these it can be left out which one it is.
        ("Release", None) => format!("/releases/{repo}"),
        ("CheckSuite" | "WorkflowRun", _) => format!("/runs/{repo}"),
        (kind, _) => {
            let place = match kind {
                "Discussion" => "/discussions",
                "RepositoryInvitation" => "/invitations",
                kind if kind.contains("Dependabot") || kind.contains("Vulnerability") => {
                    "/security/dependabot"
                }
                _ => "",
            };
            return (None, Some(format!("{github}/{repo}{place}")));
        }
    };
    (Some(here), None)
}

/// How each of the pull requests and issues among `rows` stands, asked for at once.
async fn stand(state: &State, token: &str, rows: &mut [Value]) {
    let mut query = String::from("{");
    for (i, row) in rows.iter().enumerate() {
        let (owner, repo) =
            (row["repo"].as_str().and_then(|r| r.split_once('/'))).unwrap_or(("", ""));
        let number = row["number"].as_u64().and_then(|n| u32::try_from(n).ok());
        let (owner, repo) = (owner.to_owned(), repo.to_owned());
        let Some(number) = number else { continue };
        let named = Named {
            owner,
            repo,
            number,
        };
        if named.ok() {
            query.push_str(&format!(
                " n{i}: repository(owner: \"{}\", name: \"{}\") {{ it: issueOrPullRequest(number: {number}) {{ \
                 ... on PullRequest {{ state isDraft author {{ login avatarUrl }} }} \
                 ... on Issue {{ state stateReason author {{ login avatarUrl }} }} }} }}",
                named.owner, named.repo
            ));
        }
    }
    if query.len() == 1 {
        return;
    }
    query.push('}');
    // They are listed without it when it can not be read.
    let Ok(mut found) = github::graphql(state, token, &query, json!({})).await else {
        return;
    };
    for (i, row) in rows.iter_mut().enumerate() {
        let it = found[format!("n{i}")]["it"].take();
        for name in ["state", "isDraft", "stateReason", "author"] {
            if !it[name].is_null() {
                row[name] = it[name].clone();
            }
        }
    }
}

/// Where the notifications are at GitHub's API: all, or those of `repo` alone. None when that is
/// no name of one.
fn place(repo: Option<&str>) -> Option<String> {
    let Some(repo) = repo else {
        return Some("/notifications".to_owned());
    };
    let (owner, repo) = repo.split_once('/')?;
    let (owner, repo) = (owner.to_owned(), repo.to_owned());
    let named = Repo { owner, repo }.named();
    (named.ok()).then(|| format!("{}/notifications", named.repo_path()))
}

/// The notifications not read yet, or `all`, the latest first.
async fn listed(
    AxumState(state): AxumState<State>,
    Query(which): Query<Which>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !session.wide {
        return needs_oauth(jar);
    }
    let Some(place) = place(which.repo.as_deref()) else {
        return refused(&state, jar, github::Error::NotFound);
    };
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    // All are those done with too, unless they are left out.
    let all = match which.all {
        true => "true&is_done=false",
        false => "false",
    };
    let path = format!(
        "{place}?all={all}&participating={}&per_page={LISTED}&page={}",
        which.participating,
        which.page.max(1)
    );
    let read = match github::get(&state, &session.token, &path).await {
        Ok(read) => read,
        Err(e) => return refused(&state, jar, e),
    };
    let nodes = read.as_array().map(Vec::as_slice).unwrap_or_default();
    let row = |node: &Value| {
        let (path, url) = leads(node, &state.config.github_url);
        let subject = &node["subject"];
        let of = matches!(subject["type"].as_str(), Some("PullRequest" | "Issue"));
        let number = subject["url"].as_str().and_then(numbered).filter(|_| of);
        json!({
            "id": node["id"], "unread": node["unread"], "reason": node["reason"],
            "updatedAt": node["updated_at"], "title": subject["title"], "kind": subject["type"],
            "repo": node["repository"]["full_name"], "number": number.map(|(_, n)| n),
            "path": path, "url": url,
        })
    };
    let mut rows: Vec<Value> = nodes.iter().map(row).collect();
    if !which.brief {
        stand(&state, &session.token, &mut rows).await;
    }
    let more = nodes.len() == LISTED;
    answer(&state, jar, Ok(json!({ "rows": rows, "more": more })))
}

#[derive(Deserialize)]
struct Until {
    /// When the list was read: what came since stays unread.
    until: String,
    /// Only those of this repository (`owner/name`).
    repo: Option<String>,
}

/// Marks all notifications up to a time as read, or those of a repository.
async fn read_all(
    AxumState(state): AxumState<State>,
    Writer(SignedIn { session, jar }): Writer,
    Json(Until { until, repo }): Json<Until>,
) -> Response {
    if !session.wide {
        return needs_oauth(jar);
    }
    let plain = |c: char| c.is_ascii_digit() || "-:.TZ".contains(c);
    if !(20..=30).contains(&until.len()) || !until.chars().all(plain) {
        return bad(jar, "Not a time.");
    }
    let Some(place) = place(repo.as_deref()) else {
        return refused(&state, jar, github::Error::NotFound);
    };
    let sent = json!({ "last_read_at": until, "read": true });
    let done = github::put(&state, &session.token, &place, sent).await;
    answer(&state, jar, done.map(|_| json!({ "done": true })))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum InboxAct {
    Read,
    /// Takes it out of the inbox.
    Done,
}

async fn act(
    AxumState(state): AxumState<State>,
    Path(id): Path<u64>,
    Writer(SignedIn { session, jar }): Writer,
    Json(act): Json<InboxAct>,
) -> Response {
    if !session.wide {
        return needs_oauth(jar);
    }
    let done = act_on(&state, &session.token, id, &act).await;
    answer(&state, jar, done.map(|_| json!({ "done": true })))
}

async fn act_on(
    state: &State,
    token: &str,
    id: u64,
    act: &InboxAct,
) -> Result<Value, github::Error> {
    let path = format!("/notifications/threads/{id}");
    match act {
        InboxAct::Read => github::patch(state, token, &path, json!({})).await,
        InboxAct::Done => github::delete(state, token, &path).await,
    }
}

/// How many are taken at a time, and how many of them GitHub is asked for at once.
const SEVERAL: usize = 50;
const AT_ONCE: usize = 10;

#[derive(Deserialize)]
struct Several {
    ids: Vec<u64>,
    #[serde(flatten)]
    act: InboxAct,
}

/// Does the same to several of them, and answers which it was done to: GitHub takes them one by one.
async fn act_on_several(
    AxumState(state): AxumState<State>,
    Writer(SignedIn { session, jar }): Writer,
    Json(Several { ids, act }): Json<Several>,
) -> Response {
    if !session.wide {
        return needs_oauth(jar);
    }
    if ids.len() > SEVERAL {
        return bad(jar, "Those are too many at a time.");
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let (mut done, mut refusal) = (Vec::new(), None);
    for some in ids.chunks(AT_ONCE) {
        let asked = (some.iter()).map(|id| act_on(&state, &session.token, *id, &act));
        for (id, went) in some.iter().zip(github::together(asked).await) {
            match went {
                Ok(_) => done.push(*id),
                Err(e) => refusal = Some(e),
            }
        }
        if refusal.is_some() {
            break;
        }
    }
    match refusal {
        Some(e) if done.is_empty() => refused(&state, jar, e),
        _ => answer(&state, jar, Ok(json!({ "done": done }))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_notification_leads_to_what_it_is_about() {
        let api = "https://api.github.com/repos/o/r";
        let to = |kind: &str, url: Value, latest: Value| {
            let subject = json!({ "type": kind, "url": url, "latest_comment_url": latest });
            let node = json!({ "repository": { "full_name": "o/r" }, "subject": subject });
            let (path, url) = leads(&node, "https://github.com");
            path.or(url).unwrap()
        };
        let at = |rest: &str| json!(format!("{api}/{rest}"));
        for (kind, url, latest, expected) in [
            ("PullRequest", at("pulls/7"), at("pulls/7"), "/pr/o/r/7"),
            (
                "PullRequest",
                at("pulls/7"),
                at("issues/comments/12"),
                "/pr/o/r/7#issuecomment-12",
            ),
            (
                "PullRequest",
                at("pulls/7"),
                at("pulls/comments/13"),
                "/pr/o/r/7#discussion_r13",
            ),
            ("Issue", at("issues/8"), Value::Null, "/issue/o/r/8"),
            (
                "Commit",
                at("commits/0123456789012345678901234567890123456789"),
                Value::Null,
                "/commit/o/r/0123456789012345678901234567890123456789",
            ),
            ("Commit", Value::Null, Value::Null, "/commits/o/r"),
            (
                "Release",
                at("releases/5"),
                Value::Null,
                "/releases/o/r?id=5",
            ),
            ("Release", Value::Null, Value::Null, "/releases/o/r"),
            ("CheckSuite", Value::Null, Value::Null, "/runs/o/r"),
            ("CheckSuite", at("check-suites/6"), Value::Null, "/runs/o/r"),
            (
                "WorkflowRun",
                at("actions/runs/9"),
                Value::Null,
                "/run/o/r/9",
            ),
            (
                "Discussion",
                Value::Null,
                Value::Null,
                "https://github.com/o/r/discussions",
            ),
            (
                "RepositoryDependabotAlertsThread",
                Value::Null,
                Value::Null,
                "https://github.com/o/r/security/dependabot",
            ),
            (
                "Unheard",
                Value::Null,
                Value::Null,
                "https://github.com/o/r",
            ),
        ] {
            assert_eq!(to(kind, url, latest), expected, "{kind}");
        }
    }
}
