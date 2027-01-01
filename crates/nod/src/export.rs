//! A copy of what nod has about a member of one household, for them to download (NOD-78):
//! everything as json, or what they paid as a csv. Each is read and sent a
//! few rows at a time, so a long history takes no more memory than a short
//! one and holds no connection while it is sent.

use crate::accounts::Me;
use crate::categories;
use crate::error::{ApiError, Result};
use crate::hearing::Hearing;
use crate::rules;
use crate::split::{other_part, own_part};
use axum::body::Body;
use axum::http::StatusCode;
use common::auth::Limiter;
use common::db::DbPool;
use futures_util::stream;
use jiff::{tz::TimeZone, Timestamp};
use serde_json::{json, Value};
use sqlx::Row;

/// Copies a member may download at once, and how long until one more
/// (NOD-72).
pub const BURST: f64 = 6.0;
pub const REFILL_SECS: f64 = 600.0;

/// Count a copy against what `me` may download, as `429 slow_down` when
/// that's too many.
pub fn check(copies: &Limiter, me: &Me) -> Result<()> {
    if copies.take(&me.account.to_string(), std::time::Instant::now()) {
        return Ok(());
    }
    Err(ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        "slow_down",
        "that's a lot of copies, try again in 10 minutes",
    ))
}

/// A list in the json, by its name there: `sql` gives the id and the json of
/// the rows after id `$2` that are `$1`'s, at most `$3` of them, which is
/// `rows`. A request's comes with its history, so those are few.
struct List {
    name: &'static str,
    sql: &'static str,
    rows: i64,
}

