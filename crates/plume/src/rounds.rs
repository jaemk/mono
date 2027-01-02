//! Rounds, which assign pen pals (PLUME-18 to PLUME-23, PLUME-25).

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::groups::{self, Role};
use crate::limits::{self, Act};
use crate::mails;
use crate::pairing::{self, pair_of, History};
use crate::schedule::Schedule;
use common::db::DbPool;
use jiff::tz::TimeZone;
use jiff::Timestamp;
use serde_json::{json, Value};
use sqlx::{PgConnection, Row};
use std::collections::HashMap;

/// Close threads: nothing new is written in them, and what was begun is gone (PLUME-25).
pub async fn close(conn: &mut PgConnection, threads: &[i64]) -> Result<()> {
    for sql in [
        "UPDATE threads SET open = false WHERE id = ANY($1)",
        "DELETE FROM drafts WHERE thread_id = ANY($1)",
    ] {
        sqlx::query(sql).bind(threads).execute(&mut *conn).await?;
    }
    Ok(())
}

/// Close the open threads of a group but `except`.
async fn close_others(conn: &mut PgConnection, group: i64, except: &[i64]) -> Result<()> {
    let threads: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM threads WHERE group_id = $1 AND open AND NOT id = ANY($2)",
    )
    .bind(group)
    .bind(except)
    .fetch_all(&mut *conn)
    .await?;
    close(conn, &threads).await
}

/// End the round that runs in the group, which is locked, if one does.
pub async fn end_running(conn: &mut PgConnection, group: i64) -> Result<()> {
    sqlx::query("UPDATE rounds SET ended = now() WHERE group_id = $1 AND ended IS NULL")
        .bind(group)
        .execute(&mut *conn)
        .await?;
    close_others(conn, group, &[]).await
}

/// Who was assigned to whom before among the members of a group, and who blocked whom.
async fn history(conn: &mut PgConnection, group: i64, members: &[i64]) -> Result<History> {
    let met: Vec<(i64, i64, i32)> = sqlx::query_as(
        "SELECT a_id, b_id, last_round FROM threads
         WHERE group_id = $1 AND a_id = ANY($2) AND b_id = ANY($2)",
    )
    .bind(group)
    .bind(members)
    .fetch_all(&mut *conn)
    .await?;
    let blocked: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT member_id, blocked_id FROM blocks
         WHERE member_id = ANY($1) AND blocked_id = ANY($1)",
    )
    .bind(members)
    .fetch_all(&mut *conn)
    .await?;
    let doubled: Vec<(i64, i32)> = sqlx::query_as(
        "SELECT member_id, max(number) FROM (
             SELECT a.member_id, r.number
             FROM assignments a JOIN rounds r ON r.id = a.round_id
             WHERE r.group_id = $1 AND a.member_id = ANY($2)
             GROUP BY a.member_id, r.number HAVING count(*) > 1) d
         GROUP BY member_id",
    )
    .bind(group)
    .bind(members)
    .fetch_all(&mut *conn)
    .await?;
    Ok(History {
        last: met
            .into_iter()
            .map(|(a, b, n)| (pair_of(a, b), n))
            .collect(),
        blocked: blocked.into_iter().map(|(a, b)| pair_of(a, b)).collect(),
        doubled: doubled.into_iter().collect(),
    })
}

