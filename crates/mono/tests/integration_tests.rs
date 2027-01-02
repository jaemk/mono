use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use axum::{routing, Router};
use axum_extra::extract::cookie::Cookie;
use axum_test::TestServer;
use common::trace;
use mono::{
    app,
    startup::{self, Pace, Site, Waiting},
    AppState, CONFIG,
};
use serde_json::Value;
use std::cell::RefCell;
use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tokio::net::{TcpListener, TcpStream};
use tower::ServiceExt;

thread_local! {
    static TURN: RefCell<Option<MutexGuard<'static, ()>>> = const { RefCell::new(None) };
}

/// Goes to the root of the workspace, and has the other tests that do wait until this one ends:
/// some change settings in the environment, or take a migration back.
fn set_workspace_root() {
    static TURNS: Mutex<()> = Mutex::new(());
    TURN.with_borrow_mut(|turn| {
        turn.get_or_insert_with(|| TURNS.lock().unwrap_or_else(PoisonError::into_inner));
    });
    let workspace_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent() // crates/
        .unwrap()
        .parent() // workspace root
        .unwrap();
    std::env::set_current_dir(workspace_root).unwrap();
}

async fn get_server() -> TestServer {
    TestServer::new(get_app().await)
}

/// Build the full app using ephemeral config loaded from the current
/// environment (set by bin/test-db.sh during `make test`).
async fn get_app() -> Router {
    set_workspace_root();

    let spot_state = spot::service::init(spot::Config::load())
        .await
        .expect("failed to initialize spot state");

    let paste_state = paste::service::init(paste::Config::load())
        .await
        .expect("failed to initialize paste state");

    let mapour_state = mapour::service::init(mapour::Config::load())
        .await
        .expect("failed to initialize mapour state");

    let komino_state = komino::service::init(komino::Config::load())
        .await
        .expect("failed to initialize komino state");

    let nod_state = nod::service::init(nod::Config::load())
        .await
        .expect("failed to initialize nod state");

    let threeway_state = threeway::service::init(threeway::Config::load())
        .await
        .expect("failed to initialize threeway state");

    let tidepool_state = tidepool::service::init(tidepool::Config::load())
        .await
        .expect("failed to initialize tidepool state");

    let herring_state = herring::service::init(herring::Config::load())
        .await
        .expect("failed to initialize herring state");

    let drift_state = drift::service::init(drift::Config::load())
        .await
        .expect("failed to initialize drift state");

    let plume_state = plume::service::init(plume::Config::load())
        .await
        .expect("failed to initialize plume state");

    let state = AppState {
        spot_state,
        paste_state,
        mapour_state: Some(mapour_state),
        komino_state: Some(komino_state),
        nod_state: Some(nod_state),
        threeway_state: Some(threeway_state),
        tidepool_state: Some(tidepool_state),
        herring_state: Some(herring_state),
        drift_state: Some(drift_state),
        plume_state: Some(plume_state),
    };
    app(state, &Waiting::default())
}

#[tokio::test]
async fn test_status() {
    let server = get_server().await;
    let response = server.get("/status").await;
    response.assert_status_ok();
    response.assert_json(&serde_json::json!({
        "version": CONFIG.version,
        "ok": "ok"
    }));
}

#[tokio::test]
async fn test_every_site_with_a_database_says_whether_it_answers() {
    let server = get_server().await;
    let response = server.get("/status/databases").await;
    response.assert_status_ok();
    response.assert_json(&serde_json::json!({
        "version": CONFIG.version,
        "sites": {
            "komino": true, "mapour": true, "nod": true, "paste": true,
            "spot": true, "threeway": true, "tidepool": true, "herring": true,
            "drift": true, "plume": true,
        }
    }));
}

fn databases(sites: Vec<(&'static str, common::db::DbPool)>) -> TestServer {
    TestServer::new(mono::databases::router::<()>(sites, Waiting::default()))
}

#[tokio::test]
async fn test_databases_that_are_gone_or_only_read_are_not_ok() {
    use sqlx::postgres::PgPoolOptions;
    let url = threeway::Config::load().database_url;
    let good = common::db::init_pool(&url).unwrap();
    let read_only = common::db::connect_options(&url)
        .unwrap()
        .options([("default_transaction_read_only", "on")]);
    let read_only = PgPoolOptions::new().connect_lazy_with(read_only);
    // nothing listens there
    let gone = PgPoolOptions::new()
        .connect_lazy("postgres://nobody@127.0.0.1:1/none")
        .unwrap();
    let server = databases(vec![
        ("good", good),
        ("read_only", read_only),
        ("gone", gone),
    ]);
    let response = server.get("/status/databases").await;
    response.assert_status(StatusCode::SERVICE_UNAVAILABLE);
    let body: serde_json::Value = response.json();
    assert_eq!(
        body["sites"],
        serde_json::json!({ "good": true, "read_only": false, "gone": false })
    );
}

#[tokio::test]
async fn test_asking_often_does_not_ask_the_databases_again() {
    let url = threeway::Config::load().database_url;
    let db = common::db::init_pool(&url).unwrap();
    let server = databases(vec![("one", db.clone())]);
    server.get("/status/databases").await.assert_status_ok();
    // it would not be ok if it was asked now
    db.close().await;
    server.get("/status/databases").await.assert_status_ok();
    assert!(!common::db::writable(&db, std::time::Duration::from_secs(1)).await);
}

/// DB-5
#[tokio::test]
async fn test_a_pool_replaces_a_connection_that_died_while_nothing_used_it() {
    let url = threeway::Config::load().database_url;
    let db = common::db::init_pool_sized(&url, 1).unwrap();
    let other = common::db::init_pool_sized(&url, 1).unwrap();
    let pid = || async {
        sqlx::query_scalar::<_, i32>("SELECT pg_backend_pid()")
            .fetch_one(&db)
            .await
            .unwrap()
    };
    let first = pid().await;
    assert_eq!(pid().await, first);
    let ended: bool = sqlx::query_scalar("SELECT pg_terminate_backend($1)")
        .bind(first)
        .fetch_one(&other)
        .await
        .unwrap();
    assert!(ended);
    // it is asked whether it works once it has lain unused for 5 seconds
    tokio::time::sleep(Duration::from_millis(5_500)).await;
    assert_ne!(pid().await, first);
}

const QUICK: Pace = Pace {
    away: Duration::from_millis(200),
    most: Duration::from_secs(60),
    first: Duration::from_millis(20),
    later: Duration::from_millis(50),
    broken: Duration::from_millis(50),
};

/// `url` by way of a door, which drops who comes while it isn't `open`, as Fly's proxy does when
/// the database behind it is gone.
async fn through_a_door(url: &str, open: &Arc<AtomicBool>) -> String {
    let (user, rest) = url.split_once('@').unwrap();
    let (to, database) = rest.split_once('/').unwrap();
    let door = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = door.local_addr().unwrap().port();
    let (to, open) = (to.to_string(), open.clone());
    tokio::spawn(async move {
        loop {
            let (mut from, _) = door.accept().await.unwrap();
            if open.load(Ordering::SeqCst) {
                let to = to.clone();
                tokio::spawn(async move {
                    let mut to = TcpStream::connect(to).await.unwrap();
                    tokio::io::copy_bidirectional(&mut from, &mut to).await.ok();
                });
            }
        }
    });
    format!("{user}@127.0.0.1:{port}/{database}")
}

/// DB-7
#[tokio::test]
async fn test_it_starts_without_databases_and_opens_the_sites_once_they_answer() {
    set_workspace_root();
    let open = Arc::new(AtomicBool::new(false));
    let mut spot = spot::Config::load();
    spot.db_url = through_a_door(&spot.db_url, &open).await;
    let mut paste = paste::Config::load();
    paste.database_url = through_a_door(&paste.database_url, &open).await;
    let mut mapour = mapour::Config::load();
    mapour.database_url = through_a_door(&mapour.database_url, &open).await;
    let mut komino = komino::Config::load();
    komino.database_url = through_a_door(&komino.database_url, &open).await;
    let mut nod = nod::Config::load();
    nod.database_url = through_a_door(&nod.database_url, &open).await;
    nod.own_origin = "https://needanod.test".to_string();
    let mut threeway = threeway::Config::load();
    threeway.database_url = through_a_door(&threeway.database_url, &open).await;
    let mut tidepool = tidepool::Config::load();
    tidepool.database_url = through_a_door(&tidepool.database_url, &open).await;
    // it measures once it is open, and not at the real sources
    for source in [
        &mut tidepool.weather_url,
        &mut tidepool.gauge_url,
        &mut tidepool.buoy_url,
        &mut tidepool.neracoos_url,
        &mut tidepool.usgs_url,
        &mut tidepool.metar_url,
        &mut tidepool.agency_url,
        &mut tidepool.cco_url,
    ] {
        *source = "http://127.0.0.1:1".to_string();
    }
    let mut herring = herring::Config::load();
    herring.database_url = through_a_door(&herring.database_url, &open).await;
    herring.usgs_url = "http://127.0.0.1:1".to_string();
    herring.weather_url = "http://127.0.0.1:1".to_string();
    let mut drift = drift::Config::load();
    drift.database_url = through_a_door(&drift.database_url, &open).await;
    drift.marine_url = "http://127.0.0.1:1".to_string();
    drift.flow_url = "http://127.0.0.1:1".to_string();
    let mut plume = plume::Config::load();
    plume.database_url = through_a_door(&plume.database_url, &open).await;

    let nod = nod::service::init(nod).await.unwrap();
    let state = AppState {
        spot_state: spot::service::init(spot).await.unwrap(),
        paste_state: paste::service::init(paste).await.unwrap(),
        mapour_state: Some(mapour::service::init(mapour).await.unwrap()),
        komino_state: Some(komino::service::init(komino).await.unwrap()),
        nod_state: Some(nod.clone()),
        threeway_state: Some(threeway::service::init(threeway).await.unwrap()),
        tidepool_state: Some(tidepool::service::init(tidepool).await.unwrap()),
        herring_state: Some(herring::service::init(herring).await.unwrap()),
        drift_state: Some(drift::service::init(drift).await.unwrap()),
        plume_state: Some(plume::service::init(plume).await.unwrap()),
    };
    let sites = state.sites();
    let names: Vec<_> = sites.iter().map(|site| site.name).collect();
    assert_eq!(names.len(), 10);
    let pools: Vec<_> = sites.iter().map(|s| (s.name, s.db.clone())).collect();
    let waiting = Waiting::on(&sites);
    let server = TestServer::new(mono::with_nod(app(state, &waiting), &nod, &waiting));
    // each its own, as an answer is given again for a while
    let databases = || {
        TestServer::new(mono::databases::router::<()>(
            pools.clone(),
            waiting.clone(),
        ))
    };
    let own = |path: &str| {
        server
            .get(path)
            .add_header(header::HOST, "needanod.test")
            .add_header(header::ACCEPT, "text/html")
    };

    startup::run(sites, waiting.clone(), Some("migrations".into()), QUICK)
        .await
        .unwrap();
    for path in [
        "/",
        "/status",
        "/tick",
        "/flip",
        "/threeway/",
        "/tidepool/",
        "/unplugged/",
        "/split-brain/",
        "/herring/",
        "/drift/",
        "/places/",
        "/places?q=Newport",
    ] {
        server.get(path).await.assert_status_ok();
    }
    let sites_pages = ["/spot", "/paste", "/mapour", "/komino", "/plume", "/nod"];
    let from_databases = [
        "/threeway/api/days",
        "/herring/api/hours/2026",
        "/drift/api/sea",
        "/tidepool/api/inputs?from=0&to=3600",
        "/tidepool/api/pool?place=oahu&from=0&to=3600",
        "/tidepool/api/checkpoints/oahu/0",
    ];
    for path in sites_pages
        .iter()
        .chain(&from_databases)
        .chain(&NOD_WELL_KNOWN)
    {
        let response = server.get(path).await;
        response.assert_status(StatusCode::SERVICE_UNAVAILABLE);
        response.assert_header(header::RETRY_AFTER, "10");
        response.assert_header(header::CACHE_CONTROL, "no-store");
        assert_eq!(response.json::<serde_json::Value>()["code"], 503, "{path}");
    }
    for page in [
        own("/").await,
        server
            .get("/spot")
            .add_header(header::ACCEPT, "text/html")
            .await,
    ] {
        page.assert_status(StatusCode::SERVICE_UNAVAILABLE);
        assert!(page.text().contains("<h1>Back soon</h1>"));
    }
    let answer = databases().get("/status/databases").await;
    answer.assert_status(StatusCode::SERVICE_UNAVAILABLE);
    let said: serde_json::Value = answer.json();
    assert!(
        names.iter().all(|name| said["sites"][name] == false),
        "{said}"
    );

    open.store(true, Ordering::SeqCst);
    let opened = async {
        while names.iter().any(|name| waiting.has(name)) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(60), opened)
        .await
        .expect("they open");
    for path in sites_pages.iter().chain(&from_databases) {
        let response = server.get(path).await;
        match *path {
            // its pages are at its own host
            "/nod" => response.assert_status(StatusCode::PERMANENT_REDIRECT),
            // no pool has a state from 1970, and it takes the database to know that
            "/tidepool/api/checkpoints/oahu/0" => response.assert_status(StatusCode::NOT_FOUND),
            _ => response.assert_status_ok(),
        };
    }
    own("/").await.assert_status_ok();
    databases()
        .get("/status/databases")
        .await
        .assert_status_ok();
}

/// A site named `name`, and whether it was started.
fn site(name: &'static str, url: &str, needed: bool) -> (Site, Arc<AtomicBool>) {
    let started = Arc::new(AtomicBool::new(false));
    let start = started.clone();
    let db = common::db::init_pool(url).unwrap();
    let start = move || start.store(true, Ordering::SeqCst);
    (Site::new(name, &db, needed, start), started)
}

/// DB-7
#[tokio::test]
async fn test_a_site_opens_once_its_migrations_are_applied() {
    set_workspace_root();
    let url = paste::Config::load().database_url;
    let db = common::db::init_pool(&url).unwrap();
    let is_there = || async {
        sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_name = 'pastes' AND column_name = 'date_queued')",
        )
        .fetch_one(&db)
        .await
        .unwrap()
    };
    revert_last("paste");
    assert!(!is_there().await);

    let (paste, started) = site("paste", &url, true);
    let sites = vec![paste];
    let waiting = Waiting::on(&sites);
    startup::run(sites, waiting.clone(), Some("migrations".into()), QUICK)
        .await
        .unwrap();
    assert!(is_there().await);
    assert!(!waiting.has("paste") && started.load(Ordering::SeqCst));
}

