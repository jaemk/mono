//! Opening a pull request from a branch (DWEB-80).

use super::*;

pub fn routes() -> Router<State> {
    Router::new()
        .route("/{owner}/{repo}/pull/new/{*branch}", get(github_new_path))
        .route("/api/repo/{owner}/{repo}/branches", get(branches))
        .route("/api/repo/{owner}/{repo}/pushed", get(pushed))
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

fn list(of: &Value) -> Vec<Value> {
    of.as_array().cloned().unwrap_or_default()
}

/// A repository's branches, the one committed to last first, each with the number of the pull
/// request open from it, or of the one that merged all it has; the default one; and what a pull
/// request's description starts with.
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
        let pulls = list(&read["pullRequests"]["nodes"]);
        let merged = list(&read["merged"]["nodes"]);
        let row = |branch: &Value| {
            let commit = &branch["target"];
            let of =
                |p: &&Value| p["headRefName"] == branch["name"] && p["isCrossRepository"] == false;
            // One with commits since is as good as new.
            let whole = |p: &&Value| of(p) && p["headRefOid"] == commit["oid"];
            let pull = pulls.iter().find(of);
            let merged = merged.iter().find(whole).filter(|_| pull.is_none());
            let author = &commit["author"];
            let row = json!({
                "name": branch["name"], "date": commit["committedDate"],
                "message": commit["messageHeadline"],
                "author": author["user"]["login"].as_str().or(author["name"].as_str()),
                "pull": pull.map(|p| &p["number"]), "merged": merged.map(|p| &p["number"]),
            });
            pictured(row, &author["user"]["avatarUrl"])
        };
        let (branches, more) = github::branches(read);
        let mut rows: Vec<Value> = branches.iter().map(row).collect();
        // Times of one form and zone, so their text sorts as they do.
        let date = |row: &Value| row["date"].as_str().unwrap_or_default().to_owned();
        rows.sort_by_key(|row| std::cmp::Reverse(date(row)));
        let templates: Vec<Value> = (list(&read["pullRequestTemplates"]).iter())
            .filter_map(template)
            .collect();
        // The others are chosen, or named by a link.
        let usual = templates.iter().find(|t| {
            let file = t["filename"].as_str().unwrap_or_default().to_lowercase();
            file.starts_with("pull_request_template.")
        });
        Ok(json!({
            "base": read["defaultBranchRef"]["name"], "branches": rows,
            "more": more,
            "template": usual.map(|t| &t["body"]), "templates": templates,
        }))
    });
    answer(&state, jar, found)
}

/// How many of the branches pushed to last are looked at.
const PUSHED: usize = 5;

/// The branch the reader pushed to last, when, in the last day, of those with commits no pull
/// request has; null when there is none (DWEB-124).
async fn pushed(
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
    let (at, by) = (named.repo_path(), segment(&session.login));
    let path = format!("{at}/activity?actor={by}&time_period=day&per_page=50");
    let done = match github::get(&state, &session.token, &path).await {
        Ok(done) => done,
        Err(e) => return refused(&state, jar, e),
    };
    let mut pushes: Vec<(String, Value)> = Vec::new();
    for mut push in list(&done) {
        let kind = push["activity_type"].as_str().unwrap_or_default();
        let kept = ["branch_creation", "push", "force_push"].contains(&kind);
        let name = push["ref"].as_str().filter(|_| kept);
        let Some(name) = name.and_then(|name| name.strip_prefix("refs/heads/")) else {
            continue;
        };
        if !pushes.iter().any(|(other, _)| other == name) {
            pushes.push((name.to_owned(), push["timestamp"].take()));
        }
    }
    pushes.truncate(PUSHED);
    if pushes.is_empty() {
        return answer(&state, jar, Ok(Value::Null));
    }
    let mut variables = json!({ "owner": named.owner, "name": named.repo });
    for (n, (name, _)) in pushes.iter().enumerate() {
        variables[format!("b{n}")] = name.as_str().into();
    }
    let query = github::pushed(pushes.len());
    let read = github::graphql(&state, &session.token, &query, variables).await;
    let found = read.map(|read| {
        let read = &read["repository"];
        let base = &read["defaultBranchRef"];
        let fresh = pushes.iter().enumerate().find(|(n, (name, _))| {
            // Null when the branch is gone.
            let now = &base[format!("c{n}")];
            let has = |p: &Value| {
                p["isCrossRepository"] == false
                    && (p["state"] == "OPEN" || p["headRefOid"] == now["headTarget"]["oid"])
            };
            base["name"] != name.as_str()
                && now["aheadBy"].as_u64().is_some_and(|ahead| ahead > 0)
                && !list(&read[format!("p{n}")]["nodes"]).iter().any(has)
        });
        json!(fresh.map(|(_, (name, at))| json!({ "name": name, "at": at })))
    });
    answer(&state, jar, found)
}

/// A pull request template as the page offers it: named by its file's name, "Bug fix" of
/// `bug_fix.md`. None when it says nothing.
fn template(of: &Value) -> Option<Value> {
    let body = of["body"].as_str().filter(|body| !body.trim().is_empty())?;
    let file = of["filename"].as_str().unwrap_or("pull_request_template");
    let stem = file.rsplit_once('.').map_or(file, |(stem, _)| stem);
    let words = stem.to_lowercase().replace(['-', '_'], " ");
    let own = words
        .strip_suffix("pull request template")
        .unwrap_or(&words)
        .trim();
    let name = match own.chars().next() {
        Some(first) => format!("{}{}", first.to_uppercase(), &own[first.len_utf8()..]),
        None => "Template".to_owned(),
    };
    Some(json!({ "name": name, "filename": file, "body": body }))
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
