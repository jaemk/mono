//! Accounts, sessions, and passwords (PLUME-1, PLUME-7, PLUME-35). Password storage, lockout, and
//! rate limits follow komino's (ACCT-3 to ACCT-6, ACCT-9, ACCT-18 to ACCT-20, ACCT-22, ACCT-23).

use crate::email::{self, Kind};
use crate::error::{ApiError, Result};
use crate::{groups, invitations, profiles, words};
use axum::http::StatusCode;
use common::auth::{Client, HashError, Limiter};
use common::db::DbPool;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{PgConnection, Row};

pub const MIN_USERNAME_CHARS: usize = 3;
pub const MAX_USERNAME_CHARS: usize = 24;
pub const MIN_PASSWORD_CHARS: usize = 8;
pub const MAX_PASSWORD_BYTES: usize = 256;

/// How long a session lasts since it was last extended.
pub const SESSION_DAYS: i64 = 30;
/// A session is extended at most once a day: when less than this is left.
const SESSION_REFRESH_DAYS: i32 = 29;
pub const MAX_SESSIONS: i64 = 50;
/// A session's last use is written at most this often.
const LAST_USED_SECS: f64 = 3_600.0;

/// Wrong passwords in a row from one address before the account locks for that address.
pub const MAX_FAILED_LOGINS: i32 = 5;
pub const LOCK_SECS: f64 = 300.0;
/// How long an address's wrong password count is kept without a new one.
const LOCK_KEPT_HOURS: i32 = 24;

/// The signed in member.
#[derive(Clone, Debug)]
pub struct Me {
    pub id: i64,
    pub username: String,
    pub name: String,
    pub locale: String,
}

/// A session begun, and the recovery code to show once if there is a new one.
#[derive(Debug)]
pub struct SignedIn {
    pub token: String,
    pub recovery_code: Option<String>,
}

/// The wrong username and the wrong password are told apart nowhere.
const WRONG_LOGIN: ApiError = ApiError::new(StatusCode::UNAUTHORIZED, "wrong_login");
const WRONG_PASSWORD: ApiError = ApiError::new(StatusCode::UNAUTHORIZED, "wrong_password");
const WRONG_RECOVERY: ApiError = ApiError::new(StatusCode::UNAUTHORIZED, "wrong_recovery");

fn hash_error(e: HashError) -> ApiError {
    match e {
        HashError::Busy => ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "busy"),
        HashError::Failed => ApiError::internal("password hash"),
    }
}

async fn hash_password(pw: &str) -> Result<String> {
    common::auth::hash_password(pw.to_string())
        .await
        .map_err(hash_error)
}

/// Count a password check against the client's address.
pub fn check_limit(limiter: &Limiter, addr: Option<&str>) -> Result<()> {
    match limiter.allow(addr) {
        true => Ok(()),
        false => Err(ApiError::slow_down("slow_down")),
    }
}

/// Usernames are case-insensitive, so they are kept lower case.
pub fn normalize_username(raw: &str) -> String {
    raw.trim().to_lowercase()
}

pub fn validate_username(raw: &str) -> Result<String> {
    let name = normalize_username(raw);
    if !(MIN_USERNAME_CHARS..=MAX_USERNAME_CHARS).contains(&name.chars().count()) {
        return Err(ApiError::invalid("username_length"));
    }
    let plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || "_-.".contains(c);
    if !name.chars().all(plain) {
        return Err(ApiError::invalid("username_characters"));
    }
    Ok(name)
}

pub fn validate_password(pw: &str) -> Result<()> {
    if pw.chars().count() < MIN_PASSWORD_CHARS {
        return Err(ApiError::invalid("password_short"));
    }
    if pw.len() > MAX_PASSWORD_BYTES {
        return Err(ApiError::invalid("password_long"));
    }
    Ok(())
}

pub fn validate_locale(raw: &str) -> Result<&'static str> {
    let known = words::LOCALES.iter().find(|l| **l == raw);
    known.copied().ok_or(ApiError::invalid("locale"))
}

