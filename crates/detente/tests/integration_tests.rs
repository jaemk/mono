//! Drives the site against a fake GitHub (spec/detente-web.md).

use axum::{
    body::{Body, Bytes, HttpBody},
    extract::{Form, Path, Query, State as AxumState},
    http::{header, HeaderMap, Request, StatusCode, Uri},
    middleware::{from_fn_with_state, Next},
    response::IntoResponse,
    routing::{delete, get, patch, post, put},
    Json, Router,
};
use axum_test::{TestResponse, TestServer};
use detente::{service, Config};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    pin::Pin,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::oneshot,
};
use tower::ServiceExt;

const ORIGIN: &str = "http://detente.example";

/// What the fake was asked, and how it answers.
#[derive(Default)]
struct Fake {
    asked: Vec<(String, Value)>,
    login: String,
    /// How long the token of a sign in works.
    expires_in: i64,
    refuse: Option<StatusCode>,
    /// Installations of the app the user can use.
    installations: u64,
    /// What each was given: not said when null.
    permissions: Value,
    /// Where its own pages are.
    url: String,
    /// Whether it no longer knows what was in preview.
    settled: bool,
    /// Whether the user has a review that is not submitted.
    begun: bool,
    /// The state of a review whose submit it gives no answer to, "" when it does not say that either.
    lost: Option<&'static str>,
    /// Whether it takes a while, with how many it is asked at once then, and the most there were.
    slow: bool,
    under_way: (usize, usize),
    /// Where a file sent in parts is ([`in_parts`]).
    parts: String,
    /// The most rows of a search it answers with before it gives up, when it does.
    patience: Option<u64>,
}
type GitHub = Arc<Mutex<Fake>>;