const LISTS: [List; 9] = [
    List {
        name: "requests",
        sql: "SELECT r.id, json_strip_nulls(json_build_object(
                  'id', r.id, 'title', coalesce(r.hidden->>'title', r.title), 'state', r.state,
                  'price_cents', r.price_cents, 'every', r.every,
                  'category', coalesce(r.hidden->>'category', r.category),
                  'link', coalesce(r.hidden->>'link', r.link),
                  'items', coalesce(nullif(r.hidden->'items', 'null'), r.items),
                  'why', coalesce(r.hidden->>'why', nullif(r.why, '')),
                  'replaces', coalesce(r.hidden->>'replaces', r.replaces),
                  'use', coalesce(r.hidden->>'use', nullif(r.use_freq, '')),
                  'checked', coalesce(r.hidden->>'checked', nullif(r.checked_used, '')),
                  'offer_ends', r.offer_ends, 'hidden_until', r.hidden_until,
                  'asked_again_from', r.prior_id, 'asked_at', r.asked_at,
                  'decide_after', r.decide_after, 'parked_until', r.parked_until,
                  'approved_cents', r.approved_cents, 'approval_ends', r.approval_ends,
                  'bought_at', r.bought_at, 'actual_cents', r.actual_cents,
                  'without_asking', CASE WHEN r.unasked THEN true END,
                  'auto_approved', CASE WHEN r.auto_approved THEN true END,
                  'bought_by', (SELECT name FROM members WHERE id = r.buyer_id),
                  'split_with', (SELECT name FROM members WHERE id = r.sharer_id),
                  'your_percent', r.own_share,
                  'return_by', r.return_by, 'renews_on', r.renews_on, 'renew_cents', r.renew_cents,
                  'cancelled_at', r.cancelled_at, 'worth_rating', r.worth_rating,
                  'worth_note', r.worth_note, 'used', r.used, 'used_at', r.used_at,
                  'ended_at', r.ended_at,
                  'todos', (SELECT json_agg(json_build_object('what', t.what, 'done_at', t.done_at)
                          ORDER BY t.id)
                      FROM todos t WHERE t.request_id = r.id),
                  'payments', (SELECT json_agg(json_build_object('cents', p.cents, 'at', p.at)
                          ORDER BY p.at, p.id)
                      FROM renewals p WHERE p.request_id = r.id AND NOT p.voided),
                  'history', (SELECT json_agg(json_build_object('at', e.at, 'by', m.name,
                          'agent', e.agent, 'what', e.kind, 'data', nullif(e.data, '{}')) ORDER BY e.id)
                      FROM request_events e LEFT JOIN members m ON m.id = e.member_id
                      WHERE e.request_id = r.id)))::text
              FROM requests r WHERE r.requester_id = $1 AND r.id > $2 ORDER BY r.id LIMIT $3",
        rows: 10,
    },
    List {
        name: "partner_requests",
        sql: "SELECT r.id, json_strip_nulls(json_build_object(
                  'id', r.id, 'title', r.title, 'state', r.state,
                  'bought_at', CASE WHEN $1 IN (r.buyer_id, r.sharer_id) THEN r.bought_at END,
                  'actual_cents', CASE WHEN $1 IN (r.buyer_id, r.sharer_id) THEN r.actual_cents END,
                  'your_percent', CASE WHEN r.sharer_id = $1 THEN 100 - r.own_share END,
                  'payments', CASE WHEN r.sharer_id = $1 THEN (
                      SELECT json_agg(json_build_object('cents', p.cents, 'at', p.at) ORDER BY p.at, p.id)
                      FROM renewals p WHERE p.request_id = r.id AND NOT p.voided) END,
                  'you', (SELECT json_agg(json_build_object('at', e.at, 'agent', e.agent,
                          'what', e.kind, 'data', nullif(e.data, '{}')) ORDER BY e.id)
                      FROM request_events e WHERE e.request_id = r.id AND e.member_id = $1)))::text
              FROM requests r
              WHERE r.household_id = (SELECT household_id FROM members WHERE id = $1)
                  AND r.requester_id <> $1 AND r.id > $2
                  AND (r.sharer_id = $1 OR EXISTS (SELECT 1 FROM request_events e
                      WHERE e.request_id = r.id AND e.member_id = $1))
              ORDER BY r.id LIMIT $3",
        rows: 10,
    },
    List {
        name: "small_buys",
        sql: "SELECT id, json_build_object('title', title, 'price_cents', price_cents,
                  'category', category, 'at', at, 'logged', coalesce(logged, at))::text
              FROM small_buys WHERE member_id = $1 AND id > $2 ORDER BY id LIMIT $3",
        rows: 500,
    },
    List {
        name: "wants",
        sql: "SELECT id, json_strip_nulls(json_build_object('title', title,
                  'price_cents', price_cents, 'every', every, 'link', link, 'note', note,
                  'added', added, 'off_the_list', ended))::text
              FROM wants WHERE member_id = $1 AND id > $2 ORDER BY id LIMIT $3",
        rows: 200,
    },
    List {
        name: "no_buys",
        sql: "SELECT n.id, json_strip_nulls(json_build_object('first_on', n.first_on,
                  'last_on', n.last_on, 'set_by', m.name, 'set_at', n.created,
                  'ended', n.ended))::text
              FROM no_buys n JOIN members m ON m.id = n.set_by
              WHERE n.member_id = $1 AND n.id > $2 ORDER BY n.id LIMIT $3",
        rows: 500,
    },
    List {
        name: "rule_changes",
        sql: "SELECT c.id, json_build_object('what', c.what, 'by', m.name, 'at', c.at)::text
              FROM rule_changes c JOIN members m ON m.id = c.changed_by
              WHERE c.member_id = $1 AND c.id > $2 ORDER BY c.id LIMIT $3",
        rows: 500,
    },
    List {
        name: "rule_changes_you_made",
        sql: "SELECT c.id, json_build_object('what', c.what, 'for', m.name, 'at', c.at)::text
              FROM rule_changes c JOIN members m ON m.id = c.member_id
              WHERE c.changed_by = $1 AND c.id > $2 ORDER BY c.id LIMIT $3",
        rows: 500,
    },
    List {
        name: "devices",
        sql: "SELECT id, json_build_object('browser', agent, 'signed_in', created,
                  'last_used', last_used)::text
              FROM sessions
              WHERE member_id = (SELECT coalesce(account_id, id) FROM members WHERE id = $1)
                  AND expires > now() AND id > $2
              ORDER BY id LIMIT $3",
        rows: 100,
    },
    List {
        name: "agents",
        sql: "SELECT a.id, json_build_object('name', c.name, 'connected', a.created,
                  'last_used', a.last_used)::text
              FROM agents a JOIN agent_clients c ON c.id = a.client_id
              WHERE a.member_id = $1 AND a.id > $2 ORDER BY a.id LIMIT $3",
        rows: 100,
    },
];

/// How far a json copy got: `list` is of [`LISTS`], and `after` is the id of
/// its last row sent.
#[derive(Clone, Copy)]
enum Place {
    Start,
    Rows { list: usize, after: i64 },
}

/// Everything, as json.
pub fn everything(db: DbPool, me: Me) -> Body {
    Body::from_stream(stream::try_unfold(Some(Place::Start), move |place| {
        let (db, me) = (db.clone(), me.clone());
        async move {
            let Some(place) = place else { return Ok(None) };
            next_part(&db, &me, place).await.map(Some).map_err(cut_off)
        }
    }))
}