/// Start a session, returning the cookie token. Past [`MAX_SESSIONS`], the one unused the longest
/// ends.
async fn new_session(conn: &mut PgConnection, member: i64, client: &Client) -> Result<String> {
    let token = common::auth::new_token().map_err(|_| ApiError::internal("session"))?;
    sqlx::query(
        "INSERT INTO sessions (token_hash, member_id, expires, agent)
         VALUES ($1, $2, now() + make_interval(days => $3), $4)",
    )
    .bind(common::auth::token_hash(&token))
    .bind(member)
    .bind(SESSION_DAYS as i32)
    .bind(&client.agent)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "DELETE FROM sessions WHERE id IN (
             SELECT id FROM sessions WHERE member_id = $1
             ORDER BY last_used DESC, id DESC OFFSET $2)",
    )
    .bind(member)
    .bind(MAX_SESSIONS)
    .execute(&mut *conn)
    .await?;
    Ok(token)
}

fn new_recovery_code() -> Result<String> {
    common::auth::new_recovery_code().map_err(|_| ApiError::internal("recovery code"))
}

async fn set_recovery(conn: &mut PgConnection, member: i64) -> Result<String> {
    let code = new_recovery_code()?;
    sqlx::query("UPDATE members SET recovery_hash = $2 WHERE id = $1")
        .bind(member)
        .bind(common::auth::recovery_hash(&code))
        .execute(&mut *conn)
        .await?;
    Ok(code)
}

/// What someone new gives with an invitation link (PLUME-7).
#[derive(Deserialize)]
pub struct NewMember {
    pub name: String,
    pub username: String,
    pub password: String,
    /// That they are 18 or older (PLUME-3).
    pub adult: bool,
    pub locale: String,
}

/// Make an account from an invitation link, join its group if it has one, and sign in.
pub async fn sign_up(
    db: &DbPool,
    token: &str,
    new: NewMember,
    client: &Client,
) -> Result<SignedIn> {
    let name = profiles::validate_name(&new.name)?;
    let username = validate_username(&new.username)?;
    validate_password(&new.password)?;
    let locale = validate_locale(&new.locale)?;
    if !new.adult {
        return Err(ApiError::invalid("adults_only"));
    }
    // no password is hashed for a link that doesn't work or a name that is taken (PLUME-39)
    invitations::live_link(&mut *db.acquire().await?, token).await?;
    let taken: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM members WHERE username = $1)")
            .bind(&username)
            .fetch_one(db)
            .await?;
    if taken {
        return Err(ApiError::conflict("username_taken"));
    }
    let hash = hash_password(&new.password).await?;
    let code = new_recovery_code()?;
    let unsubscribe = common::auth::new_token().map_err(|_| ApiError::internal("token"))?;
    let mut tx = db.begin().await?;
    let group = invitations::take_link(&mut tx, token).await?;
    let id: Option<i64> = sqlx::query_scalar(
        "INSERT INTO members (username, password_hash, recovery_hash, name, locale, unsubscribe)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (username) DO NOTHING RETURNING id",
    )
    .bind(&username)
    .bind(&hash)
    .bind(common::auth::recovery_hash(&code))
    .bind(&name)
    .bind(locale)
    .bind(&unsubscribe)
    .fetch_optional(&mut *tx)
    .await?;
    let id = id.ok_or(ApiError::conflict("username_taken"))?;
    if let Some(group) = group {
        groups::join(&mut tx, group, id).await?;
    }
    let token = new_session(&mut tx, id, client).await?;
    tx.commit().await?;
    Ok(SignedIn {
        token,
        recovery_code: Some(code),
    })
}

/// Count a wrong password for member `id` from `addr`, which locks the account for that address at
/// [`MAX_FAILED_LOGINS`] in a row. False if it is locked.
async fn count_wrong(db: &DbPool, id: i64, addr: &str) -> Result<bool> {
    let counted = sqlx::query(
        "INSERT INTO login_locks (member_id, addr, failures) VALUES ($1, $2, 1)
         ON CONFLICT (member_id, addr) DO UPDATE SET
             failures = CASE WHEN login_locks.failures + 1 >= $3
                 THEN 0 ELSE login_locks.failures + 1 END,
             locked_until = CASE WHEN login_locks.failures + 1 >= $3
                 THEN now() + make_interval(secs => $4) END,
             updated = now()
         WHERE login_locks.locked_until IS NULL OR login_locks.locked_until <= now()",
    )
    .bind(id)
    .bind(addr)
    .bind(MAX_FAILED_LOGINS)
    .bind(LOCK_SECS)
    .execute(db)
    .await?
    .rows_affected();
    Ok(counted == 1)
}