async fn token(
    AxumState(fake): AxumState<GitHub>,
    Form(form): Form<HashMap<String, String>>,
) -> Json<Value> {
    let refreshed = form.contains_key("refresh_token");
    (fake.lock().unwrap().asked).push(("token".into(), json!(form)));
    if refreshed {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let fake = fake.lock().unwrap();
    // An OAuth app's token does not expire, and has no refresh token.
    if form["client_id"] == "Ov1.wide" {
        return Json(json!({ "access_token": "wide", "scope": "repo", "token_type": "bearer" }));
    }
    Json(match (form.get("code").map(String::as_str), refreshed) {
        (_, true) => {
            json!({ "access_token": "second", "expires_in": 28800, "refresh_token": "r2" })
        }
        (Some("good"), _) => {
            json!({ "access_token": "first", "expires_in": fake.expires_in, "refresh_token": "r1" })
        }
        _ => json!({ "error": "bad_verification_code" }),
    })
}

async fn user(AxumState(fake): AxumState<GitHub>) -> Json<Value> {
    Json(json!({ "login": fake.lock().unwrap().login }))
}

async fn installations(AxumState(fake): AxumState<GitHub>) -> Json<Value> {
    let mut fake = fake.lock().unwrap();
    fake.asked.push(("installations".into(), Value::Null));
    let ids: Vec<Value> = (1..=fake.installations)
        .map(|id| {
            json!({
                "id": id, "account": { "login": format!("org{id}") },
                "html_url": format!("{}/settings/installations/{id}", fake.url),
                "permissions": fake.permissions,
            })
        })
        .collect();
    Json(json!({ "total_count": fake.installations, "installations": ids }))
}

/// The repositories of an installation, or with `/user/repos` the user's own.
async fn repositories(AxumState(fake): AxumState<GitHub>, uri: Uri) -> axum::response::Response {
    let mut fake = fake.lock().unwrap();
    fake.asked
        .push(("repositories".into(), json!(uri.to_string())));
    if fake.refuse.is_some() || uri.path().contains("/3/") {
        let said = json!({ "message": "Resource protected by organization SAML enforcement." });
        return (StatusCode::FORBIDDEN, Json(said)).into_response();
    }
    let repo = |name: &str, pushed: &str| {
        json!({
            "full_name": name, "private": name.ends_with("secret"), "pushed_at": pushed,
            "description": null, "id": 1,
        })
    };
    let of = |repos: Vec<Value>| Json(json!({ "repositories": repos }));
    match (uri.path(), uri.query().unwrap()) {
        ("/user/repos", _) => {
            Json(json!([repo("ann/own", "2026-12-01T00:00:00Z")])).into_response()
        }
        ("/user/installations/1/repositories", "per_page=100&page=1") => {
            let old = repo("o/old", "2026-01-01T00:00:00Z");
            let secret = repo("o/secret", "2026-12-20T00:00:00Z");
            (last_page(&uri, 2), of(vec![old, secret])).into_response()
        }
        ("/user/installations/1/repositories", _) => {
            of(vec![repo("o/new", "2026-12-24T00:00:00Z")]).into_response()
        }
        _ => of(vec![repo("p/mid", "2026-06-01T00:00:00Z")]).into_response(),
    }
}

async fn revoke(
    AxumState(fake): AxumState<GitHub>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> StatusCode {
    let mut fake = fake.lock().unwrap();
    fake.asked.push(("revoke".into(), body));
    fake.asked.push(("revoked as".into(), json!(id)));
    StatusCode::NO_CONTENT
}

/// Markdown made into HTML, which is sent as text.
async fn markdown(AxumState(fake): AxumState<GitHub>, Json(body): Json<Value>) -> String {
    (fake.lock().unwrap().asked).push(("markdown".into(), body.clone()));
    format!("<p>{}</p>", body["text"].as_str().unwrap())
}

fn bearer(headers: &HeaderMap) -> Value {
    json!(headers[header::AUTHORIZATION].to_str().unwrap())
}

async fn graphql(
    AxumState(fake): AxumState<GitHub>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> axum::response::Response {
    let mut fake = fake.lock().unwrap();
    fake.asked.push(("graphql".into(), bearer(&headers)));
    fake.asked
        .push(("variables".into(), body["variables"].clone()));
    if let Some(status) = fake.refuse {
        return (status, Json(json!({ "message": "no" }))).into_response();
    }
    let query = body["query"].as_str().unwrap();
    // As GitHub does, though what is asked for has no team in it.
    if bearer(&headers) == "Bearer wide" && query.contains("on Team {") {
        let said = "Your token has not been granted the required scopes to execute this query.";
        let error = json!({ "type": "INSUFFICIENT_SCOPES", "message": said });
        return Json(json!({ "errors": [error] })).into_response();
    }
    if query.contains("savedReplies") {
        let answer = match bearer(&headers) == "Bearer wide" {
            true => json!({ "data": { "viewer": { "savedReplies": { "nodes": [
                { "title": "Thanks", "body": "Thank you!" }, { "title": "Empty", "body": "" },
            ] } } } }),
            false => {
                json!({ "data": null, "errors": [{ "type": "INSUFFICIENT_SCOPES", "message": "The 'savedReplies' field requires one of the following scopes: ['read:user']" }] })
            }
        };
        return Json(answer).into_response();
    }
    if query.trim_start().starts_with("mutation") {
        return mutation(&mut fake, query, &body["variables"]);
    }
    if fake.settled && query.contains("stackEntry") {
        let said = "Field 'stackEntry' doesn't exist on type 'PullRequest'";
        let error = json!({ "message": said, "extensions": { "code": "undefinedField" } });
        return Json(json!({ "errors": [error] })).into_response();
    }
    if body["variables"]["owner"] == "kept" {
        let missing = json!({ "type": "NOT_FOUND", "message": "Could not resolve to a User" });
        let kept = json!({
            "type": "FORBIDDEN", "path": ["repository", "pullRequest"],
            "message": "Resource protected by organization SAML enforcement.",
        });
        let (of, errors) = match body["variables"]["number"].as_u64() {
            Some(1) => (Value::Null, vec![missing]),
            Some(2) => (json!({ "pullRequest": null }), vec![missing, kept]),
            // The checks alone.
            _ => (
                json!({ "pullRequest": { "title": "Three", "commits": null } }),
                vec![kept],
            ),
        };
        let answer = json!({ "data": { "repository": of }, "errors": errors });
        return Json(answer).into_response();
    }
    let data = if query.contains("reactors(first: 30)") {
        let who = json!({ "totalCount": 32, "nodes": [{ "login": "ann" }, null] });
        match body["variables"]["id"].as_str() {
            Some("IC_1") => {
                json!({ "node": { "reactionGroups": [{ "content": "HEART", "reactors": who }] } })
            }
            _ => json!({ "node": null }),
        }
    } else if query.contains("on CommitComment { databaseId") {
        let of = json!({ "databaseId": 31, "body": "one\r\ntwo", "repository": { "nameWithOwner": "O/r" } });
        json!({ "node": if body["variables"]["id"] == "CC_1" { of } else { Value::Null } })
    } else if query.contains("node(id: $id) { ... on Comment { body } }") {
        json!({ "node": { "body": "one\r\ntwo" } })
    } else if query.contains("comments(last: 100) { nodes { id body path } }") {
        if fake.lost == Some("") {
            return StatusCode::BAD_GATEWAY.into_response();
        }
        let of = |id: &str, body: &str| json!({ "id": id, "body": body, "path": "a.rs" });
        let nodes = [
            of("PRRC_3", "one"),
            of("PRRC_L", "lost"),
            of("PRRC_4", "two"),
        ];
        json!({ "node": { "comments": { "nodes": nodes } } })
    } else if query.contains("(number: $number) { baseRefName }") {
        json!({ "repository": { "pullRequest": { "baseRefName": "main" } } })
    } else if query.contains("... on PullRequestReview { state }") {
        match fake.lost {
            Some("") => return StatusCode::BAD_GATEWAY.into_response(),
            state => json!({ "node": { "state": state } }),
        }
    } else if query.contains("name: $name) { id } }") {
        json!({ "repository": { "id": "R_1" } })
    } else if query.contains("isGenerated") {
        fake.asked.push(("generated".into(), json!(query)));
        json!({ "repository": { "object": { "f1": { "isGenerated": true }, "f2": { "isGenerated": false } } } })
    } else if query.contains("issueOrPullRequest(number: 7)") {
        let it = json!({ "state": "OPEN", "isDraft": false, "author": { "login": "ann" } });
        json!({ "n0": { "it": it } })
    } else if query.contains("fragment layer on") || query.contains("behindBy") {
        json!({ "repository": stacks(query, &body["variables"]) })
    } else if query.contains("aheadBy") {
        json!({ "repository": pushes(&body["variables"]) })
    } else if query.contains("reviews(states: PENDING") {
        let begun: &[Value] = &[json!({ "id": "PRR_5" })];
        json!({ "repository": { "pullRequest": {
            "headRefOid": "a1".repeat(20),
            "reviews": { "nodes": if fake.begun { begun } else { &[] } },
        } } })
    } else if query.contains("viewerViewedState") {
        let last = !body["variables"]["after"].is_null();
        let (a, b) = if last { ("c", "d") } else { ("a", "b") };
        json!({ "repository": { "pullRequest": { "files": {
            "pageInfo": { "hasNextPage": !last, "endCursor": "next" },
            "nodes": [
                { "path": a, "viewerViewedState": "VIEWED" },
                { "path": b, "viewerViewedState": if last { "DISMISSED" } else { "UNVIEWED" } },
            ],
        } } } })
    } else if query.contains("headRef { id target { oid } }") {
        json!({ "repository": { "pullRequest": branch_of(&body["variables"]["number"]) } })
    } else if query.contains("nodes { id number } }") {
        json!({ "repository": { "pullRequests": on_branch(&body["variables"]["branch"]) } })
    } else if query.contains("commits(last: 100)") {
        let commit = |oid: &str, rollup: Value| json!({ "commit": { "oid": oid, "statusCheckRollup": rollup } });
        let went = |state: &str| json!({ "state": state });
        let nodes = json!([
            commit("a1", went("FAILURE")),
            commit("b2", Value::Null),
            commit("c3", went("SUCCESS"))
        ]);
        match body["variables"]["number"] == 7 {
            true => json!({ "repository": { "pullRequest": { "commits": { "nodes": nodes } } } }),
            false => json!({ "repository": { "pullRequest": null } }),
        }
    } else if query.contains("reviewThreads(last: 50)") {
        json!({ "repository": { "pullRequest": { "reviewThreads": { "nodes": [
            { "id": "T1", "comments": { "nodes": [{ "id": "PRRC_1" }] } },
            { "id": "T2", "comments": { "nodes": [] } },
        ] } } } })
    } else if query.contains("headRefOid state") {
        let commits = match body["variables"]["number"] == 6 {
            true => rerun(query),
            false => Value::Null,
        };
        json!({ "repository": { "pullRequest": { "headRefOid": "c", "state": "OPEN", "commits": commits } } })
    } else if query.contains("before: $before") {
        let comments =
            json!({ "totalCount": 3, "nodes": [], "pageInfo": { "hasPreviousPage": false } });
        match body["variables"]["number"] == 8 {
            true => json!({ "repository": { "it": { "comments": comments } } }),
            false => json!({ "repository": { "it": null } }),
        }
    } else if query.contains("issue(number") {
        match body["variables"]["number"] == 8 {
            true if query.contains("$number) { id }") => {
                let begins = match body["variables"]["name"] == "empty" {
                    true => Value::Null,
                    false => json!({ "name": "main", "target": { "oid": "c".repeat(40) } }),
                };
                json!({ "repository": { "issue": { "id": "I_8" }, "defaultBranchRef": begins } })
            }
            true => json!({ "repository": { "issue": { "title": "Eight" } } }),
            false => json!({ "repository": { "issue": null } }),
        }
    } else if query.contains("pullRequest(") {
        match body["variables"]["number"] == 7 {
            true if query.contains("reviewThreads(first: 100)") => {
                let begins = json!({ "hasNextPage": true, "endCursor": "2" });
                json!({ "repository": { "pullRequest": {
                    "comments": { "nodes": [] },
                    "reviewThreads": { "totalCount": 4, "pageInfo": begins },
                } } })
            }
            true if query.contains("reviewThreads(first: 100, after: $after)") => {
                // DWEB-138, DWEB-25
                assert!(query.contains("pullRequestReview { id }"));
                assert!(query.contains(" startDiffSide "));
                let thread = json!({ "hunk": { "nodes": [{ "diffHunk": "@@\n1\n2\n3\n4\n5" }] } });
                let after = body["variables"]["after"].as_str();
                // The last of them is refused.
                let (nodes, next) = match after {
                    None => (vec![thread], "2"),
                    Some("2") => (vec![json!({ "id": "T2" }), json!({ "id": "T3" })], "3"),
                    Some(_) => return StatusCode::BAD_GATEWAY.into_response(),
                };
                json!({ "repository": { "pullRequest": { "reviewThreads": {
                    "nodes": nodes, "pageInfo": { "hasNextPage": true, "endCursor": next },
                } } } })
            }
            // One that a person and two teams are asked to review.
            true if body["variables"]["name"] == "teams" => {
                let team = |name: &str| match query.contains("on Team {") {
                    true => json!({ "__typename": "Team", "name": name, "combinedSlug": "o/x" }),
                    false => json!({ "__typename": "Team" }),
                };
                let cy = json!({ "__typename": "User", "login": "cy" });
                let asked = [team("Core"), cy, team("Web")];
                let nodes = asked.map(|reviewer| json!({ "requestedReviewer": reviewer }));
                let requests = json!({ "nodes": nodes });
                json!({ "repository": { "pullRequest": { "reviewRequests": requests } } })
            }
            true => json!({ "repository": { "pullRequest": { "title": "Seven" } } }),
            false if body["variables"]["number"] == 6 => {
                json!({ "repository": { "pullRequest": { "commits": rerun(query) } } })
            }
            false => json!({ "repository": { "pullRequest": null } }),
        }
    } else if query.contains("issueTemplates") {
        let labels = json!({ "nodes": [{ "name": "bug" }] });
        let template = json!({ "name": "Bug", "filename": "bug.md", "title": "[Bug] ", "about": "It breaks", "body": "## Steps", "labels": labels });
        json!({ "repository": {
            "issueTemplates": [template], "isBlankIssuesEnabled": false, "viewerPermission": "TRIAGE",
            "contactLinks": [
                { "name": "Forum", "about": "Ask", "url": "https://x" },
                { "name": "Odd", "about": "Ask", "url": "javascript:alert(1)" },
            ],
        } })
    } else if query.contains("pullRequestTemplates") {
        let branch = |name: &str, date: &str, user: Value| {
            let author = json!({ "name": "Ann", "user": user });
            let commit = json!({
                "oid": format!("tip of {name}"), "committedDate": date,
                "messageHeadline": "add it", "author": author,
            });
            json!({ "name": name, "target": commit })
        };
        let pull = |number: u32, head: &str, fork: bool| json!({ "number": number, "headRefName": head, "isCrossRepository": fork });
        let merged = |number: u32, head: &str, oid: &str| {
            let mut pull = pull(number, head, false);
            pull["headRefOid"] = json!(oid);
            pull
        };
        match body["variables"]["name"] == "none" {
            true => json!({ "repository": null }),
            false => json!({ "repository": {
                "defaultBranchRef": branch("main", "2026-12-10T00:00:00Z", json!({ "login": "bo" })),
                "pullRequestTemplates": [
                    { "filename": "bug_fix.md", "body": "a bug" },
                    { "filename": "empty.md", "body": " " },
                    { "filename": "PULL_REQUEST_TEMPLATE.md", "body": "## Why" },
                ],
                "branches": { "totalCount": 5, "nodes": [
                    branch("a", "2026-12-01T00:00:00Z", Value::Null),
                    branch("done", "2026-11-30T00:00:00Z", Value::Null),
                    branch("done/since", "2026-11-29T00:00:00Z", Value::Null),
                    branch("feat/x", "2026-12-20T00:00:00Z", json!({ "login": "ann", "avatarUrl": "https://x/a" })),
                ] },
                "last": { "nodes": [
                    branch("feat/x", "2026-12-20T00:00:00Z", json!({ "login": "ann", "avatarUrl": "https://x/a" })),
                    branch("main", "2026-12-10T00:00:00Z", json!({ "login": "bo" })),
                ] },
                "pullRequests": { "nodes": [pull(9, "feat/x", true), pull(8, "a", false)] },
                "merged": { "nodes": [
                    merged(7, "done", "tip of done"), merged(6, "done/since", "before"), merged(5, "a", "tip of a"),
                ] },
            } }),
        }
    } else if query.contains("file(path: $from)") {
        let variables = &body["variables"];
        assert_eq!(variables["branch"], "refs/heads/main");
        let at = |path: &Value| match path.as_str().unwrap() {
            "src/a b.rs" => json!({ "oid": "b".repeat(40), "mode": 0o100644 }),
            "run.sh" => json!({ "oid": "b".repeat(40), "mode": 0o100755 }),
            _ => Value::Null,
        };
        json!({ "repository": match variables["name"].as_str() {
            Some("gone") => json!({ "ref": null }),
            _ => json!({ "ref": { "target": {
                "oid": "c".repeat(40), "from": at(&variables["from"]), "to": at(&variables["to"]),
            } } }),
        } })
    } else if query.contains("hub: object") {
        let variables = &body["variables"];
        let at = |of: &str, named: &str| {
            assert_eq!(variables[of], format!("{}:{named}", "b".repeat(40)));
        };
        at("hub", ".github/CODEOWNERS");
        at("root", "CODEOWNERS");
        at("docs", "docs/CODEOWNERS");
        json!({ "repository": match variables["name"].as_str() {
            Some("none") => json!({ "hub": null, "root": null, "docs": null }),
            _ => json!({ "hub": null, "root": { "text": "* @ann" }, "docs": { "text": "* @bo" } }),
        } })
    } else if query.contains("on Tree { entries { name object") {
        let variables = &body["variables"];
        let dispatch = "name: Release\non:\n  workflow_dispatch:\n    inputs:\n      version: { required: true }\n      at: { type: environment }\n";
        let file = |name: &str, text: &str| json!({ "name": name, "object": { "text": text } });
        let permission = if variables["name"] == "read" {
            "READ"
        } else {
            "WRITE"
        };
        let files = json!({ "entries": [
            file("release.yml", dispatch), file("ci.yml", "name: CI\non: push\n"),
            file("deploy.yaml", "name: deploy\non: [workflow_dispatch]\n"),
            file("notes.md", dispatch), { "name": "folder", "object": {} },
        ] });
        let there = variables["at"] != "bare:.github/workflows";
        json!({ "repository": {
            "viewerPermission": permission, "isArchived": variables["name"] == "old",
            "object": if there { files } else { Value::Null },
        } })
    } else if query.contains("refs/heads/") {
        json!({ "about": { "description": "A tool" }, "repository": {
            "defaultBranchRef": { "name": "main" },
            "viewerPermission": if body["variables"]["name"] == "read" { "READ" } else { "WRITE" },
            "isArchived": body["variables"]["name"] == "old",
            "branches": { "totalCount": 201, "nodes": [{ "name": "fix/it" }, { "name": "main" }] },
            "last": { "nodes": [{ "name": "main" }, { "name": "then" }] },
            "tags": { "totalCount": 1, "nodes": [{ "name": "v1" }] },
        } })
    } else if query.contains("associatedPullRequests") {
        let pull = |number: u32, of: &str| json!({ "number": number, "title": "fix it", "state": "MERGED", "baseRepository": { "nameWithOwner": of } });
        json!({ "repository": { "object": {
            "statusCheckRollup": { "state": "SUCCESS" },
            "comments": { "totalCount": 1, "nodes": [{ "id": "CC_1", "path": "a.rs", "position": 2 }] },
            "associatedPullRequests": { "nodes": [pull(9, "ann/r"), pull(7, "O/r")] },
        } } })
    } else if query.contains("blame(") {
        let commit = json!({
            "oid": "c1", "messageHeadline": "add it", "committedDate": "2026-12-20T01:00:00Z",
            "author": { "name": "Ann", "user": null }, "parents": { "nodes": [{ "oid": "c0" }] },
        });
        let ranges = json!([{ "startingLine": 1, "endingLine": 3, "commit": commit }]);
        match body["variables"]["at"] == "none" {
            true => json!({ "repository": { "object": null } }),
            false => json!({ "repository": { "object": { "blame": { "ranges": ranges } } } }),
        }
    } else if query.contains("repositoryOwner") {
        match body["variables"]["login"] == "gone" {
            true => json!({ "account": null }),
            false => json!({ "account": {
                "__typename": "User", "login": "ann", "name": "Ann",
                "repositories": { "totalCount": 1, "nodes": [{ "nameWithOwner": "ann/r" }] },
            } }),
        }
    } else if query.contains("$repositories") {
        json!({ "found": { "totalCount": 0, "nodes": [] } })
    } else if query.contains("$found") {
        let first = body["variables"]["first"].as_u64().unwrap();
        if fake.patience.is_some_and(|most| first > most) {
            return StatusCode::BAD_GATEWAY.into_response();
        }
        json!({ "found": { "issueCount": 0, "nodes": [] } })
    } else if query.contains("$open") {
        json!({ "open": { "issueCount": 0, "nodes": [] } })
    } else {
        json!({ "requested": { "issueCount": 0, "nodes": [] } })
    };
    Json(json!({ "data": data })).into_response()
}

/// The last commit of a pull request whose one workflow was run again, which passed. GitHub says it
/// failed, for the check cancelled in the run before.
fn rerun(query: &str) -> Value {
    assert!(query.contains("checkRunCountsByState { state count }"));
    let check = |run: u32, went: &str| {
        let of = json!({ "databaseId": run, "event": "push", "workflow": { "id": "W1" } });
        json!({
            "__typename": "CheckRun", "name": "test", "status": "COMPLETED", "conclusion": went,
            "checkSuite": { "workflowRun": of },
        })
    };
    let count = |state: &str, count: u32| json!({ "state": state, "count": count });
    let mut contexts = json!({
        "checkRunCountsByState": [count("CANCELLED", 1), count("QUEUED", 0), count("SUCCESS", 1)],
        "statusContextCountsByState": [],
    });
    if query.contains("conclusion detailsUrl") {
        assert!(query.contains("startedAt completedAt"));
        assert!(query.contains("workflowRun { databaseId event workflow { id } }"));
        contexts["totalCount"] = 2.into();
        contexts["nodes"] = json!([check(1, "CANCELLED"), check(2, "SUCCESS")]);
    }
    json!({ "nodes": [{ "commit": { "statusCheckRollup": { "state": "FAILURE", "contexts": contexts } } }] })
}

/// Pull requests with the branch each is into: 21 is merged, below 22 and 20 in stack 5, with 23
/// on its top; 30 is on 31; 41 and 42 are on 40; 50 is alone; 60 is on 22, within the stack;
/// 70 is from the default branch; 80 and 81 are on one another, with 82 on 80; and 90 and 92 are
/// merged, with 91 left on the first one's branch and the other's gone. 94 and 95 are into branches
/// that were merged too, but one was pushed to since, and one is merged again and again.
const CHAINED: [(u32, &str, u64); 20] = [
    (21, "main", 1),
    (22, "b21", 2),
    (20, "b22", 3),
    (23, "b20", 0),
    (31, "main", 0),
    (30, "b31", 0),
    (40, "main", 0),
    (41, "b40", 0),
    (42, "b40", 0),
    (50, "main", 0),
    (60, "b22", 0),
    (70, "release", 0),
    (80, "b81", 0),
    (81, "b80", 0),
    (82, "b80", 0),
    (90, "main", 0),
    (91, "b90", 0),
    (92, "main", 0),
    (94, "since", 0),
    (95, "dev", 0),
];

fn chained((number, base, position): (u32, &str, u64)) -> Value {
    let entry = json!({ "position": position, "stack": { "number": 5, "size": 3 } });
    json!({
        "number": number, "title": format!("change {number}"), "isDraft": false,
        "state": if [21, 90, 92].contains(&number) { "MERGED" } else { "OPEN" },
        "isCrossRepository": false, "headRef": if number == 92 { Value::Null } else { json!({ "id": "R" }) },
        "baseRefName": base,
        "headRefName": if number == 70 { "main".to_owned() } else { format!("b{number}") },
        "reviewDecision": "APPROVED", "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN",
        "isInMergeQueue": false,
        "commits": { "totalCount": 2, "nodes": [{ "commit": { "statusCheckRollup": { "state": "SUCCESS" } } }] },
        "stackEntry": if position == 0 { Value::Null } else { entry },
    })
}

/// The branch of a pull request: 12's is gone, 13's is in a fork, and 14's can not be deleted. 16 and
/// 17 are open, 18, 19, and 27 closed, 23 is of a stack, and the others are merged. 26's and 27's were
/// pushed to since, and of 11's it is not said what it is at.
fn branch_of(number: &Value) -> Value {
    let number = number.as_u64().unwrap();
    let at = json!({ "oid": if matches!(number, 26 | 27) { "d" } else { "c" }.repeat(40) });
    let id = match number {
        11 => json!({ "id": "REF_11", "target": null }),
        12 => Value::Null,
        14 | 22 => json!({ "id": "gone", "target": at }),
        15 => return Value::Null,
        n => json!({ "id": format!("REF_{n}"), "target": at }),
    };
    let state = match number {
        16 | 17 => "OPEN",
        18 | 19 | 27 => "CLOSED",
        _ => "MERGED",
    };
    let entry = json!({ "stack": { "baseRefName": "release" } });
    json!({
        "state": state, "baseRefName": "main", "headRefName": format!("b{number}"),
        "headRefOid": "c".repeat(40), "isCrossRepository": number == 13, "headRef": id,
        "stackEntry": if number == 23 { entry } else { Value::Null },
    })
}

/// What is opened into the branch of a pull request above. The one that is `gone` can not be moved.
fn on_branch(branch: &Value) -> Value {
    let on: &[(&str, u32)] = match branch.as_str().unwrap() {
        "b19" | "b23" | "b26" => &[("P31", 31)],
        "b22" => &[("P31", 31), ("P33", 33)],
        "b20" => &[("P31", 31), ("P32", 32), ("P33", 33)],
        "b21" => &[("P31", 31), ("gone", 32), ("P33", 33)],
        "b24" => return json!({ "totalCount": 101, "nodes": [{ "id": "P31", "number": 31 }] }),
        "b25" => return Value::Null,
        _ => &[],
    };
    let nodes = on
        .iter()
        .map(|(id, number)| json!({ "id": id, "number": number }));
    json!({ "totalCount": on.len(), "nodes": nodes.collect::<Vec<_>>() })
}

/// The branches pushed to: `main`, one with a pull request open, one that is gone, one with nothing
/// on it, and `since`, where all but a commit was merged, and a fork's is open.
fn pushes(variables: &Value) -> Value {
    let given = ["b0", "b1", "b2", "b3", "b4", "b5"].map(|n| &variables[n]);
    let none = &Value::Null;
    let names = ["main", "open", "gone", "empty", "since"].map(|name| json!(name));
    assert_eq!(given[..5], names.iter().collect::<Vec<_>>());
    assert_eq!(given[5], none);
    let ahead = |by: u32| json!({ "aheadBy": by, "headTarget": { "oid": "tip" } });
    let pull = |state: &str, oid: &str, fork: bool| json!({ "state": state, "headRefOid": oid, "isCrossRepository": fork });
    let from = |pulls: Vec<Value>| json!({ "nodes": pulls });
    let last = match variables["name"] == "merged" {
        true => "tip",
        false => "before",
    };
    json!({
        "defaultBranchRef": {
            "name": "main", "c0": ahead(1), "c1": ahead(2), "c2": null, "c3": ahead(0), "c4": ahead(3),
        },
        "p0": from(vec![]), "p1": from(vec![pull("OPEN", "before", false)]), "p2": from(vec![]), "p3": from(vec![]),
        "p4": from(vec![pull("MERGED", last, false), pull("OPEN", "tip", true)]),
    })
}

/// What is asked of stacks: one by a pull request, what is beside one, or how far behind each is.
fn stacks(query: &str, variables: &Value) -> Value {
    if query.contains("behindBy") {
        assert_eq!(variables["b0"], "refs/heads/main");
        assert_eq!([&variables["h0"], &variables["h1"]], ["b22", "b20"]);
        return json!({
            "c0": { "compare": { "behindBy": 86 } }, "c1": { "compare": { "behindBy": 2 } },
        });
    }
    if let Some(branch) = variables["branch"].as_str() {
        let mut fork = chained((99, "main", 0));
        fork["isCrossRepository"] = true.into();
        let of = CHAINED.map(chained).into_iter().filter(|pull| {
            let into = query.contains("baseRefName: $branch");
            let at = if into { "baseRefName" } else { "headRefName" };
            pull["state"] == "OPEN" && pull[at] == branch
        });
        let nodes: Vec<Value> = std::iter::once(fork).chain(of).collect();
        let mut read = json!({ "pullRequests": { "nodes": nodes } });
        if query.contains("landed:") {
            assert_eq!(variables["at"], format!("refs/heads/{branch}"));
            let merged = |number: u32, at: &str, fork: bool| json!({ "number": number, "baseRefName": "main", "headRefOid": at, "isCrossRepository": fork });
            read["ref"] = json!({ "target": { "oid": "tip" } });
            read["landed"]["nodes"] = match branch {
                "b90" => json!([merged(9, "tip", true), merged(90, "tip", false)]),
                "since" => json!([merged(93, "before", false)]),
                "dev" => json!([merged(61, "before", false), merged(62, "tip", false)]),
                _ => json!([]),
            };
        }
        return read;
    }
    let of = CHAINED.iter().find(|(n, ..)| variables["number"] == *n);
    let mut pull = of.map_or(Value::Null, |of| chained(*of));
    if pull["stackEntry"].is_object() {
        let entries: Vec<Value> = (CHAINED[..3].iter())
            .map(|of| json!({ "pullRequest": chained(*of) }))
            .collect();
        pull["stackEntry"]["stack"]["baseRefName"] = "main".into();
        pull["stackEntry"]["stack"]["entries"] = json!({ "nodes": entries });
    }
    json!({ "defaultBranchRef": { "name": "main" }, "pullRequest": pull })
}

/// The calls of stacked pull requests, which take a later version of the API.
async fn stacking(
    AxumState(fake): AxumState<GitHub>,
    headers: HeaderMap,
    method: axum::http::Method,
    uri: Uri,
    body: Option<Json<Value>>,
) -> axum::response::Response {
    assert_eq!(headers["x-github-api-version"], "2026-03-10");
    let body = body.map(|Json(b)| b).unwrap_or_default();
    let path = uri.path();
    (fake.lock().unwrap().asked).push(("stack".into(), json!([method.as_str(), path, body])));
    let pending =
        json!({ "status": "pending", "details": { "message": "Under way.", "uuid": "ab-1" } });
    let (status, answer) = match path {
        "/repos/o/r/stacks/5/unstack" => return StatusCode::NO_CONTENT.into_response(),
        "/repos/o/r/stacks/6/add" => (409, json!({ "message": "The stack is being modified" })),
        // One asked for before is still under way.
        "/repos/o/r/pulls/22/merge-async" => (409, pending),
        "/repos/o/r/pulls/21/merge-async" => (400, json!({ "message": "Pull request is closed" })),
        "/repos/o/r/pulls/20/merge-async" => (202, pending),
        "/repos/o/r/pulls/20/merge-async/ab-1" => (
            200,
            json!({ "status": "merged", "details": { "message": "Merged.", "sha": "x" } }),
        ),
        _ => (201, json!({ "number": 5 })),
    };
    (StatusCode::from_u16(status).unwrap(), Json(answer)).into_response()
}

const MUTATIONS: [&str; 32] = [
    "closeIssue",
    "createIssue",
    "updatePullRequestBranch",
    "unminimizeComment",
    "minimizeComment",
    "updateSubscription",
    "revertPullRequest",
    "enqueuePullRequest",
    "dequeuePullRequest",
    "createCommitOnBranch",
    "createLinkedBranch",
    "enablePullRequestAutoMerge",
    "disablePullRequestAutoMerge",
    "markPullRequestReadyForReview",
    "convertPullRequestToDraft",
    "deleteRef",
    "addPullRequestReviewThreadReply",
    "addPullRequestReviewThread",
    "submitPullRequestReview",
    "updateIssueComment",
    "updatePullRequestReviewComment",
    "updatePullRequestReview",
    "deleteIssueComment",
    "deletePullRequestReviewComment",
    "deletePullRequestReview",
    "addReaction",
    "removeReaction",
    "unresolveReviewThread",
    "resolveReviewThread",
    "unmarkFileAsViewed",
    "markFileAsViewed",
    // After those whose names begin with it.
    "updatePullRequest",
];

fn mutation(fake: &mut Fake, query: &str, variables: &Value) -> axum::response::Response {
    let name = *MUTATIONS.iter().find(|m| query.contains(*m)).unwrap();
    fake.asked
        .push(("mutation".into(), json!([name, variables])));
    // Several in one, each under a name of its own; what it does not have is refused alone.
    if query.contains("m0:") {
        let (mut data, mut errors) = (json!({}), Vec::new());
        for i in 0.. {
            let path = &variables[format!("p{i}")];
            if path.is_null() {
                break;
            }
            let here = path != "gone.rs";
            let of = json!({ "pullRequest": { "headRefOid": "c".repeat(40) } });
            data[format!("m{i}")] = if here { of } else { Value::Null };
            if !here {
                errors.push(json!({ "message": "Could not find the file gone.rs" }));
            }
        }
        return Json(json!({ "data": data, "errors": errors })).into_response();
    }
    if variables["id"] == "app" {
        let said = "Resource not accessible by integration";
        let answer = json!({ "data": { name: null }, "errors": [{ "message": said }] });
        return Json(answer).into_response();
    }
    if variables["id"] == "narrow" {
        let said = "Your token has not been granted the required scopes to execute this query. \
                    The 'updateSubscription' field requires one of the following scopes: \
                    ['notifications']";
        let answer = json!({ "data": { name: null }, "errors": [{ "message": said }] });
        return Json(answer).into_response();
    }
    if variables["id"] == "gone" {
        let said = "Could not resolve to a node with the global id of 'gone'";
        let answer = json!({ "data": { name: null }, "errors": [{ "message": said }] });
        return Json(answer).into_response();
    }
    if variables["headline"] == "refuse it" {
        let said = "You are not allowed to push to this branch";
        let answer = json!({ "data": { name: null }, "errors": [{ "message": said }] });
        return Json(answer).into_response();
    }
    let done = match name {
        "addPullRequestReviewThreadReply" => json!({ "comment": { "bodyHTML": "<p>ok</p>" } }),
        // A line it does not have is not an error.
        "addPullRequestReviewThread" if variables["line"] == 999 => json!({ "thread": null }),
        "addPullRequestReviewThread" if variables["body"] == "lost" => {
            return StatusCode::BAD_GATEWAY.into_response();
        }
        "markFileAsViewed" => json!({ "pullRequest": { "headRefOid": "c".repeat(40) } }),
        "addPullRequestReviewThread" => {
            let id = format!("PRRC_{}", variables["line"]);
            json!({ "thread": { "comments": { "nodes": [{ "id": id }] } } })
        }
        "submitPullRequestReview" if fake.lost.is_some() => {
            return StatusCode::BAD_GATEWAY.into_response();
        }
        "submitPullRequestReview" => {
            json!({ "pullRequestReview": { "state": variables["event"] } })
        }
        "createIssue" => json!({ "issue": { "number": 14 } }),
        "closeIssue" => json!({ "issue": { "state": "CLOSED", "stateReason": "DUPLICATE" } }),
        // GitHub makes none where one of the name is, and says no more.
        "createLinkedBranch" if variables["name"] == "taken" => json!({ "linkedBranch": null }),
        "createLinkedBranch" => {
            json!({ "linkedBranch": { "ref": { "name": variables["name"], "repository": { "nameWithOwner": "O/r" } } } })
        }
        "createCommitOnBranch" => json!({ "commit": { "oid": "d".repeat(40) } }),
        "resolveReviewThread" => json!({ "thread": { "isResolved": true } }),
        "minimizeComment" => {
            json!({ "minimizedComment": { "isMinimized": true, "minimizedReason": "outdated" } })
        }
        "unminimizeComment" => {
            json!({ "unminimizedComment": { "isMinimized": false, "minimizedReason": null } })
        }
        "updateSubscription" => {
            json!({ "subscribable": { "viewerSubscription": variables["state"] } })
        }
        "revertPullRequest" => json!({ "revertPullRequest": { "number": 13 } }),
        "enqueuePullRequest" => json!({ "mergeQueueEntry": { "position": 2 } }),
        "unresolveReviewThread" => json!({ "thread": { "isResolved": false } }),
        "updateIssueComment" => json!({ "issueComment": { "bodyHTML": "<p>edited</p>" } }),
        "updatePullRequestReviewComment" => {
            assert!(query.contains("{ body bodyHTML }"));
            json!({ "pullRequestReviewComment": { "body": variables["body"], "bodyHTML": "<p>edited</p>" } })
        }
        "enablePullRequestAutoMerge" => {
            json!({ "pullRequest": { "autoMergeRequest": { "mergeMethod": variables["method"] } } })
        }
        "disablePullRequestAutoMerge" => json!({ "pullRequest": { "autoMergeRequest": null } }),
        "convertPullRequestToDraft" => json!({ "pullRequest": { "isDraft": true } }),
        "addReaction" | "removeReaction" => json!({ "subject": { "reactionGroups": [
            { "content": variables["content"], "viewerHasReacted": name == "addReaction" },
        ] } }),
        _ => json!({ "clientMutationId": null }),
    };
    Json(json!({ "data": { name: done } })).into_response()
}

/// Comments and reviews sent to the REST api.
async fn posted(
    AxumState(fake): AxumState<GitHub>,
    headers: HeaderMap,
    uri: Uri,
    Json(body): Json<Value>,
) -> axum::response::Response {
    let accept = headers[header::ACCEPT].to_str().unwrap();
    let asked = json!([uri.path(), body, accept]);
    let mut fake = fake.lock().unwrap();
    fake.asked.push(("post".into(), asked));
    if fake.begun && uri.path().contains("/pulls/") {
        let said = "User can only have one pending review per pull request";
        let said = json!({ "message": "Unprocessable Entity", "errors": [said] });
        return (StatusCode::UNPROCESSABLE_ENTITY, Json(said)).into_response();
    }
    match body["body"].as_str() {
        Some("given up") => return StatusCode::BAD_GATEWAY.into_response(),
        // Cut off before its end.
        Some("lost") => return ([(header::CONTENT_LENGTH, "99")], "{").into_response(),
        _ => {}
    }
    if body["line"] == 999 {
        let errors = [json!({ "message": "line must be part of the diff" })];
        let said = json!({ "message": "Validation Failed", "errors": errors });
        return (StatusCode::UNPROCESSABLE_ENTITY, Json(said)).into_response();
    }
    Json(json!({
        "node_id": "IC_9", "body": (accept == FULL).then(|| body["body"].clone()),
        "created_at": "2026-12-20T00:00:00Z", "body_html": "<p>posted</p>",
        "user": { "login": "Ann" }, "state": "APPROVED",
        "html_url": "https://github.com/o/r/pull/7#issuecomment-9",
    }))
    .into_response()
}

async fn files(
    AxumState(fake): AxumState<GitHub>,
    Path(path): Path<(String, String, u32)>,
    Query(query): Query<HashMap<String, String>>,
) -> Json<Value> {
    (fake.lock().unwrap().asked).push(("files".into(), json!([path, query])));
    if query["page"] == "3" {
        // One that is gone is where it was last, at the base.
        let file = |path: &str, status: &str| {
            let at = if status == "removed" { "b" } else { "c" }.repeat(40);
            json!({
                "filename": path, "status": status, "additions": 1, "deletions": 0, "patch": "@@ -1 +1 @@",
                "contents_url": format!("https://api.github.com/repos/o/r/contents/x?ref={at}"),
            })
        };
        return Json(json!([
            file("a/gone.rs", "removed"),
            file("src/api.rs", "modified"),
            file("src/\"b\".rs", "added"),
            file("Cargo.lock", "modified"),
        ]));
    }
    Json(json!([{
        "filename": "new.rs", "previous_filename": "old.rs", "status": "renamed",
        "additions": 1, "deletions": 0, "patch": "@@ -1 +1 @@", "sha": "left out",
    }]))
}

async fn commits(
    AxumState(fake): AxumState<GitHub>,
    Query(query): Query<HashMap<String, String>>,
    uri: Uri,
) -> axum::response::Response {
    (fake.lock().unwrap().asked).push(("commits".into(), json!(query["page"])));
    let commit = |n: usize| {
        json!({
            "sha": format!("{n:040}"), "author": { "login": "ann" },
            "commit": { "message": format!("change {n}\n\nmore"), "author": { "name": "Ann", "date": "2026-12-20" } },
        })
    };
    let listed = match query["page"].as_str() {
        "1" => (0..100).map(commit).collect(),
        "2" => (100..200).map(commit).collect(),
        _ => {
            json!([{ "sha": "f".repeat(40), "author": null, "commit": { "message": "last", "author": { "name": "Bo" } } }])
        }
    };
    (last_page(&uri, 3), Json(listed)).into_response()
}

async fn compared(
    AxumState(fake): AxumState<GitHub>,
    Path(path): Path<(String, String, String)>,
) -> Json<Value> {
    (fake.lock().unwrap().asked).push(("compare".into(), json!(path.2)));
    let commit = |n: usize| json!({ "sha": format!("{n:040}"), "commit": { "message": format!("change {n}"), "author": { "name": "Ann" } } });
    Json(json!({
        "status": "diverged", "html_url": "https://github.com/o/r/compare/x",
        "merge_base_commit": { "sha": "b".repeat(40) }, "commits": [commit(1), commit(2)],
        "files": [{ "filename": "a.rs", "status": "added", "additions": 2, "deletions": 0 }],
    }))
}

async fn commit(
    AxumState(fake): AxumState<GitHub>,
    Path(path): Path<(String, String, String)>,
) -> axum::response::Response {
    (fake.lock().unwrap().asked).push(("commit".into(), json!(path.2)));
    if path.2 == "0000000" {
        let none = json!({ "message": "No commit found for SHA: 0000000" });
        return (StatusCode::UNPROCESSABLE_ENTITY, Json(none)).into_response();
    }
    Json(json!({
        "sha": "c".repeat(40), "parents": [{ "sha": "b".repeat(40) }], "author": { "login": "ann" },
        "html_url": "https://github.com/o/r/commit/c",
        "commit": { "message": "fix it\n\nand why\n", "author": { "name": "Ann", "date": "2026-12-20" } },
        "files": [],
    }))
    .into_response()
}

/// The header by which a list's page says there are pages up to `last`, as GitHub has it.
fn last_page(uri: &Uri, last: u32) -> [(header::HeaderName, String); 1] {
    let to = |page: u32| {
        format!(
            "<https://api.github.com{}?per_page=100&page={page}>",
            uri.path()
        )
    };
    [(
        header::LINK,
        format!("{}; rel=\"next\", {}; rel=\"last\"", to(2), to(last)),
    )]
}

/// What the pull request's actions send to the REST api.
async fn rest(
    AxumState(fake): AxumState<GitHub>,
    method: axum::http::Method,
    uri: Uri,
    body: Option<Json<Value>>,
) -> axum::response::Response {
    let body = body.map(|Json(b)| b).unwrap_or_default();
    let path = uri.path().to_owned();
    (fake.lock().unwrap().asked).push(("rest".into(), json!([method.as_str(), path, body])));
    let label = |name: &str| json!({ "name": name, "color": "fff", "id": 1 });
    let answer = match path.rsplit('/').next().unwrap() {
        "merge" => json!({ "merged": true, "sha": "x" }),
        "requested_reviewers" if method == "GET" => json!({
            "users": [{ "login": "cy" }],
            "teams": [{ "name": "The core", "slug": "core" }, { "name": "Web", "slug": "web" }],
        }),
        "requested_reviewers" => json!({ "requested_reviewers": [{ "login": "cy", "id": 1 }] }),
        "labels" if method == "PUT" => json!([label("bug")]),
        "issues" => json!({ "number": 12, "title": body["title"] }),
        "31" if path.contains("/comments/") => {
            json!({ "body": body["body"], "body_html": "<p>edited</p>" })
        }
        "7" if method == "GET" => json!({ "number": 7, "title": "Seven", "body": "- [ ] one" }),
        "pulls" if body["head"] == "main" => {
            let wrong = json!([{ "message": "No commits between main and main" }]);
            let said = json!({ "message": "Validation Failed", "errors": wrong });
            return (StatusCode::UNPROCESSABLE_ENTITY, Json(said)).into_response();
        }
        "pulls" => json!({ "number": 24, "title": body["title"] }),
        "refs" => json!({ "node_id": "REF_1", "ref": body["ref"] }),
        "environments" => json!({ "environments": [{ "name": "release" }, { "name": "test" }] }),
        "dispatches" if body["ref"] == "no" => {
            let said = json!({ "message": "No ref found for: no" });
            return (StatusCode::UNPROCESSABLE_ENTITY, Json(said)).into_response();
        }
        "dispatches" => json!({ "workflow_run_id": 31, "run_url": "x", "html_url": "y" }),
        "activity" => {
            let asked = uri.query().unwrap();
            assert!(asked.starts_with("actor=Ann&time_period=day"), "{asked}");
            let did = |kind: &str, on: &str, at: u32| json!({ "activity_type": kind, "ref": format!("refs/heads/{on}"), "timestamp": format!("2026-12-25T{at:02}:00:00Z") });
            match path.contains("/none/") {
                true => json!([
                    did("pr_merge", "main", 9),
                    did("branch_deletion", "gone", 8)
                ]),
                false => json!([
                    did("push", "main", 20),
                    did("branch_deletion", "off", 19),
                    did("force_push", "open", 18),
                    did("push", "gone", 17),
                    did("push", "empty", 16),
                    did("push", "open", 15),
                    did("push", "since", 14),
                    did("branch_creation", "late", 13),
                ]),
            }
        }
        of @ ("labels" | "assignees" | "milestones" | "workflows") if path.contains("/many/") => {
            let page = uri.query().unwrap().rsplit('=').next().unwrap().to_owned();
            // The first asked for is the last answered.
            let number = page.parse::<u64>().unwrap();
            tokio::time::sleep(Duration::from_millis(30 - number)).await;
            let answer = match of {
                "labels" => json!([label(&page)]),
                "assignees" => json!([{ "login": page }]),
                "milestones" => json!([{ "number": number, "title": page }]),
                _ => {
                    json!({ "workflows": [{ "id": number, "name": format!("{page:0>2}"), "state": "active" }] })
                }
            };
            return (last_page(&uri, 22), Json(answer)).into_response();
        }
        "labels" => json!([label("bug"), label("docs")]),
        "milestones" => json!([{ "number": 2, "title": "1.0", "id": 9 }]),
        "assignees" if method == "GET" => {
            json!([{ "login": "ann", "id": 1 }, { "login": "cy", "id": 2 }])
        }
        "assignees" => json!({ "assignees": [{ "login": "bo", "id": 3 }] }),
        _ if method == "PATCH" => json!({
            "title": body["title"], "body": body["body"], "body_html": "<p>made</p>",
            "state": body["state"], "state_reason": body["state_reason"],
        }),
        "11" if path.contains("/check-runs/") => json!({
            "id": 11, "output": { "title": "2 problems", "summary": "**bad**" },
        }),
        "annotations" => {
            let note = |path: &str, level: &str, message: &str| {
                json!({ "path": path, "start_line": 3, "annotation_level": level,
                        "title": null, "message": message, "blob_href": "x" })
            };
            json!([
                note("src/a.rs", "warning", "too long"),
                note(".github", "failure", "Process completed with exit code 1."),
                note(".github", "failure", "Docker pull failed"),
            ])
        }
        "logs" => return axum::response::Redirect::to("/raw-log").into_response(),
        "runs" => {
            let query = uri.query().unwrap_or_default().to_owned();
            (fake.lock().unwrap().asked).push(("runs".into(), json!(query)));
            let runs = [
                a_run(5, "completed", Some("success")),
                a_run(9, "waiting", None),
                a_run(7, "completed", Some("action_required")),
            ];
            json!({ "workflow_runs": runs })
        }
        "9" if path.contains("/runs/") => a_run(9, "waiting", None),
        "5" if path.contains("/runs/") => a_run(5, "completed", Some("failure")),
        "jobs" => json!({ "jobs": [
            { "id": 11, "name": "build", "status": "completed", "conclusion": "success",
              "started_at": "2026-12-20T01:00:00Z", "completed_at": "2026-12-20T01:02:03Z",
              "html_url": "https://github.com/o/r/actions/runs/9/job/11",
              "steps": [{ "name": "test", "status": "completed", "conclusion": "success", "number": 1,
                          "started_at": "2026-12-20T01:00:01Z", "completed_at": "2026-12-20T01:02:00Z" }] },
            { "id": 12, "name": "publish", "status": "waiting", "conclusion": null },
        ] }),
        "workflows" => json!({ "workflows": [
            { "id": 2, "name": "release", "state": "active", "path": ".github/workflows/release.yml" },
            { "id": 1, "name": "CI", "state": "active", "path": ".github/workflows/ci.yml" },
            { "id": 3, "name": "old", "state": "disabled_manually" },
        ] }),
        "artifacts" => json!({ "artifacts": [
            { "id": 21, "name": "site", "size_in_bytes": 2048, "expired": false },
            { "id": 22, "name": "logs", "size_in_bytes": 10, "expired": true },
        ] }),
        "pending_deployments" if method == "GET" => json!([{
            "environment": { "id": 3, "name": "release" }, "wait_timer": 0,
            "current_user_can_approve": true, "reviewers": [
                { "type": "User", "reviewer": { "login": "ann" } },
                { "type": "Team", "reviewer": { "name": "ops" } },
            ],
        }]),
        // An app that was not given the permission to approve deployments.
        "pending_deployments" if path.contains("/runs/8/") => {
            let said = json!({ "message": "Resource not accessible by integration" });
            return (axum::http::StatusCode::FORBIDDEN, Json(said)).into_response();
        }
        "r" => json!({ "permissions": { "push": true } }),
        _ => json!({}),
    };
    Json(answer).into_response()
}

/// A search of code, which gives the pieces that match to one that asks for them.
async fn code_found(
    AxumState(fake): AxumState<GitHub>,
    headers: HeaderMap,
    uri: Uri,
) -> Json<Value> {
    (fake.lock().unwrap().asked).push(("code".into(), json!(uri.query())));
    assert_eq!(headers["accept"], "application/vnd.github.text-match+json");
    let matched = |property: &str| {
        json!({ "property": property, "fragment": "fn main() {}",
                "matches": [{ "text": "main", "indices": [3, 7] }] })
    };
    Json(json!({ "total_count": 31, "items": [
        { "path": "src/main.rs", "repository": { "id": 1 },
          "text_matches": [matched("path"), matched("content")] },
        { "path": "main.txt" },
    ] }))
}

#[tokio::test]
async fn words_are_found_in_a_repositorys_code() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let found = server.get("/api/repo/o/r/find?q=main%20%26x").await;
    found.assert_json(&json!({ "total": 31, "more": true, "rows": [
        { "path": "src/main.rs", "pieces": [{ "text": "fn main() {}", "words": ["main"] }] },
        { "path": "main.txt", "pieces": [] },
    ] }));
    let last = server.get("/api/repo/o/r/find?q=main&page=2").await;
    assert_eq!(last.json::<Value>()["more"], false);
    assert_eq!(
        asked(&github, "code"),
        [
            "per_page=30&page=1&q=main%20%26x%20repo%3Ao%2Fr",
            "per_page=30&page=2&q=main%20repo%3Ao%2Fr"
        ]
    );
    for (path, status) in [
        ("/api/repo/o/r/find?q=%20", 400),
        ("/api/repo/o/r/find?q=x&page=0", 404),
        ("/api/repo/o/r/find?q=x&page=35", 404),
        ("/api/repo/o/../find?q=x", 404),
    ] {
        let refused = server.get(path).expect_failure().await;
        assert_eq!(refused.status_code(), status, "{path}");
    }
}

/// A workflow run as GitHub's REST api gives it.
fn a_run(id: u64, status: &str, conclusion: Option<&str>) -> Value {
    json!({
        "id": id, "name": "release", "display_title": "release 1.0", "run_number": 4,
        "run_attempt": 2, "event": "push", "status": status, "conclusion": conclusion,
        "head_branch": "main", "head_sha": "c", "actor": { "login": "ann" },
        "triggering_actor": { "login": "bo", "avatar_url": "https://a.example/bo" },
        "created_at": "2026-12-20T00:00:00Z", "updated_at": "2026-12-20T02:00:00Z",
        "run_started_at": format!("2026-12-20T01:00:{id:02}Z"),
        "html_url": format!("https://github.com/o/r/actions/runs/{id}"),
        "pull_requests": [{ "number": 7, "id": 1 }],
    })
}

async fn raw_log(AxumState(fake): AxumState<GitHub>, headers: HeaderMap) -> String {
    let range = headers.get("range").and_then(|r| r.to_str().ok());
    let held = headers.contains_key("authorization");
    (fake.lock().unwrap().asked).push(("log".into(), json!([range, held])));
    // More than is kept, sent whole as when the range is not honored.
    let filler = "x".repeat(1023);
    let mut log: String = (0..600).map(|_| format!("{filler}\n")).collect();
    log.push_str("2026-12-20T01:02:03.0000000Z ##[group]first\n\u{1b}[31m##[error]second\u{1b}[0m");
    log
}

async fn head(
    Path(path): Path<(String, String, u32)>,
    headers: HeaderMap,
) -> axum::response::Response {
    if headers[header::ACCEPT] == "application/vnd.github.diff" {
        let too_large =
            json!({ "message": "Sorry, the diff exceeded the maximum number of lines (20000)" });
        return match path.2 {
            7 => "diff --git a/a.rs b/a.rs\n--- a/a.rs\n+++ b/a.rs\n@@ -1 +1 @@\n-a\n+b\n\
                diff --git a/my big.rs b/my big.rs\n--- a/my big.rs\t\n+++ b/my big.rs\t\n@@ -1 +1 @@\n-x\n+\"y\"\n"
                .into_response(),
            _ => (StatusCode::NOT_ACCEPTABLE, Json(too_large)).into_response(),
        };
    }
    let sha = if path.2 == 7 {
        "c".repeat(40)
    } else {
        "e".repeat(40)
    };
    let of = json!({ "head": { "sha": sha, "ref": "fix", "repo": { "full_name": "fork/r" } } });
    Json(of).into_response()
}

async fn contents(
    AxumState(fake): AxumState<GitHub>,
    headers: HeaderMap,
    uri: Uri,
) -> axum::response::Response {
    (fake.lock().unwrap().asked).push(("contents".into(), json!(uri.to_string())));
    if uri.path().ends_with("limited.rs") {
        let spent = [("x-ratelimit-remaining", "0"), ("retry-after", "90")];
        return (StatusCode::FORBIDDEN, spent, "{}").into_response();
    }
    if uri.path().ends_with("refused.rs") {
        let said = json!({ "message": "Resource not accessible by integration" });
        return (StatusCode::FORBIDDEN, Json(said)).into_response();
    }
    if uri.path().ends_with("parts.png") {
        let parts = fake.lock().unwrap().parts.clone();
        let sent = reqwest::get(parts).await.unwrap();
        return Body::new(reqwest::Body::from(sent)).into_response();
    }
    if uri.path().ends_with("big.bin") {
        return vec![0u8; detente::github::RAW_LIMIT + 1].into_response();
    }
    if uri.path().ends_with("/contents/") || uri.path().ends_with("/src") {
        let entry =
            |name: &str, kind: &str| json!({ "name": name, "path": name, "type": kind, "size": 3 });
        return Json(json!([
            entry("b.rs", "file"),
            entry("Zed", "dir"),
            entry("a.rs", "file"),
            entry("lib", "dir")
        ]))
        .into_response();
    }
    if uri.path().ends_with(".md") {
        let (path, accept) = (uri.path(), headers[header::ACCEPT].to_str().unwrap());
        return format!("<p>{path} as {accept}</p>").into_response();
    }
    if uri.path().ends_with("huge.rs") {
        return Json(
            json!({ "content": "", "encoding": "none", "size": 2_000_000, "path": "huge.rs" }),
        )
        .into_response();
    }
    // A mebibyte of lines.
    if uri.path().ends_with("long.rs") {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let lines = STANDARD.encode("a\n".repeat(512 * 1024));
        return Json(json!({ "content": lines })).into_response();
    }
    // GitHub wraps its base64 in lines.
    Json(json!({
        "content": "YQpi\nCmMK\n", "encoding": "base64", "sha": "blob", "size": 6, "path": "a.rs",
        "html_url": "https://github.com/o/r/blob/main/a.rs",
    }))
    .into_response()
}

/// Where `first` is answered, and `rest` once told to, with `head` saying how long both are.
async fn in_parts(
    head: &'static str,
    first: Vec<u8>,
    rest: &'static str,
) -> (String, oneshot::Sender<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let (go, told) = oneshot::channel();
    tokio::spawn(async move {
        let (mut to, _) = listener.accept().await.unwrap();
        let _ = to.read(&mut [0; 1024]).await;
        let head = format!("HTTP/1.1 200 OK\r\n{head}\r\n\r\n");
        to.write_all(head.as_bytes()).await.unwrap();
        // Refused, more than it reads is not waited for.
        if to.write_all(&first).await.is_ok() && told.await.is_ok() {
            to.write_all(rest.as_bytes()).await.unwrap();
        }
    });
    (url, go)
}

/// Takes a while to answer, when it is slow, counting what is asked meanwhile.
async fn slowly(
    AxumState(fake): AxumState<GitHub>,
    request: Request<Body>,
    next: Next,
) -> axum::response::Response {
    let count = |by: isize| {
        let (now, most) = &mut fake.lock().unwrap().under_way;
        *now = now.wrapping_add_signed(by);
        *most = (*most).max(*now);
    };
    if fake.lock().unwrap().slow {
        count(1);
        tokio::time::sleep(Duration::from_millis(50)).await;
        count(-1);
    }
    next.run(request).await
}

/// The files or commits of a repository, as what is asked for names.
async fn listed(AxumState(fake): AxumState<GitHub>, uri: Uri) -> Json<Value> {
    (fake.lock().unwrap().asked).push(("listed".into(), json!(uri.to_string())));
    if uri.path().ends_with("/commits") {
        return match uri.query().unwrap().contains("none") {
            true => Json(json!([])),
            false => Json(json!([{
                "sha": "c1", "author": { "login": "ann", "avatar_url": "https://x/a" },
                "commit": { "message": "add it\n\nbody", "author": { "date": "2026-12-20T01:00:00Z" } },
            }])),
        };
    }
    Json(
        json!({ "truncated": uri.path().ends_with("/huge"), "tree": [
        { "path": "src", "type": "tree" },
        { "path": "src/a.rs", "type": "blob", "size": 6 },
        { "path": "vendor/x", "type": "commit" },
    ] }),
    )
}

/// A repository's releases, or the one of a tag, drawn as they are asked to be.
async fn released(AxumState(fake): AxumState<GitHub>, headers: HeaderMap, uri: Uri) -> Json<Value> {
    assert_eq!(headers["accept"], "application/vnd.github.html+json");
    (fake.lock().unwrap().asked).push(("released".into(), json!(uri.to_string())));
    let release = json!({
        "tag_name": "v1", "name": "One", "draft": false, "prerelease": true,
        "body_html": "<p>first</p>", "author": { "login": "ann", "id": 1 }, "html_url": "https://x/v1",
        "published_at": null, "created_at": "2026-12-20T01:00:00Z",
        "assets": [{ "name": "a.zip", "size": 5, "download_count": 2, "id": 1, "browser_download_url": "https://x/a.zip" }],
    });
    match uri.path().ends_with("/releases") {
        true => Json(json!([release])),
        false => Json(release),
    }
}

async fn put_contents(
    AxumState(fake): AxumState<GitHub>,
    uri: Uri,
    Json(body): Json<Value>,
) -> Json<Value> {
    (fake.lock().unwrap().asked).push(("put".into(), json!([uri.path(), body])));
    Json(json!({ "commit": { "sha": "d".repeat(40) } }))
}

/// A repository that was renamed, as GitHub answers for its old name.
async fn renamed(headers: HeaderMap, uri: Uri) -> axum::response::Response {
    let host = headers[header::HOST].to_str().unwrap();
    let rest = uri.path().trim_start_matches("/repos/o/renamed");
    let to = format!("http://{host}/repositories/5{rest}");
    (StatusCode::MOVED_PERMANENTLY, [(header::LOCATION, to)]).into_response()
}

/// The site at `origin` with a GitHub of its own, in a browser keeping its cookies.
async fn site(origin: &str) -> (TestServer, GitHub) {
    site_with(config(origin)).await
}

/// The site `config` describes, as [`site`] makes it.
async fn site_with(config: Config) -> (TestServer, GitHub) {
    let (router, github) = routes_with(config).await;
    (TestServer::builder().save_cookies().build(router), github)
}

/// The routes of the site `config` describes, with a GitHub of its own.
async fn routes_with(config: Config) -> (Router, GitHub) {
    let github: GitHub = Arc::new(Mutex::new(Fake {
        login: "Ann".into(),
        expires_in: 28800,
        installations: 1,
        ..Fake::default()
    }));
    let fake = Router::new()
        .route("/login/oauth/access_token", post(token))
        .route("/user", get(user))
        .route("/user/installations", get(installations))
        .route("/user/installations/{id}/repositories", get(repositories))
        .route("/user/repos", get(repositories))
        .route("/notifications", get(notified).put(notified))
        .route(
            "/repos/{owner}/{repo}/notifications",
            get(notified).put(notified),
        )
        .route(
            "/notifications/threads/{id}",
            patch(notified).delete(notified),
        )
        .route("/applications/{id}/token", delete(revoke))
        .route("/graphql", post(graphql))
        .route("/markdown", post(markdown))
        .route("/repos/{owner}/{repo}/pulls/{number}/files", get(files))
        .route("/repos/{owner}/{repo}/pulls/{number}/commits", get(commits))
        .route("/repos/{owner}/{repo}/compare/{*spec}", get(compared))
        .route(
            "/repos/{owner}/{repo}/pulls/{number}",
            get(head).patch(rest),
        )
        .route(
            "/repos/{owner}/{repo}/issues/{number}/assignees",
            post(rest).delete(rest),
        )
        .route(
            "/repos/{owner}/{repo}/issues/{number}",
            patch(rest).get(rest),
        )
        .route("/repos/{owner}/{repo}/pulls/{number}/merge", put(rest))
        .route(
            "/repos/{owner}/{repo}/pulls/{number}/update-branch",
            put(rest),
        )
        .route(
            "/repos/{owner}/{repo}/pulls/{number}/reviews/{review}/dismissals",
            put(rest),
        )
        .route(
            "/repos/{owner}/{repo}/pulls/{number}/requested_reviewers",
            post(rest).delete(rest).get(rest),
        )
        .route("/repos/{owner}/{repo}/assignees", get(rest))
        .route("/repos/{owner}/{repo}/issues/{number}/labels", post(rest))
        .route(
            "/repos/{owner}/{repo}/issues/{number}/labels/{name}",
            delete(rest),
        )
        .route("/repos/{owner}/{repo}/labels", get(rest))
        .route("/repos/{owner}/{repo}/milestones", get(rest))
        .route("/repos/{owner}/{repo}/activity", get(rest))
        .route("/repos/{owner}/{repo}/issues", post(rest))
        .route("/repos/{owner}/{repo}/pulls", post(rest))
        .route("/repos/{owner}/{repo}/git/refs", post(rest))
        .route(
            "/repos/{owner}/{repo}/issues/{number}/lock",
            put(rest).delete(rest),
        )
        .route("/repos/{owner}/{repo}/actions/jobs/{job}/logs", get(rest))
        .route(
            "/repos/{owner}/{repo}/actions/runs/{run}/rerun-failed-jobs",
            post(rest),
        )
        .route(
            "/repos/{owner}/{repo}/actions/runs/{run}/cancel",
            post(rest),
        )
        .route(
            "/repos/{owner}/{repo}/actions/runs/{run}/approve",
            post(rest),
        )
        .route("/search/code", get(code_found))
        .route("/repos/{owner}/{repo}/check-runs/{id}", get(rest))
        .route(
            "/repos/{owner}/{repo}/check-runs/{id}/annotations",
            get(rest),
        )
        .route("/repos/{owner}/{repo}/actions/runs", get(rest))
        .route("/repos/{owner}/{repo}/actions/runs/{run}", get(rest))
        .route("/repos/{owner}/{repo}/actions/runs/{run}/jobs", get(rest))
        .route(
            "/repos/{owner}/{repo}/actions/runs/{run}/artifacts",
            get(rest),
        )
        .route("/repos/{owner}/{repo}/actions/workflows", get(rest))
        .route("/repos/{owner}/{repo}/environments", get(rest))
        .route(
            "/repos/{owner}/{repo}/actions/workflows/{id}/dispatches",
            post(rest),
        )
        .route(
            "/repos/{owner}/{repo}/actions/workflows/{id}/runs",
            get(rest),
        )
        .route("/repos/{owner}/{repo}/actions/runs/{run}/rerun", post(rest))
        .route(
            "/repos/{owner}/{repo}/actions/runs/{run}/pending_deployments",
            get(rest).post(rest),
        )
        .route("/repos/{owner}/{repo}/actions/jobs/{job}/rerun", post(rest))
        .route("/repos/{owner}/{repo}", get(rest))
        .route("/repos/{owner}/{repo}/stacks", post(stacking))
        .route(
            "/repos/{owner}/{repo}/stacks/{stack}/{what}",
            post(stacking),
        )
        .route(
            "/repos/{owner}/{repo}/pulls/{number}/merge-async",
            put(stacking),
        )
        .route(
            "/repos/{owner}/{repo}/pulls/{number}/merge-async/{uuid}",
            get(stacking),
        )
        .route("/raw-log", get(raw_log))
        .route("/repos/o/renamed/{*rest}", get(renamed).post(renamed))
        .route("/repositories/5/issues/{number}/comments", post(posted))
        .route("/repositories/5/contents/{*path}", get(contents))
        .route("/repositories/5/actions/jobs/{job}/logs", get(rest))
        .route(
            "/repositories/5/pulls/{number}/commits",
            get(|| async { Json(json!([{ "sha": "1", "commit": { "message": "moved" } }])) }),
        )
        // An answer cut short.
        .route(
            "/repos/o/cut/pulls/{number}/commits",
            get(|| async { r#"[{ "sha": "1", "com"# }),
        )
        // Answers longer than are read.
        .route(
            "/repos/o/vast/pulls/{number}/commits",
            get(|| async { vec![b' '; detente::github::JSON_LIMIT + 1] }),
        )
        .route(
            "/repos/o/vast/git/trees/HEAD",
            get(|| async { vec![b' '; detente::github::TREE_LIMIT + 1] }),
        )
        .route(
            "/repos/{owner}/{repo}/contents/{*path}",
            get(contents).put(put_contents),
        )
        .route("/repos/{owner}/{repo}/commits/{sha}", get(commit))
        .route("/repos/{owner}/{repo}/commits/{sha}/comments", post(posted))
        .route(
            "/repos/{owner}/{repo}/comments/{id}",
            patch(rest).delete(rest),
        )
        .route("/repos/{owner}/{repo}/commits", get(listed))
        .route("/repos/{owner}/{repo}/releases", get(released))
        .route("/repos/{owner}/{repo}/releases/tags/{tag}", get(released))
        .route("/repos/{owner}/{repo}/releases/{id}", get(released))
        .route("/repos/{owner}/{repo}/git/trees/{*at}", get(listed))
        .route("/repos/{owner}/{repo}/contents/", get(contents))
        .route(
            "/repos/{owner}/{repo}/issues/{number}/comments",
            post(posted),
        )
        .route(
            "/repos/{owner}/{repo}/pulls/{number}/comments",
            post(posted),
        )
        .route("/repos/{owner}/{repo}/pulls/{number}/reviews", post(posted))
        .layer(from_fn_with_state(github.clone(), slowly))
        .with_state(github.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    github.lock().unwrap().url = url.clone();
    tokio::spawn(async move { axum::serve(listener, fake).await.unwrap() });

    let state = service::init(Config {
        github_url: url.clone(),
        api_url: url,
        ..config
    });
    (service::router(state.unwrap()), github)
}

fn config(origin: &str) -> Config {
    Config {
        enabled: true,
        origin: origin.into(),
        moved_from: Vec::new(),
        client_id: "Iv1.test".into(),
        client_secret: "secret".into(),
        oauth_client_id: String::new(),
        oauth_client_secret: String::new(),
        app_slug: "detente-test".into(),
        session_key: "k".repeat(32),
        allowed_users: vec!["ann".into()],
        github_url: String::new(),
        api_url: String::new(),
    }
}

fn location(response: &TestResponse) -> String {
    response.header("location").to_str().unwrap().to_owned()
}

/// The query of the GitHub page `/login` goes to.
async fn login(server: &TestServer, next: &str) -> HashMap<String, String> {
    let response = server.get("/login").add_query_param("next", next).await;
    response.assert_status(StatusCode::SEE_OTHER);
    let url = reqwest::Url::parse(&location(&response)).unwrap();
    assert_eq!(url.path(), "/login/oauth/authorize");
    url.query_pairs().into_owned().collect()
}

async fn callback(server: &TestServer, code: &str, state: &str) -> TestResponse {
    let back = server.get("/callback").add_query_param("code", code);
    back.add_query_param("state", state).await
}

async fn sign_in(server: &TestServer) {
    let sent = login(server, "/").await;
    let back = callback(server, "good", &sent["state"]).await;
    back.assert_status(StatusCode::SEE_OTHER);
}

fn asked(github: &GitHub, what: &str) -> Vec<Value> {
    let fake = github.lock().unwrap();
    let of = fake.asked.iter().filter(|(asked, _)| asked == what);
    of.map(|(_, with)| with.clone()).collect()
}

/// DWEB-1
#[test]
fn a_site_missing_a_setting_does_not_start() {
    assert!(service::init(config(ORIGIN)).is_ok());
    type Change = fn(&mut Config);
    let without: [(&str, Change); 3] = [
        ("CLIENT_ID", |c| c.client_id.clear()),
        ("CLIENT_SECRET", |c| c.client_secret.clear()),
        ("SESSION_KEY", |c| c.session_key = "short".into()),
    ];
    for (name, change) in without {
        let mut config = config(ORIGIN);
        change(&mut config);
        let said = service::init(config).err().unwrap();
        assert!(said.contains(name), "{said}");
    }
}

/// DWEB-2
#[tokio::test]
async fn the_site_is_on_its_own_host_and_nothing_else_is() {
    let others = Router::new().fallback(|| async { "others" });
    let site = service::router(
        service::init(config("https://detente.example"))
            .ok()
            .unwrap(),
    );
    let server = TestServer::new(service::by_host(others, "detente.example".into(), site));
    for host in ["detente.example", "Detente.Example:443"] {
        let page = server.get("/search").add_header("host", host).await;
        assert!(page.text().contains("/app.js"), "{host}");
        // Another site's page is an account's name here.
        let other = server.get("/nod").add_header("host", host).await;
        assert_eq!(other.header("location"), "/user/nod", "{host}");
        let other = server.get("/nod.js").add_header("host", host).await;
        other.assert_status_not_found();
    }
    for host in ["kominick.com", "detente.example.evil.com"] {
        let page = server.get("/").add_header("host", host).await;
        assert_eq!(page.text(), "others", "{host}");
    }
}

/// DWEB-151
#[tokio::test]
async fn a_host_of_before_leads_to_the_one_now() {
    let others = Router::new().fallback(|| async { "others" });
    let state = service::init(Config {
        moved_from: vec!["before.example".into(), "first.example".into()],
        ..config("https://detente.example")
    });
    let server = TestServer::new(service::on_hosts(others, state.ok().unwrap(), |site| site));
    let at = |host: &'static str, path: &str| server.get(path).add_header("host", host);
    let page = "/pr/o/r/7?commit=abc1234&q=%22%3Cb%3E";
    for host in ["before.example", "First.Example:443", "www.detente.example"] {
        let there = at(host, page).await;
        there.assert_status(StatusCode::PERMANENT_REDIRECT);
        assert_eq!(location(&there), format!("https://detente.example{page}"));
    }

    // A browser gets a page, as it may keep something there.
    let html = "text/html,application/xhtml+xml,*/*;q=0.8";
    let there = at("before.example", page).add_header("accept", html).await;
    there.assert_status_ok();
    let to = "https://detente.example/pr/o/r/7?commit=abc1234&amp;q=%22%3Cb%3E";
    assert!(there.text().contains(&format!("href=\"{to}\"")));
    assert!(!there.text().contains("{{"), "{}", there.text());
    let policy = there.header("content-security-policy");
    assert!(policy.to_str().unwrap().contains("script-src 'self';"));

    // What that page and the app that is still open there ask for.
    for (path, has) in [
        ("/moved.js", "localStorage"),
        ("/sw.js", "unregister"),
        ("/app.css", ".landing"),
        ("/icon.svg", "<svg"),
    ] {
        let file = at("before.example", path).await;
        file.assert_status_ok();
        assert!(file.text().contains(has), "{path}");
    }
    let refused = at("before.example", "/api/me").await;
    refused.assert_status(StatusCode::GONE);
    let said = "detente is at detente.example now: load this page again to go there.";
    assert_eq!(refused.json::<Value>()["error"], said);
    let sent = server
        .post("/api/viewed")
        .add_header("host", "before.example");
    sent.await.assert_status(StatusCode::GONE);

    let site = at("detente.example", "/search").await;
    assert!(site.text().contains("/app.js"));
    for host in ["kominick.example", "www.before.example"] {
        assert_eq!(at(host, "/").await.text(), "others", "{host}");
    }
}

/// DWEB-3
#[tokio::test]
async fn pages_run_only_their_own_script() {
    let (server, _) = site(ORIGIN).await;
    for path in ["/", "/about", "/pr/o/r/7", "/app.js", "/app.css", "/api/me"] {
        let response = server.get(path).await;
        let policy = response.header("content-security-policy");
        let policy = policy.to_str().unwrap();
        assert!(policy.contains("default-src 'none'; script-src 'self';"));
        assert_eq!(response.header("referrer-policy"), "no-referrer");
        // Only the pages for anyone may be listed by a search engine (DWEB-45).
        let listed = if path == "/" || path == "/about" {
            "all"
        } else {
            "noindex"
        };
        assert_eq!(response.header("x-robots-tag"), listed, "{path}");
    }
    // The document says nothing of the reader: going back shows the page as it was left.
    let search = server.get("/search").await;
    assert_eq!(search.header("cache-control"), "no-cache");
    let me = server.get("/api/me").await;
    assert_eq!(me.header("cache-control"), "private, no-store");
}

/// DWEB-4, DWEB-5
#[tokio::test]
async fn signing_in_goes_to_github_and_back_to_the_page() {
    let (server, github) = site(ORIGIN).await;
    server.get("/api/me").await.assert_status_unauthorized();
    let sent = login(&server, "/pr/o/r/7").await;
    assert_eq!(sent["client_id"], "Iv1.test");
    assert_eq!(sent["redirect_uri"], format!("{ORIGIN}/callback"));
    assert_eq!(sent["code_challenge_method"], "S256");

    let back = callback(&server, "good", &sent["state"]).await;
    back.assert_status(StatusCode::SEE_OTHER);
    assert_eq!(location(&back), "/pr/o/r/7");
    let exchanged = &asked(&github, "token")[0];
    assert_eq!(exchanged["client_secret"], "secret");
    let verifier = exchanged["code_verifier"].as_str().unwrap();
    let challenge = {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        URL_SAFE_NO_PAD.encode(common::crypto::sha256(verifier.as_bytes()))
    };
    assert_eq!(sent["code_challenge"], challenge);

    let me: Value = server.get("/api/me").await.json();
    assert_eq!(me["login"], "Ann");
    let choose = me["repositories"].as_str().unwrap();
    assert!(choose.ends_with("/apps/detente-test/installations/new"));

    // Used once: coming back to it, as with the browser's back button, is no failure while
    // signed in.
    let again = callback(&server, "good", &sent["state"]).await;
    again.assert_status(StatusCode::SEE_OTHER);
    assert_eq!(location(&again), "/");
    assert_eq!(asked(&github, "token").len(), 1);
    // Nor is thinking better of another sign in.
    let sent = login(&server, "/pr/o/r/8").await;
    let kept = server
        .get("/callback")
        .add_query_param("error", "access_denied")
        .add_query_param("state", &sent["state"])
        .await;
    assert_eq!(location(&kept), "/pr/o/r/8");
    let me: Value = server.get("/api/me").await.json();
    assert_eq!(me["login"], "Ann");
}

/// DWEB-4
#[tokio::test]
async fn signing_in_from_a_long_address_goes_back_to_its_page() {
    let (server, _) = site("https://detente.example").await;
    let some = format!("/issue/o/r/new?body={}", "x".repeat(2400));
    let more = format!("/issue/o/r/new?body={}", "\"".repeat(2400));
    for (from, to) in [(&*some, &*some), (&more, "/issue/o/r/new")] {
        let sent = server.get("/login").add_query_param("next", from).await;
        let cookie = sent.header("set-cookie");
        let kept = cookie.to_str().unwrap().split(';').next().unwrap();
        // Browsers drop a longer one.
        assert!(kept.len() <= 4096, "{}", kept.len());
        let url = reqwest::Url::parse(&location(&sent)).unwrap();
        let state = url.query_pairs().find(|(name, _)| name == "state");
        let back = callback(&server, "good", &state.unwrap().1).await;
        assert_eq!(location(&back), to);
    }
}

/// DWEB-4
#[tokio::test]
async fn an_answer_to_another_sign_in_is_refused() {
    let (server, github) = site(ORIGIN).await;
    callback(&server, "good", "x")
        .await
        .assert_status_bad_request();
    login(&server, "/").await;
    callback(&server, "good", "x")
        .await
        .assert_status_bad_request();
    assert!(asked(&github, "token").is_empty());

    let sent = login(&server, "/pr/o/r/7?a=1&b=2").await;
    let refused = callback(&server, "bad", &sent["state"]).await;
    refused.assert_status(StatusCode::BAD_GATEWAY);
    // Trying again leads to the same page.
    let to = "href=\"/login?with=app&amp;next=%2Fpr%2Fo%2Fr%2F7%3Fa%3D1%26b%3D2\"";
    assert!(refused.text().contains(to), "{}", refused.text());
    server.get("/api/me").await.assert_status_unauthorized();
    // DWEB-56: sign ins are counted.
    sign_in(&server).await;
    server
        .get("/status")
        .await
        .assert_json(&json!({ "signed_in": 1, "refused": 0, "failed": 1 }));
}

/// DWEB-57, DWEB-58
#[tokio::test]
async fn a_commit_a_comparison_and_code_are_read_without_a_pull_request() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let one = server
        .get("/api/repo/o/r/changes?to=abc1234")
        .await
        .json::<Value>();
    assert_eq!(one["title"], "fix it");
    assert_eq!(one["body"], "and why");
    assert_eq!(one["author"], "ann");
    assert_eq!(one["head"], "c".repeat(40));
    assert_eq!(one["base"], "b".repeat(40));
    assert_eq!(one["parents"], json!(["b".repeat(40)]));
    assert_eq!(asked(&github, "commit"), [json!("abc1234")]);
    // What it is of: a fork's pull requests have numbers that are others here.
    server
        .get("/api/repo/o/r/commit/abc1234")
        .await
        .assert_json(&json!({
            "checks": "SUCCESS", "pulls": [{ "number": 7, "title": "fix it", "state": "MERGED" }],
            "comments": { "totalCount": 1, "nodes": [{ "id": "CC_1", "path": "a.rs", "position": 2 }] },
        }));
    let odd = server.get("/api/repo/o/r/commit/main").await;
    odd.assert_status_not_found();

    let range = server
        .get("/api/repo/o/r/changes?from=main&to=fix-it")
        .await
        .json::<Value>();
    assert_eq!(range["title"], "main...fix-it");
    assert_eq!(range["diverged"], true);
    assert_eq!(range["files"][0]["path"], "a.rs");
    assert_eq!(range["head"], format!("{:040}", 2), "the last commit");
    assert_eq!(range["commits"][0]["message"], "change 2", "newest first");
    assert_eq!(asked(&github, "compare"), [json!("main...fix-it")]);

    // Tags of packages and a fork's branch, whose names are encoded.
    let odd = "from=%40a%2Fb%401.0&to=ann%3Afix%2Bit";
    let range = server.get(&format!("/api/repo/o/r/changes?{odd}")).await;
    range.assert_status_ok();
    assert_eq!(asked(&github, "compare")[1], "@a/b@1.0...ann:fix+it");

    let listed = server
        .get("/api/repo/o/r/tree?ref=v1.0")
        .await
        .json::<Value>();
    let names: Vec<&str> = listed["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["lib", "Zed", "a.rs", "b.rs"], "directories first");
    let file = server
        .get("/api/repo/o/r/tree?path=/src/a.rs")
        .await
        .json::<Value>();
    assert_eq!(file["file"]["text"], "a\nb\nc\n");
    let huge = server
        .get("/api/repo/o/r/tree?path=huge.rs")
        .await
        .json::<Value>();
    assert_eq!(huge["file"]["text"], Value::Null);
    let read = asked(&github, "contents");
    assert_eq!(read[0], "/repos/o/r/contents/?ref=v1.0");
    assert_eq!(read[1], "/repos/o/r/contents/src/a.rs");

    let commit = "c".repeat(40);
    let raw = server
        .get(&format!("/api/repo/o/r/raw?path=a.rs&ref={commit}"))
        .await;
    raw.assert_status_ok();

    for path in [
        "/api/repo/o/r/changes?to=a..b",
        "/api/repo/o/r/changes?from=/x&to=main",
        "/api/repo/o/r/changes?to=a%20b",
        "/api/repo/o/r/tree?ref=a%3Fb",
        "/api/repo/o/r/tree?path=a/../b",
    ] {
        let refused = server.get(path).await;
        refused.assert_status_not_found();
    }

    // GitHub's own paths lead to the pages, and the pages are the app's.
    let moved = server.get("/o/r/commit/abc1234").await;
    assert_eq!(moved.header("location"), "/commit/o/r/abc1234");
    let moved = server.get("/o/r/compare/main...feat/x").await;
    assert_eq!(moved.header("location"), "/compare/o/r/main...feat/x");
    let moved = server.get("/o/r/compare/v1@2...ann:feat/x").await;
    assert_eq!(moved.header("location"), "/compare/o/r/v1%402...ann:feat/x");
    // A list with a filter is the search for the same.
    for (path, to) in [
        ("/o/r/pulls", "/pr/o/r"),
        ("/o/r/issues?page=2", "/issues/o/r"),
        (
            "/o/r/pulls?q=is%3Aopen+label%3A%22a+b%22",
            "/search?q=repo%3Ao%2Fr%20is%3Aopen%20label%3A%22a%20b%22",
        ),
        (
            "/o/r/issues?q=is%3Aopen",
            "/search?q=repo%3Ao%2Fr%20is%3Aopen&issues=true",
        ),
        (
            "/o/r/issues?q=is%3Apr+x",
            "/search?q=repo%3Ao%2Fr%20is%3Apr%20x",
        ),
    ] {
        assert_eq!(server.get(path).await.header("location"), to);
    }
    let odd = server.get("/o/r%20x/pulls?q=x").await;
    odd.assert_status_not_found();
    // Two dots, one ref, and the last commit of a branch lead there too, as at GitHub.
    for (path, to) in [
        ("/o/r/compare/v1..feat/x", "/compare/o/r/v1...feat/x"),
        ("/o/r/compare/feat/x", "/compare/o/r/HEAD...feat/x"),
        ("/o/r/commit/feat%2Fx", "/commit/o/r/feat%2Fx"),
    ] {
        assert_eq!(server.get(path).await.header("location"), to);
    }
    for odd in [
        "/o/r/compare/a%20b",
        "/o/r/compare/a...b...c",
        "/o/r/commit/a..b",
    ] {
        server.get(odd).await.assert_status_not_found();
    }
    let none = server.get("/api/repo/o/r/changes?to=0000000").await;
    none.assert_status_not_found();
    for page in [
        "/commit/o/r/abc1234",
        "/compare/o/r/main...feat/x",
        "/code/o/r",
    ] {
        let shell = server.get(page).await;
        shell.assert_status_ok();
        assert!(shell.text().contains("app.js"), "{page}");
    }
}

/// DWEB-5
#[tokio::test]
async fn session_cookies_are_the_hosts_own_and_hold_no_readable_token() {
    let (server, _) = site("https://detente.example").await;
    let sent = login(&server, "/").await;
    let back = callback(&server, "good", &sent["state"]).await;
    let cookies: Vec<_> = back.iter_headers_by_name("set-cookie").collect();
    let mut cookies = cookies.iter().map(|c| c.to_str().unwrap());
    let session = cookies.find(|c| c.starts_with("__Host-detente="));
    let session = session.unwrap();
    for part in ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"] {
        assert!(session.contains(part), "{part}: {session}");
    }
    // Three letters could be there by chance, so the name of the field with the login is looked for.
    assert!(!session.contains("first") && !session.contains("login"));

    let tampered = session
        .split(';')
        .next()
        .unwrap()
        .replace("detente=", "detente=A");
    let (other, _) = site("https://detente.example").await;
    let me = other.get("/api/me").add_header("cookie", tampered).await;
    me.assert_status_unauthorized();
}

/// DWEB-6
#[tokio::test]
async fn only_allowed_users_sign_in() {
    let (server, github) = site(ORIGIN).await;
    github.lock().unwrap().login = "mallory".into();
    let sent = login(&server, "/").await;
    let back = callback(&server, "good", &sent["state"]).await;
    back.assert_status_forbidden();
    assert_eq!(
        asked(&github, "revoke"),
        [json!({ "access_token": "first" })]
    );
    server.get("/api/me").await.assert_status_unauthorized();
}

/// DWEB-6
#[tokio::test]
async fn anyone_signs_in_when_no_logins_are_listed() {
    let mut open = config(ORIGIN);
    open.allowed_users.clear();
    let (server, github) = site_with(open).await;
    github.lock().unwrap().login = "mallory".into();
    sign_in(&server).await;
    assert!(asked(&github, "revoke").is_empty());
    let me = server.get("/api/me").await;
    assert_eq!(me.json::<Value>()["login"], "mallory");
}

/// DWEB-38
#[tokio::test]
async fn large_files_are_refused_and_the_larger_reads_are_counted() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let commit = "c".repeat(40);
    let big = server
        .get(&format!("/api/pull/o/r/7/raw?path=big.bin&ref={commit}"))
        .await;
    big.assert_status(StatusCode::PAYLOAD_TOO_LARGE);
    big.assert_json(&json!({ "error": "Too large to show here.", "kind": "too_large" }));
    // The same of one whose length GitHub does not say, and of any answer.
    let most = vec![0; detente::github::RAW_LIMIT];
    for (rest, status) in [("", StatusCode::OK), ("x", StatusCode::PAYLOAD_TOO_LARGE)] {
        let (parts, go) = in_parts("connection: close", most.clone(), rest).await;
        github.lock().unwrap().parts = parts;
        go.send(()).unwrap();
        let raw = server
            .get(&format!("/api/pull/o/r/7/raw?path=parts.png&ref={commit}"))
            .await;
        raw.assert_status(status);
    }
    let vast = server.get("/api/pull/o/vast/7/commits").await;
    vast.assert_status(StatusCode::PAYLOAD_TOO_LARGE);

    // 120 a minute for each login: three were made above.
    for _ in 0..117 {
        server.get("/api/search?q=x").await.assert_status_ok();
    }
    let over = server.get("/api/search?q=x").await;
    over.assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(over.header("retry-after"), "60");
    for path in [
        format!("/api/pull/o/r/7/raw?path=a.rs&ref={commit}"),
        "/api/pull/o/r/7/log/11".to_owned(),
    ] {
        server
            .get(&path)
            .await
            .assert_status(StatusCode::TOO_MANY_REQUESTS);
    }
    let one = json!({ "path": "a.rs", "start": 1, "end": 1, "text": "x" });
    let commit = json!({ "commit": commit, "items": [one] });
    write(&server, "/api/pull/o/r/7/suggestions", commit)
        .await
        .assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(asked(&github, "variables").len(), 117, "none sent on");
    // Other reads go on.
    server.get("/api/pulls").await.assert_status_ok();
}

/// DWEB-38
#[tokio::test]
async fn a_file_is_passed_on_as_it_arrives() {
    let (router, github) = routes_with(config(ORIGIN)).await;
    let server = TestServer::new(router.clone());
    let sent = server.get("/login").await;
    let to = reqwest::Url::parse(&location(&sent)).unwrap();
    let (_, state) = to.query_pairs().find(|(name, _)| name == "state").unwrap();
    let back = server.get("/callback").add_cookies(sent.cookies());
    let back = back.add_query_params([("code", "good"), ("state", &state)]);
    let session = back.await.cookie("detente");

    let (parts, go) = in_parts("content-length: 10", b"first".to_vec(), "later").await;
    github.lock().unwrap().parts = parts;
    let raw = format!("/api/pull/o/r/7/raw?path=parts.png&ref={}", "c".repeat(40));
    let raw = Request::get(raw).header("cookie", session.stripped().to_string());
    let raw = router.oneshot(raw.body(Body::empty()).unwrap());
    let soon = Duration::from_secs(20);
    let raw = tokio::time::timeout(soon, raw)
        .await
        .expect("answered before all is here")
        .unwrap();
    assert_eq!(raw.status(), StatusCode::OK);
    assert_eq!(raw.headers()["content-type"], "image/png");
    let mut body = raw.into_body();
    let mut next = async || -> Bytes {
        let part = std::future::poll_fn(|cx| Pin::new(&mut body).poll_frame(cx));
        let part = tokio::time::timeout(soon, part)
            .await
            .expect("sent on at once");
        part.unwrap().unwrap().into_data().unwrap()
    };
    assert_eq!(next().await, "first");
    go.send(()).unwrap();
    assert_eq!(next().await, "later");
}

/// DWEB-38
#[tokio::test]
async fn two_trees_are_read_at_once() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    github.lock().unwrap().slow = true;
    let read = || async { server.get("/api/repo/o/r/files").await };
    for files in <[_; 4]>::from(tokio::join!(read(), read(), read(), read())) {
        assert_eq!(files.json::<Value>()["more"], false);
    }
    assert_eq!(github.lock().unwrap().under_way, (0, 2));
}

/// DWEB-101
#[tokio::test]
async fn what_does_not_wait_for_another_answer_is_asked_for_at_once() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let one = |path: &str| json!({ "path": path, "start": 2, "end": 2, "text": "x" });
    let six = ["a", "b", "c", "d", "e", "f"].map(one);
    let applied = json!({ "commit": "c".repeat(40), "items": six });
    for (path, body, most) in [
        // The run, its jobs, and what the reader may do.
        ("/api/repo/o/r/run/5", None, 3),
        ("/api/repo/o/r/runs?state=going", None, 4),
        // Down from the pull request, and up.
        ("/api/pull/o/r/22/stack", None, 1),
        ("/api/pull/o/r/30/stack", None, 2),
        // The pages after the first.
        ("/api/pull/o/r/7/commits", None, 2),
        ("/api/repo/o/many/labels", None, 19),
        // Not all of the files that suggestions change.
        ("/api/pull/o/r/7/suggestions", Some(applied), 4),
    ] {
        {
            let mut fake = github.lock().unwrap();
            (fake.slow, fake.under_way) = (true, (0, 0));
        }
        let answer = match body {
            Some(body) => write(&server, path, body).await,
            None => server.get(path).await,
        };
        answer.assert_status_ok();
        assert_eq!(github.lock().unwrap().under_way, (0, most), "{path}");
    }
}

/// DWEB-8
#[tokio::test]
async fn a_renamed_repository_is_read_and_written_where_it_is_now() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let commits = server.get("/api/pull/o/renamed/7/commits").await;
    commits.assert_status_ok();
    assert_eq!(commits.json::<Value>()[0]["message"], "moved");
    // What is written is sent again as it was, not made a read.
    let sent = write(
        &server,
        "/api/pull/o/renamed/7/comment",
        json!({ "body": "hi" }),
    )
    .await;
    sent.assert_status_ok();
    let posted = &asked(&github, "post")[0];
    assert_eq!(posted[0], "/repositories/5/issues/7/comments");
    assert_eq!(posted[1], json!({ "body": "hi" }));
    let commit = "c".repeat(40);
    let raw = format!("/api/pull/o/renamed/7/raw?path=a.rs&ref={commit}");
    server.get(&raw).await.assert_status_ok();
    let log = server.get("/api/pull/o/renamed/7/log/11").await;
    log.assert_status_ok();
    assert_eq!(asked(&github, "log")[0][1], false, "without the token");
}

