//! What members are told about (NOD-27). A row is written in the same
//! transaction as the change it describes; a push only says to come and get
//! them (NOD-28).

use crate::accounts::Me;
use crate::error::Result;
use crate::hearing::Hearing;
use crate::money::days_text;
use crate::requests::version;
use crate::subs::{by_year, per, Every};
use common::db::DbPool;
use jiff::{civil::Time, tz::TimeZone, Timestamp};
use jiff_sqlx::ToSqlx;
use serde_json::{json, Value};
use sqlx::PgConnection;

/// The hour that what is due on a day, at no time of it, is said from
/// (NOD-51).
const DAY_STARTS: i8 = 8;
/// Most notifications one fetch returns.
pub const FETCH_LIMIT: i64 = 20;
/// Notifications are kept this long, then swept.
const KEPT_DAYS: i32 = 30;

/// One notification for a member.
pub struct Note<'a> {
    pub member: i64,
    pub kind: &'a str,
    pub request: Option<i64>,
    pub title: String,
    pub body: String,
}

impl Note<'_> {
    /// Where a tap takes the member: the request, the stats for a recap, the
    /// page of no-buys for one, that of goals for the shared one, the account
    /// page for an app connected there, a password reset, or an email address,
    /// the first page for a partner who left, or the rules page.
    fn url(&self) -> String {
        match (self.request, self.kind) {
            (Some(id), _) => format!("/nod/r/{id}"),
            (None, "recap") => "/nod/stats".to_string(),
            (None, "no_buy") => "/nod/no-buy".to_string(),
            (None, "goal") => "/nod/goal".to_string(),
            (None, "agent" | "reset" | "email") => "/nod/account".to_string(),
            (None, "left") => "/nod".to_string(),
            (None, _) => "/nod/settings".to_string(),
        }
    }
}

/// Notify a member of what was just done, unless they turned that off
/// (NOD-88), once any quiet hours of theirs are over (NOD-51).
pub async fn add(conn: &mut PgConnection, note: Note<'_>) -> Result<()> {
    let now = Timestamp::now();
    add_from(conn, note, now, now).await
}

/// [`add`] a notification at `now` that is to be said at `from`, or as soon
/// after as quiet hours let it.
pub async fn add_from(
    conn: &mut PgConnection,
    note: Note<'_>,
    now: Timestamp,
    from: Timestamp,
) -> Result<()> {
    let hearing = Hearing::of(conn, note.member).await?;
    if hearing.mutes(note.kind) {
        return Ok(());
    }
    insert(conn, note, &hearing, now, from).await
}

/// Tell `me` that their agent, if it was one, did what isn't about a request,
/// in case it misread them or was tricked into it (NOD-67), whatever they
/// turned off. `did` is all nod's words, and the app chose its name, so that is
/// in quotes.
pub async fn agent_did(
    conn: &mut PgConnection,
    me: &Me,
    kind: &str,
    did: String,
    what: &str,
) -> Result<()> {
    let Some(agent) = &me.agent else {
        return Ok(());
    };
    let note = Note {
        member: me.id(),
        kind,
        request: None,
        title: did,
        body: format!(
            "{what}, through \"{agent}\". If that isn't what you wanted, tap to change it."
        ),
    };
    let hearing = Hearing::of(conn, note.member).await?;
    let now = Timestamp::now();
    insert(conn, note, &hearing, now, now).await
}