/// Take back one [`count_wrong`], and the lock if that began it.
async fn uncount_wrong(db: &DbPool, id: i64, addr: &str) -> Result<()> {
    sqlx::query(
        "UPDATE login_locks SET locked_until = NULL,
             failures = CASE WHEN failures = 0 THEN $3 ELSE failures END - 1
         WHERE member_id = $1 AND addr = $2",
    )
    .bind(id)
    .bind(addr)
    .bind(MAX_FAILED_LOGINS)
    .execute(db)
    .await?;
    Ok(())
}

/// Check `password` against member `id` from `client`, giving the stored hash that it matches, or
/// none for a wrong one. It counts as wrong until it's known to be right, so that guesses made at
/// the same time count too. A right one resets that address's count and moves a stale hash to
/// today's rounds.
///
/// The password may be changed while this runs: what it lets someone do has to see that the hash is
/// the same ([`still_theirs`]) in the transaction that does it.
async fn check_password(
    db: &DbPool,
    id: i64,
    password: &str,
    client: &Client,
) -> Result<Option<String>> {
    let hash: Option<String> =
        sqlx::query_scalar("SELECT password_hash FROM members WHERE id = $1")
            .bind(id)
            .fetch_optional(db)
            .await?;
    let Some(hash) = hash else {
        return Ok(None);
    };
    if !count_wrong(db, id, &client.addr).await? {
        return Err(ApiError::slow_down("locked"));
    }
    match common::auth::verify_password(password.to_string(), hash.clone()).await {
        Ok(true) => {}
        Ok(false) => return Ok(None),
        // it wasn't looked at
        Err(e) => {
            uncount_wrong(db, id, &client.addr).await?;
            return Err(hash_error(e));
        }
    }
    sqlx::query("DELETE FROM login_locks WHERE member_id = $1 AND addr = $2")
        .bind(id)
        .bind(&client.addr)
        .execute(db)
        .await?;
    if common::crypto::password_needs_rehash(&hash) {
        let new = hash_password(password).await?;
        let moved = sqlx::query(
            "UPDATE members SET password_hash = $2 WHERE id = $1 AND password_hash = $3",
        )
        .bind(id)
        .bind(&new)
        .bind(&hash)
        .execute(db)
        .await?
        .rows_affected();
        if moved == 1 {
            return Ok(Some(new));
        }
    }
    Ok(Some(hash))
}

/// Refuse unless `hash` is still member `id`'s, which it then stays until the transaction `conn` is
/// in ends.
async fn still_theirs(conn: &mut PgConnection, id: i64, hash: &str) -> Result<()> {
    let row: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM members WHERE id = $1 AND password_hash = $2 FOR NO KEY UPDATE",
    )
    .bind(id)
    .bind(hash)
    .fetch_optional(&mut *conn)
    .await?;
    row.map(|_| ()).ok_or(WRONG_PASSWORD)
}

/// Check that whoever holds the session knows the password too, giving its hash for
/// [`still_theirs`].
pub async fn confirm_password(
    db: &DbPool,
    me: &Me,
    password: &str,
    client: &Client,
) -> Result<String> {
    let hash = check_password(db, me.id, password, client).await?;
    hash.ok_or(WRONG_PASSWORD)
}

/// Hold the password that `hash` is of until the transaction `conn` is in ends.
pub async fn hold_password(conn: &mut PgConnection, me: &Me, hash: &str) -> Result<()> {
    still_theirs(conn, me.id, hash).await
}

/// Check a password and start a session. An unknown username costs a hash too, so the failures look
/// alike.
pub async fn login(db: &DbPool, username: &str, password: &str, client: &Client) -> Result<String> {
    let id: Option<i64> = sqlx::query_scalar("SELECT id FROM members WHERE username = $1")
        .bind(normalize_username(username))
        .fetch_optional(db)
        .await?;
    let Some(id) = id else {
        common::auth::verify_nothing(password.to_string())
            .await
            .map_err(hash_error)?;
        return Err(WRONG_LOGIN);
    };
    let hash = check_password(db, id, password, client).await?;
    let hash = hash.ok_or(WRONG_LOGIN)?;
    let mut tx = db.begin().await?;
    still_theirs(&mut tx, id, &hash)
        .await
        .map_err(|_| WRONG_LOGIN)?;
    // only to whoever has the password (PLUME-34)
    not_suspended(&mut tx, id).await?;
    let token = new_session(&mut tx, id, client).await?;
    tx.commit().await?;
    Ok(token)
}

