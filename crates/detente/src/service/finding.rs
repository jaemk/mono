//! Finding words in a repository's code (DWEB-85).

use super::*;

pub fn routes() -> Router<State> {
    Router::new().route("/api/repo/{owner}/{repo}/find", get(find))
}

/// How many files are read at a time, and how many GitHub gives of a search at most.
const FILES: u64 = 30;
const MOST: u64 = 1000;

#[derive(Deserialize)]
struct Find {
    q: String,
    #[serde(default)]
    page: Option<u64>,
}

/// The files of a repository's default branch that hold the words of `q`, each with the pieces
/// they are in. GitHub answers 10 of these a minute.
async fn find(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Query(Find { q, page }): Query<Find>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = repo.named();
    let page = page.unwrap_or(1);
    if !named.ok() || !(1..=MOST / FILES + 1).contains(&page) {
        return refused(&state, jar, github::Error::NotFound);
    }
    if q.trim().is_empty() || q.chars().count() > 200 {
        return bad(jar, "Search for something.");
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let sought = segment(&format!("{} repo:{}/{}", q.trim(), named.owner, named.repo));
    let path = format!("/search/code?per_page={FILES}&page={page}&q={sought}");
    let read = github::get_matched(&state, &session.token, &path).await;
    answer(&state, jar, read.map(|found| found_in(&found, page)))
}

/// What the page shows of GitHub's answer for its `page`.
fn found_in(found: &Value, page: u64) -> Value {
    let all = |value: &Value| value.as_array().cloned().unwrap_or_default();
    let piece = |piece: &Value| {
        let words: Vec<Value> = (all(&piece["matches"]).iter())
            .map(|m| m["text"].clone())
            .collect();
        json!({ "text": piece["fragment"], "words": words })
    };
    let rows: Vec<Value> = (all(&found["items"]).iter())
        .map(|file| {
            // One found by its name alone has no piece of its text.
            let pieces = all(&file["text_matches"]);
            let pieces = pieces.iter().filter(|p| p["property"] == "content");
            json!({ "path": file["path"], "pieces": pieces.map(piece).collect::<Vec<_>>() })
        })
        .collect();
    let total = found["total_count"].as_u64().unwrap_or_default();
    json!({ "rows": rows, "total": total, "more": page * FILES < total.min(MOST) })
}
