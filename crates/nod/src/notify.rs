//! What members are told about (NOD-27). A row is written in the same
//! transaction as the change it describes; a push only says to come and get
//! them (NOD-28).

use crate::error::Result;
use common::db::DbPool;
use serde_json::Value;
use sqlx::PgConnection;

/// Most notifications one fetch returns.
pub const FETCH_LIMIT: i64 = 20;
/// Notifications are kept this long, then swept.
const KEPT_DAYS: i32 = 30;

/// One notification for a member.
pub struct Note<'a> {
    pub member: i64,
    pub kind: &'a str,
    pub request: Option<i64>,
    pub title: String,
    pub body: String,
}

impl Note<'_> {
    /// Where a tap takes the member: the request, or the rules page.
    fn url(&self) -> String {
        match self.request {
            Some(id) => format!("/nod/r/{id}"),
            None => "/nod/settings".to_string(),
        }
    }
}

pub async fn add(conn: &mut PgConnection, note: Note<'_>) -> Result<()> {
    sqlx::query(
        "INSERT INTO notifications (member_id, kind, request_id, title, body, url)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(note.member)
    .bind(note.kind)
    .bind(note.request)
    .bind(&note.title)
    .bind(&note.body)
    .bind(note.url())
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// The member's unseen notifications, oldest first, marked seen as they are
/// handed over (NOD-28).
pub async fn take_unseen(db: &DbPool, member: i64) -> Result<Value> {
    let v: Value = sqlx::query_scalar(
        "WITH taken AS (
             UPDATE notifications SET seen = true
             WHERE id IN (SELECT id FROM notifications
                          WHERE member_id = $1 AND NOT seen ORDER BY id LIMIT $2)
             RETURNING id, kind, request_id, title, body, url, created
         )
         SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', id, 'kind', kind, 'request_id', request_id, 'title', title,
             'body', body, 'url', url, 'created', created) ORDER BY id), '[]')
         FROM taken",
    )
    .bind(member)
    .bind(FETCH_LIMIT)
    .fetch_one(db)
    .await?;
    Ok(v)
}

/// Delete notifications older than [`KEPT_DAYS`], seen or not: a member with
/// no subscribed device never sees theirs.
pub async fn sweep(db: &DbPool) -> Result<u64> {
    Ok(sqlx::query(
        "DELETE FROM notifications
         WHERE created < now() - make_interval(days => $1)",
    )
    .bind(KEPT_DAYS)
    .execute(db)
    .await?
    .rows_affected())
}