/// Takes the last migration of `site` back.
fn revert_last(site: &str) {
    let reverted = std::process::Command::new("migrant")
        .args(["apply", "--down"])
        .current_dir(format!("migrations/{site}"))
        .status()
        .unwrap();
    assert!(reverted.success());
}

/// DB-7
#[tokio::test]
async fn test_a_site_without_new_migrations_waits_for_no_other() {
    set_workspace_root();
    let url = paste::Config::load().database_url;
    let db = common::db::init_pool(&url).unwrap();
    revert_last("paste");
    // paste's migration can't go on while this is held
    let mut held = db.begin().await.unwrap();
    sqlx::query("LOCK TABLE pastes IN ACCESS SHARE MODE")
        .execute(&mut *held)
        .await
        .unwrap();

    let open = Arc::new(AtomicBool::new(false));
    let threeway = through_a_door(&threeway::Config::load().database_url, &open).await;
    let (paste, _) = site("paste", &url, true);
    let (threeway, _) = site("threeway", &threeway, false);
    let sites = vec![paste, threeway];
    let waiting = Waiting::on(&sites);
    let run = tokio::spawn(startup::run(
        sites,
        waiting.clone(),
        Some("migrations".into()),
        QUICK,
    ));
    let stuck = async {
        while !sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT 1 FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
                 WHERE c.relname = 'pastes' AND NOT l.granted)",
        )
        .fetch_one(&db)
        .await
        .unwrap()
        {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(20), stuck)
        .await
        .expect("paste's migration begins");

    open.store(true, Ordering::SeqCst);
    let opened = async {
        while waiting.has("threeway") {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(20), opened)
        .await
        .expect("threeway opens");
    assert!(waiting.has("paste"));

    held.rollback().await.unwrap();
    run.await.unwrap().unwrap();
    assert!(!waiting.has("paste"));
}

/// DB-7
#[tokio::test]
async fn test_a_broken_site_that_is_needed_stops_the_start() {
    let good = threeway::Config::load().database_url;
    let (server, _) = good.rsplit_once('/').unwrap();
    let missing = format!("{server}/no_such_database");
    // one that isn't, and one whose settings can't be read
    let migrations = std::env::temp_dir().join(format!("mono-startup-{}", std::process::id()));
    std::fs::create_dir_all(migrations.join("unreadable")).unwrap();
    std::fs::write(migrations.join("unreadable/Migrant.toml"), "= what").unwrap();
    for (name, url, migrations, why) in [
        ("missing", &missing, None, "does not exist"),
        (
            "nowhere",
            &good,
            Some(migrations.clone()),
            "migrant setup in ",
        ),
        (
            "unreadable",
            &good,
            Some(migrations.clone()),
            "migrant setup: ",
        ),
    ] {
        let (needed, started) = site(name, url, true);
        let sites = vec![needed];
        let waiting = Waiting::on(&sites);
        let said = startup::run(sites, waiting.clone(), migrations.clone(), QUICK)
            .await
            .unwrap_err();
        assert!(
            said.starts_with(&format!("{name}: ")) && said.contains(why),
            "{said}"
        );
        assert!(waiting.has(name) && !started.load(Ordering::SeqCst));

        // one that isn't stays shut
        let (other, started) = site(name, url, false);
        let sites = vec![other];
        let waiting = Waiting::on(&sites);
        startup::run(sites, waiting.clone(), migrations, QUICK)
            .await
            .unwrap();
        assert!(waiting.has(name) && !started.load(Ordering::SeqCst));
    }
    std::fs::remove_dir_all(migrations).unwrap();

    // and the others open
    let (missing, _) = site("missing", &missing, false);
    let (fine, started) = site("fine", &good, true);
    let sites = vec![missing, fine];
    let waiting = Waiting::on(&sites);
    startup::run(sites, waiting.clone(), None, QUICK)
        .await
        .unwrap();
    assert!(waiting.has("missing") && !waiting.has("fine"));
    assert!(started.load(Ordering::SeqCst));
}

/// DB-7
#[tokio::test]
async fn test_it_does_not_wait_forever_for_a_site() {
    let silent = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = silent.local_addr().unwrap().port();
    let (one, _) = site(
        "one",
        &format!("postgres://nobody@127.0.0.1:{port}/none"),
        true,
    );
    let sites = vec![one];
    let waiting = Waiting::on(&sites);
    let most = Duration::from_millis(100);
    let run = startup::run(sites, waiting.clone(), None, Pace { most, ..QUICK });
    tokio::time::timeout(Duration::from_secs(3), run)
        .await
        .expect("it goes on")
        .unwrap();
    assert!(waiting.has("one"));
}

/// The program as the image starts it, listening at `port`, with `url` for spot's database.
fn program(port: u16, url: &str) -> tokio::process::Command {
    set_workspace_root();
    let mut program = tokio::process::Command::new(env!("CARGO_BIN_EXE_mono"));
    program
        .env("SKIP_DOT_ENV", "true")
        .env("HOST", "127.0.0.1")
        .env("PORT", port.to_string())
        .env("LOG_LEVEL", "warn,mono=info")
        .env("MIGRATE", "true")
        .env("SPOT_DATABASE_URL", url)
        .env("NOD_ENABLED", "true")
        .env("KOMINO_ENABLED", "true")
        .env("KOMINO_SIGNING_KEY", "k".repeat(32))
        .env("KOMINO_ECDH_KEY", format!("00{}", "11".repeat(65)))
        .env("THREEWAY_ENABLED", "true")
        .env("TIDEPOOL_ENABLED", "true")
        .env("HERRING_ENABLED", "true");
    // not at the real sources
    for source in ["WEATHER", "GAUGE", "BUOY"] {
        program.env(format!("TIDEPOOL_{source}_URL"), "http://127.0.0.1:1");
    }
    for source in ["USGS", "WEATHER"] {
        program.env(format!("HERRING_{source}_URL"), "http://127.0.0.1:1");
    }
    program
        .env("WEATHER_API_URL", "http://127.0.0.1:1")
        .stdout(std::process::Stdio::piped())
        .kill_on_drop(true);
    program
}

/// DB-7
#[tokio::test]
async fn test_the_program_starts_with_a_database_away_and_not_with_one_that_is_missing() {
    let free = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = free.local_addr().unwrap().port();
    drop(free);

    // nothing listens there
    let away = "postgres://nobody@127.0.0.1:1/none";
    let _running = program(port, away).spawn().unwrap();
    let status = |path: &'static str| async move {
        let answer = reqwest::get(format!("http://127.0.0.1:{port}{path}")).await;
        answer.map(|answer| answer.status().as_u16()).ok()
    };
    let started = async {
        while status("/status").await.is_none() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(60), started)
        .await
        .expect("it listens");
    assert_eq!(status("/").await, Some(200));
    assert_eq!(status("/spot").await, Some(503));
    for path in ["/paste", "/komino", "/threeway/api/days"] {
        assert_eq!(status(path).await, Some(200), "{path}");
    }

    let good = spot::Config::load().db_url;
    let (server, _) = good.rsplit_once('/').unwrap();
    let ended = program(port, &format!("{server}/no_such_database")).output();
    let ended = tokio::time::timeout(Duration::from_secs(60), ended)
        .await
        .expect("it ends")
        .unwrap();
    assert_eq!(ended.status.code(), Some(1));
    let said = String::from_utf8_lossy(&ended.stdout);
    assert!(said.contains("can't start: spot: "), "{said}");
}

/// DB-7
#[tokio::test]
async fn test_a_release_migrates_and_ends() {
    set_workspace_root();
    let good = spot::Config::load().db_url;
    let (server, _) = good.rsplit_once('/').unwrap();
    let missing = format!("{server}/no_such_database");
    // port 1 can't be listened at, so this fails if it tries
    let migrate = |url: &str| {
        let ended = program(1, url).arg("migrate").output();
        async {
            let ended = tokio::time::timeout(Duration::from_secs(60), ended)
                .await
                .expect("it ends")
                .unwrap();
            let said = String::from_utf8_lossy(&ended.stdout).to_string();
            (ended.status.code(), said)
        }
    };

    revert_last("paste");
    let (code, said) = migrate(&good).await;
    assert_eq!(code, Some(0), "{said}");
    assert!(
        said.contains("applied \"20260506000000_date_queued\""),
        "{said}"
    );
    // the next one has nothing to do
    let (code, said) = migrate(&good).await;
    assert_eq!(code, Some(0), "{said}");
    assert!(!said.contains("applied"), "{said}");

    // a database that is away gets its migrations from a machine that starts later
    let (code, said) = migrate("postgres://nobody@127.0.0.1:1/none").await;
    assert_eq!(code, Some(0), "{said}");
    let (code, said) = migrate(&missing).await;
    assert_eq!(code, Some(1), "{said}");
    assert!(said.contains("can't migrate: spot: "), "{said}");

    let ended = program(1, &good).arg("migrat").output().await.unwrap();
    assert_eq!(ended.status.code(), Some(2));
}

/// DB-7
#[tokio::test]
async fn test_a_release_begins_no_work_of_a_site() {
    set_workspace_root();
    let (paste, started) = site("paste", &paste::Config::load().database_url, true);
    startup::migrate_only(vec![paste], "migrations".into(), QUICK)
        .await
        .unwrap();
    assert!(!started.load(Ordering::SeqCst));
}

#[tokio::test]
async fn test_robots_txt() {
    let server = get_server().await;
    let response = server.get("/robots.txt").await;
    response.assert_status_ok();
}

#[tokio::test]
async fn test_flip_spa_serves_on_both_routes() {
    let server = get_server().await;
    for path in ["/flip", "/flip/", "/flip/odds", "/flip/odds/"] {
        let response = server.get(path).await;
        response.assert_status_ok();
        response.assert_header(header::CONTENT_TYPE, "text/html");
        let body = response.text();
        assert!(body.contains("view-flip"), "{path} should serve the spa");
        assert!(body.contains("view-odds"), "{path} should serve the spa");
    }
}

#[tokio::test]
async fn test_flip_odds_default_is_fair() {
    let server = get_server().await;
    let response = server.get("/flip/api/odds").await;
    response.assert_status_ok();
    let body: serde_json::Value = response.json();
    assert_eq!(body["heads_pct"], 50);
    assert_eq!(body["step"], 10);
}

#[tokio::test]
async fn test_flip_returns_a_side() {
    let server = get_server().await;
    let response = server.post("/flip/api/flip").await;
    response.assert_status_ok();
    let result = response.json::<serde_json::Value>()["result"]
        .as_str()
        .expect("result should be a string")
        .to_string();
    assert!(result == "heads" || result == "tails", "got {result}");
}

/// Saving the odds hands back a persistent, unreadable cookie scoped to the
/// flip pages.
#[tokio::test]
async fn test_flip_odds_sets_a_persistent_cookie() {
    let server = get_server().await;
    let response = server
        .post("/flip/api/odds")
        .json(&serde_json::json!({"heads_pct": 70}))
        .await;
    response.assert_status_ok();
    assert_eq!(response.json::<serde_json::Value>()["heads_pct"], 70);

    let cookie = response.cookie("flip_odds");
    assert_eq!(cookie.value(), "70");
    assert_eq!(cookie.http_only(), Some(true));
    assert_eq!(cookie.path(), Some("/flip"));
    assert!(cookie.max_age().is_some(), "should outlive the session");
}

/// A browser holding the cookie gets its odds back and has its flips steered;
/// the same server flips fair for a browser without one.
#[tokio::test]
async fn test_flip_odds_follow_the_browser() {
    let mut server = get_server().await;
    server.save_cookies();

    server
        .post("/flip/api/odds")
        .json(&serde_json::json!({"heads_pct": 100}))
        .await
        .assert_status_ok();

    let response = server.get("/flip/api/odds").await;
    assert_eq!(response.json::<serde_json::Value>()["heads_pct"], 100);
    for _ in 0..20 {
        let response = server.post("/flip/api/flip").await;
        assert_eq!(response.json::<serde_json::Value>()["result"], "heads");
    }

    server
        .post("/flip/api/odds")
        .json(&serde_json::json!({"heads_pct": 0}))
        .await
        .assert_status_ok();
    for _ in 0..20 {
        let response = server.post("/flip/api/flip").await;
        assert_eq!(response.json::<serde_json::Value>()["result"], "tails");
    }

    // nothing was stored server side, so a fresh browser is still fair
    let fresh = get_server().await;
    assert_eq!(
        fresh
            .get("/flip/api/odds")
            .await
            .json::<serde_json::Value>()["heads_pct"],
        50
    );
}

/// The odds come out of the request's own cookie, so two browsers hitting the
/// same server don't see each other's.
#[tokio::test]
async fn test_flip_odds_are_per_browser() {
    let server = get_server().await;

    let rigged = server
        .get("/flip/api/odds")
        .add_cookie(Cookie::new("flip_odds", "100"))
        .await;
    assert_eq!(rigged.json::<serde_json::Value>()["heads_pct"], 100);

    let untouched = server.get("/flip/api/odds").await;
    assert_eq!(untouched.json::<serde_json::Value>()["heads_pct"], 50);
}

/// A hand edited cookie can't push the draw off the steps or out of range.
#[tokio::test]
async fn test_flip_tampered_cookie_falls_back_to_fair() {
    let server = get_server().await;
    for bad in ["abc", "55", "-10", "110"] {
        let response = server
            .get("/flip/api/odds")
            .add_cookie(Cookie::new("flip_odds", bad))
            .await;
        response.assert_status_ok();
        assert_eq!(response.json::<serde_json::Value>()["heads_pct"], 50);

        let response = server
            .post("/flip/api/flip")
            .add_cookie(Cookie::new("flip_odds", bad))
            .await;
        response.assert_status_ok();
    }
}