/// Start the next round of the group, which is locked, ending the one that runs. Without two who can
/// write to each other it does nothing and is false (PLUME-19).
async fn start(conn: &mut PgConnection, group: i64) -> Result<bool> {
    let taking_part: Vec<(i64, String)> = sqlx::query_as(
        "SELECT m.id, m.name FROM memberships s JOIN members m ON m.id = s.member_id
         WHERE s.group_id = $1 AND s.sitting_out = 'no' AND m.suspended IS NULL
         ORDER BY s.id",
    )
    .bind(group)
    .fetch_all(&mut *conn)
    .await?;
    let members: Vec<i64> = taking_part.iter().map(|(id, _)| *id).collect();
    let number: i32 =
        sqlx::query_scalar("SELECT coalesce(max(number), 0) + 1 FROM rounds WHERE group_id = $1")
            .bind(group)
            .fetch_one(&mut *conn)
            .await?;
    let before = history(conn, group, &members).await?;
    let pairs = pairing::pair(&members, number, &before);
    if pairs.is_empty() {
        return Ok(false);
    }
    sqlx::query("UPDATE rounds SET ended = now() WHERE group_id = $1 AND ended IS NULL")
        .bind(group)
        .execute(&mut *conn)
        .await?;
    let round: i64 =
        sqlx::query_scalar("INSERT INTO rounds (group_id, number) VALUES ($1, $2) RETURNING id")
            .bind(group)
            .bind(number)
            .fetch_one(&mut *conn)
            .await?;
    let mut threads = Vec::new();
    for (a, b) in &pairs {
        let thread: i64 = sqlx::query_scalar(
            "INSERT INTO threads (group_id, a_id, b_id, last_round) VALUES ($1, $2, $3, $4)
             ON CONFLICT (group_id, a_id, b_id) DO UPDATE SET open = true,
                 last_round = excluded.last_round
             RETURNING id",
        )
        .bind(group)
        .bind(a)
        .bind(b)
        .bind(number)
        .fetch_one(&mut *conn)
        .await?;
        sqlx::query(
            "INSERT INTO assignments (round_id, thread_id, member_id)
             VALUES ($1, $2, $3), ($1, $2, $4)",
        )
        .bind(round)
        .bind(thread)
        .bind(a)
        .bind(b)
        .execute(&mut *conn)
        .await?;
        threads.push(thread);
    }
    close_others(conn, group, &threads).await?;
    sqlx::query(
        "UPDATE memberships SET sitting_out = 'no' WHERE group_id = $1 AND sitting_out = 'next'",
    )
    .bind(group)
    .execute(&mut *conn)
    .await?;
    tell(conn, group, &taking_part, &pairs).await?;
    Ok(true)
}

/// Queue mail about the new round to those who want it, each with the names of their partners.
async fn tell(
    conn: &mut PgConnection,
    group: i64,
    members: &[(i64, String)],
    pairs: &[pairing::Pair],
) -> Result<()> {
    let names: HashMap<i64, &str> = members.iter().map(|(id, n)| (*id, n.as_str())).collect();
    let title: String = sqlx::query_scalar("SELECT name FROM groups WHERE id = $1")
        .bind(group)
        .fetch_one(&mut *conn)
        .await?;
    for (id, _) in members {
        let partners: Vec<&str> = pairs
            .iter()
            .filter_map(|&(a, b)| match *id {
                id if id == a => names.get(&b).copied(),
                id if id == b => names.get(&a).copied(),
                _ => None,
            })
            .collect();
        if !partners.is_empty() {
            let fields = json!({ "group": title, "names": partners.join(", ") });
            mails::queue(conn, *id, "round", group, fields).await?;
        }
    }
    Ok(())
}

async fn schedule(conn: &mut PgConnection, group: i64) -> Result<Schedule> {
    let (cadence, weekday, hour, tz): (String, i32, i32, String) =
        sqlx::query_as("SELECT cadence, weekday, hour, tz FROM groups WHERE id = $1")
            .bind(group)
            .fetch_one(&mut *conn)
            .await?;
    Ok(Schedule {
        cadence,
        weekday,
        hour,
        tz: TimeZone::get(&tz)?,
    })
}

async fn set_next(conn: &mut PgConnection, group: i64, next: Option<Timestamp>) -> Result<()> {
    sqlx::query("UPDATE groups SET next_round = $2 WHERE id = $1")
        .bind(group)
        .bind(next.map(jiff_sqlx::Timestamp::from))
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Start a round now, as the group's owner (PLUME-22).
pub async fn start_now(db: &DbPool, me: &Me, group: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    groups::lock_as(&mut tx, group, me, Role::Owner).await?;
    let paused: bool = sqlx::query_scalar("SELECT paused FROM groups WHERE id = $1")
        .bind(group)
        .fetch_one(&mut *tx)
        .await?;
    if paused {
        return Err(ApiError::conflict("paused"));
    }
    limits::count(&mut tx, me.id, Act::Round).await?;
    if !start(&mut tx, group).await? {
        return Err(ApiError::conflict("too_few_members"));
    }
    let next = schedule(&mut tx, group)
        .await?
        .after_round(Timestamp::now())?;
    set_next(&mut tx, group, next).await?;
    tx.commit().await?;
    Ok(())
}

/// End the round and start no more, or go on with them (PLUME-18).
pub async fn pause(db: &DbPool, me: &Me, group: i64, paused: bool) -> Result<()> {
    let mut tx = db.begin().await?;
    groups::lock_as(&mut tx, group, me, Role::Owner).await?;
    let changed = sqlx::query("UPDATE groups SET paused = $2 WHERE id = $1 AND paused <> $2")
        .bind(group)
        .bind(paused)
        .execute(&mut *tx)
        .await?;
    if changed.rows_affected() == 1 {
        if paused {
            end_running(&mut tx, group).await?;
            set_next(&mut tx, group, None).await?;
        } else {
            let next = schedule(&mut tx, group).await?.next(Timestamp::now())?;
            set_next(&mut tx, group, next).await?;
        }
    }
    tx.commit().await?;
    Ok(())
}

/// Start the scheduled rounds that are due, returning how many did. What goes wrong in one group is
/// logged, and the others go on.
pub async fn start_due(db: &DbPool) -> Result<u64> {
    let due: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM groups WHERE next_round <= now() AND deleted IS NULL ORDER BY next_round",
    )
    .fetch_all(db)
    .await?;
    let mut started = 0;
    for group in due {
        match start_scheduled(db, group).await {
            Ok(did) => started += u64::from(did),
            Err(e) => tracing::error!("plume round of group {group} not started: {e:?}"),
        }
    }
    Ok(started)
}