/// The part of the json at `place`, and where the next one is.
async fn next_part(db: &DbPool, me: &Me, place: Place) -> Result<(String, Option<Place>)> {
    let Place::Rows { list, after } = place else {
        return Ok((
            start(db, me).await?,
            Some(Place::Rows { list: 0, after: 0 }),
        ));
    };
    let of = &LISTS[list];
    let rows: Vec<(i64, String)> = sqlx::query_as(of.sql)
        .bind(me.id())
        .bind(after)
        .bind(of.rows)
        .fetch_all(db)
        .await?;
    let mut out = String::new();
    if after == 0 {
        out += &format!(",\n\"{}\": [", of.name);
    }
    for (i, (_, row)) in rows.iter().enumerate() {
        out += if after == 0 && i == 0 { "\n" } else { ",\n" };
        out += row;
    }
    if let Some((last, _)) = rows.last().filter(|_| rows.len() as i64 == of.rows) {
        return Ok((out, Some(Place::Rows { list, after: *last })));
    }
    out += "]";
    let list = list + 1;
    if list < LISTS.len() {
        return Ok((out, Some(Place::Rows { list, after: 0 })));
    }
    out += "}\n";
    Ok((out, None))
}

/// The json up to its lists: who they are, the rules they set and are under,
/// and what they are saving for.
async fn start(db: &DbPool, me: &Me) -> Result<String> {
    let mut conn = db.acquire().await?;
    let (joined, email): (Value, Option<String>) = sqlx::query_as(
        "SELECT to_jsonb(m.created), a.email FROM members m, members a
             WHERE m.id = $1 AND a.id = $2",
    )
    .bind(me.id())
    .bind(me.account)
    .fetch_one(&mut *conn)
    .await?;
    let (goal, shared_goal): (Option<Value>, Option<Value>) = sqlx::query_as(
        "SELECT (SELECT jsonb_build_object('title', title, 'price_cents', price_cents,
                 'started', started) FROM goals WHERE member_id = $1),
             (SELECT jsonb_build_object('title', title, 'price_cents', price_cents,
                 'started', started) FROM shared_goals WHERE household_id = $2)",
    )
    .bind(me.id())
    .bind(me.household())
    .fetch_one(&mut *conn)
    .await?;
    let partner = match &me.partner {
        Some(p) => {
            json!({ "name": p.name, "rules": rules::to_json(&rules::load(&mut conn, p.id).await?) })
        }
        None => Value::Null,
    };
    let mut head = json!({
        "made": Timestamp::now(),
        "you": {
            "name": me.member.name,
            "username": me.username,
            "email": email,
            "joined": joined,
            "time_zone": me.tz,
            "rules": rules::to_json(&rules::load(&mut conn, me.id()).await?),
            "categories": categories::load(&mut conn, me.id()).await?,
            "notifications": Hearing::of(&mut conn, me.id()).await?.to_json(),
        },
        "partner": partner,
        "saving_for": goal,
        "saving_for_together": shared_goal,
    })
    .to_string();
    // the lists go on in the same object
    head.pop();
    Ok(head)
}

/// Rows of the csv read at once.
const CSV_ROWS: i64 = 500;

/// What `$1` paid, the same payments that the stats count (NOD-36), after the
/// one at `$2` that is `$4` of kind `$3`. A subscription they already had
/// (NOD-92) has only the payments since. What a gift is (NOD-94) is there, as
/// only who asked for one pays for it. What is split is there at their part of
/// it (NOD-99).
const PAID: &str = concat!(
    "SELECT x.at, x.kind, x.id, x.title, x.category, x.cents, x.who FROM (
        SELECT r.bought_at AS at, CASE WHEN r.unasked THEN 'bought without asking'
                WHEN r.own_share IS NOT NULL THEN 'bought together' ELSE 'bought' END AS kind, r.id,
            coalesce(r.hidden->>'title', r.title) AS title,
            coalesce(r.hidden->>'category', r.category) AS category, ",
    own_part!("r", "r.actual_cents"),
    " AS cents,
            CASE WHEN r.requester_id <> $1 THEN (SELECT name FROM members WHERE id = r.requester_id) END AS who
        FROM requests r
        WHERE r.household_id = $5 AND coalesce(r.buyer_id, r.requester_id) = $1 AND r.state = 'bought'
            AND NOT (r.unasked AND r.every IS NOT NULL)
        UNION ALL
        SELECT r.bought_at, 'bought together', r.id, r.title, r.category, ",
    other_part!("r", "r.actual_cents"),
    ", NULL
        FROM requests r WHERE r.sharer_id = $1 AND r.state = 'bought'
        UNION ALL
        SELECT p.at, 'subscription payment', p.id, r.title, r.category, ",
    own_part!("r", "p.cents"),
    ", NULL
        FROM renewals p JOIN requests r ON r.id = p.request_id
        WHERE r.requester_id = $1 AND r.state = 'bought' AND NOT p.voided
        UNION ALL
        SELECT p.at, 'subscription payment', p.id, r.title, r.category, ",
    other_part!("r", "p.cents"),
    ", NULL
        FROM renewals p JOIN requests r ON r.id = p.request_id
        WHERE r.sharer_id = $1 AND r.state = 'bought' AND NOT p.voided
        UNION ALL
        SELECT s.at, 'small buy', s.id, s.title, s.category, s.price_cents, NULL
        FROM small_buys s WHERE s.member_id = $1
    ) x
    WHERE $2::timestamptz IS NULL OR (x.at, x.kind, x.id) > ($2, $3, $4)
    ORDER BY x.at, x.kind, x.id LIMIT $6"
);

