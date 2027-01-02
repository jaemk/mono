//! Being in several households with one account (NOD-86). Someone is a member
//! of each, with a name, rules, and purchases of its own there, and signs in as
//! one of those members, which holds the username, password, and the rest of
//! the account. The others refer to it (`members.account_id`).
//!
//! Nothing that a partner can see may say that there is another household.

use crate::accounts::{self, Me, ME_COLUMNS, ME_JOINS};
use crate::error::{ApiError, Result};
use crate::requests;
use common::auth::{Client, Limiter};
use common::db::DbPool;
use serde_json::{json, Value};
use sqlx::PgConnection;

/// Most households that one account may be in.
pub const MAX_HOUSEHOLDS: usize = 5;

/// Who the account of `me` is in each of its households, the first joined
/// first.
pub async fn all(conn: &mut PgConnection, me: &Me) -> Result<Vec<Me>> {
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {ME_COLUMNS} FROM members m {ME_JOINS}
         WHERE m.id = $1 OR m.account_id = $1 ORDER BY m.id"
    )))
    .bind(me.account)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows.iter().map(Me::from_row).collect())
}

/// The households to switch between, each with what waits for a decision
/// there.
pub async fn list(conn: &mut PgConnection, me: &Me) -> Result<Value> {
    let mut out = Vec::new();
    for there in all(conn, me).await? {
        let mut home = there.to_json();
        home["to_decide"] = json!(requests::to_decide(conn, &there).await?);
        home["current"] = json!(there.id() == me.id());
        out.push(home);
    }
    Ok(Value::Array(out))
}

/// Show the household where the account is `member`, on the device of
/// `session`, from now on. In a transaction, so they can't leave it meanwhile.
pub async fn switch(conn: &mut PgConnection, me: &Me, session: &str, member: i64) -> Result<()> {
    accounts::take_turn(conn, me).await?;
    if !all(conn, me).await?.iter().any(|m| m.id() == member) {
        return Err(ApiError::not_found("household"));
    }
    show_on(conn, session, member).await
}

async fn show_on(conn: &mut PgConnection, session: &str, member: i64) -> Result<()> {
    sqlx::query("UPDATE sessions SET acting_id = $2 WHERE token_hash = $1")
        .bind(common::auth::token_hash(session))
        .bind(member)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// A household added to an account: who they are there, and a recovery code to
/// show once if they had none.
pub struct Added {
    pub member: i64,
    pub recovery_code: Option<String>,
}

/// Start another household with the account of `me`, in the time zone `tz`.
pub async fn start(
    db: &DbPool,
    signups: &Limiter,
    me: &Me,
    session: &str,
    (name, tz): (&str, &str),
    client: &Client,
) -> Result<Added> {
    let name = accounts::validate_name(name)?;
    let tz = accounts::validate_tz(tz)?;
    let mut conn = db.acquire().await?;
    room_for_one(&all(&mut conn, me).await?)?;
    drop(conn);
    accounts::check_new_household(db, signups, client).await?;
    let mut tx = db.begin().await?;
    let household = accounts::insert_household(&mut tx, &tz).await?;
    let added = add(&mut tx, me, session, household, &name).await?;
    tx.commit().await?;
    Ok(added)
}

/// Whether `me` is in one household alone, that nobody else was ever in and
/// nothing was recorded in, as when two people each sign up before one opens
/// the other's invite. It gives way to the one they join.
pub async fn unused(conn: &mut PgConnection, me: &Me) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT m.account_id IS NULL AND m.categories IS NULL
             AND NOT EXISTS (SELECT 1 FROM members o WHERE o.id <> m.id
                 AND (o.account_id = m.id OR o.household_id = m.household_id))
             AND NOT EXISTS (SELECT 1 FROM requests WHERE household_id = m.household_id)
             AND NOT EXISTS (SELECT 1 FROM shared_goals WHERE household_id = m.household_id)
             AND NOT EXISTS (SELECT 1 FROM small_buys WHERE member_id = m.id)
             AND NOT EXISTS (SELECT 1 FROM wants WHERE member_id = m.id)
             AND NOT EXISTS (SELECT 1 FROM goals WHERE member_id = m.id)
             AND NOT EXISTS (SELECT 1 FROM no_buys WHERE member_id = m.id)
             AND NOT EXISTS (SELECT 1 FROM agents WHERE member_id = m.id)
         FROM members m WHERE m.id = $1",
    )
    .bind(me.id())
    .fetch_optional(&mut *conn)
    .await?
    .unwrap_or(false))
}

