//! What was bought, and when: the day of a purchase and putting it right
//! later (NOD-18, NOD-89), what was bought without asking (NOD-91) or already
//! subscribed to (NOD-92), and small buys (NOD-20).

use crate::accounts::{self, Me};
use crate::categories;
use crate::error::{ApiError, Result};
use crate::money::{check_price, dollars};
use crate::notify::{self, Note};
use crate::requests::{
    buyer_only, check_link, day_text, event, full, lock, not_now, room_today, text, too_late,
    with_note, Clean, Req, MAX_SMALL_A_DAY, MAX_TITLE_CHARS, MAX_WHY_CHARS, SAME_ASK_MINUTES,
    UNBUY_HOURS,
};
use crate::rules;
use crate::split;
use crate::subs::{self, cost, Every};
use crate::surprise;
use crate::wants;
use axum::http::StatusCode;
use common::db::DbPool;
use jiff::{civil::Date, tz::TimeZone, Timestamp, ToSpan};
use jiff_sqlx::ToSqlx;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sqlx::{PgConnection, Row};

/// How many days ago a small buy (NOD-20), or something bought without asking
/// (NOD-91), may have been bought when it's logged or moved to another day.
pub const LOG_DAYS: i64 = 31;

fn day_of(at: Timestamp, tz: &TimeZone) -> Date {
    at.to_zoned_datetime(tz.clone()).date()
}

/// The moment kept for what was bought on the day `raw`, one from `first` to
/// the day of `now`: `now` if it's that day, and noon of an earlier one.
fn moment(raw: &str, first: Date, now: Timestamp, tz: &TimeZone) -> Result<Timestamp> {
    let day: Date = raw
        .trim()
        .parse()
        .map_err(|_| ApiError::invalid("the day it was bought must be a date like 2027-01-31"))?;
    let today = day_of(now, tz);
    if day > today {
        return Err(ApiError::invalid(
            "the day it was bought can't be after today",
        ));
    }
    if day < first {
        return Err(ApiError::invalid(format!(
            "the day it was bought can be from {} on",
            first.strftime("%b %-d")
        )));
    }
    if day == today {
        return Ok(now);
    }
    Ok(day
        .at(12, 0, 0, 0)
        .to_zoned_datetime(tz.clone())?
        .timestamp())
}

/// When `r` was bought, for the day picked in `raw`: from the one it was asked
/// on until today. Now, without one.
pub fn bought_at(me: &Me, r: &Req, raw: Option<&str>) -> Result<Timestamp> {
    let now = Timestamp::now();
    let Some(raw) = raw.filter(|d| !d.trim().is_empty()) else {
        return Ok(now);
    };
    if r.every.is_some() {
        return Err(ApiError::invalid(
            "a subscription starts today, or on the day of its first payment",
        ));
    }
    let tz = me.time_zone();
    let asked = day_of(r.asked_at, &tz);
    if r.unasked {
        // as far back as when it was recorded
        return moment(raw, asked.checked_sub(LOG_DAYS.days())?, now, &tz);
    }
    // not before it was asked for on that day
    Ok(moment(raw, asked, now, &tz)?.max(r.asked_at))
}

/// The day of `at` when it isn't today, for the history to say.
pub fn earlier_day(me: &Me, at: Timestamp) -> Option<Date> {
    let tz = me.time_zone();
    let day = day_of(at, &tz);
    (day < day_of(Timestamp::now(), &tz)).then_some(day)
}

/// What a purchase cost and the day it was bought, put right. What isn't given
/// stays as it is.
#[derive(Debug, Default, Deserialize)]
pub struct Correction {
    #[serde(default)]
    pub actual_cents: Option<i64>,
    /// `YYYY-MM-DD`.
    #[serde(default)]
    pub bought_on: Option<String>,
}

