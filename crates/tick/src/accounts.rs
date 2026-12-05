//! Tick accounts and sessions (TACCT-3 to TACCT-16). There is no anonymous
//! identity on the server: a request is an account's through a live session,
//! or nobody's.

use crate::error::{taken_or, ApiError, Result};
use axum::http::StatusCode;
use common::accounts::{self as shared, Client, HashError};
use common::db::DbPool;
use serde_json::{json, Value};
use sqlx::Row;

/// How long a session lasts since it was last extended (TACCT-6).
pub const SESSION_DAYS: i64 = 30;
/// A session is extended at most once a day: when less than this is left.
const SESSION_REFRESH_DAYS: i64 = 29;
/// A session's last use is written at most this often.
const LAST_USED_SECS: f64 = 3_600.0;

/// Wrong passwords in a row from one address before the account locks for
/// that address (TACCT-8).
pub const MAX_FAILED_LOGINS: i32 = 5;
pub const LOCK_SECS: i64 = 300;
/// How long an address's wrong password count is kept without a new one.
const LOCK_KEPT_HOURS: i32 = 24;

const TAKEN: &str = "that username is taken";

/// A signed in account, as `GET /tick/api/me` shows it (TACCT-17).
#[derive(Clone, Debug)]
pub struct Account {
    pub id: i64,
    pub username: String,
    /// Whether it may upload recordings (TACCT-21).
    pub recordings: bool,
    /// The page settings it saved (TACCT-18), if any.
    pub settings: Option<Value>,
}

impl Account {
    pub fn json(&self) -> Value {
        json!({
            "id": self.id,
            "username": self.username,
            "recordings": self.recordings,
            "settings": self.settings,
        })
    }

    fn from_row(row: &sqlx::postgres::PgRow) -> Account {
        Account {
            id: row.get("id"),
            username: row.get("username"),
            recordings: row.get("recordings"),
            settings: row.get("settings"),
        }
    }
}

const ACCOUNT_COLS: &str = "id, username, recordings, settings";

fn unauthorized() -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        "unauthorized",
        "wrong username or password",
    )
}

fn wrong_password() -> ApiError {
    ApiError::new(StatusCode::UNAUTHORIZED, "unauthorized", "wrong password")
}

fn wrong_recovery() -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        "unauthorized",
        "wrong username or recovery code",
    )
}

fn locked() -> ApiError {
    ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        "locked",
        "too many wrong passwords, try again in a few minutes",
    )
}

fn hash_error(e: HashError) -> ApiError {
    match e {
        HashError::Busy => ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "busy",
            "too many sign ins right now, try again in a moment",
        ),
        HashError::Failed => ApiError::internal("password hash"),
    }
}

/// [`shared::Limiter::allow`] as an error when refused (TACCT-9).
pub fn check_limit(limiter: &shared::Limiter, addr: Option<&str>) -> Result<()> {
    if limiter.allow(addr) {
        return Ok(());
    }
    Err(ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        "slow_down",
        "too many attempts, try again in a minute",
    ))
}

fn validate_username(raw: &str) -> Result<String> {
    shared::validate_username(raw).map_err(ApiError::invalid)
}

fn validate_password(pw: &str) -> Result<()> {
    shared::validate_password(pw).map_err(ApiError::invalid)
}

async fn hash_password(pw: &str) -> Result<String> {
    shared::hash_password(pw.to_string())
        .await
        .map_err(hash_error)
}

fn new_recovery_code() -> Result<String> {
    shared::new_recovery_code().map_err(|_| ApiError::internal("recovery code"))
}

/// Start a session for account `id`, returning the cookie token. Only the
/// token's hash is stored.
async fn new_session<'e, E>(db: E, id: i64, client: &Client) -> Result<String>
where
    E: sqlx::PgExecutor<'e>,
{
    let token = shared::new_token().map_err(|_| ApiError::internal("session"))?;
    sqlx::query(
        "INSERT INTO sessions (token_hash, account_id, expires, agent)
         VALUES ($1, $2, now() + make_interval(days => $3), $4)",
    )
    .bind(shared::token_hash(&token))
    .bind(id)
    .bind(SESSION_DAYS as i32)
    .bind(&client.agent)
    .execute(db)
    .await?;
    Ok(token)
}

/// A new or recovered account's sign in, with its new recovery code.
pub struct Signed {
    pub account: Account,
    pub token: String,
    pub recovery_code: String,
}

