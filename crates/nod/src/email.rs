//! A member's email address and the codes sent to it (NOD-81 to NOD-83), and
//! to that of someone signing up (NOD-87).
//! Nothing a member wrote goes in an email to confirm an address, as it may
//! not be theirs. A member here is the one that holds an account (NOD-86).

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
/// Of those to confirm an address, the most that go to accounts that add one, so
/// that a few accounts can't keep everyone else from signing up.
pub const MAX_ADDED_A_DAY: i64 = 15;
/// Of all of them, the most that tell of a change to how someone signs in, and
/// how many the other kinds leave for that.
pub const MAX_NOTICES_A_DAY: i64 = 25;
pub const KEPT_FOR_NOTICES: i64 = 10;
/// Emails of one kind to one member in 24 hours.
pub const MEMBER_A_DAY: i64 = 6;
/// Emails of one kind to one address in 24 hours, whoever they are for: as many
/// as two members who share it may have.
pub const ADDRESS_A_DAY: i64 = 2 * MEMBER_A_DAY;
/// How long after a code to set a password another is sent.
const RESET_GAP_SECS: i32 = 60;
/// Codes to set a password that one client address may ask for at once, and
/// how fast it gets more after.
pub const ASK_BURST: f64 = 5.0;
pub const ASK_REFILL_SECS: f64 = 300.0;
/// The same for codes to confirm an address, which are few enough for everyone
/// that one client address may not have them all.
pub const SIGNUP_BURST: f64 = 5.0;
pub const SIGNUP_REFILL_SECS: f64 = 7_200.0;
/// How many times as many codes of either kind a whole IPv6 /48 may ask for.
pub const WIDE: f64 = 2.0;
/// Advisory-lock id that codes to sign up are counted under, as there is no
/// member to lock: "nod_sgnp" as big-endian bytes.
const SIGNUP_LOCK_ID: i64 = 0x6e6f645f73676e70_u64 as i64;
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

fn not_sent() -> ApiError {
    ApiError::new(
        StatusCode::BAD_GATEWAY,
        "not_sent",
        "the email couldn't be sent, check the address or try again later",
    )
}

fn wrong_code() -> ApiError {
    ApiError::invalid("that code is wrong or has ended")
}

/// Count an email of `kind` to `address` before it is sent, false when that would
/// be too many (NOD-83). It is for `member`, or for someone signing up.
async fn count(
    conn: &mut PgConnection,
    member: Option<i64>,
    address: &str,
    kind: Kind,
) -> Result<bool> {
    let (most, most_of_kind) = match kind {
        Kind::Confirm => (MAX_A_DAY - KEPT_FOR_NOTICES, MAX_CONFIRMS_A_DAY),
        Kind::Reset => (MAX_A_DAY - KEPT_FOR_NOTICES, MAX_A_DAY),
        Kind::Notice => (MAX_A_DAY, MAX_NOTICES_A_DAY),
    };
    let most_to_members = match kind {
        Kind::Confirm if member.is_some() => MAX_ADDED_A_DAY,
        _ => MAX_A_DAY,
    };
    let gap = if kind == Kind::Reset {
        RESET_GAP_SECS
    } else {
        0
    };
    let counted = sqlx::query(
        // member 0 is everyone who signs up, each told apart by their address
        "INSERT INTO emails_sent (member_id, kind, address_hash)
         SELECT $1, $2, $3 FROM (
             SELECT count(*) AS all_sent,
                 count(*) FILTER (WHERE kind = $2) AS of_kind,
                 count(*) FILTER (WHERE kind = $2 AND member_id <> 0) AS to_members,
                 count(*) FILTER (WHERE kind = $2 AND address_hash = $3) AS there,
                 count(*) FILTER (WHERE kind = $2 AND member_id = $1
                     AND ($1 <> 0 OR address_hash = $3)) AS theirs,
                 max(at) FILTER (WHERE kind = $2 AND member_id = $1
                     AND ($1 <> 0 OR address_hash = $3)) AS last
             FROM emails_sent WHERE at > now() - make_interval(days => 1)) s
         WHERE s.all_sent < $4 AND s.of_kind < $5 AND s.to_members < $6
             AND s.there < $7 AND s.theirs < $8
             AND (s.last IS NULL OR s.last <= now() - make_interval(secs => $9))",
    )
    .bind(member.unwrap_or(0))
    .bind(kind.name())
    .bind(address_hash(address))
    .bind(most)
    .bind(most_of_kind)
    .bind(most_to_members)
    .bind(ADDRESS_A_DAY)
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
    if !count(conn, Some(member), address, kind).await? {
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
    .bind(me.account)
    .fetch_one(&state.db)
    .await?;
    let on = state.mailer.is_some();
    if !on && address.is_none() {
        return Ok(Value::Null);
    }
    Ok(json!({ "address": address, "pending": pending, "on": on }))
}

fn check_address(raw: &str) -> Result<String> {
    valid_address(raw).ok_or_else(|| ApiError::invalid("that doesn't look like an email address"))
}

/// The address that someone signs up with, or none where email is off, as it
/// can't be shown to be theirs there (NOD-87).
pub fn to_sign_up(state: &State, address: Option<&str>) -> Result<Option<String>> {
    if state.mailer.is_none() {
        return Ok(None);
    }
    match address.map(str::trim).filter(|a| !a.is_empty()) {
        Some(address) => check_address(address).map(Some),
        // a page from before nod asked for one doesn't send it
        None => Err(ApiError::invalid(
            "signing up takes an email address; reload the page if it has no place for one",
        )),
    }
}

/// What is kept of an address someone signs up with, typed in any case.
fn address_hash(address: &str) -> String {
    common::auth::token_hash(&address.to_lowercase())
}

/// Refuse to confirm another address for `client` once it asked for too many
/// (NOD-83).
fn check_client(state: &State, client: &Client) -> Result<()> {
    let addr = (!client.addr.is_empty()).then_some(client.addr.as_str());
    if state.signup_codes.allow(addr) {
        return Ok(());
    }
    Err(ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        "slow_down",
        "too many codes were asked for from where you are, try again later",
    ))
}

