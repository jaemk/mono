//! Serves the site alone, set by the same `STRATA_` variables as in the mono binary, on the
//! address given: `cargo run -p strata --example strata-serve -- 127.0.0.1:4100`. Used by
//! `bin/strata-e2e.sh`, with `STRATA_GITHUB_URL` and `STRATA_GITHUB_API` a fake GitHub. Run it
//! from the workspace, where the page's files are.

use strata::{service, Config};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let address = std::env::args()
        .nth(1)
        .ok_or("usage: strata-serve ADDRESS")?;
    let state = service::init(Config::load())?;
    let listener = tokio::net::TcpListener::bind(&address).await?;
    println!("listening on {address}");
    axum::serve(listener, service::router(state)).await?;
    Ok(())
}
