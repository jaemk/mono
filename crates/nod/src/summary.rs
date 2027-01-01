//! What the pages show: the home tabs, history, stats, and gift ideas, with
//! the allowance and kept money (NOD-22, NOD-23, NOD-25, NOD-31, NOD-32,
//! NOD-36).

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::goals;
use crate::money::dollars;
use crate::no_buy;
use crate::requests::{decided_by, parked_until, REQUEST_JSON, UNBUY_HOURS};
use crate::rules::{self, Period};
use crate::split::{other_part, own_part, part_of};
use crate::subs;
use crate::uses;
use crate::wants;
use common::db::DbPool;
use jiff::{civil::Date, tz::TimeZone, Timestamp, ToSpan};
use jiff_sqlx::ToSqlx;
use serde_json::{json, Value};
use sqlx::PgConnection;

/// Days after buying that "worth it?" is asked (NOD-24).
pub const WORTH_DAYS: i32 = 30;
/// Days a no stays listed under what was decided lately, for the approver
/// (NOD-32) and the requester (NOD-31).
const DECIDED_DAYS: i32 = 7;
/// How long after there are two of them someone counts as new (NOD-71).
const START_DAYS: i32 = 14;
/// Rows the history page lists of each kind to start with, and the most it
/// can be asked for (NOD-63).
pub const HISTORY_ROWS: i64 = 100;
pub const MAX_HISTORY_ROWS: i64 = 2_000;
/// The most requests listed as gift ideas (NOD-25), the latest ones.
const MAX_GIFT_ROWS: i64 = 200;
const MAX_FIND_WORDS: usize = 10;
/// How far back small buys logged more than once are looked for, and how
/// many the ask form offers (NOD-53).
const OFTEN_DAYS: i32 = 90;
const OFTEN_ROWS: i64 = 4;
/// Months the stats page covers (NOD-36).
pub const STATS_MONTHS: i32 = 12;

/// The start of the month holding `now` in `tz`, and of the month after.
pub fn month_bounds(now: Timestamp, tz: &TimeZone) -> Result<(Timestamp, Timestamp)> {
    let first = now.to_zoned_datetime(tz.clone()).date().first_of_month();
    let start = first.to_zoned_datetime(tz.clone())?.timestamp();
    let end = first
        .checked_add(1.month())?
        .to_zoned_datetime(tz.clone())?
        .timestamp();
    Ok((start, end))
}

/// The start of the year holding `now` in `tz`, and of the year after.
pub fn year_bounds(now: Timestamp, tz: &TimeZone) -> Result<(Timestamp, Timestamp)> {
    let year = now.to_zoned_datetime(tz.clone()).date().year();
    let start = Date::new(year, 1, 1)?
        .to_zoned_datetime(tz.clone())?
        .timestamp();
    let end = Date::new(year + 1, 1, 1)?
        .to_zoned_datetime(tz.clone())?
        .timestamp();
    Ok((start, end))
}

/// The start of the week holding `now` in `tz`, a Monday, and of the week
/// after.
pub fn week_bounds(now: Timestamp, tz: &TimeZone) -> Result<(Timestamp, Timestamp)> {
    let today = now.to_zoned_datetime(tz.clone()).date();
    let monday = today.checked_sub(i64::from(today.weekday().to_monday_zero_offset()).days())?;
    let start = monday.to_zoned_datetime(tz.clone())?.timestamp();
    let end = monday
        .checked_add(1.week())?
        .to_zoned_datetime(tz.clone())?
        .timestamp();
    Ok((start, end))
}

/// A member's purchase limit, how many they made in its period so far, and
/// how many more are approved (`open`), or null with none set (NOD-39).
pub async fn buys(conn: &mut PgConnection, member: i64, me: &Me) -> Result<Value> {
    let Some(limit) = rules::load(conn, member).await?.buy_limit else {
        return Ok(Value::Null);
    };
    let (tz, now) = (me.time_zone(), Timestamp::now());
    let (start, end) = match limit.period {
        Period::Week => week_bounds(now, &tz)?,
        Period::Month => month_bounds(now, &tz)?,
        Period::Year => year_bounds(now, &tz)?,
    };
    let bought = bought(conn, member, start, end).await?.count;
    let open: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM requests r
         WHERE (r.requester_id = $1 OR r.sharer_id = $1) AND r.state = 'approved'",
    )
    .bind(member)
    .fetch_one(&mut *conn)
    .await?;
    Ok(json!({ "count": limit.count, "period": limit.period, "bought": bought, "open": open }))
}

/// The SQL for each payment made: a bought request at its actual price, a
/// subscription's renewals (NOD-55), and small buys. It is by who paid: the
/// rating of a request bought for its requester (NOD-59) is theirs, in a row
/// that cost them nothing. `id` is of the request, or of the small buy, and
/// `asker` whose request it is. `unasked` is what was recorded without asking
/// for it (NOD-91), and a subscription they already had is in a row that cost
/// nothing too (NOD-92). `own_title` is what `asker` calls it, which for a gift
/// isn't what their partner sees (NOD-94). What two split is in a row for each
/// with their part of it, and there `whole` is all that was paid (NOD-99).
const PAID_SQL: &str = concat!(
    "(
    SELECT coalesce(r.buyer_id, r.requester_id) AS member_id, 'bought' AS kind, ",
    own_part!("r", "r.actual_cents"),
    " AS cents, r.bought_at AS at, r.category, r.every IS NOT NULL AS sub,
        CASE WHEN r.buyer_id IS NULL THEN r.worth_rating END AS rating,
        r.id, r.title, r.requester_id AS asker, r.unasked,
        coalesce(r.hidden->>'title', r.title) AS own_title,
        CASE WHEN r.own_share IS NOT NULL THEN r.actual_cents END AS whole
    FROM requests r WHERE r.state = 'bought'
    UNION ALL
    SELECT r.sharer_id, 'bought', ",
    other_part!("r", "r.actual_cents"),
    ", r.bought_at, r.category, r.every IS NOT NULL, NULL, r.id, r.title, r.requester_id,
        false, r.title, r.actual_cents
    FROM requests r WHERE r.state = 'bought' AND r.sharer_id IS NOT NULL
    UNION ALL
    SELECT requester_id, 'rated', 0, bought_at, category, false, worth_rating, id, title, requester_id,
        false, title, NULL
    FROM requests WHERE state = 'bought' AND buyer_id IS NOT NULL AND worth_rating IS NOT NULL
    UNION ALL
    SELECT r.requester_id, 'renewal', ",
    own_part!("r", "p.cents"),
    ", p.at, r.category, true, NULL, r.id, r.title, r.requester_id,
        false, r.title, CASE WHEN r.own_share IS NOT NULL THEN p.cents END
    FROM renewals p JOIN requests r ON r.id = p.request_id AND r.state = 'bought'
    WHERE NOT p.voided
    UNION ALL
    SELECT r.sharer_id, 'renewal', ",
    other_part!("r", "p.cents"),
    ", p.at, r.category, true, NULL, r.id, r.title, r.requester_id, false, r.title, p.cents
    FROM renewals p JOIN requests r ON r.id = p.request_id AND r.state = 'bought'
    WHERE NOT p.voided AND r.sharer_id IS NOT NULL
    UNION ALL
    SELECT member_id, 'small', price_cents, at, category, false, NULL, id, title, member_id, false,
        title, NULL
    FROM small_buys
)"
);

