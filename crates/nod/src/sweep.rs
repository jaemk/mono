//! The sweep (NOD-37): cooling off ends, parked requests come back,
//! approvals expire, subscriptions renew, no-buys begin and end, and the
//! reminders go out. Every change is one conditional update, or of rows locked
//! first, so it happens once even if two machines sweep.

use crate::error::Result;
use crate::no_buy;
use crate::notify::{self, Note};
use crate::offers;
use crate::requests::{self, day_text};
use crate::returns;
use crate::split;
use crate::subs::{self, cost, Every};
use crate::summary::{self, WORTH_DAYS};
use crate::surprise::{self, TITLES};
use crate::uses;
use common::db::DbPool;
use jiff::{civil::Date, tz::TimeZone, Timestamp, ToSpan};
use jiff_sqlx::ToSqlx;
use serde_json::json;
use sqlx::{postgres::PgRow, PgConnection, Row};
use tracing::error;

/// Hours before an approval ends that the requester is reminded (NOD-19).
pub const ENDING_NOTICE_HOURS: i32 = 48;
/// The hours that last month's recap goes out in, on the 1st, and the last day
/// of the month it still does (NOD-50).
const RECAP_HOURS: std::ops::Range<i8> = 9..22;
const RECAP_DAYS: i8 = 7;

/// Most requests each step of a sweep takes on in one transaction (NOD-72).
pub const BATCH: i64 = 200;

/// What one sweep changed.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Swept {
    pub ready: u64,
    pub back: u64,
    pub expired: u64,
    pub ending: u64,
    pub worth: u64,
    /// Purchases old enough to say how often they're used (NOD-97).
    pub uses: u64,
    /// Subscription payments made, and "still using it?" asked (NOD-55,
    /// NOD-57).
    pub renewed: u64,
    pub still: u64,
    /// "Keeping it?" asked of what can still be returned (NOD-61).
    pub keeping: u64,
    /// Offers that are about to end (NOD-93).
    pub offers: u64,
    /// Gifts whose day came, or comes tomorrow (NOD-94).
    pub surprises: u64,
    /// No-buys that began or were over (NOD-74).
    pub no_buys: u64,
    /// Notifications held until now that went out (NOD-51).
    pub released: u64,
}

impl Swept {
    pub fn total(&self) -> u64 {
        self.ready
            + self.back
            + self.expired
            + self.ending
            + self.worth
            + self.uses
            + self.renewed
            + self.still
            + self.keeping
            + self.offers
            + self.surprises
            + self.no_buys
            + self.released
    }
}

/// The household's time zone of a returned row, and the partner of the
/// requester, if they have one now (NOD-76), with both names, and the percent
/// that the requester pays of what they split with them (NOD-99).
pub const PEOPLE: &str = "(SELECT tz FROM households h WHERE h.id = r.household_id) AS tz,
     (SELECT name FROM members WHERE id = r.requester_id) AS requester,
     (SELECT p.name FROM members p WHERE p.household_id = r.household_id
          AND p.id <> r.requester_id AND p.left_at IS NULL) AS partner,
     (SELECT p.id FROM members p WHERE p.household_id = r.household_id
          AND p.id <> r.requester_id AND p.left_at IS NULL) AS partner_id,
     (SELECT r.own_share FROM members p
          WHERE p.id = r.sharer_id AND p.left_at IS NULL) AS own_share";

/// The time zone of a returned row's household.
pub fn zone(row: &PgRow) -> TimeZone {
    TimeZone::get(&row.get::<String, _>("tz")).unwrap_or(TimeZone::UTC)
}

/// When to say that a returned row's request moved on, by when that was `due`.
fn said_from(now: Timestamp, row: &PgRow) -> Result<Timestamp> {
    let due = row.get::<jiff_sqlx::Timestamp, _>("due").to_jiff();
    notify::once_due(now, due, &zone(row))
}

fn every(row: &PgRow) -> Option<Every> {
    let every = row.get::<Option<String>, _>("every");
    every.as_deref().map(Every::stored)
}

