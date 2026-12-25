//! The sweep (NOD-37): cooling off ends, parked requests come back,
//! approvals expire, subscriptions renew, and the reminders go out. Every
//! change is one conditional update, or of rows locked first, so it happens
//! once even if two machines sweep.

use crate::error::Result;
use crate::notify::{self, Note};
use crate::requests::{self, day_text};
use crate::returns;
use crate::subs::{self, cost, Every};
use crate::summary::{self, WORTH_DAYS};
use common::db::DbPool;
use jiff::{tz::TimeZone, Timestamp, ToSpan};
use jiff_sqlx::ToSqlx;
use serde_json::json;
use sqlx::{postgres::PgRow, Row};

/// Hours before an approval ends that the requester is reminded (NOD-19).
pub const ENDING_NOTICE_HOURS: i32 = 48;
/// The hour that last month's recap goes out from, on the 1st, and the last
/// day of the month it still does (NOD-50).
const RECAP_HOUR: i8 = 9;
const RECAP_DAYS: i8 = 7;

/// What one sweep changed.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Swept {
    pub ready: u64,
    pub back: u64,
    pub expired: u64,
    pub ending: u64,
    pub worth: u64,
    /// Subscription payments made, and "still using it?" asked (NOD-55,
    /// NOD-57).
    pub renewed: u64,
    pub still: u64,
    /// "Keeping it?" asked of what can still be returned (NOD-61).
    pub keeping: u64,
    /// Notifications held overnight that went out (NOD-51).
    pub released: u64,
}

impl Swept {
    pub fn total(&self) -> u64 {
        self.ready
            + self.back
            + self.expired
            + self.ending
            + self.worth
            + self.renewed
            + self.still
            + self.keeping
            + self.released
    }
}

/// The household's time zone of a returned row, and the partner of the
/// requester, with both names.
const PEOPLE: &str = "(SELECT tz FROM households h WHERE h.id = r.household_id) AS tz,
     (SELECT name FROM members WHERE id = r.requester_id) AS requester,
     (SELECT p.name FROM members p WHERE p.household_id = r.household_id
          AND p.id <> r.requester_id) AS partner,
     (SELECT p.id FROM members p WHERE p.household_id = r.household_id
          AND p.id <> r.requester_id) AS partner_id";

/// The time zone of a returned row's household.
fn zone(row: &PgRow) -> TimeZone {
    TimeZone::get(&row.get::<String, _>("tz")).unwrap_or(TimeZone::UTC)
}

/// What a returned row's request costs, for people.
fn price(row: &PgRow) -> String {
    let every = row.get::<Option<String>, _>("every");
    cost(row.get("price_cents"), every.as_deref().map(Every::stored))
}

