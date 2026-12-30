//! A no-buy (NOD-74): days in which a member means to buy nothing. What they
//! ask for in it waits until it's over, and what was approved lasts until
//! after it.

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::money::{days_text, dollars};
use crate::notify::{self, Note};
use crate::subs::today;
use crate::summary;
use crate::sweep::{next_after, BATCH};
use common::db::DbPool;
use jiff::{civil::Date, tz::TimeZone, SignedDuration, Timestamp, ToSpan};
use jiff_sqlx::ToSqlx;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{postgres::PgRow, PgConnection, Row};

/// The furthest out one may begin, and the most days it may last.
const MAX_AHEAD_DAYS: i64 = 90;
const MAX_DAYS: i64 = 366;
/// How long after it an approval that would have ended in it lasts.
const AFTER_DAYS: i64 = 7;
/// How long whoever set one can take it back.
const TAKE_BACK: SignedDuration = SignedDuration::from_mins(60);
/// How many of those that are over the page lists.
const PAST_ROWS: i64 = 6;

/// A no-buy as asked for, for each of `members`.
#[derive(Debug, Deserialize)]
pub struct Span {
    pub members: Vec<i64>,
    pub first_on: String,
    pub last_on: String,
}

/// The days of a [`Span`], checked against `today`.
fn days(first_on: &str, last_on: &str, today: Date) -> Result<(Date, Date)> {
    let day = |raw: &str, what: &str| -> Result<Date> {
        raw.trim()
            .parse()
            .map_err(|_| ApiError::invalid(format!("{what} must be a date like 2027-01-31")))
    };
    let first = day(first_on, "the first day")?;
    let last = day(last_on, "the last day")?;
    if first < today || first > today.checked_add(MAX_AHEAD_DAYS.days())? {
        return Err(ApiError::invalid(format!(
            "pick a first day from today to {MAX_AHEAD_DAYS} days from now"
        )));
    }
    if last < first {
        return Err(ApiError::invalid("the last day is before the first one"));
    }
    if last >= first.checked_add(MAX_DAYS.days())? {
        return Err(ApiError::invalid("a no-buy can last a year at most"));
    }
    Ok((first, last))
}

/// When `day` begins in `tz`.
fn midnight(day: Date, tz: &TimeZone) -> Result<Timestamp> {
    Ok(day.to_zoned_datetime(tz.clone())?.timestamp())
}

/// A row of `no_buys`, with the database's `now`.
struct NoBuy {
    id: i64,
    member: i64,
    set_by: i64,
    first_on: Date,
    last_on: Date,
    created: Timestamp,
    ended: Option<Timestamp>,
    now: Timestamp,
}

impl NoBuy {
    fn from_row(row: &PgRow) -> NoBuy {
        let at = |t: jiff_sqlx::Timestamp| t.to_jiff();
        NoBuy {
            id: row.get("id"),
            member: row.get("member_id"),
            set_by: row.get("set_by"),
            first_on: row.get::<jiff_sqlx::Date, _>("first_on").to_jiff(),
            last_on: row.get::<jiff_sqlx::Date, _>("last_on").to_jiff(),
            created: at(row.get("created")),
            ended: row.get::<Option<jiff_sqlx::Timestamp>, _>("ended").map(at),
            now: at(row.get("now")),
        }
    }

    fn today(&self, tz: &TimeZone) -> Date {
        self.now.to_zoned_datetime(tz.clone()).date()
    }

    /// When it begins: one for the day it was set on, right then.
    fn from(&self, tz: &TimeZone) -> Result<Timestamp> {
        Ok(midnight(self.first_on, tz)?.max(self.created))
    }

    /// When its last day is over.
    fn until(&self, tz: &TimeZone) -> Result<Timestamp> {
        midnight(self.last_on.checked_add(1.day())?, tz)
    }

    /// Its last day, or the one it was ended on.
    fn last(&self, tz: &TimeZone) -> Date {
        let ended = self
            .ended
            .map(|t| t.to_zoned_datetime(tz.clone()).date())
            .unwrap_or(self.last_on);
        self.last_on.min(ended)
    }