/// Naming and coloring the coin hands back a cookie alongside the normalized
/// values.
#[tokio::test]
async fn test_coin_customization_round_trips() {
    let mut server = get_server().await;
    server.save_cookies();

    let response = server
        .post("/flip/api/coin")
        .json(&serde_json::json!({
            "heads_name": "  yes  ",
            "tails_name": "no",
            "heads_color": "#112233",
            "tails_color": "#FFEE00",
        }))
        .await;
    response.assert_status_ok();
    let body: serde_json::Value = response.json();
    assert_eq!(body["heads"]["name"], "yes");
    assert_eq!(body["heads"]["color"], "#112233");
    assert_eq!(body["tails"]["color"], "#ffee00");
    // a dark face takes light text and a bright one takes dark text
    assert_eq!(body["heads"]["ink"], "#f4f2ef");
    assert_eq!(body["tails"]["ink"], "#241a04");

    let cookie = response.cookie("flip_coin");
    assert_eq!(cookie.http_only(), Some(true));
    assert_eq!(cookie.path(), Some("/flip"));
    assert!(cookie.max_age().is_some(), "should outlive the session");

    // the page comes back already wearing it, on both routes
    for path in ["/flip", "/flip/odds"] {
        let page = server.get(path).await;
        page.assert_status_ok();
        let html = page.text();
        assert!(
            html.contains("--heads-bg: #112233;"),
            "{path} misses the color"
        );
        assert!(html.contains("yes"), "{path} misses the heads name");
        assert!(html.contains("no"), "{path} misses the tails name");
    }
}

/// The names reach the odds page's own labels, not just the coin.
#[tokio::test]
async fn test_coin_names_label_the_odds_page() {
    let server = get_server().await;
    let coin = server
        .post("/flip/api/coin")
        .json(&serde_json::json!({
            "heads_name": "sun",
            "tails_name": "moon",
            "heads_color": "#112233",
            "tails_color": "#ffee00",
        }))
        .await
        .cookie("flip_coin");

    let page = server.get("/flip/odds").add_cookie(coin).await;
    page.assert_status_ok();
    let html = page.text();
    assert!(html.contains("id=\"odds-heads-label\">sun<"));
    assert!(html.contains("id=\"odds-tails-label\">moon<"));
}

#[tokio::test]
async fn test_coin_rejects_bad_names_and_colors() {
    let server = get_server().await;
    let cases = [
        serde_json::json!({"heads_name": "", "tails_name": "no", "heads_color": "#112233", "tails_color": "#ffee00"}),
        serde_json::json!({"heads_name": "seventeen chars!!", "tails_name": "no", "heads_color": "#112233", "tails_color": "#ffee00"}),
        serde_json::json!({"heads_name": "yes", "tails_name": "no", "heads_color": "red", "tails_color": "#ffee00"}),
        serde_json::json!({"heads_name": "yes", "tails_name": "no", "heads_color": "#112233", "tails_color": "#aabbcc; } body { display: none"}),
    ];
    for body in cases {
        let response = server.post("/flip/api/coin").json(&body).await;
        response.assert_status(StatusCode::BAD_REQUEST);
        assert_eq!(response.json::<serde_json::Value>()["code"], 400);
        // a rejected edit must not touch the browser's coin
        assert!(response.maybe_cookie("flip_coin").is_none());
    }
}

/// A hand edited coin cookie still renders a usable page.
#[tokio::test]
async fn test_tampered_coin_cookie_renders_defaults() {
    let server = get_server().await;
    let page = server
        .get("/flip")
        .add_cookie(Cookie::new("flip_coin", "not-base64!!"))
        .await;
    page.assert_status_ok();
    let html = page.text();
    assert!(html.contains("--heads-bg: #e0b354;"));
    assert!(html.contains("id=\"face-heads\">heads<"));
}

/// The two cookies are independent: rigging the odds leaves the coin's look
/// alone, and naming the coin leaves the odds alone.
#[tokio::test]
async fn test_coin_and_odds_cookies_coexist() {
    let mut server = get_server().await;
    server.save_cookies();

    server
        .post("/flip/api/odds")
        .json(&serde_json::json!({"heads_pct": 100}))
        .await
        .assert_status_ok();
    server
        .post("/flip/api/coin")
        .json(&serde_json::json!({
            "heads_name": "sun",
            "tails_name": "moon",
            "heads_color": "#112233",
            "tails_color": "#ffee00",
        }))
        .await
        .assert_status_ok();

    // odds survived the coin edit, and still steer the draw
    assert_eq!(
        server
            .get("/flip/api/odds")
            .await
            .json::<serde_json::Value>()["heads_pct"],
        100
    );
    for _ in 0..10 {
        let response = server.post("/flip/api/flip").await;
        assert_eq!(response.json::<serde_json::Value>()["result"], "heads");
    }
    // and the coin survived alongside it
    assert!(server
        .get("/flip")
        .await
        .text()
        .contains("id=\"face-heads\">sun<"));
}

#[tokio::test]
async fn test_flip_odds_rejects_off_step_values() {
    let server = get_server().await;
    for bad in [55, 101, -10] {
        let response = server
            .post("/flip/api/odds")
            .json(&serde_json::json!({"heads_pct": bad}))
            .await;
        response.assert_status(StatusCode::BAD_REQUEST);
        assert_eq!(response.json::<serde_json::Value>()["code"], 400);
        // a rejected update must not touch the browser's cookie
        assert!(response.maybe_cookie("flip_odds").is_none());
    }
}

#[tokio::test]
async fn test_not_found() {
    let server = get_server().await;
    let response = server.get("/some-random-path").await;
    response.assert_status(StatusCode::NOT_FOUND);
    response.assert_json(&serde_json::json!({
        "code": 404,
        "message": "NOT_FOUND"
    }));
}

#[tokio::test]
async fn test_not_found_page_for_browsers() {
    let server = get_server().await;
    let response = server
        .get("/some-random-path")
        .add_header(header::ACCEPT, "text/html,*/*;q=0.8")
        .await;
    response.assert_status(StatusCode::NOT_FOUND);
    assert!(response.text().contains("Page not found"));
}

/// Browsers check whether what they have is still good, and don't download it
/// again when it is.
#[tokio::test]
async fn test_browsers_check_their_copies() {
    let server = get_server().await;
    for path in [
        "/",
        "/flip",
        "/tick",
        "/favicon.ico",
        "/static/css/site.css",
        "/static/js/site.js",
    ] {
        let response = server.get(path).await;
        response.assert_status_ok();
        response.assert_header(header::CACHE_CONTROL, "no-cache");
    }
    for path in ["/favicon.ico", "/robots.txt", "/static/css/site.css"] {
        let date = server.get(path).await.header(header::LAST_MODIFIED);
        let again = server
            .get(path)
            .add_header(header::IF_MODIFIED_SINCE, date)
            .await;
        again.assert_status(StatusCode::NOT_MODIFIED);
    }
    // a page that sets its own keeps it
    let nod = server.get("/nod/api/me").await;
    nod.assert_header(header::CACHE_CONTROL, "private, no-store");
}