async fn not_suspended(conn: &mut PgConnection, id: i64) -> Result<()> {
    let suspended: bool =
        sqlx::query_scalar("SELECT suspended IS NOT NULL FROM members WHERE id = $1")
            .bind(id)
            .fetch_one(&mut *conn)
            .await?;
    match suspended {
        true => Err(ApiError::forbidden("suspended")),
        false => Ok(()),
    }
}

pub async fn logout(db: &DbPool, token: &str) -> Result<()> {
    sqlx::query("DELETE FROM sessions WHERE token_hash = $1")
        .bind(common::auth::token_hash(token))
        .execute(db)
        .await?;
    Ok(())
}

/// Give `member` another password: what the old one gave access to ends, every lock lifts, and this
/// browser signs in. The recovery code is replaced, as whoever had the old password may have made
/// it.
async fn replace_password(
    conn: &mut PgConnection,
    member: i64,
    hash: &str,
    client: &Client,
) -> Result<SignedIn> {
    sqlx::query("UPDATE members SET password_hash = $2 WHERE id = $1")
        .bind(member)
        .bind(hash)
        .execute(&mut *conn)
        .await?;
    for sql in [
        "DELETE FROM sessions WHERE member_id = $1",
        "DELETE FROM email_codes WHERE member_id = $1",
        "DELETE FROM login_locks WHERE member_id = $1",
    ] {
        sqlx::query(sql).bind(member).execute(&mut *conn).await?;
    }
    Ok(SignedIn {
        recovery_code: Some(set_recovery(conn, member).await?),
        token: new_session(conn, member, client).await?,
    })
}

/// Set a new password with a recovery code, or with one that was emailed (PLUME-7).
pub async fn recover(
    db: &DbPool,
    username: &str,
    code: &str,
    password: &str,
    client: &Client,
) -> Result<SignedIn> {
    validate_password(password)?;
    let id: Option<i64> = sqlx::query_scalar("SELECT id FROM members WHERE username = $1")
        .bind(normalize_username(username))
        .fetch_optional(db)
        .await?;
    let id = id.ok_or(WRONG_RECOVERY)?;
    let emailed = common::auth::is_email_code(code);
    let given = common::auth::recovery_hash(code);
    let right = if emailed {
        email::try_code(db, id, Kind::Reset, code).await?
    } else {
        sqlx::query_scalar("SELECT recovery_hash = $2 FROM members WHERE id = $1")
            .bind(id)
            .bind(&given)
            .fetch_optional(db)
            .await?
            .unwrap_or(false)
    };
    if !right {
        return Err(WRONG_RECOVERY);
    }
    let hash = hash_password(password).await?;
    let mut tx = db.begin().await?;
    let stored: Option<String> =
        sqlx::query_scalar("SELECT recovery_hash FROM members WHERE id = $1 FOR NO KEY UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    // it must still be their code, so it works once
    let still = match emailed {
        true => email::use_code(&mut tx, id, Kind::Reset, code)
            .await?
            .is_some(),
        false => stored.as_deref() == Some(given.as_str()),
    };
    if !still {
        return Err(WRONG_RECOVERY);
    }
    not_suspended(&mut tx, id).await?;
    let signed = replace_password(&mut tx, id, &hash, client).await?;
    tx.commit().await?;
    Ok(signed)
}

/// Change the password given the current one. The session returned replaces this browser's.
pub async fn change_password(
    db: &DbPool,
    me: &Me,
    current: &str,
    new: &str,
    client: &Client,
) -> Result<SignedIn> {
    validate_password(new)?;
    let was = confirm_password(db, me, current, client).await?;
    let hash = hash_password(new).await?;
    let mut tx = db.begin().await?;
    still_theirs(&mut tx, me.id, &was).await?;
    let signed = replace_password(&mut tx, me.id, &hash, client).await?;
    tx.commit().await?;
    Ok(signed)
}

/// Make a recovery code in place of the one there is, given the password.
pub async fn new_recovery(db: &DbPool, me: &Me, password: &str, client: &Client) -> Result<String> {
    let hash = confirm_password(db, me, password, client).await?;
    let mut tx = db.begin().await?;
    still_theirs(&mut tx, me.id, &hash).await?;
    let code = set_recovery(&mut tx, me.id).await?;
    tx.commit().await?;
    Ok(code)
}

pub async fn change_username(
    db: &DbPool,
    me: &Me,
    username: &str,
    password: &str,
    client: &Client,
) -> Result<String> {
    let username = validate_username(username)?;
    let hash = confirm_password(db, me, password, client).await?;
    let mut tx = db.begin().await?;
    still_theirs(&mut tx, me.id, &hash).await?;
    let changed = sqlx::query(
        "UPDATE members SET username = $2 WHERE id = $1
             AND NOT EXISTS (SELECT 1 FROM members WHERE username = $2 AND id <> $1)",
    )
    .bind(me.id)
    .bind(&username)
    .execute(&mut *tx)
    .await;
    let taken = match changed {
        Ok(done) => done.rows_affected() == 0,
        // someone took it in the same moment
        Err(e)
            if e.as_database_error()
                .is_some_and(|d| d.is_unique_violation()) =>
        {
            true
        }
        Err(e) => return Err(e.into()),
    };
    if taken {
        return Err(ApiError::conflict("username_taken"));
    }
    tx.commit().await?;
    Ok(username)
}

pub async fn set_locale(db: &DbPool, me: &Me, locale: &str) -> Result<()> {
    sqlx::query("UPDATE members SET locale = $2 WHERE id = $1")
        .bind(me.id)
        .bind(validate_locale(locale)?)
        .execute(db)
        .await?;
    Ok(())
}

/// The live sessions of the member, `token`'s first, then by last use.
pub async fn devices(db: &DbPool, me: &Me, token: &str) -> Result<Value> {
    Ok(sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', s.id, 'agent', s.agent, 'created', s.created,
             'last_used', s.last_used, 'current', s.token_hash = $2
         ) ORDER BY s.token_hash = $2 DESC, s.last_used DESC), '[]')
         FROM sessions s WHERE s.member_id = $1 AND s.expires > now()",
    )
    .bind(me.id)
    .bind(common::auth::token_hash(token))
    .fetch_one(db)
    .await?)
}