/// Write a notification, held while it isn't to be shown or pushed yet. What it
/// says of a request is as of its last event, so that is written first.
async fn insert(
    conn: &mut PgConnection,
    note: Note<'_>,
    hearing: &Hearing,
    now: Timestamp,
    from: Timestamp,
) -> Result<()> {
    let quiet_until = match &hearing.quiet {
        Some(q) => q.over(from)?,
        None => None,
    };
    let hold_until = quiet_until.or((from > now).then_some(from));
    sqlx::query(concat!(
        "INSERT INTO notifications (member_id, kind, request_id, title, body, url, hold_until,
             request_version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, (SELECT ",
        version!(),
        " FROM requests r WHERE r.id = $3))"
    ))
    .bind(note.member)
    .bind(note.kind)
    .bind(note.request)
    .bind(&note.title)
    .bind(&note.body)
    .bind(note.url())
    .bind(hold_until.map(|t| t.to_sqlx()))
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// When to say what is due on the day `now` is in, at no time of it: now, or
/// from [`DAY_STARTS`] if it's earlier.
pub fn by_day(now: Timestamp, tz: &TimeZone) -> Result<Timestamp> {
    let here = now.to_zoned_datetime(tz.clone());
    if here.hour() >= DAY_STARTS {
        return Ok(now);
    }
    let starts = here.date().at(DAY_STARTS, 0, 0, 0);
    Ok(starts.to_zoned_datetime(tz.clone())?.timestamp())
}

/// When to say what was due at `due`: now, or [`by_day`] if that was as a day
/// began, so that it is of the day.
pub fn once_due(now: Timestamp, due: Timestamp, tz: &TimeZone) -> Result<Timestamp> {
    if due.to_zoned_datetime(tz.clone()).time() == Time::midnight() {
        by_day(now, tz)
    } else {
        Ok(now)
    }
}

/// Let the notifications held until `now` or before go out, each as the
/// newest there is, so a device that has fetched later ones still gets it.
/// One that asks for something that was settled meanwhile says nothing anymore,
/// and is deleted. The count of those let out.
pub async fn release(conn: &mut PgConnection, now: Timestamp) -> Result<u64> {
    sqlx::query(
        "DELETE FROM notifications n USING requests r
         WHERE n.hold_until <= $1 AND r.id = n.request_id AND NOT CASE n.kind
             WHEN 'ending' THEN r.state = 'approved' AND r.ending_notified
             WHEN 'worth' THEN r.state = 'bought' AND r.worth_rating IS NULL AND NOT r.worth_dismissed
             WHEN 'use' THEN r.state = 'bought' AND r.used IS NULL AND NOT r.used_dismissed
             WHEN 'still' THEN r.check_due AND r.cancelled_at IS NULL
             WHEN 'return' THEN r.state = 'bought' AND r.return_due
             WHEN 'ask_time' THEN r.state IN ('approved', 'expired') AND r.time_asked
             WHEN 'offer' THEN r.state IN ('cooling', 'waiting') AND r.offer_told
             WHEN 'offer_yours' THEN r.state IN ('approved', 'todo') AND r.offer_told
             WHEN 'showing' THEN r.hidden_told AND r.hidden_until IS NOT NULL
             ELSE n.kind NOT IN ('waiting', 'nudge', 'done', 'back', 'ready')
                 OR r.state = 'waiting' END",
    )
    .bind(now.to_sqlx())
    .execute(&mut *conn)
    .await?;
    Ok(sqlx::query(
        "UPDATE notifications n SET id = d.new_id, hold_until = NULL, created = now()
         FROM (SELECT h.id, nextval(pg_get_serial_sequence('notifications', 'id')) AS new_id
               FROM (SELECT id FROM notifications WHERE hold_until <= $1 ORDER BY id) h) d
         WHERE n.id = d.id",
    )
    .bind(now.to_sqlx())
    .execute(&mut *conn)
    .await?
    .rows_affected())
}

/// A notification's json, over a row `n` of `notifications`. `member` is who
/// it is for, and `with` their partner's name there, or nothing without one, if
/// they are in other households too (NOD-86). `price_cents` is that of the request it asks the member to decide on, while it still
/// waits for them as it was when the notification was written (NOD-43),
/// `version` which one of it that is, and `let_go_cents` that of their own request
/// done cooling off or back from later, while they can still let it go
/// undecided (NOD-47). `more_days` is how much longer they may give an
/// approval they are asked for more time on, and `ask_time` whether they may
/// ask for it on their own one about to end (NOD-52). `every` is how often
/// what it's about is paid, and `still` whether "still using it?" waits for
/// an answer (NOD-57), as `keeping` is for something to return soon (NOD-61).
pub const NOTE_JSON: &str = concat!(
    "jsonb_build_object(
    'id', n.id, 'member', n.member_id, 'with', (
        SELECT coalesce(p.name, '') FROM members m LEFT JOIN members p
            ON p.household_id = m.household_id AND p.id <> m.id AND p.left_at IS NULL
        WHERE m.id = n.member_id AND (m.account_id IS NOT NULL
            OR EXISTS (SELECT 1 FROM members o WHERE o.account_id = m.id))),
    'kind', n.kind, 'request_id', n.request_id, 'title', n.title,
    'body', n.body, 'url', n.url, 'created', n.created,
    'price_cents', CASE WHEN n.kind IN ('waiting', 'nudge', 'back', 'done', 'offer') THEN (
        SELECT r.price_cents FROM requests r
        WHERE r.id = n.request_id AND r.state = 'waiting' AND r.requester_id <> n.member_id
            AND n.request_version = ",
    version!(),
    ") END,
    'version', n.request_version,
    'let_go_cents', CASE WHEN n.kind IN ('ready', 'back') THEN (
        SELECT r.price_cents FROM requests r
        WHERE r.id = n.request_id AND r.state = 'waiting' AND r.requester_id = n.member_id) END,
    'more_days', CASE WHEN n.kind = 'ask_time' THEN (
        SELECT u.approval_days FROM requests r JOIN rules u ON u.member_id = r.requester_id
        WHERE r.id = n.request_id AND r.state IN ('approved', 'expired')
            AND r.requester_id <> n.member_id AND r.time_asked
            AND NOT EXISTS (SELECT 1 FROM requests x WHERE x.prior_id = r.id)) END,
    'ask_time', n.kind = 'ending' AND EXISTS (
        SELECT 1 FROM requests r WHERE r.id = n.request_id AND r.state = 'approved'
            AND r.requester_id = n.member_id AND NOT r.time_asked AND NOT r.auto_approved),
    'every', (SELECT r.every FROM requests r WHERE r.id = n.request_id),
    'still', n.kind = 'still' AND EXISTS (
        SELECT 1 FROM requests r WHERE r.id = n.request_id AND r.check_due
            AND r.cancelled_at IS NULL AND r.requester_id = n.member_id),
    'keeping', n.kind = 'return' AND EXISTS (
        SELECT 1 FROM requests r WHERE r.id = n.request_id AND r.return_due
            AND r.state = 'bought' AND coalesce(r.buyer_id, r.requester_id) = n.member_id))"
);

/// Turn each notification's `price_cents` into `decide`, and its
/// `let_go_cents` into `let_go`, what its buttons need: the price, and as text, and
/// the version, so that a button approves nothing edited after. `more_days`
/// becomes `more_time`, those days as text.
pub fn with_buttons(mut notes: Value) -> Value {
    for n in notes.as_array_mut().into_iter().flatten() {
        let Some(n) = n.as_object_mut() else { continue };
        let every = n.get("every").and_then(|e| e.as_str()).map(Every::stored);
        let version = n.remove("version");
        if let Some(c) = n.remove("price_cents").and_then(|c| c.as_i64()) {
            n.insert(
                "decide".to_string(),
                json!({ "price_cents": c, "every": every, "price": per(c, every),
                        "version": version }),
            );
        }
        if let Some(c) = n.remove("let_go_cents").and_then(|c| c.as_i64()) {
            n.insert(
                "let_go".to_string(),
                json!({ "price_cents": c, "price": by_year(c, every) }),
            );
        }
        if let Some(days) = n.remove("more_days").and_then(|d| d.as_i64()) {
            n.insert("more_time".to_string(), json!(days_text(days as i32)));
        }
    }
    notes
}

/// The unseen notifications of an account, in all of its households, oldest
/// first, marked seen as they are handed over (NOD-28).
pub async fn take_unseen(db: &DbPool, account: i64) -> Result<Value> {
    let v: Value = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "WITH taken AS (
             UPDATE notifications SET seen = true
             WHERE id IN (SELECT id FROM notifications
                          WHERE member_id IN (
                                  SELECT id FROM members WHERE id = $1 OR account_id = $1)
                              AND NOT seen AND hold_until IS NULL
                          ORDER BY id LIMIT $2)
             RETURNING *
         )
         SELECT coalesce(jsonb_agg({NOTE_JSON} ORDER BY n.id), '[]') FROM taken n"
    )))
    .bind(account)
    .bind(FETCH_LIMIT)
    .fetch_one(db)
    .await?;
    Ok(with_buttons(v))
}

