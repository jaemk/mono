//! Serves the site alone at `/plume`, set by the same `PLUME_` variables as in the mono binary, on the
//! address given: `cargo run -p plume --example plume-serve -- 127.0.0.1:4200`. With `invite` instead
//! of an address it prints a link that makes an account, like `mono plume invite`.
//! Used by `bin/plume-e2e.sh`. Run it from the workspace, where the page's files are.

use axum::Router;
use plume::{admin, service, Config};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let config = Config::load();
    let address = match &args[..] {
        [address] if address.contains(':') => address,
        _ => {
            println!("{}", admin::run(&config, &args).await?);
            return Ok(());
        }
    };
    let state = service::init(config).await?;
    service::start(&state);
    let app: Router = Router::new().nest("/plume", service::router(state));
    let listener = tokio::net::TcpListener::bind(address).await?;
    println!("listening on {address}");
    axum::serve(listener, app).await?;
    Ok(())
}
