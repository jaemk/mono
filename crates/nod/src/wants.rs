//! What a member wants and hasn't asked for (NOD-65). It isn't a request: no
//! rule applies to it, nobody decides on it, and it counts toward nothing.

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::money::check_price;
use crate::requests::{check_link, full, optional, text, MAX_NOTE_CHARS, MAX_TITLE_CHARS};
use crate::subs::Every;
use common::db::DbPool;
use serde::Deserialize;
use serde_json::Value;
use sqlx::PgConnection;

/// How long one off the list can still be put back.
const KEEP_DAYS: i32 = 30;
/// The most on a list, and the most off it kept to put back (NOD-72).
pub const MAX_WANTS: i64 = 500;
pub const MAX_OFF: i64 = 100;

/// A want as added or edited. Only the title is needed.
#[derive(Debug, Deserialize)]
pub struct Want {
    pub title: String,
    #[serde(default)]
    pub price_cents: Option<i64>,
    #[serde(default)]
    pub every: Option<String>,
    #[serde(default)]
    pub link: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
}

/// A [`Want`] that passed its checks.
struct Clean {
    title: String,
    price_cents: Option<i64>,
    every: Option<Every>,
    link: Option<String>,
    note: Option<String>,
}

impl Want {
    fn clean(&self) -> Result<Clean> {
        let price_cents = self
            .price_cents
            .map(|cents| check_price(cents, "price"))
            .transpose()?;
        Ok(Clean {
            title: text(&self.title, "title", 1, MAX_TITLE_CHARS, false)?,
            price_cents,
            // how often says nothing without how much
            every: Every::asked(self.every.as_deref())?.filter(|_| price_cents.is_some()),
            link: check_link(self.link.as_deref())?,
            note: optional(self.note.as_deref(), "note", MAX_NOTE_CHARS, true)?,
        })
    }
}

/// `member`'s list as `me` sees it, the newest first. The gift mark shows
/// only to their partner, with the marked ones last (NOD-25).
pub async fn list(conn: &mut PgConnection, me: &Me, member: i64) -> Result<Value> {
    let theirs = member != me.id();
    Ok(sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', w.id, 'title', w.title, 'price_cents', w.price_cents, 'every', w.every,
             'link', w.link, 'note', w.note, 'added', w.added)
             || CASE WHEN $2 THEN jsonb_build_object('gift', w.gift) ELSE '{}'::jsonb END
             ORDER BY ($2 AND w.gift), w.added DESC, w.id DESC), '[]')
         FROM wants w WHERE w.member_id = $1 AND w.ended IS NULL",
    )
    .bind(member)
    .bind(theirs)
    .fetch_one(&mut *conn)
    .await?)
}

/// Add to `me`'s list. The very same thing already on it isn't added twice.
pub async fn add(db: &DbPool, me: &Me, want: &Want) -> Result<i64> {
    let w = want.clean()?;
    let mut tx = db.begin().await?;
    // one at a time, so a second try waits to see the first
    sqlx::query("SELECT 1 FROM members WHERE id = $1 FOR NO KEY UPDATE")
        .bind(me.id())
        .execute(&mut *tx)
        .await?;
    let same: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM wants
         WHERE member_id = $1 AND ended IS NULL AND title = $2
             AND price_cents IS NOT DISTINCT FROM $3 AND every IS NOT DISTINCT FROM $4
             AND link IS NOT DISTINCT FROM $5 AND note IS NOT DISTINCT FROM $6
         LIMIT 1",
    )
    .bind(me.id())
    .bind(&w.title)
    .bind(w.price_cents)
    .bind(w.every.map(Every::as_str))
    .bind(&w.link)
    .bind(&w.note)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(id) = same {
        return Ok(id);
    }
    let on: i64 =
        sqlx::query_scalar("SELECT count(*) FROM wants WHERE member_id = $1 AND ended IS NULL")
            .bind(me.id())
            .fetch_one(&mut *tx)
            .await?;
    if on >= MAX_WANTS {
        return Err(full("the list is full; take something off it first"));
    }
    // each one added may have taken the place of another
    sqlx::query(
        "DELETE FROM wants WHERE id IN (
             SELECT id FROM wants WHERE member_id = $1 AND ended IS NOT NULL
             ORDER BY ended DESC, id DESC OFFSET $2)",
    )
    .bind(me.id())
    .bind(MAX_OFF)
    .execute(&mut *tx)
    .await?;
    let id = sqlx::query_scalar(
        "INSERT INTO wants (member_id, title, price_cents, every, link, note)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
    )
    .bind(me.id())
    .bind(&w.title)
    .bind(w.price_cents)
    .bind(w.every.map(Every::as_str))
    .bind(&w.link)
    .bind(&w.note)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(id)
}

fn found(rows: u64) -> Result<()> {
    if rows == 0 {
        return Err(ApiError::not_found("want"));
    }
    Ok(())
}

/// Change one on `me`'s list, which keeps its gift mark.
pub async fn edit(db: &DbPool, me: &Me, id: i64, want: &Want) -> Result<()> {
    let w = want.clean()?;
    let done = sqlx::query(
        "UPDATE wants SET title = $3, price_cents = $4, every = $5, link = $6, note = $7
         WHERE id = $1 AND member_id = $2 AND ended IS NULL",
    )
    .bind(id)
    .bind(me.id())
    .bind(&w.title)
    .bind(w.price_cents)
    .bind(w.every.map(Every::as_str))
    .bind(&w.link)
    .bind(&w.note)
    .execute(db)
    .await?;
    found(done.rows_affected())
}

/// Take one off `me`'s list, or put it back as it was.
pub async fn set_ended(db: &DbPool, me: &Me, id: i64, ended: bool) -> Result<()> {
    let done = sqlx::query(
        "UPDATE wants SET ended = CASE WHEN $3 THEN coalesce(ended, now()) END
         WHERE id = $1 AND member_id = $2",
    )
    .bind(id)
    .bind(me.id())
    .bind(ended)
    .execute(db)
    .await?;
    found(done.rows_affected())
}

/// Take `me`'s want `id` off the list as it's asked for or logged, returning
/// its gift mark. One already off it is nothing to stop for.
pub async fn take(conn: &mut PgConnection, me: &Me, id: i64) -> Result<bool> {
    let gift: Option<bool> = sqlx::query_scalar(
        "UPDATE wants SET ended = now()
         WHERE id = $1 AND member_id = $2 AND ended IS NULL RETURNING gift",
    )
    .bind(id)
    .bind(me.id())
    .fetch_optional(&mut *conn)
    .await?;
    Ok(gift.unwrap_or(false))
}

/// Mark something the partner wants as given as a gift, or unmark it
/// (NOD-25).
pub async fn gift(db: &DbPool, me: &Me, id: i64, gift: bool) -> Result<()> {
    let done = sqlx::query(
        "UPDATE wants SET gift = $3 WHERE id = $1 AND member_id = $2 AND ended IS NULL",
    )
    .bind(id)
    .bind(me.partner()?.id)
    .bind(gift)
    .execute(db)
    .await?;
    found(done.rows_affected())
}

/// Forget what has been off a list for a while.
pub async fn sweep(db: &DbPool) -> Result<u64> {
    Ok(
        sqlx::query("DELETE FROM wants WHERE ended < now() - make_interval(days => $1)")
            .bind(KEEP_DAYS)
            .execute(db)
            .await?
            .rows_affected(),
    )
}
