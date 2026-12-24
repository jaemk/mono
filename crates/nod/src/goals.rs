//! What a member is saving for (NOD-62): money not spent (NOD-23) since they
//! set it counts toward its price.

use crate::accounts::Me;
use crate::error::Result;
use crate::money::check_price;
use crate::requests::{text, MAX_TITLE_CHARS};
use crate::summary;
use common::db::DbPool;
use jiff::{Timestamp, ToSpan};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{PgConnection, Row};

#[derive(Debug, Deserialize)]
pub struct Goal {
    pub title: String,
    pub price_cents: i64,
}

/// Set `me`'s goal, or change the one there is, which keeps what counted
/// toward it.
pub async fn set(db: &DbPool, me: &Me, goal: &Goal) -> Result<()> {
    let title = text(&goal.title, "what it's for", 1, MAX_TITLE_CHARS, false)?;
    let price = check_price(goal.price_cents, "price")?;
    sqlx::query(
        "INSERT INTO goals (member_id, title, price_cents) VALUES ($1, $2, $3)
         ON CONFLICT (member_id) DO UPDATE SET title = $2, price_cents = $3",
    )
    .bind(me.id())
    .bind(&title)
    .bind(price)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn remove(db: &DbPool, me: &Me) -> Result<()> {
    sqlx::query("DELETE FROM goals WHERE member_id = $1")
        .bind(me.id())
        .execute(db)
        .await?;
    Ok(())
}

/// `me`'s goal with what counts toward it so far, or null with none set.
pub async fn load(conn: &mut PgConnection, me: &Me) -> Result<Value> {
    let row = sqlx::query("SELECT title, price_cents, started FROM goals WHERE member_id = $1")
        .bind(me.id())
        .fetch_optional(&mut *conn)
        .await?;
    let Some(row) = row else {
        return Ok(Value::Null);
    };
    let started = row.get::<jiff_sqlx::Timestamp, _>("started").to_jiff();
    // the database's clock may be a little ahead of this one's
    let end = Timestamp::now() + 1.hour();
    let kept = summary::kept(conn, me.id(), started, end).await?;
    Ok(json!({
        "title": row.get::<String, _>("title"),
        "price_cents": row.get::<i64, _>("price_cents"),
        "started": started,
        "kept_cents": kept,
    }))
}
