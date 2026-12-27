//! A member's email address and the codes sent to it (NOD-81 to NOD-83).
//! Nothing a member wrote goes in an email to confirm an address, as it may
//! not be theirs.

use crate::accounts::{self, Me};
use crate::error::{ApiError, Result};
use crate::notify::{self, Note};
use crate::State;
use axum::http::StatusCode;
use common::auth::Client;
use common::db::DbPool;
use common::email::{valid_address, Mailer};
use serde_json::{json, Value};
use sqlx::PgConnection;

/// How long an emailed code works, and how many guesses it takes.
pub const CODE_MINUTES: i32 = 15;
pub const MAX_TRIES: i32 = 5;

/// Emails sent in 24 hours, to everyone together: under the 100 a day of
/// Resend's free plan. Confirming addresses, which anyone can ask for, may
/// take only half of them from setting passwords.
pub const MAX_A_DAY: i64 = 90;
pub const MAX_CONFIRMS_A_DAY: i64 = 45;
/// Emails of one kind to one member in 24 hours.
pub const MEMBER_A_DAY: i64 = 6;
/// How long after a code to set a password another is sent.
const RESET_GAP_SECS: i32 = 60;
/// Codes to set a password that one client address may ask for at once, and
/// how fast it gets more after.
pub const ASK_BURST: f64 = 5.0;
pub const ASK_REFILL_SECS: f64 = 300.0;
/// Members who may share an address and each be sent a code there.
const SHARING: i64 = 4;

/// What an email is for.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// A code that shows an address is theirs.
    Confirm,
    /// A code that sets a new password.
    Reset,
    /// Word of a change to how they sign in.
    Notice,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Confirm => "confirm",
            Kind::Reset => "reset",
            Kind::Notice => "notice",
        }
    }
}

fn mailer(state: &State) -> Result<&Mailer> {
    state.mailer.as_ref().ok_or_else(|| {
        ApiError::new(
            StatusCode::NOT_FOUND,
            "email_off",
            "email isn't set up on this server",
        )
    })
}

fn too_many() -> ApiError {
    ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        "slow_down",
        "nod can't send you another email right now, try again tomorrow",
    )
}

/// Count an email of `kind` to `member` before it is sent, false when that
/// would be too many (NOD-83).
async fn count(conn: &mut PgConnection, member: i64, kind: Kind) -> Result<bool> {
    let most_of_kind = match kind {
        Kind::Confirm => MAX_CONFIRMS_A_DAY,
        _ => MAX_A_DAY,
    };
    let gap = if kind == Kind::Reset {
        RESET_GAP_SECS
    } else {
        0
    };
    let counted = sqlx::query(
        "INSERT INTO emails_sent (member_id, kind)
         SELECT $1, $2 FROM (
             SELECT count(*) AS all_sent,
                 count(*) FILTER (WHERE kind = $2) AS of_kind,
                 count(*) FILTER (WHERE kind = $2 AND member_id = $1) AS theirs,
                 max(at) FILTER (WHERE kind = $2 AND member_id = $1) AS last
             FROM emails_sent WHERE at > now() - make_interval(days => 1)) s
         WHERE s.all_sent < $3 AND s.of_kind < $4 AND s.theirs < $5
             AND (s.last IS NULL OR s.last <= now() - make_interval(secs => $6))",
    )
    .bind(member)
    .bind(kind.name())
    .bind(MAX_A_DAY)
    .bind(most_of_kind)
    .bind(MEMBER_A_DAY)
    .bind(f64::from(gap))
    .execute(&mut *conn)
    .await?
    .rows_affected();
    Ok(counted == 1)
}

