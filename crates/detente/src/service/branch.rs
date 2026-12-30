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
    into: Option<&str>,
    sent: Value,
    tidy: bool,
) -> Result<Value, github::Error> {
    still_into(state, token, named, into).await?;
    let (state, token, named) = (state.clone(), token.to_owned(), named.clone());
    to_the_end(async move {
        let path = format!("{}/pulls/{}/merge", named.repo_path(), named.number);
        let done = github::put(&state, &token, &path, sent).await?;
        let mut merged = json!({ "merged": done["merged"] });
        if tidy {
            let gone = delete(&state, &token, &named, true).await;
            merged["branch"] = gone.unwrap_or_else(|error| json!({ "error": told(error).2 }));
        }
        Ok(merged)
    })
    .await
}

/// Refuses when `named` is opened into another branch than `into`, the one its page showed: GitHub
/// checks only the commit that is merged.
pub async fn still_into(
    state: &State,
    token: &str,
    named: &Named,
    into: Option<&str>,
) -> Result<(), github::Error> {
    let Some(into) = into else { return Ok(()) };
    let read = github::graphql(state, token, github::INTO, named.variables()).await?;
    match read["repository"]["pullRequest"]["baseRefName"].as_str() {
        Some(now) if now == into => Ok(()),
        Some(now) => Err(github::Error::Held(format!(
            "It is opened into {now} now, not into {into}. Reload to see what it changes there."
        ))),
        None => Err(github::Error::NotFound),
    }
}

/// Makes the branch `name` for the issue `named`, from the default branch's last commit (DWEB-157).
pub async fn begin(
    state: &State,
    token: &str,
    named: &Named,
    name: &str,
) -> Result<Value, github::Error> {
    let read = github::graphql(state, token, github::BEGINNING, named.variables()).await?;
    let repo = &read["repository"];
    if repo["issue"]["id"].is_null() {
        return Err(github::Error::NotFound);
    }
    let from = &repo["defaultBranchRef"];
    if from["target"]["oid"].is_null() {
        let said = "The repository has no commit yet to begin a branch at.";
        return Err(github::Error::Held(said.to_owned()));
    }
    let variables =
        json!({ "issue": repo["issue"]["id"], "name": name, "at": from["target"]["oid"] });
    let done = github::mutate(state, token, github::BEGIN, variables).await?;
    let made = &done["createLinkedBranch"]["linkedBranch"];
    if made["ref"]["name"].is_null() {
        let said = format!("GitHub made no branch {name}: there may be one of that name.");
        return Err(github::Error::Held(said));
    }
    Ok(json!({ "ref": made["ref"], "from": from["name"] }))
}

/// Deletes the branch of `named`, merged or closed before.
pub async fn leave(state: &State, token: &str, named: &Named) -> Result<Value, github::Error> {
    let (state, token, named) = (state.clone(), token.to_owned(), named.clone());
    to_the_end(async move { delete(&state, &token, &named, false).await }).await
}

/// The pull requests `numbers` and what is said of them, by whether that is one.
fn listed(numbers: &[String], one: &str, several: &str) -> String {
    match numbers {
        [number] => format!("{number} {one}"),
        [first, second] => format!("{first} and {second} {several}"),
        [some @ .., last] => format!("{}, and {last} {several}", some.join(", ")),
        [] => several.to_owned(),
    }
}

/// Deletes the branch of a pull request, unless it is gone already, or has commits that the pull
/// request has not. GitHub closes what is opened into a branch that is deleted this way. So those
/// into the branch of one that was `merged` (just now, or before) are first opened into what it was
/// merged into, as on GitHub's own page.
async fn delete(
    state: &State,
    token: &str,
    named: &Named,
    merged: bool,
) -> Result<Value, github::Error> {
    let held = |said: String| Err(github::Error::Held(said));
    let mut read = github::graphql(state, token, github::BRANCH, named.variables()).await?;
    let pull = read["repository"]["pullRequest"].take();
    if pull.is_null() {
        return Err(github::Error::NotFound);
    }
    if pull["isCrossRepository"] == true {
        return held("The branch is in another repository.".into());
    }
    let merged = merged || pull["state"] == "MERGED";
    if !merged && pull["state"] == "OPEN" {
        return held(format!("#{} is still open.", named.number));
    }
    // What is pushed once it is merged or closed is not in the pull request, and would be lost.
    let (last, tip) = (&pull["headRefOid"], &pull["headRef"]["target"]["oid"]);
    if !last.is_null() && !tip.is_null() && last != tip {
        let since = if merged { "the merge" } else { "it was closed" };
        return held(format!(
            "The branch has commits pushed since {since}: delete it on GitHub if they can go."
        ));
    }
    // One of a stack is merged into what the stack is.
    let into = &pull["stackEntry"]["stack"]["baseRefName"];
    let into = into.as_str().or(pull["baseRefName"].as_str());
    let into = into.unwrap_or_default();
    let mut moved = Vec::new();
    let id = &pull["headRef"]["id"];
    if !id.is_null() {
        let to = merged.then_some(into);
        let mut done = clear(state, token, named, &pull["headRefName"], to, &mut moved).await;
        if done.is_ok() {
            let gone = github::mutate(state, token, github::DELETE_REF, json!({ "id": id }));
            done = gone.await.map(|_| ());
        }
        match done {
            // What was done until then stays so, and is said with what went wrong.
            Err(error) if !moved.is_empty() => {
                let are = |are: &str| format!("{are} now opened into {into}.");
                let done = listed(&moved, &are("is"), &are("are"));
                return held(format!("{done} {}", told(error).2));
            }
            done => done?,
        }
    }
    Ok(json!({ "deleted": true, "moved": moved, "into": into }))
}

/// Opens what is opened into `branch` into `to` instead, one after the other, which are then
/// `moved`. Refused, with why, where one can not be, or there is no such branch and there are some.
async fn clear(
    state: &State,
    token: &str,
    named: &Named,
    branch: &Value,
    to: Option<&str>,
    moved: &mut Vec<String>,
) -> Result<(), github::Error> {
    let held = |said: String| Err(github::Error::Held(said));
    let name = branch.as_str().unwrap_or_default();
    let of = json!({ "owner": named.owner, "name": named.repo, "branch": branch });
    let read = github::graphql(state, token, github::ON_BRANCH, of).await?;
    let on = &read["repository"]["pullRequests"];
    // Not known is not none: they would be closed.
    let Some(others) = on["nodes"].as_array() else {
        return held(format!("What is opened into {name} could not be read."));
    };
    if on["totalCount"].as_u64() > Some(others.len() as u64) {
        let many = others.len();
        return held(format!(
            "More than {many} pull requests are opened into {name}."
        ));
    }
    let numbers = others.iter().map(|other| format!("#{}", other["number"]));
    let Some(to) = to else {
        let numbers: Vec<String> = numbers.collect();
        let closes = |are: &str, them: &str| {
            format!("{are} opened into {name}: GitHub closes {them} when that is deleted.")
        };
        return match numbers.is_empty() {
            true => Ok(()),
            false => held(listed(
                &numbers,
                &closes("is", "it"),
                &closes("are", "them"),
            )),
        };
    };
    for (other, number) in others.iter().zip(numbers) {
        let sent = json!({ "id": other["id"], "base": to });
        match github::mutate(state, token, github::SET_BASE, sent).await {
            Ok(_) => moved.push(number),
            Err(error) => {
                let why = told(error).2;
                return held(format!("{number} could not be opened into {to}: {why}"));
            }
        }
    }
    Ok(())
}