/// DWEB-47
#[tokio::test]
async fn an_answer_cut_short_is_no_answer_and_a_file_refused_says_why() {
    let (server, _) = site(ORIGIN).await;
    sign_in(&server).await;
    let cut = server.get("/api/pull/o/cut/7/commits").await;
    cut.assert_status(StatusCode::BAD_GATEWAY);
    assert_eq!(cut.json::<Value>()["kind"], "failed");
    let raw = |path: &str| format!("/api/pull/o/r/7/raw?path={path}&ref={}", "c".repeat(40));
    let limited = server.get(&raw("limited.rs")).await;
    limited.assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(limited.header("retry-after"), "90");
    let refused = server.get(&raw("refused.rs")).await;
    refused.assert_status_forbidden();
    assert_eq!(refused.json::<Value>()["kind"], "not_installed");
}

/// DWEB-8
#[tokio::test]
async fn what_github_refuses_to_show_is_told_from_what_it_does_not_find() {
    let (server, _) = site(ORIGIN).await;
    sign_in(&server).await;
    let missing = server.get("/api/pull/kept/r/1").await;
    missing.assert_status_not_found();
    let kept = server.get("/api/pull/kept/r/2").await;
    kept.assert_status(StatusCode::BAD_GATEWAY);
    let said = "GitHub refused: Resource protected by organization SAML enforcement.";
    kept.assert_json(&json!({ "error": said, "kind": "failed" }));
    let part = server.get("/api/pull/kept/r/3").await;
    part.assert_json(&json!({ "title": "Three", "commits": null }));
}

