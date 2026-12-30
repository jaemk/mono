//! What came before in a repository: the commits of a branch, directory, or file, who last changed
//! each line of a file, what a commit is of, and the releases (DWEB-57, DWEB-77 to DWEB-79).

use super::*;

/// How many commits, and how many releases, are listed at once.
const COMMITS: usize = 30;
const RELEASES: usize = 10;

pub fn routes() -> Router<State> {
    Router::new()
        .route("/commits/{owner}/{repo}", get(index))
        .route("/releases/{owner}/{repo}", get(index))
        .route("/branches/{owner}/{repo}", get(index))
        .route("/{owner}/{repo}/branches", get(github_branches_path))
        .route("/{owner}/{repo}/tags", get(github_releases_path))
        .route("/{owner}/{repo}/commits", get(github_commits_path))
        .route("/commit/{owner}/{repo}", get(github_commits_path))
        .route("/{owner}/{repo}/commits/{*rest}", get(github_history_path))
        .route("/{owner}/{repo}/blame/{*rest}", get(github_blame_path))
        .route("/{owner}/{repo}/releases", get(github_releases_path))
        .route(
            "/{owner}/{repo}/releases/tag/{*tag}",
            get(github_release_path),
        )
        .route("/api/repo/{owner}/{repo}/history", get(history))
        .route("/api/repo/{owner}/{repo}/blame", get(blame))
        .route("/api/repo/{owner}/{repo}/commit/{sha}", get(commit))
        .route(
            "/api/repo/{owner}/{repo}/commit/{sha}/comment",
            post(comment),
        )
        .route("/api/repo/{owner}/{repo}/releases", get(releases))
}

