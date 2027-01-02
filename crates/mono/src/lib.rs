pub mod config;
pub mod databases;
pub mod dev;
pub mod flip;
pub mod handlers;
pub mod holidays;
pub mod homepage;
pub mod middleware;
pub mod outside;
pub mod places_api;
pub mod startup;
pub mod ugh;

use axum::{
    extract::{FromRef, Request},
    http::{header, HeaderValue, Uri},
    middleware as axum_middleware,
    response::{IntoResponse, Redirect},
    routing::{any, get, post},
    Router,
};
use startup::{Site, Waiting};
use tera::Tera;
use tower::{Layer, ServiceExt};
use tower_http::{
    compression::CompressionLayer, services::ServeDir, set_header::SetResponseHeaderLayer,
};

pub use common::{Error, Result};
pub use config::CONFIG;

lazy_static::lazy_static! {
    pub static ref TERA: Tera = compile_templates("templates/**/*.html");
}

fn compile_templates(glob: &str) -> Tera {
    let mut tera = Tera::new();
    if let Err(e) = tera.load_from_glob(glob) {
        panic!("unable to compile tera templates: {e}");
    }
    tera
}

/// Compile the workspace templates from an absolute path so tests do not
/// depend on the process working directory (the shared `TERA` glob is
/// relative to the workspace root).
#[cfg(test)]
pub(crate) fn workspace_tera() -> Tera {
    let glob = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent() // crates/
        .unwrap()
        .parent() // workspace root
        .unwrap()
        .join("templates/**/*.html");
    compile_templates(glob.to_str().unwrap())
}

#[derive(Clone)]
pub struct AppState {
    pub spot_state: spot::SpotState,
    pub paste_state: paste::State,
    // None when mapour is disabled (MAPOUR_ENABLED != true); the mapour
    // router is only mounted when this is Some
    pub mapour_state: Option<mapour::State>,
    // None when komino is disabled (KOMINO_ENABLED != true)
    pub komino_state: Option<komino::State>,
    // None when nod is disabled (NOD_ENABLED != true)
    pub nod_state: Option<nod::State>,
    // None when threeway has no database (THREEWAY_ENABLED != true)
    pub threeway_state: Option<threeway::State>,
    // None when the tide pool has no readings (TIDEPOOL_ENABLED != true)
    pub tidepool_state: Option<tidepool::State>,
    // None when the stream has no measurements (HERRING_ENABLED != true)
    pub herring_state: Option<herring::State>,
    // None when the bottles have no database (DRIFT_ENABLED != true)
    pub drift_state: Option<drift::State>,
    // None when plume is disabled (PLUME_ENABLED != true)
    pub plume_state: Option<plume::State>,
}

impl AppState {
    /// The sites with a database, for [`startup::run`].
    pub fn sites(&self) -> Vec<Site> {
        let (spot, paste) = (self.spot_state.clone(), self.paste_state.clone());
        let mut sites = vec![
            Site::new("spot", &spot.pool.clone(), true, move || {
                spot::service::start(&spot)
            }),
            Site::new("paste", &paste.db.clone(), true, move || {
                paste::service::start(&paste)
            }),
        ];
        if let Some(state) = self.mapour_state.clone() {
            sites.push(Site::new("mapour", &state.db.clone(), true, move || {
                mapour::service::start(&state)
            }));
        }
        if let Some(state) = self.komino_state.clone() {
            sites.push(Site::new("komino", &state.db.clone(), true, move || {
                komino::service::start(&state)
            }));
        }
        if let Some(state) = self.nod_state.clone() {
            sites.push(Site::new("nod", &state.db.clone(), true, move || {
                nod::service::start(&state)
            }));
        }
        if let Some(state) = &self.threeway_state {
            sites.push(Site::new("threeway", &state.db, false, || {}));
        }
        if let Some(state) = self.tidepool_state.clone() {
            sites.push(Site::new("tidepool", &state.db.clone(), false, move || {
                tidepool::service::start(&state)
            }));
        }
        if let Some(state) = self.herring_state.clone() {
            sites.push(Site::new("herring", &state.db.clone(), false, move || {
                herring::service::start(&state)
            }));
        }
        if let Some(state) = self.drift_state.clone() {
            sites.push(Site::new("drift", &state.db.clone(), false, move || {
                drift::service::start(&state)
            }));
        }
        if let Some(state) = self.plume_state.clone() {
            sites.push(Site::new("plume", &state.db.clone(), false, move || {
                plume::service::start(&state)
            }));
        }
        sites
    }
}