/// What `member` paid from `start` to `end` (NOD-22), and how much of it was
/// for subscriptions.
pub async fn spent(
    conn: &mut PgConnection,
    member: i64,
    start: Timestamp,
    end: Timestamp,
) -> Result<(i64, i64)> {
    let cents = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT coalesce(sum(x.cents), 0)::bigint,
             coalesce(sum(x.cents) FILTER (WHERE x.sub), 0)::bigint
         FROM {PAID_SQL} x WHERE x.member_id = $1 AND x.at >= $2 AND x.at < $3"
    )))
    .bind(member)
    .bind(start.to_sqlx())
    .bind(end.to_sqlx())
    .fetch_one(&mut *conn)
    .await?;
    Ok(cents)
}

/// Purchases made in some time (NOD-39), without what subscriptions renewed
/// at, or the ones they already had.
pub struct Purchases {
    pub count: i64,
    /// How many of them weren't asked for and should have been (NOD-91).
    pub unasked: i64,
    pub cents: i64,
}

/// What `member` bought from `start` to `end`.
pub async fn bought(
    conn: &mut PgConnection,
    member: i64,
    start: Timestamp,
    end: Timestamp,
) -> Result<Purchases> {
    let (count, unasked, cents) = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT count(*), count(*) FILTER (WHERE x.unasked), coalesce(sum(x.cents), 0)::bigint
         FROM {PAID_SQL} x WHERE x.member_id = $1 AND x.at >= $2 AND x.at < $3
             AND x.kind IN ('bought', 'small') AND NOT (x.unasked AND x.sub)"
    )))
    .bind(member)
    .bind(start.to_sqlx())
    .bind(end.to_sqlx())
    .fetch_one(&mut *conn)
    .await?;
    Ok(Purchases {
        count,
        unasked,
        cents,
    })
}

/// The SQL for kept money (NOD-23): ended refused, withdrawn, and expired
/// requests that are the last of their chain, an expired one at its
/// approved amount, and returned ones at what they cost, but for what was
/// never asked for (NOD-91). A subscription counts as a year of it (NOD-54).
/// What was split counts for each at their part of it, and `whole` is all of it
/// (NOD-99). `$1` is the member, `$2` and `$3` the span of ending.
const KEPT_SQL: &str = concat!(
    "(
    SELECT r.id, r.title, coalesce(r.hidden->>'title', r.title) AS own_title, r.category,
        r.state, r.every, r.ended_at AS at, r.requester_id AS asker, ",
    part_of!("$1", "r", "r.a_year"),
    " AS cents, CASE WHEN r.own_share IS NOT NULL THEN r.a_year END AS whole
    FROM (SELECT q.*, CASE q.state
                WHEN 'expired' THEN coalesce(q.approved_cents, q.price_cents)
                WHEN 'returned' THEN coalesce(q.actual_cents, q.price_cents)
                ELSE q.price_cents END * CASE q.every WHEN 'month' THEN 12 ELSE 1 END AS a_year
          FROM requests q
          WHERE (q.requester_id = $1 OR q.sharer_id = $1)
              AND q.state IN ('refused', 'withdrawn', 'expired', 'returned')
              AND q.ended_at >= $2 AND q.ended_at < $3 AND NOT q.unasked
              AND NOT EXISTS (SELECT 1 FROM requests n WHERE n.prior_id = q.id)) r
)"
);

pub async fn kept(
    conn: &mut PgConnection,
    member: i64,
    start: Timestamp,
    end: Timestamp,
) -> Result<i64> {
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT coalesce(sum(x.cents), 0)::bigint FROM {KEPT_SQL} x"
    )))
    .bind(member)
    .bind(start.to_sqlx())
    .bind(end.to_sqlx())
    .fetch_one(&mut *conn)
    .await?)
}

/// What a member did from `start` to `end`, for the monthly recap (NOD-50).
#[derive(Debug, Default, PartialEq)]
pub struct Recap {
    pub spent_cents: i64,
    /// How much of it went to subscriptions (NOD-55).
    pub subs_cents: i64,
    /// Requests bought and small buys logged.
    pub buys: i64,
    /// How many of them were bought without asking (NOD-91).
    pub unasked: i64,
    pub kept_cents: i64,
    /// How many purchases were rated, and their average.
    pub rated: i64,
    pub rated_avg: Option<f64>,
}

