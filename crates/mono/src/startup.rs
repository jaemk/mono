//! Starting when a database is away: its site says that it is back soon, and opens once the database
//! answers (DB-7).

use axum::{
    extract::Request,
    middleware::{from_fn, Next},
    response::IntoResponse,
    Router,
};
use common::{
    db::{DbPool, Unusable},
    trace,
};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
    time::Duration,
};
use tokio::{
    process::Command,
    sync::{oneshot, Mutex},
    time::{sleep, timeout, timeout_at, Instant},
};
use tower::ServiceExt;
use tracing::Instrument;

/// A healthy one takes milliseconds.
const LONGEST_ANSWER: Duration = Duration::from_secs(5);
/// A database can go away in the middle of a migration without a word.
const LONGEST_MIGRATION: Duration = Duration::from_secs(600);
/// A site is broken once this many tries in a row fail though its database answers.
const BROKEN_AFTER: u32 = 3;
/// How often the same trouble is logged again.
const REPEAT: Duration = Duration::from_secs(60);

/// The sites that wait for their databases.
#[derive(Clone, Default)]
pub struct Waiting(Arc<RwLock<BTreeSet<&'static str>>>);

impl Waiting {
    pub fn on(sites: &[Site]) -> Self {
        Self(Arc::new(RwLock::new(
            sites.iter().map(|site| site.name).collect(),
        )))
    }

    pub fn has(&self, site: &str) -> bool {
        self.0.read().unwrap().contains(site)
    }

    fn open(&self, site: &str) {
        self.0.write().unwrap().remove(site);
    }

    /// `site`'s `router`, in whose place `shut` answers while the site waits. What is logged
    /// meanwhile says that it is the site's.
    pub fn gate<S>(&self, site: &'static str, router: Router<S>, shut: Router) -> Router<S>
    where
        S: Clone + Send + Sync + 'static,
    {
        let waiting = self.clone();
        router.layer(from_fn(move |request: Request, next: Next| {
            let shut = waiting.has(site).then(|| shut.clone());
            async move {
                match shut {
                    Some(shut) => shut.oneshot(request).await.into_response(),
                    None => next.run(request).instrument(trace::site(site)).await,
                }
            }
        }))
    }
}

/// A site with a database, and what it takes to open it.
pub struct Site {
    pub name: &'static str,
    pub db: DbPool,
    needed: bool,
    start: Box<dyn FnOnce() + Send>,
}

impl Site {
    /// `start` begins the site's background work once its database is ready. The program doesn't
    /// start with a `needed` site that is broken, so a release that breaks one fails.
    pub fn new(
        name: &'static str,
        db: &DbPool,
        needed: bool,
        start: impl FnOnce() + Send + 'static,
    ) -> Self {
        Self {
            name,
            db: db.clone(),
            needed,
            start: Box::new(start),
        }
    }
}

/// How long [`run`] waits for what.
#[derive(Clone, Copy)]
pub struct Pace {
    /// For databases that are away.
    pub away: Duration,
    /// For anything, such as a long migration.
    pub most: Duration,
    /// Between tries, at first.
    pub first: Duration,
    /// Between tries, once the program goes on without the site.
    pub later: Duration,
    /// Between tries of what is broken, once the program goes on without the site.
    pub broken: Duration,
}

impl Default for Pace {
    fn default() -> Self {
        Self {
            away: Duration::from_secs(10),
            most: Duration::from_secs(120),
            first: Duration::from_secs(1),
            later: Duration::from_secs(5),
            broken: Duration::from_secs(60),
        }
    }
}

impl Pace {
    /// For [`migrate_only`], for which nobody waits: what runs still serves. It is longer than any
    /// migration may take, and shorter than `release_command_timeout` in `fly.toml`.
    pub fn of_a_release() -> Self {
        Self {
            most: LONGEST_MIGRATION + Duration::from_secs(120),
            ..Self::default()
        }
    }
}

struct Startup {
    waiting: Waiting,
    /// Has a directory for each site. None when somebody else runs them.
    migrations: Option<PathBuf>,
    /// The machine is small, so sites with something to migrate take turns.
    turn: Mutex<()>,
    pace: Pace,
}

/// Opens each of `sites` once its database answers and has had its migrations, those that are in
/// `migrations`. Returns when all are open or their databases have been away for a while, whose sites
/// open later. The error says which needed ones are broken.
pub async fn run(
    sites: Vec<Site>,
    waiting: Waiting,
    migrations: Option<PathBuf>,
    pace: Pace,
) -> Result<(), String> {
    let startup = Arc::new(Startup {
        waiting,
        migrations,
        turn: Mutex::new(()),
        pace,
    });
    let until = Instant::now() + pace.most;
    let mut told = Vec::new();
    for site in sites {
        let (tell, first) = oneshot::channel();
        told.push((site.name, first));
        let span = trace::site(site.name);
        tokio::spawn(startup.clone().open(site, tell).instrument(span));
    }
    let mut broken = Vec::new();
    // all of them, so none is stopped in the middle of a migration
    for (name, first) in told {
        match timeout_at(until, first).await {
            Ok(Ok(Ok(()))) => {}
            Ok(Ok(Err(why))) => broken.push(format!("{name}: {why}")),
            Ok(Err(_)) => broken.push(format!("{name}: its start panicked")),
            Err(_) => tracing::warn!("going on without {name}, which takes too long"),
        }
    }
    match broken.is_empty() {
        true => Ok(()),
        false => Err(broken.join("; ")),
    }
}

/// Applies what `sites` have to migrate and begins none of their work, for a release that has replaced
/// no machine yet. As for [`run`], a database that is away or a broken site that isn't needed is no
/// error: a machine that starts later tries again.
pub async fn migrate_only(sites: Vec<Site>, migrations: PathBuf, pace: Pace) -> Result<(), String> {
    let sites: Vec<_> = sites
        .into_iter()
        .map(|site| Site {
            start: Box::new(|| {}),
            ..site
        })
        .collect();
    let waiting = Waiting::on(&sites);
    run(sites, waiting, Some(migrations), pace).await
}

impl Startup {
    /// Tries until `site` can open. `tell` hears once what came of the first tries.
    async fn open(self: Arc<Self>, site: Site, tell: oneshot::Sender<Result<(), String>>) {
        let Site {
            name,
            db,
            needed,
            start,
        } = site;
        let mut tell = Some(tell);
        let began = Instant::now();
        let mut failed = 0;
        let mut logged: Option<(String, Instant)> = None;
        loop {
            let trouble = match self.prepare(name, &db).await {
                Ok(()) => break,
                Err(trouble) => trouble,
            };
            failed = match trouble {
                Unusable::Away(_) => 0,
                Unusable::Refused(_) => failed + 1,
            };
            let (Unusable::Away(why) | Unusable::Refused(why)) = trouble;
            if !logged
                .as_ref()
                .is_some_and(|(said, at)| *said == why && at.elapsed() < REPEAT)
            {
                tracing::error!("{name} can't open: {why}");
                logged = Some((why.clone(), Instant::now()));
            }
            if failed == BROKEN_AFTER && needed {
                // nobody hears it when the program went on without the site already
                if tell.take().is_some_and(|tell| tell.send(Err(why)).is_ok()) {
                    return;
                }
            } else if failed == BROKEN_AFTER || (failed == 0 && began.elapsed() >= self.pace.away) {
                if let Some(tell) = tell.take() {
                    tell.send(Ok(())).ok();
                }
            }
            sleep(match (&tell, failed >= BROKEN_AFTER) {
                (Some(_), _) => self.pace.first,
                (None, false) => self.pace.later,
                (None, true) => self.pace.broken,
            })
            .await;
        }
        start();
        self.waiting.open(name);
        tracing::info!("{name} is ready");
        if let Some(tell) = tell {
            tell.send(Ok(())).ok();
        }
    }

    async fn prepare(&self, name: &str, db: &DbPool) -> Result<(), Unusable> {
        common::db::check(db, LONGEST_ANSWER).await?;
        let Some(migrations) = &self.migrations else {
            return Ok(());
        };
        let site = migrations.join(name);
        if is_current(&site).await {
            return Ok(());
        }
        let _turn = self.turn.lock().await;
        if let Err(why) = migrate(&site).await {
            // it is no fault of the migration when the database went away meanwhile
            common::db::check(db, LONGEST_ANSWER).await?;
            return Err(Unusable::Refused(format!("its migrations failed: {why}")));
        }
        Ok(())
    }
}

/// Whether [`migrate`] has nothing to do for `site`, nor to complain of. It only reads, and mostly waits
/// for the database, so sites need no turns for it. When it can't be told, [`migrate`] says why.
async fn is_current(site: &Path) -> bool {
    migrant(site, &["status", "--check", "--quiet"])
        .await
        .is_ok()
}

/// Applies the migrations of the `Migrant.toml` in `site`, which names the setting that has the
/// database's address. Machines that do so at the same time take turns.
async fn migrate(site: &Path) -> Result<(), String> {
    migrant(site, &["setup", "--quiet"]).await?;
    let ran = migrant(site, &["apply", "--format", "json"]).await?;
    let ran: serde_json::Value = serde_json::from_str(&ran).unwrap_or_default();
    for migration in ran["entries"].as_array().into_iter().flatten() {
        tracing::info!("{}: applied {}", site.display(), migration["tag"]);
    }
    Ok(())
}

/// What `migrant` prints for `args`, or why it failed.
async fn migrant(site: &Path, args: &[&str]) -> Result<String, String> {
    let ran = Command::new("migrant")
        .args(args)
        .current_dir(site)
        .kill_on_drop(true)
        .output();
    let ran = timeout(LONGEST_MIGRATION, ran)
        .await
        .map_err(|_| format!("migrant {} took over {LONGEST_MIGRATION:?}", args[0]))?
        .map_err(|e| format!("migrant {} in {}: {e}", args[0], site.display()))?;
    let said = |out: &[u8]| String::from_utf8_lossy(out).trim().to_string();
    match ran.status.success() {
        true => Ok(said(&ran.stdout)),
        false => Err(format!("migrant {}: {}", args[0], said(&ran.stderr))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, http::StatusCode, routing::get};

    async fn asked(router: &Router, path: &str) -> StatusCode {
        let request = Request::builder().uri(path).body(Body::empty()).unwrap();
        router.clone().oneshot(request).await.unwrap().status()
    }

    #[tokio::test]
    async fn a_gate_is_shut_only_while_its_site_waits() {
        let waiting = Waiting(Arc::new(RwLock::new(["one"].into())));
        let site = || Router::new().route("/page", get(|| async {}));
        let shut = || Router::new().fallback(|| async { StatusCode::SERVICE_UNAVAILABLE });
        let router: Router = Router::new()
            .nest("/one", waiting.gate("one", site(), shut()))
            .nest("/two", waiting.gate("two", site(), shut()));
        assert_eq!(
            asked(&router, "/one/page").await,
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(asked(&router, "/two/page").await, StatusCode::OK);
        assert_eq!(asked(&router, "/one/nothing").await, StatusCode::NOT_FOUND);
        waiting.open("one");
        assert_eq!(asked(&router, "/one/page").await, StatusCode::OK);
    }

    /// Without this the image would serve sites whose tables are of another version.
    #[test]
    fn the_image_runs_the_migrations() {
        let image = include_str!("../../../Dockerfile");
        assert!(image.lines().any(|line| line == "ENV MIGRATE=true"));
    }

    #[test]
    fn a_release_migrates_before_it_replaces_a_machine() {
        let settings = include_str!("../../../fly.toml");
        for line in [
            "release_command = \"./mono migrate\"",
            "release_command_timeout = \"15m\"",
        ] {
            assert!(settings.lines().any(|l| l.trim() == line), "{line}");
        }
        assert!(Pace::of_a_release().most > LONGEST_MIGRATION);
        assert!(Pace::of_a_release().most < Duration::from_secs(15 * 60));
    }
}