/// GitHub's own paths of these, as when only the host of a link is changed: `at` of `repo` with
/// what `query` says, or not found without it.
pub(super) fn moved(at: &str, repo: Repo, query: Option<String>) -> Response {
    match (repo.named().ok(), query) {
        (true, Some(query)) => {
            Redirect::to(&format!("/{at}/{}/{}{query}", repo.owner, repo.repo)).into_response()
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

/// A ref without a slash and the path after it, as in GitHub's paths, as a query.
pub(super) fn ref_and_path(rest: &str) -> Option<String> {
    let (at, path) = rest.split_once('/').unwrap_or((rest, ""));
    let at = ref_path(at)?;
    Some(match path.trim_matches('/') {
        "" => format!("?ref={at}"),
        path => format!("?ref={at}&path={}", encoded(path)),
    })
}

type Rest = Path<(String, String, String)>;

async fn github_commits_path(Path(repo): Path<Repo>) -> Response {
    moved("commits", repo, Some(String::new()))
}

async fn github_branches_path(Path(repo): Path<Repo>) -> Response {
    moved("branches", repo, Some(String::new()))
}

async fn github_history_path(Path((owner, repo, rest)): Rest) -> Response {
    moved("commits", Repo { owner, repo }, ref_and_path(&rest))
}

async fn github_blame_path(Path((owner, repo, rest)): Rest) -> Response {
    let query = ref_and_path(&rest).map(|query| format!("{query}&blame=1"));
    moved("code", Repo { owner, repo }, query)
}

async fn github_releases_path(Path(repo): Path<Repo>) -> Response {
    moved("releases", repo, Some(String::new()))
}

async fn github_release_path(Path((owner, repo, tag)): Rest) -> Response {
    let query = ref_path(&tag).map(|_| format!("?tag={}", encoded(&tag)));
    moved("releases", Repo { owner, repo }, query)
}

/// What is asked of the past: at a ref (else the default branch) and of a path, or by a tag, and
/// which page of it.
#[derive(Deserialize)]
struct Of {
    #[serde(rename = "ref")]
    at: Option<String>,
    #[serde(default)]
    path: String,
    tag: Option<String>,
    /// The release a notification is of.
    id: Option<u64>,
    #[serde(default = "first")]
    page: u32,
}

fn first() -> u32 {
    1
}

/// `rows` of what GitHub listed, and whether there may be more of them after the `most` asked for.
fn page_of(read: &Value, most: usize, row: impl Fn(&Value) -> Value) -> Value {
    let listed = read.as_array().map(Vec::as_slice).unwrap_or_default();
    json!({ "rows": listed.iter().map(row).collect::<Vec<_>>(), "more": listed.len() == most })
}

/// The commits of a ref, or those of it that changed a path, the latest first (DWEB-77).
async fn history(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Query(of): Query<Of>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = repo.named();
    let at = match &of.at {
        Some(at) => ref_path(at).map(|at| format!("&sha={at}")),
        None => Some(String::new()),
    };
    let (Some(at), true) = (at, named.ok()) else {
        return refused(&state, jar, github::Error::NotFound);
    };
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let path = match of.path.trim_matches('/') {
        "" => String::new(),
        path => format!("&path={}", encoded(path)),
    };
    let page = of.page.max(1);
    let path = format!(
        "{}/commits?per_page={COMMITS}&page={page}{path}{at}",
        named.repo_path()
    );
    let read = github::get(&state, &session.token, &path).await;
    answer(
        &state,
        jar,
        read.map(|read| page_of(&read, COMMITS, commit_row)),
    )
}

/// The commit that last changed each run of a file's lines (DWEB-78).
async fn blame(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Query(of): Query<Of>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = repo.named();
    let at = of.at.as_deref().unwrap_or("HEAD");
    if !named.ok() || ref_path(at).is_none() {
        return refused(&state, jar, github::Error::NotFound);
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let variables = json!({
        "owner": named.owner, "name": named.repo, "at": at, "path": of.path.trim_matches('/'),
    });
    let read = github::graphql(&state, &session.token, github::BLAME, variables).await;
    let found = read.and_then(|read| {
        let ranges = read["repository"]["object"]["blame"]["ranges"].as_array();
        let row = |range: &Value| {
            let commit = &range["commit"];
            let author = &commit["author"];
            let row = json!({
                "from": range["startingLine"], "to": range["endingLine"], "sha": commit["oid"],
                "message": commit["messageHeadline"], "date": commit["committedDate"],
                "author": author["user"]["login"].as_str().or(author["name"].as_str()),
                "before": commit["parents"]["nodes"][0]["oid"],
            });
            pictured(row, &author["user"]["avatarUrl"])
        };
        match ranges {
            Some(ranges) => Ok(Value::Array(ranges.iter().map(row).collect())),
            None => Err(github::Error::NotFound),
        }
    });
    answer(&state, jar, found)
}

/// The pull requests of the repository a commit is of, and the state of its checks (DWEB-57).
async fn commit(
    AxumState(state): AxumState<State>,
    Path((owner, repo, sha)): Rest,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = Repo { owner, repo }.named();
    if !named.ok() || !sha_ok(&sha) {
        return refused(&state, jar, github::Error::NotFound);
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let variables = json!({ "owner": named.owner, "name": named.repo, "at": sha });
    let query = format!("{}{}", github::COMMIT_OF, github::SAID);
    let read = github::graphql(&state, &session.token, &query, variables).await;
    let here = format!("{}/{}", named.owner, named.repo);
    let found = read.map(|read| {
        let of = &read["repository"]["object"];
        let pulls = of["associatedPullRequests"]["nodes"].as_array();
        // A fork's own are of numbers that are others here.
        let ours = |pull: &&Value| {
            let name = pull["baseRepository"]["nameWithOwner"].as_str();
            name.is_some_and(|name| name.eq_ignore_ascii_case(&here))
        };
        let row =
            |p: &Value| json!({ "number": p["number"], "title": p["title"], "state": p["state"] });
        json!({
            "checks": of["statusCheckRollup"]["state"],
            "pulls": pulls.into_iter().flatten().filter(ours).map(row).collect::<Vec<_>>(),
            "comments": of["comments"],
        })
    });
    answer(&state, jar, found)
}

/// A comment on a commit (DWEB-156).
async fn comment(
    AxumState(state): AxumState<State>,
    Path((owner, repo, sha)): Rest,
    Writer(SignedIn { session, jar }): Writer,
    Json(text): Json<Text>,
) -> Response {
    let named = Repo { owner, repo }.named();
    if !named.ok() || !sha_ok(&sha) {
        return refused(&state, jar, github::Error::NotFound);
    }
    if !text_ok(&text.body) {
        return bad(jar, "Write something first.");
    }
    let path = format!("{}/commits/{sha}/comments", named.repo_path());
    let sent = json!({ "body": text.body });
    let posted = github::post(&state, &session.token, &path, sent).await;
    answer(&state, jar, posted.map(comment_of))
}

/// Where GitHub has the comment `id` on a commit, and what it says.
async fn comment_at(
    state: &State,
    token: &str,
    id: &str,
) -> Result<(String, Value), github::Error> {
    if !id_ok(id) {
        return Err(github::Error::NotFound);
    }
    let read = github::graphql(state, token, github::COMMIT_COMMENT, json!({ "id": id })).await?;
    let node = &read["node"];
    let repo = node["repository"]["nameWithOwner"].as_str();
    match repo.zip(node["databaseId"].as_u64()) {
        Some((repo, number)) => Ok((
            format!("/repos/{repo}/comments/{number}"),
            node["body"].clone(),
        )),
        None => Err(github::Error::NotFound),
    }
}

/// Edits the comment `id` on a commit, unless it says something else than it `was`.
pub async fn edit_comment(
    state: &State,
    session: Session,
    jar: CookieJar,
    id: &str,
    body: &str,
    was: &Option<String>,
) -> Response {
    if !text_ok(body) {
        return bad(jar, "Write something first.");
    }
    let path = match comment_at(state, &session.token, id).await {
        Ok((path, now)) if still(was, &now) => path,
        Ok(_) => return edited_since(jar),
        Err(e) => return refused(state, jar, e),
    };
    let done = github::patch(state, &session.token, &path, json!({ "body": body })).await;
    let done = done.map(|d| json!({ "body": d["body"], "bodyHTML": d["body_html"] }));
    answer(state, jar, done)
}

/// Deletes the comment `id` on a commit.
pub async fn delete_comment(state: &State, token: &str, id: &str) -> Result<Value, github::Error> {
    let (path, _) = comment_at(state, token, id).await?;
    let done = github::delete(state, token, &path).await;
    done.map(|_| json!({ "deleted": true }))
}

fn release_row(release: &Value) -> Value {
    let assets = release["assets"].as_array().into_iter().flatten();
    let asset = |a: &Value| {
        json!({
            "name": a["name"], "size": a["size"], "downloads": a["download_count"],
            "url": a["browser_download_url"],
        })
    };
    let row = json!({
        "tag": release["tag_name"], "name": release["name"], "isDraft": release["draft"],
        "isPrerelease": release["prerelease"], "bodyHTML": release["body_html"],
        "author": release["author"]["login"], "url": release["html_url"],
        "date": release["published_at"].as_str().or(release["created_at"].as_str()),
        "assets": assets.map(asset).collect::<Vec<_>>(),
    });
    pictured(row, &release["author"]["avatar_url"])
}

/// A repository's releases, the latest first, or the one of a tag or an id (DWEB-79).
async fn releases(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Query(of): Query<Of>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = repo.named();
    let which = match (&of.tag, of.id) {
        (Some(tag), _) => {
            (ref_path(tag).and_then(|_| segment(tag))).map(|tag| format!("/tags/{tag}"))
        }
        (None, Some(id)) => Some(format!("/{id}")),
        (None, None) => Some(format!("?per_page={RELEASES}&page={}", of.page.max(1))),
    };
    let (Some(which), true) = (which, named.ok()) else {
        return refused(&state, jar, github::Error::NotFound);
    };
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let path = format!("{}/releases{which}", named.repo_path());
    let read = github::get_drawn(&state, &session.token, &path).await;
    let one = of.tag.is_some() || of.id.is_some();
    let found = read.map(|read| match one {
        true => json!({ "rows": [release_row(&read)], "more": false }),
        false => page_of(&read, RELEASES, release_row),
    });
    answer(&state, jar, found)
}