pub async fn recap(
    conn: &mut PgConnection,
    member: i64,
    start: Timestamp,
    end: Timestamp,
) -> Result<Recap> {
    let (rated, rated_avg): (i64, Option<f64>) = sqlx::query_as(
        "SELECT count(*), round(avg(r.worth_rating), 1)::float8
         FROM requests r
         -- a rating changed since counts once, when it was first given
         JOIN LATERAL (SELECT min(at) AS at FROM request_events
                       WHERE request_id = r.id AND kind = 'worth') e ON true
         WHERE r.requester_id = $1 AND r.state = 'bought' AND r.worth_rating IS NOT NULL
             AND e.at >= $2 AND e.at < $3",
    )
    .bind(member)
    .bind(start.to_sqlx())
    .bind(end.to_sqlx())
    .fetch_one(&mut *conn)
    .await?;
    let (spent_cents, subs_cents) = spent(conn, member, start, end).await?;
    let bought = bought(conn, member, start, end).await?;
    Ok(Recap {
        spent_cents,
        subs_cents,
        buys: bought.count,
        unasked: bought.unasked,
        kept_cents: kept(conn, member, start, end).await?,
        rated,
        rated_avg,
    })
}

impl Recap {
    /// The notification's title and body for `month`, or none for a month
    /// with nothing in it.
    pub fn text(&self, month: &str) -> Option<(String, String)> {
        let mut parts = vec![];
        let unasked = match self.unasked {
            0 => String::new(),
            1 if self.buys == 1 => ", without asking".to_string(),
            n => format!(", {n} without asking"),
        };
        match self.buys {
            0 => {}
            1 => parts.push(format!("1 purchase{unasked}.")),
            n => parts.push(format!("{n} purchases{unasked}.")),
        }
        if self.subs_cents > 0 {
            parts.push(format!("{} on subscriptions.", dollars(self.subs_cents)));
        }
        if self.kept_cents > 0 {
            parts.push(format!(
                "{} asked for but not spent.",
                dollars(self.kept_cents)
            ));
        }
        match (self.rated, self.rated_avg) {
            (1, Some(avg)) => parts.push(format!("You rated a buy {avg} of 5.")),
            (n, Some(avg)) => parts.push(format!("You rated {n} buys {avg} of 5 on average.")),
            _ => {}
        }
        if parts.is_empty() {
            return None;
        }
        let spent = match self.spent_cents {
            0 => "nothing".to_string(),
            cents => dollars(cents),
        };
        Some((format!("Your {month}: {spent} spent"), parts.join(" ")))
    }
}

/// A member's allowance line for this month, with what is approved but not
/// bought yet (`open_cents`) and what subscriptions will still take
/// (`due_cents`), or null with none set.
pub async fn allowance(conn: &mut PgConnection, member: i64, me: &Me) -> Result<Value> {
    let rules = rules::load(conn, member).await?;
    let Some(cents) = rules.allowance_cents else {
        return Ok(Value::Null);
    };
    let tz = me.time_zone();
    let now = Timestamp::now();
    let (start, end) = month_bounds(now, &tz)?;
    let (spent, _) = spent(conn, member, start, end).await?;
    let next_month = end.to_zoned_datetime(tz.clone()).date();
    let (open, due): (i64, i64) = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT coalesce(sum({}) FILTER (WHERE r.state = 'approved'), 0)::bigint,
             coalesce(sum({}) FILTER (WHERE {} AND r.renews_on < $2), 0)::bigint
         FROM requests r WHERE r.requester_id = $1 OR r.sharer_id = $1",
        part_of!("$1", "r", "r.approved_cents"),
        part_of!("$1", "r", "r.renew_cents"),
        subs::ACTIVE
    )))
    .bind(member)
    .bind(next_month.to_sqlx())
    .fetch_one(&mut *conn)
    .await?;
    Ok(json!({
        "cents": cents,
        "spent_cents": spent,
        "open_cents": open,
        "due_cents": due,
        "month": now.to_zoned_datetime(tz).strftime("%B").to_string(),
    }))
}

/// How `member` rated what they bought, by category: `{ n, avg }` for each
/// one with a rating (NOD-49).
pub async fn rated(conn: &mut PgConnection, member: i64) -> Result<Value> {
    Ok(sqlx::query_scalar(
        "SELECT coalesce(jsonb_object_agg(c.category, jsonb_build_object('n', c.n, 'avg', c.avg)), '{}')
         FROM (SELECT category, count(*) AS n, round(avg(worth_rating), 1)::float8 AS avg
               FROM requests WHERE requester_id = $1 AND state = 'bought' AND worth_rating IS NOT NULL
               GROUP BY category) c",
    )
    .bind(member)
    .fetch_one(&mut *conn)
    .await?)
}

/// What `member`, who is the one to see it, asked for lately, newest first and
/// the last of each chain, for the ask form to notice the same thing again (NOD-48).
pub async fn earlier(conn: &mut PgConnection, member: i64) -> Result<Value> {
    Ok(sqlx::query_scalar(concat!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', r.id, 'title', coalesce(r.hidden->>'title', r.title), 'state', r.state,
             'ended_at', r.ended_at,
             'bought_at', r.bought_at, 'actual_cents', r.actual_cents, 'every', r.every,
             'buyer_id', r.buyer_id, 'buyer', (SELECT name FROM members WHERE id = r.buyer_id),
             'decided_by', ",
        decided_by!("r"),
        ",
             'renew_cents', r.renew_cents, 'cancelled_at', r.cancelled_at,
             'auto_approved', r.auto_approved, 'parked_until', ",
        parked_until!(),
        ", 'worth_rating', r.worth_rating, 'used', r.used) ORDER BY r.id DESC), '[]')
         FROM (SELECT * FROM requests q WHERE q.requester_id = $1
                   AND NOT EXISTS (SELECT 1 FROM requests n WHERE n.prior_id = q.id)
               ORDER BY q.id DESC LIMIT $2) r"
    ))
    .bind(member)
    .bind(HISTORY_ROWS)
    .fetch_one(&mut *conn)
    .await?)
}