/// DWEB-7
#[tokio::test]
async fn an_expired_token_is_refreshed_once_for_requests_sent_together() {
    let (server, github) = site(ORIGIN).await;
    github.lock().unwrap().expires_in = 1;
    let sent = login(&server, "/").await;
    let back = callback(&server, "good", &sent["state"]).await;
    let old = back.cookie("detente");
    let ask = || async { server.get("/api/pulls").add_cookie(old.clone()).await };
    let (a, b) = tokio::join!(ask(), ask());
    a.assert_status_ok();
    b.assert_status_ok();
    assert_eq!(
        asked(&github, "token").len(),
        2,
        "the sign in and one refresh"
    );
    assert_eq!(asked(&github, "graphql"), ["Bearer second"; 12]);
    assert_ne!(a.cookie("detente").value(), old.value());
}

/// DWEB-7
#[tokio::test]
async fn a_token_refreshed_for_a_browser_that_went_away_is_kept_for_its_next_request() {
    let (server, github) = site(ORIGIN).await;
    github.lock().unwrap().expires_in = 1;
    let sent = login(&server, "/").await;
    let back = callback(&server, "good", &sent["state"]).await;
    let old = back.cookie("detente");
    let ask = || async { server.get("/api/pulls").add_cookie(old.clone()).await };
    let gone = tokio::time::timeout(std::time::Duration::from_millis(30), ask()).await;
    assert!(gone.is_err(), "left while the token was asked for");
    ask().await.assert_status_ok();
    assert_eq!(
        asked(&github, "token").len(),
        2,
        "the sign in and one refresh"
    );
}

/// DWEB-98
#[tokio::test]
async fn an_address_with_nothing_here_leads_to_github() {
    let (server, _) = site(ORIGIN).await;
    let read = async |path: &str, accept: &str| {
        let read = server.get(path).add_header("accept", accept);
        let read = read.expect_failure().await;
        read.assert_status_not_found();
        let guarded = read.maybe_header("content-security-policy").is_some();
        (guarded, read.text())
    };
    let html = "text/html,application/xhtml+xml;q=0.9";
    for (path, to, label) in [
        (
            "/o/r/wiki/Home?a=1&b=2",
            "/o/r/wiki/Home?a=1&amp;b=2\"",
            "Open on GitHub",
        ),
        ("/o/r%20x/pulls", "/o/r%20x/pulls\"", "Open on GitHub"),
        ("/pr/o/r/7/what/else", "\"/\"", "To the first page"),
        ("/api/none", "\"/\"", "To the first page"),
    ] {
        let (guarded, page) = read(path, html).await;
        assert!(
            guarded && page.contains(to) && page.contains(label),
            "{path}: {page}"
        );
        assert!(page.contains("There is no page here for /") && !page.contains("{{"));
    }
    // Only one who reads it is told.
    assert_eq!(read("/o/r/wiki/Home", "*/*").await.1, "");
}

/// DWEB-7
#[tokio::test]
async fn a_token_github_no_longer_takes_signs_out() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    github.lock().unwrap().refuse = Some(StatusCode::UNAUTHORIZED);
    let pulls = server.get("/api/pulls").await;
    pulls.assert_status_unauthorized();
    pulls.assert_json(&json!({ "error": "signed out", "kind": "signed_out", "wider": false }));
    // DWEB-46: the files the browser holds go with it.
    assert_eq!(pulls.header("x-detente-forget"), "1");
    assert_eq!(pulls.maybe_header("clear-site-data"), None);
    let me = server.get("/api/me").await;
    me.assert_status_unauthorized();
    assert_eq!(me.maybe_header("x-detente-forget"), None, "nothing is over");
}

/// DWEB-8
#[tokio::test]
async fn pull_requests_are_read_as_the_user() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    // DWEB-10, DWEB-101: a search for each list.
    let lists = server.get("/api/pulls").await.json::<Value>();
    let names: Vec<&String> = lists.as_object().unwrap().keys().collect();
    let wanted = [
        "assigned",
        "issues",
        "mentioned",
        "mine",
        "requested",
        "reviewed",
    ];
    assert_eq!(names, wanted);
    assert_eq!(
        lists["mine"],
        json!({ "issueCount": 0, "nodes": [] }),
        "{lists}"
    );
    assert_eq!(asked(&github, "graphql"), ["Bearer first"; 6]);
    let searched = asked(&github, "variables");
    let open = "is:open archived:false sort:updated-desc";
    let asks = |kind: &str, whose: &str, first: u32| {
        let wanted = json!({ "found": format!("is:{kind} {open} {whose}"), "first": first });
        assert!(searched.contains(&wanted), "{wanted} in {searched:?}");
    };
    asks("pr", "review-requested:Ann", 50);
    asks("pr", "author:Ann", 30);
    // DWEB-76
    asks("issue", "involves:Ann", 20);

    let pull = server.get("/api/pull/o/r/7").await;
    pull.assert_json(&json!({ "title": "Seven" }));
    // DWEB-61: what was said is read apart, a thread's code cut to the lines it is on.
    let said = server.get("/api/pull/o/r/7/said").await.json::<Value>();
    let hunk = &said["reviewThreads"]["nodes"][0]["hunk"]["nodes"][0]["diffHunk"];
    assert_eq!(hunk, "2\n3\n4\n5");
    // Those after the first 100 are read too, up to one that is refused.
    let threads = said["reviewThreads"]["nodes"].as_array().unwrap().iter();
    let ids: Vec<&Value> = threads.map(|t| &t["id"]).collect();
    assert_eq!(ids, [&Value::Null, &json!("T2"), &json!("T3")]);
    assert_eq!(said["reviewThreads"]["totalCount"], 4);
    let gone = server.get("/api/pull/o/r/8/said").await;
    gone.assert_status_not_found();
    server
        .get("/api/pull/o/r/8")
        .await
        .assert_status_not_found();

    let files = server.get("/api/pull/o/r/7/files?page=2").await;
    files.assert_json(&json!([{
        "path": "new.rs", "from": "old.rs", "status": "renamed",
        "additions": 1, "deletions": 0, "patch": "@@ -1 +1 @@", "generated": false,
    }]));
    let of = json!([["o", "r", 7], { "per_page": "100", "page": "2" }]);
    assert_eq!(asked(&github, "files"), [of]);
    for path in [
        "o/r/7/files?page=0",
        "o/r/7/files?page=31",
        "o/r%3Fx/7/files?page=1",
    ] {
        let refused = server.get(&format!("/api/pull/{path}")).await;
        refused.assert_status_not_found();
    }

    let viewed = server.get("/api/pull/o/r/7/viewed").await;
    viewed.assert_json(&json!(["a", "c"]));
    let marks = server.get("/api/pull/o/r/7/viewed?changed=true").await;
    marks.assert_json(&json!({ "viewed": ["a", "c"], "changed": ["d"] }));

    github.lock().unwrap().refuse = Some(StatusCode::INTERNAL_SERVER_ERROR);
    let failed = server.get("/api/pull/o/r/7").await;
    failed.assert_status(StatusCode::BAD_GATEWAY);
    assert!(failed.text().contains("GitHub said 500"));
    assert_eq!(failed.json::<Value>()["kind"], "failed");

    // DWEB-47: a limit used up is said as one, with when to try again.
    github.lock().unwrap().refuse = Some(StatusCode::TOO_MANY_REQUESTS);
    let limited = server.get("/api/pull/o/r/7").await;
    limited.assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(limited.header("retry-after"), "300");
    limited.assert_json(&json!({
        "error": "GitHub's rate limit for your account is used up. Try again in a few minutes.",
        "kind": "rate_limited", "retry_after": null,
    }));
}

/// DWEB-9
#[tokio::test]
async fn signing_out_ends_the_token_and_only_from_the_site() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    for origin in ["https://evil.example", "null"] {
        let out = server.post("/logout").add_header("origin", origin).await;
        out.assert_status_forbidden();
    }
    server.get("/api/me").await.assert_status_ok();
    let out = server.post("/logout").add_header("origin", ORIGIN).await;
    out.assert_status(StatusCode::NO_CONTENT);
    // DWEB-46: a browser would hold this answer until its cache is cleared, so that is asked for apart.
    assert_eq!(out.header("x-detente-forget"), "1");
    assert_eq!(out.maybe_header("clear-site-data"), None);
    let forget = |origin| server.post("/forget").add_header("origin", origin);
    forget("https://evil.example")
        .await
        .assert_status_forbidden();
    let cleared = forget(ORIGIN).await;
    cleared.assert_status(StatusCode::NO_CONTENT);
    assert_eq!(cleared.header("clear-site-data"), "\"cache\"");
    assert_eq!(
        asked(&github, "revoke"),
        [json!({ "access_token": "first" })]
    );
    server.get("/api/me").await.assert_status_unauthorized();
}

/// DWEB-9
#[tokio::test]
async fn signing_out_with_an_expired_token_ends_the_one_that_follows_it() {
    let (server, github) = site(ORIGIN).await;
    github.lock().unwrap().expires_in = 1;
    let sent = login(&server, "/").await;
    let back = callback(&server, "good", &sent["state"]).await;
    let old = back.cookie("detente");
    // The one that a request sent just before it got, too.
    let read = async { server.get("/api/pulls").add_cookie(old.clone()).await };
    let out = server.post("/logout").add_cookie(old.clone());
    let out = async { out.add_header("origin", ORIGIN).await };
    let (read, out) = tokio::join!(read, out);
    read.assert_status_ok();
    out.assert_status(StatusCode::NO_CONTENT);
    assert_eq!(
        asked(&github, "token").len(),
        2,
        "the sign in and one refresh"
    );
    assert_eq!(
        asked(&github, "revoke"),
        [json!({ "access_token": "second" })]
    );
}

/// A change sent by the site's own page.
async fn write(server: &TestServer, path: &str, body: Value) -> TestResponse {
    server
        .post(path)
        .add_header("origin", ORIGIN)
        .json(&body)
        .await
}

/// What asks GitHub for a text both as written and as HTML.
const FULL: &str = "application/vnd.github.full+json";

/// DWEB-16
#[tokio::test]
async fn changes_are_taken_only_from_the_site() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let body = json!({ "body": "hi" });
    let without = server.post("/api/pull/o/r/7/comment").json(&body).await;
    without.assert_status_forbidden();
    let other = server
        .post("/api/thread/T1/reply")
        .add_header("origin", "https://evil.example");
    other.json(&body).await.assert_status_forbidden();
    assert!(asked(&github, "post").is_empty());
    assert!(asked(&github, "mutation").is_empty());

    let (signed_out, _) = site(ORIGIN).await;
    let refused = write(&signed_out, "/api/pull/o/r/7/comment", body).await;
    refused.assert_status_unauthorized();
}

/// DWEB-17, DWEB-18, DWEB-19, DWEB-39
#[tokio::test]
async fn comments_and_reviews_are_posted_as_the_user() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let commit = "a1".repeat(20);
    let comment = write(&server, "/api/pull/o/r/7/comment", json!({ "body": "hi" })).await;
    comment.assert_json(&json!({
        "id": "IC_9", "createdAt": "2026-12-20T00:00:00Z", "body": "hi", "bodyHTML": "<p>posted</p>",
        "author": { "login": "Ann" }, "viewerCanUpdate": true, "viewerCanDelete": true,
        "reactionGroups": [], "url": "https://github.com/o/r/pull/7#issuecomment-9",
    }));
    // A comment on a line comes back without its thread, which is found by the comment.
    let threads = server.get("/api/pull/o/r/7/threads").await;
    threads.assert_json(&json!([
        { "id": "T1", "comment": "PRRC_1" },
        { "id": "T2", "comment": null },
    ]));
    server
        .get("/api/pull/o/..%2Fx/7/threads")
        .await
        .assert_status_not_found();
    let approve = json!({ "event": "APPROVE", "body": " ", "commit": commit });
    let approved = write(&server, "/api/pull/o/r/7/review", approve).await;
    approved.assert_json(&json!({ "state": "APPROVED" }));
    let change = json!({ "event": "REQUEST_CHANGES", "body": "why", "commit": commit });
    write(&server, "/api/pull/o/r/7/review", change)
        .await
        .assert_status_ok();
    let line =
        json!({ "body": "here", "path": "src/a.rs", "line": 3, "side": "LEFT", "commit": commit });
    write(&server, "/api/pull/o/r/7/line", line)
        .await
        .assert_status_ok();
    let on_file = json!({ "body": "whole", "path": "src/a.rs", "commit": commit });
    write(&server, "/api/pull/o/r/7/file", on_file)
        .await
        .assert_status_ok();
    assert_eq!(
        asked(&github, "post").pop(),
        Some(json!(["/repos/o/r/pulls/7/comments", {
            "body": "whole", "path": "src/a.rs", "commit_id": commit, "subject_type": "file",
        }, FULL]))
    );
    assert_eq!(
        asked(&github, "post")[..4],
        [
            json!(["/repos/o/r/issues/7/comments", { "body": "hi" }, FULL]),
            json!(["/repos/o/r/pulls/7/reviews", { "event": "APPROVE", "commit_id": commit }, FULL]),
            json!(["/repos/o/r/pulls/7/reviews", { "event": "REQUEST_CHANGES", "commit_id": commit, "body": "why" }, FULL]),
            json!(["/repos/o/r/pulls/7/comments", {
            "body": "here", "path": "src/a.rs", "line": 3, "side": "LEFT", "commit_id": commit,
        }, FULL]),
        ]
    );

    let long = "x".repeat(65537);
    for (path, body) in [
        ("comment", json!({ "body": "  " })),
        ("comment", json!({ "body": long })),
        (
            "review",
            json!({ "event": "REQUEST_CHANGES", "body": "", "commit": commit }),
        ),
        (
            "review",
            json!({ "event": "MERGE", "body": "x", "commit": commit }),
        ),
        ("review", json!({ "event": "APPROVE", "commit": "main" })),
        (
            "line",
            json!({ "body": "x", "path": "a", "line": 1, "side": "UP", "commit": commit }),
        ),
        (
            "line",
            json!({ "body": "x", "path": "a", "line": 0, "side": "LEFT", "commit": commit }),
        ),
        (
            "file",
            json!({ "body": " ", "path": "a", "commit": commit }),
        ),
        ("file", json!({ "body": "x", "path": "", "commit": commit })),
        (
            "file",
            json!({ "body": "x", "path": "a", "commit": "main" }),
        ),
    ] {
        let refused = write(&server, &format!("/api/pull/o/r/7/{path}"), body.clone()).await;
        refused.assert_status_bad_request();
    }
    assert_eq!(asked(&github, "post").len(), 5, "the refused were not sent");

    let off = json!({ "body": "x", "path": "a", "line": 999, "side": "RIGHT", "commit": commit });
    let failed = write(&server, "/api/pull/o/r/7/line", off).await;
    failed.assert_status(StatusCode::BAD_GATEWAY);
    assert!(failed.text().contains("line must be part of the diff"));
}

/// DWEB-16
#[tokio::test]
async fn a_write_github_did_not_answer_may_have_gone_through() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    for (body, said) in [
        ("given up", "GitHub said 502 Bad Gateway. "),
        ("lost", "GitHub did not answer. "),
    ] {
        let sent = json!({ "body": body });
        let failed = write(&server, "/api/pull/o/r/7/comment", sent).await;
        failed.assert_status(StatusCode::BAD_GATEWAY);
        let said = format!("{said}This may have gone through: look before you try again.");
        failed.assert_json(&json!({ "error": said, "kind": "unsure" }));
    }
    assert_eq!(asked(&github, "post").len(), 2, "each was sent once");
}

/// DWEB-100
#[tokio::test]
async fn a_review_begun_on_github_is_submitted_with_what_is_added() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let commit = "a1".repeat(20);
    let review = |body: Value| write(&server, "/api/pull/o/r/7/review", body);
    // Without one, there is nothing to send.
    let nothing = json!({ "event": "COMMENT", "commit": commit });
    review(nothing.clone()).await.assert_status_bad_request();

    github.lock().unwrap().begun = true;
    let one = json!({ "body": "one", "path": "a.rs", "line": 3, "side": "LEFT" });
    let two = json!({ "body": "two", "path": "b.rs", "line": 9, "side": "RIGHT", "start_line": 7 });
    let sent =
        json!({ "event": "APPROVE", "body": "ok", "commit": commit, "comments": [one, two] });
    let done = review(sent).await;
    done.assert_json(&json!({ "state": "APPROVE" }));
    review(nothing).await.assert_status_ok();
    // One comment is not taken: the one added before it goes, to be sent again.
    let gone = json!({ "body": "three", "path": "c.rs", "line": 999, "side": "RIGHT" });
    let sent = json!({ "event": "APPROVE", "commit": commit, "comments": [one, gone] });
    let failed = review(sent).await;
    failed.assert_status(StatusCode::BAD_GATEWAY);
    failed.assert_text_contains("GitHub did not take the comment on line 999 of c.rs.");
    // What was pushed since the page was read is not approved unread.
    let moved = review(json!({ "event": "APPROVE", "commit": "b".repeat(40) })).await;
    moved.assert_status_bad_request();

    let add = "addPullRequestReviewThread";
    let first = json!([add, { "review": "PRR_5", "body": "one", "path": "a.rs", "line": 3, "side": "LEFT" }]);
    let last = json!([add, {
        "review": "PRR_5", "body": "three", "path": "c.rs", "line": 999, "side": "RIGHT",
    }]);
    assert_eq!(
        asked(&github, "mutation"),
        [
            first.clone(),
            json!([add, {
                "review": "PRR_5", "body": "two", "path": "b.rs", "line": 9, "side": "RIGHT",
                "from": 7, "fromSide": "RIGHT",
            }]),
            json!(["submitPullRequestReview", { "review": "PRR_5", "event": "APPROVE", "body": "ok" }]),
            json!(["submitPullRequestReview", { "review": "PRR_5", "event": "COMMENT" }]),
            first,
            last,
            json!(["deletePullRequestReviewComment", { "id": "PRRC_3" }]),
        ]
    );
    assert!(asked(&github, "post").is_empty());

    // GitHub takes no comment on a line beside it, which is said with what to do.
    let line =
        json!({ "body": "here", "path": "a.rs", "line": 3, "side": "LEFT", "commit": commit });
    let refused = write(&server, "/api/pull/o/r/7/line", line).await;
    refused.assert_status(StatusCode::BAD_GATEWAY);
    refused.assert_text_contains("Add this to your review, or send your review first.");

    // It can be dropped instead, and only a review is.
    let discard = |id: &'static str| {
        let act = json!({ "action": "discard_review", "id": id });
        write(&server, "/api/pull/o/r/7/act", act)
    };
    let done = discard("PRR_5").await;
    done.assert_json(&json!({ "discarded": true }));
    discard("PRRC_5").await.assert_status_bad_request();
    let last = asked(&github, "mutation").pop();
    assert_eq!(
        last,
        Some(json!(["deletePullRequestReview", { "id": "PRR_5" }]))
    );
}

/// DWEB-100
#[tokio::test]
async fn a_review_whose_submit_got_no_answer_is_looked_at_first() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    github.lock().unwrap().begun = true;
    let one = json!({ "body": "one", "path": "a.rs", "line": 3, "side": "LEFT" });
    let sent = json!({ "event": "APPROVE", "commit": "a1".repeat(20), "comments": [one] });
    let review = async |state: &'static str| {
        github.lock().unwrap().lost = Some(state);
        let done = write(&server, "/api/pull/o/r/7/review", sent.clone()).await;
        let last = asked(&github, "mutation").pop().unwrap();
        (done, last[0] == "deletePullRequestReviewComment")
    };
    // It was taken, so its comments are not taken back.
    let (done, deleted) = review("APPROVED").await;
    done.assert_json(&json!({ "state": "APPROVED" }));
    assert!(!deleted);
    // It was not.
    let (done, deleted) = review("PENDING").await;
    done.assert_status(StatusCode::BAD_GATEWAY);
    let said = "GitHub did not take the review. Try again.";
    done.assert_json(&json!({ "error": said, "kind": "failed" }));
    assert!(deleted);
    // GitHub does not say.
    let (done, deleted) = review("").await;
    done.assert_status(StatusCode::BAD_GATEWAY);
    done.assert_text_contains("It is not known whether GitHub took the review.");
    done.assert_text_contains("\"kind\":\"unsure\"");
    assert!(!deleted);
}

/// DWEB-100
#[tokio::test]
async fn a_comment_of_a_review_that_got_no_answer_is_looked_for() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    github.lock().unwrap().begun = true;
    let on = |body: &str| json!({ "body": body, "path": "a.rs", "line": 3, "side": "LEFT" });
    let sent = json!({ "event": "APPROVE", "commit": "a1".repeat(20), "comments": [on("one"), on("lost")] });
    let review = || write(&server, "/api/pull/o/r/7/review", sent.clone());
    // GitHub has it: it goes with the one before it, to be sent again.
    let done = review().await;
    done.assert_status(StatusCode::BAD_GATEWAY);
    let said = "GitHub did not take the review. Try again.";
    done.assert_json(&json!({ "error": said, "kind": "failed" }));
    let gone = |id: &str| json!(["deletePullRequestReviewComment", { "id": id }]);
    let all = asked(&github, "mutation");
    assert_eq!(all[2..], [gone("PRRC_3"), gone("PRRC_L")]);
    // It does not say.
    github.lock().unwrap().lost = Some("");
    let done = review().await;
    done.assert_status(StatusCode::BAD_GATEWAY);
    done.assert_text_contains("may have some of its comments");
    done.assert_text_contains("\"kind\":\"unsure\"");
}

/// DWEB-16
#[tokio::test]
async fn what_a_page_of_another_login_sends_is_refused() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let login = github.lock().unwrap().login.clone();
    let send = async |login: &str| {
        let sent = server
            .post("/api/thread/T_1/reply")
            .add_header("origin", ORIGIN);
        let sent = sent.add_header("x-detente-login", login);
        sent.json(&json!({ "body": "ok" })).await
    };
    let refused = send("another").await;
    refused.assert_status(StatusCode::CONFLICT);
    refused.assert_text_contains("this page is another's: reload it.");
    assert!(asked(&github, "mutation").is_empty());
    send(&login.to_uppercase()).await.assert_status_ok();
}

/// DWEB-28
#[tokio::test]
async fn a_merge_into_another_branch_than_was_shown_is_refused() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let merge = async |to: &str, into: &str| {
        let sent = json!({ "action": "merge", "method": "SQUASH", "commit": "c".repeat(40), "into": into });
        write(&server, &format!("/api/pull/o/r/20/{to}"), sent).await
    };
    for to in ["act", "stack"] {
        let refused = merge(to, "dev").await;
        refused.assert_status(StatusCode::CONFLICT);
        refused.assert_text_contains("It is opened into main now, not into dev.");
    }
    assert!(asked(&github, "stack").is_empty());
    for to in ["act", "stack"] {
        merge(to, "main").await.assert_status_ok();
    }
}

/// DWEB-20
#[tokio::test]
async fn a_file_that_changed_since_it_was_read_is_not_marked_viewed() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let mark = async |commit: &str| {
        let sent =
            json!({ "pull": "P_1", "path": "a.rs", "viewed": true, "commit": commit.repeat(40) });
        write(&server, "/api/viewed", sent).await
    };
    mark("c").await.assert_status_ok();
    assert_eq!(asked(&github, "mutation").len(), 1);
    let refused = mark("b").await;
    refused.assert_status(StatusCode::CONFLICT);
    refused.assert_text_contains("so this was not marked");
    let last = asked(&github, "mutation").pop().unwrap();
    assert_eq!(last[0], "unmarkFileAsViewed");
}

/// DWEB-158
#[tokio::test]
async fn several_files_are_marked_viewed_in_one_request() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let mark = async |paths: &[&str], viewed: bool, commit: &str| {
        let commit = commit.repeat(40);
        let sent = json!({ "pull": "P_1", "paths": paths, "viewed": viewed, "commit": commit });
        write(&server, "/api/viewed/all", sent).await
    };
    let done = mark(&["a.rs", "b.rs"], true, "c").await;
    done.assert_json(&json!({ "marked": ["a.rs", "b.rs"], "error": null }));
    let both = json!({ "id": "P_1", "p0": "a.rs", "p1": "b.rs" });
    assert_eq!(
        asked(&github, "mutation"),
        [json!(["markFileAsViewed", both])]
    );
    mark(&["a.rs"], false, "b").await.assert_status_ok();
    let last = asked(&github, "mutation").pop().unwrap();
    assert_eq!(last[0], "unmarkFileAsViewed");

    // Those that could be are marked, and it says why one was not.
    let some = mark(&["a.rs", "gone.rs"], true, "c").await;
    some.assert_status_ok();
    let some = some.json::<Value>();
    assert_eq!(some["marked"], json!(["a.rs"]));
    let why = some["error"].as_str().unwrap();
    assert!(why.contains("Could not find the file gone.rs"), "{why}");
    let none = mark(&["gone.rs"], true, "c").await;
    none.assert_status(StatusCode::BAD_GATEWAY);

    // When commits were pushed since, the marks are taken back.
    let moved = mark(&["a.rs", "b.rs"], true, "b").await;
    moved.assert_status(StatusCode::CONFLICT);
    moved.assert_text_contains("so these were not marked");
    let last = asked(&github, "mutation").pop().unwrap();
    assert_eq!(last, json!(["unmarkFileAsViewed", both]));

    let many = vec!["a.rs"; 26];
    for paths in [&[][..], &[""], &many] {
        let refused = mark(paths, true, "c").await;
        refused.assert_status_bad_request();
    }
}

