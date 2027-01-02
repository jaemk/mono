//! Invitations, by username or with a link that works once (PLUME-14 to PLUME-17).

use crate::accounts::{normalize_username, Me};
use crate::error::{ApiError, Result};
use crate::groups::{self, Role, MAX_MEMBERS};
use crate::limits::{self, Act};
use crate::mails;
use crate::profiles::lines;
use axum::http::StatusCode;
use common::db::DbPool;
use serde_json::{json, Value};
use sqlx::PgConnection;

pub const MAX_NOTE_CHARS: usize = 500;
/// Most unused invitations of a group.
pub const MAX_PENDING: i64 = 20;
pub const INVITATION_DAYS: i32 = 14;

const NO_SUCH_USERNAME: ApiError = ApiError::new(StatusCode::NOT_FOUND, "no_such_username");
const DEAD_LINK: ApiError = ApiError::new(StatusCode::NOT_FOUND, "dead_invitation");

/// What an invitation `i` is that works: not too old, and not from someone who is suspended.
pub const LIVE: &str = "i.expires > now() AND NOT EXISTS (
    SELECT 1 FROM members f WHERE f.id = i.invited_by AND f.suspended IS NOT NULL)";

/// Refuse unless the group, which is locked, has a place for one more (PLUME-15).
async fn check_place(conn: &mut PgConnection, group: i64) -> Result<()> {
    let (members, pending): (i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM memberships WHERE group_id = $1),
             (SELECT count(*) FROM invitations WHERE group_id = $1 AND expires > now())",
    )
    .bind(group)
    .fetch_one(&mut *conn)
    .await?;
    if members + pending >= MAX_MEMBERS {
        return Err(ApiError::conflict("group_full"));
    }
    if pending >= MAX_PENDING {
        return Err(ApiError::conflict("too_many_invitations"));
    }
    Ok(())
}

/// Insert an invitation by its token, returning the token.
async fn insert_link(
    conn: &mut PgConnection,
    group: Option<i64>,
    by: Option<i64>,
    note: &str,
) -> Result<String> {
    let token = common::auth::new_token().map_err(|_| ApiError::internal("invitation"))?;
    sqlx::query(
        "INSERT INTO invitations (group_id, invited_by, token_hash, note, expires)
         VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))",
    )
    .bind(group)
    .bind(by)
    .bind(common::auth::token_hash(&token))
    .bind(note)
    .bind(INVITATION_DAYS)
    .execute(&mut *conn)
    .await?;
    Ok(token)
}

/// Make a link to the group that works once, returning its token.
pub async fn make_link(db: &DbPool, me: &Me, group: i64, note: &str) -> Result<String> {
    let note = lines(note, MAX_NOTE_CHARS, "note_long")?;
    let mut tx = db.begin().await?;
    groups::lock_as(&mut tx, group, me, Role::Manager).await?;
    check_place(&mut tx, group).await?;
    let token = insert_link(&mut tx, Some(group), Some(me.id), &note).await?;
    tx.commit().await?;
    Ok(token)
}

/// Make a link that makes an account and joins no group, as an operator (PLUME-17).
pub async fn make_operator_link(db: &DbPool) -> Result<String> {
    let mut conn = db.acquire().await?;
    insert_link(&mut conn, None, None, "").await
}

/// Invite a member by username. Blocked either way is answered as if there were nobody of that name
/// (PLUME-16).
pub async fn invite(db: &DbPool, me: &Me, group: i64, username: &str, note: &str) -> Result<()> {
    let note = lines(note, MAX_NOTE_CHARS, "note_long")?;
    let mut tx = db.begin().await?;
    groups::lock_as(&mut tx, group, me, Role::Manager).await?;
    let found: Option<(i64, bool, bool)> = sqlx::query_as(
        "SELECT m.id,
             EXISTS (SELECT 1 FROM memberships s WHERE s.group_id = $2 AND s.member_id = m.id),
             EXISTS (SELECT 1 FROM blocks b WHERE (b.member_id = $3 AND b.blocked_id = m.id)
                 OR (b.member_id = m.id AND b.blocked_id = $3))
         FROM members m WHERE m.username = $1 AND m.suspended IS NULL",
    )
    .bind(normalize_username(username))
    .bind(group)
    .bind(me.id)
    .fetch_optional(&mut *tx)
    .await?;
    let member = match found {
        Some((_, true, _)) => return Err(ApiError::conflict("already_member")),
        Some((member, false, false)) => member,
        _ => return Err(NO_SUCH_USERNAME),
    };
    // one that doesn't work is not in the way of another
    let dead = format!(
        "DELETE FROM invitations i WHERE i.group_id = $1
             AND (i.expires <= now() OR (i.member_id = $2 AND NOT ({LIVE})))"
    );
    sqlx::query(sqlx::AssertSqlSafe(dead))
        .bind(group)
        .bind(member)
        .execute(&mut *tx)
        .await?;
    check_place(&mut tx, group).await?;
    let invited = sqlx::query(
        "INSERT INTO invitations (group_id, invited_by, member_id, note, expires)
         VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))
         ON CONFLICT (group_id, member_id) DO NOTHING",
    )
    .bind(group)
    .bind(me.id)
    .bind(member)
    .bind(&note)
    .bind(INVITATION_DAYS)
    .execute(&mut *tx)
    .await?;
    if invited.rows_affected() == 0 {
        return Err(ApiError::conflict("already_invited"));
    }
    limits::count(&mut tx, me.id, Act::Invitation).await?;
    let title: String = sqlx::query_scalar("SELECT name FROM groups WHERE id = $1")
        .bind(group)
        .fetch_one(&mut *tx)
        .await?;
    let fields = json!({ "group": title, "name": me.name });
    mails::queue(&mut tx, member, "invitation", group, fields).await?;
    tx.commit().await?;
    Ok(())
}