/// Lock the household of `me` if it is [`unused`]. One that someone is joining
/// right now is locked already, and stays: waiting for it could be for someone
/// who waits for this.
async fn hold_unused(conn: &mut PgConnection, me: &Me) -> Result<bool> {
    if !unused(conn, me).await? {
        return Ok(false);
    }
    let held = sqlx::query("SELECT 1 FROM households WHERE id = $1 FOR UPDATE SKIP LOCKED")
        .bind(me.household())
        .fetch_optional(&mut *conn)
        .await?;
    if held.is_none() {
        return Ok(false);
    }
    sqlx::query("SELECT 1 FROM members WHERE id = $1 FOR UPDATE")
        .bind(me.id())
        .execute(&mut *conn)
        .await?;
    unused(conn, me).await
}

/// Join the household behind an invite with the account of `me`, in place of
/// their own if that is [`unused`].
pub async fn join(db: &DbPool, me: &Me, session: &str, token: &str, name: &str) -> Result<Added> {
    let name = accounts::validate_name(name)?;
    let mut tx = db.begin().await?;
    let household = accounts::hold_invite(&mut tx, token).await?;
    if all(&mut tx, me)
        .await?
        .iter()
        .any(|m| m.household() == household)
    {
        return Err(ApiError::conflict("you're in this household already"));
    }
    let added = if hold_unused(&mut tx, me).await? {
        replace(&mut tx, me, session, household, &name).await?
    } else {
        add(&mut tx, me, session, household, &name).await?
    };
    accounts::joined(&mut tx, household, added.member, &name).await?;
    tx.commit().await?;
    Ok(added)
}

fn room_for_one(households: &[Me]) -> Result<()> {
    if households.len() >= MAX_HOUSEHOLDS {
        return Err(ApiError::conflict(format!(
            "you're in {MAX_HOUSEHOLDS} households already, which is the most there can be"
        )));
    }
    Ok(())
}

/// Make the account of `me` a member of `household`, and show it on this
/// device.
async fn add(
    conn: &mut PgConnection,
    me: &Me,
    session: &str,
    household: i64,
    name: &str,
) -> Result<Added> {
    accounts::take_turn(conn, me).await?;
    // a password changed meanwhile ended the session
    accounts::still_signed_in(conn, session).await?;
    room_for_one(&all(conn, me).await?)?;
    let member = accounts::insert_again(conn, household, me.account, name).await?;
    show_on(conn, session, member).await?;
    // a password set by one partner would open the other household to them, so
    // that ends, and a recovery code is there in its place
    set_partner_resets(conn, me.account, false).await?;
    let recovery_code = accounts::first_recovery(conn, me.account).await?;
    Ok(Added {
        member,
        recovery_code,
    })
}

/// Make the account of `me` a member of `household` instead of their own, which
/// is held and goes. They are in one as before, so their partner's links and the
/// recovery code they have are left as they are.
async fn replace(
    conn: &mut PgConnection,
    me: &Me,
    session: &str,
    household: i64,
    name: &str,
) -> Result<Added> {
    accounts::still_signed_in(conn, session).await?;
    let member = accounts::insert_again(conn, household, me.account, name).await?;
    move_account(conn, me.account, member).await?;
    sqlx::query("DELETE FROM households WHERE id = $1")
        .bind(me.household())
        .execute(&mut *conn)
        .await?;
    tracing::info!("nod household nobody used gave way to another");
    Ok(Added {
        member,
        recovery_code: None,
    })
}