/// DWEB-17, DWEB-20
#[tokio::test]
async fn threads_are_replied_to_and_resolved_and_files_marked_viewed() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let reply = write(&server, "/api/thread/T_1/reply", json!({ "body": "ok" })).await;
    reply.assert_json(&json!({ "bodyHTML": "<p>ok</p>" }));
    let resolve = |resolved| {
        write(
            &server,
            "/api/thread/T_1/resolve",
            json!({ "resolved": resolved }),
        )
    };
    resolve(true)
        .await
        .assert_json(&json!({ "isResolved": true }));
    resolve(false)
        .await
        .assert_json(&json!({ "isResolved": false }));
    let mark = |viewed| {
        write(
            &server,
            "/api/viewed",
            json!({ "pull": "P_1", "path": "a.rs", "viewed": viewed }),
        )
    };
    mark(true).await.assert_json(&json!({ "viewed": true }));
    mark(false).await.assert_json(&json!({ "viewed": false }));
    let file = json!({ "id": "P_1", "path": "a.rs" });
    assert_eq!(
        asked(&github, "mutation"),
        [
            json!(["addPullRequestReviewThreadReply", { "id": "T_1", "body": "ok" }]),
            json!(["resolveReviewThread", { "id": "T_1" }]),
            json!(["unresolveReviewThread", { "id": "T_1" }]),
            json!(["markFileAsViewed", file]),
            json!(["unmarkFileAsViewed", file]),
        ]
    );

    let gone = write(
        &server,
        "/api/thread/gone/resolve",
        json!({ "resolved": true }),
    )
    .await;
    gone.assert_status(StatusCode::BAD_GATEWAY);
    assert!(gone.text().contains("Could not resolve to a node"));
    let odd = write(&server, "/api/thread/a%20b/reply", json!({ "body": "ok" })).await;
    odd.assert_status_not_found();
    let empty = write(&server, "/api/thread/T_1/reply", json!({ "body": "" })).await;
    empty.assert_status_bad_request();
    assert_eq!(asked(&github, "mutation").len(), 6);
}

/// DWEB-21
#[tokio::test]
async fn a_github_link_with_this_host_opens_its_pull_request() {
    let (server, _) = site(ORIGIN).await;
    for path in [
        "/jaemk/mono/pull/39",
        "/jaemk/mono/pull/39/files",
        "/jaemk/mono/pull/39/changes/abc",
    ] {
        let response = server.get(path).await;
        response.assert_status(StatusCode::SEE_OTHER);
        assert_eq!(location(&response), "/pr/jaemk/mono/39", "{path}");
    }
    for path in ["/jaemk/mono/pull/x", "/a/../pull/1"] {
        let refused = server.get(path).await;
        assert!(refused.status_code().is_client_error(), "{path}");
    }
}

/// DWEB-22
#[tokio::test]
async fn without_an_installation_signing_in_goes_to_install_it() {
    let (server, github) = site(ORIGIN).await;
    github.lock().unwrap().installations = 0;
    // On the way to a page it is let through: a public one shows.
    let sent = login(&server, "/pr/o/r/7").await;
    let back = callback(&server, "good", &sent["state"]).await;
    assert_eq!(location(&back), "/pr/o/r/7");
    let sent = login(&server, "/").await;
    let back = callback(&server, "good", &sent["state"]).await;
    let to = location(&back);
    assert!(to.ends_with("/apps/detente-test/installations/new"), "{to}");
    let me: Value = server.get("/api/me").await.json();
    assert_eq!(me["installed"], false);

    github.lock().unwrap().installations = 2;
    let me: Value = server.get("/api/me").await.json();
    assert_eq!(me["installed"], true);

    let refused = write(
        &server,
        "/api/thread/app/resolve",
        json!({ "resolved": true }),
    )
    .await;
    refused.assert_status(StatusCode::FORBIDDEN);
    assert_eq!(refused.json::<Value>()["kind"], "not_installed");
    assert!(refused
        .text()
        .contains("The GitHub App is not installed on this repository"));
}

/// DWEB-77, DWEB-78, DWEB-79
#[tokio::test]
async fn commits_blame_and_releases_are_read() {
    let (server, github) = site(ORIGIN).await;
    let history = "/api/repo/o/r/history?ref=v1&path=/src/a.rs&page=2";
    server.get(history).await.assert_status_unauthorized();
    sign_in(&server).await;
    let commits = server.get(history).await;
    commits.assert_json(&json!({
        "rows": [{ "sha": "c1", "message": "add it", "author": "ann", "date": "2026-12-20T01:00:00Z", "avatarUrl": "https://x/a" }],
        "more": false,
    }));
    server.get("/api/repo/o/r/history").await.assert_status_ok();
    assert_eq!(
        asked(&github, "listed"),
        [
            "/repos/o/r/commits?per_page=30&page=2&path=src%2Fa.rs&sha=v1",
            "/repos/o/r/commits?per_page=30&page=1",
        ]
    );

    let blame = server.get("/api/repo/o/r/blame?path=src/a.rs").await;
    blame.assert_json(&json!([{
        "from": 1, "to": 3, "sha": "c1", "message": "add it", "author": "Ann",
        "date": "2026-12-20T01:00:00Z", "before": "c0",
    }]));
    let variables = asked(&github, "variables");
    let of = json!({ "owner": "o", "name": "r", "at": "HEAD", "path": "src/a.rs" });
    assert_eq!(variables.last().unwrap(), &of);

    let release = json!({
        "tag": "v1", "name": "One", "isDraft": false, "isPrerelease": true,
        "bodyHTML": "<p>first</p>", "author": "ann", "url": "https://x/v1",
        "date": "2026-12-20T01:00:00Z",
        "assets": [{ "name": "a.zip", "size": 5, "downloads": 2, "url": "https://x/a.zip" }],
    });
    let whole = json!({ "rows": [release], "more": false });
    let listed = server.get("/api/repo/o/r/releases?page=3").await;
    listed.assert_json(&whole);
    let one = server.get("/api/repo/o/r/releases?tag=%40a%2Fb%401").await;
    one.assert_json(&whole);
    let by_id = server.get("/api/repo/o/r/releases?id=5").await;
    by_id.assert_json(&whole);
    assert_eq!(
        asked(&github, "released"),
        [
            "/repos/o/r/releases?per_page=10&page=3",
            "/repos/o/r/releases/tags/%40a%2Fb%401",
            "/repos/o/r/releases/5",
        ]
    );
    for path in [
        "/api/repo/o/r/history?ref=a..b",
        "/api/repo/o/r/blame?ref=a%20b&path=x",
        "/api/repo/o/r/blame?ref=none&path=x",
        "/api/repo/o/r/releases?tag=a..b",
        "/o/r/commits/a..b",
    ] {
        server.get(path).await.assert_status_not_found();
    }

    // GitHub's own paths lead to the pages, and the pages are the app's.
    for (path, to) in [
        ("/o/r/commits", "/commits/o/r"),
        ("/commit/o/r", "/commits/o/r"),
        ("/issue/o/r", "/issues/o/r"),
        ("/run/o/r", "/runs/o/r"),
        ("/o/r/commits/main", "/commits/o/r?ref=main"),
        (
            "/o/r/commits/main/src/a.rs",
            "/commits/o/r?ref=main&path=src%2Fa.rs",
        ),
        (
            "/o/r/blame/main/a.rs",
            "/code/o/r?ref=main&path=a.rs&blame=1",
        ),
        ("/o/r/releases", "/releases/o/r"),
        ("/o/r/tags", "/releases/o/r"),
        ("/o/r/branches", "/branches/o/r"),
        ("/o/r/releases/tag/@a/b@1", "/releases/o/r?tag=%40a%2Fb%401"),
    ] {
        assert_eq!(server.get(path).await.header("location"), to);
    }
    for page in ["/commits/o/r", "/releases/o/r", "/branches/o/r"] {
        assert!(server.get(page).await.text().contains("app.js"), "{page}");
    }
}

/// DWEB-58
#[tokio::test]
async fn a_repositorys_files_are_listed_at_once_and_read_at_a_ref() {
    let (server, github) = site(ORIGIN).await;
    server
        .get("/api/repo/o/r/files")
        .await
        .assert_status_unauthorized();
    sign_in(&server).await;
    let files = server.get("/api/repo/o/r/files").await;
    files.assert_json(&json!({ "files": [["src/a.rs", 6], ["vendor/x", null]], "more": false }));
    // One GitHub cut short is not half shown: its directories are read one by one.
    let huge = server.get("/api/repo/o/r/files?ref=feat/huge").await;
    huge.assert_json(&json!({ "files": [], "more": true }));
    let vast = server.get("/api/repo/o/vast/files").await;
    vast.assert_json(&json!({ "files": [], "more": true }));

    let last = server
        .get("/api/repo/o/r/latest?ref=v1&path=/src/a.rs")
        .await;
    last.assert_json(&json!({
        "sha": "c1", "message": "add it", "author": "ann", "date": "2026-12-20T01:00:00Z", "avatarUrl": "https://x/a",
    }));
    let none = server.get("/api/repo/o/r/latest?ref=none").await;
    none.assert_json(&Value::Null);
    assert_eq!(
        asked(&github, "listed"),
        [
            "/repos/o/r/git/trees/HEAD?recursive=1",
            "/repos/o/r/git/trees/feat/huge?recursive=1",
            "/repos/o/r/commits?per_page=1&path=src%2Fa.rs&sha=v1",
            "/repos/o/r/commits?per_page=1&sha=none",
        ]
    );

    let made = server
        .get("/api/repo/o/r/rendered?ref=v1&path=docs/a.md")
        .await;
    let html = "<p>/repos/o/r/contents/docs/a.md as application/vnd.github.html</p>";
    made.assert_json(&json!({ "html": html }));
    assert_eq!(
        asked(&github, "contents")[0],
        "/repos/o/r/contents/docs/a.md?ref=v1"
    );

    let refs = server.get("/api/repo/o/r/refs").await;
    refs.assert_json(&json!({
        "about": { "description": "A tool" }, "default": "main", "branches": ["main", "fix/it", "then"], "tags": ["v1"], "more": true,
        "canWrite": true,
    }));
    for repo in ["read", "old"] {
        let refs = server.get(&format!("/api/repo/o/{repo}/refs")).await;
        assert_eq!(refs.json::<Value>()["canWrite"], false, "{repo}");
    }

    // A branch's file may change, so the browser asks for it anew; a commit's does not.
    for (at, kept) in [("fix/it", "no-cache"), (&*"c".repeat(40), "max-age=86400")] {
        let raw = server
            .get(&format!("/api/repo/o/r/raw?path=a.rs&ref={at}"))
            .await;
        let cache = raw.header("cache-control");
        assert_eq!(cache, format!("private, {kept}"));
    }

    for odd in [
        "/api/repo/o/r/files?ref=a..b",
        "/api/repo/o/r%20x/files",
        "/api/repo/o/r/rendered?path=../x",
        "/api/repo/o/r/rendered?path=a.md&ref=a%20b",
        "/api/repo/o/r/latest?ref=a..b",
        "/api/repo/o/r%20x/refs",
        "/api/repo/o/r/raw?path=a&ref=a..b",
    ] {
        server.get(odd).await.assert_status_not_found();
    }
}

/// DWEB-58
#[tokio::test]
async fn githubs_paths_of_code_lead_to_it() {
    let (server, _) = site(ORIGIN).await;
    for (github, page) in [
        ("/o/r", "/code/o/r"),
        ("/o/r/tree/v1", "/code/o/r?ref=v1"),
        ("/o/r/tree/v1/src/", "/code/o/r?ref=v1&path=src"),
        (
            "/o/r/blob/main/src/a%20b.rs",
            "/code/o/r?ref=main&path=src%2Fa%20b.rs",
        ),
    ] {
        assert_eq!(location(&server.get(github).await), page);
    }
    // What the site has none of is not found, rather than someone's repository.
    for odd in ["/api/nothing", "/pr/o", "/o/r%20x", "/o/r/blob/a..b/x"] {
        server.get(odd).await.assert_status_not_found();
    }
}

/// DWEB-23, DWEB-68
#[tokio::test]
async fn a_repositorys_lists_are_at_githubs_paths_too() {
    let (server, _) = site(ORIGIN).await;
    for (page, github) in [
        ("/pr/o/r.rs", "/o/r.rs/pulls"),
        ("/issues/o/r.rs", "/o/r.rs/issues"),
    ] {
        assert!(server.get(page).await.text().contains("/app.js"));
        assert_eq!(location(&server.get(github).await), page);
    }
    for odd in ["/o/r%20x/pulls", "/o/r%20x/issues"] {
        server.get(odd).await.assert_status_not_found();
    }
}

/// DWEB-24
#[tokio::test]
async fn commits_and_the_files_of_a_range_are_read() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let listed = server.get("/api/pull/o/r/7/commits").await.json::<Value>();
    let listed = listed.as_array().unwrap();
    assert_eq!(listed.len(), 201);
    assert_eq!(asked(&github, "commits").len(), 3);
    assert_eq!(
        listed[0],
        json!({ "sha": "f".repeat(40), "message": "last", "author": "Bo", "date": null })
    );
    assert_eq!(
        listed[1]["message"], "change 199",
        "newest first, first lines"
    );
    assert_eq!(listed[1]["author"], "ann");

    let (a, b) = ("a".repeat(40), "b".repeat(7));
    let since = server
        .get(&format!("/api/pull/o/r/7/range?from={a}&to={b}"))
        .await;
    // A branch rebased since then is said to be: the comparison holds the base's changes.
    since.assert_json(&json!({ "diverged": true, "base": "b".repeat(40), "files": [{
        "path": "a.rs", "from": null, "status": "added", "additions": 2, "deletions": 0, "patch": null,
        "generated": false,
    }] }));
    assert_eq!(asked(&github, "compare"), [json!(format!("{a}...{b}"))]);
    let one = server.get(&format!("/api/pull/o/r/7/range?to={a}")).await;
    // One commit says what it is, with its whole message.
    one.assert_json(
        &json!({ "diverged": false, "base": "b".repeat(40), "files": [], "commit": {
            "sha": "c".repeat(40), "message": "fix it", "body": "and why",
            "author": "ann", "date": "2026-12-20",
        } }),
    );
    assert_eq!(asked(&github, "commit"), [json!(a)]);
    // DWEB-34: where the changes start, for the images before them.
    let base = server
        .get(&format!("/api/pull/o/r/7/base?from={a}&to={b}"))
        .await;
    base.assert_json(&json!({ "base": "b".repeat(40) }));
    for query in ["to=bbbbbbb", "from=x&to=bbbbbbb", "from=bbbbbbb&to=x"] {
        let refused = server.get(&format!("/api/pull/o/r/7/base?{query}")).await;
        refused.assert_status_not_found();
    }
    for query in [
        "to=abc",
        "to=zzzzzzz",
        "from=..%2F..&to=bbbbbbb",
        "to=bbbbbbb&from=",
    ] {
        let refused = server.get(&format!("/api/pull/o/r/7/range?{query}")).await;
        refused.assert_status_not_found();
    }
}

/// DWEB-93
#[tokio::test]
async fn how_the_checks_of_a_pull_requests_commits_went_is_read() {
    let (server, _) = site(ORIGIN).await;
    let at = "/api/pull/o/r/7/commits/checks";
    server.get(at).await.assert_status_unauthorized();
    sign_in(&server).await;
    let went = server.get(at).await;
    went.assert_json(&json!({ "a1": "FAILURE", "c3": "SUCCESS" }));
    for gone in [
        "/api/pull/o/r/8/commits/checks",
        "/api/pull/o/a%20b/7/commits/checks",
    ] {
        server.get(gone).await.assert_status_not_found();
    }
}

/// DWEB-93
#[tokio::test]
async fn a_github_link_to_a_pull_requests_commit_opens_it_there() {
    let (server, _) = site(ORIGIN).await;
    for (path, to) in [
        ("commits/abc1234", "/pr/jaemk/mono/39?commit=abc1234"),
        ("changes/abc1234", "/pr/jaemk/mono/39?commit=abc1234"),
        ("commits", "/pr/jaemk/mono/39"),
        ("changes/abc1234..def5678", "/pr/jaemk/mono/39"),
        ("commits/abc1234%26x=1", "/pr/jaemk/mono/39"),
    ] {
        let response = server.get(&format!("/jaemk/mono/pull/39/{path}")).await;
        response.assert_status(StatusCode::SEE_OTHER);
        assert_eq!(location(&response), to, "{path}");
    }
    let refused = server.get("/a%20b/c/pull/1/commits/abc1234").await;
    assert!(refused.status_code().is_client_error());
}

/// DWEB-92
#[tokio::test]
async fn a_changed_file_is_committed_while_it_is_what_was_read() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let edit = |changed: Value| {
        let mut sent = json!({
            "branch": "main", "path": "src/a b.rs", "was": "b".repeat(40),
            "text": "a\r\nB\r\n", "message": " Fix it ",
        });
        for (name, value) in changed.as_object().unwrap() {
            sent[name] = value.clone();
        }
        sent
    };
    let to = "/api/repo/o/r/edit";
    let done = write(&server, to, edit(json!({}))).await;
    done.assert_json(&json!({ "commit": "d".repeat(40) }));
    let commit = |branch: &str| {
        json!(["createCommitOnBranch", {
            "repo": "o/r", "branch": branch, "head": "c".repeat(40), "headline": "Fix it",
            "files": [{ "path": "src/a b.rs", "contents": "YQ0KQg0K" }], "gone": [],
        }])
    };
    assert_eq!(asked(&github, "mutation"), [commit("main")]);
    assert!(asked(&github, "rest").is_empty());

    // On a branch of its own, made where the other is.
    write(&server, to, edit(json!({ "to": "ann-patch-1" })))
        .await
        .assert_status_ok();
    let branch = json!({ "ref": "refs/heads/ann-patch-1", "sha": "c".repeat(40) });
    assert_eq!(
        asked(&github, "rest"),
        [json!(["POST", "/repos/o/r/git/refs", branch])]
    );
    assert_eq!(asked(&github, "mutation")[1], commit("ann-patch-1"));

    // One that was changed meanwhile is left as it is.
    let changed = write(&server, to, edit(json!({ "was": "a".repeat(40) }))).await;
    changed.assert_status_conflict();
    assert!(changed.text().contains("changed since"));
    let gone = write(&server, "/api/repo/o/gone/edit", edit(json!({}))).await;
    assert!(gone.text().contains("The branch is gone."));
    for wrong in [
        json!({ "branch": "a..b" }),
        json!({ "to": "a b" }),
        json!({ "path": "../x" }),
        json!({ "was": "main" }),
        json!({ "message": " " }),
        json!({ "message": "two\nlines" }),
        json!({ "text": "x".repeat(512 * 1024 + 1) }),
        json!({ "was": null, "text": null }),
        json!({ "was": null, "from": "src/a.rs" }),
        json!({ "text": null, "from": "src/a.rs" }),
        json!({ "from": "../x" }),
    ] {
        write(&server, to, edit(wrong))
            .await
            .assert_status_bad_request();
    }
    write(&server, "/api/repo/o/r%20x/edit", edit(json!({})))
        .await
        .assert_status_not_found();
    assert_eq!(asked(&github, "mutation").len(), 2);

    // A branch made for a commit that GitHub then refuses does not stay.
    let refused = write(
        &server,
        to,
        edit(json!({ "to": "x", "message": "refuse it" })),
    )
    .await;
    assert!(refused.text().contains("not allowed"), "{}", refused.text());
    let made = asked(&github, "mutation");
    assert_eq!(
        made.last().unwrap(),
        &json!(["deleteRef", { "id": "REF_1" }])
    );

    // GitHub's own path of it leads to the page.
    let moved = server.get("/o/r/edit/main/src/a.rs").await;
    assert_eq!(
        moved.header("location"),
        "/code/o/r?ref=main&path=src%2Fa.rs&edit=1"
    );
    server
        .get("/o/r/edit/a..b/x")
        .await
        .assert_status_not_found();
}

/// DWEB-136
#[tokio::test]
async fn a_file_is_made_renamed_and_deleted() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let to = "/api/repo/o/r/edit";
    let was = "b".repeat(40);
    let change = |path: &str, more: Value| {
        let mut sent = json!({ "branch": "main", "path": path, "message": "Do it" });
        for (name, value) in more.as_object().unwrap() {
            sent[name] = value.clone();
        }
        sent
    };
    let (new, old) = ("docs/x.md", "src/a b.rs");
    let written = json!([{ "path": new, "contents": "aGk=" }]);
    let gone = json!([{ "path": old }]);
    for (sent, files, gone) in [
        (change(new, json!({ "text": "hi" })), &written, &json!([])),
        (
            change(new, json!({ "text": "hi", "was": was, "from": old })),
            &written,
            &gone,
        ),
        (change(old, json!({ "was": was })), &json!([]), &gone),
    ] {
        let done = write(&server, to, sent).await;
        done.assert_json(&json!({ "commit": "d".repeat(40) }));
        let made = &asked(&github, "mutation").pop().unwrap()[1];
        assert_eq!((&made["files"], &made["gone"]), (files, gone));
    }

    // Nothing is written over, and a file that changed meanwhile stays.
    for (sent, why) in [
        (change(old, json!({ "text": "hi" })), "already"),
        (
            change("run.sh", json!({ "text": "hi", "was": was, "from": old })),
            "already",
        ),
        (
            change(old, json!({ "was": "a".repeat(40) })),
            "changed since",
        ),
        (change(new, json!({ "was": was })), "changed since"),
    ] {
        let refused = write(&server, to, sent).await;
        refused.assert_status_conflict();
        assert!(refused.text().contains(why), "{}", refused.text());
    }
    // A new file is no program: one that is keeps its name.
    let program = change(new, json!({ "text": "hi", "was": was, "from": "run.sh" }));
    let refused = write(&server, to, program).await;
    refused.assert_status_bad_request();
    assert!(refused.text().contains("on GitHub"));
    assert_eq!(asked(&github, "mutation").len(), 3);
}

/// DWEB-25, DWEB-26, DWEB-27
#[tokio::test]
async fn suggestions_ranges_reviews_and_comments_are_changed_as_the_user() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let commit = "c".repeat(40);
    let to = "/api/pull/o/r/7/suggestions";
    let item = |path: &str, start: u32, end: u32, text: &str| json!({ "path": path, "start": start, "end": end, "text": text });
    let batch = |items: &[Value]| json!({ "commit": commit, "items": items });
    let one = batch(&[item("src/a b.rs", 2, 2, "B\n")]);
    let done = write(&server, to, one.clone()).await;
    done.assert_json(&json!({ "commit": "d".repeat(40) }));
    let read = format!("/repos/fork/r/contents/src/a%20b.rs?ref={commit}");
    assert_eq!(asked(&github, "contents"), [json!(read)]);
    let made = &asked(&github, "mutation")[0];
    assert_eq!(made[0], "createCommitOnBranch");
    assert_eq!(
        made[1],
        json!({
            "repo": "fork/r", "branch": "fix", "head": commit,
            "headline": "Apply suggestion to src/a b.rs",
            "files": [{ "path": "src/a b.rs", "contents": "YQpCCmMK" }],
        }),
        "a, B, c"
    );

    // Several are one commit: a file's lines are those before any of them is made.
    let three = batch(&[
        item("a.rs", 1, 1, "A\nA2\n"),
        item("b.rs", 1, 1, ""),
        item("a.rs", 3, 3, "C"),
    ]);
    write(&server, to, three).await.assert_status_ok();
    let made = &asked(&github, "mutation")[1][1];
    assert_eq!(made["headline"], "Apply 3 suggestions");
    assert_eq!(
        made["files"],
        json!([{ "path": "a.rs", "contents": "QQpBMgpiCkMK" }, { "path": "b.rs", "contents": "YgpjCg==" }]),
        "A, A2, b, C and b, c"
    );

    let moved = write(&server, "/api/pull/o/r/8/suggestions", one).await;
    moved.assert_status_bad_request();
    assert!(moved.text().contains("new commits"));
    for refused in [
        batch(&[item("a.rs", 2, 9, "B")]),
        batch(&[item("../x", 2, 2, "B")]),
        batch(&[item("a.rs", 1, 2, "B"), item("a.rs", 2, 3, "C")]),
        batch(&[]),
        batch(&vec![item("a.rs", 1, 1, "B"); 51]),
    ] {
        write(&server, to, refused)
            .await
            .assert_status_bad_request();
    }
    assert_eq!(asked(&github, "mutation").len(), 2);
    // Files of 11 MiB together are too much to hold for one commit (DWEB-38).
    let long: Vec<Value> = (1..=11)
        .map(|n| item(&format!("{n}/long.rs"), 1, 1, "b"))
        .collect();
    let refused = write(&server, to, batch(&long)).await;
    refused.assert_status_bad_request();
    refused.assert_text_contains("too large for one commit");

    let range = json!({
        "body": "both", "path": "a.rs", "line": 4, "start_line": 2, "side": "RIGHT", "commit": commit,
    });
    write(&server, "/api/pull/o/r/7/line", range.clone())
        .await
        .assert_status_ok();
    let posted = asked(&github, "post");
    assert_eq!(posted[0][1]["start_line"], 2);
    assert_eq!(posted[0][1]["start_side"], "RIGHT");
    let mut backwards = range;
    backwards["start_line"] = 4.into();
    write(&server, "/api/pull/o/r/7/line", backwards)
        .await
        .assert_status_bad_request();

    let draft = json!({ "body": "x", "path": "a.rs", "line": 3, "side": "LEFT" });
    let review = json!({ "event": "COMMENT", "commit": commit, "comments": [draft] });
    write(&server, "/api/pull/o/r/7/review", review)
        .await
        .assert_status_ok();
    let sent = &asked(&github, "post")[1][1];
    assert_eq!(sent["comments"], json!([draft]));
    let empty = json!({ "event": "COMMENT", "commit": commit });
    write(&server, "/api/pull/o/r/7/review", empty)
        .await
        .assert_status_bad_request();
    let bad = json!({ "event": "APPROVE", "commit": commit, "comments": [{ "body": "", "path": "a", "line": 1, "side": "LEFT" }] });
    write(&server, "/api/pull/o/r/7/review", bad)
        .await
        .assert_status_bad_request();

    // Only what still says what the edit was begun from is edited.
    let edit = |was: &str| {
        let body = json!({ "body": "new", "was": was });
        write(&server, "/api/comment/PRRC_1/edit", body)
    };
    let edited = edit("one\ntwo").await;
    edited.assert_json(&json!({ "body": "new", "bodyHTML": "<p>edited</p>" }));
    let late = edit("one").await;
    assert_eq!(late.status_code(), StatusCode::CONFLICT);
    assert!(late.text().contains("It was edited since"));
    write(&server, "/api/comment/IC_1/delete", json!({}))
        .await
        .assert_json(&json!({ "deleted": true }));
    let refused = write(&server, "/api/comment/PRR_1/delete", json!({})).await;
    refused.assert_status_not_found();
    let reacted = write(
        &server,
        "/api/comment/IC_1/react",
        json!({ "content": "HEART", "on": false }),
    )
    .await;
    reacted.assert_json(&json!([{ "content": "HEART", "viewerHasReacted": false }]));
    // Who did is asked for apart.
    let who = json!({ "totalCount": 32, "nodes": [{ "login": "ann" }, null] });
    let reactors = server.get("/api/comment/IC_1/reactors").await;
    reactors.assert_json(&json!([{ "content": "HEART", "reactors": who }]));
    for gone in ["IC_2", "not%20one"] {
        let path = format!("/api/comment/{gone}/reactors");
        server.get(&path).await.assert_status_not_found();
    }
    let odd = write(
        &server,
        "/api/comment/IC_1/react",
        json!({ "content": "x", "on": true }),
    )
    .await;
    odd.assert_status_bad_request();
    let names: Vec<Value> = asked(&github, "mutation")
        .iter()
        .map(|m| m[0].clone())
        .collect();
    assert_eq!(
        names[2..],
        [
            "updatePullRequestReviewComment",
            "deleteIssueComment",
            "removeReaction"
        ]
    );
}

/// DWEB-156
#[tokio::test]
async fn a_commit_is_commented_on() {
    let (server, github) = site(ORIGIN).await;
    let at = "/api/repo/o/r/commit/abc1234/comment";
    let said = |path: &'static str, body: Value| write(&server, path, body);
    said(at, json!({ "body": "why?" }))
        .await
        .assert_status_unauthorized();
    sign_in(&server).await;
    let posted = said(at, json!({ "body": "why?" })).await;
    assert_eq!(posted.json::<Value>()["bodyHTML"], "<p>posted</p>");
    said(at, json!({ "body": " " }))
        .await
        .assert_status_bad_request();
    said("/api/repo/o/r/commit/main/comment", json!({ "body": "x" }))
        .await
        .assert_status_not_found();
    let sent = asked(&github, "post");
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0][0], "/repos/o/r/commits/abc1234/comments");
    assert_eq!(sent[0][1], json!({ "body": "why?" }));

    // GitHub has only its REST api to change one by, and there it has a number.
    let edit = "/api/comment/CC_1/edit";
    let edited = said(edit, json!({ "body": "new", "was": "one\ntwo" })).await;
    edited.assert_json(&json!({ "body": "new", "bodyHTML": "<p>edited</p>" }));
    let late = said(edit, json!({ "body": "new", "was": "one" })).await;
    assert_eq!(late.status_code(), StatusCode::CONFLICT);
    said(edit, json!({ "body": " " }))
        .await
        .assert_status_bad_request();
    said("/api/comment/CC_1/delete", json!({}))
        .await
        .assert_json(&json!({ "deleted": true }));
    for gone in [
        "/api/comment/CC_2/edit",
        "/api/comment/CC_2/delete",
        "/api/comment/CC_%20/delete",
    ] {
        said(gone, json!({ "body": "x" }))
            .await
            .assert_status_not_found();
    }
    let path = "/repos/O/r/comments/31";
    assert_eq!(
        asked(&github, "rest"),
        [
            json!(["PATCH", path, { "body": "new" }]),
            json!(["DELETE", path, null]),
        ]
    );
}