/// The small buys `member` keeps logging, most often first, each as it was
/// last logged, for the ask form to fill in (NOD-53).
pub async fn often(conn: &mut PgConnection, member: i64) -> Result<Value> {
    Ok(sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('title', o.title, 'price_cents', o.price_cents,
             'category', o.category) ORDER BY o.n DESC, o.last DESC), '[]')
         FROM (SELECT count(*) AS n, max(at) AS last,
                   (array_agg(title ORDER BY at DESC, id DESC))[1] AS title,
                   (array_agg(price_cents ORDER BY at DESC, id DESC))[1] AS price_cents,
                   (array_agg(category ORDER BY at DESC, id DESC))[1] AS category
               FROM small_buys
               WHERE member_id = $1 AND at > now() - make_interval(days => $2)
               GROUP BY lower(title) HAVING count(*) > 1
               ORDER BY n DESC, last DESC LIMIT $3) o",
    )
    .bind(member)
    .bind(OFTEN_DAYS)
    .bind(OFTEN_ROWS)
    .fetch_one(&mut *conn)
    .await?)
}

/// Requests of the household for `$1`, the viewer, filtered by `cond` over
/// `r`, in `order`.
async fn list(
    conn: &mut PgConnection,
    me: &Me,
    cond: &str,
    order: &str,
    member: i64,
) -> Result<Value> {
    list_of(conn, me, "r.requester_id = $3", cond, order, member).await
}

/// [`list`] with the requests that are `member`'s by `whose`, of `$3`.
async fn list_of(
    conn: &mut PgConnection,
    me: &Me,
    whose: &str,
    cond: &str,
    order: &str,
    member: i64,
) -> Result<Value> {
    let sql = format!(
        "SELECT coalesce(jsonb_agg({REQUEST_JSON} ORDER BY {order}), '[]')
         FROM requests r WHERE r.household_id = $2 AND {whose} AND {cond}"
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(me.id())
        .bind(me.household())
        .bind(member)
        .fetch_one(&mut *conn)
        .await?)
}

/// What someone new to nod is told to begin with (NOD-71): when each of them
/// asks the other, whether the member has set the partner's rules, and whether
/// they added a subscription they already had (NOD-92). Null once they've asked
/// for something, or a while after there are two of them.
async fn start(conn: &mut PgConnection, me: &Me) -> Result<Value> {
    let Some(partner) = &me.partner else {
        return Ok(Value::Null);
    };
    let v: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object(
             'ask_over_cents', mine.ask_over_cents,
             'partner_ask_over_cents', theirs.ask_over_cents,
             'rules_set', EXISTS (SELECT 1 FROM rule_changes c
                 WHERE c.member_id = $2 AND c.changed_by = $1),
             'subs_added', EXISTS (SELECT 1 FROM requests r
                 WHERE r.requester_id = $1 AND r.unasked AND r.every IS NOT NULL))
         FROM rules mine JOIN rules theirs ON theirs.member_id = $2
         WHERE mine.member_id = $1
             AND NOT EXISTS (SELECT 1 FROM requests r WHERE r.requester_id = $1 AND NOT r.unasked)
             AND (SELECT max(m.created) FROM members m WHERE m.id IN ($1, $2))
                 > now() - make_interval(days => $3)",
    )
    .bind(me.id())
    .bind(partner.id)
    .bind(START_DAYS)
    .fetch_optional(&mut *conn)
    .await?;
    Ok(v.unwrap_or(Value::Null))
}

/// Everything the `mine` and `to decide` tabs show (NOD-31, NOD-32).
pub async fn home(db: &DbPool, me: &Me) -> Result<Value> {
    let mut conn = db.acquire().await?;
    let tz = me.time_zone();
    let (ys, ye) = year_bounds(Timestamp::now(), &tz)?;
    let mine = list(
        &mut conn,
        me,
        "r.state IN ('cooling', 'waiting', 'todo', 'parked', 'approved')",
        "r.id",
        me.id(),
    )
    .await?;
    let worth_due = list(
        &mut conn,
        me,
        &format!(
            "r.state = 'bought' AND r.worth_rating IS NULL AND NOT r.worth_dismissed
             AND r.bought_at <= now() - make_interval(days => {WORTH_DAYS})"
        ),
        "r.bought_at",
        me.id(),
    )
    .await?;
    // what was bought long enough ago to say how often it's used (NOD-97)
    let use_due = list(
        &mut conn,
        me,
        &format!(
            "{} AND r.used IS NULL AND NOT r.used_dismissed
             AND r.bought_at <= now() - make_interval(days => {})",
            uses::ASKED_OF,
            uses::ASK_DAYS
        ),
        "r.bought_at",
        me.id(),
    )
    .await?;
    // what ended lately without the requester doing it (NOD-31)
    let ended = list(
        &mut conn,
        me,
        &format!(
            "r.state IN ('refused', 'expired')
             AND r.ended_at > now() - make_interval(days => {DECIDED_DAYS})
             AND NOT EXISTS (SELECT 1 FROM requests n WHERE n.prior_id = r.id)"
        ),
        "r.ended_at DESC",
        me.id(),
    )
    .await?;
    // what the partner bought for them lately (NOD-59)
    let bought_for = list(
        &mut conn,
        me,
        &format!(
            "r.state = 'bought' AND r.buyer_id IS NOT NULL
             AND r.ended_at > now() - make_interval(days => {DECIDED_DAYS})"
        ),
        "r.ended_at DESC",
        me.id(),
    )
    .await?;
    // what I paid for and can still return, mine or bought for the partner
    // (NOD-61)
    let mut returns_due = vec![];
    for (member, payer) in [
        (Some(me.id()), "r.buyer_id IS NULL".to_string()),
        (
            me.partner.as_ref().map(|p| p.id),
            format!("r.buyer_id = {}", me.id()),
        ),
    ] {
        let Some(member) = member else { continue };
        let due = list(
            &mut conn,
            me,
            &format!("r.state = 'bought' AND r.return_due AND {payer}"),
            "r.return_by, r.id",
            member,
        )
        .await?;
        returns_due.extend(due.as_array().cloned().unwrap_or_default());
    }
    let subs = subscriptions(&mut conn, me, me.id()).await?;
    let kept_year = kept(&mut conn, me.id(), ys, ye).await?;
    let my_allowance = allowance(&mut conn, me.id(), me).await?;
    let (decide, sleeping, partner_allowance) = match &me.partner {
        Some(p) => (
            list(
                &mut conn,
                me,
                "r.state = 'waiting'",
                "r.decide_after, r.id",
                p.id,
            )
            .await?,
            list(
                &mut conn,
                me,
                "r.state = 'cooling'",
                "r.decide_after, r.id",
                p.id,
            )
            .await?,
            allowance(&mut conn, p.id, me).await?,
        ),
        None => (json!([]), json!([]), Value::Null),
    };
    let mut body = me.to_json();
    body["start"] = start(&mut conn, me).await?;
    body["mine"] = mine;
    body["worth_due"] = worth_due;
    body["use_due"] = use_due;
    body["returns_due"] = json!(returns_due);
    body["goal"] = goals::load(&mut conn, me).await?;
    body["shared_goal"] = goals::load_shared(&mut conn, me).await?;
    body["ended"] = ended;
    body["bought_for"] = bought_for;
    body["subs"] = subs;
    body["kept_year_cents"] = json!(kept_year);
    body["allowance"] = my_allowance;
    body["decide"] = decide;
    body["sleeping"] = sleeping;
    body["partner_allowance"] = partner_allowance;
    body["buys"] = buys(&mut conn, me.id(), me).await?;
    body["no_buy"] = no_buy::load(&mut conn, me, me.id()).await?;
    body["partner_no_buy"] = match &me.partner {
        Some(p) => no_buy::load(&mut conn, me, p.id).await?,
        None => Value::Null,
    };
    // what the partner bought without asking lately (NOD-91)
    body["partner_unasked"] = match &me.partner {
        Some(p) => {
            list(
                &mut conn,
                me,
                &format!(
                    "r.unasked AND r.every IS NULL AND r.state = 'bought'
                     AND r.asked_at > now() - make_interval(days => {DECIDED_DAYS})"
                ),
                "r.id DESC",
                p.id,
            )
            .await?
        }
        None => json!([]),
    };
    (body["partner_subs"], body["partner_buys"], body["decided"]) = match &me.partner {
        Some(p) => (
            subscriptions(&mut conn, me, p.id).await?,
            buys(&mut conn, p.id, me).await?,
            // what can still be taken back (NOD-40), or given more time
            // (NOD-52), with what more time was asked for first; not what was
            // approved without them (NOD-96)
            list(
                &mut conn,
                me,
                &format!(
                    "((r.state IN ('approved', 'todo', 'parked') AND NOT r.auto_approved)
                     OR (r.state = 'bought' AND r.buyer_id IS NOT NULL
                         AND r.ended_at > now() - make_interval(hours => {UNBUY_HOURS}))
                     OR (r.state IN ('refused', 'expired') AND NOT r.auto_approved
                         AND r.ended_at > now() - make_interval(days => {DECIDED_DAYS})
                         AND NOT EXISTS (SELECT 1 FROM requests n WHERE n.prior_id = r.id)))"
                ),
                "r.time_asked DESC, r.updated DESC, r.id DESC",
                p.id,
            )
            .await?,
        ),
        None => (json!([]), Value::Null, json!([])),
    };
    Ok(body)
}