/// What a live link is for, or `404` without one: the group, none for an operator's, who made it,
/// and their note.
pub async fn live_link(conn: &mut PgConnection, token: &str) -> Result<Value> {
    let sql = format!(
        "SELECT jsonb_build_object('group', g.name, 'description', g.description,
             'language', g.language, 'from', m.name, 'note', i.note, 'expires', i.expires)
         FROM invitations i LEFT JOIN groups g ON g.id = i.group_id
             LEFT JOIN members m ON m.id = i.invited_by
         WHERE i.token_hash = $1 AND {LIVE}"
    );
    let link: Option<Value> = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(common::auth::token_hash(token))
        .fetch_optional(&mut *conn)
        .await?;
    link.ok_or(DEAD_LINK)
}

/// Use up a live link, locking its group, which it gives.
pub async fn take_link(conn: &mut PgConnection, token: &str) -> Result<Option<i64>> {
    let hash = common::auth::token_hash(token);
    let group: Option<Option<i64>> =
        sqlx::query_scalar("SELECT group_id FROM invitations WHERE token_hash = $1")
            .bind(&hash)
            .fetch_optional(&mut *conn)
            .await?;
    let group = group.ok_or(DEAD_LINK)?;
    if let Some(group) = group {
        groups::lock_group(conn, group)
            .await
            .map_err(|_| DEAD_LINK)?;
    }
    let sql = format!("DELETE FROM invitations i WHERE i.token_hash = $1 AND {LIVE}");
    let used = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(&hash)
        .execute(&mut *conn)
        .await?;
    match used.rows_affected() {
        1 => Ok(group),
        _ => Err(DEAD_LINK),
    }
}

/// Join the group of a link, as a member who is signed in, returning the group.
pub async fn accept_link(db: &DbPool, me: &Me, token: &str) -> Result<i64> {
    let mut tx = db.begin().await?;
    let group = take_link(&mut tx, token).await?;
    // theirs is for somebody without an account, and isn't used up
    let group = group.ok_or(ApiError::conflict("has_account"))?;
    groups::join(&mut tx, group, me.id).await?;
    tx.commit().await?;
    Ok(group)
}

/// Answer an invitation by username, returning its group.
pub async fn answer(db: &DbPool, me: &Me, id: i64, accept: bool) -> Result<i64> {
    let mut tx = db.begin().await?;
    let group: Option<i64> =
        sqlx::query_scalar("SELECT group_id FROM invitations WHERE id = $1 AND member_id = $2")
            .bind(id)
            .bind(me.id)
            .fetch_optional(&mut *tx)
            .await?;
    let group = group.ok_or(DEAD_LINK)?;
    groups::lock_group(&mut tx, group)
        .await
        .map_err(|_| DEAD_LINK)?;
    let sql = format!("DELETE FROM invitations i WHERE i.id = $1 AND i.member_id = $2 AND {LIVE}");
    let used = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(id)
        .bind(me.id)
        .execute(&mut *tx)
        .await?;
    if used.rows_affected() == 0 {
        return Err(DEAD_LINK);
    }
    if accept {
        groups::join(&mut tx, group, me.id).await?;
    }
    tx.commit().await?;
    Ok(group)
}

/// Take back an invitation that wasn't used.
pub async fn revoke(db: &DbPool, me: &Me, group: i64, id: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    groups::lock_as(&mut tx, group, me, Role::Manager).await?;
    let revoked = sqlx::query("DELETE FROM invitations WHERE id = $1 AND group_id = $2")
        .bind(id)
        .bind(group)
        .execute(&mut *tx)
        .await?;
    if revoked.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    tx.commit().await?;
    Ok(())
}

/// Take back those that `member` made for the group and that weren't used: they don't manage it
/// anymore (PLUME-16).
pub async fn retract(conn: &mut PgConnection, group: i64, member: i64) -> Result<()> {
    sqlx::query("DELETE FROM invitations WHERE group_id = $1 AND invited_by = $2")
        .bind(group)
        .bind(member)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// The invitations by username that `me` has.
pub async fn of(db: &DbPool, me: &Me) -> Result<Value> {
    let sql = format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'group', g.name,
             'description', g.description, 'from', m.name, 'from_id', m.id, 'note', i.note,
             'expires', i.expires
         ) ORDER BY i.id), '[]')
         FROM invitations i JOIN groups g ON g.id = i.group_id
             LEFT JOIN members m ON m.id = i.invited_by
         WHERE i.member_id = $1 AND {LIVE}"
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(me.id)
        .fetch_one(db)
        .await?)
}

/// The unused invitations of a group: by whom, and to whom if it was by username.
pub async fn pending(conn: &mut PgConnection, group: i64) -> Result<Value> {
    Ok(sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'username', m.username,
             'from', b.name, 'note', i.note, 'created', i.created, 'expires', i.expires
         ) ORDER BY i.id), '[]')
         FROM invitations i LEFT JOIN members m ON m.id = i.member_id
             LEFT JOIN members b ON b.id = i.invited_by
         WHERE i.group_id = $1 AND i.expires > now()",
    )
    .bind(group)
    .fetch_one(&mut *conn)
    .await?)
}

/// Delete the ones that ended, with the hourly cleanup.
pub async fn sweep(db: &DbPool) -> Result<u64> {
    let ended = sqlx::query("DELETE FROM invitations WHERE expires <= now()")
        .execute(db)
        .await?;
    Ok(ended.rows_affected())
}
