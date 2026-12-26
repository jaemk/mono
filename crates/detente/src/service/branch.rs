//! Merging a pull request, and the branch it leaves behind (DWEB-28).

use std::future::Future;

use super::*;

/// Does `work` to its end, also when the browser that asked for it goes away meanwhile: the
/// request is dropped then, with what is in it.
async fn to_the_end<T: Send + 'static>(
    work: impl Future<Output = Result<T, github::Error>> + Send + 'static,
) -> Result<T, github::Error> {
    let done = tokio::spawn(work).await;
    done.unwrap_or_else(|e| Err(github::Error::Failed(format!("what was begun: {e}"))))
}

/// Merges `named` as `sent` to GitHub says, and then deletes its branch if it is to go too
/// (`tidy`): `branch` says how that went, as the merge stands either way.
pub async fn merge(
    state: &State,
    token: &str,
    named: &Named,
    sent: Value,
    tidy: bool,
) -> Result<Value, github::Error> {
    let (state, token, named) = (state.clone(), token.to_owned(), named.clone());
    to_the_end(async move {
        let path = format!("{}/pulls/{}/merge", named.repo_path(), named.number);
        let done = github::put(&state, &token, &path, sent).await?;
        let mut merged = json!({ "merged": done["merged"] });
        if tidy {
            let gone = delete(&state, &token, &named).await;
            merged["branch"] = gone.unwrap_or_else(|error| json!({ "error": told(error).2 }));
        }
        Ok(merged)
    })
    .await
}

/// Deletes the branch of a pull request, unless it is gone already.
async fn delete(state: &State, token: &str, named: &Named) -> Result<Value, github::Error> {
    let mut read = github::graphql(state, token, github::BRANCH, named.variables()).await?;
    let pull = read["repository"]["pullRequest"].take();
    if pull.is_null() {
        return Err(github::Error::NotFound);
    }
    if pull["isCrossRepository"] == true {
        let said = "The branch is in another repository.";
        return Err(github::Error::Held(said.into()));
    }
    let id = &pull["headRef"]["id"];
    if !id.is_null() {
        github::mutate(state, token, github::DELETE_REF, json!({ "id": id })).await?;
    }
    Ok(json!({ "deleted": true }))
}
