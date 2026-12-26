//! Changing a file and committing that (DWEB-92), also making, renaming, and deleting one (DWEB-136).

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

/// The mode of a file that is neither a program nor a link, which a new one gets.
const PLAIN: u32 = 0o100644;

#[derive(Deserialize)]
struct Edited {
    branch: String,
    path: String,
    /// The path it had, when it is renamed.
    #[serde(default)]
    from: Option<String>,
    /// The file's blob when it was read, which one that is made has none of.
    #[serde(default)]
    was: Option<String>,
    /// Its text, which one that is deleted has none of.
    #[serde(default)]
    text: Option<String>,
    message: String,
    /// The branch to make from `branch` for the commit, in place of committing to that.
    #[serde(default)]
    to: Option<String>,
}

/// Commits what is done to a file to a branch, or to one made from it, while the file is still what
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
    let from = new.from.as_deref();
    let read = from.unwrap_or(&new.path);
    if url_path(&new.path).is_none() || url_path(read).is_none() {
        return bad(jar, "No file can have that name.");
    }
    let does = match (&new.was, &new.text) {
        (Some(was), Some(_)) => commit_ok(was),
        (Some(was), None) => commit_ok(was) && from.is_none(),
        (None, text) => text.is_some() && from.is_none(),
    };
    if !does {
        return bad(jar, "Not a change of a file.");
    }
    if new
        .text
        .as_ref()
        .is_some_and(|text| text.len() as u64 > SHOWN)
    {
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
    let variables = json!({
        "owner": named.owner, "name": named.repo, "branch": format!("refs/heads/{}", new.branch),
        "from": read, "to": new.path,
    });
    let now = match github::graphql(&state, token, github::FILE_NOW, variables).await {
        Ok(now) => now,
        Err(e) => return refused(&state, jar, e),
    };
    let now = &now["repository"]["ref"]["target"];
    let Some(head) = now["oid"].as_str() else {
        return bad(jar, "The branch is gone.");
    };
    let conflict = |said: &str| (StatusCode::CONFLICT, Json(json!({ "error": said })));
    if new.was.is_some() && now["from"]["oid"].as_str() != new.was.as_deref() {
        let said = conflict("The file was changed since you opened it. Refresh to see it.");
        return (jar, said).into_response();
    }
    if (new.was.is_none() || from.is_some()) && !now["to"].is_null() {
        let said = conflict("There is a file or a directory of that name already.");
        return (jar, said).into_response();
    }
    if from.is_some() && now["from"]["mode"] != PLAIN {
        let said =
            "This is a program or a link, which it would not stay here: rename it on GitHub.";
        return bad(jar, said);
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
    let written = |text| json!({ "path": new.path, "contents": STANDARD.encode(text) });
    let gone = from.or(new.text.is_none().then_some(&new.path));
    let variables = json!({
        "repo": format!("{}/{}", named.owner, named.repo), "branch": to.unwrap_or(&new.branch),
        "headline": message, "head": head,
        "files": new.text.iter().map(written).collect::<Vec<_>>(),
        "gone": gone.iter().map(|path| json!({ "path": path })).collect::<Vec<_>>(),
    });
    let done = github::mutate(&state, token, github::COMMIT, variables).await;
    if let (Err(_), Some(id)) = (&done, made) {
        // The branch was for the commit alone. What went wrong with that is what is said.
        let _ = github::mutate(&state, token, github::DELETE_REF, json!({ "id": id })).await;
    }
    let commit = |d: Value| json!({ "commit": d["createCommitOnBranch"]["commit"]["oid"] });
    answer(&state, jar, done.map(commit))
}
