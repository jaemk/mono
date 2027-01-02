//! Blocks and reports (PLUME-31, PLUME-33).

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::profiles::{self, lines};
use crate::{invitations, rounds};
use common::db::DbPool;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::PgConnection;

pub const MAX_NOTE_CHARS: usize = 1_000;
pub const MAX_REPORTS_A_DAY: i64 = 20;
/// How long a report is kept after an operator closed it.
const CLOSED_KEPT_DAYS: i32 = 90;
pub const REASONS: [&str; 5] = ["harassment", "sexual", "spam", "under_18", "other"];

/// Refuse, as if there were nobody, unless `me` sees `member` or was invited by them.
async fn check_known(conn: &mut PgConnection, me: i64, member: i64) -> Result<()> {
    let sql = format!(
        "SELECT EXISTS (SELECT 1 FROM invitations i
             WHERE i.member_id = $1 AND i.invited_by = $2 AND {})",
        invitations::LIVE
    );
    let invited: bool = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(me)
        .bind(member)
        .fetch_one(&mut *conn)
        .await?;
    match invited {
        true => Ok(()),
        false => profiles::check_visible(conn, me, member).await,
    }
}

/// Block someone that `me` shares a group or a thread with or was invited by. Their open threads
/// close, a letter of theirs that is on its way to `me` doesn't arrive, and invitations between the
/// two end.
pub async fn block(db: &DbPool, me: &Me, member: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    check_known(&mut tx, me.id, member).await?;
    // no round of theirs starts meanwhile, which would assign them without knowing of this
    sqlx::query(
        "SELECT 1 FROM groups WHERE deleted IS NULL AND id IN (
             SELECT x.group_id FROM memberships x JOIN memberships y USING (group_id)
             WHERE x.member_id = $1 AND y.member_id = $2)
         ORDER BY id FOR UPDATE",
    )
    .bind(me.id)
    .bind(member)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO blocks (member_id, blocked_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    )
    .bind(me.id)
    .bind(member)
    .execute(&mut *tx)
    .await?;
    let threads: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM threads WHERE a_id = least($1, $2) AND b_id = greatest($1, $2)
         ORDER BY id FOR UPDATE",
    )
    .bind(me.id)
    .bind(member)
    .fetch_all(&mut *tx)
    .await?;
    rounds::close(&mut tx, &threads).await?;
    sqlx::query(
        "UPDATE letters SET withheld = true
         WHERE thread_id = ANY($1) AND author_id = $2 AND deliver_at > now()",
    )
    .bind(&threads)
    .bind(member)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "DELETE FROM invitations WHERE (member_id = $1 AND invited_by = $2)
             OR (member_id = $2 AND invited_by = $1)",
    )
    .bind(me.id)
    .bind(member)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Undo a block. What it closed stays closed until a round assigns the two again.
pub async fn unblock(db: &DbPool, me: &Me, member: i64) -> Result<()> {
    sqlx::query("DELETE FROM blocks WHERE member_id = $1 AND blocked_id = $2")
        .bind(me.id)
        .bind(member)
        .execute(db)
        .await?;
    Ok(())
}

/// Whom `me` blocked.
pub async fn blocked_by(db: &DbPool, me: &Me) -> Result<Value> {
    Ok(sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name)
             ORDER BY lower(m.name), m.id), '[]')
         FROM blocks b JOIN members m ON m.id = b.blocked_id WHERE b.member_id = $1",
    )
    .bind(me.id)
    .fetch_one(db)
    .await?)
}

/// What someone reports: a letter or an invitation they got, or someone they see, with or without
/// their profile.
#[derive(Deserialize)]
pub struct Report {
    pub kind: String,
    /// The letter's id, the invitation's, or the member's.
    pub id: i64,
    pub reason: String,
    #[serde(default)]
    pub note: String,
}

