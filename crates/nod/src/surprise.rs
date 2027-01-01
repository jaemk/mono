//! A gift for the partner, asked for or bought without saying what it is
//! (NOD-94). Until the day picked for it, the request's own row says only that
//! it's a gift, so whatever reads requests shows no more than that, and
//! `hidden` has what it is. Only what whoever asked sees is made from it.

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::items::Item;
use crate::notify::{self, Note};
use crate::requests::{event, lock, own_only, Clean};
use crate::subs::{picked_day, today};
use crate::sweep::{next_after, price, zone, BATCH, PEOPLE};
use common::db::DbPool;
use jiff::{civil::Date, Timestamp, ToSpan};
use jiff_sqlx::ToSqlx;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{PgConnection, Row};

/// What the row of one is called, and the category it is in.
pub const TITLE: &str = "A gift for you";
pub const CATEGORY: &str = "gift";
/// What a notification calls one to the partner. It is the row's title but for
/// the case, which the buttons to answer with ask for (NOD-43).
pub const TO_PARTNER: &str = "a gift for you";
/// What a notification calls one to whoever asked, as the partner may see
/// their phone.
pub const TO_OWNER: &str = "the gift";

/// The SQL for what a notification calls request `r`: `title` to the
/// requester's partner, and `own_title` to the requester.
pub const TITLES: &str =
    "CASE WHEN r.hidden IS NULL THEN r.title ELSE 'a gift for you' END AS title,
     CASE WHEN r.hidden IS NULL THEN r.title ELSE 'the gift' END AS own_title";

/// The SQL that puts what gifts are back on their requests, for those of the
/// condition that follows it.
const SHOW: &str = "UPDATE requests SET
         title = hidden->>'title', category = hidden->>'category', link = hidden->>'link',
         why = coalesce(hidden->>'why', ''), replaces = hidden->>'replaces',
         use_freq = coalesce(hidden->>'use', ''), checked_used = coalesce(hidden->>'checked', ''),
         items = nullif(hidden->'items', 'null'), hidden = NULL, hidden_until = NULL
     WHERE hidden IS NOT NULL AND ";

/// What a gift is, as `hidden` has it: under the names that a request's json
/// has, which it is laid over for the requester.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Details {
    title: String,
    category: String,
    link: Option<String>,
    why: Option<String>,
    replaces: Option<String>,
    #[serde(rename = "use")]
    use_freq: Option<String>,
    checked: Option<String>,
    items: Option<Vec<Item>>,
}

/// What of `d` goes in the request's own row, and what is kept apart from it.
pub fn split(d: &Clean) -> (Clean, Option<Value>) {
    if d.hidden_until.is_none() {
        return (d.clone(), None);
    }
    let some = |s: &String| (!s.is_empty()).then(|| s.clone());
    let details = Details {
        title: d.title.clone(),
        category: d.category.clone(),
        link: d.link.clone(),
        why: some(&d.why),
        replaces: d.replaces.clone(),
        use_freq: some(&d.use_freq),
        checked: some(&d.checked),
        items: (!d.items.is_empty()).then(|| d.items.clone()),
    };
    let row = Clean {
        title: TITLE.to_string(),
        category: CATEGORY.to_string(),
        link: None,
        why: String::new(),
        replaces: None,
        use_freq: String::new(),
        checked: String::new(),
        items: vec![],
        ..d.clone()
    };
    (row, Some(json!(details)))
}

/// `row` as whoever asked knows it, given what is kept apart from it, if
/// anything is.
pub fn whole(row: Clean, hidden: Option<Value>) -> Result<Clean> {
    let Some(hidden) = hidden else { return Ok(row) };
    let d: Details =
        serde_json::from_value(hidden).map_err(|_| ApiError::internal("what a gift is"))?;
    Ok(Clean {
        title: d.title,
        category: d.category,
        link: d.link,
        why: d.why.unwrap_or_default(),
        replaces: d.replaces,
        use_freq: d.use_freq.unwrap_or_default(),
        checked: d.checked.unwrap_or_default(),
        items: d.items.unwrap_or_default(),
        ..row
    })
}

/// The day typed for the partner to see what it is from; blank is none.
pub fn day(me: &Me, raw: Option<&str>) -> Result<Option<Date>> {
    raw.filter(|d| !d.trim().is_empty())
        .map(|d| picked_day(d, today(me), "the day your partner sees what it is"))
        .transpose()
}

