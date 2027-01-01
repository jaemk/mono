use sqlx::postgres::{PgConnectOptions, PgConnection, PgPoolOptions};
use sqlx::PgPool;
use sqlx::{ConnectOptions, Connection};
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
/// How long a connection can lie unused before the pool asks whether it still works. It asks as a
/// connection comes back too, and each question is a round trip, 60 ms from sjc (DB-5).
const TRUSTED_FOR: Duration = Duration::from_secs(5);

/// False for the cluster's standbys, and for a primary that is cut off from them.
const TAKES_WRITES: &str = "SELECT current_setting('transaction_read_only') = 'off'";

/// sqlx logs a statement that takes over a second by itself, and the wait for a connection only from
/// two. Whose they are is in the span around them ([`crate::trace::site`]).
fn pool_options(max_connections: u32) -> PgPoolOptions {
    PgPoolOptions::new()
        .max_connections(max_connections)
        .acquire_slow_threshold(crate::trace::SLOW)
        .max_lifetime(MAX_LIFETIME)
        .idle_timeout(IDLE_TIMEOUT)
        .test_before_acquire(false)
        .before_acquire(|conn, meta| {
            Box::pin(async move {
                if meta.idle_for > TRUSTED_FOR {
                    conn.ping().await?;
                }
                Ok(true)
            })
        })
}

/// A pool for `url`. It connects when it is first used, so only a `url` that
/// is none fails here, and not a database that is away (DB-7).
pub fn init_pool(url: &str) -> Result<DbPool, sqlx::Error> {
    init_pool_sized(url, DEFAULT_MAX_CONNECTIONS)
}

pub fn init_pool_sized(url: &str, max_connections: u32) -> Result<DbPool, sqlx::Error> {
    Ok(pool_options(max_connections).connect_lazy_with(connect_options(url)?))
}

/// [`init_pool_sized`] whose statements are cancelled after `most`, waits for
/// a lock included, so none can hold a connection for long.
pub fn init_pool_timed(
    url: &str,
    max_connections: u32,
    most: Duration,
) -> Result<DbPool, sqlx::Error> {
    let options = pool_options(max_connections).after_connect(move |conn, _| {
        Box::pin(async move {
            sqlx::query("SELECT set_config('statement_timeout', $1, false)")
                .bind(most.as_millis().to_string())
                .execute(conn)
                .await?;
            Ok(())
        })
    });
    Ok(options.connect_lazy_with(connect_options(url)?))
}

/// Whether `db` answers within `most`, and would take a write.
pub async fn writable(db: &DbPool, most: Duration) -> bool {
    let asked = sqlx::query_scalar(TAKES_WRITES).fetch_one(db);
    matches!(tokio::time::timeout(most, asked).await, Ok(Ok(true)))
}

/// Why a site can't use its database.
#[derive(Debug)]
pub enum Unusable {
    /// It doesn't answer, or takes no writes, which passes.
    Away(String),
    /// It answers and turns the site down, whose settings are wrong.
    Refused(String),
}

/// What keeps the database of `db` from answering within `most` and taking
/// writes. Asked on a connection of its own, as a pool only says that it
/// waited too long.
pub async fn check(db: &DbPool, most: Duration) -> Result<(), Unusable> {
    let options = db.connect_options();
    let asked = async {
        let mut conn = PgConnection::connect_with(&options).await?;
        let writes: bool = sqlx::query_scalar(TAKES_WRITES)
            .fetch_one(&mut conn)
            .await?;
        // it has answered, whatever comes of saying goodbye
        conn.close().await.ok();
        Ok::<_, sqlx::Error>(writes)
    };
    match tokio::time::timeout(most, asked).await {
        Err(_) => Err(Unusable::Away(format!("no answer within {most:?}"))),
        Ok(Ok(true)) => Ok(()),
        Ok(Ok(false)) => Err(Unusable::Away("it takes no writes".to_string())),
        Ok(Err(e)) if refused(&e) => Err(Unusable::Refused(e.to_string())),
        Ok(Err(e)) => Err(Unusable::Away(e.to_string())),
    }
}

/// Class 28 is a wrong user or password, 3D a database that isn't there.
fn refused(e: &sqlx::Error) -> bool {
    e.as_database_error()
        .and_then(|e| e.code())
        .is_some_and(|code| code.starts_with("28") || code.starts_with("3D"))
}

/// Options for `url`, for a pool or a dedicated connection.
pub fn connect_options(url: &str) -> Result<PgConnectOptions, sqlx::Error> {
    Ok(PgConnectOptions::from_str(url)?.log_statements(log::LevelFilter::Debug))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHORT: Duration = Duration::from_millis(300);

    #[test]
    fn a_pool_replaces_its_connections_before_the_proxy_closes_them() {
        let options = pool_options(7);
        assert_eq!(options.get_max_connections(), 7);
        assert_eq!(options.get_max_lifetime(), Some(Duration::from_secs(600)));
        assert_eq!(options.get_idle_timeout(), Some(Duration::from_secs(300)));
    }

    /// sqlx would ask before each statement, which doubles how long one takes.
    #[test]
    fn a_pool_does_not_ask_before_each_use_whether_a_connection_works() {
        assert!(!pool_options(1).get_test_before_acquire());
    }

    #[tokio::test]
    async fn a_pool_needs_a_url_and_not_its_database() {
        assert!(init_pool("no url").is_err());
        // nothing listens there
        let db = init_pool("postgres://nobody@127.0.0.1:1/none").unwrap();
        let said = check(&db, SHORT).await;
        assert!(matches!(said, Err(Unusable::Away(_))), "{said:?}");
    }

    #[tokio::test]
    async fn a_database_that_says_nothing_is_away() {
        let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = silent.local_addr().unwrap().port();
        let db = init_pool(&format!("postgres://nobody@127.0.0.1:{port}/none")).unwrap();
        let said = check(&db, SHORT).await;
        assert!(matches!(said, Err(Unusable::Away(_))), "{said:?}");
    }
}
