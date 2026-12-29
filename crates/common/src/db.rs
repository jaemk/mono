use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sqlx::ConnectOptions;
use sqlx::PgPool;
use std::str::FromStr;
use std::time::Duration;

pub type DbPool = PgPool;

/// Connections a pool opens unless the app asks for more.
pub const DEFAULT_MAX_CONNECTIONS: u32 = 5;

/// How long a pool keeps a connection. Fly's proxy, which is in front of the
/// database, closes the older ones when it restarts (DB-5).
const MAX_LIFETIME: Duration = Duration::from_secs(600);
/// How long a pool keeps one that nothing uses.
const IDLE_TIMEOUT: Duration = Duration::from_secs(300);

fn pool_options(max_connections: u32) -> PgPoolOptions {
    PgPoolOptions::new()
        .max_connections(max_connections)
        .max_lifetime(MAX_LIFETIME)
        .idle_timeout(IDLE_TIMEOUT)
}

pub async fn init_pool(url: &str) -> Result<DbPool, sqlx::Error> {
    init_pool_sized(url, DEFAULT_MAX_CONNECTIONS).await
}

pub async fn init_pool_sized(url: &str, max_connections: u32) -> Result<DbPool, sqlx::Error> {
    pool_options(max_connections)
        .connect_with(connect_options(url)?)
        .await
}

/// [`init_pool_sized`] whose statements are cancelled after `most`, waits for
/// a lock included, so none can hold a connection for long.
pub async fn init_pool_timed(
    url: &str,
    max_connections: u32,
    most: Duration,
) -> Result<DbPool, sqlx::Error> {
    pool_options(max_connections)
        .after_connect(move |conn, _| {
            Box::pin(async move {
                sqlx::query("SELECT set_config('statement_timeout', $1, false)")
                    .bind(most.as_millis().to_string())
                    .execute(conn)
                    .await?;
                Ok(())
            })
        })
        .connect_with(connect_options(url)?)
        .await
}

/// Whether `db` answers within `most`, and would take a write: the cluster's
/// standbys and a primary that is cut off from them only read.
pub async fn writable(db: &DbPool, most: Duration) -> bool {
    let asked =
        sqlx::query_scalar("SELECT current_setting('transaction_read_only') = 'off'").fetch_one(db);
    matches!(tokio::time::timeout(most, asked).await, Ok(Ok(true)))
}

/// Options for `url`, for a pool or a dedicated connection.
pub fn connect_options(url: &str) -> Result<PgConnectOptions, sqlx::Error> {
    Ok(PgConnectOptions::from_str(url)?.log_statements(log::LevelFilter::Debug))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pool_replaces_its_connections_before_the_proxy_closes_them() {
        let options = pool_options(7);
        assert_eq!(options.get_max_connections(), 7);
        assert_eq!(options.get_max_lifetime(), Some(Duration::from_secs(600)));
        assert_eq!(options.get_idle_timeout(), Some(Duration::from_secs(300)));
    }
}
