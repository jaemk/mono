//! What was bought, and when: the day of a purchase and putting it right
//! later (NOD-18, NOD-89), and small buys (NOD-20).

use crate::accounts::Me;
use crate::categories;
use crate::error::{ApiError, Result};
use crate::money::{check_price, dollars};
use crate::notify::{self, Note};
use crate::requests::{
    buyer_only, day_text, event, full, lock, not_now, text, Req, MAX_SMALL_A_DAY, MAX_TITLE_CHARS,
};
use crate::rules;
use crate::wants;
use axum::http::StatusCode;
use common::db::DbPool;
use jiff::{civil::Date, tz::TimeZone, Timestamp, ToSpan};
use jiff_sqlx::ToSqlx;
use serde::Deserialize;
use serde_json::{Map, Value};
use sqlx::Row;

/// How many days ago a small buy may have been bought when it's logged, or
/// moved to another day (NOD-20).
pub const SMALL_DAYS: i64 = 31;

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
    // not before it was asked for on that day
    Ok(moment(raw, day_of(r.asked_at, &tz), now, &tz)?.max(r.asked_at))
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
        said.push(format!("{}, not {}.", dollars(cents), dollars(was)));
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
    if let Some(partner) = &me.partner {
        let approved = r.approved_cents.filter(|_| r.requester_id == me.id());
        if let Some(approved) = approved.filter(|_| cents != was) {
            let rules = rules::load(&mut tx, me.id()).await?;
            if !rules.within_slack(approved, cents) {
                said.push(format!("You approved {}.", dollars(approved)));
            }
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

/// When a small buy was bought, for the day picked in `raw`, if one is.
fn small_at(me: &Me, raw: Option<&str>) -> Result<Option<Timestamp>> {
    let Some(raw) = raw.filter(|d| !d.trim().is_empty()) else {
        return Ok(None);
    };
    let (now, tz) = (Timestamp::now(), me.time_zone());
    let first = day_of(now, &tz).checked_sub(SMALL_DAYS.days())?;
    moment(raw, first, now, &tz).map(Some)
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
    let at = small_at(me, s.on.as_deref())?;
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
    .bind(SMALL_DAYS as i32 + 3)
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
    let at = small_at(me, day)?;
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
