use common::utils::env_or;
use mono::{app, CONFIG};
use std::sync::Arc;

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

    let spot_config = spot::Config::load();
    let spot_pool = common::db::init_pool(&spot_config.db_url)
        .await
        .expect("failed to initialize spot db pool");
    let spot_state = Arc::new(spot::SpotResources {
        pool: spot_pool,
        config: spot_config,
    });

    tokio::spawn(spot::service::background_currently_playing_poll(
        spot_state.clone(),
    ));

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

    let app = app(
        spot_state,
        paste_state,
        mapour_state,
        komino_state,
        nod_state,
    );
    // A site that cannot start is left out, as it is no reason to stop the others.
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
    let addr = CONFIG.get_host_port();
    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .unwrap_or_else(|e| panic!("failed to bind to {}: {}", addr, e));

    tracing::info!("listening on {}", addr);
    axum::serve(listener, app).await.unwrap();
}