/// Put right what a purchase cost, or the day it was bought (NOD-89). It is up
/// to whoever paid, and any price will do, as it says what was paid. The other
/// member is told, and that it is over what they approved if it is by more
/// than the price slack.
pub async fn correct(db: &DbPool, me: &Me, id: i64, c: &Correction) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    buyer_only(&r, me)?;
    if !r.is(&["bought"]) {
        return Err(not_now(&r));
    }
    if r.every.is_some() {
        return Err(ApiError::conflict(
            "change what the next payment of a subscription is instead",
        ));
    }
    let row = sqlx::query(
        "SELECT bought_at, coalesce(actual_cents, price_cents) AS cents FROM requests WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    let tz = me.time_zone();
    let was_at = row.get::<jiff_sqlx::Timestamp, _>("bought_at").to_jiff();
    let (was_on, was) = (day_of(was_at, &tz), row.get::<i64, _>("cents"));
    let cents = check_price(c.actual_cents.unwrap_or(was), "actual price")?;
    let at = match c.bought_on.as_deref().map(str::trim) {
        Some(d) if !d.is_empty() && d != was_on.to_string() => bought_at(me, &r, Some(d))?,
        _ => was_at,
    };
    let on = day_of(at, &tz);
    let mut data = Map::new();
    let mut said = vec![];
    if cents != was {
        data.insert("from_cents".into(), was.into());
        data.insert("actual_cents".into(), cents.into());
        let part = split::yours(cents, None, r.own_share);
        said.push(format!("{}{part}, not {}.", dollars(cents), dollars(was)));
    }
    if on != was_on {
        data.insert("from_day".into(), was_on.to_string().into());
        data.insert("day".into(), on.to_string().into());
        said.push(format!(
            "Bought {}, not {}.",
            day_text(at, &tz),
            day_text(was_at, &tz)
        ));
    }
    if said.is_empty() {
        return Ok(());
    }
    // `ended_at` stays the moment it was marked bought
    sqlx::query("UPDATE requests SET bought_at = $2, actual_cents = $3 WHERE id = $1")
        .bind(id)
        .bind(at.to_sqlx())
        .bind(cents)
        .execute(&mut *tx)
        .await?;
    event(&mut tx, id, Some(me), "corrected", Value::Object(data)).await?;
    let rules = rules::load(&mut tx, me.id()).await?;
    let over = cents != was && r.requester_id == me.id() && r.costs_too_much(&rules, cents);
    // what they weren't asked to approve they hear of if it cost more than that
    // goes for, before or now
    let too_much = over || r.costs_too_much(&rules, was);
    let partner = me.partner.as_ref();
    if let Some(partner) = r.told(me).or(partner.filter(|_| too_much)) {
        if let Some(approved) = r.approved_cents.filter(|_| over) {
            said.push(if r.auto_approved {
                let most = dollars(rules.ask_over_cents);
                format!("It wasn't asked for, as {most} or under needs no approval.")
            } else {
                format!("You approved {}.", dollars(approved))
            });
        }
        let title = if cents != was {
            format!("{} corrected what {} cost", me.member.name, r.title)
        } else {
            format!("{} corrected when {} was bought", me.member.name, r.title)
        };
        notify::add(
            &mut tx,
            Note {
                member: partner.id,
                kind: "corrected",
                request: Some(id),
                title,
                body: said.join(" "),
            },
        )
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Something bought without asking for it (NOD-91), or with `every`, a
/// subscription they already had (NOD-92).
#[derive(Debug, Deserialize)]
pub struct Record {
    /// As in [`crate::requests::Draft`].
    #[serde(alias = "hidden_title")]
    pub title: String,
    pub price_cents: i64,
    #[serde(default)]
    pub every: Option<String>,
    pub category: String,
    #[serde(default)]
    pub link: Option<String>,
    #[serde(default)]
    pub why: Option<String>,
    /// The day it was bought, `YYYY-MM-DD`, when that isn't today.
    #[serde(default)]
    pub bought_on: Option<String>,
    /// The next payment of a subscription, `YYYY-MM-DD`.
    #[serde(default)]
    pub next_on: Option<String>,
    /// The day from which the partner sees what it is, `YYYY-MM-DD`, for a
    /// gift to them (NOD-94).
    #[serde(default)]
    pub hidden_until: Option<String>,
}

/// Record something bought without asking for it, or a subscription they
/// already had, and tell the partner. It takes `want` off the list of what
/// they want if it was from there (NOD-65). Returns its id, or that of the same
/// one recorded moments ago.
pub async fn record(db: &DbPool, me: &Me, p: &Record, want: Option<i64>) -> Result<i64> {
    let mut d = Clean {
        title: text(&p.title, "title", 1, MAX_TITLE_CHARS, false)?,
        price_cents: check_price(p.price_cents, "price")?,
        every: Every::asked(p.every.as_deref())?,
        category: String::new(),
        link: check_link(p.link.as_deref())?,
        why: text(
            p.why.as_deref().unwrap_or(""),
            "why",
            0,
            MAX_WHY_CHARS,
            true,
        )?,
        replaces: None,
        use_freq: String::new(),
        checked: String::new(),
        items: vec![],
        offer_ends: None,
        hidden_until: surprise::day(me, p.hidden_until.as_deref())?,
        own_share: None,
    };
    surprise::check(me, &d, want)?;
    let (price, every) = (d.price_cents, d.every);
    fn day(raw: &Option<String>) -> Option<&str> {
        raw.as_deref().filter(|d| !d.trim().is_empty())
    }
    let (at, next) = match (every, day(&p.bought_on), day(&p.next_on)) {
        (None, on, None) => (lately(me, on)?.unwrap_or_else(Timestamp::now), None),
        (Some(every), None, Some(next)) => {
            (Timestamp::now(), Some((every, subs::next_day(me, next)?)))
        }
        (None, ..) => {
            return Err(ApiError::invalid("only a subscription has a next payment"));
        }
        (Some(_), ..) => {
            return Err(ApiError::invalid(
                "say when the subscription's next payment is, not when it was bought",
            ));
        }
    };
    let next_on = next.map(|(_, day)| day);

    let mut tx = db.begin().await?;
    // one at a time, so a second try waits to see the first
    accounts::take_turn(&mut tx, me).await?;
    d.category = categories::pick(&mut tx, me.id(), &p.category, None).await?;
    let (shown, hidden) = surprise::split(&d);
    let hidden_until = d.hidden_until.map(|d| d.to_sqlx());
    let tz = me.time_zone();
    let just = sqlx::query(
        "SELECT id, bought_at, renews_on FROM requests
         WHERE requester_id = $1 AND unasked AND state = 'bought'
             AND asked_at > now() - make_interval(mins => $2)
             AND title = $3 AND price_cents = $4 AND category = $5 AND why = $6
             AND link IS NOT DISTINCT FROM $7 AND every IS NOT DISTINCT FROM $8
             AND hidden IS NOT DISTINCT FROM $9 AND hidden_until IS NOT DISTINCT FROM $10
         ORDER BY id DESC",
    )
    .bind(me.id())
    .bind(SAME_ASK_MINUTES)
    .bind(&shown.title)
    .bind(price)
    .bind(&shown.category)
    .bind(&shown.why)
    .bind(&shown.link)
    .bind(every.map(Every::as_str))
    .bind(&hidden)
    .bind(hidden_until)
    .fetch_all(&mut *tx)
    .await?;
    if let Some(same) = just.iter().find(|r| {
        let was = r.get::<jiff_sqlx::Timestamp, _>("bought_at").to_jiff();
        let paid = r.get::<Option<jiff_sqlx::Date>, _>("renews_on");
        day_of(was, &tz) == day_of(at, &tz) && paid.map(|d| d.to_jiff()) == next_on
    }) {
        return Ok(same.get("id"));
    }
    let ask_over = rules::load(&mut tx, me.id()).await?.ask_over_cents;
    if every.is_none() && price <= ask_over {
        return Err(small(&d, ask_over));
    }
    room_today(&mut tx, me).await?;
    let told = match d.hidden_until {
        Some(until) => surprise::near(me, until)?,
        None => false,
    };
    // what they already had was paid for before, and counts from here on
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO requests (household_id, requester_id, title, price_cents, category, link,
             why, use_freq, checked_used, state, decide_after, every, unasked, bought_at, ended_at,
             actual_cents, hidden, hidden_until, hidden_told, worth_dismissed, worth_notified)
         VALUES ($1, $2, $3, $4, $5, $6, $7, '', '', 'bought', now(), $8, true, $9, now(), $10,
             $11, $12, $13, $11 IS NOT NULL, $11 IS NOT NULL)
         RETURNING id",
    )
    .bind(me.household())
    .bind(me.id())
    .bind(&shown.title)
    .bind(price)
    .bind(&shown.category)
    .bind(&shown.link)
    .bind(&shown.why)
    .bind(every.map(Every::as_str))
    .bind(at.to_sqlx())
    .bind(if every.is_some() { 0 } else { price })
    .bind(&hidden)
    .bind(hidden_until)
    .bind(told)
    .fetch_one(&mut *tx)
    .await?;
    if let Some((every, day)) = next {
        subs::carry_on(&mut tx, me, id, every, price, day).await?;
    }
    if let Some(want) = want {
        // got as a gift too, as in `requests::create`
        if wants::take(&mut tx, me, want).await? {
            sqlx::query("UPDATE requests SET gift = true WHERE id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
    }
    let on = earlier_day(me, at);
    event(
        &mut tx,
        id,
        Some(me),
        "recorded",
        json!({ "price_cents": price, "every": every, "on": on, "next_on": next_on,
                "hidden_until": d.hidden_until }),
    )
    .await?;
    if let Some(partner) = &me.partner {
        let title = d.said();
        let (title, body) = match next_on {
            None => (
                format!("{} bought {title} without asking", me.member.name),
                match on {
                    Some(_) => format!("{}, {}.", dollars(price), day_text(at, &tz)),
                    None => format!("{}.", dollars(price)),
                },
            ),
            Some(day) => (
                format!("{} added {title} to their subscriptions", me.member.name),
                format!(
                    "They already had it. {}. The next payment is {}.",
                    cost(price, every),
                    day.strftime("%b %-d")
                ),
            ),
        };
        notify::add(
            &mut tx,
            Note {
                member: partner.id,
                kind: "recorded",
                request: Some(id),
                title,
                body: with_note(body, Some(shown.why.as_str()).filter(|w| !w.is_empty())),
            },
        )
        .await?;
    }
    tx.commit().await?;
    Ok(id)
}

/// Take back recording `r`, within [`UNBUY_HOURS`]. It was never asked for, so
/// there is nothing it goes back to being, and it is removed. The partner is
/// told, unless they are yet to be told of it (NOD-88), which then never is.
pub async fn unrecord(conn: &mut PgConnection, me: &Me, r: &Req) -> Result<()> {
    let held: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM notifications
             WHERE request_id = $1 AND kind = 'recorded' AND hold_until IS NOT NULL)",
    )
    .bind(r.id)
    .fetch_one(&mut *conn)
    .await?;
    let gone = sqlx::query(
        "DELETE FROM requests WHERE id = $1 AND ended_at > now() - make_interval(hours => $2)",
    )
    .bind(r.id)
    .bind(UNBUY_HOURS)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if gone == 0 {
        return Err(too_late(r));
    }
    let Some(partner) = me.partner.as_ref().filter(|_| !held) else {
        return Ok(());
    };
    let (title, body) = if r.every.is_some() {
        (
            format!("{} doesn't have {} after all", me.member.name, r.title),
            "It's off their subscriptions.",
        )
    } else {
        (
            format!("{} hasn't bought {} after all", me.member.name, r.title),
            "It was marked as bought without asking.",
        )
    };
    notify::add(
        conn,
        Note {
            member: partner.id,
            kind: "not_bought",
            request: None,
            title,
            body: body.to_string(),
        },
    )
    .await
}

/// A small buy as logged (NOD-20).
#[derive(Debug, Deserialize)]
pub struct SmallBuy {
    pub title: String,
    pub price_cents: i64,
    pub category: String,
    /// The day it was bought, `YYYY-MM-DD`, when that isn't today.
    #[serde(default)]
    pub on: Option<String>,
}

/// What to change of a small buy. What isn't given stays as it is.
#[derive(Debug, Default, Deserialize)]
pub struct SmallEdit {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub price_cents: Option<i64>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub on: Option<String>,
}

/// When something not asked for was bought, for the day picked in `raw`, if
/// one is.
fn lately(me: &Me, raw: Option<&str>) -> Result<Option<Timestamp>> {
    let Some(raw) = raw.filter(|d| !d.trim().is_empty()) else {
        return Ok(None);
    };
    let (now, tz) = (Timestamp::now(), me.time_zone());
    let first = day_of(now, &tz).checked_sub(LOG_DAYS.days())?;
    moment(raw, first, now, &tz).map(Some)
}

/// `400 small` for something bought without asking, at a price that didn't need
/// it, so it's a small buy (NOD-20). Those can be seen, so a gift is one once
/// it's given (NOD-94).
fn small(d: &Clean, ask_over: i64) -> ApiError {
    let given = match d.hidden_until {
        Some(_) => " once you've given it, as your partner can see those",
        None => "",
    };
    ApiError::new(
        StatusCode::BAD_REQUEST,
        "small",
        format!(
            "{} or under needs no request; log it as a small buy{given}",
            dollars(ask_over)
        ),
    )
}

/// `400 over` for a small buy that has to be asked for.
fn over(ask_over: i64) -> ApiError {
    ApiError::new(
        StatusCode::BAD_REQUEST,
        "over",
        format!("over {}, ask for it", dollars(ask_over)),
    )
}

/// Log a small buy, which takes `want` off the list of what they want if it
/// was bought from there (NOD-65).
pub async fn log_small(db: &DbPool, me: &Me, s: &SmallBuy, want: Option<i64>) -> Result<i64> {
    let title = text(&s.title, "title", 1, MAX_TITLE_CHARS, false)?;
    let price = check_price(s.price_cents, "price")?;
    let at = lately(me, s.on.as_deref())?;
    let mut tx = db.begin().await?;
    let category = categories::pick(&mut tx, me.id(), &s.category, None).await?;
    let rules = rules::load(&mut tx, me.id()).await?;
    if price > rules.ask_over_cents {
        return Err(over(rules.ask_over_cents));
    }
    // by when they were logged, which can be a while after they were bought
    let today: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM small_buys WHERE member_id = $1
             AND logged > now() - interval '1 day' AND at > now() - make_interval(days => $2)",
    )
    .bind(me.id())
    .bind(LOG_DAYS as i32 + 3)
    .fetch_one(&mut *tx)
    .await?;
    if today >= MAX_SMALL_A_DAY {
        return Err(full(
            "you've logged a lot since yesterday; try again tomorrow",
        ));
    }
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO small_buys (member_id, title, price_cents, category, at)
         VALUES ($1, $2, $3, $4, coalesce($5, now())) RETURNING id",
    )
    .bind(me.id())
    .bind(&title)
    .bind(price)
    .bind(&category)
    .bind(at.map(|at| at.to_sqlx()))
    .fetch_one(&mut *tx)
    .await?;
    if let Some(want) = want {
        wants::take(&mut tx, me, want).await?;
    }
    tx.commit().await?;
    Ok(id)
}