/// Make `member` a code of `kind` to send to `address`, in place of any they
/// had, or none when that's too many emails. Their row is locked, so they are
/// counted one at a time.
async fn new_code(
    conn: &mut PgConnection,
    member: i64,
    kind: Kind,
    address: &str,
) -> Result<Option<String>> {
    if !count(conn, member, kind).await? {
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

/// Whether `code` is the live one of `kind` that `member` has. It counts as a
/// guess first, so guesses made at the same time count too.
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

/// Use up a code that [`try_code`] found right, giving the address it went
/// to, or none if it was used or replaced since.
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

/// What the account page shows: the address codes go to, one waiting for its
/// code to be typed in, and whether email is on. Null where there is nothing
/// to show.
pub async fn status(state: &State, me: &Me) -> Result<Value> {
    let (address, pending): (Option<String>, Option<String>) = sqlx::query_as(
        "SELECT m.email, (SELECT c.address FROM email_codes c
             WHERE c.member_id = m.id AND c.kind = 'confirm' AND c.expires > now())
         FROM members m WHERE m.id = $1",
    )
    .bind(me.id())
    .fetch_one(&state.db)
    .await?;
    let on = state.mailer.is_some();
    if !on && address.is_none() {
        return Ok(Value::Null);
    }
    Ok(json!({ "address": address, "pending": pending, "on": on }))
}

/// Send a code to `address`, given the password: typing it in makes the
/// address theirs (NOD-81). `session` is the one they ask from.
pub async fn ask(
    state: &State,
    me: &Me,
    session: &str,
    address: &str,
    password: &str,
    client: &Client,
) -> Result<()> {
    let mailer = mailer(state)?;
    let address = valid_address(address)
        .ok_or_else(|| ApiError::invalid("that doesn't look like an email address"))?;
    accounts::confirm_password(&state.db, me, Some(password), client).await?;
    let mut tx = state.db.begin().await?;
    accounts::take_turn(&mut tx, me).await?;
    still_signed_in(&mut tx, session).await?;
    let code = new_code(&mut tx, me.id(), Kind::Confirm, &address).await?;
    let code = code.ok_or_else(too_many)?;
    tx.commit().await?;
    let text = format!(
        "Your code is {code}\n\n\
         Type it in on your account page in nod, within {CODE_MINUTES} minutes. After that, nod can \
         send you a code here if you forget your password.\n\n\
         If you didn't ask for this, ignore it. Nothing more will be sent here."
    );
    if let Err(e) = mailer.send(&address, "Your code for nod", &text).await {
        tracing::warn!("nod email to member {} not sent: {e}", me.id());
        use_code(
            &mut *state.db.acquire().await?,
            me.id(),
            Kind::Confirm,
            &code,
        )
        .await?;
        return Err(ApiError::new(
            StatusCode::BAD_GATEWAY,
            "not_sent",
            "the email couldn't be sent, check the address or try again later",
        ));
    }
    Ok(())
}

/// A password changed since it was checked ended this session, and what the
/// old one was used for must not outlive it (NOD-9).
async fn still_signed_in(conn: &mut PgConnection, session: &str) -> Result<()> {
    match accounts::just_signed_in(conn, session).await? {
        Some(_) => Ok(()),
        None => Err(ApiError::unauthorized("sign in first")),
    }
}

/// Make the address that `code` was sent to the member's (NOD-81).
pub async fn confirm(state: &State, me: &Me, code: &str) -> Result<()> {
    let wrong = || ApiError::invalid("that code is wrong or has ended");
    if !try_code(&state.db, me.id(), Kind::Confirm, code).await? {
        return Err(wrong());
    }
    let mut tx = state.db.begin().await?;
    accounts::take_turn(&mut tx, me).await?;
    let address = use_code(&mut tx, me.id(), Kind::Confirm, code).await?;
    let address = address.ok_or_else(wrong)?;
    let old = set_address(&mut tx, me.id(), Some(&address)).await?;
    let note = Note {
        member: me.id(),
        kind: "email",
        request: None,
        title: "Your nod account has a new email address".to_string(),
        body: "Codes to set your password go there. If you didn't add it, change your password and remove it.".to_string(),
    };
    notify::add(&mut tx, note).await?;
    tx.commit().await?;
    // the same one again is no news to it
    if let Some(old) = old.filter(|old| !old.eq_ignore_ascii_case(&address)) {
        tell_moved(state, me.id(), old);
    }
    Ok(())
}

/// Take the member's address off, given the password (NOD-81).
pub async fn remove(
    state: &State,
    me: &Me,
    session: &str,
    password: &str,
    client: &Client,
) -> Result<()> {
    accounts::confirm_password(&state.db, me, Some(password), client).await?;
    let mut tx = state.db.begin().await?;
    accounts::take_turn(&mut tx, me).await?;
    still_signed_in(&mut tx, session).await?;
    let old = set_address(&mut tx, me.id(), None).await?;
    tx.commit().await?;
    if let Some(old) = old {
        tell_moved(state, me.id(), old);
    }
    Ok(())
}

/// Change the address of `member`, whose row is locked, ending the codes sent
/// to the old one, which it gives.
async fn set_address(
    conn: &mut PgConnection,
    member: i64,
    address: Option<&str>,
) -> Result<Option<String>> {
    let old: Option<String> = sqlx::query_scalar("SELECT email FROM members WHERE id = $1")
        .bind(member)
        .fetch_one(&mut *conn)
        .await?;
    sqlx::query("UPDATE members SET email = $2 WHERE id = $1")
        .bind(member)
        .bind(address)
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM email_codes WHERE member_id = $1")
        .bind(member)
        .execute(&mut *conn)
        .await?;
    Ok(old)
}

/// The members that `who` names, by username or address.
pub async fn named(db: &DbPool, who: &str) -> Result<Vec<i64>> {
    // a username has no @, so it is one or the other
    Ok(sqlx::query_scalar(
        "SELECT id FROM members
         WHERE left_at IS NULL AND (username = $1 OR lower(email) = $1) ORDER BY id LIMIT $2",
    )
    .bind(accounts::normalize_username(who))
    .bind(SHARING)
    .fetch_all(db)
    .await?)
}

/// Send whoever `who` names a code that sets a new password, if they have an
/// address (NOD-82). It goes on by itself, so neither the answer nor how long
/// it takes says whether they do.
pub fn send_reset(state: &State, who: String) -> Result<()> {
    mailer(state)?;
    let state = state.clone();
    tokio::spawn(async move {
        let members = match named(&state.db, &who).await {
            Ok(members) => members,
            Err(_) => return,
        };
        for member in members {
            // a database error is in the log already
            let _ = reset_code(&state, member).await;
        }
    });
    Ok(())
}

async fn reset_code(state: &State, member: i64) -> Result<()> {
    let mut tx = state.db.begin().await?;
    let to: Option<(String, String)> = sqlx::query_as(
        "SELECT username, email FROM members
         WHERE id = $1 AND left_at IS NULL AND email IS NOT NULL FOR NO KEY UPDATE",
    )
    .bind(member)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((username, address)) = to else {
        return Ok(());
    };
    let Some(code) = new_code(&mut tx, member, Kind::Reset, &address).await? else {
        tracing::info!("nod reset email to member {member} left out: too many");
        return Ok(());
    };
    tx.commit().await?;
    let text = format!(
        "Your code is {code}\n\n\
         It sets a new password for {username} at {}, once, within {CODE_MINUTES} minutes.\n\n\
         If you didn't ask for this, ignore it. Your password stays as it is.",
        state.site.url("/recover")
    );
    if let Err(e) = mailer(state)?
        .send(&address, "Your code to set a new nod password", &text)
        .await
    {
        tracing::warn!("nod reset email to member {member} not sent: {e}");
    }
    Ok(())
}

/// Tell the member at their address, if they have one, that their password is
/// new (NOD-82).
pub fn tell_password(state: &State, member: i64) {
    let again = state.clone();
    tokio::spawn(async move {
        let address: Option<Option<String>> =
            sqlx::query_scalar("SELECT email FROM members WHERE id = $1")
                .bind(member)
                .fetch_optional(&again.db)
                .await
                .unwrap_or_default();
        if let Some(address) = address.flatten() {
            let text = format!(
                "Your nod password was just changed, and every other device was signed out.\n\n\
                 If that wasn't you, set another at {}, then check the address on your account page.",
                again.site.url("/recover")
            );
            notice(
                &again,
                member,
                &address,
                "Your nod password was changed",
                &text,
            )
            .await;
        }
    });
}

/// Tell an address that it isn't the member's anymore (NOD-81).
fn tell_moved(state: &State, member: i64, address: String) {
    let state = state.clone();
    tokio::spawn(async move {
        let text = "This address was just taken off a nod account, so codes to set its password \
                    don't come here anymore.\n\n\
                    If that wasn't you, sign in to nod and change your password, then add the \
                    address again.";
        let subject = "Your address was taken off nod";
        notice(&state, member, &address, subject, text).await;
    });
}

async fn notice(state: &State, member: i64, address: &str, subject: &str, text: &str) {
    let Some(mailer) = &state.mailer else { return };
    let counted = async {
        let mut conn = state.db.acquire().await?;
        count(&mut conn, member, Kind::Notice).await
    };
    if !matches!(counted.await, Ok(true)) {
        return;
    }
    if let Err(e) = mailer.send(address, subject, text).await {
        tracing::warn!("nod notice to member {member} not sent: {e}");
    }
}

/// Delete codes that ended, and what was sent longer ago than the limits
/// count, with the hourly cleanup (NOD-37).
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