impl FromRef<AppState> for spot::SpotState {
    fn from_ref(state: &AppState) -> Self {
        state.spot_state.clone()
    }
}

impl FromRef<AppState> for paste::State {
    fn from_ref(state: &AppState) -> Self {
        state.paste_state.clone()
    }
}

impl FromRef<AppState> for mapour::State {
    fn from_ref(state: &AppState) -> Self {
        state
            .mapour_state
            .clone()
            .expect("mapour handlers are not mounted when mapour is disabled")
    }
}

impl FromRef<AppState> for komino::State {
    fn from_ref(state: &AppState) -> Self {
        state
            .komino_state
            .clone()
            .expect("komino handlers are not mounted when komino is disabled")
    }
}

impl FromRef<AppState> for nod::State {
    fn from_ref(state: &AppState) -> Self {
        state
            .nod_state
            .clone()
            .expect("nod handlers are not mounted when nod is disabled")
    }
}

/// All the sites. Those that are `waiting` say that they are back soon.
pub fn app(state: AppState, waiting: &Waiting) -> Router {
    let databases = state.sites().into_iter().map(|site| (site.name, site.db));
    let databases = databases::router(databases.collect(), waiting.clone());
    let soon = || Router::new().fallback(handlers::back_soon);
    let threeway = waiting.gate(
        "threeway",
        threeway::service::router(state.threeway_state.clone()),
        files_only(threeway::service::router(None)),
    );
    let tidepool = tide_pools(state.tidepool_state.clone(), waiting);
    let herring = waiting.gate(
        "herring",
        herring::service::router(state.herring_state.clone()),
        files_only(herring::service::router(None)),
    );
    let drift = waiting.gate(
        "drift",
        drift::service::router(state.drift_state.clone()),
        files_only(drift::service::router(None)),
    );
    let mut router = Router::new()
        .nest(
            "/spot",
            waiting.gate("spot", spot::service::router(state.clone()), soon()),
        )
        .nest(
            "/paste",
            waiting.gate("paste", paste::service::router(state.clone()), soon()),
        )
        .nest("/tick", tick::router())
        .route(
            "/tick/",
            get(|| async { axum::response::Redirect::permanent("/tick") }),
        )
        .nest("/santa-run", santa_run::router())
        .route(
            "/santa-run/",
            get(|| async {
                axum::response::Redirect::temporary(&format!(
                    "/santa-run/{}",
                    santa_run::CURRENT_YEAR
                ))
            }),
        )
        .merge(flip::router())
        .merge(pages("threeway", threeway))
        .merge(pages("herring", herring))
        .merge(pages("drift", drift))
        .merge(pages("tidepool", tidepool))
        .merge(pages(
            "bells",
            Router::new().fallback_service(ServeDir::new("static/bells")),
        ))
        .merge(pages(
            "fireflies",
            Router::new().fallback_service(ServeDir::new("static/fireflies")),
        ))
        // The files' own redirect for a folder does not know that they are under /tidepool.
        .route(
            "/tidepool/monterey",
            get(|| async { Redirect::permanent("/tidepool/monterey/") }),
        )
        .route(
            "/tidepool/oahu",
            get(|| async { Redirect::permanent("/tidepool/oahu/") }),
        )
        .route(
            "/tidepool/bar-harbor",
            get(|| async { Redirect::permanent("/tidepool/bar-harbor/") }),
        )
        .route(
            "/tidepool/porthleven",
            get(|| async { Redirect::permanent("/tidepool/porthleven/") }),
        )
        .merge(pages("strata", strata::service::without_sign_in()))
        .merge(pages("unplugged", unplugged_files()))
        .merge(pages("split-brain", split_brain_files()));
    if state.mapour_state.is_some() {
        let mapour = mapour::service::router(state.clone());
        router = router.nest("/mapour", waiting.gate("mapour", mapour, soon()));
    }
    if state.komino_state.is_some() {
        let komino = komino::service::router(state.clone());
        router = router
            .nest("/komino", waiting.gate("komino", komino, soon()))
            .route(
                "/komino/",
                get(|| async { axum::response::Redirect::permanent("/komino") }),
            );
    }
    if state.nod_state.is_some() {
        let nod = nod::service::router(state.clone());
        let well_known = nod::service::well_known(state.clone());
        router = router
            .nest("/nod", waiting.gate("nod", nod, soon()))
            .merge(waiting.gate("nod", well_known, soon()))
            .route(
                "/nod/",
                get(|| async { axum::response::Redirect::permanent("/nod") }),
            );
    }
    if let Some(plume) = state.plume_state.clone() {
        let site = plume::service::router(plume);
        router = router
            .nest("/plume", waiting.gate("plume", site, soon()))
            .route("/plume/", get(|| async { Redirect::permanent("/plume") }));
    }
    router
        .route("/", get(handlers::root_handler))
        .route("/status", get(handlers::status_handler))
        .merge(databases)
        .route("/favicon.ico", get(handlers::favicon_handler))
        .merge(places_api::router())
        .route("/outside/places", post(outside::places::change))
        .route("/outside/radar", get(outside::radar::index))
        .route(
            "/outside/radar/{frame}/{z}/{x}/{y}",
            get(outside::radar::tile),
        )
        .route(
            "/robots.txt",
            get(|headers| handlers::serve_file("static/robots.txt", headers)),
        )
        .nest_service(
            "/static",
            CompressionLayer::new().layer(ServeDir::new("static")),
        )
        .route("/{*path}", get(handlers::wildcard_handler))
        .fallback(handlers::fallback_handler)
        // unless a handler says otherwise, a browser asks whether its copy is
        // still good: with no header it guesses, and can run a page with the
        // script from before a deploy
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-cache"),
        ))
        .layer(axum_middleware::from_fn(middleware::trace_middleware))
        .with_state(state)
}