/// End another session of the member; this browser's own ends by signing out.
pub async fn end_session(db: &DbPool, me: &Me, id: i64, token: &str) -> Result<()> {
    let ended =
        sqlx::query("DELETE FROM sessions WHERE member_id = $1 AND id = $2 AND token_hash <> $3")
            .bind(me.id)
            .bind(id)
            .bind(common::auth::token_hash(token))
            .execute(db)
            .await?
            .rows_affected();
    match ended {
        0 => Err(ApiError::not_found()),
        _ => Ok(()),
    }
}

pub async fn end_other_sessions(db: &DbPool, me: &Me, token: &str) -> Result<u64> {
    let ended = sqlx::query("DELETE FROM sessions WHERE member_id = $1 AND token_hash <> $2")
        .bind(me.id)
        .bind(common::auth::token_hash(token))
        .execute(db)
        .await?;
    Ok(ended.rows_affected())
}

/// The member behind a live session token, and whether the session was just extended so its cookie
/// should be sent again.
pub async fn session_me(db: &DbPool, token: &str) -> Result<Option<(Me, bool)>> {
    let row = sqlx::query(
        "WITH s AS (
             SELECT member_id, expires < now() + make_interval(days => $2) AS stale,
                 last_used < now() - make_interval(secs => $4) AS idle
             FROM sessions WHERE token_hash = $1 AND expires > now()
         ), u AS (
             UPDATE sessions SET last_used = now(),
                 expires = CASE WHEN (SELECT stale FROM s)
                     THEN now() + make_interval(days => $3) ELSE expires END
             WHERE token_hash = $1 AND ((SELECT stale FROM s) OR (SELECT idle FROM s))
         ), seen AS (
             UPDATE members SET last_seen = now()
             WHERE id = (SELECT member_id FROM s WHERE stale OR idle)
         )
         SELECT m.id, m.username, m.name, m.locale, s.stale
         FROM s JOIN members m ON m.id = s.member_id AND m.suspended IS NULL",
    )
    .bind(common::auth::token_hash(token))
    .bind(SESSION_REFRESH_DAYS)
    .bind(SESSION_DAYS as i32)
    .bind(LAST_USED_SECS)
    .fetch_optional(db)
    .await?;
    Ok(row.map(|row| {
        let me = Me {
            id: row.get("id"),
            username: row.get("username"),
            name: row.get("name"),
            locale: row.get("locale"),
        };
        (me, row.get("stale"))
    }))
}