/// The subscriptions still going that `member` pays for, or a part of (NOD-99),
/// the next to be paid first (NOD-58).
async fn subscriptions(conn: &mut PgConnection, me: &Me, member: i64) -> Result<Value> {
    let whose = "(r.requester_id = $3 OR r.sharer_id = $3)";
    list_of(conn, me, whose, subs::ACTIVE, "r.renews_on, r.id", member).await
}

/// What of a member's history to show (NOD-63).
#[derive(Debug, Default)]
pub struct Find {
    /// Lower case words that a title has all of, in any order.
    words: Vec<String>,
    /// Rows of each kind.
    rows: i64,
    /// One of [`OUTCOMES`], or all of them.
    outcome: Option<&'static str>,
}

/// The kinds of history that can be looked at alone: the states a request
/// ends in, what was bought without asking (NOD-91), and small buys.
pub const OUTCOMES: [&str; 7] = [
    "bought",
    UNASKED,
    "refused",
    "withdrawn",
    "expired",
    "returned",
    SMALL_BUYS,
];
const UNASKED: &str = "unasked";
const SMALL_BUYS: &str = "small_buys";

impl Find {
    pub fn new(q: Option<&str>, rows: Option<i64>, outcome: Option<&str>) -> Result<Find> {
        let outcome = match outcome {
            Some(o) => Some(OUTCOMES.into_iter().find(|k| *k == o).ok_or_else(|| {
                ApiError::invalid(format!("outcome must be one of {}", OUTCOMES.join(", ")))
            })?),
            None => None,
        };
        Ok(Find {
            outcome,
            words: q
                .unwrap_or_default()
                .split_whitespace()
                .take(MAX_FIND_WORDS)
                .map(str::to_lowercase)
                .collect(),
            rows: rows
                .unwrap_or(HISTORY_ROWS)
                .clamp(HISTORY_ROWS, MAX_HISTORY_ROWS),
        })
    }

    /// Cut a list fetched with one row too many: whether more can be asked
    /// for. Past the most rows, words find the older ones.
    fn cut(&self, list: &mut Value) -> bool {
        let Some(list) = list.as_array_mut() else {
            return false;
        };
        let more = list.len() as i64 > self.rows && self.rows < MAX_HISTORY_ROWS;
        list.truncate(self.rows as usize);
        more
    }
}

/// The SQL for a title that has every word of `$n`.
fn has_words(title: &str, n: u8) -> String {
    format!("NOT EXISTS (SELECT 1 FROM unnest(${n}::text[]) w WHERE strpos(lower({title}), w) = 0)")
}

/// What a request `q` is found by: its title, and those of its items
/// (NOD-84). What a gift is finds it only for `$1` who asked (NOD-94).
const TITLES: &str = "CASE WHEN q.hidden IS NOT NULL AND q.requester_id = $1
    THEN concat_ws(' ', q.hidden->>'title', (SELECT string_agg(i->>'title', ' ')
        FROM jsonb_array_elements(nullif(q.hidden->'items', 'null')) i))
    ELSE concat_ws(' ', q.title, (SELECT string_agg(i->>'title', ' ')
        FROM jsonb_array_elements(q.items) i)) END";

