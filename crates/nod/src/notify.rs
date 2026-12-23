//! What members are told about (NOD-27). A row is written in the same
//! transaction as the change it describes; a push only says to come and get
//! them (NOD-28).

use crate::error::Result;
use crate::money::dollars;
use common::db::DbPool;
use serde_json::{json, Value};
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
    /// Where a tap takes the member: the request, the stats for a recap, or
    /// the rules page.
    fn url(&self) -> String {
        match (self.request, self.kind) {
            (Some(id), _) => format!("/nod/r/{id}"),
            (None, "recap") => "/nod/stats".to_string(),
            (None, _) => "/nod/settings".to_string(),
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

/// A notification's json, over a row `n` of `notifications`. `price_cents`
/// is that of the request it asks the member to decide on, while it still
/// waits for them (NOD-43), and `let_go_cents` that of their own request
/// done cooling off or back from later, while they can still let it go
/// undecided (NOD-47).
pub const NOTE_JSON: &str = "jsonb_build_object(
    'id', n.id, 'kind', n.kind, 'request_id', n.request_id, 'title', n.title,
    'body', n.body, 'url', n.url, 'created', n.created,
    'price_cents', CASE WHEN n.kind IN ('waiting', 'nudge', 'back') THEN (
        SELECT r.price_cents FROM requests r
        WHERE r.id = n.request_id AND r.state = 'waiting' AND r.requester_id <> n.member_id) END,
    'let_go_cents', CASE WHEN n.kind IN ('ready', 'back') THEN (
        SELECT r.price_cents FROM requests r
        WHERE r.id = n.request_id AND r.state = 'waiting' AND r.requester_id = n.member_id) END)";

/// Turn each notification's `price_cents` into `decide`, and its
/// `let_go_cents` into `let_go`, what its buttons need: the price as it is
/// now, and as text, so a button approves the price it shows even if the
/// notification was written before an edit.
pub fn with_buttons(mut notes: Value) -> Value {
    for n in notes.as_array_mut().into_iter().flatten() {
        let Some(n) = n.as_object_mut() else { continue };
        for (cents, name) in [("price_cents", "decide"), ("let_go_cents", "let_go")] {
            if let Some(c) = n.remove(cents).and_then(|c| c.as_i64()) {
                n.insert(
                    name.to_string(),
                    json!({ "price_cents": c, "price": dollars(c) }),
                );
            }
        }
    }
    notes
}

/// The member's unseen notifications, oldest first, marked seen as they are
/// handed over (NOD-28).
pub async fn take_unseen(db: &DbPool, member: i64) -> Result<Value> {
    let v: Value = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "WITH taken AS (
             UPDATE notifications SET seen = true
             WHERE id IN (SELECT id FROM notifications
                          WHERE member_id = $1 AND NOT seen ORDER BY id LIMIT $2)
             RETURNING *
         )
         SELECT coalesce(jsonb_agg({NOTE_JSON} ORDER BY n.id), '[]') FROM taken n"
    )))
    .bind(member)
    .bind(FETCH_LIMIT)
    .fetch_one(db)
    .await?;
    Ok(with_buttons(v))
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
