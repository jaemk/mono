//! Stacked pull requests: each into the branch of the one below it, merged from the bottom up
//! (DWEB-69, DWEB-70, DWEB-71).

use reqwest::Method;

use super::branch::still_into;
use super::*;

/// How many pull requests are looked for below one and above it, a request to GitHub each, and
/// how many of a stack are compared with the one below.
const WALKED: usize = 10;
const COMPARED: usize = 30;
/// How many can be linked at once.
const LINKED: usize = 50;
/// More than this many into one branch is a branch that work is gathered in, not a stack.
const BRANCHES: usize = 5;

pub fn routes() -> Router<State> {
    Router::new()
        .route(
            "/api/pull/{owner}/{repo}/{number}/stack",
            get(stack).post(act),
        )
        .route(
            "/api/pull/{owner}/{repo}/{number}/merged/{uuid}",
            get(merged),
        )
}

/// What a stack shows of a pull request in it.
fn layer_of(pull: &Value) -> Value {
    let entry = &pull["stackEntry"];
    json!({
        "number": pull["number"], "title": pull["title"], "state": pull["state"],
        "isDraft": pull["isDraft"], "base": pull["baseRefName"], "branch": pull["headRefName"],
        "checks": pull["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["state"],
        "commits": pull["commits"]["totalCount"],
        "reviewDecision": pull["reviewDecision"], "mergeable": pull["mergeable"],
        "mergeStateStatus": pull["mergeStateStatus"], "queued": pull["isInMergeQueue"] == true,
        "stack": entry["stack"]["number"], "position": entry["position"],
        "size": entry["stack"]["size"],
    })
}

/// What the repository has of the open pull requests from `branch` (`github::BELOW`) or into it
/// (`github::ABOVE`).
async fn beside(
    state: &State,
    token: &str,
    named: &Named,
    query: &str,
    branch: &Value,
) -> Result<Value, github::Error> {
    let mut of = json!({ "owner": named.owner, "name": named.repo, "branch": branch });
    if query == github::BELOW {
        let name = branch.as_str().unwrap_or_default();
        of["at"] = format!("refs/heads/{name}").into();
    }
    let query = format!("{query}{}", github::LAYER);
    let mut read = github::graphql(state, token, &query, of).await?;
    Ok(read["repository"].take())
}

/// Those of `read` that are of the repository: a fork's can not be in a stack.
fn ours(read: &Value) -> impl Iterator<Item = &Value> {
    let nodes = read["nodes"].as_array().into_iter().flatten();
    nodes.filter(|pull| pull["isCrossRepository"] == false)
}

/// The open ones that [`beside`] `read`, but for those already in `layers`.
fn others(read: &Value, layers: &[Value]) -> Vec<Value> {
    let new = |pull: &&Value| !layers.iter().any(|l| l["number"] == pull["number"]);
    let all = ours(&read["pullRequests"]).filter(new);
    all.map(layer_of).collect()
}

/// The pull request that merged the branch `read` is about, when what is merged into that now goes no
/// further: only one is from it, none of them open, and nothing was pushed to it since. One that is
/// merged again and again is not such a branch.
fn landed(read: &Value) -> Value {
    let mut merged = ours(&read["landed"]);
    let at = &read["ref"]["target"]["oid"];
    match (merged.next(), merged.next()) {
        (Some(one), None) if at.is_string() && one["headRefOid"] == *at => {
            json!({ "number": one["number"], "base": one["baseRefName"] })
        }
        _ => Value::Null,
    }
}

/// Says of each open layer, from the bottom, how many commits of what it is on it lacks
/// (`behind`): a stack is merged only when none lacks any. Null where GitHub does not say.
async fn compare(state: &State, token: &str, named: &Named, base: &Value, layers: &mut [Value]) {
    let mut open: Vec<&mut Value> = (layers.iter_mut())
        .filter(|layer| layer["state"] == "OPEN")
        .take(COMPARED)
        .collect();
    let mut variables = json!({ "owner": named.owner, "name": named.repo });
    let mut on = base.clone();
    for (n, layer) in open.iter().enumerate() {
        let below = on.as_str().unwrap_or_default();
        variables[format!("b{n}")] = format!("refs/heads/{below}").into();
        variables[format!("h{n}")] = layer["branch"].clone();
        on = layer["branch"].clone();
    }
    if open.is_empty() {
        return;
    }
    let query = github::behind(open.len());
    // The stack is shown without it.
    let found = github::graphql(state, token, &query, variables).await;
    let found = found.unwrap_or_default();
    for (n, layer) in open.iter_mut().enumerate() {
        layer["behind"] = found["repository"][format!("c{n}")]["compare"]["behindBy"].clone();
    }
}

/// What can be made of `layers`: a stack of them all, or those on top of a stack added to it.
fn offered(layers: &[Value]) -> Value {
    let free = |layer: &&Value| layer["stack"].is_null();
    let numbers = |of: &[Value]| -> Vec<Value> { of.iter().map(|l| l["number"].clone()).collect() };
    let top = layers.iter().take_while(|layer| !free(layer)).count();
    let (stacked, rest) = layers.split_at(top);
    let fits = |layer: &Value| free(&layer) && layer["state"] == "OPEN";
    if rest.is_empty() || !rest.iter().all(fits) {
        return Value::Null;
    }
    match stacked.last() {
        None if rest.len() < 2 => Value::Null,
        None => json!({ "action": "link", "pulls": numbers(rest) }),
        // Only on its top, and not once all of it is merged.
        Some(last) if last["position"] == last["size"] && last["state"] == "OPEN" => {
            json!({ "action": "add", "stack": last["stack"], "pulls": numbers(rest) })
        }
        Some(_) => Value::Null,
    }
}

/// `layers`, one pull request, with the open ones its branch is chained to below it, or the merged
/// one it is into the branch of ([`landed`]).
async fn with_below(
    state: &State,
    token: &str,
    named: &Named,
    main: &Value,
    mut layers: Vec<Value>,
) -> Result<(Vec<Value>, Value), github::Error> {
    for _ in 0..WALKED {
        if layers[0]["base"] == *main {
            break;
        }
        let read = beside(state, token, named, github::BELOW, &layers[0]["base"]).await?;
        let mut below = others(&read, &layers);
        if below.is_empty() {
            let of = match layers.len() {
                1 => landed(&read),
                _ => Value::Null,
            };
            return Ok((layers, of));
        }
        layers.insert(0, below.swap_remove(0));
    }
    Ok((layers, Value::Null))
}

/// `layers` with the open ones chained on its top, and those there when they are several. The top
/// may be merged or closed: its branch can still have others opened into it.
async fn with_above(
    state: &State,
    token: &str,
    named: &Named,
    main: &Value,
    mut layers: Vec<Value>,
) -> Result<(Vec<Value>, Vec<Value>), github::Error> {
    for _ in 0..WALKED {
        let top = &layers[layers.len() - 1];
        // What is made into the default branch is not on top of what merges it elsewhere.
        if top["branch"] == *main {
            break;
        }
        let read = beside(state, token, named, github::ABOVE, &top["branch"]).await?;
        let mut above = others(&read, &layers);
        if above.len() != 1 {
            return Ok((layers, above));
        }
        layers.append(&mut above);
    }
    Ok((layers, Vec::new()))
}

/// The stack a pull request is in, or the open ones its branches chain it to: `layers` from the
/// bottom up, the stack's `number` when they are one, the `base` it is merged into, what is
/// `offered`, the `branches` when several are on its top, and the pull request that merged the branch
/// it is into (`landed`). Null when there is nothing of that.
async fn read_stack(state: &State, token: &str, named: &Named) -> Result<Value, github::Error> {
    let query = format!("{}{}", github::STACK, github::LAYER);
    let read = github::graphql(state, token, &query, named.variables()).await?;
    let (main, pull) = (
        &read["repository"]["defaultBranchRef"]["name"],
        &read["repository"]["pullRequest"],
    );
    if pull.is_null() {
        return Err(github::Error::NotFound);
    }
    let stack = &pull["stackEntry"]["stack"];
    let entries = stack["entries"]["nodes"].as_array();
    let layers: Vec<Value> = (entries.into_iter().flatten())
        .map(|entry| layer_of(&entry["pullRequest"]))
        .filter(|layer| layer["number"].is_number())
        .collect();
    let is_stack = !layers.is_empty();
    let mut into = Value::Null;
    let (mut layers, mut branches) = if is_stack {
        with_above(state, token, named, main, layers).await?
    } else if pull["isCrossRepository"] == true {
        return Ok(Value::Null);
    } else if pull["state"] != "OPEN" {
        // Those left on its branch, which there are none of once that is gone.
        if pull["headRef"].is_null() {
            return Ok(Value::Null);
        }
        with_above(state, token, named, main, vec![layer_of(pull)]).await?
    } else {
        let alone = vec![layer_of(pull)];
        let ((mut below, merged), (above, branches)) = tokio::try_join!(
            with_below(state, token, named, main, alone.clone()),
            with_above(state, token, named, main, alone),
        )?;
        into = merged;
        let is_below = |layer: &Value| below.iter().any(|b| b["number"] == layer["number"]);
        if above[1..].iter().chain(&branches).any(is_below) {
            // The branches go in a circle: what is below is not above too.
            with_above(state, token, named, main, below).await?
        } else {
            below.extend(above.into_iter().skip(1));
            (below, branches)
        }
    };
    branches.truncate(if branches.len() > BRANCHES {
        0
    } else {
        BRANCHES
    });
    if layers.len() < 2 && branches.is_empty() && !is_stack && into.is_null() {
        return Ok(Value::Null);
    }
    let base = match is_stack {
        true => stack["baseRefName"].clone(),
        false => layers[0]["base"].clone(),
    };
    if is_stack {
        compare(state, token, named, &base, &mut layers).await;
    }
    Ok(json!({
        "number": stack["number"], "base": base, "offered": offered(&layers),
        "layers": layers, "branches": branches, "landed": into,
    }))
}

async fn stack(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let read = read_stack(&state, &session.token, &named).await;
    answer(&state, jar, read)
}

/// What can be done to a stack, or to pull requests that could be one.
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum StackAct {
    /// Makes a stack of `pulls`, from the bottom up.
    Link { pulls: Vec<u32> },
    /// Puts `pulls` on the top of a stack.
    Add { stack: u64, pulls: Vec<u32> },
    /// Takes a stack apart, but for what of it is merged.
    Unstack { stack: u64 },
    /// Merges the pull request with those open below it.
    Merge {
        method: String,
        commit: String,
        /// The branch the page showed it to be opened into.
        into: Option<String>,
        title: Option<String>,
        message: Option<String>,
        /// Past the rules an admin may pass.
        #[serde(default)]
        bypass: bool,
    },
}

/// How a merge stands: `pending` with the `uuid` to ask by, `merged`, `enqueued`, or `failed`,
/// and what GitHub says of it.
fn standing(answer: &Value) -> Value {
    let of = &answer["details"];
    json!({ "status": answer["status"], "uuid": of["uuid"], "message": of["message"] })
}

async fn act(
    AxumState(state): AxumState<State>,
    Path(named): Path<Named>,
    Writer(SignedIn { session, jar }): Writer,
    Json(act): Json<StackAct>,
) -> Response {
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let repo = named.repo_path();
    let stacks = format!("{repo}/stacks");
    let merges = matches!(act, StackAct::Merge { .. });
    let few = |pulls: &[u32], least: usize| (least..=LINKED).contains(&pulls.len());
    let (method, path, sent) = match act {
        StackAct::Link { pulls } => {
            if !few(&pulls, 2) {
                return bad(jar, "A stack is of two pull requests or more.");
            }
            (
                Method::POST,
                stacks,
                Some(json!({ "pull_requests": pulls })),
            )
        }
        StackAct::Add { stack, pulls } => {
            if !few(&pulls, 1) {
                return bad(jar, "No pull request to add.");
            }
            let sent = json!({ "pull_requests": pulls });
            (Method::POST, format!("{stacks}/{stack}/add"), Some(sent))
        }
        StackAct::Unstack { stack } => (Method::POST, format!("{stacks}/{stack}/unstack"), None),
        StackAct::Merge {
            method,
            commit,
            into,
            title,
            message,
            bypass,
        } => {
            let mut sent = match merging(&method, &commit, title, message) {
                Ok(sent) => sent,
                Err(said) => return bad(jar, said),
            };
            let still = still_into(&state, &session.token, &named, into.as_deref()).await;
            if let Err(error) = still {
                return refused(&state, jar, error);
            }
            // The queue is used where the branch has one.
            sent["merge_action"] = "default".into();
            sent["bypass_rules"] = bypass.into();
            let path = format!("{repo}/pulls/{}/merge-async", named.number);
            (Method::PUT, path, Some(sent))
        }
    };
    let done = github::stacked(&state, &session.token, method, &path, sent).await;
    let done = done.map(|done| match merges {
        true => standing(&done),
        false => json!({ "done": true }),
    });
    answer(&state, jar, done)
}

/// How a merge that was asked for stands.
async fn merged(
    AxumState(state): AxumState<State>,
    Path((owner, repo, number, uuid)): Path<(String, String, u32, String)>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = Named {
        owner,
        repo,
        number,
    };
    let plain = |c: char| c.is_ascii_hexdigit() || c == '-';
    if !named.ok() || uuid.is_empty() || uuid.len() > 64 || !uuid.chars().all(plain) {
        return refused(&state, jar, github::Error::NotFound);
    }
    let path = format!("{}/pulls/{number}/merge-async/{uuid}", named.repo_path());
    let read = github::stacked(&state, &session.token, Method::GET, &path, None).await;
    answer(&state, jar, read.map(|read| standing(&read)))
}