/// The SQL for when request `$r` ended, where that is shown and sorted by: a
/// purchase on the day it was bought, whenever it was marked (NOD-18).
macro_rules! ended_on {
    ($r:literal) => {
        concat!(
            "CASE WHEN ",
            $r,
            ".state = 'bought' THEN ",
            $r,
            ".bought_at ELSE ",
            $r,
            ".ended_at END"
        )
    };
}

/// The ended requests whose `column` is `member`, newest first, one more
/// than asked for if there are.
async fn ended(
    conn: &mut PgConnection,
    me: &Me,
    column: &str,
    member: i64,
    find: &Find,
) -> Result<Value> {
    let sql = format!(
        "SELECT coalesce(jsonb_agg({REQUEST_JSON} ORDER BY {} DESC, r.id DESC), '[]')
         FROM requests r WHERE r.id IN (
             SELECT q.id FROM requests q
             WHERE q.household_id = $2 AND q.{column} = $3 AND q.ended_at IS NOT NULL
                 AND q.state IN ('bought', 'returned', 'refused', 'withdrawn', 'expired')
                 AND ($6::text IS NULL OR q.state = $6
                     OR ($6 = '{UNASKED}' AND q.unasked AND q.every IS NULL)) AND {}
             ORDER BY {} DESC, q.id DESC LIMIT $5)",
        ended_on!("r"),
        has_words(TITLES, 4),
        ended_on!("q")
    );
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
        .bind(me.id())
        .bind(me.household())
        .bind(member)
        .bind(&find.words)
        .bind(find.rows + 1)
        .bind(find.outcome)
        .fetch_one(&mut *conn)
        .await?)
}

/// A member's ended requests, what they bought for the other member
/// (NOD-59), and small buys, newest first, with which of them have older
/// ones.
pub async fn history(db: &DbPool, me: &Me, member: i64, find: &Find) -> Result<Value> {
    let mut conn = db.acquire().await?;
    let mut requests = ended(&mut conn, me, "requester_id", member, find).await?;
    let mut bought_for = ended(&mut conn, me, "buyer_id", member, find).await?;
    let mut small: Value = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', s.id, 'title', s.title, 'price_cents', s.price_cents,
             'category', s.category, 'at', s.at) ORDER BY s.at DESC, s.id DESC), '[]')
         FROM (SELECT * FROM small_buys b WHERE b.member_id = $1 AND $4 AND {}
               ORDER BY b.at DESC, b.id DESC LIMIT $3) s",
        has_words("b.title", 2)
    )))
    .bind(member)
    .bind(&find.words)
    .bind(find.rows + 1)
    .bind(find.outcome.is_none_or(|o| o == SMALL_BUYS))
    .fetch_one(&mut *conn)
    .await?;
    let more = json!({
        "requests": find.cut(&mut requests),
        "bought_for": find.cut(&mut bought_for),
        "small_buys": find.cut(&mut small),
    });
    Ok(json!({ "requests": requests, "bought_for": bought_for, "small_buys": small, "more": more }))
}

/// What could make gifts for the partner: what they want (NOD-65), and their
/// requests refused, withdrawn, expired, or parked, last of their chain,
/// marked ones last (NOD-25). One that was to be a gift for `me` isn't an idea
/// for one.
pub async fn gifts(db: &DbPool, me: &Me) -> Result<Value> {
    let Some(p) = &me.partner else {
        return Ok(json!({ "wants": [], "requests": [] }));
    };
    let mut conn = db.acquire().await?;
    let wants = wants::list(&mut conn, me, p.id).await?;
    let requests = list(
        &mut conn,
        me,
        &format!(
            "r.id IN (SELECT q.id FROM requests q WHERE q.requester_id = $3
                 AND q.hidden IS NULL AND q.state IN ('refused', 'withdrawn', 'expired', 'parked')
                 AND NOT EXISTS (SELECT 1 FROM requests n WHERE n.prior_id = q.id)
                 ORDER BY coalesce(q.ended_at, q.updated) DESC LIMIT {MAX_GIFT_ROWS})"
        ),
        "r.gift, coalesce(r.ended_at, r.updated) DESC",
        p.id,
    )
    .await?;
    Ok(json!({ "wants": wants, "requests": requests }))
}