    fn length(&self, last: Date) -> i32 {
        (last - self.first_on).get_days() + 1
    }

    /// What `me` can do about it: `call_off`, as if it was never set, one
    /// that didn't begin or that they just set, or `end` their partner's.
    fn can(&self, me: &Me, tz: &TimeZone) -> Option<&'static str> {
        let set_it = self.set_by == me.id();
        let theirs = self.member != me.id();
        let begins_later = self.first_on > self.today(tz);
        if (begins_later && (theirs || set_it)) || (set_it && self.created > self.now - TAKE_BACK) {
            Some("call_off")
        } else {
            theirs.then_some("end")
        }
    }

    /// What was bought in it (NOD-39), and for how much.
    async fn bought(&self, conn: &mut PgConnection, tz: &TimeZone) -> Result<summary::Purchases> {
        let end = self.ended.unwrap_or(self.until(tz)?);
        summary::bought(conn, self.member, self.from(tz)?, end).await
    }

    async fn kept(&self, conn: &mut PgConnection, tz: &TimeZone) -> Result<i64> {
        let end = self.ended.unwrap_or(self.until(tz)?);
        summary::kept(conn, self.member, self.from(tz)?, end).await
    }

    async fn to_json(&self, conn: &mut PgConnection, me: &Me, tz: &TimeZone) -> Result<Value> {
        let (last, today) = (self.last(tz), self.today(tz));
        let bought = self.bought(conn, tz).await?;
        Ok(json!({
            "id": self.id,
            "member_id": self.member,
            "first_on": self.first_on,
            "last_on": last,
            // what is asked for from then on waits until the end
            "starts_at": self.from(tz)?,
            "ends_at": self.until(tz)?,
            "days": self.length(last),
            // which of them this is, from 1, or 0 before it begins
            "day": self.length(today.min(last)).max(0),
            "set_by_me": self.set_by == me.id(),
            "can": self.ended.is_none().then(|| self.can(me, tz)).flatten(),
            "buys": bought.count,
            "spent_cents": bought.cents,
        }))
    }
}

/// `member`'s no-buy, set or running, locked against ending it with `lock`.
async fn current(
    conn: &mut PgConnection,
    member: i64,
    tz: &TimeZone,
    lock: bool,
) -> Result<Option<NoBuy>> {
    let sql = format!(
        "SELECT n.*, now() AS now FROM no_buys n WHERE n.member_id = $1 AND n.ended IS NULL {}",
        if lock { "FOR SHARE" } else { "" }
    );
    let row = sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(member)
        .fetch_optional(&mut *conn)
        .await?;
    // one over since midnight is about to be swept
    Ok(row
        .map(|r| NoBuy::from_row(&r))
        .filter(|n| n.last_on >= n.today(tz)))
}

/// What a no-buy that is running does to what its member asks for.
pub struct Hold {
    /// What was asked for since then waits,
    pub from: Timestamp,
    /// until then,
    pub until: Timestamp,
    /// the end of this day.
    pub last_on: Date,
}

/// The [`Hold`] on `me`'s requests, if they are on a no-buy. It can't be
/// ended until the transaction is over, so nothing is left waiting for one
/// that is gone. Take it before the lock on a request, as ending it does.
pub async fn hold(conn: &mut PgConnection, me: &Me) -> Result<Option<Hold>> {
    let tz = me.time_zone();
    let Some(n) = current(conn, me.id(), &tz, true).await? else {
        return Ok(None);
    };
    if n.first_on > n.today(&tz) {
        return Ok(None);
    }
    Ok(Some(Hold {
        from: n.from(&tz)?,
        until: n.until(&tz)?,
        last_on: n.last_on,
    }))
}

