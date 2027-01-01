//! What a member is saving for (NOD-62), and what both of them are (NOD-98):
//! money not spent (NOD-23) since it was set counts toward its price.

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::money::{check_price, dollars};
use crate::notify::{self, Note};
use crate::requests::{text, MAX_TITLE_CHARS};
use crate::summary;
use common::db::DbPool;
use jiff::{Timestamp, ToSpan};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{postgres::PgRow, PgConnection, Row};

#[derive(Debug, Deserialize)]
pub struct Goal {
    pub title: String,
    pub price_cents: i64,
}

impl Goal {
    /// The name and the price, if they can be saved.
    fn check(&self) -> Result<(String, i64)> {
        Ok((
            text(&self.title, "what it's for", 1, MAX_TITLE_CHARS, false)?,
            check_price(self.price_cents, "price")?,
        ))
    }
}

/// Set `me`'s goal, or change the one there is, which keeps what counted
/// toward it.
pub async fn set(db: &DbPool, me: &Me, goal: &Goal) -> Result<()> {
    let (title, price) = goal.check()?;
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

/// Set what `me` and their partner save for together, or change it, as
/// [`set`] does, and tell the partner.
pub async fn set_shared(db: &DbPool, me: &Me, goal: &Goal) -> Result<()> {
    let partner = me.partner()?;
    let (title, price) = goal.check()?;
    let mut tx = db.begin().await?;
    // they can't leave, which ends it, until this is done
    let here: Option<i64> =
        sqlx::query_scalar("SELECT id FROM members WHERE id = $1 AND left_at IS NULL FOR SHARE")
            .bind(partner.id)
            .fetch_optional(&mut *tx)
            .await?;
    if here.is_none() {
        return Err(ApiError::conflict(format!("{} left nod", partner.name)));
    }
    let was: Option<(String, i64)> = sqlx::query_as(
        "SELECT title, price_cents FROM shared_goals WHERE household_id = $1 FOR UPDATE",
    )
    .bind(me.household())
    .fetch_optional(&mut *tx)
    .await?;
    let what = format!("{title}, {}", dollars(price));
    if was.as_ref().is_some_and(|w| *w == (title.clone(), price)) {
        return Ok(());
    }
    sqlx::query(
        "INSERT INTO shared_goals (household_id, title, price_cents) VALUES ($1, $2, $3)
         ON CONFLICT (household_id) DO UPDATE SET title = $2, price_cents = $3",
    )
    .bind(me.household())
    .bind(&title)
    .bind(price)
    .execute(&mut *tx)
    .await?;
    let (did, body) = match was {
        None => (
            "set",
            format!("{what}. What either of you asks for and doesn't buy counts toward it."),
        ),
        Some(_) => ("changed", format!("It's now {what}.")),
    };
    tell(&mut tx, me, did, &body, &what).await?;
    tx.commit().await?;
    Ok(())
}

/// Remove what they save for together, and tell the partner.
pub async fn remove_shared(db: &DbPool, me: &Me) -> Result<()> {
    let mut tx = db.begin().await?;
    let was: Option<(String, i64)> = sqlx::query_as(
        "DELETE FROM shared_goals WHERE household_id = $1 RETURNING title, price_cents",
    )
    .bind(me.household())
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((title, price)) = was {
        let what = format!("{title}, {}", dollars(price));
        tell(&mut tx, me, "removed", &format!("It was {what}."), &what).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Tell the partner what `me` did to the shared goal, and `me` if it was an
/// agent of theirs.
async fn tell(conn: &mut PgConnection, me: &Me, did: &str, body: &str, what: &str) -> Result<()> {
    if let Some(partner) = &me.partner {
        let name = &me.member.name;
        let title = if did == "set" {
            format!("{name} set a goal for both of you")
        } else {
            format!("{name} {did} your shared goal")
        };
        let note = Note {
            member: partner.id,
            kind: "goal",
            request: None,
            title,
            body: body.to_string(),
        };
        notify::add(conn, note).await?;
    }
    let did = format!("An agent {did} your shared goal for you");
    notify::agent_did(conn, me, "goal", did, what).await
}

/// A goal from its `row`, with what `members` didn't spend since it was set,
/// or null with none set.
async fn with_kept(
    conn: &mut PgConnection,
    row: Option<PgRow>,
    members: impl Iterator<Item = i64>,
) -> Result<Value> {
    let Some(row) = row else {
        return Ok(Value::Null);
    };
    let started = row.get::<jiff_sqlx::Timestamp, _>("started").to_jiff();
    // the database's clock may be a little ahead of this one's
    let end = Timestamp::now() + 1.hour();
    let mut kept = 0;
    for member in members {
        kept += summary::kept(conn, member, started, end).await?;
    }
    Ok(json!({
        "title": row.get::<String, _>("title"),
        "price_cents": row.get::<i64, _>("price_cents"),
        "started": started,
        "kept_cents": kept,
    }))
}

/// `me`'s goal with what counts toward it so far, or null with none set.
pub async fn load(conn: &mut PgConnection, me: &Me) -> Result<Value> {
    let row = sqlx::query("SELECT title, price_cents, started FROM goals WHERE member_id = $1")
        .bind(me.id())
        .fetch_optional(&mut *conn)
        .await?;
    with_kept(conn, row, std::iter::once(me.id())).await
}

/// What they save for together, as [`load`] has their own.
pub async fn load_shared(conn: &mut PgConnection, me: &Me) -> Result<Value> {
    let row =
        sqlx::query("SELECT title, price_cents, started FROM shared_goals WHERE household_id = $1")
            .bind(me.household())
            .fetch_optional(&mut *conn)
            .await?;
    let members = std::iter::once(me.id()).chain(me.partner.as_ref().map(|p| p.id));
    with_kept(conn, row, members).await
}