#[tokio::test]
async fn test_homepage_host() {
    let server = get_server().await;
    let response = server
        .get("/")
        .add_header(header::HOST, "kominick.com")
        .await;
    response.assert_status_ok();
    response.assert_header(header::CONTENT_TYPE, "text/html");
    let text = response.text();
    for section in [
        "about",
        "projects",
        "sites",
        "technology",
        "experience",
        "education",
    ] {
        assert!(text.contains(&format!("id=\"{section}\"")), "{section}");
        assert!(
            text.contains(&format!("href=\"#{section}\"")),
            "{section} nav"
        );
    }
    for project in [
        "https://github.com/jaemk/cached",
        "https://github.com/jaemk/self_update",
        "https://jaemk.github.io/mind/",
        "https://jaemk.github.io/sirene/",
        "https://github.com/jaemk/migrant",
        "https://needanod.com/about",
    ] {
        assert!(
            text.contains(&format!(
                r#"href="{project}" target="_blank" rel="noopener" class="card""#
            )),
            "{project}"
        );
    }
    // detente's docs come before its web app
    let docs = text
        .find(r#"href="https://jaemk.github.io/detente/" target="_blank" rel="noopener""#)
        .expect("detente's docs");
    let app = text
        .find(r#"href="https://detente.sh" aria-label="detente web app""#)
        .expect("detente's web app");
    assert!(docs < app);
    // the sites, in the order of the page
    let mut above = 0;
    for site in [
        "https://detente.sh",
        "https://needanod.com",
        "https://jaemk.github.io/mind/",
        "https://jaemk.github.io/sirene/",
        "https://spotie.app",
        "https://outside.kominick.com",
        "https://kominick.com/strata/",
        "https://tidepools.earth",
        "https://kominick.com/herring/",
        "https://kominick.com/fireflies/",
        "https://kominick.com/drift/",
        "https://kominick.com/bells/",
        "https://kominick.com/unplugged/",
        "https://kominick.com/split-brain/",
        "https://kominick.com/threeway/",
        "https://kominick.com/komino",
        "https://kominick.com/tick",
        "https://kominick.com/flip",
        "https://kominick.com/santa-run/2026",
        "https://kominick.com/places/",
        "https://ip.kominick.com",
    ] {
        let place = text
            .find(&format!(r#"href="{site}" class="card""#))
            .unwrap_or_else(|| panic!("{site}"));
        assert!(place > above, "{site}");
        above = place;
    }
    // every icon the page asks for is on its sheet
    let icons: Vec<&str> = text
        .split("<use href=\"#")
        .skip(1)
        .filter_map(|rest| rest.split('"').next())
        .collect();
    assert!(!icons.is_empty());
    for icon in icons {
        assert!(text.contains(&format!("<symbol id=\"{icon}\"")), "{icon}");
    }
    // it opens on the name and links alone, and what people come for is ahead of
    // who it belongs to
    let place = |id: &str| text.find(&format!("id=\"{id}\"")).unwrap();
    let landing = &text[place("top")..place("projects")];
    assert_eq!(landing.matches("class=\"pill ").count(), 4);
    // with a way down to each of the two lists
    for (list, name) in [("projects", "Projects"), ("sites", "Sites")] {
        assert!(
            landing.contains(&format!("<a href=\"#{list}\">{name}<svg")),
            "{list}"
        );
    }
    assert!(!landing.contains("class=\"card\"") && !landing.contains("<img"));
    assert!(place("projects") < place("sites") && place("sites") < place("about"));
    // paste is private, so the homepage does not advertise it
    assert!(!text.contains("paste.kominick.com"));
    // entries that pass an org and dates show them
    assert!(text.contains("Senior Design"));
    assert!(text.contains("2013 to 2015"));
    assert!(text.contains("Magna Cum Laude"));
}

#[tokio::test]
async fn test_ugh_host_index_text() {
    let server = get_server().await;
    let response = server
        .get("/")
        .add_header(header::HOST, "ugh.kominick.com")
        .await;
    response.assert_status_ok();
    assert!(response.text().contains("business days left"));
}

#[tokio::test]
async fn test_ip_host() {
    let server = get_server().await;
    let response = server
        .get("/")
        .add_header(header::HOST, "ip.kominick.com")
        .add_header("fly-client-ip", "1.2.3.4")
        .await;
    response.assert_status_ok();
    assert_eq!(response.text(), "1.2.3.4\n");
}

#[tokio::test]
async fn test_spotie_host() {
    let server = get_server().await;
    let response = server.get("/").add_header(header::HOST, "spotie.app").await;
    response.assert_status(StatusCode::TEMPORARY_REDIRECT);
    response.assert_header(header::LOCATION, "/spot");

    let response = server.get("/spot").await;
    response.assert_status_ok();
    assert!(response.text().contains("Sign in with Spotify"));

    server
        .get("/favicon.ico")
        .add_header(header::HOST, "spotie.app")
        .await
        .assert_status_ok();
}

#[tokio::test]
async fn test_mapour_host_redirect() {
    let server = get_server().await;
    let response = server.get("/").add_header(header::HOST, "mapour.org").await;
    response.assert_status(StatusCode::TEMPORARY_REDIRECT);
    response.assert_header(header::LOCATION, "/mapour");
}

#[tokio::test]
async fn test_mapour_app_serves() {
    let server = get_server().await;
    let response = server.get("/mapour").await;
    response.assert_status_ok();
    assert!(response.text().contains("mapour"));
}

#[tokio::test]
async fn test_komino_app_serves() {
    let server = get_server().await;
    let response = server.get("/komino").await;
    response.assert_status_ok();
    assert!(response.text().contains("komino"));

    let response = server.get("/komino/").await;
    response.assert_status(StatusCode::PERMANENT_REDIRECT);
    assert_eq!(response.header("location"), "/komino");
}

#[tokio::test]
async fn test_nod_app_serves() {
    let server = get_server().await;
    let response = server.get("/nod").await;
    response.assert_status_ok();
    assert!(response.text().contains("nod"));
    response.assert_header("x-robots-tag", "noindex");

    let response = server.get("/nod/").await;
    response.assert_status(StatusCode::PERMANENT_REDIRECT);
    assert_eq!(response.header("location"), "/nod");

    server
        .get("/nod/api/me")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);

    // agents look for how to connect at the site's root
    for path in NOD_WELL_KNOWN {
        server.get(path).await.assert_status_ok();
    }
    server
        .post("/nod/mcp")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
}

/// nod's own host has nod at its root and nothing else (NOD-73), and the
/// others are as they were.
#[tokio::test]
async fn test_nod_has_its_own_host() {
    set_workspace_root();
    let config = nod::Config {
        own_origin: "https://needanod.test".to_string(),
        ..nod::Config::load()
    };
    let state = nod::service::init(config).await.unwrap();
    let rest = Router::new().fallback(|| async { "another site" });
    let server = TestServer::new(mono::with_nod(rest, &state, &Waiting::default()));
    let at = |host: &'static str, path: &str| server.get(path).add_header(header::HOST, host);

    // the public page to someone signed out, and the app (NOD-77)
    let public = at("needanod.test", "/").await;
    public.assert_status_ok();
    public.assert_header("x-robots-tag", "all");
    assert!(public
        .text()
        .contains("<title>Need a Nod: ask before you buy</title>"));
    let page = at("needanod.test", "/sign-in").await;
    page.assert_status_ok();
    page.assert_header("x-robots-tag", "noindex");
    assert!(page.text().contains("<title>Need a Nod</title>"));
    at("needanod.test", "/api/me")
        .await
        .assert_status(StatusCode::UNAUTHORIZED);
    at("needanod.test", "/.well-known/oauth-protected-resource/mcp")
        .await
        .assert_status_ok();
    at("needanod.test", "/spot")
        .await
        .assert_status(StatusCode::NOT_FOUND);

    let www = at("www.needanod.test", "/r/3?bought=1").await;
    www.assert_status(StatusCode::PERMANENT_REDIRECT);
    www.assert_header(header::LOCATION, "https://needanod.test/r/3?bought=1");

    for host in ["kominick.com", "needanod.test.evil.com", "x.needanod.test"] {
        assert_eq!(at(host, "/").await.text(), "another site", "{host}");
    }

    let none = nod::Config {
        own_origin: String::new(),
        ..nod::Config::load()
    };
    let state = nod::service::init(none).await.unwrap();
    let rest = Router::new().fallback(|| async { "another site" });
    let server = TestServer::new(mono::with_nod(rest, &state, &Waiting::default()));
    let page = server
        .get("/")
        .add_header(header::HOST, "needanod.test")
        .await;
    assert_eq!(page.text(), "another site");
}

const NOD_WELL_KNOWN: [&str; 4] = [
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-authorization-server/nod/mcp",
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/nod/mcp",
];

#[tokio::test]
async fn test_tick_app_serves() {
    let server = get_server().await;
    let response = server.get("/tick").await;
    response.assert_status_ok();
    assert!(response.text().contains("<title>tick</title>"));

    let response = server.get("/tick/").await;
    response.assert_status(StatusCode::PERMANENT_REDIRECT);
    assert_eq!(response.header("location"), "/tick");

    let response = server.get("/tick/static/detector.js").await;
    response.assert_status_ok();
    assert!(response.text().contains("createDetector"));
}

#[tokio::test]
async fn test_santa_run_app_serves() {
    let server = get_server().await;
    let response = server.get("/santa-run/2026").await;
    response.assert_status_ok();
    assert!(response
        .text()
        .contains("<title>CRFD Santa Run Interactive Route Map"));

    let response = server.get("/santa-run/2026/").await;
    response.assert_status(StatusCode::PERMANENT_REDIRECT);
    assert_eq!(response.header("location"), "/santa-run/2026");

    for path in ["/santa-run", "/santa-run/"] {
        let response = server.get(path).await;
        response.assert_status(StatusCode::TEMPORARY_REDIRECT);
        assert_eq!(response.header("location"), "/santa-run/2026");
    }
}

/// SIDE-1, SIDE-4, STRATA-1, WAY-2
#[tokio::test]
async fn test_sites_of_files_serve() {
    let server = get_server().await;
    for (name, title, file, kind) in [
        ("threeway", "Threeway", "app.js", "text/javascript"),
        (
            "tidepool",
            "Quonnie tide pool",
            "tidepool.wasm",
            "application/wasm",
        ),
        ("bells", "Bells", "app.js", "text/javascript"),
        ("bells", "Bells", "cabin.woff2", "font/woff2"),
        ("fireflies", "Fireflies", "app.js", "text/javascript"),
        ("fireflies", "Fireflies", "rosario.woff2", "font/woff2"),
        ("strata", "strata", "strata.wasm", "application/wasm"),
        ("strata", "strata", "data/cached.json", "application/json"),
        (
            "unplugged",
            "Unplugged",
            "unplugged.wasm",
            "application/wasm",
        ),
        ("unplugged", "Unplugged", "worker.js", "text/javascript"),
        ("unplugged", "Unplugged", "spline-sans.woff2", "font/woff2"),
        (
            "split-brain",
            "Split brain",
            "split-brain.wasm",
            "application/wasm",
        ),
        ("split-brain", "Split brain", "worker.js", "text/javascript"),
        (
            "split-brain",
            "Split brain",
            "sofia-sans.woff2",
            "font/woff2",
        ),
        ("herring", "Herring", "app.js", "text/javascript"),
        ("herring", "Herring", "days.json", "application/json"),
        ("drift", "Drift", "app.js", "text/javascript"),
        (
            "drift",
            "Drift",
            "map/land110.bin",
            "application/octet-stream",
        ),
    ] {
        let page = server.get(&format!("/{name}/")).await;
        page.assert_status_ok();
        let title = format!("<title>{title}</title>");
        assert!(page.text().contains(&title), "{name}");
        let response = server
            .get(&format!("/{name}/{file}"))
            .add_header(header::ACCEPT_ENCODING, "gzip")
            .await;
        response.assert_status_ok();
        response.assert_header(header::CONTENT_TYPE, kind);
        response.assert_header(header::CONTENT_ENCODING, "gzip");
        response.assert_header(header::CACHE_CONTROL, "no-cache");

        let response = server.get(&format!("/{name}")).await;
        response.assert_status(StatusCode::PERMANENT_REDIRECT);
        response.assert_header(header::LOCATION, format!("/{name}/"));
        let response = server.get(&format!("/{name}/nothing.js")).await;
        response.assert_status(StatusCode::NOT_FOUND);
    }
    // PLACE-11: `/places` itself is the API, and leads only a browser to the page
    let page = server.get("/places/").await;
    page.assert_status_ok();
    assert!(page.text().contains("<title>Places API</title>"));
    let response = server
        .get("/places")
        .add_header(header::ACCEPT, "text/html")
        .await;
    response.assert_status(StatusCode::TEMPORARY_REDIRECT);
    response.assert_header(header::LOCATION, "/places/");
    for (file, kind) in [
        ("app.js", "text/javascript"),
        ("towns.bin", "application/octet-stream"),
        ("overpass.woff2", "font/woff2"),
    ] {
        let response = server.get(&format!("/places/{file}")).await;
        response.assert_status_ok();
        response.assert_header(header::CONTENT_TYPE, kind);
        response.assert_header(header::CACHE_CONTROL, "no-cache");
    }
    let response = server.get("/places/nothing.js").await;
    response.assert_status(StatusCode::NOT_FOUND);
    // SIDE-9: the other pools have pages of their own, with the files of the first.
    for (place, name) in [
        ("monterey", "Monterey"),
        ("oahu", "Oahu"),
        ("bar-harbor", "Bar Harbor"),
        ("porthleven", "Porthleven"),
    ] {
        let page = server.get(&format!("/tidepool/{place}/")).await;
        page.assert_status_ok();
        let title = format!("<title>{name} tide pool</title>");
        assert!(page.text().contains(&title), "{place}");
        let response = server.get(&format!("/tidepool/{place}")).await;
        response.assert_status(StatusCode::PERMANENT_REDIRECT);
        response.assert_header(header::LOCATION, format!("/tidepool/{place}/"));
    }
    // Nobody can sign in here, so the page does not offer it.
    let me = server.get("/strata/api/me").await;
    me.assert_json(&serde_json::Value::Null);
    let first = server.get("/threeway/api/puzzles/1").await;
    assert_eq!(first.json::<serde_json::Value>()["title"], "Free shipping");
    let inputs = server.get("/tidepool/api/inputs?from=0&to=3600").await;
    inputs.assert_json(&serde_json::json!({ "rules": [], "readings": [] }));
    let pool = server
        .get("/tidepool/api/pool?place=oahu&from=0&to=3600")
        .await;
    pool.assert_json(&serde_json::json!({
        "base": null, "checkpoints": [], "rules": [], "readings": [],
    }));
    // The stream has what was measured for the hours of a year, whatever other tests kept. Only a year
    // that is over is cached.
    let year = jiff::Timestamp::now().in_tz("UTC").unwrap().year();
    let hours = server.get(&format!("/herring/api/hours/{year}")).await;
    hours.assert_status_ok();
    hours.assert_header(header::CACHE_CONTROL, "no-store");
    let hours = hours.json::<serde_json::Value>();
    assert!(hours["hours"].is_array());
    assert!(hours["latest"].as_object().unwrap().contains_key("temp"));
    server
        .get("/herring/api/hours/2025")
        .await
        .assert_status_bad_request();
    // The bottles are at sea, from whatever other tests left in the database.
    let sea = server.get("/drift/api/sea").await;
    sea.assert_status_ok();
    sea.assert_header(header::CACHE_CONTROL, "no-store");
    assert!(sea.json::<serde_json::Value>()["bottles"].is_array());
    server
        .get("/drift/api/bottles/999999")
        .await
        .assert_status(StatusCode::NOT_FOUND);
    // Every puzzle was one file once, also under /static.
    for path in ["/threeway/puzzles.json", "/static/threeway/puzzles.json"] {
        server.get(path).await.assert_status(StatusCode::NOT_FOUND);
    }
}

/// STRATA-2
#[tokio::test]
async fn test_strata_moves_to_its_host_with_a_sign_in() {
    set_workspace_root();
    let config = strata::Config {
        enabled: true,
        origin: "https://strata.example".into(),
        client_id: "id".into(),
        client_secret: "secret".into(),
        session_key: "k".repeat(32),
        ..strata::Config::load()
    };
    let state = strata::service::init(config).ok().unwrap();
    let others = axum::Router::new().fallback(|| async { "others" });
    let server = TestServer::new(mono::with_strata(others, state));
    for path in ["/strata", "/strata/"] {
        let response = server.get(path).await;
        response.assert_status(StatusCode::TEMPORARY_REDIRECT);
        response.assert_header(header::LOCATION, "https://strata.example/");
    }
    for path in ["/", "/api/me", "/strata/data/index.json"] {
        assert_eq!(server.get(path).await.text(), "others", "{path}");
    }
    let own = server
        .get("/api/me")
        .add_header(header::HOST, "strata.example")
        .await;
    own.assert_json(&serde_json::json!({ "wider": false }));
}

/// SIDE-16
#[tokio::test]
async fn test_the_tide_pools_have_a_host_of_their_own() {
    set_workspace_root();
    let state = tidepool::service::init(tidepool::Config::load())
        .await
        .unwrap();
    let others = || Router::new().fallback(|| async { "others" });
    let waiting = Waiting::default();
    let pools = mono::with_tidepool(others(), Some(state), "https://pools.example/", &waiting);
    let server = TestServer::new(pools);
    let at = |host: &'static str, path: &str| server.get(path).add_header(header::HOST, host);

    for (path, name) in [
        ("/", "Quonnie"),
        ("/monterey/", "Monterey"),
        ("/oahu/", "Oahu"),
        ("/bar-harbor/", "Bar Harbor"),
        ("/porthleven/", "Porthleven"),
    ] {
        let page = at("pools.example", path).await;
        page.assert_status_ok();
        page.assert_header(header::CACHE_CONTROL, "no-cache");
        let title = format!("<title>{name} tide pool</title>");
        assert!(page.text().contains(&title), "{path}");
    }
    let folder = at("pools.example", "/oahu").await;
    assert!(folder.status_code().is_redirection());
    folder.assert_header(header::LOCATION, "/oahu/");
    let script = at("pools.example", "/app.js")
        .add_header(header::ACCEPT_ENCODING, "gzip")
        .await;
    script.assert_status_ok();
    script.assert_header(header::CONTENT_ENCODING, "gzip");
    let inputs = at("pools.example", "/api/inputs?from=0&to=3600").await;
    inputs.assert_json(&serde_json::json!({ "rules": [], "readings": [] }));
    inputs.assert_header(header::CACHE_CONTROL, "no-store");
    for path in ["/komino", "/tidepool/", "/static/tidepool/app.js"] {
        let response = at("pools.example", path).await;
        response.assert_status(StatusCode::NOT_FOUND);
    }

    for (host, path, page) in [
        ("www.pools.example", "/", "/"),
        ("www.pools.example", "/oahu/?a=1", "/oahu/?a=1"),
        ("kominick.com", "/tidepool", "/"),
        ("kominick.com", "/tidepool/", "/"),
        ("kominick.com", "/tidepool?a=1", "/?a=1"),
        ("kominick.com", "/tidepool/oahu", "/oahu"),
        ("kominick.com", "/tidepool/oahu/?a=1", "/oahu/?a=1"),
        ("kominick.com", "/tidepool/app.js", "/app.js"),
        ("kominick.com", "/tidepool//evil.example/", "/evil.example/"),
    ] {
        let response = at(host, path).await;
        response.assert_status(StatusCode::PERMANENT_REDIRECT);
        let there = format!("https://pools.example{page}");
        response.assert_header(header::LOCATION, there);
    }
    for path in [
        "/",
        "/tidepool/api/inputs?from=0&to=3600",
        "/tidepools",
        "/static/tidepool/app.js",
    ] {
        let response = at("kominick.com", path).await;
        assert_eq!(response.text(), "others", "{path}");
    }

    // a setting that is no origin leaves the pools where they are
    for origin in ["pools.example", "", "https://"] {
        let app = mono::with_tidepool(others(), None, origin, &waiting);
        let response = TestServer::new(app).get("/tidepool/").await;
        assert_eq!(response.text(), "others", "{origin:?}");
    }
}

/// What a site logs is dropped in production unless `LOG_LEVEL` names it.
#[test]
fn test_production_logs_what_the_sites_it_enables_say() {
    let fly = include_str!("../../../fly.toml");
    let vars: Vec<(&str, &str)> = fly
        .lines()
        .filter_map(|line| line.split_once(" = "))
        .map(|(name, value)| (name.trim(), value.trim().trim_matches('"')))
        .collect();
    let levels = vars
        .iter()
        .find(|(name, _)| *name == "LOG_LEVEL")
        .unwrap()
        .1;
    let enabled: Vec<String> = vars
        .iter()
        .filter(|(_, value)| *value == "true")
        .filter_map(|(name, _)| name.strip_suffix("_ENABLED"))
        .map(str::to_lowercase)
        .collect();
    assert!(enabled.contains(&"nod".to_string()), "{enabled:?}");
    for site in enabled {
        let level = format!("{site}=info");
        assert!(levels.split(',').any(|l| l == level), "{site}: {levels}");
    }
}

/// With mapour disabled (state None) the router is not mounted and the rest
/// of the app still works.
#[tokio::test]
async fn test_mapour_disabled() {
    set_workspace_root();

    let spot_state = spot::service::init(spot::Config::load())
        .await
        .expect("failed to initialize spot state");
    let paste_state = paste::service::init(paste::Config::load())
        .await
        .expect("failed to initialize paste state");
    let state = AppState {
        spot_state,
        paste_state,
        mapour_state: None,
        komino_state: None,
        nod_state: None,
        threeway_state: None,
        tidepool_state: None,
        herring_state: None,
        drift_state: None,
        plume_state: None,
    };
    let server = TestServer::new(app(state, &Waiting::default()));

    server
        .get("/mapour")
        .await
        .assert_status(StatusCode::NOT_FOUND);
    server
        .get("/komino")
        .await
        .assert_status(StatusCode::NOT_FOUND);
    server
        .get("/nod")
        .await
        .assert_status(StatusCode::NOT_FOUND);
    server
        .get("/plume")
        .await
        .assert_status(StatusCode::NOT_FOUND);
    for path in NOD_WELL_KNOWN {
        server.get(path).await.assert_status(StatusCode::NOT_FOUND);
    }
    server.get("/status").await.assert_status_ok();
}

#[tokio::test]
async fn test_git_redirect() {
    let server = get_server().await;
    let response = server
        .get("/some-repo")
        .add_header(header::HOST, "git.jaemk.me")
        .await;
    response.assert_status(StatusCode::TEMPORARY_REDIRECT);
    response.assert_header(header::LOCATION, "https://github.com/jaemk/some-repo");
}

#[tokio::test]
async fn test_favicon_ugh() {
    let server = get_server().await;
    let response = server
        .get("/favicon.ico")
        .add_header(header::HOST, "ugh.kominick.com")
        .await;
    response.assert_status_ok();
}

#[tokio::test]
async fn test_favicon_default() {
    let server = get_server().await;
    let response = server
        .get("/favicon.ico")
        .add_header(header::HOST, "kominick.com")
        .await;
    response.assert_status_ok();
}

#[tokio::test]
async fn test_static_css() {
    let server = get_server().await;
    let response = server.get("/static/css/site.css").await;
    response.assert_status_ok();
    response.assert_header(header::CONTENT_TYPE, "text/css");
}

#[tokio::test]
async fn test_default_host_behavior() {
    let server = get_server().await;
    let response = server
        .get("/")
        .add_header(header::HOST, "unknown.com")
        .await;
    response.assert_status_ok();
    response.assert_header(header::CONTENT_TYPE, "text/html");
}

/// The button that chooses Charlestown.
const TO_CHARLESTOWN: &str = "<button name=\"go\" value=\"home\"";

/// Run a stand-in for api.weather.gov whose forecast opens `hours_ago`, and
/// have outside ask it. Without `alerts` it fails to say which there are.
/// Besides Charlestown it knows Denver, without its hours, and a spot at sea.
async fn fake_weather(hours_ago: i32, alerts: Option<serde_json::Value>) {
    slow_weather(hours_ago, alerts, |_, _| true).await;
}

/// Like [`fake_weather`], and it never answers the requests for which `answers`
/// is false. That gets the path, and how many times it was asked for by then.
/// Returns the paths as they are asked for.
async fn slow_weather(
    hours_ago: i32,
    alerts: Option<serde_json::Value>,
    answers: fn(&str, usize) -> bool,
) -> Arc<Mutex<Vec<String>>> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let forecast_url = format!("{url}/forecast");
    let grid_url = format!("{url}/grid");
    let point = move |at: String| {
        let down = format!("{grid_url}/down");
        let (forecast, grid, zone) = match at.as_str() {
            "41.351691,-71.718995" => (Some(forecast_url), grid_url, "America/New_York"),
            "39.74,-104.99" => (Some(forecast_url), down, "America/Denver"),
            "40,-70" => (None, grid_url, "America/New_York"),
            "35,-90" => return Err(StatusCode::SERVICE_UNAVAILABLE),
            _ => return Err(StatusCode::NOT_FOUND),
        };
        // a town that weather.gov names is not the one that is shown (OUT-10)
        let town = serde_json::json!({"properties": {"city": "Elsewhere", "state": "ZZ"}});
        Ok(axum::Json(serde_json::json!({"properties": {
            "forecast": forecast,
            "forecastGridData": grid,
            "timeZone": zone,
            "relativeLocation": town,
        }})))
    };
    let hour = jiff::SignedDuration::from_hours(1);
    let opens = jiff::Timestamp::now() - hour * hours_ago;
    let periods: Vec<_> = ["First", "Second", "Third"]
        .iter()
        .enumerate()
        .map(|(i, name)| {
            let start = opens + hour * 12 * i as i32;
            serde_json::json!({
                "name": name,
                "startTime": start,
                "endTime": start + hour * 12,
                "isDaytime": i % 2 == 0,
                "temperature": 40 + i,
                "temperatureUnit": "F",
                "windSpeed": "5 mph",
                "windDirection": "W",
                "shortForecast": "Sunny",
                "detailedForecast": format!("{name} detail."),
                "probabilityOfPrecipitation": {"value": null},
            })
        })
        .collect();
    let forecast = serde_json::json!({"properties": {
        "updateTime": opens,
        "periods": periods,
    }});
    let layer = |value: f64| {
        let time = format!("{opens}/P1DT12H");
        serde_json::json!({"values": [{"validTime": time, "value": value}]})
    };
    let grid = serde_json::json!({"properties": {
        "temperature": layer(5.0),
        "windSpeed": layer(20.372),
        "windDirection": layer(290.0),
        "probabilityOfPrecipitation": layer(15.0),
        "relativeHumidity": layer(82.0),
        "skyCover": layer(64.0),
    }});
    let api = axum::Router::new()
        .route(
            "/points/{at}",
            axum::routing::get(
                |axum::extract::Path(at): axum::extract::Path<String>| async move { point(at) },
            ),
        )
        .route(
            "/forecast",
            axum::routing::get(|| async { axum::Json(forecast) }),
        )
        .route("/grid", axum::routing::get(|| async { axum::Json(grid) }))
        .route(
            "/alerts/active",
            axum::routing::get(|uri: axum::http::Uri| async move {
                let known = ["point=41.351691,-71.718995", "point=39.74,-104.99"];
                assert!(known.contains(&uri.query().unwrap()), "{uri}");
                alerts
                    .map(|found| axum::Json(serde_json::json!({ "features": found })))
                    .ok_or(StatusCode::SERVICE_UNAVAILABLE)
            }),
        );
    let asked = Arc::new(Mutex::new(Vec::new()));
    let log = asked.clone();
    let api = api.layer(axum::middleware::from_fn(
        move |request: Request<Body>, next: axum::middleware::Next| {
            let path = request.uri().path().to_string();
            let mut log = log.lock().unwrap();
            log.push(path.clone());
            let times = log.iter().filter(|asked| **asked == path).count();
            async move {
                if !answers(&path, times) {
                    std::future::pending::<()>().await;
                }
                next.run(request).await
            }
        },
    ));
    tokio::spawn(async move { axum::serve(listener, api).await });
    std::env::set_var("WEATHER_API_URL", url);
    asked
}

#[tokio::test]
async fn test_outside_shows_what_is_left_of_the_forecast() {
    let server = get_server().await;
    fake_weather(13, Some(serde_json::json!([]))).await;
    let text = server
        .get("/")
        .add_header(header::HOST, "outside.kominick.com")
        .await;
    text.assert_status_ok();
    assert_eq!(
        text.text(),
        "Second: 41 F, 5 mph W\nSecond detail.\n\nThird: 42 F, 5 mph W\nThird detail."
    );
    let page = server
        .get("/")
        .add_header(header::HOST, "outside.kominick.com")
        .add_header(header::ACCEPT, "text/html")
        .await;
    page.assert_status_ok();
    let html = page.text();
    assert!(html.contains("Charlestown, RI"));
    assert!(html.contains("Second detail."));
    assert!(!html.contains("First detail."));
    assert!(!html.contains("class=\"alerts\""), "there are none");
    // 23 of the 36 hours are left, this one with them
    let hour = "<td class=\"b4\">41&deg;</td><td>WNW 13</td><td>15%</td><td>82%</td><td>64%</td>";
    assert_eq!(html.matches(hour).count(), 23);
    assert!(!html.contains("No hourly forecast"));
}

/// OUT-1, SIDE-12, TICK-38, UI-48
#[tokio::test]
async fn test_sites_can_be_installed() {
    let server = get_server().await;
    fake_weather(0, Some(serde_json::json!([]))).await;
    let get = |host: &str, path: &str| {
        server
            .get(path)
            .add_header(header::HOST, host)
            .add_header(header::ACCEPT, "text/html")
    };
    let (outside, home) = ("outside.kominick.com", "kominick.com");
    // the pools name their files relative to /tidepool/
    for (host, page, files, scope) in [
        (outside, "/", "/static/outside/", "/"),
        (home, "/tick", "/tick/static/", "/tick"),
        (home, "/komino", "/komino/static/", "/komino"),
        (home, "/tidepool/", "", "/tidepool/"),
        (home, "/tidepool/monterey/", "", "/tidepool/"),
        (home, "/tidepool/oahu/", "", "/tidepool/"),
        (home, "/tidepool/bar-harbor/", "", "/tidepool/"),
        (home, "/tidepool/porthleven/", "", "/tidepool/"),
    ] {
        let html = get(host, page).await;
        html.assert_status_ok();
        let html = html.text();
        for (rel, file) in [
            ("manifest", "manifest.webmanifest"),
            ("apple-touch-icon", "icon-192.png"),
        ] {
            let link = format!("<link rel=\"{rel}\" href=\"{files}{file}\"");
            assert!(html.contains(&link), "{link} on {page}");
        }

        let files = if files.is_empty() { scope } else { files };
        // what the manifest names relative to itself
        let whole = |url: &str| match url.strip_prefix("./").unwrap_or(url) {
            url if url.starts_with('/') => url.to_string(),
            url => format!("{files}{url}"),
        };
        let answer = get(host, &format!("{files}manifest.webmanifest")).await;
        answer.assert_status_ok();
        answer.assert_header(header::CONTENT_TYPE, "application/manifest+json");
        let manifest: serde_json::Value = answer.json();
        assert_eq!(manifest["display"], "standalone", "{page}");
        for key in ["start_url", "scope"] {
            let url = manifest[key].as_str().unwrap();
            assert_eq!(whole(url), scope, "{key} of {page}");
        }
        // without one it is the start url
        let id = manifest["id"].as_str().unwrap_or(scope);
        assert_eq!(id, scope, "id of {page}");
        get(host, scope).await.assert_status_ok();
        // every icon is there, at the size it says
        let icons = manifest["icons"].as_array().unwrap();
        let purposes: Vec<_> = icons.iter().map(|icon| &icon["purpose"]).collect();
        assert_eq!(purposes, ["any", "any", "maskable"], "{page}");
        for icon in icons {
            let got = get(host, &whole(icon["src"].as_str().unwrap())).await;
            got.assert_status_ok();
            got.assert_header(header::CONTENT_TYPE, icon["type"].as_str().unwrap());
            let bytes = got.as_bytes();
            let size = |at: usize| u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap());
            assert_eq!(format!("{}x{}", size(16), size(20)), icon["sizes"]);
        }
    }
}

#[tokio::test]
async fn test_outside_opens_with_the_alerts() {
    let server = get_server().await;
    let hour = jiff::SignedDuration::from_hours(1);
    let now = jiff::Timestamp::now();
    let alert = |event: &str, ends: jiff::Timestamp| {
        serde_json::json!({"properties": {
            "event": event,
            "status": "Actual",
            "messageType": "Alert",
            "severity": "Severe",
            "urgency": "Immediate",
            "onset": now - hour * 3,
            "expires": ends,
            "ends": ends,
            "sent": now - hour * 3,
            "senderName": "NWS Boston/Norton MA",
            "description": "* WHAT...South winds with gusts\nup to 60 mph.\n\n* WHERE...<b>Rhode Island</b>.",
            "instruction": "Stay away from windows.",
        }})
    };
    let alerts = serde_json::json!([
        alert("High Wind Warning", now + hour),
        alert("Flood Warning", now - hour),
    ]);
    fake_weather(1, Some(alerts)).await;
    let text = server
        .get("/")
        .add_header(header::HOST, "outside.kominick.com")
        .await;
    text.assert_status_ok();
    let text = text.text();
    assert!(text.starts_with("High Wind Warning until "), "{text}");
    assert!(text.contains("\nSouth winds with gusts up to 60 mph.\n\nFirst: 40 F"));
    assert!(!text.contains("Flood Warning"), "it is over");
    let page = server
        .get("/")
        .add_header(header::HOST, "outside.kominick.com")
        .add_header(header::ACCEPT, "text/html")
        .await;
    page.assert_status_ok();
    let html = page.text();
    assert!(html.contains("class=\"alert high\""));
    assert!(html.contains("High Wind Warning"));
    assert!(html.contains("<b>Where:</b> &lt;b&gt;Rhode Island"));
    assert!(html.contains("Stay away from windows."));
    assert!(html.contains("Issued by NWS Boston"));
    assert!(!html.contains("Flood Warning"));
}

#[tokio::test]
async fn test_outside_says_when_there_is_no_forecast() {
    let server = get_server().await;
    let ask = |accept: &'static str| {
        server
            .get("/")
            .add_header(header::HOST, "outside.kominick.com")
            .add_header(header::ACCEPT, accept)
    };
    // the forecast shows without the alerts, but says so
    fake_weather(1, None).await;
    let page = ask("text/html").await;
    page.assert_status_ok();
    assert!(page.text().contains("check for weather alerts."));
    assert!(page.text().contains("First detail."));
    let text = ask("*/*").await.text();
    assert!(text.starts_with("Couldn't check for weather alerts.\n\nFirst: 40 F"));

    let everything_is_over = 36;
    fake_weather(everything_is_over, Some(serde_json::json!([]))).await;
    let page = ask("text/html").await;
    page.assert_status(StatusCode::BAD_GATEWAY);
    assert!(page.text().contains("No forecast right now"));

    // nothing listens on the discard port
    std::env::set_var("WEATHER_API_URL", "http://127.0.0.1:9");
    let page = ask("text/html").await;
    page.assert_status(StatusCode::BAD_GATEWAY);
    assert!(page.text().contains("No forecast right now"));
    let text = ask("*/*").await;
    text.assert_status(StatusCode::BAD_GATEWAY);
    assert!(text.text().contains("did not answer"));
}

