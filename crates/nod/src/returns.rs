//! The last day to return a purchase, and asking whether it's kept before
//! then (NOD-61).

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::money::dollars;
use crate::notify::{self, Note};
use crate::requests::{self, Req};
use crate::subs::{picked_day, today};
use crate::surprise::TITLES;
use crate::sweep::{next_after, BATCH};
use common::db::DbPool;
use jiff::{civil::Date, tz::TimeZone, Timestamp, ToSpan};
use jiff_sqlx::ToSqlx;
use serde_json::json;
use sqlx::{PgConnection, Row};

/// Days before the last one that keeping it is asked about.
const ASK_DAYS: i64 = 3;

/// The day to ask about something to return by `by`: tomorrow at the
/// earliest, as whoever picked the day just thought about it.
fn ask_on(by: Date, today: Date) -> Result<Date> {
    let tomorrow = today.checked_add(1.day())?;
    Ok(by.checked_sub(ASK_DAYS.days())?.max(tomorrow))
}

fn no_subscription(r: &Req) -> Result<()> {
    if r.every.is_some() {
        return Err(ApiError::invalid("a subscription has no return day"));
    }
    Ok(())
}

/// Set the day picked in `raw` on a request being marked bought, if any.
pub async fn start(
    conn: &mut PgConnection,
    me: &Me,
    r: &Req,
    raw: Option<&str>,
) -> Result<Option<Date>> {
    let Some(raw) = raw.filter(|d| !d.trim().is_empty()) else {
        return Ok(None);
    };
    no_subscription(r)?;
    let day = picked_day(raw, today(me), "the last day to return it")?;
    set(conn, me, r.id, Some(day)).await?;
    Ok(Some(day))
}

async fn set(conn: &mut PgConnection, me: &Me, id: i64, day: Option<Date>) -> Result<()> {
    let ask = day.map(|d| ask_on(d, today(me))).transpose()?;
    sqlx::query(
        "UPDATE requests SET return_by = $2, return_ask_on = $3, return_due = false WHERE id = $1",
    )
    .bind(id)
    .bind(day.map(|d| d.to_sqlx()))
    .bind(ask.map(|d| d.to_sqlx()))
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Change the last day to return a purchase, or with none, keep it. For
/// whoever paid, as returning it is.
pub async fn change(db: &DbPool, me: &Me, id: i64, raw: Option<&str>) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = requests::lock(&mut tx, me, id).await?;
    requests::buyer_only(&r, me)?;
    if r.state != "bought" {
        return Err(requests::not_now(&r));
    }
    no_subscription(&r)?;
    let old: Option<Date> = sqlx::query("SELECT return_by FROM requests WHERE id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?
        .get::<Option<jiff_sqlx::Date>, _>("return_by")
        .map(|d| d.to_jiff());
    let raw = raw.map(str::trim).filter(|d| !d.is_empty());
    // the day it has may be today; and an answer given twice, from the
    // notification and the page, is one
    if raw == old.map(|d| d.to_string()).as_deref() {
        return Ok(());
    }
    let day = raw
        .map(|d| picked_day(d, today(me), "the last day to return it"))
        .transpose()?;
    set(&mut tx, me, id, day).await?;
    let (kind, data) = match day {
        Some(day) => ("return_by", json!({ "day": day })),
        None => ("keeping", json!({})),
    };
    requests::event(&mut tx, id, Some(me), kind, data).await?;
    tx.commit().await?;
    Ok(())
}

/// Ask about the purchases whose day is near, and stop asking about those
/// whose day is over, a batch of them with ids after `after`. The count of
/// those asked about, and the id the next batch begins after, if there may be
/// one.
pub async fn sweep(
    conn: &mut PgConnection,
    now: Timestamp,
    after: i64,
) -> Result<(u64, Option<i64>)> {
    // a day ahead of the server's date, as it may be in the household; each
    // is then held to the household's own
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT r.id, {TITLES}, r.actual_cents, r.return_by, r.return_ask_on,
             coalesce(r.buyer_id, r.requester_id) AS payer, h.tz, now() AS now
         FROM requests r JOIN households h ON h.id = r.household_id
         WHERE r.state = 'bought' AND (r.return_ask_on <= current_date + 1
             OR (r.return_due AND r.return_by <= current_date)) AND r.id > $1
         ORDER BY r.id LIMIT $2 FOR UPDATE OF r"
    )))
    .bind(after)
    .bind(BATCH)
    .fetch_all(&mut *conn)
    .await?;
    let mut asked = 0;
    for row in &rows {
        let id: i64 = row.get("id");
        let tz = TimeZone::get(&row.get::<String, _>("tz")).unwrap_or(TimeZone::UTC);
        let today = row
            .get::<jiff_sqlx::Timestamp, _>("now")
            .to_jiff()
            .to_zoned_datetime(tz.clone())
            .date();
        let by = row.get::<jiff_sqlx::Date, _>("return_by").to_jiff();
        let ask = row
            .get::<Option<jiff_sqlx::Date>, _>("return_ask_on")
            .map(|d| d.to_jiff());
        let over = by < today;
        if !over && ask.is_none_or(|d| d > today) {
            continue;
        }
        sqlx::query("UPDATE requests SET return_ask_on = NULL, return_due = $2 WHERE id = $1")
            .bind(id)
            .bind(!over)
            .execute(&mut *conn)
            .await?;
        // missed altogether while the server was down
        if over {
            continue;
        }
        notify::add_from(
            conn,
            Note {
                member: row.get("payer"),
                kind: "return",
                request: Some(id),
                title: format!("Keeping {}?", row.get::<String, _>("own_title")),
                body: format!(
                    "{}. The last day to return it is {}.",
                    dollars(row.get("actual_cents")),
                    by.strftime("%b %-d")
                ),
            },
            now,
            notify::by_day(now, &tz)?,
        )
        .await?;
        asked += 1;
    }
    Ok((asked, next_after(&rows)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeping_it_is_asked_three_days_before_but_not_today() {
        let on = |by: &str| {
            ask_on(by.parse().unwrap(), "2026-12-30".parse().unwrap())
                .unwrap()
                .to_string()
        };
        assert_eq!(on("2027-01-29"), "2027-01-26");
        assert_eq!(on("2027-01-03"), "2026-12-31");
        assert_eq!(on("2027-01-01"), "2026-12-31");
        assert_eq!(on("2026-12-31"), "2026-12-31");
    }
}
