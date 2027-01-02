//! A member's email address and the codes sent to it (PLUME-7, PLUME-40). An email that confirms an
//! address has nothing that a member wrote in it, as the address may not be theirs.

use crate::accounts::{self, Me};
use crate::error::{ApiError, Result};
use crate::{words, State};
use axum::http::StatusCode;
use common::auth::Client;
use common::db::DbPool;
use common::email::{valid_address, Mailer};
use serde_json::Value;
use sqlx::PgConnection;

/// How long an emailed code works, and how many guesses it takes.
pub const CODE_MINUTES: i32 = 15;
pub const MAX_TRIES: i32 = 5;
/// Codes to one member in 24 hours.
pub const MEMBER_CODES_A_DAY: i64 = 6;
/// Codes to set a password that one client address may ask for at once, and how fast it gets more
/// after.
pub const ASK_BURST: f64 = 5.0;
pub const ASK_REFILL_SECS: f64 = 300.0;
/// Advisory-lock id that emails are counted under: "plummail" as big-endian bytes.
const COUNT_LOCK_ID: i64 = 0x706c_756d_6d61_696c_u64 as i64;

/// What an emailed code is for.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// It shows that an address is theirs.
    Confirm,
    /// It sets a new password.
    Reset,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Confirm => "confirm",
            Kind::Reset => "reset",
        }
    }
}

fn mailer(state: &State) -> Result<&Mailer> {
    let off = ApiError::new(StatusCode::NOT_FOUND, "email_off");
    state.mailer.as_ref().ok_or(off)
}

/// Count an email to `member` before it is sent, false when that would be too many (PLUME-40). Those
/// of kind `notice` are notifications, which leave room for the others, `report` is one to an operator,
/// whose `member` is 0, and the rest are codes.
pub async fn count(conn: &mut PgConnection, a_day: i64, member: i64, kind: &str) -> Result<bool> {
    // one at a time, so that two don't both take the last one
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(COUNT_LOCK_ID)
        .execute(&mut *conn)
        .await?;
    let counted = sqlx::query(
        "INSERT INTO emails_sent (member_id, kind)
         SELECT $1, $2 FROM (
             SELECT count(*) AS all_sent,
                 count(*) FILTER (WHERE kind = 'notice') AS notices,
                 count(*) FILTER (WHERE kind IN ('confirm', 'reset')) AS codes,
                 count(*) FILTER (WHERE kind IN ('confirm', 'reset') AND member_id = $1) AS theirs
             FROM emails_sent WHERE at > now() - make_interval(days => 1)) s
         WHERE s.all_sent < $3 AND CASE $2
             WHEN 'notice' THEN s.notices < $3 - $3 / 4
             WHEN 'report' THEN true
             ELSE s.codes < greatest($3 / 2, 1) AND s.theirs < $4 END",
    )
    .bind(member)
    .bind(kind)
    .bind(a_day)
    .bind(MEMBER_CODES_A_DAY)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    Ok(counted == 1)
}

/// Make `member` a code of `kind` to send to `address`, in place of any they had, or none when
/// that's too many emails.
async fn new_code(
    conn: &mut PgConnection,
    a_day: i64,
    member: i64,
    kind: Kind,
    address: &str,
) -> Result<Option<String>> {
    if !count(conn, a_day, member, kind.name()).await? {
        return Ok(None);
    }
    let code = common::auth::new_email_code().map_err(|_| ApiError::internal("email code"))?;
    sqlx::query(
        "INSERT INTO email_codes (member_id, kind, address, code_hash, expires)
         VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))
         ON CONFLICT (member_id, kind) DO UPDATE SET address = excluded.address,
             code_hash = excluded.code_hash, tries = 0, expires = excluded.expires",
    )
    .bind(member)
    .bind(kind.name())
    .bind(address)
    .bind(common::auth::recovery_hash(&code))
    .bind(CODE_MINUTES)
    .execute(&mut *conn)
    .await?;
    Ok(Some(code))
}