/// Let `member`'s approvals, or only that of `request`, last until
/// [`AFTER_DAYS`] after their no-buy if they would end in it or before then.
/// When they end now, if there were any.
pub async fn stretch(
    conn: &mut PgConnection,
    member: i64,
    tz: &TimeZone,
    request: Option<i64>,
) -> Result<Option<Timestamp>> {
    let Some(n) = current(conn, member, tz, false).await? else {
        return Ok(None);
    };
    let ends = midnight(n.last_on.checked_add((1 + AFTER_DAYS).days())?, tz)?;
    let done = sqlx::query(
        "UPDATE requests SET own_approval_ends = approval_ends, approval_ends = $3,
             ending_notified = false
         WHERE requester_id = $1 AND state = 'approved' AND own_approval_ends IS NULL
             AND approval_ends >= $2 AND approval_ends < $3 AND ($4::bigint IS NULL OR id = $4)",
    )
    .bind(member)
    .bind(n.from(tz)?.to_sqlx())
    .bind(ends.to_sqlx())
    .bind(request)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    Ok((done > 0).then_some(ends))
}

/// Set a no-buy for `me`, their partner, or both. The ids of those set.
pub async fn set(db: &DbPool, me: &Me, span: &Span) -> Result<Vec<i64>> {
    let partner = me.partner()?;
    let tz = me.time_zone();
    let today = today(me);
    let (first, last) = days(&span.first_on, &span.last_on, today)?;
    // in the same order for both members, if they set it at once
    let mut members = span.members.clone();
    members.sort_unstable();
    members.dedup();
    if members.is_empty() {
        return Err(ApiError::invalid("pick who it's for"));
    }
    if members.iter().any(|m| *m != me.id() && *m != partner.id) {
        return Err(ApiError::not_found("member"));
    }
    let mut tx = db.begin().await?;
    let mut ids = vec![];
    for member in &members {
        let id: Option<i64> = sqlx::query_scalar(
            "INSERT INTO no_buys (member_id, set_by, first_on, last_on, begun)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (member_id) WHERE ended IS NULL DO NOTHING RETURNING id",
        )
        .bind(member)
        .bind(me.id())
        .bind(first.to_sqlx())
        .bind(last.to_sqlx())
        .bind(first <= today)
        .fetch_optional(&mut *tx)
        .await?;
        ids.push(id.ok_or_else(|| {
            ApiError::conflict(if *member == me.id() {
                "you already have a no-buy".to_string()
            } else {
                format!("{} already has a no-buy", partner.name)
            })
        })?);
        stretch(&mut tx, *member, &tz, None).await?;
    }
    let name = &me.member.name;
    let did = if first > today { "planned" } else { "started" };
    let when = span_text(first, last, today);
    let (whose, body) = if !members.contains(&partner.id) {
        (
            "",
            format!("What {name} asks for waits until it's over, unless you skip the wait."),
        )
    } else {
        (
            if members.len() > 1 {
                " for both of you"
            } else {
                " for you"
            },
            format!("What you ask for waits until it's over, unless {name} skips the wait."),
        )
    };
    notify::add(
        &mut tx,
        Note {
            member: partner.id,
            kind: "no_buy",
            request: None,
            title: format!("{name} {did} a no-buy{whose}"),
            body: format!("{when}. {body}"),
        },
    )
    .await?;
    let whose = match (members.contains(&me.id()), members.contains(&partner.id)) {
        (true, true) => "both of you",
        (true, false) => "you",
        _ => "your partner",
    };
    let did = format!("An agent set a no-buy for {whose}");
    notify::agent_did(&mut tx, me, "no_buy", did, &when).await?;
    tx.commit().await?;
    Ok(ids)
}

/// The days of a no-buy for people: `Until Jan 31`, `Jan 1 to Jan 31`.
fn span_text(first: Date, last: Date, today: Date) -> String {
    let day = |d: Date| d.strftime("%b %-d").to_string();
    match (first <= today, first == last) {
        (true, true) => "Only today".to_string(),
        (true, false) => format!("Until {}", day(last)),
        (false, true) => day(first),
        (false, false) => format!("{} to {}", day(first), day(last)),
    }
}

