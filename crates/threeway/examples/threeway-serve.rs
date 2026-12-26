//! Serves the site alone at `/threeway/`, set by the same `THREEWAY_` variables as in the mono
//! binary, on the address given: `cargo run -p threeway --example threeway-serve -- 127.0.0.1:4200`.
//! Used by `bin/threeway-e2e.sh`. Run it from the workspace, where the page's files are.

use axum::Router;
use threeway::{service, Config};

#[tokio::main]
async fn main() -> common::Result<()> {
    let address = std::env::args()
        .nth(1)
        .ok_or("usage: threeway-serve ADDRESS")?;
    let state = service::init(Config::load()).await?;
    let app = Router::new().nest_service("/threeway/", service::router(Some(state)));
    let listener = tokio::net::TcpListener::bind(&address).await?;
    println!("listening on {address}");
    axum::serve(listener, app).await?;
    Ok(())
}