#[tokio::test]
async fn test_outside_at_another_spot() {
    let server = get_server().await;
    let ask = |path: &str, accept: &'static str| {
        server
            .get(path)
            .add_header(header::HOST, "outside.kominick.com")
            .add_header(header::ACCEPT, accept)
    };
    let ends = jiff::Timestamp::now() + jiff::SignedDuration::from_hours(1);
    let alerts = serde_json::json!([{"properties": {
        "event": "High Wind Warning",
        "status": "Actual",
        "messageType": "Alert",
        "severity": "Severe",
        "urgency": "Immediate",
        "ends": ends,
    }}]);
    fake_weather(1, Some(alerts)).await;
    let until = |zone: &str| {
        let ends = ends.in_tz(zone).unwrap();
        let until = ends.strftime("until %a %-I:%M %p").to_string();
        until.replace(":00 ", " ")
    };

    // the times are the spot's, and it is kept to two decimals
    let text = ask("/?at=39.739235,-104.990250", "*/*").await;
    text.assert_status_ok();
    let opening = format!(
        "Denver, CO\n\nHigh Wind Warning {}\n\nFirst: 40 F",
        until("America/Denver")
    );
    assert!(text.text().starts_with(&opening), "{}", text.text());
    let page = ask("/?at=39.74,-104.99", "text/html").await;
    page.assert_status_ok();
    let html = page.text();
    assert!(html.contains("<h1>Denver, CO</h1>"));
    assert!(html.contains("First detail."), "it does without the hours");
    assert!(html.contains("No hourly forecast for this day right now."));
    assert!(html.contains(&until("America/Denver")));
    assert!(html.contains(TO_CHARLESTOWN));

    // and Charlestown is still what shows without one
    let page = ask("/", "text/html").await;
    page.assert_status_ok();
    let html = page.text();
    assert!(html.contains("<h1>Charlestown, RI</h1>"));
    assert!(html.contains(&until("America/New_York")));
    assert!(html.contains("Use my location"));
}