/// Whether `code` is the live one of `kind` that `member` has. It counts as a guess first, so
/// guesses made at the same time count too.
pub async fn try_code(db: &DbPool, member: i64, kind: Kind, code: &str) -> Result<bool> {
    let stored: Option<String> = sqlx::query_scalar(
        "UPDATE email_codes SET tries = tries + 1
         WHERE member_id = $1 AND kind = $2 AND expires > now() AND tries < $3
         RETURNING code_hash",
    )
    .bind(member)
    .bind(kind.name())
    .bind(MAX_TRIES)
    .fetch_optional(db)
    .await?;
    // compared as hashes, so the time taken says nothing about the code
    Ok(stored.is_some_and(|s| s == common::auth::recovery_hash(code)))
}

/// Use up a code that [`try_code`] found right, giving the address it went to, or none if it was
/// used or replaced since.
pub async fn use_code(
    conn: &mut PgConnection,
    member: i64,
    kind: Kind,
    code: &str,
) -> Result<Option<String>> {
    Ok(sqlx::query_scalar(
        "DELETE FROM email_codes
         WHERE member_id = $1 AND kind = $2 AND code_hash = $3 AND expires > now()
         RETURNING address",
    )
    .bind(member)
    .bind(kind.name())
    .bind(common::auth::recovery_hash(code))
    .fetch_optional(&mut *conn)
    .await?)
}

/// What the account page shows: the confirmed address, one waiting for its code, and what they want
/// mail about. Null where email is off.
pub async fn status(state: &State, me: &Me) -> Result<Value> {
    if state.mailer.is_none() {
        return Ok(Value::Null);
    }
    Ok(sqlx::query_scalar(
        "SELECT jsonb_build_object('address', m.email,
             'pending', (SELECT c.address FROM email_codes c
                 WHERE c.member_id = m.id AND c.kind = 'confirm' AND c.expires > now()),
             'rounds', m.mail_rounds, 'letters', m.mail_letters,
             'corrections', m.mail_corrections, 'invitations', m.mail_invitations)
         FROM members m WHERE m.id = $1",
    )
    .bind(me.id)
    .fetch_one(&state.db)
    .await?)
}

/// Send a code to `address`, given the password: typing it in makes the address theirs.
pub async fn ask(
    state: &State,
    me: &Me,
    address: &str,
    password: &str,
    client: &Client,
) -> Result<()> {
    let mailer = mailer(state)?;
    let address = valid_address(address).ok_or(ApiError::invalid("email_address"))?;
    let hash = accounts::confirm_password(&state.db, me, password, client).await?;
    let mut tx = state.db.begin().await?;
    accounts::hold_password(&mut tx, me, &hash).await?;
    let a_day = state.config.emails_a_day;
    let code = new_code(&mut tx, a_day, me.id, Kind::Confirm, &address).await?;
    let code = code.ok_or(ApiError::slow_down("too_many_emails"))?;
    tx.commit().await?;
    let minutes = CODE_MINUTES.to_string();
    let fields = [("code", code.as_str()), ("minutes", &minutes)];
    let subject = words::say(&me.locale, "mail.confirm.subject", &[]);
    let text = words::say(&me.locale, "mail.confirm.text", &fields);
    if let Err(e) = mailer.send(&address, &subject, &text).await {
        tracing::warn!("plume email to member {} not sent: {e}", me.id);
        let mut conn = state.db.acquire().await?;
        use_code(&mut conn, me.id, Kind::Confirm, &code).await?;
        return Err(ApiError::new(StatusCode::BAD_GATEWAY, "email_not_sent"));
    }
    Ok(())
}

/// Make the address that `code` was sent to the member's.
pub async fn confirm(state: &State, me: &Me, code: &str) -> Result<()> {
    let wrong = ApiError::invalid("wrong_code");
    if !try_code(&state.db, me.id, Kind::Confirm, code).await? {
        return Err(wrong);
    }
    let mut tx = state.db.begin().await?;
    let address = use_code(&mut tx, me.id, Kind::Confirm, code).await?;
    set_address(&mut tx, me.id, Some(&address.ok_or(wrong)?)).await?;
    tx.commit().await?;
    Ok(())
}

