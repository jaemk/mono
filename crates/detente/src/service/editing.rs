//! Changing a file and committing that (DWEB-92).

use super::past::{moved, ref_and_path};
use super::*;

pub fn routes() -> Router<State> {
    Router::new()
        .route("/{owner}/{repo}/edit/{*rest}", get(github_edit_path))
        .route("/api/repo/{owner}/{repo}/edit", post(edited))
}

/// GitHub's own path to change a file, as when only the host of the link is changed.
async fn github_edit_path(Path((owner, repo, rest)): Path<(String, String, String)>) -> Response {
    let query = ref_and_path(&rest).map(|query| format!("{query}&edit=1"));
    moved("code", Repo { owner, repo }, query)
}

#[derive(Deserialize)]
struct Edited {
    branch: String,
    path: String,
    /// The file's blob when it was read.
    was: String,
    text: String,
    message: String,
    /// The branch to make from `branch` for the commit, in place of committing to that.
    #[serde(default)]
    to: Option<String>,
}

/// Commits a file's new text to a branch, or to one made from it, while the file is still what
/// was read. Other files may have changed since: the commit goes on the branch as it now is.
async fn edited(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Writer(SignedIn { session, jar }): Writer,
    Json(new): Json<Edited>,
) -> Response {
    let named = repo.named();
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let to = new.to.as_deref();
    if ref_path(&new.branch).is_none() || to.is_some_and(|to| ref_path(to).is_none()) {
        return bad(jar, "That is not a branch.");
    }
    if url_path(&new.path).is_none() || !commit_ok(&new.was) {
        return bad(jar, "Not a file of this repository.");
    }
    if new.text.len() as u64 > SHOWN {
        return bad(jar, "The file is too large to change here.");
    }
    let message = new.message.trim();
    if !title_ok(message) {
        return bad(jar, "A commit's message is one line here.");
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let token = &session.token;
    let from = format!("refs/heads/{}", new.branch);
    let variables = json!({
        "owner": named.owner, "name": named.repo, "branch": from,
        "file": format!("{from}:{}", new.path),
    });
    let now = match github::graphql(&state, token, github::FILE_NOW, variables).await {
        Ok(now) => now,
        Err(e) => return refused(&state, jar, e),
    };
    let now = &now["repository"];
    let Some(head) = now["ref"]["target"]["oid"].as_str() else {
        return bad(jar, "The branch is gone.");
    };
    if now["object"]["oid"].as_str() != Some(new.was.as_str()) {
        let said = "The file was changed since you opened it. Refresh to see it.";
        let said = Json(json!({ "error": said }));
        return (StatusCode::CONFLICT, jar, said).into_response();
    }
    let mut made = None;
    if let Some(to) = to {
        let sent = json!({ "ref": format!("refs/heads/{to}"), "sha": head });
        let path = format!("{}/git/refs", named.repo_path());
        match github::post(&state, token, &path, sent).await {
            Ok(done) => made = done["node_id"].as_str().map(str::to_owned),
            Err(e) => return refused(&state, jar, e),
        }
    }
    let variables = json!({
        "repo": format!("{}/{}", named.owner, named.repo), "branch": to.unwrap_or(&new.branch),
        "headline": message, "head": head,
        "files": [{ "path": new.path, "contents": STANDARD.encode(&new.text) }],
    });
    let done = github::mutate(&state, token, github::COMMIT, variables).await;
    if let (Err(_), Some(id)) = (&done, made) {
        // The branch was for the commit alone. What went wrong with that is what is said.
        let _ = github::mutate(&state, token, github::DELETE_REF, json!({ "id": id })).await;
    }
    let commit = |d: Value| json!({ "commit": d["createCommitOnBranch"]["commit"]["oid"] });
    answer(&state, jar, done.map(commit))
}