/// Whether the day before `until` is over or here, so there is no reminder to
/// wait for.
pub fn near(me: &Me, until: Date) -> Result<bool> {
    Ok(until <= today(me).checked_add(1.day())?)
}

/// Refuse a gift that couldn't be one: there is nobody to give it to, it is a
/// subscription, the partner has seen it on the list of wants, or they pay a
/// part of it (NOD-99).
pub fn check(me: &Me, d: &Clean, want: Option<i64>) -> Result<()> {
    if d.hidden_until.is_none() {
        return Ok(());
    }
    me.partner()?;
    if d.every.is_some() {
        return Err(ApiError::invalid(
            "a subscription can't be kept as a surprise",
        ));
    }
    if want.is_some() {
        return Err(ApiError::invalid(
            "your partner can see what's on your list, so it can't be a surprise",
        ));
    }
    if d.own_share.is_some() {
        return Err(ApiError::invalid(
            "what your partner pays a part of can't be a surprise",
        ));
    }
    Ok(())
}

/// Request `id` and the gifts it was asked again from or as, which are the
/// same surprise.
async fn chain(conn: &mut PgConnection, id: i64) -> Result<Vec<i64>> {
    Ok(sqlx::query_scalar(
        "WITH RECURSIVE earlier AS (
             SELECT id, prior_id FROM requests WHERE id = $1
             UNION SELECT p.id, p.prior_id FROM requests p JOIN earlier e ON p.id = e.prior_id),
         later AS (
             SELECT id FROM requests WHERE id = $1
             UNION SELECT n.id FROM requests n JOIN later l ON n.prior_id = l.id)
         SELECT r.id FROM requests r WHERE r.hidden IS NOT NULL
             AND r.id IN (SELECT id FROM earlier UNION SELECT id FROM later)
         ORDER BY r.id",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?)
}

/// Hide `id` and what it was asked again from until `until`.
pub async fn move_to(conn: &mut PgConnection, me: &Me, id: i64, until: Date) -> Result<()> {
    let near = near(me, until)?;
    for id in chain(conn, id).await? {
        let was: Option<jiff_sqlx::Date> = sqlx::query_scalar(
            "UPDATE requests r SET hidden_until = $2, hidden_told = $3
             FROM (SELECT hidden_until AS was FROM requests WHERE id = $1 FOR UPDATE) o
             WHERE r.id = $1 AND o.was <> $2 RETURNING o.was",
        )
        .bind(id)
        .bind(until.to_sqlx())
        .bind(near)
        .fetch_optional(&mut *conn)
        .await?;
        if let Some(was) = was {
            let data = json!({ "from": was.to_jiff(), "until": until });
            event(conn, id, Some(me), "gift_day", data).await?;
        }
    }
    Ok(())
}

/// Pick another day for the partner to see what a gift is from, or with none,
/// let them see it now.
pub async fn keep(db: &DbPool, me: &Me, id: i64, raw: Option<&str>) -> Result<()> {
    let mut tx = db.begin().await?;
    let r = lock(&mut tx, me, id).await?;
    own_only(&r, me)?;
    let Some(was) = r.hidden_until else {
        return Err(ApiError::conflict("your partner can see what it is"));
    };
    if raw.map(str::trim) == Some(was.to_string().as_str()) {
        return Ok(());
    }
    match day(me, raw)? {
        Some(until) => move_to(&mut tx, me, id, until).await?,
        None => {
            for id in chain(&mut tx, id).await? {
                show(&mut tx, id).await?;
                event(&mut tx, id, Some(me), "shown", json!({})).await?;
            }
        }
    }
    tx.commit().await?;
    Ok(())
}

async fn show(conn: &mut PgConnection, id: i64) -> Result<()> {
    sqlx::query(sqlx::AssertSqlSafe(format!("{SHOW} id = $1")))
        .bind(id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Put what `member`'s gifts are back on them, once who they were for left
/// (NOD-76).
pub async fn show_all(conn: &mut PgConnection, member: i64) -> Result<()> {
    sqlx::query(sqlx::AssertSqlSafe(format!("{SHOW} requester_id = $1")))
        .bind(member)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Let partners see the gifts whose day has come, and the day before, remind
/// who asked, a batch of them with ids after `after`. The count of both, and
/// the id the next batch begins after, if there may be one.
pub async fn sweep(
    conn: &mut PgConnection,
    now: Timestamp,
    after: i64,
) -> Result<(u64, Option<i64>)> {
    // a day ahead of the server's date, as it may be in the household; each
    // is then held to the household's own
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT r.id, r.requester_id, r.price_cents, r.every, r.hidden_until, r.hidden_told,
             now() AS now, EXISTS (SELECT 1 FROM requests n
                 WHERE n.prior_id = r.id AND n.hidden IS NOT NULL) AS again, {PEOPLE}
         FROM requests r
         WHERE r.hidden IS NOT NULL AND r.id > $1
             AND r.hidden_until <= current_date + CASE WHEN r.hidden_told THEN 1 ELSE 2 END
         ORDER BY r.id LIMIT $2 FOR UPDATE OF r"
    )))
    .bind(after)
    .bind(BATCH)
    .fetch_all(&mut *conn)
    .await?;
    let mut done = 0;
    for row in &rows {
        let id: i64 = row.get("id");
        let tz = zone(row);
        let today = row
            .get::<jiff_sqlx::Timestamp, _>("now")
            .to_jiff()
            .to_zoned_datetime(tz.clone())
            .date();
        let until = row.get::<jiff_sqlx::Date, _>("hidden_until").to_jiff();
        if until <= today {
            show(conn, id).await?;
            event(conn, id, None, "shown", json!({})).await?;
            done += 1;
            continue;
        }
        if row.get("hidden_told") || until > today.checked_add(1.day())? {
            continue;
        }
        sqlx::query("UPDATE requests SET hidden_told = true WHERE id = $1")
            .bind(id)
            .execute(&mut *conn)
            .await?;
        // the one it was asked again as says it
        if row.get("again") {
            continue;
        }
        let partner: Option<String> = row.get("partner");
        notify::add_from(
            conn,
            Note {
                member: row.get("requester_id"),
                kind: "showing",
                request: Some(id),
                title: format!(
                    "{} sees what your gift is tomorrow",
                    partner.as_deref().unwrap_or("Your partner")
                ),
                body: format!(
                    "{}. Pick a later day if you haven't given it yet.",
                    price(row)
                ),
            },
            now,
            notify::by_day(now, &tz)?,
        )
        .await?;
        done += 1;
    }
    Ok((done, next_after(&rows)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked() -> Clean {
        Clean {
            title: "Garden shears".into(),
            price_cents: 6_000,
            every: None,
            category: "home".into(),
            link: Some("https://felco.com/2".into()),
            why: "Hers are blunt.".into(),
            replaces: None,
            use_freq: "".into(),
            checked: "".into(),
            items: vec![],
            offer_ends: "2027-01-02".parse().ok(),
            hidden_until: None,
            own_share: None,
        }
    }

    #[test]
    fn what_a_gift_is_goes_apart_from_the_row_and_comes_back() {
        let open = asked();
        assert_eq!(split(&open), (open.clone(), None));
        assert_eq!(whole(open.clone(), None).unwrap(), open);

        let item = |title: &str| Item {
            title: title.into(),
            price_cents: Some(3_000),
            link: None,
        };
        for items in [vec![], vec![item("shears"), item("gloves")]] {
            let gift = Clean {
                hidden_until: "2027-02-14".parse().ok(),
                items,
                ..asked()
            };
            let (row, hidden) = split(&gift);
            // only what the partner decides by is left
            assert_eq!(
                row,
                Clean {
                    title: TITLE.into(),
                    price_cents: 6_000,
                    every: None,
                    category: CATEGORY.into(),
                    link: None,
                    why: "".into(),
                    replaces: None,
                    use_freq: "".into(),
                    checked: "".into(),
                    items: vec![],
                    offer_ends: gift.offer_ends,
                    hidden_until: gift.hidden_until,
                    own_share: None,
                }
            );
            // the names are those of a request's json, and blanks null as there
            let kept = hidden.clone().unwrap();
            assert_eq!(kept["title"], "Garden shears");
            assert_eq!(kept["use"], Value::Null);
            assert_eq!(whole(row, hidden).unwrap(), gift);
        }
        assert!(whole(asked(), Some(json!({ "title": "x" }))).is_err());
    }

    #[test]
    fn a_notification_names_a_gift_so_its_buttons_find_it() {
        assert_eq!(TITLE.to_lowercase(), TO_PARTNER);
        for name in [TO_PARTNER, TO_OWNER] {
            assert!(TITLES.contains(&format!("'{name}'")), "{name}");
        }
    }
}