/// Create an account and sign it in (TACCT-5).
pub async fn signup(
    db: &DbPool,
    username: &str,
    password: &str,
    client: &Client,
) -> Result<Signed> {
    let username = validate_username(username)?;
    validate_password(password)?;
    let hash = hash_password(password).await?;
    let recovery_code = new_recovery_code()?;
    let mut tx = db.begin().await?;
    let row = sqlx::query(&format!(
        "INSERT INTO accounts (username, password_hash, recovery_hash) VALUES ($1, $2, $3)
         RETURNING {ACCOUNT_COLS}"
    ))
    .bind(&username)
    .bind(&hash)
    .bind(shared::recovery_hash(&recovery_code))
    .fetch_one(&mut *tx)
    .await
    .map_err(taken_or(TAKEN))?;
    let account = Account::from_row(&row);
    let token = new_session(&mut *tx, account.id, client).await?;
    tx.commit().await?;
    Ok(Signed {
        account,
        token,
        recovery_code,
    })
}

/// Check `password` against account `id` from `client` (TACCT-8). A wrong
/// one counts toward locking the account for the client's address, a right
/// one resets that count, and a stale hash is made again (TACCT-4).
async fn check_password(db: &DbPool, id: i64, password: &str, client: &Client) -> Result<bool> {
    let row = sqlx::query(
        "SELECT a.password_hash, EXISTS (
             SELECT 1 FROM login_locks l
             WHERE l.account_id = a.id AND l.addr = $2 AND l.locked_until > now()
         ) AS locked
         FROM accounts a WHERE a.id = $1",
    )
    .bind(id)
    .bind(&client.addr)
    .fetch_optional(db)
    .await?;
    let Some(row) = row else {
        return Ok(false);
    };
    if row.get::<bool, _>("locked") {
        return Err(locked());
    }
    let hash: String = row.get("password_hash");
    let stale = common::crypto::password_needs_rehash(&hash);
    if !shared::verify_password(password.to_string(), hash)
        .await
        .map_err(hash_error)?
    {
        sqlx::query(
            "INSERT INTO login_locks (account_id, addr, failures) VALUES ($1, $2, 1)
             ON CONFLICT (account_id, addr) DO UPDATE SET
                 failures = CASE WHEN login_locks.failures + 1 >= $3
                     THEN 0 ELSE login_locks.failures + 1 END,
                 locked_until = CASE WHEN login_locks.failures + 1 >= $3
                     THEN now() + make_interval(secs => $4) ELSE login_locks.locked_until END,
                 updated = now()",
        )
        .bind(id)
        .bind(&client.addr)
        .bind(MAX_FAILED_LOGINS)
        .bind(LOCK_SECS as f64)
        .execute(db)
        .await?;
        return Ok(false);
    }
    sqlx::query("DELETE FROM login_locks WHERE account_id = $1 AND addr = $2")
        .bind(id)
        .bind(&client.addr)
        .execute(db)
        .await?;
    sqlx::query("UPDATE accounts SET last_seen = now() WHERE id = $1")
        .bind(id)
        .execute(db)
        .await?;
    if stale {
        let hash = hash_password(password).await?;
        sqlx::query("UPDATE accounts SET password_hash = $2 WHERE id = $1")
            .bind(id)
            .bind(&hash)
            .execute(db)
            .await?;
    }
    Ok(true)
}

/// Check a username and password and start a session (TACCT-5).
pub async fn login(
    db: &DbPool,
    username: &str,
    password: &str,
    client: &Client,
) -> Result<(Account, String)> {
    let username = shared::normalize_username(username);
    let row = sqlx::query(&format!(
        "SELECT {ACCOUNT_COLS} FROM accounts WHERE username = $1"
    ))
    .bind(&username)
    .fetch_optional(db)
    .await?;
    let Some(row) = row else {
        shared::verify_nothing(password.to_string())
            .await
            .map_err(hash_error)?;
        return Err(unauthorized());
    };
    let account = Account::from_row(&row);
    if !check_password(db, account.id, password, client).await? {
        return Err(unauthorized());
    }
    let token = new_session(db, account.id, client).await?;
    Ok((account, token))
}

/// Change the password, given the current one (TACCT-11). Every session
/// ends, and the one returned replaces this browser's.
pub async fn change_password(
    db: &DbPool,
    account: &Account,
    current: &str,
    new: &str,
    client: &Client,
) -> Result<String> {
    validate_password(new)?;
    if !check_password(db, account.id, current, client).await? {
        return Err(wrong_password());
    }
    let hash = hash_password(new).await?;
    let mut tx = db.begin().await?;
    sqlx::query("UPDATE accounts SET password_hash = $2 WHERE id = $1")
        .bind(account.id)
        .bind(&hash)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM sessions WHERE account_id = $1")
        .bind(account.id)
        .execute(&mut *tx)
        .await?;
    let token = new_session(&mut *tx, account.id, client).await?;
    tx.commit().await?;
    Ok(token)
}