/// One member's stats over the last [`STATS_MONTHS`] months (NOD-36).
async fn member_stats(conn: &mut PgConnection, me: &Me, member: i64) -> Result<Value> {
    let tz = me.time_zone();
    let now = Timestamp::now();
    let (_, end) = month_bounds(now, &tz)?;
    let first = now.to_zoned_datetime(tz.clone()).date().first_of_month();
    let mut months = vec![];
    for back in (0..STATS_MONTHS).rev() {
        let m = first.checked_sub(back.months())?;
        let start = m.to_zoned_datetime(tz.clone())?.timestamp();
        let stop = m
            .checked_add(1.month())?
            .to_zoned_datetime(tz.clone())?
            .timestamp();
        let row: (i64, i64, i64, i64, i64, i64, i64) =
            sqlx::query_as(sqlx::AssertSqlSafe(format!(
                "WITH ended AS (SELECT q.state, q.unasked, q.auto_approved, q.every, {} AS at
                 FROM requests q WHERE q.requester_id = $1 AND q.ended_at IS NOT NULL)
             SELECT
                 (SELECT coalesce(sum(cents), 0) FROM {PAID_SQL} x
                  WHERE member_id = $1 AND kind <> 'small' AND at >= $2 AND at < $3)::bigint,
                 (SELECT coalesce(sum(cents), 0) FROM {PAID_SQL} x
                  WHERE member_id = $1 AND kind = 'small' AND at >= $2 AND at < $3)::bigint,
                 (SELECT count(*) FROM ended WHERE state IN ('bought', 'returned', 'expired')
                      AND NOT unasked AND NOT auto_approved AND at >= $2 AND at < $3),
                 (SELECT count(*) FROM ended WHERE state = 'refused' AND at >= $2 AND at < $3),
                 (SELECT count(*) FROM ended WHERE state = 'withdrawn' AND at >= $2 AND at < $3),
                 (SELECT count(*) FROM ended WHERE state = 'expired' AND at >= $2 AND at < $3),
                 (SELECT count(*) FROM ended
                      WHERE unasked AND every IS NULL AND at >= $2 AND at < $3)",
                ended_on!("q")
            )))
            .bind(member)
            .bind(start.to_sqlx())
            .bind(stop.to_sqlx())
            .fetch_one(&mut *conn)
            .await?;
        let kept = kept(conn, member, start, stop).await?;
        months.push(json!({
            "month": m.strftime("%Y-%m").to_string(),
            "bought_cents": row.0,
            "small_cents": row.1,
            "kept_cents": kept,
            "approved": row.2,
            "refused": row.3,
            "withdrawn": row.4,
            "expired": row.5,
            "unasked": row.6,
        }));
    }
    let start = first
        .checked_sub((STATS_MONTHS - 1).months())?
        .to_zoned_datetime(tz.clone())?
        .timestamp();
    let categories: Value = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object(
             'category', c.category, 'spent_cents', c.spent, 'worth_avg', c.worth_avg,
             'worth_n', c.worth_n) ORDER BY c.spent DESC, c.category), '[]')
         FROM (
             SELECT category, sum(cents)::bigint AS spent,
                 round(avg(rating), 1)::float8 AS worth_avg, count(rating) AS worth_n
             FROM {PAID_SQL} x WHERE member_id = $1 AND at >= $2 AND at < $3
             GROUP BY category
         ) c"
    )))
    .bind(member)
    .bind(start.to_sqlx())
    .bind(end.to_sqlx())
    .fetch_one(&mut *conn)
    .await?;
    let uses = uses::of_all(conn, member, start, end).await?;
    Ok(json!({ "months": months, "categories": categories, "uses": uses }))
}

pub async fn stats(db: &DbPool, me: &Me) -> Result<Value> {
    let mut conn = db.acquire().await?;
    let mine = member_stats(&mut conn, me, me.id()).await?;
    let partner = match &me.partner {
        Some(p) => member_stats(&mut conn, me, p.id).await?,
        None => Value::Null,
    };
    Ok(json!({ "mine": mine, "partner": partner }))
}

/// Which payments to list (NOD-90): those of a month, or of the
/// [`STATS_MONTHS`] of the stats, in all categories or one.
#[derive(Debug)]
pub struct Payments {
    /// `YYYY-MM`, when it's one month.
    month: Option<String>,
    category: Option<String>,
    start: Timestamp,
    end: Timestamp,
    rows: i64,
}

impl Payments {
    /// Those of `month`, of `category` over all the months of the stats, or
    /// with neither, of this month.
    pub fn new(
        me: &Me,
        month: Option<&str>,
        category: Option<&str>,
        rows: Option<i64>,
    ) -> Result<Payments> {
        Payments::at(Timestamp::now(), &me.time_zone(), month, category, rows)
    }

    fn at(
        now: Timestamp,
        tz: &TimeZone,
        month: Option<&str>,
        category: Option<&str>,
        rows: Option<i64>,
    ) -> Result<Payments> {
        let given = |s: Option<&str>| s.filter(|s| !s.trim().is_empty()).map(str::to_string);
        let (month, category) = (given(month), given(category));
        let this = now.to_zoned_datetime(tz.clone()).date().first_of_month();
        let (first, months) = match &month {
            Some(m) => (month_from(m)?, 1),
            None if category.is_some() => {
                (this.checked_sub((STATS_MONTHS - 1).months())?, STATS_MONTHS)
            }
            None => (this, 1),
        };
        let start = first.to_zoned_datetime(tz.clone())?.timestamp();
        let end = first
            .checked_add(months.months())?
            .to_zoned_datetime(tz.clone())?
            .timestamp();
        Ok(Payments {
            month: (months == 1).then(|| first.strftime("%Y-%m").to_string()),
            category,
            start,
            end,
            rows: rows.unwrap_or(HISTORY_ROWS).clamp(1, MAX_HISTORY_ROWS),
        })
    }
}

/// The first day of a month like `2027-01`.
fn month_from(raw: &str) -> Result<Date> {
    let raw = raw.trim();
    let day: Option<Date> = format!("{raw}-01").parse().ok();
    day.filter(|d| raw.len() == 7 && (2000..3000).contains(&d.year()))
        .ok_or_else(|| ApiError::invalid("month must be like 2027-01"))
}

