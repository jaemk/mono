//! The sweep (NOD-37): cooling off ends, parked requests come back,
//! approvals expire, and the reminders go out. Every change is one
//! conditional update, so it happens once even if two machines sweep.

use crate::error::Result;
use crate::money::dollars;
use crate::notify::{self, Note};
use crate::requests::{self, day_text};
use crate::summary::WORTH_DAYS;
use common::db::DbPool;
use serde_json::json;
use sqlx::Row;

/// Hours before an approval ends that the requester is reminded (NOD-19).
pub const ENDING_NOTICE_HOURS: i32 = 48;

/// What one sweep changed.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Swept {
    pub ready: u64,
    pub back: u64,
    pub expired: u64,
    pub ending: u64,
    pub worth: u64,
}

impl Swept {
    pub fn total(&self) -> u64 {
        self.ready + self.back + self.expired + self.ending + self.worth
    }
}

/// The partner of the requester in a returned row, with both names.
const PEOPLE: &str = "(SELECT name FROM members WHERE id = r.requester_id) AS requester,
     (SELECT p.name FROM members p WHERE p.household_id = r.household_id
          AND p.id <> r.requester_id) AS partner,
     (SELECT p.id FROM members p WHERE p.household_id = r.household_id
          AND p.id <> r.requester_id) AS partner_id";

pub async fn run(db: &DbPool) -> Result<Swept> {
    let mut swept = Swept::default();
    let mut tx = db.begin().await?;

    // cooling off ended: the partner can decide now, and the requester is
    // asked whether they still want it (NOD-47)
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE requests r SET state = 'waiting'
         WHERE r.state = 'cooling' AND r.decide_after <= now()
         RETURNING r.id, r.title, r.price_cents, r.requester_id, {PEOPLE}"
    )))
    .fetch_all(&mut *tx)
    .await?;
    for row in &rows {
        let id: i64 = row.get("id");
        let title: String = row.get("title");
        let price = dollars(row.get("price_cents"));
        requests::event(&mut tx, id, None, "ready", json!({})).await?;
        if let Some(partner) = row.get::<Option<i64>, _>("partner_id") {
            requests::notify_waiting(
                &mut tx,
                partner,
                &row.get::<String, _>("requester"),
                id,
                &title,
                format!("{price}, done sleeping on it."),
            )
            .await?;
            notify::add(
                &mut tx,
                Note {
                    member: row.get("requester_id"),
                    kind: "ready",
                    request: Some(id),
                    title: format!("Still want {title}?"),
                    body: format!(
                        "{price}. You slept on it, and {} can decide now.",
                        row.get::<String, _>("partner")
                    ),
                },
            )
            .await?;
        }
    }
    swept.ready = rows.len() as u64;

    // parked requests come back to both members, the requester to say
    // whether they still want it (NOD-47)
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE requests r SET state = 'waiting', parked_until = NULL
         WHERE r.state = 'parked' AND r.parked_until <= now()
         RETURNING r.id, r.title, r.price_cents, r.requester_id, {PEOPLE}"
    )))
    .fetch_all(&mut *tx)
    .await?;
    for row in &rows {
        let id: i64 = row.get("id");
        let title: String = row.get("title");
        let price = dollars(row.get("price_cents"));
        requests::event(&mut tx, id, None, "back", json!({})).await?;
        if let Some(partner) = row.get::<Option<i64>, _>("partner_id") {
            let name: String = row.get("partner");
            for (member, title, body) in [
                (
                    row.get::<i64, _>("requester_id"),
                    format!("Still want {title}?"),
                    format!("{price}. It's back from later, and {name} can decide now."),
                ),
                (partner, format!("Back from later: {title}"), price),
            ] {
                notify::add(
                    &mut tx,
                    Note {
                        member,
                        kind: "back",
                        request: Some(id),
                        title,
                        body,
                    },
                )
                .await?;
            }
        }
    }
    swept.back = rows.len() as u64;

    // approvals not bought in time
    let rows = sqlx::query(
        "UPDATE requests SET state = 'expired', ended_at = now()
         WHERE state = 'approved' AND approval_ends <= now() RETURNING id",
    )
    .fetch_all(&mut *tx)
    .await?;
    for row in &rows {
        requests::event(&mut tx, row.get("id"), None, "expired", json!({})).await?;
    }
    swept.expired = rows.len() as u64;

    // approvals ending soon
    let rows = sqlx::query(
        "UPDATE requests SET ending_notified = true
         WHERE state = 'approved' AND NOT ending_notified
             AND approval_ends <= now() + make_interval(hours => $1)
         RETURNING id, title, requester_id, approval_ends,
             (SELECT tz FROM households h WHERE h.id = household_id) AS tz",
    )
    .bind(ENDING_NOTICE_HOURS)
    .fetch_all(&mut *tx)
    .await?;
    for row in &rows {
        let ends: jiff::Timestamp = row
            .get::<jiff_sqlx::Timestamp, _>("approval_ends")
            .to_jiff();
        let tz =
            jiff::tz::TimeZone::get(&row.get::<String, _>("tz")).unwrap_or(jiff::tz::TimeZone::UTC);
        notify::add(
            &mut tx,
            Note {
                member: row.get("requester_id"),
                kind: "ending",
                request: Some(row.get("id")),
                title: format!(
                    "Your approval for {} ends soon",
                    row.get::<String, _>("title")
                ),
                body: format!("Buy it by {}.", day_text(ends, &tz)),
            },
        )
        .await?;
    }
    swept.ending = rows.len() as u64;

    // "worth it?" once a purchase is a month old
    let rows = sqlx::query(
        "UPDATE requests SET worth_notified = true
         WHERE state = 'bought' AND NOT worth_notified
             AND bought_at <= now() - make_interval(days => $1)
         RETURNING id, title, requester_id",
    )
    .bind(WORTH_DAYS)
    .fetch_all(&mut *tx)
    .await?;
    for row in &rows {
        notify::add(
            &mut tx,
            Note {
                member: row.get("requester_id"),
                kind: "worth",
                request: Some(row.get("id")),
                title: format!("Worth it? {}", row.get::<String, _>("title")),
                body: "Rate it from 1 to 5.".to_string(),
            },
        )
        .await?;
    }
    swept.worth = rows.len() as u64;

    tx.commit().await?;
    Ok(swept)
}

/// The hourly cleanup: expired sessions and links, quiet lock counts, and
/// old notifications.
pub async fn cleanup(db: &DbPool) -> Result<u64> {
    Ok(crate::accounts::sweep(db).await? + notify::sweep(db).await?)
}