/// Change a small buy. The price, category, and day it has will do, whatever
/// the rules, the list, and the date became.
pub async fn edit_small(db: &DbPool, me: &Me, id: i64, s: &SmallEdit) -> Result<()> {
    let mut tx = db.begin().await?;
    let row = sqlx::query(
        "SELECT title, price_cents, category, at FROM small_buys
         WHERE id = $1 AND member_id = $2 FOR UPDATE",
    )
    .bind(id)
    .bind(me.id())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| ApiError::not_found("small buy"))?;
    let (title, category): (&str, &str) = (row.get("title"), row.get("category"));
    let title = s.title.as_deref().unwrap_or(title);
    let title = text(title, "title", 1, MAX_TITLE_CHARS, false)?;
    let picked = s.category.as_deref().unwrap_or(category);
    let category = categories::pick(&mut tx, me.id(), picked, Some(category)).await?;
    let was: i64 = row.get("price_cents");
    let price = check_price(s.price_cents.unwrap_or(was), "price")?;
    let ask_over = rules::load(&mut tx, me.id()).await?.ask_over_cents;
    if price > ask_over.max(was) {
        return Err(over(ask_over));
    }
    let was_at = row.get::<jiff_sqlx::Timestamp, _>("at").to_jiff();
    let was_on = day_of(was_at, &me.time_zone()).to_string();
    let day = s.on.as_deref().filter(|d| d.trim() != was_on);
    let at = lately(me, day)?;
    sqlx::query(
        "UPDATE small_buys SET title = $2, price_cents = $3, category = $4, at = $5 WHERE id = $1",
    )
    .bind(id)
    .bind(&title)
    .bind(price)
    .bind(&category)
    .bind(at.unwrap_or(was_at).to_sqlx())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn remove_small(db: &DbPool, me: &Me, id: i64) -> Result<()> {
    let n = sqlx::query("DELETE FROM small_buys WHERE id = $1 AND member_id = $2")
        .bind(id)
        .bind(me.id())
        .execute(db)
        .await?
        .rows_affected();
    if n == 0 {
        return Err(ApiError::not_found("small buy"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_day_bought_is_kept_as_noon_there_and_today_as_now() {
        let tz = TimeZone::get("America/New_York").unwrap();
        // still the 29th in New York
        let now: Timestamp = "2026-12-30T03:00:00Z".parse().unwrap();
        let first: Date = "2026-12-20".parse().unwrap();
        let at = |raw: &str| moment(raw, first, now, &tz);
        assert_eq!(at("2026-12-29").unwrap(), now);
        assert_eq!(
            at(" 2026-12-20 ").unwrap(),
            "2026-12-20T17:00:00Z".parse().unwrap()
        );
        assert_eq!(
            at("2026-12-30").unwrap_err().message,
            "the day it was bought can't be after today"
        );
        assert_eq!(
            at("2026-12-19").unwrap_err().message,
            "the day it was bought can be from Dec 20 on"
        );
        assert_eq!(at("yesterday").unwrap_err().code, "invalid");
    }
}