/// Delete notifications older than [`KEPT_DAYS`], seen or not: a member with
/// no subscribed device never sees theirs.
pub async fn sweep(db: &DbPool) -> Result<u64> {
    Ok(sqlx::query(
        "DELETE FROM notifications
         WHERE created < now() - make_interval(days => $1)",
    )
    .bind(KEPT_DAYS)
    .execute(db)
    .await?
    .rows_affected())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_due_on_a_day_is_said_from_eight_where_the_household_is() {
        let tz = TimeZone::get("America/New_York").unwrap();
        let at = |s: &str| s.parse::<Timestamp>().unwrap();
        let said = |now: &str| by_day(at(now), &tz).unwrap();
        // midnight, 7:59 am, 8 am, and 11 pm
        let morning = at("2027-01-16T13:00:00Z");
        assert_eq!(said("2027-01-16T05:00:00Z"), morning);
        assert_eq!(said("2027-01-16T12:59:59Z"), morning);
        assert_eq!(said("2027-01-16T13:00:00Z"), morning);
        assert_eq!(said("2027-01-17T04:00:00Z"), at("2027-01-17T04:00:00Z"));
        // due at a time, it's said then, at any hour
        let now = at("2027-01-16T05:00:10Z");
        let due = |s: &str| once_due(now, at(s), &tz).unwrap();
        assert_eq!(due("2027-01-16T05:00:00Z"), morning);
        assert_eq!(due("2027-01-16T05:00:05Z"), now);
        assert_eq!(due("2027-01-16T00:00:00Z"), now);
    }
}