/// The payments that a number of `member`'s stats is made of, for `viewer`,
/// newest first, with their total and count, which are of all of them however many are
/// listed. A month in all categories comes with what was asked for in it but
/// not spent.
pub async fn payments(db: &DbPool, viewer: i64, member: i64, of: &Payments) -> Result<Value> {
    let mut conn = db.acquire().await?;
    // a free trial's start is a payment of nothing
    let mut body: Value = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "WITH p AS (SELECT x.* FROM {PAID_SQL} x
             WHERE x.member_id = $1 AND x.at >= $2 AND x.at < $3 AND x.cents > 0
                 AND ($4::text IS NULL OR x.category = $4))
         SELECT jsonb_build_object(
             'cents', (SELECT coalesce(sum(cents), 0)::bigint FROM p),
             'count', (SELECT count(*) FROM p),
             'payments', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'kind', q.kind, 'id', q.id, 'category', q.category,
                 'title', CASE WHEN q.asker = $6 THEN q.own_title ELSE q.title END,
                 'cents', q.cents, 'at', q.at, 'sub', q.sub,
                 'unasked', CASE WHEN q.unasked THEN true END, 'of_cents', q.whole,
                 'for', (SELECT m.name FROM members m
                     WHERE q.whole IS NULL AND m.id = q.asker AND m.id <> $1))
                 ORDER BY q.at DESC, q.kind, q.id DESC), '[]')
                 FROM (SELECT * FROM p ORDER BY at DESC, kind, id DESC LIMIT $5) q))"
    )))
    .bind(member)
    .bind(of.start.to_sqlx())
    .bind(of.end.to_sqlx())
    .bind(&of.category)
    .bind(of.rows)
    .bind(viewer)
    .fetch_one(&mut *conn)
    .await?;
    let mut more = body["count"].as_i64() > Some(of.rows);
    if of.category.is_none() {
        let mut list: Value = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'id', x.id, 'category', x.category, 'state', x.state,
                 'title', CASE WHEN $1 = $5 THEN x.own_title ELSE x.title END,
                 'every', x.every, 'cents', x.cents, 'at', x.at, 'of_cents', x.whole)
                 ORDER BY x.at DESC, x.id DESC), '[]')
             FROM (SELECT * FROM {KEPT_SQL} k ORDER BY k.at DESC, k.id DESC LIMIT $4) x"
        )))
        .bind(member)
        .bind(of.start.to_sqlx())
        .bind(of.end.to_sqlx())
        .bind(of.rows + 1)
        .bind(viewer)
        .fetch_one(&mut *conn)
        .await?;
        if let Some(list) = list.as_array_mut() {
            more |= list.len() as i64 > of.rows;
            list.truncate(of.rows as usize);
        }
        body["kept"] = list;
        body["kept_cents"] = json!(kept(&mut conn, member, of.start, of.end).await?);
    }
    body["month"] = json!(of.month);
    body["category"] = json!(of.category);
    body["more"] = json!(more && of.rows < MAX_HISTORY_ROWS);
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn payments_are_of_a_month_or_of_all_the_stats_cover() {
        let tz = TimeZone::get("America/New_York").unwrap();
        // still December in New York
        let now: Timestamp = "2027-01-01T03:00:00Z".parse().unwrap();
        let of = |month, category| Payments::at(now, &tz, month, category, None);
        let span = |p: Payments| (p.month, p.start.to_string(), p.end.to_string());
        let month = |m: &str, start: &str, end: &str| {
            (Some(m.to_string()), start.to_string(), end.to_string())
        };
        assert_eq!(
            span(of(None, None).unwrap()),
            month("2026-12", "2026-12-01T05:00:00Z", "2027-01-01T05:00:00Z")
        );
        // with summer time in it
        assert_eq!(
            span(of(Some("2026-11"), Some("tech")).unwrap()),
            month("2026-11", "2026-11-01T04:00:00Z", "2026-12-01T05:00:00Z")
        );
        assert_eq!(
            span(of(Some(" "), Some("tech")).unwrap()),
            (
                None,
                "2026-01-01T05:00:00Z".to_string(),
                "2027-01-01T05:00:00Z".to_string()
            )
        );
        for bad in [
            "2026",
            "2026-13",
            "26-12",
            "2026-12-01",
            "9999-12",
            "december",
        ] {
            assert_eq!(of(Some(bad), None).unwrap_err().code, "invalid", "{bad}");
        }
    }

    #[test]
    fn months_and_years_start_where_the_household_is() {
        let tz = TimeZone::get("America/New_York").unwrap();
        // 03:00 UTC on Jan 1 is still Dec 31 in New York
        let now: Timestamp = "2027-01-01T03:00:00Z".parse().unwrap();
        let (s, e) = month_bounds(now, &tz).unwrap();
        assert_eq!(s, "2026-12-01T05:00:00Z".parse().unwrap());
        assert_eq!(e, "2027-01-01T05:00:00Z".parse().unwrap());
        let (s, e) = year_bounds(now, &tz).unwrap();
        assert_eq!(s, "2026-01-01T05:00:00Z".parse().unwrap());
        assert_eq!(e, "2027-01-01T05:00:00Z".parse().unwrap());
        let (s, _) = month_bounds(now, &TimeZone::UTC).unwrap();
        assert_eq!(s, "2027-01-01T00:00:00Z".parse().unwrap());
    }

    #[test]
    fn a_recap_says_only_what_there_was() {
        let text = |r: Recap| r.text("March");
        assert_eq!(text(Recap::default()), None);
        let full = Recap {
            spent_cents: 18_550,
            subs_cents: 3_000,
            buys: 3,
            unasked: 1,
            kept_cents: 124_000,
            rated: 2,
            rated_avg: Some(3.5),
        };
        assert_eq!(
            text(full),
            Some((
                "Your March: $185.50 spent".to_string(),
                "3 purchases, 1 without asking. $30 on subscriptions. $1,240 asked for but not spent. You rated 2 buys 3.5 of 5 on average."
                    .to_string()
            ))
        );
        let rated = Recap {
            rated: 1,
            rated_avg: Some(4.0),
            ..Recap::default()
        };
        assert_eq!(
            text(rated),
            Some((
                "Your March: nothing spent".to_string(),
                "You rated a buy 4 of 5.".to_string()
            ))
        );
        let one = Recap {
            spent_cents: 900,
            buys: 1,
            ..Recap::default()
        };
        assert_eq!(text(one).unwrap().1, "1 purchase.");
        let unasked = Recap {
            spent_cents: 90_000,
            buys: 1,
            unasked: 1,
            ..Recap::default()
        };
        assert_eq!(text(unasked).unwrap().1, "1 purchase, without asking.");
    }

    #[test]
    fn weeks_start_on_monday_where_the_household_is() {
        let tz = TimeZone::get("America/New_York").unwrap();
        let bounds = |now: &str| week_bounds(now.parse().unwrap(), &tz).unwrap();
        // 03:00 UTC on Monday the 28th is still Sunday the 27th in New York
        let (s, e) = bounds("2026-12-28T03:00:00Z");
        assert_eq!(s, "2026-12-21T05:00:00Z".parse().unwrap());
        assert_eq!(e, "2026-12-28T05:00:00Z".parse().unwrap());
        assert_eq!(bounds("2026-12-28T05:00:00Z").0, e);
        // a week that crosses into daylight time is an hour short
        let (s, e) = bounds("2027-03-10T12:00:00Z");
        assert_eq!(s, "2027-03-08T05:00:00Z".parse().unwrap());
        assert_eq!(e, "2027-03-15T04:00:00Z".parse().unwrap());
    }
}