/// Let a partner make links that set the password of `account`, or not, which
/// ends the one there may be.
async fn set_partner_resets(conn: &mut PgConnection, account: i64, allow: bool) -> Result<()> {
    sqlx::query("UPDATE members SET partner_resets = $2 WHERE id = $1")
        .bind(account)
        .bind(allow)
        .execute(&mut *conn)
        .await?;
    if !allow {
        sqlx::query(
            "DELETE FROM links WHERE member_id IN (
                 SELECT id FROM members WHERE id = $1 OR account_id = $1)",
        )
        .bind(account)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// The member's own say on links that their partner makes to set their password
/// (NOD-38), which there are none of while they are in several households.
pub async fn allow_partner_resets(db: &DbPool, me: &Me, session: &str, allow: bool) -> Result<()> {
    let mut tx = db.begin().await?;
    accounts::take_turn(&mut tx, me).await?;
    accounts::still_signed_in(&mut tx, session).await?;
    if allow && all(&mut tx, me).await?.len() > 1 {
        return Err(ApiError::conflict(
            "a link would open your other household too, so there are none while you're in several",
        ));
    }
    set_partner_resets(&mut tx, me.account, allow).await?;
    tx.commit().await?;
    Ok(())
}

/// Whether the partner of member `member` may make links that set the password
/// of the account they are part of.
pub async fn partner_resets(conn: &mut PgConnection, member: i64) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT a.partner_resets FROM members m JOIN members a ON a.id = coalesce(m.account_id, m.id)
         WHERE m.id = $1",
    )
    .bind(member)
    .fetch_one(&mut *conn)
    .await?)
}

/// Lock all that the account of `me` is a member as, for `me` to leave one of
/// its households, and see that they sign in as another if it was this one.
/// Whether there is another.
pub async fn stay_elsewhere(conn: &mut PgConnection, me: &Me) -> Result<bool> {
    // first, as one being added holds this row, and a list that had to wait for
    // it would be without that one
    sqlx::query("SELECT 1 FROM members WHERE id = $1 FOR UPDATE")
        .bind(me.account)
        .execute(&mut *conn)
        .await?;
    let members: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM members WHERE (id = $1 OR account_id = $1) AND left_at IS NULL
         ORDER BY id FOR UPDATE",
    )
    .bind(me.account)
    .fetch_all(&mut *conn)
    .await?;
    // left or moved from another device since they asked
    if !members.contains(&me.id()) || !members.contains(&me.account) {
        return Err(ApiError::conflict(
            "your households just changed, look again",
        ));
    }
    let Some(next) = members.into_iter().find(|m| *m != me.id()) else {
        return Ok(false);
    };
    if me.id() == me.account {
        move_account(conn, me.account, next).await?;
    }
    sqlx::query("UPDATE sessions SET acting_id = NULL WHERE acting_id = $1")
        .bind(me.id())
        .execute(&mut *conn)
        .await?;
    Ok(true)
}

/// Have the account that signs in as member `from` sign in as `to`, another of
/// its members. Both are locked.
async fn move_account(conn: &mut PgConnection, from: i64, to: i64) -> Result<()> {
    // how they're notified (NOD-51, NOD-88) goes with them, copied before the
    // rest is taken off
    sqlx::query(
        "UPDATE members t SET quiet_from = f.quiet_from, quiet_to = f.quiet_to,
             quiet_tz = f.quiet_tz, muted = f.muted
         FROM members f WHERE t.id = $2 AND f.id = $1",
    )
    .bind(from)
    .bind(to)
    .execute(&mut *conn)
    .await?;
    let row: (String, String, Option<String>, Option<String>, bool) = sqlx::query_as(
        "SELECT username, password_hash, recovery_hash, email, partner_resets
         FROM members WHERE id = $1",
    )
    .bind(from)
    .fetch_one(&mut *conn)
    .await?;
    let (username, password, recovery, email, resets) = row;
    // first, as no two may have the username
    sqlx::query(
        "UPDATE members SET account_id = $2, username = NULL, password_hash = '',
             recovery_hash = NULL, email = NULL
         WHERE id = $1",
    )
    .bind(from)
    .bind(to)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "UPDATE members SET account_id = NULL, username = $2, password_hash = $3,
             recovery_hash = $4, email = $5, partner_resets = $6, last_seen = now()
         WHERE id = $1",
    )
    .bind(to)
    .bind(username)
    .bind(password)
    .bind(recovery)
    .bind(email)
    .bind(resets)
    .execute(&mut *conn)
    .await?;
    for sql in [
        "UPDATE members SET account_id = $2 WHERE account_id = $1",
        "UPDATE sessions SET member_id = $2 WHERE member_id = $1",
        "UPDATE login_locks SET member_id = $2 WHERE member_id = $1",
        "UPDATE email_codes SET member_id = $2 WHERE member_id = $1",
        "UPDATE emails_sent SET member_id = $2 WHERE member_id = $1",
        "UPDATE push_subs SET member_id = $2 WHERE member_id = $1",
    ] {
        sqlx::query(sql)
            .bind(from)
            .bind(to)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}
