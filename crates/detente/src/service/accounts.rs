//! A person's or an organization's page, and finding repositories (DWEB-96).

use super::*;

pub fn routes() -> Router<State> {
    Router::new()
        // The names are the ones of the paths these are beside.
        .route("/{owner}", get(github_account_path))
        .route("/user/{login}", get(index))
        .route("/api/user/{login}", get(account))
        .route("/api/repositories", get(repositories))
}

/// Whether GitHub could have given `login`: it goes in its URLs. One given by a company's own
/// sign in has an underscore.
fn login_ok(login: &str) -> bool {
    let plain = |c: char| c.is_ascii_alphanumeric() || "-_".contains(c);
    !login.is_empty() && login.len() <= 100 && !login.starts_with('-') && login.chars().all(plain)
}

/// An account's GitHub path, as when only the host of its link is changed.
async fn github_account_path(Path(login): Path<String>) -> Response {
    match login_ok(&login) {
        true => Redirect::to(&format!("/user/{login}")).into_response(),
        false => StatusCode::NOT_FOUND.into_response(),
    }
}

#[derive(Deserialize)]
struct After {
    /// Where the repositories before these ended, as an earlier answer said.
    after: Option<String>,
}

/// Who `login` is, and their own repositories, the one pushed to last first.
async fn account(
    AxumState(state): AxumState<State>,
    Path(login): Path<String>,
    Query(After { after }): Query<After>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !login_ok(&login) {
        return refused(&state, jar, github::Error::NotFound);
    }
    if after.as_deref().is_some_and(|after| !cursor_ok(after)) {
        return bad(jar, "Not a place in the list.");
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let query = format!("{}{}", github::ACCOUNT, github::REPOSITORY_ROW);
    let variables = json!({ "login": login, "after": after });
    let read = github::graphql(&state, &session.token, &query, variables).await;
    let found = read.and_then(|mut read| match read["account"].take() {
        Value::Null => Err(github::Error::NotFound),
        account => Ok(account),
    });
    answer(&state, jar, found)
}

/// Repositories found by GitHub's search, with its qualifiers.
async fn repositories(
    AxumState(state): AxumState<State>,
    Query(Search { q, after, .. }): Query<Search>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if q.trim().is_empty() || q.chars().count() > 256 {
        return bad(jar, "Search for something.");
    }
    if after.as_deref().is_some_and(|after| !cursor_ok(after)) {
        return bad(jar, "Not a place in the results.");
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    // Of one account's a fork is as good a find as any, which GitHub leaves out unless asked.
    let of_one = (q.split_whitespace()).any(|w| w.starts_with("user:") || w.starts_with("org:"));
    let found = match of_one && !q.contains("fork:") {
        true => format!("{q} fork:true"),
        false => q,
    };
    let query = format!("{}{}", github::SEARCH_REPOSITORIES, github::REPOSITORY_ROW);
    let variables = json!({ "repositories": found, "after": after });
    let read = github::graphql(&state, &session.token, &query, variables).await;
    answer(&state, jar, read)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logins_are_ones_github_gives() {
        for login in ["ann", "x-1", "ann_acme", "0"] {
            assert!(login_ok(login), "{login}");
        }
        for login in ["", "-a", "a.b", "robots.txt", "a/b", "dependabot[bot]", "é"] {
            assert!(!login_ok(login), "{login}");
        }
        assert!(!login_ok(&"a".repeat(101)));
    }
}
