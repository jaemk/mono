//! Subscriptions (NOD-54 to NOD-58): what is paid for every month or year,
//! when it renews, and what its owner does with it. One is a bought request
//! with `every` set, until `cancelled_at`.

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::money::{check_price, dollars};
use crate::notify::{self, Note};
use crate::requests::{self, Req};
use crate::rules;
use crate::split;
use crate::sweep::{next_after, BATCH};
use common::db::DbPool;
use jiff::{civil::Date, tz::TimeZone, Timestamp, ToSpan};
use jiff_sqlx::ToSqlx;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgConnection, Row};

/// The SQL for a request `r` that is a subscription still going.
pub const ACTIVE: &str = "(r.state = 'bought' AND r.every IS NOT NULL AND r.cancelled_at IS NULL)";
/// The furthest out a next payment may be, in days: a year.
const MAX_NEXT_DAYS: i64 = 366;
/// Days before a payment that "still using it?" is asked (NOD-57).
const CHECK_DAYS_MONTHLY: i64 = 3;
const CHECK_DAYS_YEARLY: i64 = 14;
/// A monthly one is asked about before every this many payments.
const CHECK_EACH: i64 = 3;

/// How often a subscription is paid for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Every {
    Month,
    Year,
}

impl Every {
    pub fn as_str(self) -> &'static str {
        match self {
            Every::Month => "month",
            Every::Year => "year",
        }
    }

    /// As stored; the table allows no other text.
    pub fn stored(s: &str) -> Every {
        match s {
            "year" => Every::Year,
            _ => Every::Month,
        }
    }

    /// As asked for: nothing, or `once`, is no subscription.
    pub fn asked(raw: Option<&str>) -> Result<Option<Every>> {
        match raw.map(str::trim) {
            None | Some("" | "once") => Ok(None),
            Some("month") => Ok(Some(Every::Month)),
            Some("year") => Ok(Some(Every::Year)),
            Some(_) => Err(ApiError::invalid(
                "how often it's paid must be once, month, or year",
            )),
        }
    }

    fn months(self) -> i64 {
        match self {
            Every::Month => 1,
            Every::Year => 12,
        }
    }
}

/// What `cents` paid `every` so often costs a year, or once.
pub fn year_cents(cents: i64, every: Option<Every>) -> i64 {
    match every {
        Some(Every::Month) => cents * 12,
        _ => cents,
    }
}

/// A price as it's paid: `$15`, `$15 a month`.
pub fn per(cents: i64, every: Option<Every>) -> String {
    match every {
        None => dollars(cents),
        Some(e) => format!("{} a {}", dollars(cents), e.as_str()),
    }
}

/// A price as it's decided on, with what a monthly one comes to:
/// `$15 a month, $180 a year`.
pub fn cost(cents: i64, every: Option<Every>) -> String {
    match every {
        Some(Every::Month) => format!(
            "{}, {} a year",
            per(cents, every),
            dollars(year_cents(cents, every))
        ),
        _ => per(cents, every),
    }
}

/// What isn't spent by letting go of it: `$15`, `$180 a year`.
pub fn by_year(cents: i64, every: Option<Every>) -> String {
    per(year_cents(cents, every), every.map(|_| Every::Year))
}

/// The payment `n` after the one on `day`, for a subscription paid on the
/// `anchor`th, or on the last day of a month without one.
pub fn advance(day: Date, every: Every, n: i64, anchor: i8) -> Result<Date> {
    let month = day
        .first_of_month()
        .checked_add((every.months() * n).months())?;
    Ok(Date::new(
        month.year(),
        month.month(),
        anchor.min(month.days_in_month()),
    )?)
}