/// End no-buy `id`, or call it off (see [`NoBuy::can`]).
pub async fn end(db: &DbPool, me: &Me, id: i64) -> Result<()> {
    let tz = me.time_zone();
    let mut tx = db.begin().await?;
    let row = sqlx::query(
        "SELECT n.*, now() AS now FROM no_buys n JOIN members m ON m.id = n.member_id
         WHERE n.id = $1 AND m.household_id = $2 FOR UPDATE OF n",
    )
    .bind(id)
    .bind(me.household())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| ApiError::not_found("no-buy"))?;
    let n = NoBuy::from_row(&row);
    if n.ended.is_some() || n.last_on < n.today(&tz) {
        return Err(ApiError::conflict("that no-buy is over"));
    }
    let can = n
        .can(me, &tz)
        .ok_or_else(|| ApiError::forbidden("only your partner can end your no-buy"))?;
    let called_off = can == "call_off";
    sqlx::query(if called_off {
        "DELETE FROM no_buys WHERE id = $1"
    } else {
        "UPDATE no_buys SET ended = now(), begun = true WHERE id = $1"
    })
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE requests SET decide_after = own_decide_after, own_decide_after = NULL
         WHERE requester_id = $1 AND own_decide_after IS NOT NULL AND decide_after > now()",
    )
    .bind(n.member)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE requests SET own_approval_ends = NULL, ending_notified = false,
             approval_ends = CASE WHEN $2 THEN own_approval_ends
                 ELSE greatest(own_approval_ends, now() + make_interval(days => $3)) END
         WHERE requester_id = $1 AND own_approval_ends IS NOT NULL",
    )
    .bind(n.member)
    .bind(called_off)
    .bind(AFTER_DAYS as i32)
    .execute(&mut *tx)
    .await?;
    // held until later (NOD-51), of one that is gone by then
    sqlx::query(
        "DELETE FROM notifications
         WHERE member_id = $1 AND kind = 'no_buy' AND title = $2 AND hold_until IS NOT NULL",
    )
    .bind(n.member)
    .bind(BEGINS)
    .execute(&mut *tx)
    .await?;
    if let Some(partner) = &me.partner {
        let whose = if n.member == me.id() { "their" } else { "your" };
        let did = if called_off { "called off" } else { "ended" };
        let running = n.first_on <= n.today(&tz);
        notify::add(
            &mut tx,
            Note {
                member: partner.id,
                kind: "no_buy",
                request: None,
                title: format!("{} {did} {whose} no-buy", me.member.name),
                body: if running && n.member != me.id() {
                    "What you asked for in it no longer waits for it to be over.".to_string()
                } else {
                    String::new()
                },
            },
        )
        .await?;
    }
    let whose = if n.member == me.id() {
        "your"
    } else {
        "your partner's"
    };
    let did = if called_off { "called off" } else { "ended" };
    let when = span_text(n.first_on, n.last_on, n.today(&tz));
    let did = format!("An agent {did} {whose} no-buy for you");
    notify::agent_did(&mut tx, me, "no_buy", did, &when).await?;
    tx.commit().await?;
    Ok(())
}

/// `member`'s no-buy, set or running, as `me` sees it, or null without one.
pub async fn load(conn: &mut PgConnection, me: &Me, member: i64) -> Result<Value> {
    let tz = me.time_zone();
    match current(conn, member, &tz, false).await? {
        Some(n) => n.to_json(conn, me, &tz).await,
        None => Ok(Value::Null),
    }
}