/// What a returned row's request costs, for people.
pub fn price(row: &PgRow) -> String {
    cost(row.get("price_cents"), every(row))
}

/// [`price`] to the partner, with their part of it.
pub fn price_to_partner(row: &PgRow) -> String {
    split::cost(row.get("price_cents"), every(row), row.get("own_share"))
}

/// Make every change that is due by the database's clock, up to [`BATCH`] of
/// each kind in a transaction, until none is left. `now` is the time that says
/// when to notify of it (NOD-51).
pub async fn run(db: &DbPool, now: Timestamp) -> Result<Swept> {
    let mut swept = Swept::default();
    let mut tx = db.begin().await?;
    swept.released = notify::release(&mut tx, now).await?;
    tx.commit().await?;
    // first, so a no-buy is said to be over before what waited for that
    let mut no_buys_after = Some(0);
    while let Some(after) = no_buys_after {
        let mut tx = db.begin().await?;
        let changed;
        (changed, no_buys_after) = no_buy::sweep(&mut tx, now, after).await?;
        swept.no_buys += changed;
        tx.commit().await?;
    }
    // where the steps that look at rows not yet due are
    let (mut subs_after, mut returns_after, mut offers_after) = (Some(0), Some(0), Some(0));
    let mut surprises_after = Some(0);
    loop {
        let mut tx = db.begin().await?;
        let mut more = due(&mut tx, now, &mut swept).await?;
        if let Some(after) = subs_after {
            let step = subs::sweep(&mut tx, now, after).await?;
            swept.renewed += step.renewed;
            swept.still += step.asked;
            subs_after = step.next;
        }
        if let Some(after) = returns_after {
            let asked;
            (asked, returns_after) = returns::sweep(&mut tx, now, after).await?;
            swept.keeping += asked;
        }
        if let Some(after) = surprises_after {
            let done;
            (done, surprises_after) = surprise::sweep(&mut tx, now, after).await?;
            swept.surprises += done;
        }
        // once what was cooling has moved on, which says it too
        if let Some(after) = offers_after.filter(|_| !more) {
            let told;
            (told, offers_after) = offers::sweep(&mut tx, now, after).await?;
            swept.offers += told;
        }
        tx.commit().await?;
        more |= [subs_after, returns_after, offers_after, surprises_after]
            .iter()
            .any(Option::is_some);
        if !more {
            return Ok(swept);
        }
    }
}

/// Where a step that goes through requests by id begins next: after the last
/// of `rows`, or nowhere once there were fewer than a batch.
pub fn next_after(rows: &[PgRow]) -> Option<i64> {
    rows.last()
        .filter(|_| rows.len() as i64 == BATCH)
        .map(|r| r.get("id"))
}

