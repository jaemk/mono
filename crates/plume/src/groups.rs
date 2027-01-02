//! Groups, their members, and their settings (PLUME-10 to PLUME-13, PLUME-18, PLUME-20).
//!
//! Whatever changes who is in a group or what round it is in locks the group's row first
//! ([`lock`]), so that these take turns.

use crate::accounts::Me;
use crate::error::{ApiError, Result};
use crate::limits::{self, Act};
use crate::profiles::{lines, one_line};
use crate::schedule::Schedule;
use crate::{invitations, rounds};
use common::db::DbPool;
use jiff::tz::TimeZone;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{PgConnection, Row};

pub const MAX_MEMBERS: i64 = 50;
pub const MAX_GROUPS: i64 = 5;
pub const MAX_NAME_CHARS: usize = 80;
pub const MAX_DESCRIPTION_CHARS: usize = 1_000;
/// How long the owner sees that a report was filed (PLUME-33).
const REPORT_SHOWN_DAYS: i32 = 30;

/// What someone is in a group.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Role {
    Member,
    Manager,
    Owner,
}

impl Role {
    fn named(name: &str) -> Role {
        match name {
            "owner" => Role::Owner,
            "manager" => Role::Manager,
            _ => Role::Member,
        }
    }
}

/// Lock the group and give what `me` is in it, or `404` if they aren't in it or it's gone.
pub async fn lock(conn: &mut PgConnection, group: i64, me: &Me) -> Result<Role> {
    lock_group(conn, group).await?;
    role_of(conn, group, me.id).await
}

pub async fn lock_group(conn: &mut PgConnection, group: i64) -> Result<()> {
    let there: Option<i64> =
        sqlx::query_scalar("SELECT id FROM groups WHERE id = $1 AND deleted IS NULL FOR UPDATE")
            .bind(group)
            .fetch_optional(&mut *conn)
            .await?;
    there.map(|_| ()).ok_or(ApiError::not_found())
}

async fn role_of(conn: &mut PgConnection, group: i64, member: i64) -> Result<Role> {
    let role: Option<String> =
        sqlx::query_scalar("SELECT role FROM memberships WHERE group_id = $1 AND member_id = $2")
            .bind(group)
            .bind(member)
            .fetch_optional(&mut *conn)
            .await?;
    role.map(|r| Role::named(&r)).ok_or(ApiError::not_found())
}

/// [`lock`], and refuse unless they are at least `role`.
pub async fn lock_as(conn: &mut PgConnection, group: i64, me: &Me, role: Role) -> Result<Role> {
    let is = lock(conn, group, me).await?;
    match is >= role {
        true => Ok(is),
        false => Err(ApiError::forbidden("not_allowed")),
    }
}

/// A group as its owner sets it.
#[derive(Deserialize)]
pub struct Settings {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub language: String,
    pub tz: String,
    pub cadence: String,
    pub weekday: i32,
    pub hour: i32,
    pub delay_hours: i32,
}

impl Settings {
    /// Check every field, giving the name, the description, and the schedule.
    async fn check(&self, db: &DbPool) -> Result<(String, String, Schedule)> {
        let name = one_line(
            &self.name,
            MAX_NAME_CHARS,
            "group_name_empty",
            "group_name_long",
        )?;
        let most = MAX_DESCRIPTION_CHARS;
        let description = lines(&self.description, most, "description_long")?;
        let known = ["weekly", "biweekly", "monthly", "manual"].contains(&&*self.cadence);
        let time = (1..=7).contains(&self.weekday) && (0..=23).contains(&self.hour);
        if !known || !time || ![0, 12, 24, 48].contains(&self.delay_hours) {
            return Err(ApiError::invalid("round_settings"));
        }
        let tz = TimeZone::get(&self.tz).map_err(|_| ApiError::invalid("time_zone"))?;
        let practiced: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM languages WHERE code = $1 AND practiced)",
        )
        .bind(&self.language)
        .fetch_one(db)
        .await?;
        if !practiced {
            return Err(ApiError::invalid("languages"));
        }
        let schedule = Schedule {
            cadence: self.cadence.clone(),
            weekday: self.weekday,
            hour: self.hour,
            tz,
        };
        Ok((name, description, schedule))
    }
}