/// What the page of no-buys shows: that of each member, and the household's
/// last ones that are over.
pub async fn page(db: &DbPool, me: &Me) -> Result<Value> {
    let tz = me.time_zone();
    let mut conn = db.acquire().await?;
    let rows = sqlx::query(
        "SELECT n.*, now() AS now FROM no_buys n JOIN members m ON m.id = n.member_id
         WHERE m.household_id = $1 AND n.ended IS NOT NULL
         ORDER BY n.ended DESC, n.id DESC LIMIT $2",
    )
    .bind(me.household())
    .bind(PAST_ROWS)
    .fetch_all(&mut *conn)
    .await?;
    let mut past = vec![];
    for row in &rows {
        let n = NoBuy::from_row(row);
        let mut v = n.to_json(&mut conn, me, &tz).await?;
        v["kept_cents"] = json!(n.kept(&mut conn, &tz).await?);
        v["early"] = json!(n.ended < Some(n.until(&tz)?));
        past.push(v);
    }
    let mut body = me.to_json();
    body["no_buy"] = load(&mut conn, me, me.id()).await?;
    body["partner_no_buy"] = match &me.partner {
        Some(p) => load(&mut conn, me, p.id).await?,
        None => Value::Null,
    };
    body["past"] = json!(past);
    Ok(body)
}

/// How a no-buy went, for people: `31 days, 2 purchases for $45.`
fn outcome(days: i32, buys: i64, cents: i64) -> String {
    let days = days_text(days);
    match buys {
        0 => format!("{days}, nothing bought."),
        1 => format!("{days}, 1 purchase for {}.", dollars(cents)),
        n => format!("{days}, {n} purchases for {}.", dollars(cents)),
    }
}

/// What a member hears on the first day of theirs.
const BEGINS: &str = "Your no-buy begins today";

