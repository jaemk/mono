//! How often a purchase is used a few months on, against how often whoever
//! asked for it said they would use it (NOD-97).

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::notify::{self, Note};
use crate::requests::{self, one_of, Req};
use crate::sweep::BATCH;
use common::db::DbPool;
use jiff::Timestamp;
use jiff_sqlx::ToSqlx;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{postgres::PgRow, PgConnection, Row};

/// Days after buying that it is asked.
pub const ASK_DAYS: i32 = 90;
/// What can be answered: what could be said when asking
/// ([`requests::USES`]), or that it isn't used.
pub const USED: [&str; 5] = ["daily", "weekly", "monthly", "rarely", "never"];

/// The SQL for whether request `$r` is used less often than expected.
macro_rules! used_less {
    ($r:literal) => {
        concat!(
            "(array_position(ARRAY['daily', 'weekly', 'monthly', 'rarely', 'never'], ",
            $r,
            ".used) > array_position(ARRAY['daily', 'weekly', 'monthly', 'rarely', 'never'], ",
            $r,
            ".use_freq))"
        )
    };
}
pub(crate) use used_less;

/// The SQL for about what each use of request `r` has cost: what was paid,
/// over the uses that the answer comes to until the day it was given, at least
/// one. Null for what is never used.
macro_rules! use_cents {
    () => {
        "CASE WHEN r.state = 'bought' AND r.used <> 'never' THEN round(r.actual_cents
            / greatest(1, floor(extract(epoch FROM r.used_at - r.bought_at) / 86400
                / CASE r.used WHEN 'daily' THEN 1 WHEN 'weekly' THEN 7 WHEN 'monthly' THEN 30
                    ELSE 90 END)))::bigint END"
    };
}
pub(crate) use use_cents;

/// The SQL for the purchases `r` that are asked about, once they are old
/// enough: not a subscription, nor what nobody said how often they'd use.
pub const ASKED_OF: &str = "r.state = 'bought' AND r.every IS NULL AND r.use_freq <> ''";

/// An answer, not wanting to give one, or taking either back so it's asked
/// again.
#[derive(Debug, Deserialize)]
pub struct Used {
    #[serde(default)]
    pub used: Option<String>,
    #[serde(default)]
    pub dismiss: bool,
    #[serde(default)]
    pub undo: bool,
}

fn askable(r: &Req, me: &Me) -> Result<()> {
    requests::own_only(r, me)?;
    if !r.is(&["bought"]) {
        return Err(requests::not_now(r));
    }
    if r.hidden_until.is_some() {
        return Err(ApiError::conflict("it's a gift, so it isn't yours to use"));
    }
    if r.every.is_some() {
        return Err(ApiError::invalid(
            "how often a subscription is used isn't kept",
        ));
    }
    if r.use_freq.is_empty() {
        return Err(ApiError::conflict(
            "it wasn't said how often this would be used, so there's nothing to compare with",
        ));
    }
    Ok(())
}

pub async fn say(db: &DbPool, me: &Me, id: i64, u: &Used) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = requests::lock(&mut tx, me, id).await?;
    askable(&r, me)?;
    if u.undo {
        sqlx::query(
            "UPDATE requests SET used = NULL, used_at = NULL, used_dismissed = false WHERE id = $1",
        )
        .bind(id)
        .execute(&mut *tx)
        .await?;
        if r.used.is_some() {
            requests::event(&mut tx, id, Some(me), "unsaid", json!({})).await?;
        }
    } else if u.dismiss {
        if r.used.is_some() {
            return Err(ApiError::conflict("this was already answered"));
        }
        sqlx::query("UPDATE requests SET used_dismissed = true WHERE id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    } else {
        let used = one_of(u.used.as_deref().unwrap_or_default(), &USED, "used")?;
        sqlx::query(
            "UPDATE requests SET used = $2, used_at = now(), used_dismissed = false WHERE id = $1",
        )
        .bind(id)
        .bind(&used)
        .execute(&mut *tx)
        .await?;
        let data = json!({ "used": used, "expected": r.use_freq });
        requests::event(&mut tx, id, Some(me), "used", data).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Ask about a batch of the purchases that are old enough by now, each once.
pub async fn sweep(conn: &mut PgConnection, now: Timestamp) -> Result<Vec<PgRow>> {
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE requests SET used_notified = true
         WHERE id IN (SELECT r.id FROM requests r WHERE {ASKED_OF} AND NOT r.used_notified
                          AND r.bought_at <= now() - make_interval(days => $1)
                      ORDER BY r.bought_at LIMIT $2 FOR UPDATE)
         RETURNING id, title, requester_id, use_freq, used IS NULL AND NOT used_dismissed AS ask"
    )))
    .bind(ASK_DAYS)
    .bind(BATCH)
    .fetch_all(&mut *conn)
    .await?;
    for row in rows.iter().filter(|r| r.get("ask")) {
        notify::add_from(
            conn,
            Note {
                member: row.get("requester_id"),
                kind: "use",
                request: Some(row.get("id")),
                title: format!("How often do you use {}?", row.get::<String, _>("title")),
                body: format!(
                    "You said {} when you asked.",
                    row.get::<String, _>("use_freq")
                ),
            },
            now,
            now,
        )
        .await?;
    }
    Ok(rows)
}

/// How many of what `member` bought in each category they said the use of, and
/// how many of those they use less often than they expected: `{ n, less }` by
/// category.
pub async fn by_category(conn: &mut PgConnection, member: i64) -> Result<Value> {
    Ok(sqlx::query_scalar(concat!(
        "SELECT coalesce(jsonb_object_agg(c.category, jsonb_build_object('n', c.n, 'less', c.less)), '{}')
         FROM (SELECT r.category, count(*) AS n, count(*) FILTER (WHERE ",
        used_less!("r"),
        ") AS less
               FROM requests r WHERE r.requester_id = $1 AND r.state = 'bought' AND r.used IS NOT NULL
               GROUP BY r.category) c",
    ))
    .bind(member)
    .fetch_one(&mut *conn)
    .await?)
}

/// The same of all that `member` bought from `start` to `end`, or null with
/// none.
pub async fn of_all(
    conn: &mut PgConnection,
    member: i64,
    start: Timestamp,
    end: Timestamp,
) -> Result<Value> {
    let v: Option<Value> = sqlx::query_scalar(concat!(
        "SELECT CASE WHEN count(*) > 0 THEN jsonb_build_object('n', count(*), 'less',
             count(*) FILTER (WHERE ",
        used_less!("r"),
        ")) END
         FROM requests r WHERE r.requester_id = $1 AND r.state = 'bought' AND r.used IS NOT NULL
             AND r.bought_at >= $2 AND r.bought_at < $3",
    ))
    .bind(member)
    .bind(start.to_sqlx())
    .bind(end.to_sqlx())
    .fetch_one(&mut *conn)
    .await?;
    Ok(v.unwrap_or(Value::Null))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_can_be_answered_is_what_could_be_said_and_never() {
        assert_eq!(USED[..4], requests::USES);
        assert_eq!(USED[4], "never");
        // the SQL counts on that order
        let list = USED.map(|u| format!("'{u}'")).join(", ");
        assert_eq!(used_less!("r").matches(&list).count(), 2);
    }
}