/// Send a code to `address` that whoever signs up with it types in, in place
/// of any sent there before (NOD-87).
pub async fn ask_to_sign_up(state: &State, address: &str, client: &Client) -> Result<()> {
    let mailer = mailer(state)?;
    check_client(state, client)?;
    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(SIGNUP_LOCK_ID)
        .execute(&mut *tx)
        .await?;
    if !count(&mut tx, None, address, Kind::Confirm).await? {
        tracing::warn!("nod sign up code left out: too many");
        return Err(too_many());
    }
    let code = common::auth::new_email_code().map_err(|_| ApiError::internal("email code"))?;
    sqlx::query(
        "INSERT INTO signup_codes (address_hash, code_hash, expires)
         VALUES ($1, $2, now() + make_interval(mins => $3))
         ON CONFLICT (address_hash) DO UPDATE SET code_hash = excluded.code_hash,
             tries = 0, expires = excluded.expires",
    )
    .bind(address_hash(address))
    .bind(common::auth::recovery_hash(&code))
    .bind(CODE_MINUTES)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    // only whoever has the address is told
    let already = match named(&state.db, address).await?.is_empty() {
        true => String::new(),
        false => format!(
            "This address has a nod account already. To use that one, don't type the code in, \
             and sign in at {} instead.\n\n",
            state.site.url("/sign-in")
        ),
    };
    let text = format!(
        "Your code is {code}\n\n\
         Type it in where you're signing up for nod, within {CODE_MINUTES} minutes.\n\n{already}\
         If you aren't signing up, ignore this. No account is made without the code."
    );
    if let Err(e) = mailer
        .send(address, "Your code to sign up for nod", &text)
        .await
    {
        tracing::warn!("nod sign up code not sent: {e}");
        use_signup_code(&mut *state.db.acquire().await?, address, &code).await?;
        return Err(not_sent());
    }
    Ok(())
}

/// Refuse unless `code` is the live one sent to `address` to sign up with. It
/// counts as a guess first, as in [`try_code`].
pub async fn try_signup_code(db: &DbPool, address: &str, code: &str) -> Result<()> {
    let stored: Option<String> = sqlx::query_scalar(
        "UPDATE signup_codes SET tries = tries + 1
         WHERE address_hash = $1 AND expires > now() AND tries < $2
         RETURNING code_hash",
    )
    .bind(address_hash(address))
    .bind(MAX_TRIES)
    .fetch_optional(db)
    .await?;
    match stored.is_some_and(|s| s == common::auth::recovery_hash(code)) {
        true => Ok(()),
        false => Err(wrong_code()),
    }
}