/// The payment a csv got to.
#[derive(Clone)]
struct Paid {
    at: jiff_sqlx::Timestamp,
    kind: String,
    id: i64,
}

/// What the member paid, as a csv.
pub fn payments(db: DbPool, me: Me) -> Body {
    Body::from_stream(stream::try_unfold(Some(None), move |place| {
        let (db, me) = (db.clone(), me.clone());
        async move {
            let Some(after) = place else { return Ok(None) };
            next_payments(&db, &me, after)
                .await
                .map(Some)
                .map_err(cut_off)
        }
    }))
}

async fn next_payments(
    db: &DbPool,
    me: &Me,
    after: Option<Paid>,
) -> Result<(String, Option<Option<Paid>>)> {
    let rows = sqlx::query(PAID)
        .bind(me.id())
        .bind(after.as_ref().map(|p| p.at))
        .bind(after.as_ref().map(|p| p.kind.as_str()))
        .bind(after.as_ref().map(|p| p.id))
        .bind(me.household())
        .bind(CSV_ROWS)
        .fetch_all(db)
        .await?;
    let mut out = String::new();
    if after.is_none() {
        // the mark tells spreadsheets that it's utf-8
        out += "\u{feff}date,what,kind,category,for,amount\r\n";
    }
    let tz = me.time_zone();
    for row in &rows {
        out += &line(
            row.get::<jiff_sqlx::Timestamp, _>("at").to_jiff(),
            &tz,
            [
                row.get("title"),
                row.get("kind"),
                row.get("category"),
                row.get::<Option<&str>, _>("who").unwrap_or(""),
            ],
            row.get("cents"),
        );
    }
    let next = rows
        .last()
        .filter(|_| rows.len() as i64 == CSV_ROWS)
        .map(|row| Paid {
            at: row.get("at"),
            kind: row.get("kind"),
            id: row.get("id"),
        });
    Ok((out, next.map(Some)))
}

/// A line of the csv: the day of `at` in `tz`, some text, and an amount.
fn line(at: Timestamp, tz: &TimeZone, texts: [&str; 4], cents: i64) -> String {
    let day = at.to_zoned_datetime(tz.clone()).date();
    let texts = texts.map(cell).join(",");
    format!("{day},{texts},{}.{:02}\r\n", cents / 100, cents % 100)
}

/// Text as a cell of a csv. What a spreadsheet would take for a formula gets
/// a quote before it, as whoever chose a title may not be who opens this.
fn cell(text: &str) -> String {
    let formula = text.starts_with(['=', '+', '-', '@', '\t', '\r']);
    let text = if formula {
        format!("'{text}")
    } else {
        text.to_string()
    };
    if text.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text
    }
}

/// What ends a copy that can't be finished, so the browser says that it failed
/// rather than keeping a part of it.
fn cut_off(e: ApiError) -> std::io::Error {
    tracing::error!("nod copy cut off: {}", e.message);
    std::io::Error::other(e.message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_has_the_day_where_the_household_is_and_an_amount() {
        let tz = TimeZone::get("America/New_York").unwrap();
        let at = "2027-01-01T03:00:00Z".parse().unwrap();
        assert_eq!(
            line(at, &tz, ["Mug, blue", "bought", "home", "Alex"], 2_405),
            "2026-12-31,\"Mug, blue\",bought,home,Alex,24.05\r\n"
        );
        assert_eq!(
            line(at, &TimeZone::UTC, ["gum", "small buy", "home", ""], 7),
            "2027-01-01,gum,small buy,home,,0.07\r\n"
        );
    }

    #[test]
    fn a_cell_is_never_a_formula() {
        assert_eq!(cell("a 27\" screen"), "\"a 27\"\" screen\"");
        assert_eq!(cell("=1+1"), "'=1+1");
        assert_eq!(
            cell("=HYPERLINK(\"x\",\"y\")"),
            "\"'=HYPERLINK(\"\"x\"\",\"\"y\"\")\""
        );
        for text in ["+1", "-1", "@a"] {
            assert_eq!(cell(text), format!("'{text}"));
        }
        assert_eq!(cell("socks - 2 pairs"), "socks - 2 pairs");
    }
}