/// A site at `/<name>/`, whose files name one another relative to there (SIDE-1).
fn pages(name: &str, files: Router) -> Router<AppState> {
    let at = format!("/{name}/");
    let there = Redirect::permanent(&at);
    Router::new()
        .route(&format!("/{name}"), get(|| async { there }))
        .nest_service(&at, CompressionLayer::new().layer(files))
}

/// The page of /unplugged/, which needs nothing of the server but its files (UNPLUGGED-1).
fn unplugged_files() -> Router {
    Router::new().fallback_service(ServeDir::new("static/unplugged"))
}

/// The page of /split-brain/, which needs nothing of the server but its files (SPLIT-1).
fn split_brain_files() -> Router {
    Router::new().fallback_service(ServeDir::new("static/split-brain"))
}

/// The pages of the tide pools, and their api when there is a `state`.
fn tide_pools(state: Option<tidepool::State>, waiting: &Waiting) -> Router {
    waiting.gate(
        "tidepool",
        tidepool::service::router(state),
        files_only(tidepool::service::router(None)),
    )
}

/// What a site of files answers while it waits for its database: its page, which takes a 503 for
/// something that passes.
fn files_only(files: Router) -> Router {
    let soon = any(handlers::back_soon);
    Router::new()
        .route("/login", soon.clone())
        .route("/callback", soon.clone())
        .route("/api/{*rest}", soon)
        .fallback_service(files)
}

/// `app`, with detente answering on its own host, where none of the others are (DWEB-2).
pub fn with_detente(app: Router, state: detente::State) -> Router {
    detente::service::on_hosts(app, state, |site| {
        site.layer(axum_middleware::from_fn(middleware::trace_middleware))
    })
}

