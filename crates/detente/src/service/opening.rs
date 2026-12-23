//! Opening a pull request from a branch (DWEB-80).

use super::*;

pub fn routes() -> Router<State> {
    Router::new()
        .route("/{owner}/{repo}/pull/new/{*branch}", get(github_new_path))
        .route("/api/repo/{owner}/{repo}/branches", get(branches))
        .route("/api/repo/{owner}/{repo}/pull", post(open))
}

/// The path git prints when a branch is pushed, as when only the host of the link is changed.
async fn github_new_path(Path((owner, repo, branch)): Path<(String, String, String)>) -> Response {
    let named = Repo { owner, repo }.named();
    match named.ok() && end_path(&branch).is_some() {
        true => {
            let (owner, repo, head) = (&named.owner, &named.repo, segment(&branch));
            Redirect::to(&format!("/pr/{owner}/{repo}/new?head={head}")).into_response()
        }
        false => StatusCode::NOT_FOUND.into_response(),
    }
}

/// A repository's branches, the one committed to last first, each with the number of the pull
/// request open from it; the default one; and what a pull request's description starts with.
async fn branches(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = repo.named();
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let variables = json!({ "owner": named.owner, "name": named.repo });
    let read = github::graphql(&state, &session.token, github::BRANCHES, variables).await;
    let found = read.and_then(|read| {
        let read = &read["repository"];
        if read.is_null() {
            return Err(github::Error::NotFound);
        }
        let list = |of: &Value| of.as_array().cloned().unwrap_or_default();
        let pulls = list(&read["pullRequests"]["nodes"]);
        let row = |branch: &Value| {
            let of =
                |p: &&Value| p["headRefName"] == branch["name"] && p["isCrossRepository"] == false;
            let commit = &branch["target"];
            let author = &commit["author"];
            let row = json!({
                "name": branch["name"], "date": commit["committedDate"],
                "message": commit["messageHeadline"],
                "author": author["user"]["login"].as_str().or(author["name"].as_str()),
                "pull": pulls.iter().find(of).map(|p| &p["number"]),
            });
            pictured(row, &author["user"]["avatarUrl"])
        };
        let mut rows: Vec<Value> = list(&read["refs"]["nodes"]).iter().map(row).collect();
        // Times of one form and zone, so their text sorts as they do.
        let date = |row: &Value| row["date"].as_str().unwrap_or_default().to_owned();
        rows.sort_by_key(|row| std::cmp::Reverse(date(row)));
        let templates = list(&read["pullRequestTemplates"]);
        // The others are those a link has to name.
        let usual = templates.iter().find(|t| {
            let name = t["filename"].as_str().unwrap_or_default().to_lowercase();
            name.starts_with("pull_request_template.")
        });
        Ok(json!({
            "base": read["defaultBranchRef"]["name"], "branches": rows,
            "more": read["refs"]["totalCount"].as_u64() > Some(100),
            "template": usual.map(|t| &t["body"]),
        }))
    });
    answer(&state, jar, found)
}

#[derive(Deserialize)]
struct NewPull {
    title: String,
    #[serde(default)]
    body: String,
    head: String,
    base: String,
    #[serde(default)]
    draft: bool,
}

async fn open(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Writer(SignedIn { session, jar }): Writer,
    Json(new): Json<NewPull>,
) -> Response {
    let named = repo.named();
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let title = new.title.trim();
    if !title_ok(title) {
        return bad(jar, "A title is one line.");
    }
    if new.body.chars().count() > LONGEST {
        return bad(jar, "The description is too long.");
    }
    if end_path(&new.head).is_none() || ref_path(&new.base).is_none() {
        return bad(jar, "That is not a branch.");
    }
    let sent = json!({
        "title": title, "body": new.body, "head": new.head, "base": new.base, "draft": new.draft,
    });
    let path = format!("{}/pulls", named.repo_path());
    let done = github::post(&state, &session.token, &path, sent).await;
    answer(&state, jar, done.map(|d| json!({ "number": d["number"] })))
}
