//! Runs of GitHub Actions workflows: how each stands, its jobs, and what it waits for a person to
//! approve (DWEB-64).

use super::*;
use crate::workflow::{self, Startable};

/// How many runs are listed, and how many hundreds of a run's jobs are read.
const LISTED: usize = 50;
const JOB_PAGES: u32 = 5;

pub fn routes() -> Router<State> {
    Router::new()
        .route("/run/{owner}/{repo}/{id}", get(index))
        .route("/runs/{owner}/{repo}", get(index))
        .route("/{owner}/{repo}/actions", get(github_runs_path))
        .route("/run/{owner}/{repo}", get(github_runs_path))
        .route("/{owner}/{repo}/actions/runs/{id}", get(github_run_path))
        .route(
            "/{owner}/{repo}/actions/runs/{id}/{*rest}",
            get(github_run_path),
        )
        .route("/api/repo/{owner}/{repo}/runs", get(runs))
        .route("/api/repo/{owner}/{repo}/workflows", get(workflows))
        .route(
            "/api/repo/{owner}/{repo}/startable",
            get(startable).post(start),
        )
        .route("/api/repo/{owner}/{repo}/run/{id}", get(run))
        .route("/api/repo/{owner}/{repo}/run/{id}/act", post(act))
        .route("/api/repo/{owner}/{repo}/job/{id}/log", get(job_log))
        .route("/api/repo/{owner}/{repo}/check/{id}", get(check))
}

/// A run or a job named in a path.
#[derive(Deserialize)]
struct Numbered {
    owner: String,
    repo: String,
    id: u64,
}

impl Numbered {
    fn named(&self) -> Named {
        let (owner, repo) = (self.owner.clone(), self.repo.clone());
        Repo { owner, repo }.named()
    }
}