/// Make every change that is due by the database's clock. `now` is the time
/// the quiet hours go by (NOD-51): nobody did any of this just now, so at
/// night it waits for morning to say so.
pub async fn run(db: &DbPool, now: Timestamp) -> Result<Swept> {
    let mut swept = Swept::default();
    let mut tx = db.begin().await?;

    swept.released = notify::release(&mut tx, now).await?;

    // cooling off ended: the partner can decide now, and the requester is
    // asked whether they still want it (NOD-47)
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE requests r SET state = 'waiting'
         WHERE r.state = 'cooling' AND r.decide_after <= now()
         RETURNING r.id, r.title, r.price_cents, r.every, r.requester_id, {PEOPLE}"
    )))
    .fetch_all(&mut *tx)
    .await?;
    for row in &rows {
        let id: i64 = row.get("id");
        let title: String = row.get("title");
        let price = price(row);
        requests::event(&mut tx, id, None, "ready", json!({})).await?;
        if let Some(partner) = row.get::<Option<i64>, _>("partner_id") {
            let hold = notify::quiet_until(now, &zone(row))?;
            let note = requests::waiting_note(
                partner,
                &row.get::<String, _>("requester"),
                id,
                &title,
                format!("{price}, done sleeping on it."),
            );
            notify::add_held(&mut tx, note, hold).await?;
            notify::add_held(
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
                hold,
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
         RETURNING r.id, r.title, r.price_cents, r.every, r.requester_id, {PEOPLE}"
    )))
    .fetch_all(&mut *tx)
    .await?;
    for row in &rows {
        let id: i64 = row.get("id");
        let title: String = row.get("title");
        let price = price(row);
        requests::event(&mut tx, id, None, "back", json!({})).await?;
        if let Some(partner) = row.get::<Option<i64>, _>("partner_id") {
            let name: String = row.get("partner");
            // one parked to a date comes back as that day starts
            let hold = notify::quiet_until(now, &zone(row))?;
            for (member, title, body) in [
                (
                    row.get::<i64, _>("requester_id"),
                    format!("Still want {title}?"),
                    format!("{price}. It's back from later, and {name} can decide now."),
                ),
                (partner, format!("Back from later: {title}"), price),
            ] {
                notify::add_held(
                    &mut tx,
                    Note {
                        member,
                        kind: "back",
                        request: Some(id),
                        title,
                        body,
                    },
                    hold,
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
        let tz = zone(row);
        let hold = notify::quiet_until(now, &tz)?;
        notify::add_held(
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
            hold,
        )
        .await?;
    }
    swept.ending = rows.len() as u64;

    // "worth it?" once a purchase is a month old
    let rows = sqlx::query(
        "UPDATE requests SET worth_notified = true
         WHERE state = 'bought' AND NOT worth_notified
             AND bought_at <= now() - make_interval(days => $1)
         RETURNING id, title, requester_id,
             (SELECT tz FROM households h WHERE h.id = household_id) AS tz",
    )
    .bind(WORTH_DAYS)
    .fetch_all(&mut *tx)
    .await?;
    for row in &rows {
        notify::add_held(
            &mut tx,
            Note {
                member: row.get("requester_id"),
                kind: "worth",
                request: Some(row.get("id")),
                title: format!("Worth it? {}", row.get::<String, _>("title")),
                body: "Rate it from 1 to 5.".to_string(),
            },
            notify::quiet_until(now, &zone(row))?,
        )
        .await?;
    }
    swept.worth = rows.len() as u64;

    (swept.renewed, swept.still) = subs::sweep(&mut tx, now).await?;
    swept.keeping = returns::sweep(&mut tx, now).await?;

    tx.commit().await?;
    Ok(swept)
}

/// Send each member the recap of the month before `now`, once, from
/// [`RECAP_HOUR`] on the 1st where the household is (NOD-50). One missed
/// while the server was down goes out within [`RECAP_DAYS`]. The count of
/// those sent.
pub async fn recaps(db: &DbPool, now: Timestamp) -> Result<u64> {
    let mut tx = db.begin().await?;
    let members: Vec<(i64, String)> = sqlx::query_as(
        "SELECT m.id, h.tz FROM members m JOIN households h ON h.id = m.household_id ORDER BY m.id",
    )
    .fetch_all(&mut *tx)
    .await?;
    let mut sent = 0;
    for (member, tz) in members {
        let tz = TimeZone::get(&tz).unwrap_or(TimeZone::UTC);
        let here = now.to_zoned_datetime(tz.clone());
        // a late one waits for the day too (NOD-51)
        if here.day() > RECAP_DAYS || !(RECAP_HOUR..notify::QUIET_STARTS).contains(&here.hour()) {
            continue;
        }
        let first = here.date().first_of_month();
        let claimed = sqlx::query(
            "UPDATE members SET recapped = $2
             WHERE id = $1 AND (recapped IS NULL OR recapped < $2)",
        )
        .bind(member)
        .bind(first.to_sqlx())
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if claimed == 0 {
            continue;
        }
        let month = first.checked_sub(1.month())?;
        let start = month.to_zoned_datetime(tz.clone())?.timestamp();
        let end = first.to_zoned_datetime(tz)?.timestamp();
        let recap = summary::recap(&mut tx, member, start, end).await?;
        let Some((title, body)) = recap.text(&month.strftime("%B").to_string()) else {
            continue;
        };
        notify::add(
            &mut tx,
            Note {
                member,
                kind: "recap",
                request: None,
                title,
                body,
            },
        )
        .await?;
        sent += 1;
    }
    tx.commit().await?;
    Ok(sent)
}

/// The hourly cleanup: expired sessions and links, quiet lock counts, old
/// notifications, and what has been off a list of wants for a while.
pub async fn cleanup(db: &DbPool) -> Result<u64> {
    Ok(crate::accounts::sweep(db).await?
        + notify::sweep(db).await?
        + crate::wants::sweep(db).await?
        + crate::agents::sweep(db).await?)
}
