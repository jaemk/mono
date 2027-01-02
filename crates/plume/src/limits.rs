//! Limits on what a member does in 24 hours, for what leaves nothing else to count (PLUME-39).

use crate::error::{ApiError, Result};
use common::db::DbPool;
use sqlx::PgConnection;

/// Something that a member may do so many times in 24 hours.
#[derive(Clone, Copy)]
pub enum Act {
    /// Make a group.
    Group,
    /// Start a round by hand.
    Round,
    /// Invite someone by username.
    Invitation,
}

impl Act {
    fn name(self) -> &'static str {
        match self {
            Act::Group => "group",
            Act::Round => "round",
            Act::Invitation => "invitation",
        }
    }

    pub const fn a_day(self) -> i64 {
        match self {
            Act::Group => 10,
            Act::Round | Act::Invitation => 20,
        }
    }
}

/// Count that `member` does this in the transaction `conn` is in, or refuse when they did it as often
/// as they may. Their row is locked, so that two at once count.
pub async fn count(conn: &mut PgConnection, member: i64, act: Act) -> Result<()> {
    sqlx::query("SELECT 1 FROM members WHERE id = $1 FOR NO KEY UPDATE")
        .bind(member)
        .execute(&mut *conn)
        .await?;
    let counted = sqlx::query(
        "INSERT INTO acts (member_id, kind) SELECT $1, $2
         WHERE (SELECT count(*) FROM acts WHERE member_id = $1 AND kind = $2
             AND at > now() - make_interval(days => 1)) < $3",
    )
    .bind(member)
    .bind(act.name())
    .bind(act.a_day())
    .execute(&mut *conn)
    .await?;
    match counted.rows_affected() {
        0 => Err(ApiError::slow_down("too_many_today")),
        _ => Ok(()),
    }
}

/// Delete what no limit counts anymore, with the hourly cleanup.
pub async fn sweep(db: &DbPool) -> Result<u64> {
    let old = sqlx::query("DELETE FROM acts WHERE at <= now() - make_interval(days => 1)")
        .execute(db)
        .await?;
    Ok(old.rows_affected())
}