/// DWEB-157
#[tokio::test]
async fn a_branch_is_made_for_an_issue() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let begin = |path: &'static str, name: &str| {
        let body = json!({ "action": "begin_branch", "name": name });
        write(&server, path, body)
    };
    let at = "/api/pull/o/r/8/act";
    let of = json!({ "name": "8-fix-it", "repository": { "nameWithOwner": "O/r" } });
    begin(at, "8-fix-it")
        .await
        .assert_json(&json!({ "ref": of, "from": "main" }));
    for wrong in ["", "a..b", "a b"] {
        begin(at, wrong).await.assert_status_bad_request();
    }
    let taken = begin(at, "taken").await;
    assert_eq!(taken.status_code(), StatusCode::CONFLICT);
    assert!(taken.text().contains("no branch taken"), "{}", taken.text());
    let empty = begin("/api/pull/o/empty/8/act", "x").await;
    assert_eq!(empty.status_code(), StatusCode::CONFLICT);
    assert!(empty.text().contains("no commit yet"));
    begin("/api/pull/o/r/9/act", "x")
        .await
        .assert_status_not_found();
    let made = |name: &str| {
        let sent = json!({ "issue": "I_8", "name": name, "at": "c".repeat(40) });
        json!(["createLinkedBranch", sent])
    };
    assert_eq!(
        asked(&github, "mutation"),
        [made("8-fix-it"), made("taken")]
    );
}

/// DWEB-28, DWEB-30
#[tokio::test]
async fn a_team_is_asked_to_review_and_a_branch_rebased() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let act = |body: Value| write(&server, "/api/pull/o/r/7/act", body);
    let both = json!({ "action": "reviewers", "reviewers": ["cy", "O/core"] });
    act(both).await.assert_status_ok();
    let back = json!({ "action": "reviewers", "reviewers": ["o/core"], "remove": true });
    act(back).await.assert_status_ok();
    for wrong in ["other/core", "o/", "o/a b", "o/a/b"] {
        act(json!({ "action": "reviewers", "reviewers": [wrong] }))
            .await
            .assert_status_bad_request();
    }
    let path = "/repos/o/r/pulls/7/requested_reviewers";
    assert_eq!(
        asked(&github, "rest"),
        [
            json!(["POST", path, { "reviewers": ["cy"], "team_reviewers": ["core"] }]),
            json!(["DELETE", path, { "reviewers": [], "team_reviewers": ["core"] }]),
        ]
    );

    let commit = "c".repeat(40);
    act(json!({ "action": "update_branch", "commit": commit, "rebase": "P1" }))
        .await
        .assert_json(&json!({ "updating": true }));
    act(json!({ "action": "update_branch", "commit": commit, "rebase": "a b" }))
        .await
        .assert_status_bad_request();
    assert_eq!(
        asked(&github, "mutation"),
        [json!(["updatePullRequestBranch", { "id": "P1", "head": commit }])]
    );
}

/// DWEB-28, DWEB-29, DWEB-30, DWEB-31
#[tokio::test]
async fn pull_requests_are_merged_labeled_and_watched_as_the_user() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let act = |body: Value| write(&server, "/api/pull/o/r/7/act", body);
    let commit = "c".repeat(40);
    act(json!({ "action": "merge", "method": "SQUASH", "commit": commit }))
        .await
        .assert_json(&json!({ "merged": true }));
    act(json!({ "action": "merge", "method": "FAST", "commit": commit }))
        .await
        .assert_status_bad_request();
    act(json!({ "action": "auto_merge", "id": "P1", "method": "REBASE" }))
        .await
        .assert_json(&json!({ "autoMergeRequest": { "mergeMethod": "REBASE" } }));
    act(json!({ "action": "auto_merge", "id": "P1", "method": null }))
        .await
        .assert_json(&json!({ "autoMergeRequest": null }));
    act(json!({ "action": "draft", "id": "P1", "draft": true }))
        .await
        .assert_json(&json!({ "isDraft": true }));
    act(json!({ "action": "reviewers", "reviewers": ["cy"] }))
        .await
        .assert_json(&json!(["cy"]));
    for wrong in ["../x", "[bot]", "x[bot]y"] {
        act(json!({ "action": "reviewers", "reviewers": [wrong] }))
            .await
            .assert_status_bad_request();
    }
    act(json!({ "action": "reviewers", "reviewers": ["copilot-pull-request-reviewer[bot]"] }))
        .await
        .assert_status_ok();
    act(json!({ "action": "reviewers", "reviewers": ["cy"], "remove": true }))
        .await
        .assert_status_ok();
    act(json!({ "action": "label", "name": "bug", "on": true }))
        .await
        .assert_json(&json!({ "name": "bug", "on": true }));
    act(json!({ "action": "label", "name": "needs review/2", "on": false }))
        .await
        .assert_json(&json!({ "name": "needs review/2", "on": false }));
    act(json!({ "action": "label", "name": " ", "on": true }))
        .await
        .assert_status_bad_request();
    // Their paths are of all the labels, and of the issue.
    for name in [".", ".."] {
        let refused = act(json!({ "action": "label", "name": name, "on": false })).await;
        refused.assert_status_bad_request();
    }
    act(json!({ "action": "rerun", "run": 5 }))
        .await
        .assert_json(&json!({ "rerun": true }));
    act(json!({ "action": "dismiss", "review": 9, "message": " stale " }))
        .await
        .assert_json(&json!({ "dismissed": true }));
    act(json!({ "action": "dismiss", "review": 9, "message": " " }))
        .await
        .assert_status_bad_request();
    act(json!({ "action": "cancel_run", "run": 5 }))
        .await
        .assert_json(&json!({ "cancelled": true }));
    act(json!({ "action": "approve_run", "run": 6 }))
        .await
        .assert_json(&json!({ "approved": true }));
    act(json!({ "action": "update_branch", "commit": commit }))
        .await
        .assert_json(&json!({ "updating": true }));
    act(json!({ "action": "update_branch", "commit": "main" }))
        .await
        .assert_status_bad_request();
    act(json!({ "action": "explode" }))
        .await
        .assert_status_unprocessable_entity();
    // The title, description, and state are changed, and users assigned.
    act(json!({ "action": "edit", "title": " New ", "body": "text" }))
        .await
        .assert_json(&json!({ "title": "New", "body": "text", "bodyHTML": "<p>made</p>" }));
    // The base alone, with the title and the description left as they are.
    act(json!({ "action": "edit", "base": "main" }))
        .await
        .assert_status_ok();
    for title in ["", "two\nlines"] {
        act(json!({ "action": "edit", "title": title, "body": "" }))
            .await
            .assert_status_bad_request();
    }
    act(json!({ "action": "state", "open": false }))
        .await
        .assert_json(&json!({ "state": "closed", "stateReason": null }));
    act(json!({ "action": "assignee", "login": "bo", "on": true }))
        .await
        .assert_json(&json!(["bo"]));
    act(json!({ "action": "assignee", "login": "ann", "on": false }))
        .await
        .assert_status_ok();
    act(json!({ "action": "assignee", "login": "a/b", "on": true }))
        .await
        .assert_status_bad_request();
    // A squash is given its title and message; a rebase keeps each commit's own.
    let written = json!({ "action": "merge", "method": "SQUASH", "commit": commit, "title": "T (#7)", "message": " why " });
    act(written).await.assert_status_ok();
    let rebased = json!({ "action": "merge", "method": "REBASE", "commit": commit, "title": "T", "message": "m" });
    act(rebased).await.assert_status_ok();
    let lines = json!({ "action": "merge", "method": "SQUASH", "commit": commit, "title": "a\nb" });
    act(lines).await.assert_status_bad_request();

    let mut sent: Vec<Value> = asked(&github, "rest");
    assert_eq!(
        sent[0],
        json!(["PUT", "/repos/o/r/pulls/7/merge", { "merge_method": "squash", "sha": commit }])
    );
    assert_eq!(sent[1][1], "/repos/o/r/pulls/7/requested_reviewers");
    let again = sent.remove(2);
    assert_eq!(
        again[2],
        json!({ "reviewers": ["copilot-pull-request-reviewer[bot]"] })
    );
    let taken = sent.remove(2);
    assert_eq!(
        taken,
        json!(["DELETE", "/repos/o/r/pulls/7/requested_reviewers", { "reviewers": ["cy"] }])
    );
    // A label is added or removed alone, so the others stay whatever was read of them.
    assert_eq!(
        sent[2],
        json!(["POST", "/repos/o/r/issues/7/labels", { "labels": ["bug"] }])
    );
    assert_eq!(
        sent[3],
        json!([
            "DELETE",
            "/repos/o/r/issues/7/labels/needs%20review%2F2",
            null
        ])
    );
    assert_eq!(sent[4][1], "/repos/o/r/actions/runs/5/rerun-failed-jobs");
    assert_eq!(
        sent[5],
        json!(["PUT", "/repos/o/r/pulls/7/reviews/9/dismissals", { "message": "stale", "event": "DISMISS" }])
    );
    assert_eq!(sent[6][1], "/repos/o/r/actions/runs/5/cancel");
    assert_eq!(sent[7][1], "/repos/o/r/actions/runs/6/approve");
    assert_eq!(
        sent[8],
        json!(["PUT", "/repos/o/r/pulls/7/update-branch", { "expected_head_sha": commit }])
    );
    let names: Vec<Value> = asked(&github, "mutation")
        .iter()
        .map(|m| m[0].clone())
        .collect();
    assert_eq!(
        names,
        [
            "enablePullRequestAutoMerge",
            "disablePullRequestAutoMerge",
            "convertPullRequestToDraft"
        ]
    );

    let later: Vec<Value> = sent.split_off(sent.len() - 7);
    assert_eq!(
        later,
        [
            json!(["PATCH", "/repos/o/r/pulls/7", { "title": "New", "body": "text" }]),
            json!(["PATCH", "/repos/o/r/pulls/7", { "base": "main" }]),
            json!(["PATCH", "/repos/o/r/pulls/7", { "state": "closed" }]),
            json!(["POST", "/repos/o/r/issues/7/assignees", { "assignees": ["bo"] }]),
            json!(["DELETE", "/repos/o/r/issues/7/assignees", { "assignees": ["ann"] }]),
            json!(["PUT", "/repos/o/r/pulls/7/merge", {
                "merge_method": "squash", "sha": commit, "commit_title": "T (#7)", "commit_message": "why",
            }]),
            json!(["PUT", "/repos/o/r/pulls/7/merge", { "merge_method": "rebase", "sha": commit }]),
        ]
    );
    let people = server.get("/api/pull/o/r/7/people").await;
    people.assert_json(&json!(["ann", "cy"]));
    let bugs = json!([{ "name": "bug", "color": "fff" }, { "name": "docs", "color": "fff" }]);
    let labels = server.get("/api/pull/o/r/7/labels").await;
    labels.assert_json(&bugs);
    // DWEB-75: and without one of its pull requests.
    server.get("/api/repo/o/r/labels").await.assert_json(&bugs);
    // All of them, in their order, of the twenty hundreds that are read; so for all there is to
    // choose from.
    for (path, rows, name) in [
        ("/api/repo/o/many/labels", "", "/name"),
        ("/api/pull/o/many/7/labels", "", "/name"),
        ("/api/pull/o/many/7/people", "", ""),
        ("/api/pull/o/many/7/milestones", "", "/title"),
        ("/api/repo/o/many/workflows", "/workflows", "/name"),
    ] {
        let many = server.get(path).await.json::<Value>();
        let rows = many.pointer(rows).unwrap().as_array().unwrap().iter();
        let names: Vec<u32> = rows
            .map(|row| row.pointer(name).unwrap().as_str().unwrap())
            .map(|name| name.parse().unwrap())
            .collect();
        assert_eq!(names, (1..=20).collect::<Vec<u32>>(), "{path}");
    }
    let odd = server.get("/api/repo/o/%2E%2E/labels").await;
    odd.assert_status_not_found();
    let log = server.get("/api/pull/o/r/7/log/11").await;
    let lines = log.json::<Value>()["lines"].as_array().unwrap().clone();
    // What is read of it holds fewer than are sent of the longest.
    assert!((200..300).contains(&lines.len()), "{}", lines.len());
    assert_eq!(
        lines[lines.len() - 2..],
        [json!("first"), json!("error: second")]
    );
    // Only the end is asked for, and without the token: the log is kept elsewhere.
    assert_eq!(asked(&github, "log"), [json!(["bytes=-262144", false])]);
    let head = server.get("/api/pull/o/r/7/head").await;
    head.assert_json(&json!({ "headRefOid": "c", "state": "OPEN", "commits": null }));
}

/// DWEB-31
#[tokio::test]
async fn the_checks_of_a_run_replaced_are_no_change_to_the_page() {
    let (server, _) = site(ORIGIN).await;
    sign_in(&server).await;
    let checks = async |path: &str| {
        let read = server.get(path).await.json::<Value>();
        read["commits"]["nodes"][0]["commit"]["statusCheckRollup"].clone()
    };
    let shown = checks("/api/pull/o/r/6").await;
    assert_eq!(
        (&shown["state"], &shown["contexts"]["totalCount"]),
        (&json!("SUCCESS"), &json!(1))
    );
    let now = checks("/api/pull/o/r/6/head").await;
    let tally = "FAILURE CANCELLED:1 SUCCESS:1";
    assert_eq!(
        now,
        json!({ "state": "FAILURE", "contexts": {}, "tally": tally, "running": false })
    );
    assert_eq!(
        (&shown["tally"], &shown["running"]),
        (&json!(tally), &json!(false))
    );
}

/// DWEB-32, DWEB-34
/// DWEB-65
#[tokio::test]
async fn milestones_locks_reverts_queues_and_new_issues_go_to_github() {
    let (server, github) = site(ORIGIN).await;
    assert_eq!(
        server.get("/o/r/issues/new").await.header("location"),
        "/issue/o/r/new"
    );
    let started = server.get("/o/r/issues/new?title=a%20b&labels=bug").await;
    let to = "/issue/o/r/new?title=a%20b&labels=bug";
    assert_eq!(started.header("location"), to);
    server
        .get("/api/pull/o/r/7/milestones")
        .expect_failure()
        .await
        .assert_status_unauthorized();
    sign_in(&server).await;
    server
        .get("/api/pull/o/r/7/milestones")
        .await
        .assert_json(&json!([{ "number": 2, "title": "1.0" }]));
    github.lock().unwrap().asked.clear();
    let act = |body: Value| write(&server, "/api/pull/o/r/7/act", body);
    let commit = "c".repeat(40);
    for (body, said) in [
        (
            json!({ "action": "milestone", "number": 2 }),
            json!({ "milestone": null }),
        ),
        (
            json!({ "action": "lock", "on": true }),
            json!({ "locked": true }),
        ),
        (
            json!({ "action": "lock", "on": false }),
            json!({ "locked": false }),
        ),
        // At the commit it is at now, whatever the page was read at.
        (
            json!({ "action": "restore_branch", "branch": "feat/x", "commit": "a".repeat(40) }),
            json!({ "id": "REF_1" }),
        ),
        (
            json!({ "action": "subscribe", "id": "P1", "on": false }),
            json!({ "viewerSubscription": "UNSUBSCRIBED" }),
        ),
        (
            json!({ "action": "revert", "id": "P1" }),
            json!({ "number": 13 }),
        ),
        (
            json!({ "action": "queue", "id": "P1", "on": true, "commit": commit }),
            json!({ "mergeQueueEntry": { "position": 2 } }),
        ),
        (
            json!({ "action": "queue", "id": "P1", "on": false, "commit": commit }),
            json!({ "mergeQueueEntry": null }),
        ),
    ] {
        act(body).await.assert_json(&said);
    }
    for body in [
        json!({ "action": "restore_branch", "branch": "a..b" }),
        json!({ "action": "subscribe", "id": "a b", "on": true }),
        json!({ "action": "revert", "id": "" }),
        json!({ "action": "queue", "id": "P1", "on": true, "commit": "main" }),
    ] {
        act(body).await.assert_status_bad_request();
    }
    let hide = async |id: &str, body: Value| {
        write(&server, &format!("/api/comment/{id}/hide"), body).await
    };
    hide("IC_1", json!({ "why": "OUTDATED" }))
        .await
        .assert_json(&json!({ "isMinimized": true, "minimizedReason": "outdated" }));
    hide("IC_1", json!({ "why": null }))
        .await
        .assert_json(&json!({ "isMinimized": false, "minimizedReason": null }));
    hide("IC_1", json!({ "why": "BORING" }))
        .await
        .assert_status_bad_request();
    hide("a%20b", json!({ "why": "SPAM" }))
        .await
        .assert_status_not_found();
    let open = |body: Value| write(&server, "/api/repo/o/r/issue", body);
    open(json!({ "title": " It breaks ", "body": "how" }))
        .await
        .assert_json(&json!({ "number": 12 }));
    open(json!({ "title": "x", "assignees": ["ann"] }))
        .await
        .assert_status_ok();
    open(json!({ "title": "x", "assignees": ["a/b"] }))
        .await
        .assert_status_bad_request();
    open(json!({ "title": " " }))
        .await
        .assert_status_bad_request();
    open(json!({ "title": "x", "body": "x".repeat(70_000) }))
        .await
        .assert_status_bad_request();

    assert_eq!(
        asked(&github, "rest"),
        [
            json!(["PATCH", "/repos/o/r/issues/7", { "milestone": 2 }]),
            json!(["PUT", "/repos/o/r/issues/7/lock", {}]),
            json!(["DELETE", "/repos/o/r/issues/7/lock", null]),
            json!(["POST", "/repos/o/r/git/refs", { "ref": "refs/heads/feat/x", "sha": commit }]),
            json!(["POST", "/repos/o/r/issues", { "title": "It breaks", "body": "how" }]),
            json!(["POST", "/repos/o/r/issues", { "title": "x", "body": "", "assignees": ["ann"] }]),
        ]
    );
    assert_eq!(
        asked(&github, "mutation"),
        [
            json!(["updateSubscription", { "id": "P1", "state": "UNSUBSCRIBED" }]),
            json!(["revertPullRequest", { "id": "P1" }]),
            json!(["enqueuePullRequest", { "id": "P1", "head": commit }]),
            json!(["dequeuePullRequest", { "id": "P1" }]),
            json!(["minimizeComment", { "id": "IC_1", "why": "OUTDATED" }]),
            json!(["unminimizeComment", { "id": "IC_1" }]),
        ]
    );
}

/// DWEB-81
#[tokio::test]
async fn templates_are_read_tasks_ticked_and_the_base_changed() {
    let (server, github) = site(ORIGIN).await;
    let templates = "/api/repo/o/r/templates";
    server.get(templates).await.assert_status_unauthorized();
    sign_in(&server).await;
    server.get(templates).await.assert_json(&json!({
        "templates": [{
            "name": "Bug", "filename": "bug.md", "title": "[Bug] ", "about": "It breaks",
            "body": "## Steps", "labels": ["bug"],
        }],
        "links": [{ "name": "Forum", "about": "Ask", "url": "https://x" }],
        "blank": false, "viewerPermission": "TRIAGE",
    }));
    let odd = server.get("/api/repo/o/r%20x/templates").await;
    odd.assert_status_not_found();
    let open = |labels: Value| {
        let of = json!({ "title": "x", "body": "", "labels": labels });
        write(&server, "/api/repo/o/r/issue", of)
    };
    open(json!(["bug"])).await.assert_status_ok();
    open(json!([""])).await.assert_status_bad_request();
    // GitHub drops the labels of one who may not set them, but adds those of the template it is told.
    let of = json!({ "title": " x ", "body": "how", "template": "Bug" });
    let opened = write(&server, "/api/repo/o/r/issue", of).await;
    opened.assert_json(&json!({ "number": 14 }));
    let variables = json!({ "id": "R_1", "title": "x", "body": "how", "template": "Bug" });
    assert_eq!(
        asked(&github, "mutation"),
        [json!(["createIssue", variables])]
    );

    let act = |body: Value| write(&server, "/api/pull/o/r/7/act", body);
    let edit = |body: &str, more: Value| {
        let mut of = json!({ "action": "edit", "body": body });
        of.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        act(of)
    };
    // Without a title only the description is sent, and only when it is still what the change was
    // made to.
    let ticked = edit("- [x] one", json!({ "was": "- [ ] one" })).await;
    ticked.assert_status_ok();
    let late = edit("- [x] two", json!({ "was": "- [ ] two" })).await;
    assert_eq!(late.status_code(), StatusCode::CONFLICT);
    assert!(late.text().contains("It was edited since"));
    // So is a new title.
    let titled = |title_was: &str| {
        let more = json!({ "title": "8", "was": "- [ ] one", "title_was": title_was });
        edit("", more)
    };
    titled("Seven").await.assert_status_ok();
    assert_eq!(titled("Six").await.status_code(), StatusCode::CONFLICT);
    edit("", json!({ "title": "It", "base": "lower" }))
        .await
        .assert_status_ok();
    for wrong in [
        json!({ "base": "a..b" }),
        json!({ "base": "a", "issue": true }),
    ] {
        edit("", wrong).await.assert_status_bad_request();
    }
    let path = "/repos/o/r/issues/7";
    assert_eq!(
        asked(&github, "rest"),
        [
            json!(["POST", "/repos/o/r/issues", { "title": "x", "body": "", "labels": ["bug"] }]),
            json!(["GET", path, null]),
            json!(["PATCH", "/repos/o/r/pulls/7", { "body": "- [x] one" }]),
            json!(["GET", path, null]),
            json!(["GET", path, null]),
            json!(["PATCH", "/repos/o/r/pulls/7", { "title": "8", "body": "" }]),
            json!(["GET", path, null]),
            json!(["PATCH", "/repos/o/r/pulls/7", { "title": "It", "body": "", "base": "lower" }]),
        ]
    );
}

/// DWEB-124
#[tokio::test]
async fn a_branch_pushed_to_without_a_pull_request_is_told() {
    let (server, github) = site(ORIGIN).await;
    let pushed = "/api/repo/o/r/pushed";
    server.get(pushed).await.assert_status_unauthorized();
    sign_in(&server).await;
    server
        .get(pushed)
        .await
        .assert_json(&json!({ "name": "since", "at": "2026-12-25T14:00:00Z" }));
    let merged = server.get("/api/repo/o/merged/pushed").await;
    merged.assert_json(&Value::Null);
    // Nothing more is asked for where nothing was pushed.
    let before = asked(&github, "variables").len();
    let none = server.get("/api/repo/o/none/pushed").await;
    none.assert_json(&Value::Null);
    assert_eq!(asked(&github, "variables").len(), before);
    let wrong = server.get("/api/repo/o/r%20x/pushed").await;
    wrong.assert_status_not_found();
}

/// DWEB-80
#[tokio::test]
async fn a_pull_request_is_opened_from_a_branch() {
    let (server, github) = site(ORIGIN).await;
    let branches = "/api/repo/o/r/branches";
    server.get(branches).await.assert_status_unauthorized();
    sign_in(&server).await;
    // The latest first, and a fork's branch of the same name is not this one.
    let row = |name: &str, date: &str, author: &str, pull: Value| {
        let date = format!("2026-12-{date}T00:00:00Z");
        json!({ "name": name, "date": date, "message": "add it", "author": author, "pull": pull, "merged": null })
    };
    // One merged whole is told from one with commits since, and from one with another open.
    let mut merged = row("done", "", "Ann", Value::Null);
    merged["date"] = json!("2026-11-30T00:00:00Z");
    merged["merged"] = json!(7);
    let mut since = row("done/since", "", "Ann", Value::Null);
    since["date"] = json!("2026-11-29T00:00:00Z");
    let mut first = row("feat/x", "20", "ann", Value::Null);
    first["avatarUrl"] = json!("https://x/a");
    server.get(branches).await.assert_json(&json!({
        "base": "main", "more": false, "template": "## Why",
        "templates": [
            { "name": "Bug fix", "filename": "bug_fix.md", "body": "a bug" },
            { "name": "Template", "filename": "PULL_REQUEST_TEMPLATE.md", "body": "## Why" },
        ],
        "branches": [
            first,
            row("main", "10", "bo", Value::Null),
            row("a", "01", "Ann", json!(8)),
            merged,
            since,
        ],
    }));
    for path in ["/api/repo/o/none/branches", "/api/repo/o/r%20x/branches"] {
        server.get(path).await.assert_status_not_found();
    }

    let open = |body: Value| write(&server, "/api/repo/o/r/pull", body);
    open(json!({ "title": " Add it ", "head": "feat/x", "base": "main" }))
        .await
        .assert_json(&json!({ "number": 24 }));
    let of_fork =
        json!({ "title": "Add", "body": "why", "head": "ann:x", "base": "a", "draft": true });
    open(of_fork).await.assert_status_ok();
    let none = open(json!({ "title": "x", "head": "main", "base": "main" })).await;
    assert!(none.text().contains("No commits between main and main"));
    let long = "x".repeat(70_000);
    for wrong in [
        json!({ "title": " ", "head": "feat/x", "base": "main" }),
        json!({ "title": "x", "head": "a..b", "base": "main" }),
        json!({ "title": "x", "head": "feat/x", "base": "ann:main" }),
        json!({ "title": "x", "head": "feat/x", "base": "main", "body": long }),
    ] {
        open(wrong).await.assert_status_bad_request();
    }
    write(
        &server,
        "/api/repo/o/r%20x/pull",
        json!({ "title": "x", "head": "a", "base": "b" }),
    )
    .await
    .assert_status_not_found();
    let sent = |title: &str, body: &str, head: &str, base: &str, draft: bool| {
        let of =
            json!({ "title": title, "body": body, "head": head, "base": base, "draft": draft });
        json!(["POST", "/repos/o/r/pulls", of])
    };
    assert_eq!(
        asked(&github, "rest"),
        [
            sent("Add it", "", "feat/x", "main", false),
            sent("Add", "why", "ann:x", "a", true),
            sent("x", "", "main", "main", false),
        ]
    );

    // What git prints when a branch is pushed leads to the page.
    let moved = server.get("/o/r/pull/new/feat/x").await;
    assert_eq!(moved.header("location"), "/pr/o/r/new?head=feat%2Fx");
    for odd in ["/o/r/pull/new/a..b", "/o/r%20x/pull/new/a"] {
        server.get(odd).await.assert_status_not_found();
    }
    assert!(server.get("/pr/o/r/new").await.text().contains("app.js"));
}

/// DWEB-28
#[tokio::test]
async fn a_branch_goes_with_the_merge_that_is_asked_for_also_when_the_browser_goes_away() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let merge = async |number: u32| {
        let sent = json!({ "action": "merge", "method": "SQUASH", "commit": "c".repeat(40), "tidy": true });
        write(&server, &format!("/api/pull/o/r/{number}/act"), sent).await
    };
    let deleted = || -> Vec<Value> { asked(&github, "mutation") };
    // One that is gone already, as the repository deletes them, is gone.
    for number in [11, 12] {
        let gone = json!({ "deleted": true, "moved": [], "into": "main" });
        let merged = json!({ "merged": true, "branch": gone });
        merge(number).await.assert_json(&merged);
    }
    assert_eq!(deleted(), [json!(["deleteRef", { "id": "REF_11" }])]);
    // It is merged whatever becomes of the branch.
    for (number, why) in [
        (13, "The branch is in another repository."),
        (14, "Could not resolve to a node"),
        (15, "Not found"),
        (26, "The branch has commits pushed since the merge"),
    ] {
        let merged = merge(number).await;
        merged.assert_status_ok();
        let merged: Value = merged.json();
        assert_eq!(merged["merged"], true);
        let said = merged["branch"]["error"].as_str().unwrap();
        assert!(said.contains(why), "{said}");
    }

    github.lock().unwrap().slow = true;
    let before = deleted().len();
    let left = tokio::time::timeout(Duration::from_millis(30), merge(16)).await;
    assert!(left.is_err(), "left while it was merged");
    for _ in 0..100 {
        if deleted().len() > before {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(
        deleted()[before..],
        [json!(["deleteRef", { "id": "REF_16" }])]
    );
}

/// DWEB-28
#[tokio::test]
async fn what_is_opened_into_a_branch_is_opened_elsewhere_before_that_is_deleted() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    // The id is what a page read before sends.
    let delete = async |number: u32| {
        let sent = json!({ "action": "delete_branch", "id": "REF_X" });
        write(&server, &format!("/api/pull/o/r/{number}/act"), sent).await
    };
    let done = || -> Vec<Value> {
        let mut fake = github.lock().unwrap();
        let of = (fake.asked.drain(..)).filter(|(what, _)| what == "mutation");
        of.map(|(_, with)| with).collect()
    };
    let moves = |id: &str, base: &str| json!(["updatePullRequest", { "id": id, "base": base }]);
    let gone = |id: &str| json!(["deleteRef", { "id": id }]);

    let all = json!({ "deleted": true, "moved": ["#31", "#32", "#33"], "into": "main" });
    delete(20).await.assert_json(&all);
    let ids = ["P31", "P32", "P33"];
    let mut expected: Vec<Value> = ids.iter().map(|id| moves(id, "main")).collect();
    expected.push(gone("REF_20"));
    assert_eq!(done(), expected);
    // One of a stack is merged into what that is.
    let stacked = json!({ "deleted": true, "moved": ["#31"], "into": "release" });
    delete(23).await.assert_json(&stacked);
    assert_eq!(done(), [moves("P31", "release"), gone("REF_23")]);
    // A closed one takes nothing with it.
    delete(18).await.assert_status_ok();
    assert_eq!(done(), [gone("REF_18")]);

    // The branch stays where one can not be moved, and what was moved is said.
    for (number, said, moved) in [
        (16, "#16 is still open.", 0),
        (
            19,
            "#31 is opened into b19: GitHub closes it when that is deleted.",
            0,
        ),
        (
            21,
            "#31 is now opened into main. #32 could not be opened into main: GitHub refused: Could not",
            2,
        ),
        (
            22,
            "#31 and #33 are now opened into main. GitHub refused: Could not",
            3,
        ),
        (24, "More than 1 pull requests are opened into b24.", 0),
        (25, "What is opened into b25 could not be read.", 0),
        (13, "The branch is in another repository.", 0),
        // What was pushed since would be lost.
        (
            26,
            "The branch has commits pushed since the merge: delete it on GitHub if they can go.",
            0,
        ),
        (27, "The branch has commits pushed since it was closed: ", 0),
    ] {
        let refused = delete(number).await;
        refused.assert_status(StatusCode::CONFLICT);
        let refused: Value = refused.json();
        assert_eq!(refused["kind"], "held");
        let error = refused["error"].as_str().unwrap();
        assert!(error.starts_with(said), "{error}");
        assert_eq!(done().len(), moved, "{number}");
    }
    delete(15).await.assert_status_not_found();
}

