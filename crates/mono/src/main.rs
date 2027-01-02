use common::utils::env_or;
use mono::{
    app,
    startup::{self, Pace, Waiting},
    AppState, CONFIG,
};

#[tokio::main]
async fn main() {
    if env_or("SKIP_DOT_ENV", "false") == "false" {
        dotenvy::dotenv().ok();
    }
    let filter = tracing_subscriber::filter::EnvFilter::new(&CONFIG.log_level);
    if CONFIG.log_json {
        tracing_subscriber::fmt()
            .json()
            .with_current_span(false)
            .with_env_filter(filter)
            .init();
    } else {
        tracing_subscriber::fmt().with_env_filter(filter).init();
    }

    // fly.toml's release_command is `mono migrate`
    let args: Vec<String> = std::env::args().skip(1).collect();
    let migrate_only = match args.first().map(String::as_str) {
        None => false,
        Some("migrate") => true,
        // what bin/plume-admin.sh runs (PLUME-34)
        Some("plume") => match plume::admin::run(&plume::Config::load(), &args[1..]).await {
            Ok(said) => return println!("{said}"),
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1);
            }
        },
        Some(other) => {
            eprintln!("usage: mono [migrate | plume ...], and not {other}");
            std::process::exit(2);
        }
    };

    // None of these asks its database for anything yet, so they fail for wrong settings alone.
    let spot_state = spot::service::init(spot::Config::load())
        .await
        .expect("failed to initialize spot state");

    let paste_state = paste::service::init(paste::Config::load())
        .await
        .expect("failed to initialize paste state");

    let mapour_config = mapour::Config::load();
    let mapour_state = if mapour_config.enabled {
        Some(
            mapour::service::init(mapour_config)
                .await
                .expect("failed to initialize mapour state"),
        )
    } else {
        tracing::info!("mapour disabled (MAPOUR_ENABLED != true), skipping initialization");
        None
    };

    let komino_config = komino::Config::load();
    let komino_state = if komino_config.enabled {
        komino_config
            .validate_for_deploy()
            .expect("invalid komino config");
        Some(
            komino::service::init(komino_config)
                .await
                .expect("failed to initialize komino state"),
        )
    } else {
        tracing::info!("komino disabled (KOMINO_ENABLED != true), skipping initialization");
        None
    };

    let nod_config = nod::Config::load();
    let nod_state = if nod_config.enabled {
        Some(
            nod::service::init(nod_config)
                .await
                .expect("failed to initialize nod state"),
        )
    } else {
        tracing::info!("nod disabled (NOD_ENABLED != true), skipping initialization");
        None
    };

    // A site that cannot start is left out, as it is no reason to stop the others.
    let threeway_config = threeway::Config::load();
    let threeway_state = if threeway_config.enabled {
        threeway::service::init(threeway_config)
            .await
            .inspect_err(|e| tracing::error!("threeway has no puzzles: {e}"))
            .ok()
    } else {
        tracing::info!("threeway disabled (THREEWAY_ENABLED != true), skipping initialization");
        None
    };

    let tidepool_config = tidepool::Config::load();
    let tidepool_origin = tidepool_config.origin.clone();
    let tidepool_state = if tidepool_config.enabled {
        tidepool::service::init(tidepool_config)
            .await
            .inspect_err(|e| tracing::error!("the tide pool has no readings: {e}"))
            .ok()
    } else {
        tracing::info!("tidepool disabled (TIDEPOOL_ENABLED != true), skipping initialization");
        None
    };

    let herring_config = herring::Config::load();
    let herring_state = if herring_config.enabled {
        herring::service::init(herring_config)
            .await
            .inspect_err(|e| tracing::error!("the stream has no measurements: {e}"))
            .ok()
    } else {
        tracing::info!("herring disabled (HERRING_ENABLED != true), skipping initialization");
        None
    };

    let drift_config = drift::Config::load();
    let drift_state = if drift_config.enabled {
        drift::service::init(drift_config)
            .await
            .inspect_err(|e| tracing::error!("the bottles have no database: {e}"))
            .ok()
    } else {
        tracing::info!("drift disabled (DRIFT_ENABLED != true), skipping initialization");
        None
    };

    let plume_config = plume::Config::load();
    let plume_state = if plume_config.enabled {
        plume::service::init(plume_config)
            .await
            .inspect_err(|e| tracing::error!("plume can't start: {e}"))
            .ok()
    } else {
        tracing::info!("plume disabled (PLUME_ENABLED != true), skipping initialization");
        None
    };

    let state = AppState {
        spot_state,
        paste_state,
        mapour_state,
        komino_state,
        nod_state: nod_state.clone(),
        threeway_state,
        tidepool_state: tidepool_state.clone(),
        herring_state,
        drift_state,
        plume_state,
    };
    let sites = state.sites();
    if migrate_only {
        let pace = Pace::of_a_release();
        if let Err(why) = startup::migrate_only(sites, "migrations".into(), pace).await {
            tracing::error!("can't migrate: {why}");
            std::process::exit(1);
        }
        return;
    }
    tokio::spawn(common::trace::keep_watch());
    tokio::spawn(mono::outside::keep_home());
    let waiting = Waiting::on(&sites);
    let app = app(state, &waiting);
    let app = match &tidepool_origin {
        Some(origin) => mono::with_tidepool(app, tidepool_state, origin, &waiting),
        None => app,
    };
    let strata_config = strata::Config::load();
    let app = if strata_config.enabled {
        match strata::service::init(strata_config) {
            Ok(state) => mono::with_strata(app, state),
            Err(e) => {
                tracing::error!("strata has no sign in: {e}");
                app
            }
        }
    } else {
        tracing::info!("strata sign in disabled (STRATA_ENABLED != true), skipping initialization");
        app
    };
    let app = match &nod_state {
        Some(state) => mono::with_nod(app, state, &waiting),
        None => app,
    };
    let detente_config = detente::Config::load();
    let app = if detente_config.enabled {
        match detente::service::init(detente_config) {
            Ok(state) => mono::with_detente(app, state),
            Err(e) => {
                tracing::error!("detente is not served: {e}");
                app
            }
        }
    } else {
        tracing::info!("detente disabled (DETENTE_ENABLED != true), skipping initialization");
        app
    };

    let migrations = CONFIG.migrate.then(|| "migrations".into());
    if let Err(why) = startup::run(sites, waiting, migrations, Pace::default()).await {
        tracing::error!("can't start: {why}");
        std::process::exit(1);
    }

    let addr = CONFIG.get_host_port();
    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .unwrap_or_else(|e| panic!("failed to bind to {}: {}", addr, e));

    tracing::info!("listening on {}", addr);
    axum::serve(listener, app).await.unwrap();
}
