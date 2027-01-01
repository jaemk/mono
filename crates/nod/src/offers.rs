//! The last day of a sale or offer on what is asked for (NOD-93): saying it to
//! whoever acts on the request next, and reminding them the day before.

use crate::error::{ApiError, Result};
use crate::notify::{self, Note};
use crate::requests::day_text;
use crate::subs::{cost, Every};
use crate::surprise::TITLES;
use crate::sweep::{next_after, price, price_to_partner, zone, BATCH, PEOPLE};
use jiff::{civil::Date, tz::TimeZone, Timestamp, ToSpan};
use jiff_sqlx::ToSqlx;
use sqlx::{PgConnection, Row};

/// The furthest out an offer may end, in days: a year.
const MAX_DAYS: i64 = 366;

/// The day that was typed; blank is none.
pub fn read(raw: Option<&str>) -> Result<Option<Date>> {
    let Some(raw) = raw.map(str::trim).filter(|d| !d.is_empty()) else {
        return Ok(None);
    };
    let day = raw.parse().map_err(|_| {
        ApiError::invalid("the last day of the offer must be a date like 2027-01-31")
    })?;
    Ok(Some(day))
}

/// Refuse a day that is over or too far out, unless it was that one before.
pub fn check(day: Option<Date>, was: Option<Date>, today: Date) -> Result<()> {
    let Some(new) = day.filter(|_| day != was) else {
        return Ok(());
    };
    if new < today || new > today.checked_add(MAX_DAYS.days())? {
        return Err(ApiError::invalid(
            "pick today or a day within a year for the last day of the offer",
        ));
    }
    Ok(())
}

/// A notification's body on request `id` with the day its offer ends, if it has
/// one that isn't over. One said on the day before or later is what the
/// reminder would say, so that doesn't follow.
pub async fn with_end(
    conn: &mut PgConnection,
    id: i64,
    tz: &TimeZone,
    body: String,
) -> Result<String> {
    let today = Timestamp::now().to_zoned_datetime(tz.clone()).date();
    let day: Option<jiff_sqlx::Date> = sqlx::query_scalar(
        "UPDATE requests SET offer_told = offer_told OR offer_ends <= $3
         WHERE id = $1 AND offer_ends >= $2 RETURNING offer_ends",
    )
    .bind(id)
    .bind(today.to_sqlx())
    .bind(today.checked_add(1.day())?.to_sqlx())
    .fetch_optional(&mut *conn)
    .await?;
    let Some(day) = day else { return Ok(body) };
    let stop = if body.is_empty() || body.ends_with('.') {
        ""
    } else {
        "."
    };
    let day = day.to_jiff().strftime("%b %-d");
    Ok(format!("{body}{stop} The offer ends {day}.")
        .trim_start()
        .to_string())
}

/// Remind of the offers that end tomorrow, or today if that wasn't said yet, a
/// batch of them with ids after `after`: the partner of what they are still to
/// decide on, and the requester of what is theirs to buy. One that waits for
/// less than the offer lasts is left until the partner can decide, which says
/// it. The count of those reminded, and the id the next batch begins after, if
/// there may be one.
pub async fn sweep(
    conn: &mut PgConnection,
    now: Timestamp,
    after: i64,
) -> Result<(u64, Option<i64>)> {
    // a day ahead of the server's date, as it may be in the household; each
    // is then held to the household's own
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT r.id, {TITLES}, r.price_cents, r.approved_cents, r.every, r.state,
             r.requester_id, r.decide_after, r.offer_ends, now() AS now, {PEOPLE}
         FROM requests r
         WHERE r.offer_ends <= current_date + 2 AND NOT r.offer_told
             AND r.state IN ('cooling', 'waiting', 'todo', 'approved') AND r.id > $1
         ORDER BY r.id LIMIT $2 FOR UPDATE OF r"
    )))
    .bind(after)
    .bind(BATCH)
    .fetch_all(&mut *conn)
    .await?;
    let mut told = 0;
    for row in &rows {
        let id: i64 = row.get("id");
        let tz = zone(row);
        let today = row
            .get::<jiff_sqlx::Timestamp, _>("now")
            .to_jiff()
            .to_zoned_datetime(tz.clone())
            .date();
        let ends = row.get::<jiff_sqlx::Date, _>("offer_ends").to_jiff();
        if ends > today.checked_add(1.day())? {
            continue;
        }
        let state: String = row.get("state");
        let wait = row.get::<jiff_sqlx::Timestamp, _>("decide_after").to_jiff();
        if state == "cooling" && wait.to_zoned_datetime(tz.clone()).date() <= ends {
            continue;
        }
        sqlx::query("UPDATE requests SET offer_told = true WHERE id = $1")
            .bind(id)
            .execute(&mut *conn)
            .await?;
        // missed altogether while the server was down
        if ends < today {
            continue;
        }
        let partner: Option<String> = row.get("partner");
        let requester: String = row.get("requester");
        let to_decide = row.get::<Option<i64>, _>("partner_id");
        let (member, kind, body) = match (state.as_str(), to_decide) {
            ("cooling", Some(id)) => (
                id,
                "offer",
                format!(
                    "{}. {requester} asked for it, and it waits until {}. You can skip the wait.",
                    price_to_partner(row),
                    day_text(wait, &tz)
                ),
            ),
            ("waiting", Some(id)) => (
                id,
                "offer",
                format!(
                    "{}. {requester} is waiting for your answer.",
                    price_to_partner(row)
                ),
            ),
            // to be decided on by whoever joins, and there is nobody yet
            ("cooling" | "waiting", None) => continue,
            ("todo", _) => (
                row.get("requester_id"),
                "offer_yours",
                format!(
                    "{}. {} says yes once you've done what was asked.",
                    price(row),
                    partner.as_deref().unwrap_or("Your partner")
                ),
            ),
            _ => {
                let every = row.get::<Option<String>, _>("every");
                let approved = row
                    .get::<Option<i64>, _>("approved_cents")
                    .unwrap_or(row.get("price_cents"));
                (
                    row.get("requester_id"),
                    "offer_yours",
                    format!(
                        "It's approved for {}.",
                        cost(approved, every.as_deref().map(Every::stored))
                    ),
                )
            }
        };
        let title: String = row.get(if kind == "offer" {
            "title"
        } else {
            "own_title"
        });
        notify::add_from(
            conn,
            Note {
                member,
                kind,
                request: Some(id),
                // ends with the request's title, which the buttons to answer
                // with ask for (NOD-43)
                title: format!("Offer ends {}: {title}", ends.strftime("%b %-d")),
                body,
            },
            now,
            notify::by_day(now, &tz)?,
        )
        .await?;
        told += 1;
    }
    Ok((told, next_after(&rows)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_day_is_from_today_on_within_a_year() {
        let day = |d: &str| d.parse::<Date>().unwrap();
        let today = day("2026-12-30");
        let picked = |d: &str| read(Some(d)).and_then(|d| check(d, None, today).map(|()| d));
        assert_eq!(read(None).unwrap(), None);
        assert_eq!(picked(" ").unwrap(), None);
        assert_eq!(picked(" 2026-12-30 ").unwrap(), Some(today));
        assert_eq!(picked("2027-12-31").unwrap(), Some(day("2027-12-31")));
        for bad in ["2026-12-29", "2028-01-01", "soon", "2027-02-30"] {
            assert_eq!(picked(bad).unwrap_err().code, "invalid", "{bad}");
        }
        // an edit of something else can leave one that is over by now
        let over = Some(day("2026-12-01"));
        assert!(check(over, over, today).is_ok());
        assert!(check(over, Some(today), today).is_err());
    }
}
