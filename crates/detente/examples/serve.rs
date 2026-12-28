//! Serves the site alone, set by the same `DETENTE_` variables as in the mono binary, on the
//! address given: `cargo run -p detente --example serve -- 127.0.0.1:4100`. Used by
//! `bin/detente-e2e.sh`, with `DETENTE_GITHUB_URL` and `DETENTE_GITHUB_API` a fake GitHub. A host
//! that is neither the site's nor one it moved from gets a 404.

use detente::{service, Config};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let address = std::env::args().nth(1).ok_or("usage: serve ADDRESS")?;
    let state = service::init(Config::load())?;
    let listener = tokio::net::TcpListener::bind(&address).await?;
    println!("listening on {address}");
    let site = service::on_hosts(axum::Router::new(), state, |site| site);
    axum::serve(listener, site).await?;
    Ok(())
}