/// DWEB-69
#[tokio::test]
async fn a_stack_is_read_from_the_bottom_up() {
    let (server, github) = site(ORIGIN).await;
    let path = |number: u32| format!("/api/pull/o/r/{number}/stack");
    server.get(&path(20)).await.assert_status_unauthorized();
    sign_in(&server).await;
    let read = async |number: u32| server.get(&path(number)).await.json::<Value>();
    let numbers = |stack: &Value, of: &str| -> Vec<u64> {
        let of = stack[of].as_array().unwrap().iter();
        of.map(|layer| layer["number"].as_u64().unwrap()).collect()
    };

    // One in the middle is shown with all of it, and with what could be added to it.
    let stack = read(22).await;
    assert_eq!(
        [&stack["number"], &stack["base"]],
        [&json!(5), &json!("main")]
    );
    assert_eq!(numbers(&stack, "layers"), [21, 22, 20, 23]);
    assert_eq!(
        stack["offered"],
        json!({ "action": "add", "stack": 5, "pulls": [23] })
    );
    assert_eq!(
        stack["layers"][1],
        json!({
            "number": 22, "title": "change 22", "state": "OPEN", "isDraft": false, "base": "b21",
            "branch": "b22", "checks": "SUCCESS", "reviewDecision": "APPROVED",
            "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "queued": false,
            "stack": 5, "position": 2, "size": 3, "behind": 86, "commits": 2,
        })
    );
    assert_eq!(stack["layers"][2]["behind"], 2);
    assert!(stack["layers"][0].get("behind").is_none(), "merged");

    // Those chained by their branches alone are shown the same, from either.
    for number in [30, 31] {
        let chain = read(number).await;
        assert_eq!(numbers(&chain, "layers"), [31, 30]);
        assert_eq!(chain["number"], Value::Null);
        assert_eq!(
            chain["offered"],
            json!({ "action": "link", "pulls": [31, 30] })
        );
    }
    let added = read(23).await;
    assert_eq!(numbers(&added, "layers"), [22, 20, 23]);
    assert_eq!(added["offered"]["action"], "add");
    // Nothing is offered on the middle of a stack.
    assert_eq!(read(60).await["offered"], Value::Null);
    let forked = read(40).await;
    assert_eq!(numbers(&forked, "branches"), [41, 42]);
    assert_eq!(numbers(&read(80).await, "layers"), [81, 80, 82]);
    // What is left on the branch of a merged one is shown on it, and is not linked with it.
    let merged = read(90).await;
    assert_eq!(numbers(&merged, "layers"), [90, 91]);
    assert_eq!(
        [&merged["offered"], &merged["base"]],
        [&Value::Null, &json!("main")]
    );
    // One into the branch of a merged one is said to be, unless that branch goes on.
    let left = read(91).await;
    assert_eq!(numbers(&left, "layers"), [91]);
    assert_eq!(left["landed"], json!({ "number": 90, "base": "main" }));
    assert_eq!(read(41).await["landed"], Value::Null);
    for alone in [50, 70, 92, 94, 95] {
        assert_eq!(read(alone).await, Value::Null, "{alone}");
    }
    server.get(&path(99)).await.assert_status_not_found();
    server
        .get("/api/pull/o/r%3Fx/20/stack")
        .await
        .assert_status_not_found();

    // The lists and the pull request show without it when GitHub knows nothing of stacks.
    github.lock().unwrap().settled = true;
    server.get("/api/pulls").await.assert_status_ok();
    let pull = server.get("/api/pull/o/r/7").await;
    pull.assert_json(&json!({ "title": "Seven" }));
    server.get("/api/pull/o/r/7/said").await.assert_status_ok();
    server
        .get(&path(20))
        .await
        .assert_status(StatusCode::BAD_GATEWAY);
}

/// DWEB-70, DWEB-71
#[tokio::test]
async fn stacks_are_linked_taken_apart_and_merged_as_the_user() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let act = async |number: u32, body: Value| {
        write(&server, &format!("/api/pull/o/r/{number}/stack"), body).await
    };
    let commit = "c".repeat(40);
    let done = json!({ "done": true });
    act(30, json!({ "action": "link", "pulls": [31, 30] }))
        .await
        .assert_json(&done);
    act(23, json!({ "action": "add", "stack": 5, "pulls": [23] }))
        .await
        .assert_json(&done);
    act(20, json!({ "action": "unstack", "stack": 5 }))
        .await
        .assert_json(&done);
    let busy = act(23, json!({ "action": "add", "stack": 6, "pulls": [23] })).await;
    busy.assert_status(StatusCode::BAD_GATEWAY);
    assert!(busy.text().contains("being modified"));
    for body in [
        json!({ "action": "link", "pulls": [30] }),
        json!({ "action": "add", "stack": 5, "pulls": [] }),
        json!({ "action": "merge", "method": "FAST", "commit": commit }),
        json!({ "action": "merge", "method": "SQUASH", "commit": commit, "title": "a\nb" }),
    ] {
        act(20, body).await.assert_status_bad_request();
    }

    let merge = json!({ "action": "merge", "method": "SQUASH", "commit": commit, "title": "T" });
    let pending = json!({ "status": "pending", "uuid": "ab-1", "message": "Under way." });
    act(20, merge.clone()).await.assert_json(&pending);
    // One under way already is followed, not refused.
    let anyway = json!({ "action": "merge", "method": "REBASE", "commit": commit, "bypass": true });
    act(22, anyway).await.assert_json(&pending);
    let closed = act(21, merge.clone()).await;
    assert!(closed.text().contains("Pull request is closed"));
    server
        .get("/api/pull/o/r/20/merged/ab-1")
        .await
        .assert_json(&json!({ "status": "merged", "uuid": null, "message": "Merged." }));
    for uuid in ["..", "a%2Fb", "xyz"] {
        let refused = server.get(&format!("/api/pull/o/r/20/merged/{uuid}")).await;
        refused.assert_status_not_found();
    }
    let other = server
        .post("/api/pull/o/r/20/stack")
        .add_header("origin", "https://evil.example");
    other.json(&merge).await.assert_status_forbidden();

    let sent = asked(&github, "stack");
    assert_eq!(
        sent[..3],
        [
            json!(["POST", "/repos/o/r/stacks", { "pull_requests": [31, 30] }]),
            json!(["POST", "/repos/o/r/stacks/5/add", { "pull_requests": [23] }]),
            json!(["POST", "/repos/o/r/stacks/5/unstack", null]),
        ]
    );
    assert_eq!(
        sent[4],
        json!(["PUT", "/repos/o/r/pulls/20/merge-async", {
            "merge_method": "squash", "sha": commit, "commit_title": "T",
            "merge_action": "default", "bypass_rules": false,
        }])
    );
    assert_eq!(sent[5][2]["bypass_rules"], true);
}

/// DWEB-64
#[tokio::test]
async fn workflow_runs_are_listed_read_and_approved_as_the_user() {
    let (server, github) = site(ORIGIN).await;
    for (path, to) in [
        ("/o/r/actions", "/runs/o/r"),
        ("/o/r/actions/runs/9", "/run/o/r/9"),
        ("/o/r/actions/runs/9/job/11", "/run/o/r/9"),
    ] {
        assert_eq!(server.get(path).await.header("location"), to, "{path}");
    }
    for path in ["/api/repo/o/r/runs", "/api/repo/o/r/run/9"] {
        server
            .get(path)
            .expect_failure()
            .await
            .assert_status_unauthorized();
    }
    sign_in(&server).await;
    server
        .get("/run/o/r/9")
        .await
        .assert_text_contains("app.js");
    server.get("/runs/o/r").await.assert_text_contains("app.js");

    let ids = |body: Value| -> Vec<u64> {
        let runs = body["runs"].as_array().unwrap().iter();
        runs.map(|r| r["id"].as_u64().unwrap()).collect()
    };
    let all: Value = server.get("/api/repo/o/r/runs").await.json();
    assert_eq!(
        all["runs"][0],
        json!({
            "id": 9, "workflow": "release", "number": 4, "title": "release 1.0", "attempt": 2,
            "event": "push", "state": "WAITING", "branch": "main", "head": "c",
            "actor": { "login": "bo", "avatarUrl": "https://a.example/bo" },
            "startedAt": "2026-12-20T01:00:09Z", "updatedAt": "2026-12-20T02:00:00Z",
            "url": "https://github.com/o/r/actions/runs/9", "pulls": [7],
        })
    );
    assert_eq!(ids(all), [9, 7, 5], "the latest first");
    // Asked for in two states, each is listed once.
    let waiting = server.get("/api/repo/o/r/runs?state=waiting").await.json();
    assert_eq!(ids(waiting), [9, 7, 5]);
    // Of a commit, those that wait for a person.
    let head = "c".repeat(40);
    let of = server.get(&format!("/api/repo/o/r/runs?head={head}")).await;
    assert_eq!(ids(of.json()), [9, 7]);
    // Of a workflow and a branch, further back.
    let some = "/api/repo/o/r/runs?workflow=2&branch=fix/a%26b&state=failed&page=2";
    let some: Value = server.get(some).await.json();
    assert_eq!(some["more"], false);
    assert_eq!(ids(some), [9, 7, 5]);
    let going = server.get("/api/repo/o/r/runs?state=going").await.json();
    assert_eq!(ids(going), [9, 7, 5]);
    let asked_for = asked(&github, "runs");
    let mut asked_for: Vec<&str> = asked_for.iter().map(|q| q.as_str().unwrap()).collect();
    // Those of one list are asked for at once.
    asked_for[1..3].sort();
    asked_for[4..7].sort();
    asked_for[7..].sort();
    assert_eq!(
        asked_for,
        [
            "per_page=50",
            "per_page=50&status=action_required",
            "per_page=50&status=waiting",
            &format!("per_page=50&head_sha={head}"),
            "per_page=50&status=failure&branch=fix/a%26b&page=2",
            "per_page=50&status=startup_failure&branch=fix/a%26b&page=2",
            "per_page=50&status=timed_out&branch=fix/a%26b&page=2",
            "per_page=50&status=in_progress",
            "per_page=50&status=pending",
            "per_page=50&status=queued",
            "per_page=50&status=requested",
        ]
    );
    // A workflow is also named by its file.
    let named = server.get("/api/repo/o/r/runs?workflow=ci.yml").await;
    assert_eq!(ids(named.json()), [9, 7, 5]);
    let last = asked(&github, "rest").pop().unwrap();
    assert_eq!(last[1], "/repos/o/r/actions/workflows/ci.yml/runs");
    for (path, status) in [
        ("/api/repo/o/r/runs?state=x%26y", 400),
        ("/api/repo/o/r/runs?head=x%26y", 404),
        ("/api/repo/o/r/runs?branch=a..b", 404),
        ("/api/repo/o/r/runs?page=0", 404),
        ("/api/repo/o/r/runs?page=21", 404),
        ("/api/repo/o/r/runs?workflow=..", 404),
        ("/api/repo/o/../workflows", 404),
        ("/api/repo/o/../run/9", 404),
    ] {
        let refused = server.get(path).expect_failure().await;
        assert_eq!(refused.status_code(), status, "{path}");
    }

    let workflows = server.get("/api/repo/o/r/workflows").await;
    workflows.assert_json(&json!({ "workflows": [
        { "id": 1, "name": "CI", "file": "ci.yml" }, { "id": 2, "name": "release", "file": "release.yml" },
    ] }));

    let run: Value = server.get("/api/repo/o/r/run/9").await.json();
    assert_eq!(run["canWrite"], true);
    assert_eq!(run["artifacts"], json!([]), "not asked for until it ends");
    assert_eq!(
        run["gates"],
        json!([{ "environment": 3, "name": "release", "canApprove": true, "wait": 0,
                 "reviewers": ["ann", "ops"] }])
    );
    assert_eq!(
        run["jobs"][0],
        json!({
            "id": 11, "name": "build", "state": "SUCCESS", "startedAt": "2026-12-20T01:00:00Z",
            "completedAt": "2026-12-20T01:02:03Z",
            "url": "https://github.com/o/r/actions/runs/9/job/11",
            "steps": [{ "name": "test", "state": "SUCCESS", "startedAt": "2026-12-20T01:00:01Z",
                        "completedAt": "2026-12-20T01:02:00Z" }],
        })
    );
    assert_eq!(run["jobs"][1]["state"], "WAITING");
    // One that does not wait is not asked what for.
    let ended: Value = server.get("/api/repo/o/r/run/5").await.json();
    assert_eq!(
        (&ended["run"]["state"], &ended["gates"]),
        (&json!("FAILURE"), &json!([]))
    );
    assert_eq!(
        ended["artifacts"],
        json!([
            { "name": "site", "size": 2048, "expired": false,
              "url": "https://github.com/o/r/actions/runs/5/artifacts/21" },
            { "name": "logs", "size": 10, "expired": true,
              "url": "https://github.com/o/r/actions/runs/5/artifacts/22" },
        ])
    );
    let log: Value = server.get("/api/repo/o/r/job/11/log").await.json();
    assert_eq!(
        log["lines"].as_array().unwrap().last().unwrap(),
        "error: second"
    );
    // DWEB-84: what a check noted, but for how its job ended.
    let check: Value = server.get("/api/repo/o/r/check/11").await.json();
    assert_eq!(check["title"], "2 problems");
    assert_eq!(
        check["notes"],
        json!([
            { "path": null, "line": null, "level": "failure", "title": null,
              "message": "Docker pull failed" },
            { "path": "src/a.rs", "line": 3, "level": "warning", "title": null,
              "message": "too long" },
        ])
    );
    let refused = (server.get("/api/repo/o/../check/11").expect_failure()).await;
    refused.assert_status_not_found();

    github.lock().unwrap().asked.clear();
    let sent = |method: &str, path: &str, body: Value| {
        json!([method, format!("/repos/o/r/actions/{path}"), body])
    };
    let mut wanted = Vec::new();
    for (act, path) in [
        (json!({ "action": "rerun" }), "runs/9/rerun"),
        (
            json!({ "action": "rerun_failed" }),
            "runs/9/rerun-failed-jobs",
        ),
        (json!({ "action": "rerun_job", "job": 11 }), "jobs/11/rerun"),
        (json!({ "action": "cancel" }), "runs/9/cancel"),
        (json!({ "action": "approve" }), "runs/9/approve"),
    ] {
        write(&server, "/api/repo/o/r/run/9/act", act)
            .await
            .assert_status_ok();
        wanted.push(sent("POST", path, json!({})));
    }
    for (approve, state) in [(true, "approved"), (false, "rejected")] {
        let act =
            json!({ "action": "deploy", "environment": 3, "approve": approve, "comment": " go " });
        write(&server, "/api/repo/o/r/run/9/act", act)
            .await
            .assert_status_ok();
        let body = json!({ "environment_ids": [3], "state": state, "comment": "go" });
        wanted.push(sent("POST", "runs/9/pending_deployments", body));
    }
    assert_eq!(asked(&github, "rest"), wanted);

    // Refused for want of the permission, it says which.
    let act = json!({ "action": "deploy", "environment": 3, "approve": true });
    let refused = write(&server, "/api/repo/o/r/run/8/act", act.clone()).await;
    assert_eq!(refused.status_code(), 403);
    assert_eq!(refused.json::<Value>()["kind"], "not_installed");
    refused.assert_text_contains("Deployments permission");
    // From elsewhere, nothing is approved.
    let elsewhere = server
        .post("/api/repo/o/r/run/9/act")
        .json(&act)
        .expect_failure()
        .await;
    assert_eq!(elsewhere.status_code(), 403);
}

#[tokio::test]
async fn the_code_owners_are_those_of_the_first_file_there() {
    // DWEB-154
    let (server, _) = site(ORIGIN).await;
    let at = |repo: &str, sha: &str| format!("/api/repo/o/{repo}/owners/{sha}");
    let sha = "b".repeat(40);
    let refused = server.get(&at("r", &sha)).expect_failure().await;
    refused.assert_status_unauthorized();
    sign_in(&server).await;
    let found = server.get(&at("r", &sha)).await;
    found.assert_json(&json!({ "text": "* @ann" }));
    let none = server.get(&at("none", &sha)).await;
    none.assert_json(&json!({ "text": null }));
    for path in [at("r", "main"), at("..", &sha)] {
        let refused = server.get(&path).expect_failure().await;
        refused.assert_status_not_found();
    }
}

#[tokio::test]
async fn a_workflow_is_started_by_hand_by_one_who_may() {
    // DWEB-152
    let (server, github) = site(ORIGIN).await;
    let listed = "/api/repo/o/r/startable";
    let refused = server.get(listed).expect_failure().await;
    refused.assert_status_unauthorized();
    sign_in(&server).await;
    let input = |name: &str, kind: Value, required: bool| json!({ "name": name, "description": null, "required": required, "kind": kind, "default": null, "options": [] });
    let found = json!({
        "workflows": [
            { "name": "deploy", "file": "deploy.yaml", "inputs": [] },
            { "name": "Release", "file": "release.yml", "inputs": [
                input("version", Value::Null, true), input("at", json!("environment"), false),
            ] },
        ],
        "environments": ["release", "test"],
    });
    server.get(listed).await.assert_json(&found);
    server
        .get("/api/repo/o/r/startable?ref=fix/a%26b")
        .await
        .assert_json(&found);
    let at: Vec<Value> = (asked(&github, "variables").iter())
        .filter(|v| v["at"].is_string())
        .map(|v| v["at"].clone())
        .collect();
    assert_eq!(at, ["HEAD:.github/workflows", "fix/a&b:.github/workflows"]);
    // Without workflows, or for one who may not start them, there are none, and nothing more is asked.
    github.lock().unwrap().asked.clear();
    for path in [
        "/api/repo/o/r/startable?ref=bare",
        "/api/repo/o/read/startable",
        "/api/repo/o/old/startable",
    ] {
        let none: Value = server.get(path).await.json();
        assert_eq!(none["workflows"], json!([]), "{path}");
    }
    assert_eq!(asked(&github, "rest"), Vec::<Value>::new());
    for path in [
        "/api/repo/o/r/startable?ref=a:b",
        "/api/repo/o/../startable",
    ] {
        let refused = server.get(path).expect_failure().await;
        refused.assert_status_not_found();
    }

    let sent = json!({ "file": "release.yml", "ref": "main", "inputs": { "version": "1.0", "dry": "true" } });
    let started = write(&server, listed, sent).await;
    started.assert_json(&json!({ "run": 31 }));
    assert_eq!(
        asked(&github, "rest"),
        [json!([
            "POST",
            "/repos/o/r/actions/workflows/release.yml/dispatches",
            { "ref": "main", "inputs": { "version": "1.0", "dry": "true" } },
        ])]
    );
    // GitHub's reason is passed on.
    let refused = write(
        &server,
        listed,
        json!({ "file": "release.yml", "ref": "no" }),
    )
    .await;
    refused.assert_text_contains("No ref found for: no");
    assert!(!refused.status_code().is_success());
    let many: serde_json::Map<String, Value> =
        (0..26).map(|n| (format!("i{n}"), json!("x"))).collect();
    for (sent, status) in [
        (json!({ "file": "..", "ref": "main" }), 404),
        (json!({ "file": "a.yml", "ref": "a..b" }), 404),
        (
            json!({ "file": "a.yml", "ref": "main", "inputs": many }),
            400,
        ),
        (
            json!({ "file": "a.yml", "ref": "main", "inputs": { "a": 1 } }),
            400,
        ),
    ] {
        let refused = write(&server, listed, sent.clone()).await;
        assert_eq!(refused.status_code(), status, "{sent}");
    }
    // From elsewhere, nothing is started.
    let sent = json!({ "file": "release.yml", "ref": "main" });
    let elsewhere = server.post(listed).json(&sent).expect_failure().await;
    assert_eq!(elsewhere.status_code(), 403);
}

#[tokio::test]
async fn files_a_tool_wrote_are_told_by_name_and_by_github() {
    // DWEB-128
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let read = || async {
        let files = server.get("/api/pull/o/r/7/files?page=3").await;
        files.assert_status_ok();
        let files = files.json::<Vec<Value>>();
        // Each is of the commit the changes are of, but for one that is gone.
        assert_eq!(files[0].get("at"), None);
        assert_eq!(files[1]["at"], "c".repeat(40));
        let told = files
            .iter()
            .map(|f| (f["path"].clone(), f["generated"].clone()));
        told.collect::<Vec<_>>()
    };
    let told = |api: bool| {
        [
            (json!("a/gone.rs"), json!(false)),
            (json!("src/api.rs"), json!(api)),
            (json!("src/\"b\".rs"), json!(false)),
            (json!("Cargo.lock"), json!(true)),
        ]
    };
    assert_eq!(read().await, told(true));
    // Those that are known, or gone, are not asked about.
    let query = asked(&github, "generated")[0].as_str().unwrap().to_owned();
    assert!(query.contains(&format!("object(oid: \"{}\")", "c".repeat(40))));
    assert!(query.contains(r#"f1: file(path: "src/api.rs")"#), "{query}");
    assert!(
        query.contains(r#"f2: file(path: "src/\"b\".rs")"#),
        "{query}"
    );
    assert!(!query.contains("f0") && !query.contains("f3"), "{query}");
}

#[tokio::test]
async fn the_patch_of_one_file_is_taken_from_the_whole_diff() {
    // DWEB-139
    let (server, _) = site(ORIGIN).await;
    sign_in(&server).await;
    let read = |of: &'static str| server.get(&format!("/api/pull/o/r/{of}"));
    let found = read("7/patch?path=my%20big.rs").await;
    let head = "c".repeat(40);
    found.assert_json(&json!({ "patch": "@@ -1 +1 @@\n-x\n+\"y\"", "head": head }));
    let none = read("7/patch?path=logo.png").await;
    none.assert_status(StatusCode::BAD_GATEWAY);
    assert_eq!(none.json::<Value>()["error"], "GitHub gives no diff of it");
    // One of a pull request that GitHub does not write out.
    let large = read("9/patch?path=a.rs").await;
    large.assert_status(StatusCode::PAYLOAD_TOO_LARGE);
    let said = "Too large to show here.";
    large.assert_json(&json!({ "error": said, "kind": "too_large" }));
    let bad = server.get("/api/pull/o/r%3Fx/7/patch?path=a.rs").await;
    bad.assert_status_not_found();
}

#[tokio::test]
async fn files_are_read_at_a_commit_and_images_sandboxed() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let commit = "c".repeat(40);
    let drawing = format!("/api/pull/o/r/7/raw?path=img/a%20b.svg&ref={commit}");
    let svg = server.get(&drawing).await;
    svg.assert_status_ok();
    assert_eq!(svg.header("content-type"), "image/svg+xml");
    assert_eq!(
        svg.header("content-security-policy"),
        "sandbox; default-src 'none'; frame-ancestors 'none'"
    );
    assert_eq!(svg.header("x-content-type-options"), "nosniff");
    let plain = "text/plain; charset=utf-8";
    let text = server
        .get(&format!("/api/pull/o/r/7/raw?path=src/a.rs&ref={commit}"))
        .await;
    assert_eq!(text.header("content-type"), plain);
    // An svg is a picture only within a page, others by themselves too.
    let branch = "/api/repo/o/r/raw?path=a.SVG&ref=main";
    let photo = "/api/repo/o/r/raw?path=a.png&ref=main";
    for (path, shown, kind) in [
        (drawing.as_str(), "image", "image/svg+xml"),
        (&drawing, "document", plain),
        (branch, "document", plain),
        (photo, "document", "image/png"),
    ] {
        let sent = server.get(path).add_header("sec-fetch-dest", shown).await;
        assert_eq!(sent.header("content-type"), kind, "{path} {shown}");
        assert_eq!(sent.header("vary"), "sec-fetch-dest");
    }
    let read = format!("/repos/o/r/contents/img/a%20b.svg?ref={commit}");
    assert_eq!(asked(&github, "contents")[0], json!(read));
    for query in ["path=../x&ref=", "path=a.rs&ref=main"] {
        let refused = server
            .get(&format!("/api/pull/o/r/7/raw?{query}{commit}"))
            .await;
        refused.assert_status_not_found();
    }
}

/// DWEB-96
#[tokio::test]
async fn an_account_is_read_with_its_repositories_and_repositories_are_found() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let read = server.get("/api/user/ann?after=Y3Vyc29yOjUw").await;
    let said: Value = read.json();
    assert_eq!(said["name"], "Ann");
    assert_eq!(said["repositories"]["nodes"][0]["nameWithOwner"], "ann/r");
    assert_eq!(
        asked(&github, "variables").last().unwrap(),
        &json!({ "login": "ann", "after": "Y3Vyc29yOjUw" })
    );
    for (path, status) in [
        ("/api/user/gone", 404),
        ("/api/user/a.b", 404),
        ("/api/user/ann?after=%22", 400),
        ("/api/repositories?q=%20", 400),
        ("/api/repositories?q=x&after=%22", 400),
    ] {
        let refused = server.get(path).await;
        assert_eq!(refused.status_code().as_u16(), status, "{path}");
    }
    // The forks of one account are found too.
    for (q, asked_for) in [
        ("cli language:rust", "cli language:rust"),
        ("user:ann r", "user:ann r fork:true"),
        ("org:o fork:only", "org:o fork:only"),
    ] {
        let found = server
            .get("/api/repositories")
            .add_query_param("q", q)
            .await;
        found.assert_json(&json!({ "found": { "totalCount": 0, "nodes": [] } }));
        let last = asked(&github, "variables").pop().unwrap();
        assert_eq!(last["repositories"], asked_for);
    }

    server.get("/user/ann").await.assert_status_ok();
    let path = server.get("/ann").await;
    assert_eq!(path.header("location"), "/user/ann");
    server.get("/robots.php").await.assert_status_not_found();
    // GitHub's own pages are not accounts (DWEB-159).
    for (path, to) in [
        ("/pulls", "/"),
        ("/issues", "/"),
        ("/settings", "/#settings"),
        (
            "/pulls?q=is%3Aopen+author%3A%40me",
            "/search?q=is%3Aopen%20author%3A%40me",
        ),
        ("/issues?q=bug", "/search?q=bug&issues=true"),
    ] {
        assert_eq!(server.get(path).await.header("location"), to, "{path}");
    }
    server.get("/marketplace").await.assert_status_not_found();
    // The pages of one segment are still themselves.
    server.get("/about").await.assert_status_ok();
}

/// DWEB-35, DWEB-38
#[tokio::test]
async fn a_search_github_gives_up_on_is_asked_once_more_for_less() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let rows = || -> Vec<Value> {
        let asked = asked(&github, "variables");
        asked.iter().map(|v| v["first"].clone()).collect()
    };
    github.lock().unwrap().patience = Some(10);
    let found = server.get("/api/search?q=x&after=Y3Vyc29yOjUw").await;
    found.assert_json(&json!({ "found": { "issueCount": 0, "nodes": [] } }));
    assert_eq!(rows(), [20, 10]);
    assert_eq!(
        asked(&github, "variables")[1]["after"],
        "Y3Vyc29yOjUw",
        "from the same place"
    );
    github.lock().unwrap().patience = Some(0);
    let failed = server.get("/api/search?q=repo:o/r").await;
    failed.assert_status(StatusCode::BAD_GATEWAY);
    assert!(failed.text().contains("GitHub's search took too long."));
    assert_eq!(rows(), [20, 10, 25, 10], "and not again");
    // Another refusal is not for the length of the answer.
    github.lock().unwrap().refuse = Some(StatusCode::INTERNAL_SERVER_ERROR);
    server.get("/api/search?q=x").await;
    assert_eq!(rows().len(), 5);
    github.lock().unwrap().refuse = None;
    // Each asking counts, as it is GitHub's time.
    for _ in 0..57 {
        server.get("/api/search?q=x").await;
    }
    let last = server.get("/api/search?q=x").await;
    last.assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(rows().len(), 120);
}

/// DWEB-35, DWEB-36, DWEB-37
#[tokio::test]
async fn searches_go_to_github_and_the_site_can_be_added_to_a_home_screen() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let found = server.get("/api/search?q=label%3Abug").await;
    found.assert_json(&json!({ "found": { "issueCount": 0, "nodes": [] } }));
    server
        .get("/api/search?q=x&issues=true")
        .await
        .assert_status_ok();
    // One repository's are found though it is archived.
    server
        .get("/api/search?q=repo:o/r%20is:open")
        .await
        .assert_status_ok();
    // GitHub takes long for pull requests of many repositories: fewer are asked for.
    let searched: Vec<Value> = asked(&github, "variables")
        .iter()
        .map(|v| json!([v["found"], v["first"]]))
        .collect();
    assert_eq!(
        searched,
        [
            json!(["is:pr archived:false label:bug", 20]),
            json!(["is:issue archived:false x", 50]),
            json!(["is:pr repo:o/r is:open", 25])
        ]
    );
    // The results after a place an earlier answer gave.
    server
        .get("/api/search?q=x&after=Y3Vyc29yOjUw")
        .await
        .assert_status_ok();
    assert_eq!(
        asked(&github, "variables").last().unwrap()["after"],
        "Y3Vyc29yOjUw"
    );
    server
        .get("/api/search?q=x&after=%22%7D")
        .await
        .assert_status_bad_request();
    server
        .get("/api/search?q=%20")
        .await
        .assert_status_bad_request();
    let long = "a".repeat(257);
    for list in ["search", "repositories"] {
        let refused = server.get(&format!("/api/{list}?q={long}")).await;
        refused.assert_status_bad_request();
        let said = refused.json::<Value>()["error"].clone();
        assert_eq!(said, "A search can have 256 characters at most.");
    }
    server.get("/search").await.assert_status_ok();

    let manifest = server.get("/manifest.webmanifest").await;
    assert_eq!(manifest.header("content-type"), "application/manifest+json");
    assert_eq!(manifest.json::<Value>()["start_url"], "/");
    assert_eq!(server.get("/icon.png").await.as_bytes()[1..4], *b"PNG");
    let manifest: Value = manifest.json();
    // So are the pages it opens the site at.
    let shortcuts = manifest["shortcuts"].as_array().unwrap().iter();
    let share = &manifest["share_target"]["action"];
    for url in shortcuts.map(|s| &s["url"]).chain([share]) {
        let page = server.get(url.as_str().unwrap()).await;
        assert_eq!(page.header("x-detente-page"), "app", "{url}");
    }
    // Every icon the manifest names is served, at the size it says.
    for icon in manifest["icons"].as_array().unwrap() {
        let src = icon["src"].as_str().unwrap();
        let got = server.get(src).await;
        got.assert_status_ok();
        assert_eq!(got.header("content-type"), icon["type"].as_str().unwrap());
        if let Some((width, _)) = icon["sizes"].as_str().unwrap().split_once('x') {
            let bytes = got.as_bytes();
            let wide = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
            assert_eq!(wide.to_string(), width, "{src}");
        }
    }
    // DWEB-41: the worker keeping the shell is served as a script that is asked for anew.
    let worker = server.get("/sw.js").await;
    assert_eq!(
        worker.header("content-type"),
        "text/javascript; charset=utf-8"
    );
    assert_eq!(worker.header("cache-control"), "no-cache");
    assert!(worker.text().contains("detente-shell-"));
    assert_eq!(
        server.get("/icon.svg").await.header("content-type"),
        "image/svg+xml"
    );
    let page = server.get("/").await;
    let policy = page.header("content-security-policy");
    assert!(policy.to_str().unwrap().contains("manifest-src 'self'"));
    assert!(policy.to_str().unwrap().contains("worker-src 'self'"));
    assert_eq!(page.header("strict-transport-security"), "max-age=31536000");
    // A video in a comment plays from where GitHub keeps it.
    assert!(policy.to_str().unwrap().contains("media-src https:"));
}

