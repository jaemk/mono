//! A member's copy of their data (PLUME-38).

use crate::accounts::Me;
use crate::error::Result;
use crate::profiles;
use common::db::DbPool;
use serde_json::{json, Value};

/// Copies a member may ask for at once, and how fast they get more after.
pub const BURST: f64 = 5.0;
pub const REFILL_SECS: f64 = 3_600.0;

pub async fn all(db: &DbPool, me: &Me) -> Result<Value> {
    let mut conn = db.acquire().await?;
    let account: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object('username', m.username, 'email', m.email, 'locale', m.locale,
             'created', m.created, 'confirmed_18_or_older', m.adult_since,
             'mail', jsonb_build_object('rounds', m.mail_rounds, 'letters', m.mail_letters,
                 'corrections', m.mail_corrections, 'invitations', m.mail_invitations),
             'blocked', (SELECT coalesce(jsonb_agg(o.name ORDER BY o.name), '[]') FROM blocks b
                 JOIN members o ON o.id = b.blocked_id WHERE b.member_id = m.id))
         FROM members m WHERE m.id = $1",
    )
    .bind(me.id)
    .fetch_one(&mut *conn)
    .await?;
    let groups: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('name', g.name, 'role', s.role,
             'joined', s.joined) ORDER BY s.joined), '[]')
         FROM memberships s JOIN groups g ON g.id = s.group_id WHERE s.member_id = $1",
    )
    .bind(me.id)
    .fetch_one(&mut *conn)
    .await?;
    let threads: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('group', g.name,
             'partner', (SELECT p.name FROM members p
                 WHERE p.id IN (t.a_id, t.b_id) AND p.id <> $1),
             'draft', (SELECT d.body FROM drafts d
                 WHERE d.thread_id = t.id AND d.member_id = $1),
             'letters', coalesce((
                 SELECT jsonb_agg(jsonb_build_object('from_me', l.author_id = $1,
                     'sent', l.sent, 'delivered', l.deliver_at, 'language', l.language,
                     'body', l.body, 'corrections', coalesce((
                         SELECT jsonb_agg(jsonb_build_object('from', c.span_from,
                             'to', c.span_to, 'replacement', c.replacement,
                             'comment', c.comment, 'sent', c.sent) ORDER BY c.span_from)
                         FROM corrections c WHERE c.letter_id = l.id), '[]')
                 ) ORDER BY l.deliver_at, l.id)
                 FROM letters l WHERE l.thread_id = t.id AND (l.author_id = $1
                     OR (l.deliver_at <= now() AND NOT l.withheld))), '[]')
         ) ORDER BY t.id), '[]')
         FROM threads t JOIN groups g ON g.id = t.group_id WHERE $1 IN (t.a_id, t.b_id)",
    )
    .bind(me.id)
    .fetch_one(&mut *conn)
    .await?;
    Ok(json!({
        "account": account,
        "profile": profiles::of(&mut conn, me.id).await?,
        "groups": groups,
        "threads": threads,
    }))
}