/// One batch of the changes due at a set time, added to `swept`. Whether
/// there may be more.
async fn due(conn: &mut PgConnection, now: Timestamp, swept: &mut Swept) -> Result<bool> {
    let mut more = false;
    let mut count = |sum: &mut u64, rows: &[PgRow]| {
        *sum += rows.len() as u64;
        more |= rows.len() as i64 == BATCH;
    };

    // cooling off ended: the partner can decide now, and the requester is
    // asked whether they still want it (NOD-47)
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE requests r SET state = 'waiting'
         WHERE r.id IN (SELECT id FROM requests WHERE state = 'cooling' AND decide_after <= now()
                        ORDER BY decide_after LIMIT $1 FOR UPDATE)
         RETURNING r.id, {TITLES}, r.price_cents, r.every, r.requester_id, r.decide_after AS due,
             {PEOPLE}"
    )))
    .bind(BATCH)
    .fetch_all(&mut *conn)
    .await?;
    for row in &rows {
        let id: i64 = row.get("id");
        let title: String = row.get("title");
        let price = price(row);
        requests::event(conn, id, None, "ready", json!({})).await?;
        if let Some(partner) = row.get::<Option<i64>, _>("partner_id") {
            let from = said_from(now, row)?;
            let body = format!("{}, done sleeping on it.", price_to_partner(row));
            let body = offers::with_end(conn, id, &zone(row), body).await?;
            let requester: String = row.get("requester");
            let note = requests::waiting_note(partner, &requester, id, &title, body);
            notify::add_from(conn, note, now, from).await?;
            notify::add_from(
                conn,
                Note {
                    member: row.get("requester_id"),
                    kind: "ready",
                    request: Some(id),
                    title: format!("Still want {}?", row.get::<String, _>("own_title")),
                    body: format!(
                        "{price}. You slept on it, and {} can decide now.",
                        row.get::<String, _>("partner")
                    ),
                },
                now,
                from,
            )
            .await?;
        }
    }
    count(&mut swept.ready, &rows);

    // parked requests come back to both members, the requester to say
    // whether they still want it (NOD-47)
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE requests r SET state = 'waiting', parked_until = NULL
         FROM (SELECT id, greatest(parked_until, decide_after) AS due FROM requests
               WHERE state = 'parked' AND parked_until <= now() AND decide_after <= now()
               ORDER BY parked_until LIMIT $1 FOR UPDATE) d
         WHERE r.id = d.id
         RETURNING r.id, {TITLES}, r.price_cents, r.every, r.requester_id, d.due, {PEOPLE}"
    )))
    .bind(BATCH)
    .fetch_all(&mut *conn)
    .await?;
    for row in &rows {
        let id: i64 = row.get("id");
        let title: String = row.get("title");
        let price = price(row);
        requests::event(conn, id, None, "back", json!({})).await?;
        if let Some(partner) = row.get::<Option<i64>, _>("partner_id") {
            let name: String = row.get("partner");
            let from = said_from(now, row)?;
            let to_decide = price_to_partner(row);
            let to_decide = offers::with_end(conn, id, &zone(row), to_decide).await?;
            for (member, kind, title, body) in [
                (
                    row.get::<i64, _>("requester_id"),
                    "ready",
                    format!("Still want {}?", row.get::<String, _>("own_title")),
                    format!("{price}. It's back from later, and {name} can decide now."),
                ),
                (
                    partner,
                    "back",
                    format!("Back from later: {title}"),
                    to_decide,
                ),
            ] {
                notify::add_from(
                    conn,
                    Note {
                        member,
                        kind,
                        request: Some(id),
                        title,
                        body,
                    },
                    now,
                    from,
                )
                .await?;
            }
        }
    }
    count(&mut swept.back, &rows);

    // approvals not bought in time
    let rows = sqlx::query(
        "UPDATE requests SET state = 'expired', ended_at = now()
         WHERE id IN (SELECT id FROM requests WHERE state = 'approved' AND approval_ends <= now()
                      ORDER BY approval_ends LIMIT $1 FOR UPDATE)
         RETURNING id",
    )
    .bind(BATCH)
    .fetch_all(&mut *conn)
    .await?;
    for row in &rows {
        requests::event(conn, row.get("id"), None, "expired", json!({})).await?;
    }
    count(&mut swept.expired, &rows);

    // approvals ending soon, once those over have ended
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "UPDATE requests r SET ending_notified = true
         WHERE r.id IN (SELECT id FROM requests WHERE state = 'approved' AND NOT ending_notified
                          AND approval_ends > now()
                          AND approval_ends <= now() + make_interval(hours => $1)
                      ORDER BY approval_ends LIMIT $2 FOR UPDATE)
         RETURNING r.id, {TITLES}, r.requester_id, r.approval_ends,
             (SELECT tz FROM households h WHERE h.id = r.household_id) AS tz"
    )))
    .bind(ENDING_NOTICE_HOURS)
    .bind(BATCH)
    .fetch_all(&mut *conn)
    .await?;
    for row in &rows {
        let ends: jiff::Timestamp = row
            .get::<jiff_sqlx::Timestamp, _>("approval_ends")
            .to_jiff();
        let tz = zone(row);
        let from = notify::once_due(now, ends, &tz)?;
        notify::add_from(
            conn,
            Note {
                member: row.get("requester_id"),
                kind: "ending",
                request: Some(row.get("id")),
                title: format!(
                    "Your approval for {} ends soon",
                    row.get::<String, _>("own_title")
                ),
                body: format!("Buy it by {}.", day_text(ends, &tz)),
            },
            now,
            from,
        )
        .await?;
    }
    count(&mut swept.ending, &rows);

    // "worth it?" once a purchase is a month old
    let rows = sqlx::query(
        "UPDATE requests SET worth_notified = true
         WHERE id IN (SELECT id FROM requests WHERE state = 'bought' AND NOT worth_notified
                          AND bought_at <= now() - make_interval(days => $1)
                      ORDER BY bought_at LIMIT $2 FOR UPDATE)
         RETURNING id, title, requester_id",
    )
    .bind(WORTH_DAYS)
    .bind(BATCH)
    .fetch_all(&mut *conn)
    .await?;
    for row in &rows {
        notify::add_from(
            conn,
            Note {
                member: row.get("requester_id"),
                kind: "worth",
                request: Some(row.get("id")),
                title: format!("Worth it? {}", row.get::<String, _>("title")),
                body: "Rate it from 1 to 5.".to_string(),
            },
            now,
            now,
        )
        .await?;
    }
    count(&mut swept.worth, &rows);

    let rows = uses::sweep(conn, now).await?;
    count(&mut swept.uses, &rows);
    Ok(more)
}