/// A repository's runs on GitHub, as when only the host of their link is changed.
async fn github_runs_path(Path(repo): Path<Repo>) -> Response {
    match repo.named().ok() {
        true => Redirect::to(&format!("/runs/{}/{}", repo.owner, repo.repo)).into_response(),
        false => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn github_run_path(Path(at): Path<Numbered>) -> Response {
    match at.named().ok() {
        true => Redirect::to(&format!("/run/{}/{}/{}", at.owner, at.repo, at.id)).into_response(),
        false => StatusCode::NOT_FOUND.into_response(),
    }
}

/// How a run, job, or step ended, else what it is doing, as GraphQL writes it.
fn state_of(node: &Value) -> String {
    let ended = node["conclusion"].as_str().filter(|c| !c.is_empty());
    let ended = ended.filter(|_| node["status"] == "completed");
    let state = ended.or(node["status"].as_str()).unwrap_or_default();
    state.to_ascii_uppercase()
}

fn run_of(node: &Value) -> Value {
    let actor = match node["triggering_actor"]["login"].is_string() {
        true => &node["triggering_actor"],
        false => &node["actor"],
    };
    let pulls = node["pull_requests"].as_array().into_iter().flatten();
    json!({
        "id": node["id"], "workflow": node["name"], "number": node["run_number"],
        "title": node["display_title"], "attempt": node["run_attempt"], "event": node["event"],
        "state": state_of(node), "branch": node["head_branch"], "head": node["head_sha"],
        "actor": { "login": actor["login"], "avatarUrl": actor["avatar_url"] },
        "startedAt": node["run_started_at"].as_str().or(node["created_at"].as_str()),
        "updatedAt": node["updated_at"], "url": node["html_url"],
        "pulls": pulls.map(|p| p["number"].clone()).collect::<Vec<_>>(),
    })
}

fn job_of(node: &Value) -> Value {
    let steps = node["steps"].as_array().into_iter().flatten();
    json!({
        "id": node["id"], "name": node["name"], "state": state_of(node),
        "startedAt": node["started_at"], "completedAt": node["completed_at"],
        "url": node["html_url"],
        "steps": steps.map(|s| json!({
            "name": s["name"], "state": state_of(s),
            "startedAt": s["started_at"], "completedAt": s["completed_at"],
        })).collect::<Vec<_>>(),
    })
}

/// An environment a run waits to deploy to, and who may let it.
fn gate_of(node: &Value) -> Value {
    let reviewers = node["reviewers"].as_array().into_iter().flatten();
    let name = |r: &Value| {
        let r = &r["reviewer"];
        (r["login"].as_str().or(r["name"].as_str())).map(str::to_owned)
    };
    json!({
        "environment": node["environment"]["id"], "name": node["environment"]["name"],
        "canApprove": node["current_user_can_approve"] == true, "wait": node["wait_timer"],
        "reviewers": reviewers.filter_map(name).collect::<Vec<_>>(),
    })
}

/// Which runs are listed: those in a state, of a workflow, of a branch, or of a commit, then only
/// the ones that wait for a person.
#[derive(Deserialize)]
struct Which {
    state: Option<String>,
    head: Option<String>,
    /// Its id, or the name of its file.
    workflow: Option<String>,
    branch: Option<String>,
    #[serde(default = "first")]
    page: u32,
}

fn first() -> u32 {
    1
}

async fn runs(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Query(which): Query<Which>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = repo.named();
    // GitHub takes one status, or how it ended, at a time.
    let statuses: &[&str] = match which.state.as_deref() {
        None => &[""],
        Some("waiting") => &["&status=waiting", "&status=action_required"],
        Some("going") => &[
            "&status=in_progress",
            "&status=queued",
            "&status=pending",
            "&status=requested",
        ],
        Some("failed") => &[
            "&status=failure",
            "&status=timed_out",
            "&status=startup_failure",
        ],
        Some(_) => return bad(jar, "Not a state of runs."),
    };
    let head = which.head.as_deref();
    // GitHub lists the first 1000 only.
    let paged = (1..=1000 / LISTED as u32).contains(&which.page);
    let branch = which.branch.as_deref().filter(|branch| !branch.is_empty());
    let branch = match branch.map(ref_path) {
        Some(None) => return refused(&state, jar, github::Error::NotFound),
        branch => branch.flatten(),
    };
    let workflow = match which.workflow.filter(|named| !named.is_empty()) {
        Some(named) => segment(&named).map(|named| format!("/workflows/{named}")),
        None => Some(String::new()),
    };
    let known = named.ok() && paged && head.is_none_or(commit_ok);
    let Some(workflow) = workflow.filter(|_| known) else {
        return refused(&state, jar, github::Error::NotFound);
    };
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let mut of = head.map_or(String::new(), |head| format!("&head_sha={head}"));
    if let Some(branch) = branch {
        of += &format!("&branch={branch}");
    }
    if which.page > 1 {
        of += &format!("&page={}", which.page);
    }
    let runs = format!("{}/actions{workflow}/runs", named.repo_path());
    let paths: Vec<String> = (statuses.iter())
        .map(|status| format!("{runs}?per_page={LISTED}{status}{of}"))
        .collect();
    let each = paths
        .iter()
        .map(|path| github::get(&state, &session.token, path));
    let mut found: Vec<Value> = Vec::new();
    let mut more = false;
    for read in github::together(each).await {
        match read {
            Ok(read) => {
                let listed = read["workflow_runs"]
                    .as_array()
                    .map_or(&[][..], Vec::as_slice);
                more |= listed.len() == LISTED;
                found.extend(listed.iter().map(run_of));
            }
            Err(e) => return refused(&state, jar, e),
        }
    }
    if head.is_some() {
        found.retain(|run| run["state"] == "WAITING" || run["state"] == "ACTION_REQUIRED");
    }
    let newest = |run: &Value| run["startedAt"].as_str().unwrap_or_default().to_owned();
    found.sort_by_key(|run| std::cmp::Reverse((newest(run), run["id"].as_u64())));
    found.dedup_by(|a, b| a["id"] == b["id"]);
    answer(&state, jar, Ok(json!({ "runs": found, "more": more })))
}

/// The repository's workflows that run, to list the runs of one.
async fn workflows(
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
    let path = format!("{}/actions/workflows", named.repo_path());
    let rows = |page: Value| -> Vec<Value> {
        let all = page["workflows"].as_array().into_iter().flatten();
        (all.filter(|w| w["state"] == "active"))
            .map(|w| {
                let file = w["path"].as_str().and_then(|path| path.rsplit('/').next());
                json!({ "id": w["id"], "name": w["name"], "file": file })
            })
            .collect()
    };
    let read = github::get_all(&state, &session.token, &path, CHOICES, rows).await;
    let listed = read.map(|mut on| {
        on.sort_by_key(|w| w["name"].as_str().unwrap_or_default().to_lowercase());
        json!({ "workflows": on })
    });
    answer(&state, jar, listed)
}

/// The branch or tag that workflows are started at: the default branch when it does not say.
#[derive(Deserialize)]
struct At {
    r#ref: Option<String>,
}

/// The workflows that can be started by hand as they are at a ref, by name, for one who may
/// (DWEB-152). `environments` are named when an input asks for one.
async fn startable(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Query(at): Query<At>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = repo.named();
    let at = at.r#ref.filter(|at| !at.is_empty());
    if !named.ok() || at.as_deref().is_some_and(|at| ref_path(at).is_none()) {
        return refused(&state, jar, github::Error::NotFound);
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let token = &session.token;
    let at = at.as_deref().unwrap_or("HEAD");
    let variables = json!({
        "owner": named.owner, "name": named.repo, "at": format!("{at}:.github/workflows"),
    });
    let read = github::graphql(&state, token, github::WORKFLOW_FILES, variables).await;
    let read = match read {
        Ok(read) => read,
        Err(e) => return refused(&state, jar, e),
    };
    let r = &read["repository"];
    let writes = matches!(
        r["viewerPermission"].as_str(),
        Some("ADMIN" | "MAINTAIN" | "WRITE")
    );
    if !writes || r["isArchived"] == true {
        return answer(&state, jar, Ok(json!({ "workflows": [] })));
    }
    let files = r["object"]["entries"].as_array().into_iter().flatten();
    let mut found: Vec<Startable> = files
        .filter_map(|file| {
            let name = file["name"].as_str()?;
            let runs = name.ends_with(".yml") || name.ends_with(".yaml");
            let text = file["object"]["text"].as_str().filter(|_| runs)?;
            workflow::startable(name, text)
        })
        .collect();
    found.sort_by_key(|w| w.name.to_lowercase());
    let mut inputs = found.iter().flat_map(|w| &w.inputs);
    let environments = match inputs.any(|input| input.kind.as_deref() == Some("environment")) {
        true => {
            let path = format!("{}/environments?per_page=100", named.repo_path());
            // Without them the name is typed.
            let read = (github::get(&state, token, &path).await).unwrap_or_default();
            let all = read["environments"].as_array().into_iter().flatten();
            all.map(|e| e["name"].clone()).collect()
        }
        false => Vec::new(),
    };
    let found = json!({ "workflows": found, "environments": environments });
    answer(&state, jar, Ok(found))
}

/// A workflow to start, by its file, at a branch or tag.
#[derive(Deserialize)]
struct Start {
    file: String,
    r#ref: String,
    #[serde(default)]
    inputs: serde_json::Map<String, Value>,
}

/// Starts a workflow by hand (DWEB-152), and says which run it became.
async fn start(
    AxumState(state): AxumState<State>,
    Path(repo): Path<Repo>,
    Writer(SignedIn { session, jar }): Writer,
    Json(start): Json<Start>,
) -> Response {
    let named = repo.named();
    let file = segment(&start.file);
    let Some(file) = file.filter(|_| named.ok() && ref_path(&start.r#ref).is_some()) else {
        return refused(&state, jar, github::Error::NotFound);
    };
    let long = |value: &Value| {
        value
            .as_str()
            .is_none_or(|text| text.chars().count() > LONGEST)
    };
    if start.inputs.len() > 25 || start.inputs.values().any(long) {
        return bad(jar, "What was filled in is too long.");
    }
    let path = format!("{}/actions/workflows/{file}/dispatches", named.repo_path());
    let sent = json!({ "ref": start.r#ref, "inputs": start.inputs });
    let post = reqwest::Method::POST;
    let done = github::stacked(&state, &session.token, post, &path, Some(sent)).await;
    answer(
        &state,
        jar,
        done.map(|done| json!({ "run": done["workflow_run_id"] })),
    )
}

/// What a run left to download, from GitHub's page of it: it takes a sign in there.
fn artifact_of(node: &Value, run: &Value) -> Value {
    let page = run["url"].as_str().unwrap_or_default();
    json!({
        "name": node["name"], "size": node["size_in_bytes"], "expired": node["expired"] == true,
        "url": format!("{page}/artifacts/{}", node["id"]),
    })
}

/// A run with the jobs of its last attempt, what it waits for, what it left once it ended, and
/// whether the user may start and stop it.
async fn read_run(
    state: &State,
    token: &str,
    named: &Named,
    id: u64,
) -> Result<Value, github::Error> {
    let repo = named.repo_path();
    let path = format!("{repo}/actions/runs/{id}");
    // What more is asked depends on how it stands.
    let run = async {
        let run = run_of(&github::get(state, token, &path).await?);
        let gates = match run["state"] == "WAITING" {
            true => github::get(state, token, &format!("{path}/pending_deployments")).await?,
            false => Value::Null,
        };
        let gates: Vec<Value> = (gates.as_array().into_iter().flatten())
            .map(gate_of)
            .collect();
        let ended = !matches!(
            run["state"].as_str().unwrap_or_default(),
            "QUEUED" | "IN_PROGRESS" | "WAITING" | "REQUESTED" | "PENDING" | "ACTION_REQUIRED"
        );
        // The run says enough without them.
        let artifacts = match ended {
            true => github::get(state, token, &format!("{path}/artifacts?per_page=100"))
                .await
                .unwrap_or_default(),
            false => Value::Null,
        };
        let artifacts: Vec<Value> = (artifacts["artifacts"].as_array().into_iter().flatten())
            .map(|node| artifact_of(node, &run))
            .collect();
        Ok((run, gates, artifacts))
    };
    let listed = format!("{path}/jobs");
    let rows = |page: Value| {
        let jobs = page["jobs"].as_array().into_iter().flatten();
        jobs.map(job_of).collect()
    };
    let jobs = github::get_all(state, token, &listed, JOB_PAGES, rows);
    let writes = async {
        let about = github::get(state, token, &repo).await;
        Ok(about.is_ok_and(|about| about["permissions"]["push"] == true))
    };
    let ((run, gates, artifacts), jobs, writes) = tokio::try_join!(run, jobs, writes)?;
    Ok(json!({
        "run": run, "jobs": jobs, "gates": gates, "artifacts": artifacts, "canWrite": writes,
    }))
}

async fn run(
    AxumState(state): AxumState<State>,
    Path(at): Path<Numbered>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = at.named();
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let read = read_run(&state, &session.token, &named, at.id).await;
    answer(&state, jar, read)
}

/// The end of a job's log.
async fn job_log(
    AxumState(state): AxumState<State>,
    Path(Numbered { owner, repo, id }): Path<Numbered>,
    signed_in: SignedIn,
) -> Response {
    let number = 0;
    let path = JobPath {
        owner,
        repo,
        number,
        job: id,
    };
    log(AxumState(state), Path(path), signed_in).await
}

/// How many of what a check noted on lines are read.
const NOTES: usize = 50;

/// What a check says besides its log: its title and summary, and what it noted on lines, the
/// failures first (DWEB-84).
async fn check(
    AxumState(state): AxumState<State>,
    Path(at): Path<Numbered>,
    SignedIn { session, jar }: SignedIn,
) -> Response {
    let named = at.named();
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    if let Err(refusal) = counted(&state, &session.login, std::time::Instant::now()) {
        return refusal;
    }
    let token = &session.token;
    let path = format!("{}/check-runs/{}", named.repo_path(), at.id);
    let noted = format!("{path}/annotations?per_page={NOTES}");
    let (said, noted) = tokio::join!(
        github::get(&state, token, &path),
        github::get(&state, token, &noted)
    );
    let said = match said {
        Ok(said) => said["output"].clone(),
        Err(e) => return refused(&state, jar, e),
    };
    let summary = said["summary"].as_str().filter(|s| !s.trim().is_empty());
    let summary = match summary {
        Some(summary) => {
            let repo = format!("{}/{}", named.owner, named.repo);
            github::markdown(&state, token, summary, &repo).await.ok()
        }
        None => None,
    };
    let noted = noted.unwrap_or_default();
    let mut notes: Vec<Value> = (noted.as_array().into_iter().flatten())
        .filter_map(note_of)
        .collect();
    notes.sort_by_key(|note| note["level"] != "failure");
    let found = json!({ "title": said["title"], "summaryHTML": summary, "notes": notes });
    answer(&state, jar, Ok(found))
}

/// What a check noted on a line of a file, or of its own log: then without a `path`. Actions
/// notes how a job ended, which its state says.
fn note_of(node: &Value) -> Option<Value> {
    let message = node["message"].as_str().unwrap_or_default();
    if message.starts_with("Process completed with exit code") {
        return None;
    }
    let path = node["path"].as_str().filter(|path| *path != ".github");
    Some(json!({
        "path": path, "line": path.and(node["start_line"].as_u64()),
        "level": node["annotation_level"], "title": node["title"], "message": message,
    }))
}

/// What can be done to a run.
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum RunAct {
    Rerun,
    RerunFailed,
    /// Starts a job again, and those that need it.
    RerunJob {
        job: u64,
    },
    Cancel,
    /// Lets the run of a contributor new to the repository start.
    Approve,
    /// Lets it deploy to an environment, or refuses it, which fails the run.
    Deploy {
        environment: u64,
        approve: bool,
        #[serde(default)]
        comment: String,
    },
}

/// What is said when the app may not approve a deployment, which takes a permission that was
/// added after the others.
const NO_DEPLOYMENTS: &str = "The GitHub App may not approve deployments here: it needs the \
    Deployments permission (read and write), accepted where it is installed.";

async fn act(
    AxumState(state): AxumState<State>,
    Path(at): Path<Numbered>,
    Writer(SignedIn { session, jar }): Writer,
    Json(act): Json<RunAct>,
) -> Response {
    let (named, id) = (at.named(), at.id);
    if !named.ok() {
        return refused(&state, jar, github::Error::NotFound);
    }
    let actions = format!("{}/actions", named.repo_path());
    let run = format!("{actions}/runs/{id}");
    let deploys = matches!(act, RunAct::Deploy { .. });
    let (path, sent) = match act {
        RunAct::Rerun => (format!("{run}/rerun"), json!({})),
        RunAct::RerunFailed => (format!("{run}/rerun-failed-jobs"), json!({})),
        RunAct::RerunJob { job } => (format!("{actions}/jobs/{job}/rerun"), json!({})),
        RunAct::Cancel => (format!("{run}/cancel"), json!({})),
        RunAct::Approve => (format!("{run}/approve"), json!({})),
        RunAct::Deploy {
            environment,
            approve,
            comment,
        } => {
            if comment.chars().count() > LONGEST {
                return bad(jar, "The comment is too long.");
            }
            let sent = json!({
                "environment_ids": [environment], "comment": comment.trim(),
                "state": if approve { "approved" } else { "rejected" },
            });
            (format!("{run}/pending_deployments"), sent)
        }
    };
    let done = github::post(&state, &session.token, &path, sent).await;
    let done = done.map_err(|e| match e {
        github::Error::NotInstalled if deploys => github::Error::NoPermission(NO_DEPLOYMENTS),
        e => e,
    });
    answer(&state, jar, done.map(|_| json!({ "done": true })))
}