/// File a report, which keeps what it is about as it is now. One that someone is under 18 suspends
/// them (PLUME-3).
pub async fn report(db: &DbPool, me: &Me, report: Report) -> Result<()> {
    if !REASONS.contains(&&*report.reason) {
        return Err(ApiError::invalid("report_reason"));
    }
    let note = lines(&report.note, MAX_NOTE_CHARS, "note_long")?;
    let mut tx = db.begin().await?;
    let (member, group, item) = match &*report.kind {
        "letter" => reported_letter(&mut tx, me, report.id).await?,
        "invitation" => reported_invitation(&mut tx, me, report.id).await?,
        "profile" | "member" => {
            profiles::check_visible(&mut tx, me.id, report.id).await?;
            let mut item = profiles::of(&mut tx, report.id).await?;
            if report.kind == "member" {
                item = json!({ "id": item["id"], "name": item["name"] });
            }
            (
                report.id,
                shared_group(&mut tx, me.id, report.id).await?,
                item,
            )
        }
        _ => return Err(ApiError::invalid("report_reason")),
    };
    sqlx::query("SELECT 1 FROM members WHERE id = $1 FOR NO KEY UPDATE")
        .bind(me.id)
        .execute(&mut *tx)
        .await?;
    let today: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM reports
         WHERE reporter_id = $1 AND created > now() - make_interval(days => 1)",
    )
    .bind(me.id)
    .fetch_one(&mut *tx)
    .await?;
    if today >= MAX_REPORTS_A_DAY {
        return Err(ApiError::slow_down("too_many_reports"));
    }
    sqlx::query(
        "INSERT INTO reports (reporter_id, member_id, group_id, kind, reason, note, item)
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(me.id)
    .bind(member)
    .bind(group)
    .bind(&report.kind)
    .bind(&report.reason)
    .bind(&note)
    .bind(&item)
    .execute(&mut *tx)
    .await?;
    if report.reason == "under_18" {
        suspend(&mut tx, member).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// A letter that `me` got: who wrote it, its group, and what the report keeps.
async fn reported_letter(
    conn: &mut PgConnection,
    me: &Me,
    id: i64,
) -> Result<(i64, Option<i64>, Value)> {
    let letter: Option<(i64, i64, Value)> = sqlx::query_as(
        "SELECT l.author_id, t.group_id, jsonb_build_object('id', l.id, 'from', m.name,
             'sent', l.sent, 'body', l.body)
         FROM letters l JOIN threads t ON t.id = l.thread_id JOIN members m ON m.id = l.author_id
         WHERE l.id = $1 AND $2 IN (t.a_id, t.b_id) AND l.author_id <> $2
             AND l.deliver_at <= now() AND NOT l.withheld",
    )
    .bind(id)
    .bind(me.id)
    .fetch_optional(&mut *conn)
    .await?;
    let (author, group, item) = letter.ok_or(ApiError::not_found())?;
    Ok((author, Some(group), item))
}

/// An invitation by username that `me` has: who made it, its group, and what the report keeps.
async fn reported_invitation(
    conn: &mut PgConnection,
    me: &Me,
    id: i64,
) -> Result<(i64, Option<i64>, Value)> {
    let sql = format!(
        "SELECT m.id, g.id, jsonb_build_object('id', i.id, 'from', m.name, 'sent', i.created,
             'group', g.name, 'description', g.description, 'note', i.note)
         FROM invitations i JOIN groups g ON g.id = i.group_id JOIN members m ON m.id = i.invited_by
         WHERE i.id = $1 AND i.member_id = $2 AND {}",
        invitations::LIVE
    );
    let invitation: Option<(i64, i64, Value)> = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(id)
        .bind(me.id)
        .fetch_optional(&mut *conn)
        .await?;
    let (from, group, item) = invitation.ok_or(ApiError::not_found())?;
    Ok((from, Some(group), item))
}

/// The group that two share, the one they were in first, or else one where they have a thread.
async fn shared_group(conn: &mut PgConnection, a: i64, b: i64) -> Result<Option<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT coalesce(
             (SELECT min(x.group_id) FROM memberships x JOIN memberships y USING (group_id)
                 WHERE x.member_id = $1 AND y.member_id = $2),
             (SELECT min(group_id) FROM threads
                 WHERE a_id = least($1, $2) AND b_id = greatest($1, $2)))",
    )
    .bind(a)
    .bind(b)
    .fetch_one(&mut *conn)
    .await?)
}

/// Keep `member` from signing in, and end their sessions. They sit out every round meanwhile, and
/// their invitations don't work (PLUME-34). False if there is nobody.
pub async fn suspend(conn: &mut PgConnection, member: i64) -> Result<bool> {
    let there =
        sqlx::query("UPDATE members SET suspended = coalesce(suspended, now()) WHERE id = $1")
            .bind(member)
            .execute(&mut *conn)
            .await?;
    sqlx::query("DELETE FROM sessions WHERE member_id = $1")
        .bind(member)
        .execute(&mut *conn)
        .await?;
    Ok(there.rows_affected() == 1)
}

/// Delete reports that were closed long ago, with the hourly cleanup.
pub async fn sweep(db: &DbPool) -> Result<u64> {
    let old = sqlx::query("DELETE FROM reports WHERE closed < now() - make_interval(days => $1)")
        .bind(CLOSED_KEPT_DAYS)
        .execute(db)
        .await?;
    Ok(old.rows_affected())
}