/// The day to ask "still using it?" for a subscription next paid on
/// `renews_on`: the first after `today` (NOD-57).
pub fn next_check(every: Every, renews_on: Date, anchor: i8, today: Date) -> Result<Date> {
    let (first, step, before) = match every {
        Every::Month => (CHECK_EACH - 1, CHECK_EACH, CHECK_DAYS_MONTHLY),
        Every::Year => (0, 1, CHECK_DAYS_YEARLY),
    };
    let mut n = first;
    loop {
        let day = advance(renews_on, every, n, anchor)?.checked_sub(before.days())?;
        if day > today {
            return Ok(day);
        }
        n += step;
    }
}

/// The day to ask it of one paid for the first time on `first`, as after a
/// free trial: before that, if there is a day left for it.
fn first_check(every: Every, first: Date, today: Date) -> Result<Date> {
    let before = first.checked_sub(CHECK_DAYS_MONTHLY.days())?;
    if before > today {
        return Ok(before);
    }
    next_check(every, first, first.day(), today)
}

const NEXT_PAYMENT: &str = "the next payment";

/// A day the member picked for `what`: after today and within a year.
pub fn picked_day(raw: &str, today: Date, what: &str) -> Result<Date> {
    let day: Date = raw
        .trim()
        .parse()
        .map_err(|_| ApiError::invalid(format!("{what} must be a date like 2027-01-31")))?;
    if day <= today || day > today.checked_add(MAX_NEXT_DAYS.days())? {
        return Err(ApiError::invalid(format!(
            "pick a day after today and within a year for {what}"
        )));
    }
    Ok(day)
}

/// The day of the next payment, as the member picked it.
pub fn next_day(me: &Me, raw: &str) -> Result<Date> {
    picked_day(raw, today(me), NEXT_PAYMENT)
}

/// Today where the household is.
pub fn today(me: &Me) -> Date {
    Timestamp::now().to_zoned_datetime(me.time_zone()).date()
}

/// Set what subscription `id` is paid next, the day of it, the day of the
/// month it goes by, and when "still using it?" is asked.
async fn schedule(
    conn: &mut PgConnection,
    id: i64,
    cents: i64,
    renews_on: Date,
    anchor: i8,
    check_on: Date,
) -> Result<()> {
    sqlx::query(
        "UPDATE requests SET renews_on = $2, renew_day = $3, renew_cents = $4, check_on = $5,
             check_due = false, cancelled_at = NULL
         WHERE id = $1",
    )
    .bind(id)
    .bind(renews_on.to_sqlx())
    .bind(i32::from(anchor))
    .bind(cents)
    .bind(check_on.to_sqlx())
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Go on with a subscription they already had, next paid on `day` (NOD-92).
pub async fn carry_on(
    conn: &mut PgConnection,
    me: &Me,
    id: i64,
    every: Every,
    cents: i64,
    day: Date,
) -> Result<()> {
    let check_on = next_check(every, day, day.day(), today(me))?;
    schedule(conn, id, cents, day, day.day(), check_on).await
}

/// Start a subscription just marked bought, at `cents` a payment. With
/// `first_on` nothing is paid until that day, as with a free trial (NOD-55).
/// An earlier one that this request was asked again from ends.
pub async fn start(
    conn: &mut PgConnection,
    me: &Me,
    r: &Req,
    every: Every,
    cents: i64,
    first_on: Option<&str>,
) -> Result<Option<Date>> {
    let today = today(me);
    let first = first_on
        .filter(|d| !d.trim().is_empty())
        .map(|d| next_day(me, d))
        .transpose()?;
    let anchor = first.unwrap_or(today).day();
    let renews_on = match first {
        Some(day) => day,
        None => advance(today, every, 1, anchor)?,
    };
    let check_on = match first {
        Some(day) => first_check(every, day, today)?,
        None => next_check(every, renews_on, anchor, today)?,
    };
    schedule(conn, r.id, cents, renews_on, anchor, check_on).await?;
    if first.is_some() {
        sqlx::query("UPDATE requests SET actual_cents = 0 WHERE id = $1")
            .bind(r.id)
            .execute(&mut *conn)
            .await?;
    }
    Ok(first)
}

/// End the subscriptions that request `id` was asked again from, now that it
/// is bought (NOD-55). `cancelled_at` is then the same moment as its
/// `ended_at`, which is how [`restore_replaced`] knows them.
pub async fn replace_earlier(conn: &mut PgConnection, me: &Me, id: i64) -> Result<()> {
    let ended: Vec<i64> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "WITH RECURSIVE chain AS (
             SELECT prior_id AS id FROM requests WHERE id = $1
             UNION
             SELECT q.prior_id FROM requests q JOIN chain c ON q.id = c.id
         )
         UPDATE requests r SET cancelled_at = now(), check_due = false
         FROM chain WHERE r.id = chain.id AND {ACTIVE} RETURNING r.id"
    )))
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    for old in ended {
        requests::event(conn, old, Some(me), "replaced", json!({ "by": id })).await?;
    }
    Ok(())
}