/// Delete the account, given its password (TACCT-12). Returns the s3 keys of
/// its recordings, for the caller to delete once the rows are gone.
pub async fn delete_account(
    db: &DbPool,
    account: &Account,
    password: &str,
    client: &Client,
) -> Result<Vec<String>> {
    if !check_password(db, account.id, password, client).await? {
        return Err(wrong_password());
    }
    let mut tx = db.begin().await?;
    let keys: Vec<String> =
        sqlx::query_scalar("SELECT s3_key FROM recordings WHERE account_id = $1")
            .bind(account.id)
            .fetch_all(&mut *tx)
            .await?;
    sqlx::query("DELETE FROM accounts WHERE id = $1")
        .bind(account.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(keys)
}

/// Set a new password with the recovery code (TACCT-13): the code is used up
/// and replaced, every lock lifts, every session ends, and this browser
/// signs in.
pub async fn recover(
    db: &DbPool,
    username: &str,
    code: &str,
    password: &str,
    client: &Client,
) -> Result<Signed> {
    validate_password(password)?;
    let username = shared::normalize_username(username);
    let row = sqlx::query("SELECT id, recovery_hash FROM accounts WHERE username = $1")
        .bind(&username)
        .fetch_optional(db)
        .await?;
    let Some(row) = row else {
        return Err(wrong_recovery());
    };
    let id: i64 = row.get("id");
    let stored: Option<String> = row.get("recovery_hash");
    let given = shared::recovery_hash(code);
    // compared as hashes, so the time taken says nothing about the code
    if stored.as_deref() != Some(given.as_str()) {
        return Err(wrong_recovery());
    }
    let hash = hash_password(password).await?;
    let recovery_code = new_recovery_code()?;
    let mut tx = db.begin().await?;
    // the code must still be the one checked, so it is used at most once
    let row = sqlx::query(&format!(
        "UPDATE accounts SET password_hash = $2, recovery_hash = $3, last_seen = now()
         WHERE id = $1 AND recovery_hash = $4 RETURNING {ACCOUNT_COLS}"
    ))
    .bind(id)
    .bind(&hash)
    .bind(shared::recovery_hash(&recovery_code))
    .bind(&given)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(row) = row else {
        return Err(wrong_recovery());
    };
    sqlx::query("DELETE FROM login_locks WHERE account_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM sessions WHERE account_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let token = new_session(&mut *tx, id, client).await?;
    tx.commit().await?;
    Ok(Signed {
        account: Account::from_row(&row),
        token,
        recovery_code,
    })
}

/// Replace the recovery code, given the password (TACCT-13).
pub async fn new_recovery(
    db: &DbPool,
    account: &Account,
    password: &str,
    client: &Client,
) -> Result<String> {
    if !check_password(db, account.id, password, client).await? {
        return Err(wrong_password());
    }
    let code = new_recovery_code()?;
    sqlx::query("UPDATE accounts SET recovery_hash = $2 WHERE id = $1")
        .bind(account.id)
        .bind(shared::recovery_hash(&code))
        .execute(db)
        .await?;
    Ok(code)
}

/// End every session of the account but `token`'s (TACCT-14).
pub async fn end_other_sessions(db: &DbPool, account: &Account, token: &str) -> Result<u64> {
    let ended = sqlx::query("DELETE FROM sessions WHERE account_id = $1 AND token_hash <> $2")
        .bind(account.id)
        .bind(shared::token_hash(token))
        .execute(db)
        .await?
        .rows_affected();
    Ok(ended)
}

/// End one other session of the account by its id (TACCT-14).
pub async fn end_session(db: &DbPool, account: &Account, id: i64, token: &str) -> Result<()> {
    let ended =
        sqlx::query("DELETE FROM sessions WHERE account_id = $1 AND id = $2 AND token_hash <> $3")
            .bind(account.id)
            .bind(id)
            .bind(shared::token_hash(token))
            .execute(db)
            .await?
            .rows_affected();
    if ended == 0 {
        return Err(ApiError::not_found("device"));
    }
    Ok(())
}

/// Change the username, given the password (TACCT-15).
pub async fn change_username(
    db: &DbPool,
    account: &Account,
    username: &str,
    password: &str,
    client: &Client,
) -> Result<Account> {
    let username = validate_username(username)?;
    if !check_password(db, account.id, password, client).await? {
        return Err(wrong_password());
    }
    sqlx::query("UPDATE accounts SET username = $2 WHERE id = $1")
        .bind(account.id)
        .bind(&username)
        .execute(db)
        .await
        .map_err(taken_or(TAKEN))?;
    Ok(Account {
        username,
        ..account.clone()
    })
}

/// The account page's details (TACCT-16): live sessions and their devices,
/// `token`'s marked as this one and listed first, whether there is a
/// recovery code, and how much the account holds.
pub async fn account_info(db: &DbPool, account: &Account, token: &str) -> Result<Value> {
    let row = sqlx::query(
        "SELECT
             (SELECT coalesce(jsonb_agg(jsonb_build_object(
                  'id', s.id, 'agent', s.agent, 'created', s.created,
                  'last_used', s.last_used, 'current', s.token_hash = $2
              ) ORDER BY s.token_hash = $2 DESC, s.last_used DESC), '[]')
              FROM sessions s WHERE s.account_id = $1 AND s.expires > now()) AS devices,
             (SELECT recovery_hash IS NOT NULL FROM accounts WHERE id = $1) AS recovery,
             (SELECT count(*) FROM watches WHERE account_id = $1) AS watches,
             (SELECT count(*) FROM timings t JOIN watches w ON w.id = t.watch_id
              WHERE w.account_id = $1) AS timings,
             (SELECT count(*) FROM recordings WHERE account_id = $1) AS recordings",
    )
    .bind(account.id)
    .bind(shared::token_hash(token))
    .fetch_one(db)
    .await?;
    let devices: Value = row.get("devices");
    let mut body = account.json();
    body["sessions"] = json!(devices.as_array().map_or(0, Vec::len));
    body["devices"] = devices;
    body["recovery"] = json!(row.get::<Option<bool>, _>("recovery").unwrap_or(false));
    body["watches"] = json!(row.get::<i64, _>("watches"));
    body["timings"] = json!(row.get::<i64, _>("timings"));
    body["uploads"] = json!(row.get::<i64, _>("recordings"));
    Ok(body)
}

/// The account behind a live session token, and whether the session was
/// just extended so its cookie should be sent again (TACCT-6).
pub async fn session_account(db: &DbPool, token: &str) -> Result<Option<(Account, bool)>> {
    let row = sqlx::query(
        "WITH s AS (
             SELECT account_id, expires < now() + make_interval(days => $2) AS stale,
                 last_used < now() - make_interval(secs => $4) AS idle
             FROM sessions WHERE token_hash = $1 AND expires > now()
         ), u AS (
             UPDATE sessions SET last_used = now(),
                 expires = CASE WHEN (SELECT stale FROM s)
                     THEN now() + make_interval(days => $3) ELSE expires END
             WHERE token_hash = $1 AND ((SELECT stale FROM s) OR (SELECT idle FROM s))
         )
         SELECT a.id, a.username, a.recordings, a.settings, s.stale
         FROM s JOIN accounts a ON a.id = s.account_id",
    )
    .bind(shared::token_hash(token))
    .bind(SESSION_REFRESH_DAYS as i32)
    .bind(SESSION_DAYS as i32)
    .bind(LAST_USED_SECS)
    .fetch_optional(db)
    .await?;
    Ok(row.map(|row| (Account::from_row(&row), row.get("stale"))))
}

/// End one session (TACCT-7).
pub async fn logout(db: &DbPool, token: &str) -> Result<()> {
    sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
        .bind(shared::token_hash(token))
        .execute(db)
        .await?;
    Ok(())
}

/// The hourly cleanup (TACCT-6, TACCT-8): expired sessions, and wrong
/// password counts and locks gone quiet. Returns how many of each went.
pub async fn sweep(db: &DbPool) -> Result<(u64, u64)> {
    let sessions = sqlx::query("DELETE FROM sessions WHERE expires <= now()")
        .execute(db)
        .await?
        .rows_affected();
    let locks = sqlx::query(
        "DELETE FROM login_locks
         WHERE updated < now() - make_interval(hours => $1)
             AND (locked_until IS NULL OR locked_until <= now())",
    )
    .bind(LOCK_KEPT_HOURS)
    .execute(db)
    .await?
    .rows_affected();
    Ok((sessions, locks))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_say_what_went_wrong() {
        assert_eq!(validate_username("ab").unwrap_err().code, "invalid");
        assert_eq!(validate_password("short").unwrap_err().code, "invalid");
        assert_eq!(hash_error(HashError::Busy).code, "busy");
        assert_eq!(hash_error(HashError::Failed).code, "error");
        let limiter = shared::Limiter::default();
        for _ in 0..shared::AUTH_BURST as usize {
            assert!(check_limit(&limiter, Some("1.2.3.4")).is_ok());
        }
        assert_eq!(
            check_limit(&limiter, Some("1.2.3.4")).unwrap_err().code,
            "slow_down"
        );
    }

    #[test]
    fn an_account_shows_its_settings_and_allowance() {
        let a = Account {
            id: 7,
            username: "ada".into(),
            recordings: true,
            settings: None,
        };
        assert_eq!(
            a.json(),
            json!({ "id": 7, "username": "ada", "recordings": true, "settings": null })
        );
    }
}
