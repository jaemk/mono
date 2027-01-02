//! What an operator does, as `mono plume ...` (PLUME-17, PLUME-34). `bin/plume-admin.sh` runs it on
//! a machine of the app.

use crate::accounts::{self, normalize_username};
use crate::error::ApiError;
use crate::{groups, invitations, safety, words, Config};
use anyhow::{anyhow, bail, Result};
use common::db::DbPool;
use serde_json::Value;
use sqlx::Row;

pub const USAGE: &str =
    "mono plume invite                 a link that makes an account (one use, 14 days)
mono plume reports                open reports
mono plume report ID              what a report is about
mono plume close ID               close a report
mono plume suspend USERNAME       keep someone from signing in
mono plume unsuspend USERNAME     let them in again
mono plume delete USERNAME        delete an account
mono plume groups                 all groups, with their ids and owners
mono plume delete-group ID        delete a group";

/// Do what `args` say, returning what to print.
pub async fn run(config: &Config, args: &[String]) -> Result<String> {
    let db = common::db::init_pool_sized(&config.database_url, 1)?;
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args[..] {
        ["invite"] => {
            let token = invitations::make_operator_link(&db).await.map_err(said)?;
            Ok(config.url(&format!("/join/{token}")))
        }
        ["reports"] => reports(&db).await,
        ["report", id] => report(&db, number(id)?).await,
        ["close", id] => close(&db, number(id)?).await,
        ["suspend", username] => {
            let (id, username) = member(&db, username).await?;
            let mut tx = db.begin().await?;
            safety::suspend(&mut tx, id).await.map_err(said)?;
            tx.commit().await?;
            Ok(format!("{username} is suspended"))
        }
        ["unsuspend", username] => {
            let (id, username) = member(&db, username).await?;
            sqlx::query("UPDATE members SET suspended = NULL WHERE id = $1")
                .bind(id)
                .execute(&db)
                .await?;
            Ok(format!("{username} can sign in"))
        }
        ["delete", username] => {
            let (id, username) = member(&db, username).await?;
            let mut tx = db.begin().await?;
            match accounts::remove(&mut tx, id).await {
                Ok(()) => {}
                Err(e) if e.code == "owns_a_group" => {
                    bail!("{username} owns a group; delete it first (mono plume groups)")
                }
                Err(e) => return Err(said(e)),
            }
            tx.commit().await?;
            Ok(format!("{username} is deleted"))
        }
        ["groups"] => list_groups(&db).await,
        ["delete-group", id] => {
            let id = number(id)?;
            let mut tx = db.begin().await?;
            groups::lock_group(&mut tx, id)
                .await
                .map_err(|_| anyhow!("no group {id}"))?;
            groups::end(&mut tx, id).await.map_err(said)?;
            tx.commit().await?;
            Ok(format!("group {id} is deleted"))
        }
        _ => bail!("usage:\n{USAGE}"),
    }
}

fn said(e: ApiError) -> anyhow::Error {
    anyhow!(words::say("en", &format!("error.{}", e.code), &[]))
}

fn number(id: &str) -> Result<i64> {
    id.parse().map_err(|_| anyhow!("{id} is no id"))
}

async fn member(db: &DbPool, username: &str) -> Result<(i64, String)> {
    let username = normalize_username(username);
    let id: Option<i64> = sqlx::query_scalar("SELECT id FROM members WHERE username = $1")
        .bind(&username)
        .fetch_optional(db)
        .await?;
    Ok((id.ok_or_else(|| anyhow!("no member {username}"))?, username))
}

fn or_none(lines: Vec<String>, none: &str) -> String {
    match lines.is_empty() {
        true => none.to_string(),
        false => lines.join("\n"),
    }
}

async fn reports(db: &DbPool) -> Result<String> {
    let lines = sqlx::query_scalar(
        "SELECT format('%s  %s  %s (%s)  about %s%s', r.id,
             to_char(r.created AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI'), r.kind, r.reason,
             coalesce(m.username, 'a deleted account'),
             CASE WHEN m.suspended IS NOT NULL THEN ', suspended' ELSE '' END)
         FROM reports r LEFT JOIN members m ON m.id = r.member_id
         WHERE r.closed IS NULL ORDER BY r.id",
    )
    .fetch_all(db)
    .await?;
    Ok(or_none(lines, "no open reports"))
}

async fn report(db: &DbPool, id: i64) -> Result<String> {
    let row = sqlx::query(
        "SELECT r.kind, r.reason, r.note, r.item, r.closed IS NOT NULL AS closed,
             coalesce(m.username, 'a deleted account') AS about,
             coalesce(b.username, 'a deleted account') AS reporter, g.name AS title
         FROM reports r LEFT JOIN members m ON m.id = r.member_id
             LEFT JOIN members b ON b.id = r.reporter_id LEFT JOIN groups g ON g.id = r.group_id
         WHERE r.id = $1",
    )
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| anyhow!("no report {id}"))?;
    let text = |name| row.get::<String, _>(name);
    Ok(format!(
        "report {id}{}\n{} ({})\nabout: {}\nby: {}\ngroup: {}\nnote: {}\n\n{}",
        if row.get("closed") { ", closed" } else { "" },
        text("kind"),
        text("reason"),
        text("about"),
        text("reporter"),
        row.get::<Option<String>, _>("title").unwrap_or_default(),
        text("note"),
        serde_json::to_string_pretty(&row.get::<Value, _>("item"))?,
    ))
}

async fn close(db: &DbPool, id: i64) -> Result<String> {
    let closed = sqlx::query("UPDATE reports SET closed = now() WHERE id = $1 AND closed IS NULL")
        .bind(id)
        .execute(db)
        .await?;
    match closed.rows_affected() {
        0 => bail!("no open report {id}"),
        _ => Ok(format!("report {id} is closed")),
    }
}

async fn list_groups(db: &DbPool) -> Result<String> {
    let lines = sqlx::query_scalar(
        "SELECT format('%s  %s  owned by %s, %s members', g.id, g.name,
             coalesce(m.username, 'nobody'),
             (SELECT count(*) FROM memberships o WHERE o.group_id = g.id))
         FROM groups g LEFT JOIN memberships s ON s.group_id = g.id AND s.role = 'owner'
             LEFT JOIN members m ON m.id = s.member_id
         WHERE g.deleted IS NULL ORDER BY g.id",
    )
    .fetch_all(db)
    .await?;
    Ok(or_none(lines, "no groups"))
}