/// OUT-9
#[tokio::test]
async fn test_outside_when_weather_gov_is_slow() {
    let server = get_server().await;
    let ask = |accept: &'static str| {
        server
            .get("/")
            .add_header(header::HOST, "outside.kominick.com")
            .add_header(header::ACCEPT, accept)
    };
    let none = || Some(serde_json::json!([]));
    let in_order = |asked: &Mutex<Vec<String>>| {
        let mut asked = asked.lock().unwrap().clone();
        asked.sort();
        asked
    };

    // the forecast and its hours answer a second request, and the alerts none
    let answers = |path: &str, times| match path {
        "/alerts/active" => false,
        "/forecast" | "/grid" => times == 2,
        _ => true,
    };
    let asked = slow_weather(1, none(), answers).await;
    let began = std::time::Instant::now();
    let (page, text) = tokio::join!(ask("text/html"), ask("*/*"));
    let took = began.elapsed().as_millis();
    assert!((3500..5000).contains(&took), "{took} ms");
    page.assert_status_ok();
    let html = page.text();
    assert!(html.contains("First detail."));
    assert!(!html.contains("No hourly forecast"));
    assert!(html.contains("check for weather alerts."));
    text.assert_status_ok();
    let opening = "Couldn't check for weather alerts.\n\nFirst: 40 F";
    assert!(text.text().starts_with(opening), "{}", text.text());
    // both visitors waited for the same requests
    let point = "/points/41.351691,-71.718995";
    let (alerts, forecast, grid) = ("/alerts/active", "/forecast", "/grid");
    assert_eq!(
        in_order(&asked),
        [alerts, alerts, forecast, forecast, grid, grid, point]
    );

    // Quonnie's answers are there before anyone opens its page, and no other spot is asked for
    let asked = slow_weather(1, none(), |_, times| times == 1).await;
    let keeps = tokio::spawn(mono::outside::keep_home());
    let has_all = async {
        while asked.lock().unwrap().len() < 4 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    let waited = tokio::time::timeout(Duration::from_secs(10), has_all).await;
    waited.expect("it asks for all of them");
    let page = ask("text/html").await;
    page.assert_status_ok();
    let html = page.text();
    assert!(html.contains("First detail."));
    assert!(!html.contains("No hourly forecast"));
    assert!(!html.contains("check for weather alerts."));
    assert_eq!(in_order(&asked), [alerts, forecast, grid, point]);
    keeps.abort();
}

/// OUT-11
#[tokio::test]
async fn test_outside_asks_only_so_much_for_an_address() {
    let server = get_server().await;
    let asked = slow_weather(1, Some(serde_json::json!([])), |_, _| true).await;
    let ask = |path: &str, accept: &'static str, address: &'static str| {
        server
            .get(path)
            .add_header(header::HOST, "outside.kominick.com")
            .add_header(header::ACCEPT, accept)
            .add_header("fly-client-ip", address)
    };
    let (hurried, other) = ("198.51.100.20", "198.51.100.21");
    let denver = "/?at=39.74,-104.99";
    ask(denver, "*/*", other).await.assert_status_ok();
    let before = asked.lock().unwrap().len();

    // there are no forecasts for these, which has to be asked for each
    let elsewhere = |i: usize| format!("/?at=51.51,{i}");
    let mut opened = 0;
    let refused = loop {
        let page = ask(&elsewhere(opened), "text/html", hurried).await;
        if page.status_code() != StatusCode::NOT_FOUND {
            break page;
        }
        opened += 1;
    };
    // one more for each ten seconds that this took
    assert!((16..20).contains(&opened), "{opened}");
    refused.assert_status(StatusCode::TOO_MANY_REQUESTS);
    refused.assert_header(header::RETRY_AFTER, "60");
    let html = refused.text();
    assert!(html.contains("No forecast right now"));
    assert!(html.contains("Too many forecasts were opened"));
    assert!(!html.contains("did not answer"));
    assert!(html.contains(TO_CHARLESTOWN));
    let text = ask(&elsewhere(opened), "*/*", hurried).await;
    text.assert_status(StatusCode::TOO_MANY_REQUESTS);
    assert!(text.text().contains("Too many forecasts were opened"));
    // choosing a place asks too
    let chosen = server
        .post("/outside/places")
        .add_header(header::HOST, "outside.kominick.com")
        .add_header("fly-client-ip", hurried)
        .form(&[("go", "40,-70 At sea")])
        .await;
    chosen.assert_status(StatusCode::SEE_OTHER);
    assert_eq!(asked.lock().unwrap().len(), before + opened);

    // what is kept is still shown, and Quonnie whether it is or not
    let page = ask(denver, "*/*", hurried).await;
    page.assert_status_ok();
    assert!(page.text().contains("First: 40 F"));
    assert_eq!(asked.lock().unwrap().len(), before + opened);
    ask("/", "*/*", hurried).await.assert_status_ok();
    // and others aren't held back
    let page = ask(&elsewhere(opened), "*/*", other).await;
    page.assert_status(StatusCode::NOT_FOUND);
}

/// A tile as the radar's source draws it, 30 dBZ all over.
fn radar_tile() -> Vec<u8> {
    let mut tile = Vec::new();
    let mut encoder = png::Encoder::new(&mut tile, 256, 256);
    encoder.set_color(png::ColorType::Rgba);
    let mut writer = encoder.write_header().unwrap();
    writer
        .write_image_data(&[0x0b, 0x84, 0x0e, 0xff].repeat(256 * 256))
        .unwrap();
    writer.finish().unwrap();
    tile
}

/// Run a stand-in for the radar's source, and have outside ask it. Its tiles
/// are 30 dBZ all over. If the first one asked for is in row 24 the answer is
/// an error, and in row 25 there is none. Without a query, what it says is
/// newest was so two hours ago (OUT-14).
/// Returns how many tiles it was asked for, and when its radar is from.
async fn fake_radar() -> (Arc<AtomicUsize>, jiff::Timestamp) {
    let five_minutes = jiff::TimestampRound::new()
        .smallest(jiff::Unit::Minute)
        .increment(5)
        .mode(jiff::RoundMode::Trunc);
    let seen = jiff::Timestamp::now().round(five_minutes).unwrap();
    let tile = radar_tile();
    let asked = Arc::new(AtomicUsize::new(0));
    let count = asked.clone();
    let images = "/data/gis/images/4326";
    let newest = move |query: Option<String>| {
        let old = if query.is_some() { 0 } else { 2 };
        seen - jiff::SignedDuration::from_hours(old)
    };
    let source = axum::Router::new()
        .route(
            &format!("{images}/USCOMP/n0q_0.json"),
            axum::routing::get(
                move |axum::extract::RawQuery(query): axum::extract::RawQuery| async move {
                    axum::Json(serde_json::json!({"meta": {"valid": newest(query)}}))
                },
            ),
        )
        .route(
            &format!("{images}/hrrr/refd_1080.json"),
            axum::routing::get(
                move |axum::extract::RawQuery(query): axum::extract::RawQuery| async move {
                    let run = newest(query) - jiff::SignedDuration::from_hours(1);
                    axum::Json(serde_json::json!({"model_init_utc": run}))
                },
            ),
        )
        .route(
            "/cache/tile.py/1.0.0/{layer}/{z}/{x}/{y}",
            axum::routing::get(
                move |axum::extract::Path((layer, _, _, y)): axum::extract::Path<(
                    String,
                    u32,
                    u32,
                    String,
                )>,
                      axum::extract::RawQuery(query): axum::extract::RawQuery| async move {
                    let stamp = seen.strftime("%Y%m%d%H%M");
                    assert_eq!(layer, format!("ridge::USCOMP-N0Q-{stamp}"));
                    let before = count.fetch_add(1, Ordering::SeqCst);
                    // long enough for a second request to come in
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                    match y.as_str() {
                        // it gives the same error again for the same address
                        "24.png" if query.is_none() => {
                            return Err(StatusCode::UNPROCESSABLE_ENTITY)
                        }
                        "25.png" if before == 0 => std::future::pending().await,
                        "26.png" => return Err(StatusCode::SERVICE_UNAVAILABLE),
                        "27.png" => return Err(StatusCode::TOO_MANY_REQUESTS),
                        _ => {}
                    }
                    Ok(([(header::CONTENT_TYPE, "image/png")], tile))
                },
            ),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, source).await });
    std::env::set_var("RADAR_API_URL", url);
    (asked, seen)
}

#[tokio::test]
async fn test_radar_lists_its_frames() {
    let server = get_server().await;
    let (_, seen) = fake_radar().await;
    let list = server.get("/outside/radar").await;
    list.assert_status_ok();
    let list: serde_json::Value = list.json();
    let frames = list["frames"].as_array().unwrap();
    let forecast = |f: &&serde_json::Value| f["forecast"].as_bool().unwrap();
    assert_eq!(frames.iter().filter(|f| !forecast(f)).count(), 5);
    // the run began an hour before, and looks 18 ahead
    assert_eq!(frames.iter().filter(forecast).count(), 17 * 4);
    assert_eq!(frames[4]["time"], serde_json::json!(seen));
    let tiles = format!("/outside/radar/seen-{}", seen.strftime("%Y%m%d%H%M"));
    assert_eq!(frames[4]["tiles"], tiles);

    // nothing listens on the discard port
    std::env::set_var("RADAR_API_URL", "http://127.0.0.1:9");
    let list = server.get("/outside/radar").await;
    list.assert_status(StatusCode::BAD_GATEWAY);
    assert_eq!(
        list.json::<serde_json::Value>()["frames"],
        serde_json::json!([])
    );
}

#[tokio::test]
async fn test_radar_tiles_are_fetched_once() {
    let server = get_server().await;
    let (asked, seen) = fake_radar().await;
    let frame = format!("/outside/radar/seen-{}", seen.strftime("%Y%m%d%H%M"));
    let get = |at: &str| {
        let request = server.get(&format!("{frame}/{at}"));
        async move { request.await }
    };

    // two at once, then a third
    let (one, two) = tokio::join!(get("6/19/23.png"), get("6/19/23.png"));
    let three = get("6/19/23.png").await;
    assert_eq!(asked.load(Ordering::SeqCst), 1);
    for tile in [&one, &two, &three] {
        tile.assert_status_ok();
        tile.assert_header(header::CONTENT_TYPE, "image/png");
        tile.assert_header(header::CACHE_CONTROL, "public, max-age=43200, immutable");
        assert!(tile.as_bytes().starts_with(b"\x89PNG"));
        assert_eq!(tile.as_bytes(), one.as_bytes());
    }

    // what the page has no use for isn't asked for
    for at in ["6/19/23", "6/19/x.png", "4/4/5.png", "9/154/190.png"] {
        get(at).await.assert_status(StatusCode::NOT_FOUND);
    }
    let old = server
        .get("/outside/radar/seen-202001010000/6/19/23.png")
        .await;
    old.assert_status(StatusCode::NOT_FOUND);
    assert_eq!(asked.load(Ordering::SeqCst), 1);
}

/// OUT-12
#[tokio::test]
async fn test_radar_tiles_that_fail_are_asked_for_again_at_another_address() {
    let server = get_server().await;
    let (asked, seen) = fake_radar().await;
    let frame = format!("/outside/radar/seen-{}", seen.strftime("%Y%m%d%H%M"));
    let get = |at: &str| {
        let request = server.get(&format!("{frame}/{at}"));
        async move { request.await }
    };

    for _ in 0..2 {
        get("6/19/24.png").await.assert_status_ok();
        assert_eq!(asked.load(Ordering::SeqCst), 2, "the second answer is kept");
    }

    // an error that stays is told as one, and isn't kept
    for requests in [4, 6] {
        let failed = get("6/19/26.png").await;
        failed.assert_status(StatusCode::BAD_GATEWAY);
        failed.assert_header(header::CACHE_CONTROL, "no-store");
        assert_eq!(asked.load(Ordering::SeqCst), requests);
    }

    let refused = get("6/19/27.png").await;
    refused.assert_status(StatusCode::BAD_GATEWAY);
    assert_eq!(
        asked.load(Ordering::SeqCst),
        7,
        "a source that is asked too much isn't asked again"
    );
}