/// Make a group that `me` owns.
pub async fn create(db: &DbPool, me: &Me, settings: Settings) -> Result<i64> {
    let (name, description, schedule) = settings.check(db).await?;
    let next = schedule.next(jiff::Timestamp::now())?;
    let mut tx = db.begin().await?;
    check_room(&mut tx, me.id).await?;
    limits::count(&mut tx, me.id, Act::Group).await?;
    let group: i64 = sqlx::query_scalar(
        "INSERT INTO groups (name, description, language, tz, cadence, weekday, hour, delay_hours,
             next_round)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id",
    )
    .bind(&name)
    .bind(&description)
    .bind(&settings.language)
    .bind(&settings.tz)
    .bind(&settings.cadence)
    .bind(settings.weekday)
    .bind(settings.hour)
    .bind(settings.delay_hours)
    .bind(next.map(jiff_sqlx::Timestamp::from))
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO memberships (group_id, member_id, role) VALUES ($1, $2, 'owner')")
        .bind(group)
        .bind(me.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(group)
}

/// Change a group. Another cadence or time moves the next round, counted from the one that is
/// running, and not that one itself (PLUME-18).
pub async fn edit(db: &DbPool, me: &Me, group: i64, settings: Settings) -> Result<()> {
    let (name, description, schedule) = settings.check(db).await?;
    let mut tx = db.begin().await?;
    lock_as(&mut tx, group, me, Role::Owner).await?;
    let now = jiff::Timestamp::now();
    let moved: bool = sqlx::query_scalar(
        "SELECT (cadence, weekday, hour, tz) IS DISTINCT FROM ($2, $3, $4, $5)
         FROM groups WHERE id = $1",
    )
    .bind(group)
    .bind(&settings.cadence)
    .bind(settings.weekday)
    .bind(settings.hour)
    .bind(&settings.tz)
    .fetch_one(&mut *tx)
    .await?;
    let started: Option<jiff_sqlx::Timestamp> =
        sqlx::query_scalar("SELECT started FROM rounds WHERE group_id = $1 AND ended IS NULL")
            .bind(group)
            .fetch_optional(&mut *tx)
            .await?;
    let next = match started.map(|s| s.to_jiff()) {
        // one that is over by the new cadence ends at its next time
        Some(started) => match schedule.after_round(started)? {
            Some(next) if next <= now => schedule.next(now)?,
            next => next,
        },
        None => schedule.next(now)?,
    };
    sqlx::query(
        "UPDATE groups SET name = $2, description = $3, language = $4, tz = $5, cadence = $6,
             weekday = $7, hour = $8, delay_hours = $9,
             next_round = CASE WHEN paused THEN NULL WHEN $10 THEN $11 ELSE next_round END
         WHERE id = $1",
    )
    .bind(group)
    .bind(&name)
    .bind(&description)
    .bind(&settings.language)
    .bind(&settings.tz)
    .bind(&settings.cadence)
    .bind(settings.weekday)
    .bind(settings.hour)
    .bind(settings.delay_hours)
    .bind(moved)
    .bind(next.map(jiff_sqlx::Timestamp::from))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Refuse another group for someone in [`MAX_GROUPS`]. Their row is locked, so that two at once
/// count.
pub async fn check_room(conn: &mut PgConnection, member: i64) -> Result<()> {
    sqlx::query("SELECT 1 FROM members WHERE id = $1 FOR NO KEY UPDATE")
        .bind(member)
        .execute(&mut *conn)
        .await?;
    let groups: i64 = sqlx::query_scalar("SELECT count(*) FROM memberships WHERE member_id = $1")
        .bind(member)
        .fetch_one(&mut *conn)
        .await?;
    match groups >= MAX_GROUPS {
        true => Err(ApiError::conflict("too_many_groups")),
        false => Ok(()),
    }
}

/// Put `member` in the group, which is locked, and whose invitation they used up (PLUME-15: it kept
/// a place for them).
pub async fn join(conn: &mut PgConnection, group: i64, member: i64) -> Result<()> {
    check_room(conn, member).await?;
    let joined = sqlx::query(
        "INSERT INTO memberships (group_id, member_id, role) VALUES ($1, $2, 'member')
         ON CONFLICT (group_id, member_id) DO NOTHING",
    )
    .bind(group)
    .bind(member)
    .execute(&mut *conn)
    .await?;
    if joined.rows_affected() == 0 {
        return Err(ApiError::conflict("already_member"));
    }
    // one by username is used up too when they joined with a link
    sqlx::query("DELETE FROM invitations WHERE group_id = $1 AND member_id = $2")
        .bind(group)
        .bind(member)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Take `member` out of the group, which is locked, and close their threads in it (PLUME-23). Nobody
/// comes in by their invitations anymore.
pub async fn take_out(conn: &mut PgConnection, group: i64, member: i64) -> Result<()> {
    sqlx::query("DELETE FROM memberships WHERE group_id = $1 AND member_id = $2")
        .bind(group)
        .bind(member)
        .execute(&mut *conn)
        .await?;
    let threads: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM threads WHERE group_id = $1 AND open AND (a_id = $2 OR b_id = $2)",
    )
    .bind(group)
    .bind(member)
    .fetch_all(&mut *conn)
    .await?;
    invitations::retract(conn, group, member).await?;
    rounds::close(conn, &threads).await
}

pub async fn leave(db: &DbPool, me: &Me, group: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    if lock(&mut tx, group, me).await? == Role::Owner {
        return Err(ApiError::conflict("owner_cant_leave"));
    }
    take_out(&mut tx, group, me.id).await?;
    tx.commit().await?;
    Ok(())
}

/// What `member` is in the group, unless `me` may not do things to them (PLUME-11).
async fn below(
    conn: &mut PgConnection,
    group: i64,
    me: &Me,
    mine: Role,
    member: i64,
) -> Result<()> {
    let theirs = role_of(conn, group, member).await?;
    match member != me.id && theirs < mine {
        true => Ok(()),
        false => Err(ApiError::forbidden("not_allowed")),
    }
}

pub async fn remove(db: &DbPool, me: &Me, group: i64, member: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    let mine = lock_as(&mut tx, group, me, Role::Manager).await?;
    below(&mut tx, group, me, mine, member).await?;
    take_out(&mut tx, group, member).await?;
    tx.commit().await?;
    Ok(())
}

/// Make someone a manager, or not one anymore, which ends the invitations they made.
pub async fn set_manager(
    db: &DbPool,
    me: &Me,
    group: i64,
    member: i64,
    manager: bool,
) -> Result<()> {
    let mut tx = db.begin().await?;
    let mine = lock_as(&mut tx, group, me, Role::Owner).await?;
    below(&mut tx, group, me, mine, member).await?;
    set_role(
        &mut tx,
        group,
        member,
        if manager { "manager" } else { "member" },
    )
    .await?;
    if !manager {
        invitations::retract(&mut tx, group, member).await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Make someone else the owner; `me` is a manager from then on.
pub async fn transfer(db: &DbPool, me: &Me, group: i64, member: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    let mine = lock_as(&mut tx, group, me, Role::Owner).await?;
    below(&mut tx, group, me, mine, member).await?;
    set_role(&mut tx, group, me.id, "manager").await?;
    set_role(&mut tx, group, member, "owner").await?;
    tx.commit().await?;
    Ok(())
}

async fn set_role(conn: &mut PgConnection, group: i64, member: i64, role: &str) -> Result<()> {
    sqlx::query("UPDATE memberships SET role = $3 WHERE group_id = $1 AND member_id = $2")
        .bind(group)
        .bind(member)
        .bind(role)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Sit out the next round, every one, or none (PLUME-20).
pub async fn sit_out(db: &DbPool, me: &Me, group: i64, rounds: &str) -> Result<()> {
    if !["no", "next", "always"].contains(&rounds) {
        return Err(ApiError::invalid("round_settings"));
    }
    let mut tx = db.begin().await?;
    lock(&mut tx, group, me).await?;
    sqlx::query("UPDATE memberships SET sitting_out = $3 WHERE group_id = $1 AND member_id = $2")
        .bind(group)
        .bind(me.id)
        .bind(rounds)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

/// Delete the group. What its members wrote each other stays readable (PLUME-13).
pub async fn delete(db: &DbPool, me: &Me, group: i64) -> Result<()> {
    let mut tx = db.begin().await?;
    lock_as(&mut tx, group, me, Role::Owner).await?;
    end(&mut tx, group).await?;
    tx.commit().await?;
    Ok(())
}

/// [`delete`], of a group that is locked.
pub async fn end(conn: &mut PgConnection, group: i64) -> Result<()> {
    rounds::end_running(conn, group).await?;
    for sql in [
        "DELETE FROM invitations WHERE group_id = $1",
        "DELETE FROM memberships WHERE group_id = $1",
        "UPDATE groups SET deleted = now(), next_round = NULL WHERE id = $1",
    ] {
        sqlx::query(sql).bind(group).execute(&mut *conn).await?;
    }
    Ok(())
}

/// Delete the groups that were deleted and that nobody wrote a letter in, with the hourly cleanup.
pub async fn sweep(db: &DbPool) -> Result<u64> {
    let gone = sqlx::query(
        "DELETE FROM groups g WHERE g.deleted IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM letters l JOIN threads t ON t.id = l.thread_id WHERE t.group_id = g.id)",
    )
    .execute(db)
    .await?;
    Ok(gone.rows_affected())
}

/// The groups that `me` is in, and the invitations they have. The members are counted as [`show`]
/// lists them, or the number would tell of a block (PLUME-31).
pub async fn list(db: &DbPool, me: &Me) -> Result<Value> {
    let groups: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', g.id, 'name', g.name, 'language', g.language, 'role', s.role,
             'paused', g.paused, 'next_round', g.next_round,
             'members', (SELECT count(*) FROM memberships o WHERE o.group_id = g.id
                 AND (s.role <> 'member' OR NOT EXISTS (
                     SELECT 1 FROM blocks b WHERE (b.member_id = $1 AND b.blocked_id = o.member_id)
                         OR (b.member_id = o.member_id AND b.blocked_id = $1)))),
             'round', (SELECT r.number FROM rounds r WHERE r.group_id = g.id AND r.ended IS NULL),
             'new', EXISTS (SELECT 1 FROM assignments a
                 JOIN rounds r ON r.id = a.round_id AND r.ended IS NULL
                 WHERE r.group_id = g.id AND a.member_id = $1 AND a.seen IS NULL)
         ) ORDER BY g.name, g.id), '[]')
         FROM memberships s JOIN groups g ON g.id = s.group_id AND g.deleted IS NULL
         WHERE s.member_id = $1",
    )
    .bind(me.id)
    .fetch_one(db)
    .await?;
    Ok(json!({ "groups": groups, "invitations": invitations::of(db, me).await? }))
}

/// A group as `me` sees it. The round's partners are seen by it.
pub async fn show(db: &DbPool, me: &Me, group: i64) -> Result<Value> {
    let mut conn = db.acquire().await?;
    let role = role_of(&mut conn, group, me.id).await?;
    let manages = role >= Role::Manager;
    let row = sqlx::query(
        "SELECT jsonb_build_object('id', g.id, 'name', g.name, 'description', g.description,
             'language', g.language, 'tz', g.tz, 'cadence', g.cadence, 'weekday', g.weekday,
             'hour', g.hour, 'delay_hours', g.delay_hours, 'paused', g.paused,
             'next_round', g.next_round, 'role', s.role, 'sitting_out', s.sitting_out) AS shown,
             (SELECT max(r.created) FROM reports r WHERE r.group_id = g.id
                  AND r.created > now() - make_interval(days => $3)) AS reported
         FROM groups g JOIN memberships s ON s.group_id = g.id AND s.member_id = $2
         WHERE g.id = $1 AND g.deleted IS NULL",
    )
    .bind(group)
    .bind(me.id)
    .bind(REPORT_SHOWN_DAYS)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or(ApiError::not_found())?;
    let mut shown: Value = row.get("shown");
    let reported: Option<jiff_sqlx::Timestamp> = row.get("reported");
    if role == Role::Owner {
        shown["reported"] = json!(reported.map(|r| r.to_jiff().to_string()));
    }
    // those blocked either way aren't there, but to whoever manages the group (PLUME-31)
    shown["members"] = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'id', m.id, 'name', m.name, 'role', s.role, 'level', l.level, 'me', m.id = $2,
             'sitting_out', CASE WHEN $3 THEN s.sitting_out END
         )) ORDER BY s.role = 'owner' DESC, s.role = 'manager' DESC, lower(m.name), m.id), '[]')
         FROM memberships s JOIN members m ON m.id = s.member_id
             JOIN groups g ON g.id = s.group_id
             LEFT JOIN member_languages l ON l.member_id = m.id AND l.language = g.language
         WHERE s.group_id = $1 AND ($3 OR NOT EXISTS (
             SELECT 1 FROM blocks b WHERE (b.member_id = $2 AND b.blocked_id = m.id)
                 OR (b.member_id = m.id AND b.blocked_id = $2)))",
    )
    .bind(group)
    .bind(me.id)
    .bind(manages)
    .fetch_one(&mut *conn)
    .await?;
    shown["round"] = json!(rounds::shown(&mut conn, me, group).await?);
    if manages {
        shown["invitations"] = invitations::pending(&mut conn, group).await?;
    }
    Ok(shown)
}