/// Take the address off, given the password.
pub async fn remove(state: &State, me: &Me, password: &str, client: &Client) -> Result<()> {
    let hash = accounts::confirm_password(&state.db, me, password, client).await?;
    let mut tx = state.db.begin().await?;
    accounts::hold_password(&mut tx, me, &hash).await?;
    set_address(&mut tx, me.id, None).await?;
    tx.commit().await?;
    Ok(())
}

/// Codes sent to the address before end with it.
async fn set_address(conn: &mut PgConnection, member: i64, address: Option<&str>) -> Result<()> {
    sqlx::query("UPDATE members SET email = $2 WHERE id = $1")
        .bind(member)
        .bind(address)
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM email_codes WHERE member_id = $1")
        .bind(member)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Send the member of that username a code that sets a new password, if they have an address. It
/// goes on by itself, so neither the answer nor how long it takes says whether they do.
pub fn send_reset(state: &State, username: &str) -> Result<()> {
    mailer(state)?;
    let (state, username) = (state.clone(), accounts::normalize_username(username));
    common::trace::spawn(async move {
        // a database error is in the log already
        let _ = reset_code(&state, &username).await;
    });
    Ok(())
}

async fn reset_code(state: &State, username: &str) -> Result<()> {
    let mut tx = state.db.begin().await?;
    let to: Option<(i64, String, String)> = sqlx::query_as(
        "SELECT id, locale, email FROM members
         WHERE username = $1 AND email IS NOT NULL AND suspended IS NULL FOR NO KEY UPDATE",
    )
    .bind(username)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((member, locale, address)) = to else {
        return Ok(());
    };
    let a_day = state.config.emails_a_day;
    let Some(code) = new_code(&mut tx, a_day, member, Kind::Reset, &address).await? else {
        tracing::info!("plume reset email to member {member} left out: too many");
        return Ok(());
    };
    tx.commit().await?;
    let (minutes, url) = (CODE_MINUTES.to_string(), state.config.url("/recover"));
    let fields = [
        ("code", code.as_str()),
        ("minutes", &minutes),
        ("username", username),
        ("url", &url),
    ];
    let subject = words::say(&locale, "mail.reset.subject", &[]);
    let text = words::say(&locale, "mail.reset.text", &fields);
    if let Err(e) = mailer(state)?.send(&address, &subject, &text).await {
        tracing::warn!("plume reset email to member {member} not sent: {e}");
    }
    Ok(())
}

/// Delete codes that ended, and what was sent longer ago than the limits count.
pub async fn sweep(db: &DbPool) -> Result<u64> {
    let mut n = 0;
    for sql in [
        "DELETE FROM email_codes WHERE expires <= now()",
        "DELETE FROM emails_sent WHERE at <= now() - make_interval(days => 1)",
    ] {
        n += sqlx::query(sql).execute(db).await?.rows_affected();
    }
    Ok(n)
}

/// What the member wants mail about (PLUME-28).
#[derive(serde::Deserialize)]
pub struct Wants {
    pub rounds: bool,
    pub letters: bool,
    pub corrections: bool,
    pub invitations: bool,
}

pub async fn set_wants(state: &State, me: &Me, wants: Wants) -> Result<()> {
    mailer(state)?;
    let set = sqlx::query(
        "UPDATE members SET mail_rounds = $2, mail_letters = $3, mail_corrections = $4,
             mail_invitations = $5
         WHERE id = $1 AND email IS NOT NULL",
    )
    .bind(me.id)
    .bind(wants.rounds)
    .bind(wants.letters)
    .bind(wants.corrections)
    .bind(wants.invitations)
    .execute(&state.db)
    .await?;
    if set.rows_affected() == 0 {
        return Err(ApiError::conflict("no_email"));
    }
    Ok(())
}