/// `app`, with nod also answering on its own host, if it has one, where none of the others are.
/// That host with `www.` leads to it (NOD-73).
pub fn with_nod(app: Router, state: &nod::State, waiting: &Waiting) -> Router {
    let Some(state) = state.on_own_host() else {
        return app;
    };
    let Some(host) = state.site.host() else {
        tracing::error!("nod has no own host: {:?} is no origin", state.site.origin);
        return app;
    };
    let www = same_page_at(state.site.origin.clone());
    let soon = Router::new().fallback(handlers::back_soon);
    let site = waiting
        .gate("nod", nod::service::own_site(state), soon)
        .layer(axum_middleware::from_fn(middleware::trace_middleware));
    let app = detente::service::by_host(app, format!("www.{host}"), www);
    detente::service::by_host(app, host, site)
}

/// Leads to the same page at `origin`.
fn same_page_at(origin: String) -> Router {
    Router::new().fallback(move |uri: Uri| async move {
        let page = uri.path_and_query().map_or("/", |p| p.as_str());
        Redirect::permanent(&format!("{origin}{page}"))
    })
}

/// `app`, with the tide pools on the host of `origin`, where none of the others are, and `/tidepool/`
/// leading there. That host with `www.` does too (SIDE-16). The sites with a host of their own go
/// around it, as a page of theirs can be at `/tidepool` too.
pub fn with_tidepool(
    app: Router,
    state: Option<tidepool::State>,
    origin: &str,
    waiting: &Waiting,
) -> Router {
    let origin = origin.trim_end_matches('/').to_string();
    let uri = origin.parse::<Uri>().ok();
    let uri = uri.filter(|uri| uri.scheme().is_some());
    let Some(host) = uri.and_then(|uri| uri.host().map(str::to_lowercase)) else {
        tracing::error!("the tide pools have no own host: {origin:?} is no origin");
        return app;
    };
    let site = Router::new()
        .fallback_service(CompressionLayer::new().layer(tide_pools(state, waiting)))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-cache"),
        ))
        .layer(axum_middleware::from_fn(middleware::trace_middleware));
    let www = same_page_at(origin.clone());
    let others = Router::new().fallback(move |request: Request| {
        let there = moved_pool(request.uri()).map(|page| format!("{origin}{page}"));
        async move {
            match there {
                Some(there) => Redirect::permanent(&there).into_response(),
                None => app.oneshot(request).await.into_response(),
            }
        }
    });
    let others = detente::service::by_host(others, format!("www.{host}"), www);
    detente::service::by_host(others, host, site)
}

/// Where on the tide pools' own host a page is that was at `/tidepool/`. None for all else, and for
/// the api, which pages that are still open and the fireflies ask where it was.
fn moved_pool(uri: &Uri) -> Option<String> {
    let page = uri.path().strip_prefix("/tidepool")?;
    if page.starts_with("/api/") || !(page.is_empty() || page.starts_with('/')) {
        return None;
    }
    let query = uri.query().map(|query| format!("?{query}"));
    let page = page.trim_start_matches('/');
    Some(format!("/{page}{}", query.unwrap_or_default()))
}

/// `app`, with strata on its own host and `/strata/` leading there (STRATA-2). The sites with a
/// host of their own go around it, as `/strata` is a page of theirs or none there.
pub fn with_strata(app: Router, state: strata::State) -> Router {
    let host = state.config.host();
    // Temporary, as the page is at `/strata/` again when signing in is turned off.
    let there = Redirect::temporary(&format!("{}/", state.config.origin));
    let there = get(|| async { there });
    let others = Router::new()
        .route("/strata", there.clone())
        .route("/strata/", there)
        .fallback_service(app);
    let site = strata::service::router(state)
        .layer(axum_middleware::from_fn(middleware::trace_middleware));
    detente::service::by_host(others, host, site)
}