/// Send each member the recap of the month before `now`, once, from
/// 9 am on the 1st where the household is (NOD-50). One missed
/// while the server was down goes out within [`RECAP_DAYS`]. The count of
/// those sent.
pub async fn recaps(db: &DbPool, now: Timestamp) -> Result<u64> {
    let members = sqlx::query(
        "SELECT m.id, m.recapped, h.tz FROM members m JOIN households h ON h.id = m.household_id
         WHERE m.left_at IS NULL ORDER BY m.id",
    )
    .fetch_all(db)
    .await?;
    let mut sent = 0;
    for row in members {
        let tz = zone(&row);
        let here = now.to_zoned_datetime(tz.clone());
        // a late one waits for the day too
        if here.day() > RECAP_DAYS || !RECAP_HOURS.contains(&here.hour()) {
            continue;
        }
        let first = here.date().first_of_month();
        let last = row.get::<Option<jiff_sqlx::Date>, _>("recapped");
        if last.is_some_and(|d| d.to_jiff() >= first) {
            continue;
        }
        let member = row.get("id");
        match recap(db, member, now, first, tz).await {
            Ok(said) => sent += u64::from(said),
            // the others still get theirs, and this one is tried again
            Err(e) => error!("nod recap for member {member}: {e:?}"),
        }
    }
    Ok(sent)
}

/// Send `member` the recap of the month that ended as `first` began, unless
/// they were by now. Whether there was anything to say.
async fn recap(
    db: &DbPool,
    member: i64,
    now: Timestamp,
    first: Date,
    tz: TimeZone,
) -> Result<bool> {
    let mut tx = db.begin().await?;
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
        return Ok(false);
    }
    let month = first.checked_sub(1.month())?;
    let start = month.to_zoned_datetime(tz.clone())?.timestamp();
    let end = first.to_zoned_datetime(tz)?.timestamp();
    let recap = summary::recap(&mut tx, member, start, end).await?;
    let text = recap.text(&month.strftime("%B").to_string());
    let said = text.is_some();
    if let Some((title, body)) = text {
        notify::add_from(
            &mut tx,
            Note {
                member,
                kind: "recap",
                request: None,
                title,
                body,
            },
            now,
            now,
        )
        .await?;
    }
    tx.commit().await?;
    Ok(said)
}

/// The hourly cleanup: expired sessions, links, and codes, quiet lock counts, old
/// notifications, and what has been off a list of wants for a while.
pub async fn cleanup(db: &DbPool) -> Result<u64> {
    Ok(crate::accounts::sweep(db).await?
        + crate::email::sweep(db).await?
        + notify::sweep(db).await?
        + crate::wants::sweep(db).await?
        + crate::agents::sweep(db).await?)
}
