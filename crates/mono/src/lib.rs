pub mod config;
pub mod databases;
pub mod dev;
pub mod flip;
pub mod handlers;
pub mod holidays;
pub mod homepage;
pub mod middleware;
pub mod outside;
pub mod ugh;

use axum::{
    extract::FromRef,
    http::{header, HeaderValue, Uri},
    middleware as axum_middleware,
    response::Redirect,
    routing::get,
    Router,
};
use tera::Tera;
use tower::Layer;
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

pub fn app(
    spot_state: spot::SpotState,
    paste_state: paste::State,
    mapour_state: Option<mapour::State>,
    komino_state: Option<komino::State>,
    nod_state: Option<nod::State>,
    // None when threeway has no database (THREEWAY_ENABLED != true)
    threeway_state: Option<threeway::State>,
    // None when the tide pool has no readings (TIDEPOOL_ENABLED != true)
    tidepool_state: Option<tidepool::State>,
) -> Router {
    let databases = [
        Some(("spot", spot_state.pool.clone())),
        Some(("paste", paste_state.db.clone())),
        mapour_state.as_ref().map(|s| ("mapour", s.db.clone())),
        komino_state.as_ref().map(|s| ("komino", s.db.clone())),
        nod_state.as_ref().map(|s| ("nod", s.db.clone())),
        threeway_state.as_ref().map(|s| ("threeway", s.db.clone())),
        tidepool_state.as_ref().map(|s| ("tidepool", s.db.clone())),
    ];
    let state = AppState {
        spot_state,
        paste_state,
        mapour_state,
        komino_state,
        nod_state,
    };
    let mut router = Router::new()
        .nest("/spot", spot::service::router(state.clone()))
        .nest("/paste", paste::service::router(state.clone()))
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
        .merge(pages("threeway", threeway::service::router(threeway_state)))
        .merge(pages("tidepool", tidepool::service::router(tidepool_state)))
        // The files' own redirect for a folder does not know that they are under /tidepool.
        .route(
            "/tidepool/monterey",
            get(|| async { Redirect::permanent("/tidepool/monterey/") }),
        )
        .merge(pages("strata", strata::service::without_sign_in()));
    if state.mapour_state.is_some() {
        router = router.nest("/mapour", mapour::service::router(state.clone()));
    }
    if state.komino_state.is_some() {
        router = router
            .nest("/komino", komino::service::router(state.clone()))
            .route(
                "/komino/",
                get(|| async { axum::response::Redirect::permanent("/komino") }),
            );
    }
    if state.nod_state.is_some() {
        router = router
            .nest("/nod", nod::service::router(state.clone()))
            .merge(nod::service::well_known(state.clone()))
            .route(
                "/nod/",
                get(|| async { axum::response::Redirect::permanent("/nod") }),
            );
    }
    router
        .route("/", get(handlers::root_handler))
        .route("/status", get(handlers::status_handler))
        .merge(databases::router(databases.into_iter().flatten().collect()))
        .route("/favicon.ico", get(handlers::favicon_handler))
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

/// `app`, with detente answering on its own host, where none of the others are (DWEB-2).
pub fn with_detente(app: Router, state: detente::State) -> Router {
    detente::service::on_hosts(app, state, |site| {
        site.layer(axum_middleware::from_fn(middleware::trace_middleware))
    })
}

/// `app`, with nod also answering on its own host, if it has one, where none of the others are.
/// That host with `www.` leads to it (NOD-73).
pub fn with_nod(app: Router, state: &nod::State) -> Router {
    let Some(state) = state.on_own_host() else {
        return app;
    };
    let Some(host) = state.site.host() else {
        tracing::error!("nod has no own host: {:?} is no origin", state.site.origin);
        return app;
    };
    let origin = state.site.origin.clone();
    let www = Router::new().fallback(move |uri: Uri| async move {
        let page = uri.path_and_query().map_or("/", |p| p.as_str());
        Redirect::permanent(&format!("{origin}{page}"))
    });
    let site =
        nod::service::own_site(state).layer(axum_middleware::from_fn(middleware::trace_middleware));
    let app = detente::service::by_host(app, format!("www.{host}"), www);
    detente::service::by_host(app, host, site)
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