/// Say that the no-buys of the day begin, and how those over went, a batch of
/// them with ids after `after`. The count of those, and the id the next batch
/// begins after, if there may be one.
pub async fn sweep(
    conn: &mut PgConnection,
    now: Timestamp,
    after: i64,
) -> Result<(u64, Option<i64>)> {
    // a day ahead of the server's date, as it may be in the household; each
    // is then held to the household's own
    let rows = sqlx::query(
        "SELECT n.*, now() AS now, h.tz, m.name, (SELECT p.id FROM members p
             WHERE p.household_id = m.household_id AND p.id <> m.id
                 AND p.left_at IS NULL) AS partner_id
         FROM no_buys n JOIN members m ON m.id = n.member_id
             JOIN households h ON h.id = m.household_id
         WHERE n.ended IS NULL AND n.id > $1 AND (n.last_on <= current_date
             OR (NOT n.begun AND n.first_on <= current_date + 1))
         ORDER BY n.id LIMIT $2 FOR UPDATE OF n",
    )
    .bind(after)
    .bind(BATCH)
    .fetch_all(&mut *conn)
    .await?;
    let mut changed = 0;
    for row in &rows {
        let n = NoBuy::from_row(row);
        let tz = TimeZone::get(&row.get::<String, _>("tz")).unwrap_or(TimeZone::UTC);
        let today = n.today(&tz);
        let from = notify::by_day(now, &tz)?;
        let mut notes = vec![];
        if n.last_on < today {
            sqlx::query("UPDATE no_buys SET ended = $2, begun = true WHERE id = $1")
                .bind(n.id)
                .bind(n.until(&tz)?.to_sqlx())
                .execute(&mut *conn)
                .await?;
            sqlx::query(
                "UPDATE requests SET own_approval_ends = NULL
                 WHERE requester_id = $1 AND own_approval_ends IS NOT NULL",
            )
            .bind(n.member)
            .execute(&mut *conn)
            .await?;
            let bought = n.bought(conn, &tz).await?;
            let went = outcome(n.length(n.last_on), bought.count, bought.cents);
            let mine = match n.kept(conn, &tz).await? {
                0 => went.clone(),
                kept => format!("{went} {} asked for but not spent.", dollars(kept)),
            };
            notes.push((n.member, "Your no-buy is over".to_string(), mine));
            if let Some(partner) = row.get::<Option<i64>, _>("partner_id") {
                let name: String = row.get("name");
                notes.push((partner, format!("{name}'s no-buy is over"), went));
            }
        } else if n.first_on <= today && !row.get::<bool, _>("begun") {
            sqlx::query("UPDATE no_buys SET begun = true WHERE id = $1")
                .bind(n.id)
                .execute(&mut *conn)
                .await?;
            let when = span_text(n.first_on, n.last_on, today);
            notes.push((
                n.member,
                BEGINS.to_string(),
                format!("{when}. What you ask for waits until it's over."),
            ));
        } else {
            continue;
        }
        for (member, title, body) in notes {
            let note = Note {
                member,
                kind: "no_buy",
                request: None,
                title,
                body,
            };
            notify::add_from(conn, note, now, from).await?;
        }
        changed += 1;
    }
    Ok((changed, next_after(&rows)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> Date {
        s.parse().unwrap()
    }

    #[test]
    fn days_are_from_today_to_a_while_out_and_a_year_at_most() {
        let today = d("2026-12-25");
        let ok = |a: &str, b: &str| days(a, b, today);
        assert_eq!(
            ok("2026-12-25", " 2026-12-25 ").unwrap(),
            (today, d("2026-12-25"))
        );
        assert!(ok("2027-03-25", "2027-04-01").is_ok());
        assert!(ok("2026-12-25", "2027-12-25").is_ok());
        for (a, b, says) in [
            ("2026-12-24", "2026-12-30", "from today"),
            ("2027-03-26", "2027-04-01", "from today"),
            ("2027-01-02", "2027-01-01", "before the first"),
            ("2026-12-25", "2027-12-26", "a year at most"),
            ("soon", "2027-01-01", "the first day must be a date"),
            ("2026-12-25", "", "the last day must be a date"),
        ] {
            let e = ok(a, b).unwrap_err();
            assert!(e.message.contains(says), "{a} to {b}: {}", e.message);
        }
    }

    #[test]
    fn its_days_and_how_it_went_are_said_plainly() {
        let today = d("2026-12-25");
        let text = |a: &str, b: &str| span_text(d(a), d(b), today);
        assert_eq!(text("2026-12-25", "2026-12-25"), "Only today");
        assert_eq!(text("2026-12-25", "2027-01-31"), "Until Jan 31");
        assert_eq!(text("2027-01-01", "2027-01-01"), "Jan 1");
        assert_eq!(text("2027-01-01", "2027-01-31"), "Jan 1 to Jan 31");
        assert_eq!(outcome(1, 0, 0), "1 day, nothing bought.");
        assert_eq!(outcome(31, 1, 900), "31 days, 1 purchase for $9.");
        assert_eq!(outcome(31, 3, 4_550), "31 days, 3 purchases for $45.50.");
    }

    #[test]
    fn it_runs_from_when_it_was_set_to_midnight_where_the_household_is() {
        let tz = TimeZone::get("America/New_York").unwrap();
        let mut n = NoBuy {
            id: 1,
            member: 1,
            set_by: 1,
            first_on: d("2027-03-01"),
            last_on: d("2027-03-14"),
            created: "2027-03-01T15:00:00Z".parse().unwrap(),
            ended: None,
            now: "2027-03-02T04:59:00Z".parse().unwrap(),
        };
        // still the 1st in New York
        assert_eq!(n.today(&tz), d("2027-03-01"));
        assert_eq!(n.from(&tz).unwrap(), n.created);
        // daylight time began that day
        let until: Timestamp = "2027-03-15T04:00:00Z".parse().unwrap();
        assert_eq!(n.until(&tz).unwrap(), until);
        assert_eq!(n.length(n.last(&tz)), 14);
        n.created = "2027-02-20T15:00:00Z".parse().unwrap();
        let from: Timestamp = "2027-03-01T05:00:00Z".parse().unwrap();
        assert_eq!(n.from(&tz).unwrap(), from);
        // over as its last day was, and ended early on the 5th
        n.ended = Some(until);
        assert_eq!(n.last(&tz), d("2027-03-14"));
        n.ended = Some("2027-03-06T03:00:00Z".parse().unwrap());
        assert_eq!(n.last(&tz), d("2027-03-05"));
        assert_eq!(n.length(n.last(&tz)), 5);
    }
}