/// What the account page shows.
pub async fn account(state: &crate::State, me: &Me, token: &str) -> Result<Value> {
    Ok(json!({
        "username": me.username,
        "locale": me.locale,
        "devices": devices(&state.db, me, token).await?,
        "email": email::status(state, me).await?,
        "blocks": crate::safety::blocked_by(&state.db, me).await?,
    }))
}

/// Delete the account, given the password (PLUME-35).
pub async fn delete(db: &DbPool, me: &Me, password: &str, client: &Client) -> Result<()> {
    let hash = confirm_password(db, me, password, client).await?;
    let mut tx = db.begin().await?;
    still_theirs(&mut tx, me.id, &hash).await?;
    remove(&mut tx, me.id).await?;
    tx.commit().await?;
    Ok(())
}

/// Delete `member` and take them out of their groups, unless they own one.
pub async fn remove(conn: &mut PgConnection, member: i64) -> Result<()> {
    let groups: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM groups WHERE deleted IS NULL
             AND id IN (SELECT group_id FROM memberships WHERE member_id = $1)
         ORDER BY id FOR UPDATE",
    )
    .bind(member)
    .fetch_all(&mut *conn)
    .await?;
    // asked once the groups are locked, as one may just have been made theirs
    let owns: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM memberships WHERE member_id = $1 AND role = 'owner')",
    )
    .bind(member)
    .fetch_one(&mut *conn)
    .await?;
    if owns {
        return Err(ApiError::conflict("owns_a_group"));
    }
    // whoever writes in one of their threads is done with it before they go
    sqlx::query("SELECT 1 FROM threads WHERE $1 IN (a_id, b_id) ORDER BY id FOR UPDATE")
        .bind(member)
        .execute(&mut *conn)
        .await?;
    for group in groups {
        groups::take_out(conn, group, member).await?;
    }
    sqlx::query("DELETE FROM members WHERE id = $1")
        .bind(member)
        .execute(&mut *conn)
        .await?;
    clear_threads(conn).await
}

/// Delete the threads that nobody is left to read: both members are gone, or one is and the other
/// wrote nothing (PLUME-35).
async fn clear_threads(conn: &mut PgConnection) -> Result<()> {
    sqlx::query(
        "DELETE FROM threads t WHERE (a_id IS NULL AND b_id IS NULL)
             OR ((a_id IS NULL OR b_id IS NULL)
                 AND NOT EXISTS (SELECT 1 FROM letters l WHERE l.thread_id = t.id))",
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Delete expired sessions and wrong password counts gone quiet, with the hourly cleanup.
pub async fn sweep(db: &DbPool) -> Result<u64> {
    let sessions = sqlx::query("DELETE FROM sessions WHERE expires <= now()")
        .execute(db)
        .await?;
    let locks = sqlx::query(
        "DELETE FROM login_locks
         WHERE updated < now() - make_interval(hours => $1)
             AND (locked_until IS NULL OR locked_until <= now())",
    )
    .bind(LOCK_KEPT_HOURS)
    .execute(db)
    .await?;
    Ok(sessions.rows_affected() + locks.rows_affected())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usernames_are_lower_case_and_plain() {
        assert_eq!(validate_username("  Ada_L ").unwrap(), "ada_l");
        for bad in ["ab", &"a".repeat(25), ""] {
            assert_eq!(validate_username(bad).unwrap_err().code, "username_length");
        }
        for bad in ["a b", "\u{e4}d\u{e4}", "a!c"] {
            let error = validate_username(bad).unwrap_err();
            assert_eq!(error.code, "username_characters");
        }
    }

    #[test]
    fn passwords_have_a_length() {
        assert!(validate_password("12345678").is_ok());
        assert_eq!(
            validate_password("1234567").unwrap_err().code,
            "password_short"
        );
        let long = "a".repeat(MAX_PASSWORD_BYTES + 1);
        assert_eq!(validate_password(&long).unwrap_err().code, "password_long");
    }

    #[test]
    fn only_languages_with_a_catalog_are_taken() {
        assert_eq!(validate_locale("fr").unwrap(), "fr");
        assert_eq!(validate_locale("de").unwrap_err().code, "locale");
    }
}