/// Undo [`start`] and [`replace_earlier`] for a request that wasn't bought
/// after all (NOD-46), before its `ended_at` is cleared.
pub async fn restore_replaced(conn: &mut PgConnection, me: &Me, id: i64) -> Result<()> {
    let back: Vec<i64> = sqlx::query_scalar(
        "UPDATE requests r SET cancelled_at = NULL FROM requests n
         WHERE n.id = $1 AND r.requester_id = n.requester_id AND r.id <> n.id
             AND r.cancelled_at = n.ended_at RETURNING r.id",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    for old in back {
        requests::event(conn, old, Some(me), "resumed", json!({})).await?;
    }
    sqlx::query("DELETE FROM renewals WHERE request_id = $1")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    sqlx::query(
        "UPDATE requests SET renews_on = NULL, renew_day = NULL, renew_cents = NULL,
             check_on = NULL, check_due = false, cancelled_at = NULL
         WHERE id = $1",
    )
    .bind(id)
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// Lock `me`'s own subscription `id`, still going.
async fn lock_active(conn: &mut PgConnection, me: &Me, id: i64) -> Result<(Req, Every)> {
    let r = requests::lock(conn, me, id).await?;
    requests::own_only(&r, me)?;
    match r.every {
        Some(every) if r.active => Ok((r, every)),
        Some(_) if r.state == "bought" => {
            Err(ApiError::conflict("that subscription was cancelled"))
        }
        _ => Err(ApiError::conflict("that isn't a subscription you have")),
    }
}

/// A new price or day for the next payment (NOD-55).
#[derive(Debug, Deserialize)]
pub struct Change {
    pub price_cents: i64,
    /// `YYYY-MM-DD`; the day it has without one.
    #[serde(default)]
    pub renews_on: Option<String>,
}

pub async fn change(db: &DbPool, me: &Me, id: i64, c: &Change) -> Result<()> {
    let price = check_price(c.price_cents, "price")?;
    let mut tx = db.begin().await?;
    let (r, every) = lock_active(&mut tx, me, id).await?;
    let row = sqlx::query(
        "SELECT renews_on, renew_cents, actual_cents = 0 AND NOT unasked
             AND NOT EXISTS (SELECT 1 FROM renewals p WHERE p.request_id = r.id) AS trial
         FROM requests r WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    let old_day = row.get::<jiff_sqlx::Date, _>("renews_on").to_jiff();
    let old_price: i64 = row.get("renew_cents");
    let day = match c.renews_on.as_deref().filter(|d| !d.trim().is_empty()) {
        // the day it has may be today, about to be paid
        Some(d) if d.trim() != old_day.to_string() => next_day(me, d)?,
        _ => old_day,
    };
    if day == old_day && price == old_price {
        return Ok(());
    }
    let approved = r.approved_cents.unwrap_or(r.price_cents);
    let rules = rules::load(&mut tx, me.id()).await?;
    // a price it already has stays, whatever the rules became
    if price != old_price && r.costs_too_much(&rules, price) {
        let over = if r.auto_approved {
            format!(
                "over {} a year, so your partner has to approve it",
                dollars(rules.ask_over_cents)
            )
        } else {
            let what = if r.unasked {
                format!("{} it was added at", dollars(approved))
            } else {
                format!("approved {}", dollars(approved))
            };
            format!("more than {}% over the {what}", rules.slack_pct)
        };
        return Err(ApiError::new(
            axum::http::StatusCode::CONFLICT,
            "over_slack",
            format!(
                "{} is {over}; ask for it at the new price",
                per(price, Some(every))
            ),
        ));
    }
    if day != old_day {
        let check = if row.get("trial") {
            first_check(every, day, today(me))?
        } else {
            next_check(every, day, day.day(), today(me))?
        };
        sqlx::query(
            "UPDATE requests SET renews_on = $2, renew_day = $3, check_on = $4 WHERE id = $1",
        )
        .bind(id)
        .bind(day.to_sqlx())
        .bind(i32::from(day.day()))
        .bind(check.to_sqlx())
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query("UPDATE requests SET renew_cents = $2 WHERE id = $1")
        .bind(id)
        .bind(price)
        .execute(&mut *tx)
        .await?;
    requests::event(
        &mut tx,
        id,
        Some(me),
        "changed",
        json!({ "from_cents": old_price, "price_cents": price, "every": every,
                "renews_on": (day != old_day).then_some(day) }),
    )
    .await?;
    if let (Some(partner), true) = (r.told(me), price != old_price) {
        let part = match r.own_share {
            Some(own) => {
                let (_, theirs) = split::parts(price, own);
                format!(" {} of it is yours now.", per(theirs, Some(every)))
            }
            None => String::new(),
        };
        notify::add(
            &mut tx,
            Note {
                member: partner.id,
                kind: "changed",
                request: Some(id),
                title: format!("{} is {} now", r.title, per(price, Some(every))),
                body: format!(
                    "{}'s subscription was {}.{part}",
                    me.member.name,
                    dollars(old_price)
                ),
            },
        )
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Still using it, asked about or not (NOD-57).
pub async fn keep(db: &DbPool, me: &Me, id: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    lock_active(&mut tx, me, id).await?;
    let done = sqlx::query("UPDATE requests SET check_due = false WHERE id = $1 AND check_due")
        .bind(id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    // answered twice, from the notification and the page, is answered
    if done > 0 {
        requests::event(&mut tx, id, Some(me), "kept", json!({})).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Mark a subscription cancelled (NOD-56). With `not_charged` its latest
/// renewal wasn't paid, and stops counting as spent.
pub async fn cancel(db: &DbPool, me: &Me, id: i64, not_charged: bool) -> Result<()> {
    let mut tx = db.begin().await?;
    let (r, every) = lock_active(&mut tx, me, id).await?;
    let voided: Option<i64> = if not_charged {
        sqlx::query_scalar(
            "UPDATE renewals SET voided = true
             WHERE id = (SELECT id FROM renewals WHERE request_id = $1 AND NOT voided
                         ORDER BY at DESC, id DESC LIMIT 1)
             RETURNING cents",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
    } else {
        None
    };
    let cents: i64 = sqlx::query_scalar(
        "UPDATE requests SET cancelled_at = now(), check_due = false
         WHERE id = $1 RETURNING renew_cents",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    requests::event(
        &mut tx,
        id,
        Some(me),
        "cancelled",
        json!({ "voided_cents": voided }),
    )
    .await?;
    tell(
        &mut tx,
        me,
        &r,
        "cancelled",
        format!("{} cancelled {}", me.member.name, r.title),
        format!("It was {}.", cost(cents, Some(every))),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Take back [`cancel`] within a day (NOD-56): it goes on as it was, with the
/// renewal it left out counted again.
pub async fn resume(db: &DbPool, me: &Me, id: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = requests::lock(&mut tx, me, id).await?;
    requests::own_only(&r, me)?;
    if !requests::offered(&mut tx, me, id, "can_resume").await? {
        return Err(ApiError::conflict(
            "only a subscription cancelled in the last day can be taken back",
        ));
    }
    // only the latest was left out by cancelling
    sqlx::query(
        "UPDATE renewals SET voided = false
         WHERE id = (SELECT id FROM renewals WHERE request_id = $1 ORDER BY at DESC, id DESC LIMIT 1)",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE requests SET cancelled_at = NULL WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    requests::event(&mut tx, id, Some(me), "resumed", json!({})).await?;
    split::end_if_left(&mut tx, id).await?;
    tell(
        &mut tx,
        me,
        &r,
        "resumed",
        format!("{} still has {} after all", me.member.name, r.title),
        String::new(),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

async fn tell(
    conn: &mut PgConnection,
    me: &Me,
    r: &Req,
    kind: &str,
    title: String,
    body: String,
) -> Result<()> {
    let Some(partner) = r.told(me) else {
        return Ok(());
    };
    notify::add(
        conn,
        Note {
            member: partner.id,
            kind,
            request: Some(r.id),
            title,
            body,
        },
    )
    .await
}

/// What one batch of a sweep did with the subscriptions: payments made, and
/// "still using it?" asked.
pub struct Step {
    pub renewed: u64,
    pub asked: u64,
    /// The id the next batch begins after, if there may be one.
    pub next: Option<i64>,
}

/// Go through the subscriptions with ids after `after`, a batch of them.
pub async fn sweep(conn: &mut PgConnection, now: Timestamp, after: i64) -> Result<Step> {
    // a day ahead of the server's date, as it may be in the household; each
    // is then held to the household's own
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT r.id, r.title, r.requester_id, r.every, r.renews_on, r.renew_day, r.renew_cents,
             r.check_on, h.tz, now() AS now
         FROM requests r JOIN households h ON h.id = r.household_id
         WHERE {ACTIVE} AND least(r.renews_on, r.check_on) <= current_date + 1 AND r.id > $1
         ORDER BY r.id LIMIT $2 FOR UPDATE OF r"
    )))
    .bind(after)
    .bind(BATCH)
    .fetch_all(&mut *conn)
    .await?;
    let (mut renewed, mut asked) = (0, 0);
    for row in &rows {
        let id: i64 = row.get("id");
        let tz = TimeZone::get(&row.get::<String, _>("tz")).unwrap_or(TimeZone::UTC);
        let today = row
            .get::<jiff_sqlx::Timestamp, _>("now")
            .to_jiff()
            .to_zoned_datetime(tz.clone())
            .date();
        let every = Every::stored(row.get("every"));
        let anchor = row.get::<i32, _>("renew_day") as i8;
        let cents: i64 = row.get("renew_cents");
        let mut next = row.get::<jiff_sqlx::Date, _>("renews_on").to_jiff();
        while next <= today {
            let at = next.to_zoned_datetime(tz.clone())?.timestamp();
            sqlx::query("INSERT INTO renewals (request_id, cents, at) VALUES ($1, $2, $3)")
                .bind(id)
                .bind(cents)
                .bind(at.to_sqlx())
                .execute(&mut *conn)
                .await?;
            let data = json!({ "cents": cents, "on": next });
            requests::event(conn, id, None, "renewed", data).await?;
            next = advance(next, every, 1, anchor)?;
            renewed += 1;
        }
        sqlx::query("UPDATE requests SET renews_on = $2 WHERE id = $1")
            .bind(id)
            .bind(next.to_sqlx())
            .execute(&mut *conn)
            .await?;

        if row.get::<jiff_sqlx::Date, _>("check_on").to_jiff() > today {
            continue;
        }
        // it's about the payment that comes next, so not that one again
        let after = advance(next, every, 1, anchor)?;
        let check = next_check(every, after, anchor, today)?;
        sqlx::query("UPDATE requests SET check_due = true, check_on = $2 WHERE id = $1")
            .bind(id)
            .bind(check.to_sqlx())
            .execute(&mut *conn)
            .await?;
        notify::add_from(
            conn,
            Note {
                member: row.get("requester_id"),
                kind: "still",
                request: Some(id),
                title: format!("Still using {}?", row.get::<String, _>("title")),
                body: format!(
                    "{}. The next payment is {}.",
                    cost(cents, Some(every)),
                    next.strftime("%b %-d")
                ),
            },
            now,
            notify::by_day(now, &tz)?,
        )
        .await?;
        asked += 1;
    }
    Ok(Step {
        renewed,
        asked,
        next: next_after(&rows),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(s: &str) -> Date {
        s.parse().unwrap()
    }

    #[test]
    fn prices_say_how_often_and_what_a_year_comes_to() {
        assert_eq!(cost(1_500, None), "$15");
        assert_eq!(per(1_500, Some(Every::Month)), "$15 a month");
        assert_eq!(cost(1_500, Some(Every::Month)), "$15 a month, $180 a year");
        assert_eq!(cost(9_900, Some(Every::Year)), "$99 a year");
        assert_eq!(year_cents(1_500, Some(Every::Month)), 18_000);
        assert_eq!(year_cents(1_500, Some(Every::Year)), 1_500);
        assert_eq!(year_cents(1_500, None), 1_500);
        assert_eq!(by_year(1_500, Some(Every::Month)), "$180 a year");
        assert_eq!(by_year(1_500, None), "$15");
    }

    #[test]
    fn a_short_month_is_paid_on_its_last_day() {
        let next = |from: &str, every, n, anchor| {
            advance(day(from), every, n, anchor).unwrap().to_string()
        };
        assert_eq!(next("2027-01-31", Every::Month, 1, 31), "2027-02-28");
        // and the one after on the 31st again
        assert_eq!(next("2027-02-28", Every::Month, 1, 31), "2027-03-31");
        assert_eq!(next("2026-12-23", Every::Month, 1, 23), "2027-01-23");
        assert_eq!(next("2028-02-29", Every::Year, 1, 29), "2029-02-28");
        assert_eq!(next("2031-02-28", Every::Year, 1, 29), "2032-02-29");
    }

    #[test]
    fn a_check_comes_before_every_third_month_or_each_year() {
        let check = |every, renews: &str, today: &str| {
            let renews = day(renews);
            next_check(every, renews, renews.day(), day(today))
                .unwrap()
                .to_string()
        };
        // started Dec 23, so paid Jan 23, Feb 23, and Mar 23
        assert_eq!(
            check(Every::Month, "2027-01-23", "2026-12-23"),
            "2027-03-20"
        );
        // asked on Mar 20 about Mar 23, then about Jun 23
        assert_eq!(
            check(Every::Month, "2027-04-23", "2027-03-20"),
            "2027-06-20"
        );
        assert_eq!(check(Every::Year, "2027-12-23", "2026-12-23"), "2027-12-09");
        // too close to ask about the next one
        assert_eq!(check(Every::Year, "2027-01-02", "2026-12-23"), "2027-12-19");
    }

    #[test]
    fn a_picked_day_is_after_today_and_within_a_year() {
        let today = day("2026-12-23");
        let picked_day = |d| picked_day(d, today, NEXT_PAYMENT);
        assert_eq!(picked_day("2027-01-06").unwrap(), day("2027-01-06"));
        for bad in ["2026-12-23", "2028-01-01", "soon", ""] {
            assert_eq!(picked_day(bad).unwrap_err().code, "invalid", "{bad}");
        }
    }

    #[test]
    fn how_often_is_once_month_or_year() {
        assert_eq!(Every::asked(None).unwrap(), None);
        assert_eq!(Every::asked(Some("once")).unwrap(), None);
        assert_eq!(Every::asked(Some("month")).unwrap(), Some(Every::Month));
        assert_eq!(Every::asked(Some("year")).unwrap(), Some(Every::Year));
        assert!(Every::asked(Some("week")).is_err());
    }
}