#[tokio::test]
async fn test_radar_tiles_that_take_long_are_asked_for_again() {
    let server = get_server().await;
    let (asked, seen) = fake_radar().await;
    let stamp = seen.strftime("%Y%m%d%H%M");
    let tile = server
        .get(&format!("/outside/radar/seen-{stamp}/6/19/25.png"))
        .await;
    tile.assert_status_ok();
    assert_eq!(asked.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn test_static_files_are_compressed() {
    let server = get_server().await;
    let map = server
        .get("/static/outside/map.json")
        .add_header(header::ACCEPT_ENCODING, "gzip")
        .await;
    map.assert_status_ok();
    map.assert_header(header::CONTENT_ENCODING, "gzip");
    let whole = server.get("/static/outside/map.json").await;
    assert!(!whole.headers().contains_key(header::CONTENT_ENCODING));
    assert!(map.as_bytes().len() * 2 < whole.as_bytes().len());
}

#[tokio::test]
async fn test_outside_at_a_spot_without_a_forecast() {
    let server = get_server().await;
    let ask = |path: &str, accept: &'static str| {
        server
            .get(path)
            .add_header(header::HOST, "outside.kominick.com")
            .add_header(header::ACCEPT, accept)
    };
    fake_weather(1, Some(serde_json::json!([]))).await;
    let london = "/?at=51.51,-0.13";
    let at_sea = "/?at=40,-70";
    for path in [london, at_sea] {
        let page = ask(path, "text/html").await;
        page.assert_status(StatusCode::NOT_FOUND);
        assert!(page.text().contains("No forecast for this spot"));
        assert!(page.text().contains("only has forecasts for land"));
        let text = ask(path, "*/*").await;
        text.assert_status(StatusCode::NOT_FOUND);
        assert!(text.text().starts_with("The National Weather Service only"));
    }

    let page = ask("/?at=Denver", "text/html").await;
    page.assert_status(StatusCode::BAD_REQUEST);
    assert!(page.text().contains("a latitude and a longitude"));

    // an outage isn't told as there being no forecasts, or no alerts
    let page = ask("/?at=35,-90", "text/html").await;
    page.assert_status(StatusCode::BAD_GATEWAY);
    assert!(page.text().contains("No forecast right now"));
    assert!(page.text().contains("check for weather alerts."));
    assert!(page.text().contains(TO_CHARLESTOWN));
}

/// OUT-3
#[tokio::test]
async fn test_outside_searches_for_places() {
    let server = get_server().await;
    let ask = |path: &str, accept: &'static str| {
        server
            .get(path)
            .add_header(header::HOST, "outside.kominick.com")
            .add_header(header::ACCEPT, accept)
    };
    let page = ask("/?q=Denver", "text/html").await;
    page.assert_status_ok();
    let html = page.text();
    let button = "<button name=\"go\" value=\"39.74,-104.9";
    assert!(html.contains(button), "{html}");
    assert!(html.contains(" Denver, CO\"><b>Denver, CO</b> <span>Denver County</span>"));
    assert!(html.contains(TO_CHARLESTOWN));
    assert!(html.contains(
        "<p>Place names are from <a href=\"https://www.geonames.org\">GeoNames</a> (<a href=\"https://creativecommons.org/licenses/by/4.0/\">CC BY 4.0</a>).</p>"
    ));
    assert!(html.contains("/static/outside/search.js"));
    // a search is not an outage
    assert!(!html.contains("No forecast right now"));
    assert!(!html.contains("No forecast for this spot"));

    // the state needs no comma, and text with a name and a state is not taken for another name
    for path in [
        "/?q=Newport,+RI",
        "/?q=Newport+RI",
        "/?q=newport+rhode+island",
    ] {
        let text = ask(path, "*/*").await;
        text.assert_status_ok();
        let text = text.text();
        assert!(
            text.starts_with("Newport, RI (Newport County): outside.kominick.com/?at=41.4"),
            "{path}: {text}"
        );
    }
    let text = ask("/?q=Port+Washington", "*/*").await.text();
    assert!(text.starts_with("Port Washington, NY"), "{text}");
    let text = ask("/?q=San+Juan+Puerto+Rico", "*/*").await.text();
    assert!(text.starts_with("San Juan, PR"), "{text}");

    // misspelled
    let text = ask("/?q=Provedence,+RI", "*/*").await.text();
    assert!(text.starts_with("Providence, RI"), "{text}");

    // a ZIP code is in the name, also in the one that is remembered
    let text = ask("/?q=02813", "*/*").await.text();
    assert!(
        text.starts_with("Charlestown, RI 02813 (Washington County): outside.kominick.com/?at=41."),
        "{text}"
    );
    let html = ask("/?q=02813", "text/html").await.text();
    assert!(
        html.contains(" Charlestown, RI 02813\"><b>Charlestown, RI 02813</b>"),
        "{html}"
    );

    // no more than 8, and nothing found
    let text = ask("/?q=Springfield", "*/*").await.text();
    assert_eq!(text.lines().count(), 8, "{text}");
    let page = ask("/?q=Qqqqqxz", "text/html").await;
    page.assert_status_ok();
    assert!(page.text().contains("No place found for Qqqqqxz"));
    let text = ask("/?q=Qqqqqxz", "*/*").await.text();
    assert_eq!(text, "No place found for Qqqqqxz.\n");

    // what is searched for is escaped
    let html = ask("/?q=%22%3E%3Cscript%3Ealert(1)%3C/script%3E", "text/html").await;
    let html = html.text();
    assert!(!html.contains("<script>alert"), "{html}");
    assert!(html.contains("No place found for"));
}

/// OUT-8
#[tokio::test]
async fn test_outside_lists_the_same_places_while_a_search_is_typed() {
    let server = get_server().await;
    fake_weather(1, Some(serde_json::json!([]))).await;
    let get = |path: String, accept: &'static str| {
        server
            .get(&path)
            .add_header(header::HOST, "outside.kominick.com")
            .add_header(header::ACCEPT, accept)
    };
    for (text, count) in [("Springfield", 8), ("02813", 1), ("Qqqqqxz", 0)] {
        // what the page's script asks for
        let typed: serde_json::Value = get(format!("/places?q={text}"), "*/*").await.json();
        let typed: Vec<String> = typed["places"]
            .as_array()
            .unwrap()
            .iter()
            .map(|place| {
                let zip = place["zip"].as_str().map(|zip| format!(" {zip}"));
                let name = place["name"].as_str().unwrap();
                let state = place["state"].as_str().unwrap();
                format!("<b>{name}, {state}{}</b>", zip.unwrap_or_default())
            })
            .collect();
        assert_eq!(typed.len(), count, "{text}");
        let html = get(format!("/?q={text}"), "text/html").await.text();
        let mut rest = html.as_str();
        for name in typed {
            let (_, after) = rest.split_once(&name).expect("it isn't next in the page");
            rest = after;
        }
    }
    // there is one search, and this is only where the choice goes
    let old = get("/outside/places?q=Newport".to_string(), "*/*").await;
    old.assert_status(StatusCode::METHOD_NOT_ALLOWED);
}

/// PLACE-9
#[tokio::test]
async fn test_places_are_found_for_pages_of_any_site() {
    let server = get_server().await;
    let answer = server
        .get("/places?q=Provedence,+RI&limit=1")
        .add_header(header::HOST, "kominick.com")
        .add_header(header::ORIGIN, "https://example.com")
        .await;
    answer.assert_status_ok();
    answer.assert_header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    answer.assert_header(header::CACHE_CONTROL, "public, max-age=86400");
    let found: serde_json::Value = answer.json();
    assert_eq!(found["places"].as_array().unwrap().len(), 1);
    assert_eq!(found["places"][0]["name"], "Providence");
    assert_eq!(found["places"][0]["state"], "RI");

    // the town of a spot, on the weather page's own host too
    for host in ["kominick.com", "outside.kominick.com"] {
        let answer = server
            .get("/places?at=41.49,-71.31")
            .add_header(header::HOST, host)
            .await;
        answer.assert_status_ok();
        let found: serde_json::Value = answer.json();
        assert_eq!(found["places"].as_array().unwrap().len(), 1);
        assert_eq!(found["places"][0]["name"], "Newport");
    }

    // a browser that asks first what a page may do is told that it can only search
    let first = server
        .method(axum::http::Method::OPTIONS, "/places")
        .add_header(header::HOST, "kominick.com")
        .add_header(header::ORIGIN, "https://example.com")
        .add_header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
        .await;
    first.assert_status_ok();
    first.assert_header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    first.assert_header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET");
}

/// OUT-4, OUT-5, OUT-6, OUT-7
#[tokio::test]
async fn test_outside_remembers_places() {
    let server = get_server().await;
    fake_weather(1, Some(serde_json::json!([]))).await;
    let open = |path: &'static str, accept: &'static str, cookie: &str| {
        server
            .get(path)
            .add_header(header::HOST, "outside.kominick.com")
            .add_header(header::ACCEPT, accept)
            .add_header(header::COOKIE, cookie)
    };
    let press = |cookie: &str, form: &[(&str, &str)]| {
        server
            .post("/outside/places")
            .add_header(header::HOST, "outside.kominick.com")
            .add_header(header::COOKIE, cookie)
            .form(form)
    };
    let set = |response: &axum_test::TestResponse| -> Option<String> {
        let cookie = response.headers().get(header::SET_COOKIE)?;
        Some(cookie.to_str().unwrap().to_string())
    };
    let value = |cookie: String| cookie.split(';').next().unwrap().to_string();
    let title = |html: &str| {
        let (_, rest) = html.split_once("<h1>").unwrap();
        rest.split_once("</h1>").unwrap().0.to_string()
    };

    // nothing is kept of a visitor who chooses nothing
    let page = open("/", "text/html", "").await;
    assert_eq!(title(&page.text()), "Charlestown, RI");
    assert_eq!(set(&page), None);

    let chosen = press("", &[("go", "39.739235,-104.99 Mile High")]).await;
    chosen.assert_status(StatusCode::SEE_OTHER);
    chosen.assert_header(header::LOCATION, "/?at=39.74,-104.99");
    let cookie = set(&chosen).unwrap();
    for part in [
        "outside=",
        "HttpOnly",
        "Secure",
        "SameSite=Lax",
        "Path=/",
        "Max-Age=31536000",
    ] {
        assert!(cookie.contains(part), "{part} in {cookie}");
    }
    let denver = value(cookie);

    // opening the page shows it and keeps it for another year
    let page = open("/", "text/html", &denver).await;
    assert_eq!(set(&page).map(value).as_ref(), Some(&denver));
    let html = page.text();
    assert_eq!(title(&html), "Mile High");
    assert!(html.contains("Save this place"));
    assert!(
        !html.contains("data-follow"),
        "it isn't where the browser is"
    );
    let text = open("/", "*/*", &denver).await;
    assert!(
        text.text().starts_with("First: 40 F"),
        "it is Charlestown's"
    );
    assert_eq!(set(&text), None);
    // a link's spot isn't one that was chosen
    let link = open("/?at=41.351691,-71.718995", "text/html", &denver).await;
    assert_eq!(set(&link), None);

    let saved = press(&denver, &[("save", "39.74,-104.99 Mile High")]).await;
    saved.assert_header(header::LOCATION, "/?at=39.74,-104.99");
    let saved = value(set(&saved).unwrap());
    let html = open("/", "text/html", &saved).await.text();
    assert!(html
        .contains("<button name=\"go\" value=\"39.74,-104.99 Mile High\" aria-current=\"true\">"));
    assert!(html.contains("Remove this place"));

    // Charlestown is back, and Denver is still listed
    let home = press(&saved, &[("go", "home")]).await;
    home.assert_header(header::LOCATION, "/");
    let home = value(set(&home).unwrap());
    let html = open("/", "text/html", &home).await.text();
    assert_eq!(title(&html), "Charlestown, RI");
    assert!(html.contains("value=\"39.74,-104.99 Mile High\""));

    // the last of them leaves no cookie
    let removed = press(&home, &[("remove", "39.74,-104.99 Mile High")]).await;
    removed.assert_header(header::LOCATION, "/?at=39.74,-104.99");
    let cookie = set(&removed).unwrap();
    assert!(
        cookie.starts_with("outside=;") && cookie.contains("Max-Age=0"),
        "{cookie}"
    );

    // where the browser is, which is called after its town (OUT-10)
    let here = press("", &[("go", "39.74,-104.99"), ("located", "1")]).await;
    let here = value(set(&here).unwrap());
    let html = open("/", "text/html", &here).await.text();
    assert_eq!(title(&html), "Denver, CO");
    assert!(html.contains("data-follow=\"39.74,-104.99\""));

    // without forecasts there it stays with what it had, unless that can't be told
    let at_sea = press(&denver, &[("go", "40,-70 The Sea")]).await;
    at_sea.assert_header(header::LOCATION, "/?at=40,-70");
    assert_eq!(set(&at_sea).map(value).as_ref(), Some(&denver));
    let unsure = press(&denver, &[("go", "35,-90 Memphis")]).await;
    assert_ne!(set(&unsure).map(value).as_ref(), Some(&denver));

    for bad in [
        &[("go", "Denver")],
        &[("save", "91,0 X")],
        &[("remove", "")],
        &[("x", "1,1")],
    ] {
        let refused = press(&denver, bad).await;
        refused.assert_status(StatusCode::BAD_REQUEST);
        assert_eq!(set(&refused), None);
    }
    let foreign = press("", &[("go", "39.74,-104.99")])
        .add_header("sec-fetch-site", "cross-site")
        .await;
    foreign.assert_status(StatusCode::FORBIDDEN);
    assert_eq!(set(&foreign), None);
}