/// Use up a code that [`try_signup_code`] found right, false if it was used or
/// replaced since.
async fn use_signup_code(conn: &mut PgConnection, address: &str, code: &str) -> Result<bool> {
    let used = sqlx::query("DELETE FROM signup_codes WHERE address_hash = $1 AND code_hash = $2")
        .bind(address_hash(address))
        .bind(common::auth::recovery_hash(code))
        .execute(&mut *conn)
        .await?
        .rows_affected();
    Ok(used == 1)
}

/// Give the new member `id` the `address` that `code` was sent to, using the
/// code up (NOD-87).
pub async fn signed_up(conn: &mut PgConnection, id: i64, address: &str, code: &str) -> Result<()> {
    if !use_signup_code(conn, address, code).await? {
        return Err(wrong_code());
    }
    sqlx::query("UPDATE members SET email = $2 WHERE id = $1")
        .bind(id)
        .bind(address)
        .execute(&mut *conn)
        .await?;
    Ok(())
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
    let address = check_address(address)?;
    accounts::confirm_password(&state.db, me, Some(password), client).await?;
    check_client(state, client)?;
    let mut tx = state.db.begin().await?;
    accounts::take_turn(&mut tx, me).await?;
    accounts::still_signed_in(&mut tx, session).await?;
    let code = new_code(&mut tx, me.account, Kind::Confirm, &address).await?;
    let code = code.ok_or_else(too_many)?;
    tx.commit().await?;
    let text = format!(
        "Your code is {code}\n\n\
         Type it in on your account page in nod, within {CODE_MINUTES} minutes. After that you can \
         sign in with this address, and nod can send you a code here if you forget your \
         password.\n\n\
         If you didn't ask for this, ignore it. Nothing more will be sent here."
    );
    if let Err(e) = mailer.send(&address, "Your code for nod", &text).await {
        tracing::warn!("nod email to member {} not sent: {e}", me.account);
        use_code(
            &mut *state.db.acquire().await?,
            me.account,
            Kind::Confirm,
            &code,
        )
        .await?;
        return Err(not_sent());
    }
    Ok(())
}

/// Make the address that `code` was sent to the member's (NOD-81).
pub async fn confirm(state: &State, me: &Me, code: &str) -> Result<()> {
    if !try_code(&state.db, me.account, Kind::Confirm, code).await? {
        return Err(wrong_code());
    }
    let mut tx = state.db.begin().await?;
    accounts::take_turn(&mut tx, me).await?;
    let address = use_code(&mut tx, me.account, Kind::Confirm, code).await?;
    let address = address.ok_or_else(wrong_code)?;
    let old = set_address(&mut tx, me.account, Some(&address)).await?;
    let note = Note {
        member: me.id(),
        kind: "email",
        request: None,
        title: "Your nod account has a new email address".to_string(),
        body: "It signs you in, and codes to set your password go there. If you didn't add it, change your password and remove it.".to_string(),
    };
    notify::add(&mut tx, note).await?;
    tx.commit().await?;
    // the same one again is no news to it
    if let Some(old) = old.filter(|old| !old.eq_ignore_ascii_case(&address)) {
        tell_moved(state, me, old);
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
    accounts::still_signed_in(&mut tx, session).await?;
    let old = set_address(&mut tx, me.account, None).await?;
    tx.commit().await?;
    if let Some(old) = old {
        tell_moved(state, me, old);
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
    common::trace::spawn(async move {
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
    common::trace::spawn(async move {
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

/// Tell an address that it isn't the member's anymore, and the username that
/// still signs them in (NOD-81).
fn tell_moved(state: &State, me: &Me, address: String) {
    let state = state.clone();
    let (member, username) = (me.account, me.username.clone());
    common::trace::spawn(async move {
        let text = format!(
            "This address was just taken off a nod account, so it doesn't sign you in and codes \
             to set the password don't come here anymore. The username {username} still signs you \
             in.\n\n\
             If that wasn't you, sign in with it at {} and change your password, then add the \
             address again.",
            state.site.url("/account")
        );
        let subject = "Your address was taken off nod";
        notice(&state, member, &address, subject, &text).await;
    });
}

async fn notice(state: &State, member: i64, address: &str, subject: &str, text: &str) {
    let Some(mailer) = &state.mailer else { return };
    let counted = async {
        let mut conn = state.db.acquire().await?;
        count(&mut conn, Some(member), address, Kind::Notice).await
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
        "DELETE FROM signup_codes WHERE expires <= now()",
        "DELETE FROM emails_sent WHERE at <= now() - make_interval(days => 1)",
    ] {
        n += sqlx::query(sql).execute(db).await?.rows_affected();
    }
    Ok(n)
}