/// DWEB-42
#[tokio::test]
async fn issues_are_read_edited_and_closed() {
    let (server, github) = site(ORIGIN).await;
    server
        .get("/api/issue/o/r/8")
        .await
        .assert_status_unauthorized();
    sign_in(&server).await;
    let issue = server.get("/api/issue/o/r/8").await;
    issue.assert_json(&json!({ "title": "Eight" }));
    let asked_for: Vec<Value> = asked(&github, "variables");
    assert_eq!(
        asked_for.last(),
        Some(&json!({ "owner": "o", "name": "r", "number": 8 }))
    );
    server
        .get("/api/issue/o/r/9")
        .await
        .assert_status_not_found();
    let head = server.get("/api/issue/o/r/8/head").await;
    head.assert_json(&json!({ "title": "Eight" }));
    // DWEB-90: the comments before those it came with.
    let older = server.get("/api/pull/o/r/8/older?before=Y3Vy%3D").await;
    older.assert_json(
        &json!({ "totalCount": 3, "nodes": [], "pageInfo": { "hasPreviousPage": false } }),
    );
    let with = json!({ "owner": "o", "name": "r", "number": 8, "before": "Y3Vy=" });
    assert_eq!(asked(&github, "variables").last(), Some(&with));
    for path in [
        "/api/pull/o/r/9/older?before=Y3Vy",
        "/api/pull/o/r/8/older?before=%22",
        "/api/pull/o/..%2Fx/8/older?before=Y3Vy",
        "/api/issue/o/..%2Fx/8/head",
    ] {
        server.get(path).await.assert_status_not_found();
    }
    server
        .get("/api/issue/o/..%2Fx/8")
        .await
        .assert_status_not_found();
    // Its page is the one document, and GitHub's path leads to it.
    server.get("/issue/o/r/8").await.assert_status_ok();
    let moved = server.get("/o/r/issues/8").await;
    assert_eq!(moved.header("location"), "/issue/o/r/8");
    server
        .get("/o/..%2Fx/issues/8")
        .await
        .assert_status_not_found();

    let act = |body: Value| write(&server, "/api/pull/o/r/8/act", body);
    let named = |owner: &str, number: u32| json!({ "owner": owner, "repo": "r", "number": number });
    act(json!({ "action": "edit", "title": "New", "body": "text", "issue": true }))
        .await
        .assert_json(&json!({ "title": "New", "body": "text", "bodyHTML": "<p>made</p>" }));
    let closed =
        json!({ "action": "state", "open": false, "issue": true, "reason": "not_planned" });
    act(closed)
        .await
        .assert_json(&json!({ "state": "closed", "stateReason": "not_planned" }));
    act(json!({ "action": "state", "open": true, "issue": true }))
        .await
        .assert_json(&json!({ "state": "open", "stateReason": null }));
    for refused in [
        json!({ "action": "state", "open": false, "issue": true, "reason": "bored" }),
        json!({ "action": "state", "open": true, "issue": true, "reason": "completed" }),
        json!({ "action": "state", "open": false, "reason": "completed" }),
        json!({ "action": "duplicate", "id": "I 9", "of": named("o", 8) }),
        json!({ "action": "duplicate", "id": "I_9", "of": named("..", 8) }),
    ] {
        act(refused).await.assert_status_bad_request();
    }
    // Closed as a duplicate of another issue, which is one there is.
    act(json!({ "action": "duplicate", "id": "I_9", "of": named("o", 8) }))
        .await
        .assert_json(&json!({ "state": "CLOSED", "stateReason": "DUPLICATE" }));
    let none = act(json!({ "action": "duplicate", "id": "I_9", "of": named("o", 7) })).await;
    none.assert_status_bad_request();
    none.assert_json(&json!({ "error": "There is no issue o/r#7." }));
    assert_eq!(
        asked(&github, "mutation"),
        [json!(["closeIssue", { "id": "I_9", "of": "I_8" }])]
    );
    assert_eq!(
        asked(&github, "rest"),
        [
            json!(["PATCH", "/repos/o/r/issues/8", { "title": "New", "body": "text" }]),
            json!(["PATCH", "/repos/o/r/issues/8", { "state": "closed", "state_reason": "not_planned" }]),
            json!(["PATCH", "/repos/o/r/issues/8", { "state": "open" }]),
        ]
    );
}

/// DWEB-45
#[tokio::test]
async fn the_first_page_says_what_the_site_is_until_signed_in() {
    let (server, _) = site(ORIGIN).await;
    server.get("/api/who").await.assert_status_unauthorized();
    let landing = server.get("/").await;
    let text = landing.text();
    assert!(text.contains("href=\"/login\"") && text.contains("href=\"/about\""));
    assert!(text.contains("/detente/guide/install.html\">Install the desktop app</a>"));
    assert!(
        !text.contains("with=oauth"),
        "no OAuth app is set (DWEB-48)"
    );
    assert!(!text.contains("/app.js") && !text.contains("noindex") && !text.contains("{{"));
    assert!(text.contains(&format!("<link rel=\"canonical\" href=\"{ORIGIN}/\">")));
    assert!(text.contains(&format!("content=\"{ORIGIN}/icon-512.png\"")));
    assert_eq!(landing.header("cache-control"), "no-cache");
    for shot in ["/shot-pull.png", "/shot-files.png"] {
        assert!(text.contains(shot));
        assert_eq!(server.get(shot).await.as_bytes()[1..4], *b"PNG");
    }
    let about = server.get("/about").await.text();
    assert!(about.contains("What is stored") && about.contains("settings/apps/authorizations"));
    assert!(about.contains("Why it exists"));
    for page in [&text, &about] {
        assert!(
            page.contains("no database") && page.contains("log") && page.contains("IP address")
        );
    }
    assert!(about.contains(&format!("href=\"{ORIGIN}/about\"")) && !about.contains("{{"));

    sign_in(&server).await;
    let app = server.get("/").await;
    assert!(app.text().contains("/app.js"));
    assert_eq!(app.header("x-robots-tag"), "noindex");
    assert_eq!(app.header("cache-control"), "no-cache");
    // The worker keeps the app's document, and tells it from the page for anyone (DWEB-41).
    assert_eq!(app.header("x-detente-page"), "app");
    assert!(landing.maybe_header("x-detente-page").is_none());
    let who: Value = server.get("/api/who").await.json();
    let install = who["repositories"].as_str().unwrap();
    assert!(install.ends_with("/apps/detente-test/installations/new"));
    assert_eq!(who["login"], "Ann");
    assert_eq!(
        (&who["wide"], &who["wider"]),
        (&json!(false), &json!(false))
    );
}

/// DWEB-66
#[tokio::test]
async fn permissions_the_app_was_not_given_are_named_with_where_to_give_them() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let given = json!({
        "pull_requests": "write", "contents": "write", "issues": "write", "actions": "write",
        "deployments": "write", "checks": "read", "statuses": "write", "metadata": "read",
    });
    let missing = async |permissions: Value| {
        github.lock().unwrap().permissions = permissions;
        server.get("/api/me").await.json::<Value>()["missing"].clone()
    };
    assert_eq!(missing(given.clone()).await, json!([]));
    // Not said by GitHub, nothing is known to be missing.
    assert_eq!(missing(Value::Null).await, json!([]));

    // One never given, and one only to read with.
    let mut less = given;
    less.as_object_mut().unwrap().remove("deployments");
    less["actions"] = json!("read");
    let found = missing(less).await;
    let url = format!("{}/settings/installations/1", github.lock().unwrap().url);
    assert_eq!(
        found,
        json!([{ "account": "org1", "url": url, "permissions": [
            { "name": "Actions", "what": "runs, their logs, and starting them again" },
            { "name": "Deployments", "what": "approving releases" },
        ] }])
    );
    // Seen to have them all, the page does not have it asked again.
    let me: Value = server.get("/api/me?installed=true").await.json();
    assert_eq!(me["missing"], json!([]));

    // Only GitHub's own pages are led to.
    github.lock().unwrap().url = "https://elsewhere.example".into();
    let me: Value = server.get("/api/me").await.json();
    assert_eq!(me["missing"], json!([]));
}

/// DWEB-48
#[tokio::test]
async fn signing_in_with_wider_access_uses_the_oauth_app() {
    let wide = Config {
        oauth_client_id: "Ov1.wide".into(),
        oauth_client_secret: "wsecret".into(),
        ..config(ORIGIN)
    };
    let (server, github) = site_with(wide).await;
    github.lock().unwrap().installations = 0;
    let response = server.get("/login?with=oauth&next=/pr/o/r/7").await;
    let url = reqwest::Url::parse(&location(&response)).unwrap();
    let sent: HashMap<String, String> = url.query_pairs().into_owned().collect();
    assert_eq!(sent["client_id"], "Ov1.wide");
    assert_eq!(sent["scope"], "repo read:user notifications");
    // There is nothing to install: it goes on to where it was going.
    let back = callback(&server, "good", &sent["state"]).await;
    assert_eq!(location(&back), "/pr/o/r/7");
    let token = asked(&github, "token").pop().unwrap();
    assert_eq!(token["client_id"], "Ov1.wide");
    assert_eq!(token["client_secret"], "wsecret");
    let me: Value = server.get("/api/me").await.json();
    assert_eq!(me["login"], "Ann");
    assert_eq!(me["wide"], true);
    assert_eq!(me["wider"], true);
    assert_eq!(me["installed"], true);
    // Its token is sent as it is, never refreshed, and revoked as the OAuth app's.
    server.get("/api/pull/o/r/7").await.assert_status_ok();
    assert_eq!(asked(&github, "graphql").pop(), Some(json!("Bearer wide")));
    // GitHub refuses it a query for a team's name: those of a pull request are asked for apart.
    server.get("/api/pull/o/r/7/said").await.assert_status_ok();
    assert_eq!(asked(&github, "rest").len(), 0, "there is none to name");
    let pull: Value = server.get("/api/pull/o/teams/7").await.json();
    let reviewer = |n: usize| &pull["reviewRequests"]["nodes"][n]["requestedReviewer"];
    let team = |name, slug| json!({ "__typename": "Team", "name": name, "combinedSlug": slug });
    assert_eq!(*reviewer(0), team("The core", "o/core"));
    assert_eq!(reviewer(1)["login"], "cy");
    assert_eq!(*reviewer(2), team("Web", "o/web"));
    // DWEB-155: the replies saved on GitHub, but for an empty one.
    let saved = server.get("/api/replies").await;
    saved.assert_json(&json!([{ "title": "Thanks", "body": "Thank you!" }]));
    // One from before `notifications` was asked for, and a GitHub App's, may not subscribe.
    for id in ["narrow", "app"] {
        let body = json!({ "action": "subscribe", "id": id, "on": true });
        let said = write(&server, "/api/pull/o/r/7/act", body).await;
        said.assert_status(StatusCode::CONFLICT);
        let said: Value = said.json();
        assert!(
            said["error"]
                .as_str()
                .unwrap()
                .contains("sign in with OAuth"),
            "{said}"
        );
    }
    let out = server.post("/logout").add_header("origin", ORIGIN).await;
    out.assert_status(StatusCode::NO_CONTENT);
    assert_eq!(
        asked(&github, "revoke"),
        [json!({ "access_token": "wide" })]
    );
    assert_eq!(asked(&github, "revoked as"), [json!("Ov1.wide")]);

    // The first page offers both, and signing in again is the way it was last.
    assert!(server.get("/").await.text().contains("/login?with=oauth\""));
    let sent = login(&server, "/").await;
    assert_eq!(sent["client_id"], "Ov1.wide");
    // The GitHub App's is asked for by name, and is then the last.
    let response = server.get("/login?with=app").await;
    let url = reqwest::Url::parse(&location(&response)).unwrap();
    let sent: HashMap<String, String> = url.query_pairs().into_owned().collect();
    assert_eq!(sent["client_id"], "Iv1.test");
    assert!(!sent.contains_key("scope"));
    callback(&server, "good", &sent["state"]).await;
    assert_eq!(login(&server, "/").await["client_id"], "Iv1.test");
    let me: Value = server.get("/api/me").await.json();
    assert_eq!((&me["wide"], &me["wider"]), (&json!(false), &json!(true)));
    // A sign in that may not read them has none.
    let saved = server.get("/api/replies").await;
    saved.assert_json(&json!([]));

    // Where no OAuth app is set, asking for wider access is the usual sign in.
    let (plain, _) = site(ORIGIN).await;
    let response = plain.get("/login?with=oauth").await;
    let url = reqwest::Url::parse(&location(&response)).unwrap();
    let sent: HashMap<String, String> = url.query_pairs().into_owned().collect();
    assert_eq!(sent["client_id"], "Iv1.test");
    assert!(!sent.contains_key("scope"));
    callback(&plain, "good", &sent["state"]).await;
    let me: Value = plain.get("/api/me").await.json();
    assert_eq!((&me["wide"], &me["wider"]), (&json!(false), &json!(false)));
}

/// The user's notifications, and what is done to them.
async fn notified(
    AxumState(fake): AxumState<GitHub>,
    method: axum::http::Method,
    uri: Uri,
    body: Option<Json<Value>>,
) -> axum::response::Response {
    let body = body.map(|Json(b)| b).unwrap_or_default();
    let mut fake = fake.lock().unwrap();
    (fake.asked).push((
        "notified".into(),
        json!([method.as_str(), uri.to_string(), body]),
    ));
    if uri.path().ends_with("/99") {
        let said = json!({ "message": "Not that one" });
        return (StatusCode::UNPROCESSABLE_ENTITY, Json(said)).into_response();
    }
    if method != "GET" {
        return StatusCode::RESET_CONTENT.into_response();
    }
    let note = |id: &str, kind: &str, url: Value| {
        json!({
            "id": id, "unread": true, "reason": "mention", "updated_at": "2026-12-20T00:00:00Z",
            "repository": { "full_name": "o/r", "private": true },
            "subject": { "title": "Seven", "type": kind, "url": url, "latest_comment_url": url },
        })
    };
    let pull = json!("https://api.github.com/repos/o/r/pulls/7");
    let notes = [
        note("70", "PullRequest", pull),
        note("71", "Discussion", Value::Null),
    ];
    Json(json!(notes)).into_response()
}

/// DWEB-83
#[tokio::test]
async fn several_notifications_are_marked_until_one_is_refused() {
    let (server, github) = site_with(wide()).await;
    let several = "/api/notifications/several";
    sign_in(&server).await;
    let act = |action: &str, ids: Vec<u64>| {
        write(&server, several, json!({ "action": action, "ids": ids }))
    };
    act("done", vec![1]).await.assert_status_forbidden();
    sign_in_wide(&server).await;
    act("read", vec![1, 2])
        .await
        .assert_json(&json!({ "done": [1, 2] }));
    // Those asked for with it are answered, and no more are asked for.
    let some = (1..10).chain([99]).chain(11..=20).collect();
    let marked = act("done", some).await;
    marked.assert_json(&json!({ "done": (1..10).collect::<Vec<u64>>() }));
    let none = act("done", vec![99]).await;
    assert!(none.text().contains("Not that one"));
    act("done", (1..=51).collect())
        .await
        .assert_status_bad_request();
    let asked = asked(&github, "notified");
    assert_eq!(asked.len(), 13);
    assert_eq!(
        [&asked[0], &asked[2]],
        [
            &json!(["PATCH", "/notifications/threads/1", {}]),
            &json!(["DELETE", "/notifications/threads/1", null])
        ]
    );
}

/// A site that offers the OAuth sign in too.
fn wide() -> Config {
    Config {
        oauth_client_id: "Ov1.wide".into(),
        oauth_client_secret: "wsecret".into(),
        ..config(ORIGIN)
    }
}

async fn sign_in_wide(server: &TestServer) {
    let response = server.get("/login?with=oauth").await;
    let url = reqwest::Url::parse(&location(&response)).unwrap();
    let sent: HashMap<String, String> = url.query_pairs().into_owned().collect();
    callback(server, "good", &sent["state"]).await;
}

/// DWEB-83
#[tokio::test]
async fn notifications_are_read_and_done_with_by_an_oauth_sign_in() {
    let (server, github) = site_with(wide()).await;
    server
        .get("/api/notifications")
        .await
        .assert_status_unauthorized();
    // GitHub gives none to the GitHub App, which is said without asking it.
    sign_in(&server).await;
    let refused = server.get("/api/notifications").await;
    refused.assert_status_forbidden();
    assert_eq!(refused.json::<Value>()["kind"], "needs_oauth");
    for path in ["/api/notifications", "/api/notifications/70"] {
        let sent = json!({ "until": "2026-12-20T00:00:00.000Z", "action": "done" });
        write(&server, path, sent).await.assert_status_forbidden();
    }
    assert!(asked(&github, "notified").is_empty());

    sign_in_wide(&server).await;
    let listed: Value = server.get("/api/notifications").await.json();
    assert_eq!(
        listed,
        json!({ "more": false, "rows": [
            { "id": "70", "unread": true, "reason": "mention", "updatedAt": "2026-12-20T00:00:00Z", "title": "Seven",
              "kind": "PullRequest", "repo": "o/r", "number": 7, "path": "/pr/o/r/7", "url": null,
              "state": "OPEN", "isDraft": false, "author": { "login": "ann" } },
            { "id": "71", "unread": true, "reason": "mention", "updatedAt": "2026-12-20T00:00:00Z", "title": "Seven",
              "kind": "Discussion", "repo": "o/r", "number": null, "path": null,
              "url": format!("{}/o/r/discussions", github.lock().unwrap().url) },
        ] })
    );
    // To count them, how each stands is not asked for.
    let before = asked(&github, "graphql").len();
    let all = server.get("/api/notifications?all=true&participating=true&page=2&brief=true");
    assert_eq!(all.await.json::<Value>()["rows"][0]["state"], Value::Null);
    assert_eq!(asked(&github, "graphql").len(), before);

    for (path, sent) in [
        ("/api/notifications/70", json!({ "action": "read" })),
        ("/api/notifications/70", json!({ "action": "done" })),
        (
            "/api/notifications",
            json!({ "until": "2026-12-20T00:00:00.000Z" }),
        ),
        (
            "/api/notifications",
            json!({ "until": "2026-12-20T00:00:00.000Z", "repo": "o/r" }),
        ),
    ] {
        write(&server, path, sent).await.assert_status_ok();
    }
    // Those of one repository.
    let of = server.get("/api/notifications?repo=o/r&brief=true").await;
    of.assert_status_ok();
    for odd in ["o", "o/r/s", "o/..", "o%3F/r"] {
        let odd = server.get(&format!("/api/notifications?repo={odd}")).await;
        odd.assert_status_not_found();
    }
    let odd = json!({ "until": "2026-12-20T00:00:00.000Z", "repo": "../r" });
    let odd = write(&server, "/api/notifications", odd).await;
    odd.assert_status_not_found();
    let wrong = json!({ "until": "yesterday, about noon" });
    let wrong = write(&server, "/api/notifications", wrong).await;
    wrong.assert_status_bad_request();
    let other = server
        .post("/api/notifications/70")
        .add_header("origin", "https://evil.example");
    let other = other.json(&json!({ "action": "done" })).await;
    other.assert_status_forbidden();
    let read = json!({ "last_read_at": "2026-12-20T00:00:00.000Z", "read": true });
    assert_eq!(
        asked(&github, "notified"),
        [
            json!([
                "GET",
                "/notifications?all=false&participating=false&per_page=50&page=1",
                null
            ]),
            json!([
                "GET",
                "/notifications?all=true&is_done=false&participating=true&per_page=50&page=2",
                null
            ]),
            json!(["PATCH", "/notifications/threads/70", {}]),
            json!(["DELETE", "/notifications/threads/70", null]),
            json!(["PUT", "/notifications", read]),
            json!(["PUT", "/repos/o/r/notifications", read]),
            json!([
                "GET",
                "/repos/o/r/notifications?all=false&participating=false&per_page=50&page=1",
                null
            ]),
        ]
    );
}

/// DWEB-50
#[tokio::test]
async fn assets_are_tagged_and_compressed_and_the_session_key_can_change() {
    let (server, _) = site(ORIGIN).await;
    for path in ["/app.js", "/app.css", "/sw.js"] {
        let first = server.get(path).await;
        first.assert_status_ok();
        let tag = first.header("etag").to_str().unwrap().to_owned();
        assert!(tag.starts_with('"') && tag.len() == 18, "{tag}");
        assert_eq!(first.header("cache-control"), "no-cache");
        // Held already, it is not sent again; another tag, or a list holding it, is told apart.
        for held in [tag.clone(), format!("W/{tag}"), format!("\"x\", {tag}")] {
            let again = server.get(path).add_header("if-none-match", held).await;
            again.assert_status(StatusCode::NOT_MODIFIED);
            assert_eq!(again.header("etag"), tag.as_str());
            assert!(again.as_bytes().is_empty());
        }
        let other = server.get(path).add_header("if-none-match", "\"x\"").await;
        other.assert_status_ok();
        let packed = server.get(path).add_header("accept-encoding", "gzip").await;
        assert_eq!(packed.header("content-encoding"), "gzip", "{path}");
        assert!(packed.as_bytes().len() < first.as_bytes().len() / 2);
    }
    // The document names them by its version, by which they are held for good (DWEB-41).
    let page = server.get("/search").await;
    let version = page.header("x-detente-version");
    let version = version.to_str().unwrap();
    assert!(page.maybe_header("etag").is_some());
    let page = page.text();
    assert!(!page.contains("{{"));
    for path in ["/app.js", "/app.css"] {
        let named = format!("{path}?v={version}");
        assert!(page.contains(&format!("\"{named}\"")), "{named}");
        let held = server.get(&named).await;
        let forever = "public, max-age=31536000, immutable";
        assert_eq!(held.header("cache-control"), forever);
        assert_eq!(held.header("x-detente-version"), version);
        // The files of another version are not here any more, so nothing is held as those.
        let other = server.get(&format!("{path}?v=0123456789abcdef")).await;
        assert_eq!(other.header("cache-control"), "no-cache");
    }
    // What the page asks for says so too.
    let who = server.get("/api/who").await;
    assert_eq!(who.header("x-detente-version"), version);

    // A picture is sent as it is.
    let icon = server
        .get("/icon-512.png")
        .add_header("accept-encoding", "gzip")
        .await;
    assert!(icon.maybe_header("content-encoding").is_none());

    // A cookie sealed with the old key opens where it is listed after the new one, which
    // seals from then on; where it is not listed, it does not.
    let keyed = |key: String| Config {
        session_key: key,
        ..config("https://detente.example")
    };
    let (old, new) = ("o".repeat(32), "n".repeat(32));
    let (before, _) = site_with(keyed(old.clone())).await;
    let sent = login(&before, "/").await;
    let back = callback(&before, "good", &sent["state"]).await;
    let cookies: Vec<_> = back.iter_headers_by_name("set-cookie").collect();
    let mut cookies = cookies.iter().map(|c| c.to_str().unwrap());
    let session = cookies.find(|c| c.starts_with("__Host-detente=")).unwrap();
    let session = session.split(';').next().unwrap().to_owned();
    let (both, _) = site_with(keyed(format!("{new}, {old}"))).await;
    let who = both
        .get("/api/who")
        .add_header("cookie", session.clone())
        .await;
    assert_eq!(who.json::<Value>()["login"], "Ann");
    let (only_new, _) = site_with(keyed(new.clone())).await;
    let refused = only_new.get("/api/who").add_header("cookie", session).await;
    refused.assert_status_unauthorized();
    assert!(service::init(keyed(format!("{new},short"))).is_err());
}

/// DWEB-51
#[tokio::test]
async fn errors_in_the_page_are_reported_a_few_at_a_time() {
    let (server, _) = site(ORIGIN).await;
    let report =
        json!({ "message": "x is undefined\nsecond line", "page": "pr", "at": "app.js:1:2" });
    let sent = |origin: &'static str| {
        let post = server.post("/api/report").add_header("origin", origin);
        post.json(&report)
    };
    sent("https://evil.example").await.assert_status_forbidden();
    for _ in 0..30 {
        sent(ORIGIN).await.assert_status(StatusCode::NO_CONTENT);
    }
    sent(ORIGIN)
        .await
        .assert_status(StatusCode::TOO_MANY_REQUESTS);
    let bare = server.post("/api/report").add_header("origin", ORIGIN);
    bare.json(&json!({ "page": "pr" }))
        .await
        .assert_status_unprocessable_entity();
}

/// DWEB-4, DWEB-51
#[tokio::test]
async fn one_address_takes_so_many_steps_of_a_sign_in_and_sends_so_many_reports() {
    let (server, github) = site(ORIGIN).await;
    let from = |path: &str, address: &'static str| {
        // What a client says of its address is not believed.
        let get = server.get(path).add_header("x-forwarded-for", "9.9.9.9");
        get.add_header("fly-client-ip", address)
    };
    for _ in 0..30 {
        let sent = from("/login", "1.2.3.4").await;
        sent.assert_status(StatusCode::SEE_OTHER);
    }
    let sent = login(&server, "/pr/o/r/7").await;
    let back = format!("/callback?code=good&state={}", sent["state"]);
    for path in ["/login?with=app&next=/pr/o/r/7", &back] {
        let refused = from(path, "1.2.3.4").await;
        refused.assert_status(StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(refused.header("retry-after"), "60");
        refused.assert_text_contains("Too many sign ins from where you are.");
        refused.assert_text_contains("/login?with=app&amp;next=%2Fpr%2Fo%2Fr%2F7");
    }
    assert!(asked(&github, "token").is_empty());
    // The same page goes on once it may.
    let done = from(&back, "1.2.3.5").await;
    assert_eq!(location(&done), "/pr/o/r/7");

    let report = |address: &'static str| {
        let post = server.post("/api/report").add_header("origin", ORIGIN);
        let post = post.add_header("fly-client-ip", address);
        post.json(&json!({ "message": "x is undefined" }))
    };
    for _ in 0..9 {
        let sent = report("1.2.3.4").await;
        sent.assert_status(StatusCode::NO_CONTENT);
    }
    let refused = report("1.2.3.4").await;
    refused.assert_status(StatusCode::TOO_MANY_REQUESTS);
    let other = report("1.2.3.5").await;
    other.assert_status(StatusCode::NO_CONTENT);
}

/// DWEB-52
#[tokio::test]
async fn the_repositories_reached_are_listed_and_installing_is_asked_about_once() {
    let (server, github) = site(ORIGIN).await;
    server.get("/api/repos").await.assert_status_unauthorized();
    github.lock().unwrap().installations = 3;
    sign_in(&server).await;
    // All those of each installation but the one refused, the ones pushed to last first.
    let listed: Value = server.get("/api/repos").await.json();
    let names: Vec<&str> = (listed.as_array().unwrap().iter())
        .map(|repo| repo["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["o/new", "o/secret", "p/mid", "o/old"]);
    assert_eq!(listed[1]["private"], true);
    assert_eq!(listed[1]["pushedAt"], "2026-12-20T00:00:00Z");
    assert_eq!(asked(&github, "repositories").len(), 4);
    github.lock().unwrap().refuse = Some(StatusCode::FORBIDDEN);
    let refused = server.get("/api/repos").await;
    refused.assert_status(StatusCode::BAD_GATEWAY);
    refused.assert_text_contains("SAML enforcement");
    github.lock().unwrap().refuse = None;

    // Once the page has seen the app installed, it is not asked about again.
    let before = asked(&github, "installations").len();
    let me: Value = server.get("/api/me?installed=true").await.json();
    assert_eq!(me["installed"], true);
    assert_eq!(asked(&github, "installations").len(), before);
    let me: Value = server.get("/api/me").await.json();
    assert_eq!(me["installed"], true);
    assert_eq!(asked(&github, "installations").len(), before + 1);

    // With wider access they are the user's own.
    let wide = Config {
        oauth_client_id: "Ov1.wide".into(),
        oauth_client_secret: "wsecret".into(),
        ..config(ORIGIN)
    };
    let (server, github) = site_with(wide).await;
    let response = server.get("/login?with=oauth").await;
    let url = reqwest::Url::parse(&location(&response)).unwrap();
    let sent: HashMap<String, String> = url.query_pairs().into_owned().collect();
    callback(&server, "good", &sent["state"]).await;
    let listed: Value = server.get("/api/repos").await.json();
    assert_eq!(
        listed,
        json!([{
            "name": "ann/own", "private": false, "pushedAt": "2026-12-01T00:00:00Z", "description": null,
        }])
    );
    assert_eq!(
        asked(&github, "repositories"),
        ["/user/repos?sort=pushed&per_page=30"]
    );
}

/// DWEB-54
#[tokio::test]
async fn a_comment_is_previewed_as_github_draws_it() {
    let (server, github) = site(ORIGIN).await;
    sign_in(&server).await;
    let shown = write(
        &server,
        "/api/preview",
        json!({ "body": "see #7", "repo": "o/r" }),
    )
    .await;
    shown.assert_json(&json!({ "bodyHTML": "<p>see #7</p>" }));
    assert_eq!(
        asked(&github, "markdown"),
        [json!({ "text": "see #7", "mode": "gfm", "context": "o/r" })]
    );
    for refused in [
        json!({ "body": " ", "repo": "o/r" }),
        json!({ "body": "x", "repo": "o" }),
        json!({ "body": "x", "repo": "o/../x" }),
    ] {
        write(&server, "/api/preview", refused)
            .await
            .assert_status_bad_request();
    }
    assert_eq!(asked(&github, "markdown").len(), 1);
    // Only the site's own pages may ask.
    let other = server
        .post("/api/preview")
        .add_header("origin", "https://evil.example");
    let other = other.json(&json!({ "body": "x", "repo": "o/r" })).await;
    other.assert_status_forbidden();
}