/// What is logged while `work` runs, as in production: the json of each line.
async fn logged<T>(work: impl Future<Output = T>) -> (T, Vec<Value>) {
    #[derive(Clone, Default)]
    struct Log(Arc<Mutex<Vec<u8>>>);
    impl std::io::Write for Log {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().write(bytes)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let fly = include_str!("../../../fly.toml");
    let levels = fly.lines().find_map(|line| {
        let (name, value) = line.split_once(" = ")?;
        (name.trim() == "LOG_LEVEL").then(|| value.trim().trim_matches('"'))
    });
    // what is slow is counted for the whole program: no other test adds to it meanwhile, and what an
    // earlier one left to tell isn't told here
    set_workspace_root();
    trace::tell_slow();
    let log = Log::default();
    let to = log.clone();
    let subscriber = tracing_subscriber::fmt()
        .json()
        .with_current_span(false)
        .with_env_filter(levels.unwrap())
        .with_writer(move || to.clone())
        .finish();
    let done = {
        // for this thread, which is the only one of a test
        let _guard = tracing::subscriber::set_default(subscriber);
        work.await
    };
    let log = log.0.lock().unwrap();
    let lines = str::from_utf8(&log).unwrap().lines();
    (
        done,
        lines.map(|l| serde_json::from_str(l).unwrap()).collect(),
    )
}

/// Those of `lines` about something slow, which are all as the watcher's own tests have them
/// (`watch/slow.log`), but for the numbers. So what it makes of them there is what it does with these.
fn slow(lines: &[Value]) -> Vec<&Value> {
    let known = include_str!("../../../watch/slow.log");
    let shape = |line: &Value| {
        let mut line = line.clone();
        line.as_object_mut().unwrap().remove("timestamp");
        // the stand-ins are all here
        let line = line.to_string().replace("127.0.0.1", "api.weather.gov");
        let parts = line.split(|c: char| c.is_ascii_digit());
        let parts: Vec<_> = parts.filter(|part| !part.is_empty()).collect();
        parts.join("#")
    };
    let known: Vec<_> = known
        .lines()
        .map(|line| shape(&serde_json::from_str(line).unwrap()))
        .collect();
    let about = |line: &&Value| {
        let target = line["target"].as_str().unwrap();
        line["fields"]["slow"] == true || target.starts_with("sqlx::")
    };
    let slow: Vec<_> = lines.iter().filter(about).collect();
    for line in &slow {
        assert!(
            known.contains(&shape(line)),
            "not in watch/slow.log: {line}"
        );
    }
    slow
}

fn get(path: &str) -> Request<Body> {
    let request = Request::builder().uri(path);
    let request = request.header(header::HOST, "outside.kominick.com");
    request.body(Body::empty()).unwrap()
}

const OVER_A_SECOND: Duration = Duration::from_millis(1100);

/// WATCH-11
#[tokio::test]
async fn test_a_slow_request_is_marked_and_a_fast_one_is_not() {
    let wait = || tokio::time::sleep(OVER_A_SECOND);
    let stream = move || async move {
        let body = async move {
            wait().await;
            Ok::<_, std::convert::Infallible>("made while it is sent")
        };
        Body::from_stream(futures_util::stream::once(body))
    };
    let router = Router::new()
        .route("/fast", routing::get(|| async {}))
        .route("/slow/{token}", routing::get(wait))
        .route(
            "/broken",
            routing::get(move || async move {
                wait().await;
                StatusCode::INTERNAL_SERVER_ERROR
            }),
        )
        .route("/stream", routing::get(stream))
        .layer(axum::middleware::from_fn(
            mono::middleware::trace_middleware,
        ));
    let ask = |path: &str| router.clone().oneshot(get(path));
    let slow_path = format!("/slow/{}?q=secret", "ab".repeat(32));
    let (_, lines) = logged(async {
        ask("/fast").await.unwrap();
        tokio::join!(
            async { ask(&slow_path).await.unwrap() },
            async { ask("/broken").await.unwrap() },
            async {
                let answer = ask("/stream").await.unwrap();
                let body = axum::body::to_bytes(answer.into_body(), 100).await;
                assert_eq!(body.unwrap(), "made while it is sent");
            },
        );
        // two that leave: one early, which was nothing slow, and one late
        for patience in [Duration::from_millis(10), Duration::from_millis(1050)] {
            let left = tokio::time::timeout(patience, ask(&slow_path));
            assert!(left.await.is_err());
        }
    })
    .await;

    let field = |line: &Value, name: &str| line["fields"][name].clone();
    let paths: Vec<_> = lines.iter().map(|line| field(line, "path")).collect();
    let token = "/slow/(token)";
    assert_eq!(paths[..2], ["/fast", "/stream"], "{lines:?}");
    assert_eq!(lines.len(), 5, "{lines:?}");
    for quick in &lines[..2] {
        assert!(quick["fields"]["ms"].as_u64().unwrap() < 1000, "{quick}");
        assert_eq!(quick["fields"].get("slow"), None);
    }
    let slow = slow(&lines);
    assert_eq!(slow.len(), 3, "{slow:?}");
    for line in &slow {
        assert!(field(line, "ms").as_u64().unwrap() > 1000, "{line}");
    }
    let find = |path: &str| slow.iter().find(|line| field(line, "path") == path);
    // the level is still that of the status
    let answered = find(token).unwrap();
    assert_eq!(answered["level"], "INFO");
    assert_eq!(field(answered, "status"), "200 OK");
    assert_eq!(find("/broken").unwrap()["level"], "ERROR");
    let left = slow.last().unwrap();
    assert_eq!(field(left, "path"), token);
    assert_eq!(field(left, "message"), "ended without an answer");
    assert_eq!(field(left, "status"), Value::Null);
    assert!(!format!("{lines:?}").contains("secret"));
}

/// Run a stand-in for the radar's source, and have outside ask it. It never answers the first request
/// for a tile, and any other after a third of a second. Returns the addresses of that many tiles.
async fn slow_radar(tiles: u32) -> Vec<String> {
    let known = Arc::new(Mutex::new(std::collections::HashSet::new()));
    let source = Router::new().fallback(move |uri: axum::http::Uri| {
        let is_new = known.lock().unwrap().insert(uri);
        async move {
            if is_new {
                std::future::pending::<()>().await;
            }
            tokio::time::sleep(Duration::from_millis(333)).await;
            radar_tile()
        }
    });
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, source).await });
    std::env::set_var("RADAR_API_URL", url);
    let stamp = jiff::Timestamp::now().strftime("%Y%m%d%H%M");
    (0..tiles)
        .map(|i| format!("/outside/radar/seen-{stamp}/8/77/{}.png", 90 + i))
        .collect()
}

/// The milliseconds of each step that a line about a slow tile tells of.
fn steps(line: &Value) -> Vec<(u64, String)> {
    let said = line["fields"]["message"].as_str().unwrap();
    let (_, steps) = said.split_once(" ms: ").unwrap();
    let steps = steps.split(", ").map(|step| {
        let (ms, name) = step.split_once(" ms ").unwrap();
        (ms.parse().unwrap(), name.to_string())
    });
    steps.collect()
}

/// WATCH-11
#[tokio::test]
async fn test_slow_radar_tiles_say_where_their_time_went() {
    let app = get_app().await;
    let tiles = slow_radar(10).await;
    let ask = |i: usize| app.clone().oneshot(get(&tiles[i]));
    let about = |what: &str, lines: &[Value]| {
        let starts = |line: &&&Value| {
            let said = line["fields"]["message"].as_str();
            said.is_some_and(|said| said.starts_with(what))
        };
        let line = slow(lines).iter().find(starts).copied().cloned();
        line.unwrap_or_else(|| panic!("no {what} in {lines:?}"))
    };
    let theirs = "waiting for another visitor's fetch";
    let (turn, first) = ("waiting for a turn", "first try");
    let (second, paint) = ("second try after a timeout", "repainting");
    let names = |laps: &[(u64, String)]| -> Vec<_> { laps.iter().map(|l| l.1.clone()).collect() };

    // the first visitor leaves, and the second waited for that fetch until then
    let (_, left) = logged(async {
        let leaves = tokio::time::timeout(OVER_A_SECOND, ask(0));
        let (left, stays) = tokio::join!(leaves, ask(0));
        assert!(left.is_err());
        assert_eq!(stays.unwrap().status(), StatusCode::OK);
        trace::tell_slow();
    })
    .await;
    let tile = about("slow radar tile: ", &left);
    assert_eq!(tile["fields"]["count"], 2, "{tile}");
    let laps = steps(&tile);
    assert_eq!(names(&laps), [theirs, turn, first, paint]);
    assert!(laps[0].0 >= 1000 && laps[2].0 >= 300, "{laps:?}");

    // one more than are fetched at a time, so the last one waits for a turn too
    let (_, queue) = logged(async {
        let mut all = tokio::task::JoinSet::new();
        for i in 1..10 {
            all.spawn(ask(i));
        }
        for answer in all.join_all().await {
            assert_eq!(answer.unwrap().status(), StatusCode::OK);
        }
        trace::tell_slow();
    })
    .await;
    let tile = about("slow radar tile: ", &queue);
    assert_eq!(tile["fields"]["count"], 9, "{tile}");
    let laps = steps(&tile);
    assert_eq!(names(&laps), [theirs, turn, first, second, paint]);
    // now and then two of them share a lock, and then it's the other's fetch that one waits for
    assert!(laps[0].0 + laps[1].0 >= 2000, "{laps:?}");
    assert!(laps[2].0 >= 1900 && laps[3].0 >= 300, "{laps:?}");
    let all: u64 = laps.iter().map(|lap| lap.0).sum();
    let ms = tile["fields"]["ms"].as_u64().unwrap();
    assert!(all <= ms && ms - all <= 5, "{all} of {ms}: {laps:?}");
    // each first try, by the source's name alone
    let calls = about("slow call to 127.0.0.1: ", &queue);
    assert!(calls["fields"]["count"].as_u64().unwrap() >= 9, "{calls}");

    // which tile it was says where a visitor is
    let frame = tiles[0].split('/').nth(3).unwrap();
    let all = format!("{left:?}{queue:?}");
    for part in [frame, "77/", ".png", "tile.py", "N0Q"] {
        assert!(!all.contains(part), "{part}: {all}");
    }
}

/// WATCH-11
#[tokio::test]
async fn test_a_slow_database_is_told_of_with_whose_it_is() {
    let url = spot::Config::load().db_url;
    let db = common::db::init_pool_sized(&url, 1).unwrap();
    // it connects before anything is measured
    sqlx::query("SELECT 1").execute(&db).await.unwrap();
    let sleep = |db: common::db::DbPool| async move {
        let slept = sqlx::query("SELECT pg_sleep(1.1)").execute(&db).await;
        slept.unwrap();
    };
    // one asks for itself and one in the background, and the second waits for the one connection
    let (here, there) = (db.clone(), db.clone());
    let site = Router::new()
        .route("/here", routing::get(move || sleep(here)))
        .route(
            "/there",
            routing::get(move || async move { trace::spawn(sleep(there)).await.unwrap() }),
        );
    let site = Waiting::default().gate("spot", site, Router::new());
    let (_, lines) = logged(async {
        let ask = |path| site.clone().oneshot(get(path));
        let (here, there) = tokio::join!(ask("/here"), ask("/there"));
        assert_eq!(here.unwrap().status(), StatusCode::OK);
        assert_eq!(there.unwrap().status(), StatusCode::OK);
    })
    .await;
    let slow = slow(&lines);
    for line in &slow {
        assert_eq!(line["spans"][0]["site"], "spot", "{line}");
    }
    let seconds = |target: &str, name: &str| -> Vec<_> {
        let lines = slow.iter().filter(|line| line["target"] == target);
        lines
            .map(|line| line["fields"][name].as_f64().unwrap())
            .collect()
    };
    let statements = seconds("sqlx::query", "elapsed_secs");
    let waits = seconds("sqlx::pool::acquire", "acquired_after_secs");
    assert_eq!((statements.len(), waits.len()), (2, 1), "{lines:?}");
    assert!(statements.iter().chain(&waits).all(|secs| *secs > 1.0));
}

/// WATCH-11
#[tokio::test]
async fn test_what_a_site_does_in_the_background_is_logged_as_its_own() {
    let url = spot::Config::load().db_url;
    let (done, is_done) = tokio::sync::oneshot::channel();
    let db = common::db::init_pool(&url).unwrap();
    let one = Site::new("one", &db, true, || {
        trace::spawn(async {
            tracing::warn!("at work");
            done.send(()).unwrap();
        });
    });
    let (_, lines) = logged(async {
        startup::run(vec![one], Waiting::default(), None, QUICK)
            .await
            .unwrap();
        is_done.await.unwrap();
    })
    .await;
    let said = |line: &&Value| line["fields"]["message"] == "at work";
    let line = lines.iter().find(said).unwrap();
    assert_eq!(line["spans"][0]["site"], "one", "{line}");
}

/// WATCH-11
#[tokio::test]
async fn test_the_program_says_when_it_stood_still() {
    let free = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = free.local_addr().unwrap().port();
    drop(free);
    let mut running = program(port, &spot::Config::load().db_url);
    let mut running = running.env("LOG_JSON", "true").spawn().unwrap();
    let signal = |name: &'static str| {
        let id = running.id().unwrap().to_string();
        let sent = std::process::Command::new("kill")
            .args([name, &id])
            .status();
        assert!(sent.unwrap().success());
    };
    let status = format!("http://127.0.0.1:{port}/status");
    let watched = async {
        while reqwest::get(&status).await.is_err() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        signal("-STOP");
        let asked = tokio::spawn(reqwest::get(status.clone()));
        tokio::time::sleep(Duration::from_millis(1600)).await;
        signal("-CONT");
        asked.await.unwrap().unwrap();
    };
    tokio::time::timeout(Duration::from_secs(60), watched)
        .await
        .expect("it answers");

    use tokio::io::{AsyncBufReadExt, BufReader};
    let mut said = BufReader::new(running.stdout.take().unwrap()).lines();
    let mut timed = false;
    let stalled = async {
        loop {
            let line = said.next_line().await.unwrap().expect("it runs");
            let line: Value = serde_json::from_str(&line).unwrap();
            timed |= line["fields"]["path"] == "/status" && line["fields"]["ms"].is_u64();
            let message = line["fields"]["message"].as_str().unwrap_or_default();
            // a busy machine can have shorter ones of its own
            let long = line["fields"]["ms"].as_u64() >= Some(1000);
            if message.starts_with("stalled: ") && long {
                return line;
            }
        }
    };
    let line = tokio::time::timeout(Duration::from_secs(30), stalled)
        .await
        .expect("it says so");
    assert_eq!(slow(&[line]).len(), 1);
    assert!(timed);
}