/// Start the round of a group that is due and set when the next one is. One with too few members is
/// left out, and the one that runs goes on until the next (PLUME-19).
async fn start_scheduled(db: &DbPool, group: i64) -> Result<bool> {
    let mut tx = db.begin().await?;
    // the owner may just have changed or started it
    let still: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM groups WHERE id = $1 AND next_round <= now() AND deleted IS NULL
         FOR UPDATE",
    )
    .bind(group)
    .fetch_optional(&mut *tx)
    .await?;
    if still.is_none() {
        return Ok(false);
    }
    let started = start(&mut tx, group).await?;
    let next = schedule(&mut tx, group)
        .await?
        .after_round(Timestamp::now())?;
    set_next(&mut tx, group, next).await?;
    tx.commit().await?;
    Ok(started)
}

/// Remind those who haven't written to a partner that the round ends within a day, once each
/// (PLUME-30).
pub async fn remind(db: &DbPool) -> Result<u64> {
    let mut tx = db.begin().await?;
    let rows = sqlx::query(
        "UPDATE assignments a SET reminded = now()
         FROM rounds r, groups g, threads t
         WHERE r.id = a.round_id AND r.ended IS NULL AND g.id = r.group_id AND t.id = a.thread_id
             AND a.reminded IS NULL AND t.open AND g.next_round > now()
             AND g.next_round <= now() + make_interval(days => 1)
             AND NOT EXISTS (SELECT 1 FROM letters l WHERE l.thread_id = a.thread_id
                 AND l.author_id = a.member_id AND l.sent >= r.started)
         RETURNING a.member_id, a.thread_id, g.name AS title,
             (SELECT p.name FROM members p
                 WHERE p.id IN (t.a_id, t.b_id) AND p.id <> a.member_id) AS partner",
    )
    .fetch_all(&mut *tx)
    .await?;
    let n = rows.len() as u64;
    for row in rows {
        let (title, partner): (String, Option<String>) = (row.get("title"), row.get("partner"));
        if let Some(partner) = partner {
            let fields = json!({ "group": title, "name": partner });
            let (member, thread) = (row.get("member_id"), row.get("thread_id"));
            mails::queue(&mut tx, member, "reminder", thread, fields).await?;
        }
    }
    tx.commit().await?;
    Ok(n)
}

/// The round that runs in the group and whom `me` writes to in it, which they have seen by this.
/// None without one.
pub async fn shown(conn: &mut PgConnection, me: &Me, group: i64) -> Result<Option<Value>> {
    let round: Option<(i64, Value)> = sqlx::query_as(
        "SELECT r.id, jsonb_build_object('number', r.number, 'started', r.started,
             'partners', coalesce((
                 SELECT jsonb_agg(jsonb_build_object('thread', t.id, 'id', p.id, 'name', p.name,
                     'open', t.open) ORDER BY p.name, p.id)
                 FROM assignments a JOIN threads t ON t.id = a.thread_id
                     LEFT JOIN members p ON p.id IN (t.a_id, t.b_id) AND p.id <> $2
                 WHERE a.round_id = r.id AND a.member_id = $2), '[]'))
         FROM rounds r WHERE r.group_id = $1 AND r.ended IS NULL",
    )
    .bind(group)
    .bind(me.id)
    .fetch_optional(&mut *conn)
    .await?;
    let Some((id, shown)) = round else {
        return Ok(None);
    };
    sqlx::query(
        "UPDATE assignments SET seen = now()
         WHERE round_id = $1 AND member_id = $2 AND seen IS NULL",
    )
    .bind(id)
    .bind(me.id)
    .execute(&mut *conn)
    .await?;
    Ok(Some(shown))
}
